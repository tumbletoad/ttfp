// GPU time per pass from timestamp queries, where the device has them. Each frame
// writes its passes' timestamps, resolves them once, and reads them back a few frames
// later, so nothing waits on the GPU. With `profile` it also times the stages inside
// each pass: by timestamps written between them where the browser allows it, else by
// giving each stage a pass of its own.

export const LABELS = ['sources', 'sides', 'front', 'sparks', 'light', 'frame', 'composite', 'bloom', 'tone'] as const;
export type Label = (typeof LABELS)[number];

/** How `profile` times the stages inside a pass: timestamps between them, or a pass each. */
export type Method = 'inside' | 'split';

/** The feature that lets a pass write timestamps between its commands, in Chromium. */
export const INSIDE: GPUFeatureName = 'chromium-experimental-timestamp-query-inside-passes' as GPUFeatureName;

/** Where the GPU work of the step and the frame is encoded: passes named for timing, and with `profile` the stages in them. */
export interface Passes {
  compute(encoder: GPUCommandEncoder, label: Label): GPUComputePassEncoder;
  render(encoder: GPUCommandEncoder, label: Label, view: GPUTextureView, load: GPULoadOp): GPURenderPassEncoder;
  /**
   * Where the stage `name` begins in `pass`, before any of its work. The first stage of a
   * pass names the pass's own time. Returns the pass to go on in: with `profile=split` a
   * new compute pass; without `profile` the same, and nothing else happens. A render
   * pass is split only by timestamps inside it: ended and loaded again, its target's
   * store and load changed the composite's time 13-fold on a tiled GPU (Apple M6).
   */
  stage<P extends GPUComputePassEncoder | GPURenderPassEncoder>(pass: P, name: string): P;
}

/** A named stretch of a frame's GPU work: a pass of its own, or a stage inside one. */
export interface Stretch {
  readonly name: string;
  readonly whole: boolean;
}

/** A stretch between two of the frame's timestamps, or -1 for both if it got no queries. */
interface Span extends Stretch {
  name: string;
  whole: boolean;
  begin: number;
  end: number;
}

/** The pass the stages that follow belong to. */
interface Open {
  encoder: GPUCommandEncoder;
  pass: GPUComputePassEncoder | GPURenderPassEncoder;
  span: Span;
  staged: boolean;
  render: boolean;
}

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

/**
 * A frame's times as read: its tag, its GPU ms, and each stretch with its ms. Times that
 * were not taken are NaN: past the frame's queries, a busy readback ring, or a reading
 * out of bounds.
 */
export type FrameTimes = (tag: number, ms: number, stretches: readonly Stretch[], each: number[]) => void;

export class Timing {
  private readonly set: GPUQuerySet;
  private readonly count: number;
  private readonly resolve: GPUBuffer;
  private readonly reads: GPUBuffer[] = [];
  private readonly busy: boolean[] = [];
  private used = 0;
  private spans: Span[] = [];
  private open: Open | undefined;
  private ring = 0;
  private readonly sums = new Map<string, number>();
  private frames: number[] = [];
  private framesInWindow = 0;
  private readonly writes: GPUComputePassTimestampWrites[] = [];
  private readonly reading = new Set<Promise<void>>();
  private gcd = 0n;
  /** Called with each frame's times as they are read, and with NaN for a frame not read. */
  onFrame: FrameTimes | undefined;

