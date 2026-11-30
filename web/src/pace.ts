// Holding the frame rate to 60 on a faster display.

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
