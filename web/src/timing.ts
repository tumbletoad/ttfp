// GPU time per pass from timestamp queries, where the device has them. Each frame
// writes its passes' timestamps, resolves them in a command buffer of their own just
// before the next frame's first pass, and reads them back a few frames later, so
// nothing waits on the GPU. With `profile` it also times the stages inside
// each pass: by timestamps written between them where the browser allows it, else by
// giving each stage a pass of its own.

export const LABELS = ['sources', 'front', 'sparks', 'light', 'frame', 'composite', 'bloom', 'tone'] as const;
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
  /** Mean milliseconds per frame for each label's span, over the last report window. */
  passes: Record<string, number>;
  /** GPU milliseconds per frame, the union of its timed spans: mean, 99th percentile and most, and every frame's. */
  all: number[];
  mean: number;
  p99: number;
  max: number;
  frames: number;
}

/**
 * A frame's times as read, for a frame a record asked for: its tag; the sum of its
 * stretches' spans and the union of them, ms; and each stretch with its span and its own
 * time (see `sweep`). Times that were not taken are NaN: past the frame's queries, a busy
 * readback ring, or a reading out of bounds. The sum and the union cover the stretches
 * that were.
 */
export type FrameTimes = (tag: number, sum: number, union: number, stretches: readonly Stretch[], span: number[], own: number[]) => void;

/**
 * The length of the union of the intervals `[begin[i], end[i]]`, i < n, leaving out NaN
 * ones. A GPU may run passes side by side, so their spans overlap and their sum is more
 * than the time they took together. With `own`, also each interval's own time: every
 * instant is shared evenly among the intervals running at it, so the own times add up to
 * the union. NaN for an interval left out. `points` is scratch of at least 2n.
 */
export function sweep(begin: ArrayLike<number>, end: ArrayLike<number>, n: number, points: Float64Array, own?: number[]): number {
  if (!own) return merged(begin, end, n, points);
  let k = 0;
  for (let i = 0; i < n; i++) {
    own[i] = Number.isNaN(begin[i]) || Number.isNaN(end[i]) ? NaN : 0;
    if (!(end[i] > begin[i])) continue;
    points[k++] = begin[i];
    points[k++] = end[i];
  }
  for (let i = 1; i < k; i++) {
    const x = points[i];
    let j = i - 1;
    for (; j >= 0 && points[j] > x; j--) points[j + 1] = points[j];
    points[j + 1] = x;
  }
  let union = 0;
  for (let p = 0; p + 1 < k; p++) {
    const a = points[p];
    const b = points[p + 1];
    if (b <= a) continue;
    let running = 0;
    for (let i = 0; i < n; i++) if (begin[i] <= a && end[i] >= b) running++;
    if (running === 0) continue;
    union += b - a;
    const share = (b - a) / running;
    for (let i = 0; i < n; i++) if (begin[i] <= a && end[i] >= b) own[i] += share;
  }
  return union;
}

/** The union alone, for a frame nobody records: the intervals in order of their begins, merged. */
function merged(begin: ArrayLike<number>, end: ArrayLike<number>, n: number, points: Float64Array): number {
  let k = 0;
  for (let i = 0; i < n; i++) {
    if (!(end[i] > begin[i])) continue;
    let j = k++;
    for (; j > 0 && points[2 * j - 2] > begin[i]; j--) {
      points[2 * j] = points[2 * j - 2];
      points[2 * j + 1] = points[2 * j - 1];
    }
    points[2 * j] = begin[i];
    points[2 * j + 1] = end[i];
  }
  if (k === 0) return 0;
  let union = 0;
  let from = points[0];
  let to = points[1];
  for (let j = 1; j < k; j++) {
    if (points[2 * j] > to) {
      union += to - from;
      from = points[2 * j];
    }
    to = Math.max(to, points[2 * j + 1]);
  }
  return union + to - from;
}

