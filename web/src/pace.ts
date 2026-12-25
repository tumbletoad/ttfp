import { DT } from './grid';

export const FPS = ['30', '60', 'uncapped'] as const;
export type Fps = (typeof FPS)[number];

export function rateCap(fps: Fps, automatic = false): Cap | undefined {
  if (fps !== 'uncapped') return new Cap(1000 / Number(fps), automatic || fps === '30');
}

/** Allow two catch-up steps beyond a regular draw. */
const single = { regular: 1, most: 3 };
export const batch = { '30': { regular: 2, most: 4 }, '60': single, uncapped: single } as const;

const TIE = 1e-9;
const ROUNDING = 0.0002 + TIE;

export class Clock {
  private pending = 0;

  take(seconds: number, most: number, regular = 1): number {
    if (seconds <= 0) return 0;
    // At 34 Hz, two callbacks can use all four ticks. Carry the remaining
    // fraction unless the interval itself reaches the catch-up limit.
    this.pending = seconds >= most * DT ? most * DT : this.pending + seconds;
    // Two timestamps can round in opposite directions by up to 0.1 ms each.
    // Let a regular draw borrow that difference. Catch-up steps have to wait for the full tick.
    // Otherwise a rounded 33.3 ms can give one step followed by three at 30 fps.
    let steps = 0;
    while (steps < most && this.pending >= DT - (steps < regular ? ROUNDING : TIE)) {
      this.pending -= DT;
      steps++;
    }
    return steps;
  }

  get alpha(): number {
    return Math.max(0, this.pending / DT);
  }
}

const BURST = 8;
const FAST_MS = 1000 / 120;

/** Include callbacks the cap skips. Keep the fastest measured rate so a run of
 * missed callbacks cannot loosen the GPU budget. */
export class Refresh {
  private last?: number;
  private gaps: number[] = [];
  private fast = 0;
  private burstStart = 0;
  private saw120 = false;
  period = 1000 / 60;
  fps?: '60' | 'uncapped';

  tick(now: number): void {
    if (this.last !== undefined && now > this.last) {
      const gap = now - this.last;
      this.gaps.push(gap);
      if (!this.saw120) this.checkBurst(this.last, now);
    }
    this.last = now;
    const n = this.gaps.length;
    if (n !== 24 && n < 72) return;
    this.gaps.sort((a, b) => a - b);
    // Settle a clean clock early. Give noisier timestamps a longer window.
    if (n === 24 && this.gaps[23] - this.gaps[0] > 0.25) return;
    // A late timestamp shortens the next gap. Sum both and count the
    // refreshes, using the lower group when half the gaps are doubles.
    const short = (this.gaps[n / 4 - 1] + this.gaps[n / 4]) / 2, middle = this.gaps[n / 2];
    const step = middle > 1.5 * short ? short : middle;
    let elapsed = 0, frames = 0;
    for (const gap of this.gaps) {
      if (gap > 3.5 * step) break;
      elapsed += gap;
      frames += Math.max(1, Math.floor(gap / step + 1 / 3));
    }
    this.period = Math.min(this.period, elapsed / frames);
    this.gaps.length = 0;
    this.chooseCap();
  }

  // A touch can double the rate for less than a quarter of a noisy window.
  // Allow 1 ms of rounding per gap, but only 1 ms across the entire burst.
  // Only use the hint for the default cap, never the measured GPU budget.
  private checkBurst(last: number, now: number): void {
    if (!this.fast) this.burstStart = last;
    this.fast = Math.abs(now - last - FAST_MS) <= 1 ? this.fast + 1 : 0;
    if (this.fast < BURST) return;
    this.fast = 0;
    if (Math.abs(now - this.burstStart - BURST * FAST_MS) <= 1) {
      this.saw120 = true;
      this.chooseCap();
    }
  }

  private chooseCap(): void {
    // At 120 or 240 Hz the cap gives an even stride. At 75, 90 or 144 it cannot.
    const hz = 1000 / this.period;
    const multiple = Math.round(hz / 60);
    // Up to 18 fast gaps among 72 can average to as much as 68.6 Hz.
    // Leave genuine 72, 75 and 90 Hz cadences to the regular estimate.
    const boosted = this.saw120 && hz <= 70;
    this.fps = boosted || (multiple >= 2 && Math.abs(hz - multiple * 60) < 5) ? '60' : 'uncapped';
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

  constructor(readonly period: number, private readonly follow = false, private readonly slack = 2) {}

  /** Whether the display's frame at `now`, ms, is drawn. */
  take(now: number): boolean {
    if (now < this.due - this.slack) return false;
    const late = now - this.due;
    // At 59.94 or 119.88 Hz an even stride drifts slowly. Follow it up to
    // 0.1 ms per draw at 30 fps and on Auto. Keep an explicit 60 fps strict.
    if (late > this.period) this.due = now;
    else if (this.follow && late <= this.slack) this.due += 0.05 * late;
    this.due += this.period;
    return true;
  }

  /** Starts the cadence again at the next frame, after a pause. */
  reset(): void {
    this.due = -Infinity;
  }
}
