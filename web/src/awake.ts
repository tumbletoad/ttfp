/** Holds the display on while someone watches the fire. */
export class Awake {
  private wanted = false;
  private asking = false;
  private lock?: WakeLockSentinel;

  constructor(private readonly screen?: WakeLock) {}

  want(on: boolean): void {
    if (on === this.wanted) return;
    this.wanted = on;
    if (on) void this.ask();
    else void this.lock?.release();
  }

  /**
   * Asks for the lock if it is wanted and not held. The browser drops it with a hidden tab,
   * and Safari grants the first one only after a press.
   */
  async ask(): Promise<void> {
    if (!this.wanted || this.asking || this.lock?.released === false) return;
    this.asking = true;
    this.lock = await this.screen?.request('screen').catch(() => undefined);
    this.asking = false;
    if (!this.wanted) void this.lock?.release();
  }
}