export class Timing {
  private readonly set: GPUQuerySet;
  private readonly count: number;
  private readonly resolve: GPUBuffer;
  private readonly reads: GPUBuffer[] = [];
  private readonly busy: boolean[] = [];
  private used = 0;
  private incomplete = false;
  // A reset can come before the frame is resolved or while its buffer is mapping.
  private generation = 0;
  private frameGeneration = 0;
  /** The tag of the frame that ended, until its timestamps are resolved. */
  private ended: number | undefined;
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
  /**
   * The mean of the last report window. The meter shows it until the next window's first
   * frame is read, a few frames after the report, so the GPU time does not blink out.
   */
  private previous: number | undefined;
  private readonly writes: GPUComputePassTimestampWrites[] = [];
  private readonly reading = new Set<Promise<void>>();
  private gcd = 0n;
  private readonly wholes = new Map<string, Stretch>();
  /** A frame's begins and ends, ns, and the sweep's scratch, made once so a frame allocates none. */
  private begin: Float64Array;
  private end: Float64Array;
  private points: Float64Array;
  /** With `method`: the stages it could not time, by name. */
  readonly unavailable = new Map<string, Unavailable>();
  /** Called with the times of each frame a record asked for, and with NaN for one not read. */
  onFrame: FrameTimes | undefined;

  /** `method` times the stages inside the passes too, with queries and readbacks to match. */
  constructor(private readonly device: GPUDevice, readonly method?: Method) {
    // At 7680×4320 a full timber redraw takes 8×9 tile pairs. Budget the ordinary
    // frame for three moving steps and two rebuilds, plus the solver and draw.
    this.count = method ? 1024 : 1536;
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
    this.begin = new Float64Array(this.count);
    this.end = new Float64Array(this.count);
    this.points = new Float64Array(2 * this.count);
  }

  /** Whether passes are timed now: for the meter, or when asked for. */
  enabled = true;

  /** The size of the query set and of the readback ring. */
  get queries(): { count: number; ring: number } {
    return { count: this.count, ring: this.reads.length };
  }

  /** Motion and layout passes join the next draw, even when submitted separately. */
  readonly event = (name: string) => this.pass(`event/${name}`);

