// GPU time per pass from timestamp queries, where the device has them. Each frame
// writes its passes' timestamps, resolves them once, and reads them back a few frames
// later, so nothing waits on the GPU. With `profile` it also times the stages inside
// each pass: by timestamps written between them where the browser allows it, else by
// giving each stage a pass of its own.

export const LABELS = ['sources', 'sides', 'front', 'sparks', 'light', 'march', 'frame', 'composite', 'bloom', 'tone'] as const;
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

/** A stage `profile` cannot time on its own, the pass its time is part of, and why. */
export interface Unavailable {
  name: string;
  within: string;
  reason: string;
}

const NONE: readonly Stretch[] = [];

const WHOLE_RENDER = 'a render pass is not split: ending it and loading its target again changes its cost on a tiled GPU, and this browser cannot write timestamps inside a pass';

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
 * A frame's times as read, for a frame a record asked for: its tag, its GPU ms, and each
 * stretch with its ms. Times that were not taken are NaN: past the frame's queries, a
 * busy readback ring, or a reading out of bounds. `ms` sums the stretches that were.
 */
export type FrameTimes = (tag: number, ms: number, stretches: readonly Stretch[], each: number[]) => void;

export class Timing {
  private readonly set: GPUQuerySet;
  private readonly count: number;
  private readonly resolve: GPUBuffer;
  private readonly reads: GPUBuffer[] = [];
  private readonly busy: boolean[] = [];
  private used = 0;
  /** Without `method`: each pass's label, two queries each, as the page has always timed. */
  private current: string[] = [];
  private readonly labels: string[][] = [];
  /** With `method`: the stretches between the frame's timestamps. */
  private spans: Span[] = [];
  private open: Open | undefined;
  private ring = 0;
  private readonly sums = new Map<string, number>();
  private frames: number[] = [];
  private framesInWindow = 0;
  private readonly writes: GPUComputePassTimestampWrites[] = [];
  private readonly reading = new Set<Promise<void>>();
  private gcd = 0n;
  private readonly wholes = new Map<string, Stretch>();
  /** With `method`: the stages it could not time, by name. */
  readonly unavailable = new Map<string, Unavailable>();
  /** Called with the times of each frame a record asked for, and with NaN for one not read. */
  onFrame: FrameTimes | undefined;

  /** `method` times the stages inside the passes too, with queries and readbacks to match. */
  constructor(device: GPUDevice, readonly method?: Method) {
    // Up to 3 steps of about 35 stages in 2D or 55 in 3D, a frame's 8 and a few passes for changes, 2 queries each.
    this.count = method ? 1024 : 64;
    const ring = method ? 8 : 4;
    this.set = device.createQuerySet({ type: 'timestamp', count: this.count });
    this.resolve = device.createBuffer({ size: 8 * this.count, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
    for (let i = 0; i < ring; i++) {
      this.reads.push(device.createBuffer({ size: 8 * this.count, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }));
      this.busy.push(false);
      this.labels.push([]);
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
    if (!this.method) {
      if (this.used + 2 > this.count) return undefined;
      this.current.push(label);
      const writes = this.writes[this.used / 2];
      this.used += 2;
      return writes;
    }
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
    if (!o || o.pass !== pass) return pass;
    if (o.render && this.method === 'split') {
      if (!this.unavailable.has(name)) this.unavailable.set(name, { name, within: o.span.name, reason: WHOLE_RENDER });
      return pass;
    }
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

  /** The same stretch object for a whole pass each time, so a frame without `profile` makes none. */
  private whole(name: string): Stretch {
    let s = this.wholes.get(name);
    if (!s) {
      s = { name, whole: true };
      this.wholes.set(name, s);
    }
    return s;
  }

  /** Resolves this frame's timestamps at the end of its last encoder. `tag` comes back with its times. */
  finish(encoder: GPUCommandEncoder, tag = -1): (() => void) | undefined {
    const n = this.used;
    this.used = 0;
    const labels = this.current;
    const spans = this.spans;
    if (this.method) {
      this.spans = [];
      this.open = undefined;
    } else {
      this.current = [];
    }
    // Only a frame a record asked for gets its passes' times one by one and a wait at the
    // record's end, so the page costs what it did when nobody records.
    const tagged = tag >= 0 && this.onFrame !== undefined;
    const stretches: readonly Stretch[] = this.method ? spans : tagged ? labels.map((l) => this.whole(l)) : NONE;
    if (n === 0 && stretches.length === 0) return undefined;
    const slot = this.ring;
    if (n === 0 || this.busy[slot]) {
      if (tagged) this.onFrame?.(tag, NaN, stretches, stretches.map(() => NaN));
      return undefined;
    }
    this.ring = (this.ring + 1) % this.reads.length;
    encoder.resolveQuerySet(this.set, 0, n, this.resolve, 0);
    encoder.copyBufferToBuffer(this.resolve, 0, this.reads[slot], 0, 8 * n);
    this.labels[slot] = labels;
    this.busy[slot] = true;
    return () => {
      const buf = this.reads[slot];
      const read = buf.mapAsync(GPUMapMode.READ).then(() => {
        const t = new BigInt64Array(buf.getMappedRange(0, 8 * n));
        let total = 0;
        let valid = 0;
        const staged = this.method !== undefined;
        const each: number[] | undefined = tagged || staged ? [] : undefined;
        const count = staged ? spans.length : n / 2;
        for (let i = 0; i < count; i++) {
          const s = staged ? spans[i] : undefined;
          let ms = s ? (s.begin < 0 ? NaN : Number(t[s.end] - t[s.begin]) / 1e6) : Number(t[2 * i + 1] - t[2 * i]) / 1e6;
          if (ms < 0 || ms > 1000) ms = NaN;
          each?.push(ms);
          if (Number.isNaN(ms)) continue;
          total += ms;
          valid++;
          if (!staged) {
            const l = this.labels[slot][i];
            this.sums.set(l, (this.sums.get(l) ?? 0) + ms);
          }
        }
        if (tagged && this.gcd !== 1n) {
          for (let i = 0; i < n; i++) this.gcd = gcd(this.gcd, t[i] < 0n ? -t[i] : t[i]);
        }
        buf.unmap();
        this.busy[slot] = false;
        // Without `profile` a frame counts with the passes that were read, as it always has;
        // with it, only when every stretch was, so the meter and the governor see whole frames.
        const counted = staged ? count > 0 && valid === count : valid > 0;
        if (staged && counted) spans.forEach((s, i) => this.sums.set(s.name, (this.sums.get(s.name) ?? 0) + (each as number[])[i]));
        if (counted) {
          this.frames.push(total);
          this.framesInWindow++;
        }
        if (tagged) this.onFrame?.(tag, valid > 0 ? total : NaN, stretches, each as number[]);
      }, () => {
        this.busy[slot] = false;
        if (tagged) this.onFrame?.(tag, NaN, stretches, stretches.map(() => NaN));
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
