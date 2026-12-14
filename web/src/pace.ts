import { DT } from './grid';

const TIE = 1e-9;
const ROUNDING = 0.0002 + TIE;

export class Clock {
  private pending = 0;

  take(seconds: number, most: number): number {
    if (seconds <= 0) return 0;
    this.pending = Math.min(this.pending + seconds, most * DT);
    // Two timestamps can round in opposite directions by up to 0.1 ms each.
    // Only the first tick may borrow that difference. Keep the debt for the next frame.
    let steps = 0;
    while (this.pending >= DT - (steps ? TIE : ROUNDING)) {
      this.pending -= DT;
      steps++;
    }
    return steps;
  }

  get alpha(): number {
    return Math.max(0, this.pending / DT);
  }
}

/** Include callbacks the cap skips. Keep the shortest median so a run of
 * missed callbacks cannot loosen the GPU budget. */
export class Refresh {
  private last?: number;
  private gaps: number[] = [];
  period = 1000 / 60;
  fps?: '60' | 'uncapped';

  tick(now: number): void {
    if (this.last !== undefined && now > this.last) this.gaps.push(now - this.last);
    this.last = now;
    if (this.gaps.length < 24) return;
    this.gaps.sort((a, b) => a - b);
    this.period = Math.min(this.period, this.gaps[11]);
    this.gaps.length = 0;
    // At 120 or 240 Hz the cap gives an even stride. At 75, 90 or 144 it cannot.
    const hz = 1000 / this.period;
    const multiple = Math.round(hz / 60);
    this.fps = multiple >= 2 && Math.abs(hz - multiple * 60) < 5 ? '60' : 'uncapped';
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
  take(now: number, automatic = false): boolean {
    if (now < this.due - this.slack) return false;
    const late = now - this.due;
    // An even stride at 119.88 Hz drifts slowly relative to 60 fps.
    // Let only the default follow that drift, up to 0.1 ms per draw.
    if (late > this.period) this.due = now;
    else if (automatic && late <= this.slack) this.due += 0.05 * late;
    this.due += this.period;
    return true;
  }

  /** Starts the cadence again at the next frame, after a pause. */
  reset(): void {
    this.due = -Infinity;
  }
}