  /** The timestamp writes for the next pass, or none once the frame's queries are used. */
  pass(label: string): GPUComputePassTimestampWrites | undefined {
    this.flush();
    if (!this.enabled || (!this.method && this.used === this.count)) {
      // A rebuild can straddle a timing change or use up the queries before the draw.
      this.incomplete = true;
      return undefined;
    }
    if (this.used === 0) this.frameGeneration = this.generation;
    if (!this.method) {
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

  /** Ends this frame's timestamps. `tag` comes back with its times, once `flush` has resolved them. */
  finish(tag = -1): void {
    this.ended = tag;
  }

  /**
   * Resolves the timestamps of the frame that ended, in a command buffer of its own that is
   * submitted at once, and reads them: before the next frame's first pass, or where no
   * frame may follow.
   */
  flush(): void {
    const tag = this.ended;
    if (tag === undefined) return;
    this.ended = undefined;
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
    const slot = this.ring;
    if (n === 0 || this.incomplete || this.busy[slot]) {
      this.incomplete = false;
      if (tagged && stretches.length) this.onFrame?.(tag, NaN, NaN, stretches, stretches.map(() => NaN), stretches.map(() => NaN));
      return;
    }
    this.ring = (this.ring + 1) % this.reads.length;
    const encoder = this.device.createCommandEncoder();
    const bytes = 8 * n;
    encoder.resolveQuerySet(this.set, 0, n, this.resolve, 0);
    encoder.copyBufferToBuffer(this.resolve, 0, this.reads[slot], 0, bytes);
    this.device.queue.submit([encoder.finish()]);
    this.labels[slot] = labels;
    this.busy[slot] = true;
    const buf = this.reads[slot];
    const generation = this.frameGeneration;
    const read = buf.mapAsync(GPUMapMode.READ, 0, bytes).then(() => {
      // A record still gets its frame even if the live meter and governor have reset.
      const live = generation === this.generation;
      const t = new BigInt64Array(buf.getMappedRange(0, bytes));
      let total = 0;
      let valid = 0;
      const staged = this.method !== undefined;
      const each: number[] | undefined = tagged || staged ? [] : undefined;
      const count = staged ? spans.length : n / 2;
      if (count > this.begin.length) {
        this.begin = new Float64Array(count);
        this.end = new Float64Array(count);
        this.points = new Float64Array(2 * count);
      }
      for (let i = 0; i < count; i++) {
        const s = staged ? spans[i] : undefined;
        const b = s ? s.begin : 2 * i;
        // A double holds a stamp to the nanosecond up to 2^53 ns, 104 days, and to a few ns long after.
        this.begin[i] = b < 0 ? NaN : Number(t[b]);
        this.end[i] = b < 0 ? NaN : Number(t[s ? s.end : 2 * i + 1]);
        let ms = (this.end[i] - this.begin[i]) / 1e6;
        if (ms < 0 || ms > 1000) ms = NaN;
        each?.push(ms);
        if (Number.isNaN(ms)) {
          this.begin[i] = NaN;
          continue;
        }
        total += ms;
        valid++;
        if (live && !staged) {
          const l = this.labels[slot][i];
          this.sums.set(l, (this.sums.get(l) ?? 0) + ms);
        }
      }
      const own: number[] | undefined = tagged ? [] : undefined;
      const union = sweep(this.begin, this.end, count, this.points, own) / 1e6;
      if (own) for (let i = 0; i < count; i++) own[i] /= 1e6;
      if (tagged && this.gcd !== 1n) {
        for (let i = 0; i < n; i++) this.gcd = gcd(this.gcd, t[i] < 0n ? -t[i] : t[i]);
      }
      buf.unmap();
      this.busy[slot] = false;
      // Without `profile` a frame counts with the passes that were read, as it always has;
      // with it, only when every stretch was, so the meter and the governor see whole frames.
      const counted = live && (staged ? count > 0 && valid === count : valid > 0);
      if (staged && counted) spans.forEach((s, i) => this.sums.set(s.name, (this.sums.get(s.name) ?? 0) + (each as number[])[i]));
      // The frame's GPU time is the union: the time some pass of it ran.
      if (counted) {
        this.frames.push(union);
        this.framesInWindow++;
      }
      if (tagged) this.onFrame?.(tag, valid > 0 ? total : NaN, valid > 0 ? union : NaN, stretches, each as number[], own as number[]);
    }, () => {
      this.busy[slot] = false;
      if (tagged) this.onFrame?.(tag, NaN, NaN, stretches, stretches.map(() => NaN), stretches.map(() => NaN));
    });
    if (tagged) {
      this.reading.add(read);
      void read.finally(() => this.reading.delete(read));
    }
  }

  /** Waits for the times of every frame a record asked for: the one that ended, and those still being read. */
  async drain(): Promise<void> {
    this.flush();
    await Promise.all(this.reading);
  }

  /** The GPU times since the last report, and starts a new window. */
  report(): Report | undefined {
    const n = this.framesInWindow;
    if (n === 0) {
      this.previous = undefined;
      return undefined;
    }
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
    this.previous = mean;
    return r;
  }

  /** Drops what was timed so far, so that what is read next was timed from now on. */
  forget(): void {
    this.generation++;
    this.sums.clear();
    this.frames = [];
    this.framesInWindow = 0;
    this.previous = undefined;
  }

  /**
   * Mean GPU milliseconds per frame in this report window, without clearing it: until its
   * first frame is read, the last window's; nothing after `forget` or a window with no frame.
   */
  recent(): number | undefined {
    if (this.frames.length === 0) return this.previous;
    return this.frames.reduce((a, b) => a + b, 0) / this.frames.length;
  }
}

function gcd(a: bigint, b: bigint): bigint {
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}
