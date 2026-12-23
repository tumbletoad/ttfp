// Choosing the quality level from GPU time and the draw period.

/** The share of a frame's period the GPU may take. */
const SHARE = 0.7;
/** The same on battery, so the machine stays cool and lasts. */
const ON_BATTERY = 0.25;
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

/** A retry in one tab must respect the lower quality another tab already needs. */
export function recoveryLevel(saved: { losses?: number; level?: number }, last: number, requested = 0): number {
  const floor = (saved.losses ?? 0) > 0 ? saved.level ?? 0 : 0;
  return Math.min(last, Math.max(requested, floor));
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
 * that fails doubles the wait before the next try. A level that ran steadily gets
 * one retry before a failure raises its ratio. The target is a share of the draw
 * period or the budget asked for. A window without GPU times breaks a run.
 */
export class Governor {
  private readonly costs: { nominal: number; ratio: number; missed: number }[];
  private over = 0;
  private room = 0;
  private windowsInBudget = 0;
  private stableLevel = Infinity;
  private wait = WAIT;
  private sinceUp = Infinity;
  /** The GPU's time at the level the last step up left, and the level it went to. */
  private upFrom = 0;
  private upTo = -1;
  private settling = 0;
  /** Unknown until the first timed window. */
  private battery?: boolean;
  /** The level this visit had on the other power source, or would start at there. */
  private elsewhere: number;

  /**
   * `best` is the highest level it may climb to: the first, or where a lost device left it.
   * `settled` is the level the last visit left, and then the one this visit leaves. A step
   * down counts at once, a better level only after it held. `unplugged` is the same on battery,
   * once a visit has found it.
   */
  constructor(levels: Level[], private readonly best: number, public settled = 0, public unplugged?: number) {
    this.costs = costRatios(levels).map(nominal => ({ nominal, ratio: nominal, missed: 0 }));
    this.elsewhere = Math.max(best, (unplugged ?? settled) - 1);
  }

  /**
   * The level a visit starts at. A slower GPU need not stutter its way down every time, and
   * one level above the last lets detail lost to a passing load come back over the next visits.
   */
  get start(): number {
    return Math.max(this.best, this.settled - 1);
  }

  /**
   * The level for the next window, from the window just closed at `level`: the GPU's
   * mean milliseconds per frame if timed, and the budget asked for, if any.
   * Pass the cap's period, or the measured one when matching the display.
   * `resting` coals cost half as much as the fire a level has to carry, so their room proves nothing.
   */
  judge(level: number, gpu: number | undefined, budget?: number, period = 1000 / 60, battery = false, resting = false): number {
    this.sinceUp++;
    if (gpu === undefined || !Number.isFinite(gpu) || gpu <= 0) {
      this.windowsInBudget = 0;
      this.over = 0;
      this.room = 0;
      return level;
    }
    const before = this.battery;
    // A budget holds on battery too.
    this.battery = battery && budget === undefined;
    if (this.battery !== (before ?? false)) {
      const back = this.elsewhere;
      this.elsewhere = level;
      // A visit starts at the level for the plug. If it is on battery from the start, that says nothing.
      return this.move(before === undefined ? back : battery ? Math.max(level, back) : Math.min(level, back));
    }
    if (this.settling > 0) {
      // The window after a change holds the change itself.
      this.settling--;
      return level;
    }
    const target = budget ?? (this.battery ? ON_BATTERY : SHARE) * period;
    if (gpu > target) {
      this.windowsInBudget = 0;
      this.room = 0;
      if (++this.over < OVER || level >= this.costs.length - 1) return level;
      if (this.sinceUp <= FAILED && level === this.upTo) {
        if (level >= this.stableLevel) {
          this.stableLevel = Infinity;
        } else if (this.upFrom > 0) {
          // The climb crossed the target. The peak itself may have lasted only two windows.
          const cost = this.costs[level];
          cost.ratio = Math.max(cost.ratio, target / this.upFrom);
          cost.missed = Math.max(cost.missed, target);
        }
        this.wait = Math.min(2 * this.wait, LONGEST_WAIT);
      }
      if (this.battery) this.unplugged = level + 1;
      else this.settled = level + 1;
      return this.move(level + 1);
    }
    this.over = 0;
    if (resting) {
      this.windowsInBudget = 0;
      this.room = 0;
      return level;
    }
    if (++this.windowsInBudget >= WAIT && this.sinceUp > FAILED) {
      this.stableLevel = Math.min(this.stableLevel, level);
      if (this.battery) this.unplugged = Math.min(this.unplugged ?? level, level);
      else this.settled = Math.min(this.settled, level);
    }
    // A longer draw period may already cover every target this climb missed.
    const above = this.costs[level - 1];
    const limit = MARGIN * target;
    const roomAbove = level > this.best && gpu * (limit >= above.missed ? above.nominal : above.ratio) <= limit;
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
   * A new scene, clock or quality breaks the cost comparison. Keep the retry delay
   * if the level just tried still fails, even when a relight interrupts the climb.
   */
  reset(): void {
    this.windowsInBudget = 0;
    this.stableLevel = Infinity;
    this.over = 0;
    this.room = 0;
    this.upFrom = 0;
    this.settling = 1;
  }

  private move(level: number): number {
    this.windowsInBudget = 0;
    this.over = 0;
    this.room = 0;
    this.settling = 1;
    return level;
  }
}
