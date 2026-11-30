// Choosing the quality level from the GPU's time per frame, and from nothing else.

/** The share of a frame's period the GPU may take. */
const SHARE = 0.7;
/** A step up must be foreseen to take no more than this share of the target. */
const MARGIN = 0.85;
/** Windows in a row over the target before a step down. */
const OVER = 2;
/** Windows in a row with room before the first step up. */
const WAIT = 5;
/** A step down this many windows after a step up shows that the step up failed. */
const FAILED = 10;
/** The most windows a run of failed steps up makes the next one wait. */
const LONGEST_WAIT = 300;
/** Windows the frame's period must hold, within 5%, before it is trusted. */
const STEADY = 3;

/** A level's render scale and grid rows. */
export interface Level {
  scale: number;
  rows: number;
}

/**
 * How much more each level may cost than the one below it: the larger of its ratios of
 * grid cells and of pixels, since the GPU's time is a sum of the two. A fixed cost the
 * levels share makes the true ratio smaller, never larger.
 */
export function costRatios(levels: Level[]): number[] {
  return levels.map((l, i) => {
    const below = levels[i + 1];
    return below ? Math.max((l.rows / below.rows) ** 2, (l.scale / below.scale) ** 2) : 1;
  });
}

/**
 * Steps the quality down when the GPU's mean time per frame has been over its target for
 * two windows of about a second, and up when the time foreseen for the level above,
 * from the time measured now and that level's cost ratio, leaves a margin. A step up
 * that fails raises that ratio to what it cost, and doubles the wait before the next
 * try. The target is a share of the frame's period, or the budget asked for. Without
 * the GPU's times it holds the level.
 */
export class Governor {
  private readonly ratios: number[];
  private over = 0;
  private room = 0;
  private wait = WAIT;
  private sinceUp = Infinity;
  /** The GPU's time at the level the last step up left. */
  private upFrom = 0;
  private settling = 0;
  private periods: number[] = [];

  /** `best` is the highest level it may climb to: the first, or where a lost device left it. */
  constructor(levels: Level[], private readonly best: number) {
    this.ratios = costRatios(levels);
  }

  /**
   * The level for the next window, from the window just closed at `level`: the GPU's
   * mean milliseconds per frame if timed, the frame's period in milliseconds, and the
   * budget asked for, if any.
   */
  judge(level: number, gpu: number | undefined, period: number, budget?: number): number {
    this.sinceUp++;
    this.periods.push(period);
    if (this.periods.length > STEADY) this.periods.shift();
    if (gpu === undefined) return level;
    if (this.settling > 0) {
      // The window after a change holds the change itself.
      this.settling--;
      return level;
    }
    const steady = this.periods.length === STEADY && Math.max(...this.periods) <= 1.05 * Math.min(...this.periods);
    if (!steady && budget === undefined) return level;
    const target = budget ?? SHARE * period;
    if (gpu > target) {
      this.room = 0;
      if (++this.over < OVER || level >= this.ratios.length - 1) return level;
      if (this.sinceUp <= FAILED) {
        // The step up did not hold.
        this.ratios[level] = Math.max(this.ratios[level], gpu / this.upFrom);
        this.wait = Math.min(2 * this.wait, LONGEST_WAIT);
      }
      return this.move(level + 1);
    }
    this.over = 0;
    const roomAbove = level > this.best && gpu * this.ratios[level - 1] <= MARGIN * target;
    if (!roomAbove) {
      this.room = 0;
      return level;
    }
    if (++this.room < this.wait) return level;
    this.sinceUp = 0;
    this.upFrom = gpu;
    return this.move(level - 1);
  }

  private move(level: number): number {
    this.over = 0;
    this.room = 0;
    this.settling = 1;
    return level;
  }
}