  /** `method` times the stages inside the passes too, with queries and readbacks to match. */
  constructor(device: GPUDevice, readonly method?: Method) {
    // Up to 3 steps of 27 stages and a frame's 7, 2 queries each, with room to spare.
    this.count = method ? 1024 : 64;
    const ring = method ? 8 : 4;
    this.set = device.createQuerySet({ type: 'timestamp', count: this.count });
    this.resolve = device.createBuffer({ size: 8 * this.count, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
    for (let i = 0; i < ring; i++) {
      this.reads.push(device.createBuffer({ size: 8 * this.count, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }));
      this.busy.push(false);
    }
    for (let i = 0; i < this.count / 2; i++) {
      this.writes.push({ querySet: this.set, beginningOfPassWriteIndex: 2 * i, endOfPassWriteIndex: 2 * i + 1 });
    }
  }

  /** Whether passes are timed now: for the meter, or when asked for. */
  enabled = true;

  /** The size of the query set and of the readback ring. */
  get queries(): { count: number; ring: number } {
    return { count: this.count, ring: this.reads.length };
  }

  /** The timestamp writes for the next pass, or none once the frame's queries are used. */
  pass(label: string): GPUComputePassTimestampWrites | undefined {
    if (!this.enabled) return undefined;
    if (this.used + 2 > this.count) {
      this.spans.push({ name: label, begin: -1, end: -1, whole: true });
      return undefined;
    }
    // Stages timed inside a pass take one query each, so a pass may start at an odd one.
    const writes = this.used % 2 === 0 ? this.writes[this.used / 2] : { querySet: this.set, beginningOfPassWriteIndex: this.used, endOfPassWriteIndex: this.used + 1 };
    this.spans.push({ name: label, begin: this.used, end: this.used + 1, whole: true });
    this.used += 2;
    return writes;
  }

  /** With `method`: the pass just begun, which the stages that follow cut up. */
  began(encoder: GPUCommandEncoder, pass: GPUComputePassEncoder | GPURenderPassEncoder, render = false): void {
    const span = this.spans[this.spans.length - 1];
    this.open = this.enabled && span ? { encoder, pass, span, staged: false, render } : undefined;
  }

  /** With `method`: where the stage `name` begins in the open pass. See `Passes.stage`. */
  stage<P extends GPUComputePassEncoder | GPURenderPassEncoder>(pass: P, name: string): P {
    const o = this.open;
    if (!o || o.pass !== pass || (o.render && this.method === 'split')) return pass;
    if (!o.staged) {
      o.staged = true;
      o.span.name = name;
      o.span.whole = false;
      return pass;
    }
    if (this.method === 'inside') {
      if (o.span.begin < 0 || this.used + 1 > this.count) {
        // Out of queries, the pass's last span would hold two stages: it is not used.
        o.span.begin = -1;
        o.span = { name, begin: -1, end: -1, whole: false };
        this.spans.push(o.span);
        return pass;
      }
      const at = this.used++;
      (pass as unknown as { writeTimestamp(set: GPUQuerySet, i: number): void }).writeTimestamp(this.set, at);
      const next: Span = { name, begin: at, end: o.span.end, whole: false };
      o.span.end = at;
      o.span = next;
      this.spans.push(next);
      return pass;
    }
    pass.end();
    const timestampWrites = this.pass(name);
    const span = this.spans[this.spans.length - 1];
    span.whole = false;
    const next = o.encoder.beginComputePass({ label: name, timestampWrites });
    this.open = { ...o, pass: next, span };
    return next as P;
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
    const spans = this.spans;
    this.used = 0;
    this.spans = [];
    this.open = undefined;
    if (spans.length === 0) return undefined;
    // Only a frame a record asked for gets its passes' times one by one and a wait at the
    // record's end, so the page costs what it did when nobody records.
    const tagged = tag >= 0 && this.onFrame !== undefined;
    const slot = this.ring;
    if (n === 0 || this.busy[slot]) {
      if (tagged) this.onFrame?.(tag, NaN, spans, spans.map(() => NaN));
      return undefined;
    }
    this.ring = (this.ring + 1) % this.reads.length;
    encoder.resolveQuerySet(this.set, 0, n, this.resolve, 0);
    encoder.copyBufferToBuffer(this.resolve, 0, this.reads[slot], 0, 8 * n);
    this.busy[slot] = true;
    return () => {
      const buf = this.reads[slot];
      const read = buf.mapAsync(GPUMapMode.READ).then(() => {
        const t = new BigInt64Array(buf.getMappedRange(0, 8 * n));
        let total = 0;
        let valid = 0;
        const each: number[] | undefined = tagged ? [] : undefined;
        for (const s of spans) {
          let ms = s.begin < 0 ? NaN : Number(t[s.end] - t[s.begin]) / 1e6;
          if (ms < 0 || ms > 1000) ms = NaN;
          each?.push(ms);
          if (Number.isNaN(ms)) continue;
          total += ms;
          valid++;
          this.sums.set(s.name, (this.sums.get(s.name) ?? 0) + ms);
        }
        if (tagged && this.gcd !== 1n) {
          for (let i = 0; i < n; i++) this.gcd = gcd(this.gcd, t[i] < 0n ? -t[i] : t[i]);
        }
        buf.unmap();
        this.busy[slot] = false;
        // A frame whose every pass was thrown out was not timed at all.
        if (valid > 0) {
          this.frames.push(total);
          this.framesInWindow++;
        }
        if (each) this.onFrame?.(tag, valid > 0 ? total : NaN, spans, each);
      }, () => {
        this.busy[slot] = false;
        if (tagged) this.onFrame?.(tag, NaN, spans, spans.map(() => NaN));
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
