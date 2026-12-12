/** Include callbacks the cap skips. Missed callbacks can only lengthen a gap,
 * so keep the shortest median seen. A single early callback teaches nothing. */
export class Refresh {
  private last?: number;
  private gaps: number[] = [];
  period = 1000 / 60;

  tick(now: number): void {
    if (this.last !== undefined && now > this.last) this.gaps.push(now - this.last);
    this.last = now;
    if (this.gaps.length < 24) return;
    this.gaps.sort((a, b) => a - b);
    this.period = Math.min(this.period, this.gaps[11]);
    this.gaps.length = 0;
  }

  get fps(): '60' | 'uncapped' {
    // At 75 and 90 Hz, skipping refreshes regularly batches two solver steps.
    return this.period < 1000 / 95 ? '60' : 'uncapped';
  }
}

/**
 * Draws a display's frame once the time since the last frame drawn reaches `period`
 * milliseconds, and carries what is left over to the next deadline, so a 75 Hz display
 * shows 60 frames a second, not 75 nor 37.5. A frame up to `slack` ms early still
 * counts, for the jitter of the display's clock. After a stall of more than a period,
 * the cadence starts again from the frame that ends it, rather than catching up.
 */
export class Cap {
  private due = -Infinity;

  constructor(private readonly period: number, private readonly slack = 2) {}

  /** Whether the display's frame at `now`, ms, is drawn. */
  take(now: number): boolean {
    if (now < this.due - this.slack) return false;
    this.due = now - this.due > this.period ? now + this.period : this.due + this.period;
    return true;
  }

  /** Starts the cadence again at the next frame, after a pause. */
  reset(): void {
    this.due = -Infinity;
  }
}
