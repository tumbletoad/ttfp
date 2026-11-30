// Choosing the quality level from how well the frames keep up.

/** What one window of about a second showed. */
export interface Window {
  /** Frames a second the fire drew. */
  rate: number;
  /** Frames a second asked for: 60 when capped, else the display's own. */
  target: number;
  /** Mean GPU milliseconds per frame over the last timing window, where passes are timed. */
  gpu?: number;
  /** Most GPU milliseconds per frame asked for, to keep a laptop cool. */
  budget?: number;
}

/**
 * A level down when the fire falls short, a level up after it has kept up long. A short
 * cadence is first put down to its cause. Where the GPU can be timed, it is sampled, and
 * a GPU with time to spare leaves the level as it is. Where it cannot, a step down is a
 * trial: if the cadence does not rise, the step is undone. Either way the cadence found
 * is taken as what the display gives, so a healthy 50 Hz display keeps its quality.
 */
export class Governor {
  /** The cadence the display gives whatever the level, once a short cadence has shown it. */
  private ceiling: number | undefined;
  /** The rate before a step down taken without the GPU's time. */
  private trial: number | undefined;
  private calm = 0;
  /** Whether the GPU is to be timed, to tell why the cadence fell short. */
  sampling = false;

  constructor(private readonly levels: number) {}

  /** Forgets what it has found, when the rate or the quality asked for changes. */
  restart(): void {
    this.ceiling = undefined;
    this.trial = undefined;
    this.calm = 0;
    this.sampling = false;
  }

  /** The level for the next window, from the `level` the last one ran at. `timeable` says whether the GPU can be timed. */
  judge(level: number, w: Window, timeable: boolean): number {
    const { rate, gpu, budget } = w;
    if (this.ceiling !== undefined && rate > this.ceiling) this.ceiling = rate;
    if (this.trial !== undefined) {
      const before = this.trial;
      this.trial = undefined;
      if (rate < 1.05 * before) {
        // A lower quality drew no more frames: the cadence is the display's or this side's.
        this.ceiling = Math.max(before, rate);
        this.calm = 0;
        return level - 1;
      }
    }
    const aim = Math.min(w.target, this.ceiling ?? Infinity);
    const frame = 1000 / aim;
    const allowed = budget ?? 0.85 * frame;
    const slow = rate < 0.9 * aim;
    if (slow && gpu === undefined && timeable) {
      // Time the GPU, and judge once its times come in.
      this.sampling = true;
      this.calm = 0;
      return level;
    }
    const behind = gpu === undefined ? slow : gpu > allowed || (slow && gpu > 0.6 * frame);
    if (behind) {
      this.calm = 0;
      if (level >= this.levels - 1) return level;
      if (gpu === undefined) this.trial = rate;
      return level + 1;
    }
    if (slow) {
      // The GPU has time to spare: the cadence is not its doing.
      this.ceiling = rate;
      this.calm = 0;
      return level;
    }
    this.sampling = false;
    if (level > 0 && ++this.calm > 20 && (gpu === undefined || gpu < 0.5 * allowed)) {
      this.calm = 0;
      return level - 1;
    }
    return level;
  }
}
