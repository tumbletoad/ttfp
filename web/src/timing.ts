// GPU time per pass from timestamp queries, where the device has them. Each frame
// writes its passes' timestamps, resolves them once, and reads them back a few frames
// later, so nothing waits on the GPU.

export const LABELS = ['sources', 'sides', 'front', 'sparks', 'light', 'frame', 'composite', 'bloom', 'tone'] as const;
export type Label = (typeof LABELS)[number];

const SLOTS = 64;
const RING = 4;

export interface Report {
  /** Mean milliseconds per frame for each label, over the last report window. */
  passes: Record<string, number>;
  /** GPU milliseconds per frame: mean, 99th percentile and most, and every frame's. */
  all: number[];
  mean: number;
  p99: number;
  max: number;
  frames: number;
}

export class Timing {
  private readonly set: GPUQuerySet;
  private readonly resolve: GPUBuffer;
  private readonly reads: GPUBuffer[] = [];
  private readonly busy: boolean[] = [];
  private readonly labels: Label[][] = [];
  private used = 0;
  private current: Label[] = [];
  private ring = 0;
  private readonly sums = new Map<string, number>();
  private frames: number[] = [];
  private framesInWindow = 0;
  private readonly writes: GPUComputePassTimestampWrites[] = [];
  private readonly reading = new Set<Promise<void>>();
  private gcd = 0n;
  /** Called with each frame's times as they are read: its tag, its GPU ms, and each pass's label and ms, NaN where thrown out. */
  onFrame: ((tag: number, ms: number, labels: Label[], each: number[]) => void) | undefined;

  constructor(device: GPUDevice) {
    this.set = device.createQuerySet({ type: 'timestamp', count: SLOTS });
    this.resolve = device.createBuffer({ size: 8 * SLOTS, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
    for (let i = 0; i < RING; i++) {
      this.reads.push(device.createBuffer({ size: 8 * SLOTS, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }));
      this.busy.push(false);
      this.labels.push([]);
    }
    for (let i = 0; i < SLOTS / 2; i++) {
      this.writes.push({ querySet: this.set, beginningOfPassWriteIndex: 2 * i, endOfPassWriteIndex: 2 * i + 1 });
    }
  }

  /** Whether passes are timed now: for the meter, or when asked for. */
  enabled = true;

  /** The timestamp writes for the next pass, or none once the frame's slots are used. */
  pass(label: Label): GPUComputePassTimestampWrites | undefined {
    if (!this.enabled || this.used >= SLOTS / 2) return undefined;
    this.current.push(label);
    return this.writes[this.used++];
  }

  /**
   * The greatest common divisor of every raw timestamp read, ns, or null before the first:
   * 65536 where Chrome rounds them to 2^16 ns.
   */
  get quantumNs(): number | null {
    return this.gcd === 0n ? null : Number(this.gcd);
  }

  /** Resolves this frame's timestamps at the end of its last encoder. `tag` comes back with its times. */
  finish(encoder: GPUCommandEncoder, tag = -1): (() => void) | undefined {
    const n = this.used;
    this.used = 0;
    const labels = this.current;
    this.current = [];
    if (n === 0) return undefined;
    const slot = this.ring;
    if (this.busy[slot]) return undefined;
    this.ring = (this.ring + 1) % RING;
    encoder.resolveQuerySet(this.set, 0, 2 * n, this.resolve, 0);
    encoder.copyBufferToBuffer(this.resolve, 0, this.reads[slot], 0, 16 * n);
    this.labels[slot] = labels;
    this.busy[slot] = true;
    // Only a frame a record asked for gets its passes' times one by one and a wait at the
    // record's end, so the page costs what it did when nobody records.
    const tagged = tag >= 0 && this.onFrame !== undefined;
    return () => {
      const buf = this.reads[slot];
      const read = buf.mapAsync(GPUMapMode.READ).then(() => {
        const t = new BigInt64Array(buf.getMappedRange(0, 16 * n));
        let total = 0;
        let valid = 0;
        const each: number[] | undefined = tagged ? [] : undefined;
        for (let i = 0; i < n; i++) {
          const ms = Number(t[2 * i + 1] - t[2 * i]) / 1e6;
          const kept = ms >= 0 && ms <= 1000;
          each?.push(kept ? ms : NaN);
          if (!kept) continue;
          total += ms;
          valid++;
          const l = this.labels[slot][i];
          this.sums.set(l, (this.sums.get(l) ?? 0) + ms);
        }
        if (tagged && this.gcd !== 1n) {
          for (let i = 0; i < 2 * n; i++) this.gcd = gcd(this.gcd, t[i] < 0n ? -t[i] : t[i]);
        }
        buf.unmap();
        this.busy[slot] = false;
        // A frame whose every pass was thrown out was not timed at all.
        if (valid === 0) return;
        this.frames.push(total);
        this.framesInWindow++;
        if (each) this.onFrame?.(tag, total, labels, each);
      }, () => {
        this.busy[slot] = false;
      });
      if (tagged) {
        this.reading.add(read);
        void read.finally(() => this.reading.delete(read));
      }
    };
  }

  /** Waits for the times still being read of every frame a record asked for. */
  async drain(): Promise<void> {
    await Promise.all(this.reading);
  }

  /** The GPU times since the last report, and starts a new window. */
  report(): Report | undefined {
    const n = this.framesInWindow;
    if (n === 0) return undefined;
    const passes: Record<string, number> = {};
    for (const [k, v] of this.sums) passes[k] = v / n;
    const sorted = this.frames.slice().sort((a, b) => a - b);
    const mean = sorted.reduce((a, b) => a + b, 0) / sorted.length;
    const r: Report = {
      all: this.frames,
      passes,
      mean,
      p99: sorted[Math.min(sorted.length - 1, Math.floor(0.99 * sorted.length))],
      max: sorted[sorted.length - 1],
      frames: n,
    };
    this.sums.clear();
    this.frames = [];
    this.framesInWindow = 0;
    return r;
  }

  /** Drops what was timed so far, so that what is read next was timed from now on. */
  forget(): void {
    this.sums.clear();
    this.frames = [];
    this.framesInWindow = 0;
  }

  /** Mean GPU milliseconds per frame since the last call, without clearing the report. */
  recent(): number | undefined {
    if (this.frames.length === 0) return undefined;
    return this.frames.reduce((a, b) => a + b, 0) / this.frames.length;
  }
}

function gcd(a: bigint, b: bigint): bigint {
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}
