/** The closest look, as times the size of the whole picture. */
export const CLOSEST = 3;
/** The canvas pixels the whole picture may take, those of a 4K screen. */
const MOST = 3840 * 2160;
/** Seconds in which the picture covers most of the way to where you want to look. */
const GLIDE = 0.09;

const between = (x: number, low: number, high: number): number => Math.max(low, Math.min(high, x));

/** The part of the picture in the window. Places are shares of its width and height from the top left. */
export class Look {
  left = 0;
  top = 0;
  /** The share of the picture's width and height in the window. */
  span = 1;
  private goal = { left: 0, top: 0, span: 1 };

  /** How many times larger than the whole picture this look is meant to be. */
  get zoom(): number { return 1 / this.goal.span; }

  /** The place in the picture behind a place in the window. */
  at(u: number, v: number): [number, number] {
    return [this.left + u * this.span, this.top + v * this.span];
  }

  /**
   * Comes `by` times closer, or backs away below 1. What lies at `u`, `v` of the window stays there, or
   * follows a hand that moves `du`, `dv`.
   */
  lean(by: number, u = 0.5, v = 0.8, du = 0, dv = 0): void {
    const { left, top, span } = this.goal, next = between(span / by, 1 / CLOSEST, 1);
    this.aim(left + u * span - (u + du) * next, top + v * span - (v + dv) * next, next);
  }

  /** Slides along until a place in the picture is in sight. */
  follow(u: number, v: number): void {
    const { left, top, span } = this.goal, edge = 0.08 * span;
    this.aim(between(left, u + edge - span, u - edge), between(top, v + edge - span, v - edge), span);
  }

  /** The middle of what you see, for a place that shows only after sliding along. */
  instead(u: number, v: number): [number, number] | undefined {
    const { goal } = this;
    this.follow(u, v);
    const shows = this.goal.left === goal.left && this.goal.top === goal.top;
    this.goal = goal;
    return shows ? undefined : [goal.left + goal.span / 2, goal.top + goal.span / 2];
  }

  private aim(left: number, top: number, span: number): void {
    this.goal = { left: between(left, 0, 1 - span), top: between(top, 0, 1 - span), span };
  }

  /** Glides on for `dt` seconds. Returns whether the picture moved. */
  step(dt: number): boolean {
    const { goal } = this, dx = goal.left - this.left, dy = goal.top - this.top, ds = goal.span - this.span;
    if (!dx && !dy && !ds) return false;
    // One share for all three keeps the place under the pointer still on the way.
    const k = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(ds)) < 2e-4 ? 1 : 1 - Math.exp(-dt / GLIDE);
    this.left = k === 1 ? goal.left : this.left + k * dx;
    this.top = k === 1 ? goal.top : this.top + k * dy;
    this.span = k === 1 ? goal.span : this.span + k * ds;
    return true;
  }

  /** The size to draw the whole picture at, so that the part in a window of `w` by `h` pixels is sharp. */
  whole(w: number, h: number): [number, number] {
    const detail = Math.max(1, Math.min(this.zoom, Math.sqrt(MOST / (w * h))));
    return [Math.round(w * detail), Math.round(h * detail)];
  }
}
