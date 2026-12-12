// Choosing the quality level from the GPU's time relative to the draw period.

/** Keep the 60 Hz budget and leave at least 15% of each faster frame free. */
const BUDGET = 0.7 * (1000 / 60);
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

/** A level's render scale and grid rows. */
export interface Level {
  scale: number;
  rows: number;
}

/**
 * How much more a higher level may cost: the larger of its ratios of
 * grid cells and of pixels, since the GPU's time is a sum of the two. A fixed cost the
 * levels share makes the true ratio smaller, never larger.
 */
function costRatio(above: Level, below: Level): number {
  return Math.max((above.rows / below.rows) ** 2, (above.scale / below.scale) ** 2);
}

/**
 * Steps the quality down when the GPU's p95 time per frame has been over its target for
 * two windows of about a second, and up when the time foreseen for the level above,
 * from the time measured now and that level's cost ratio, leaves a margin. A step up
 * that fails raises that ratio to what it cost, and doubles the wait before the next
 * try. The target is a share of the draw period, or the budget asked for. Without the GPU's
 * times it holds the level, and a window without them breaks a run.
 */
export class Governor {
  private readonly ratios: number[];
  private opening = true;
  private over = 0;
  private room = 0;
  private wait = WAIT;
  private sinceUp = Infinity;
  /** The GPU's time at the level the last step up left, and the level it went to. */
  private upFrom = 0;
  private upTo = -1;
  private settling = 0;

  /** `best` is the highest level it may climb to: the first, or where a lost device left it. */
  constructor(private readonly levels: Level[], private readonly best: number) {
    this.ratios = levels.map((l, i) => costRatio(l, levels[i + 1] ?? l));
  }

  /**
   * The level for the next window, from the window just closed at `level`: the GPU's
   * p95 milliseconds per frame if timed, and the budget asked for, if any.
   */
  judge(level: number, gpu: number | undefined, budget?: number, period = 1000 / 60): number {
    this.sinceUp++;
    if (gpu === undefined || !Number.isFinite(gpu) || gpu <= 0) {
      this.over = 0;
      this.room = 0;
      return level;
    }
    if (this.settling > 0) {
      // The window after a change holds the change itself.
      this.settling--;
      return level;
    }
    const target = budget ?? Math.min(BUDGET, 0.85 * period);
    if (this.opening) {
      this.opening = false;
      // Take one rebuild on a fast GPU instead of climbing through every level.
      if (level > this.best && gpu * costRatio(this.levels[this.best], this.levels[level]) <= MARGIN * target) {
        return this.move(this.best);
      }
    }
    if (gpu > target) {
      this.room = 0;
      if (++this.over < OVER || level >= this.ratios.length - 1) return level;
      if (this.sinceUp <= FAILED && level === this.upTo && this.upFrom > 0) {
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
    this.upTo = level - 1;
    return this.move(level - 1);
  }

  /**
   * Forgets the windows in progress and the last step up, after a change it did not make:
   * the quality or frame rate chosen by hand, a new size, a fresh fire, a hidden tab.
   */
  reset(): void {
    this.opening = false;
    this.over = 0;
    this.room = 0;
    this.sinceUp = Infinity;
    this.upFrom = 0;
    this.upTo = -1;
    this.settling = 1;
  }

  private move(level: number): number {
    this.over = 0;
    this.room = 0;
    this.settling = 1;
    return level;
  }
}
