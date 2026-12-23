// A record of the page's own loop as a user gets it, for a benchmark. It watches the
// frames the loop draws and skips and the changes it makes; it never paces, stops or
// replaces the loop.

import type { Tending } from './fire';
import type { Params } from './life';
import type { Fps } from './pace';
import { type CpuSpans, type CpuStage, spread } from './profile';
import type { Brightness } from './render';
import type { Opening } from './scene';
import type { Volume } from './volume';
import type { Method, Timing, Unavailable } from './timing';

/** One display frame: a `requestAnimationFrame` callback of the loop. */
export interface RecordFrame {
  /** The callback's timestamp, ms after the first frame of the record. */
  t: number;
  /** Whether the frame was drawn or skipped to hold the chosen frame rate. */
  drawn: boolean;
  /** Solver steps the frame ran. */
  steps: number;
  /** Milliseconds of JavaScript to step and draw, or null when skipped. */
  cpuMs: number | null;
  /**
   * GPU milliseconds of the passes the frame encoded, as the union of their spans: the
   * time some pass of it ran. Null when they were not timed.
   */
  gpuMs: number | null;
  /** The sum of the same spans, more than `gpuMs` where the GPU runs passes side by side. */
  gpuSumMs: number | null;
}

/** How the page runs and what it draws at a moment. */
export type RecordState = Volume['size'] & {
  fps: Fps;
  quality: 'auto' | 'high' | 'medium' | 'low';
  brightness: Brightness;
  /** The quality level, 0 the best, and its render scale. */
  level: number;
  scale: number;
  /** The canvas's backing size, the window's viewport, both in device pixels, and the ratio of device to CSS pixels. */
  canvas: [number, number];
  viewport: [number, number];
  dpr: number;
  visibility: DocumentVisibilityState;
  meter: boolean;
  /** Whether the page timed its passes: under Auto, with a budget, `timing`, or the meter. */
  timed: boolean;
};

export type RecordChange =
  | { kind: 'level'; from: number; to: number; gpuMs: number | null }
  | ({ kind: 'state' } & RecordState)
  | ({ kind: 'tending' } & Tending)
  | ({ kind: 'params' } & Params)
  | { kind: 'relight'; key: [number, number]; opening: Opening | 'restored'; params: Params; hours: number }
  | { kind: 'pause' }
  | { kind: 'error'; message: string };
/**
 * A change, when it happened, ms after the record's first frame, and the index of the
 * first frame that runs with it: the frame being drawn for a change made before its
 * draw (a resize), else the next one (a level the governor chose after drawing). Errors
 * and pauses before the first frame are kept at `t` 0 and `frame` 0.
 */
export type RecordEvent = { t: number; frame: number } & RecordChange;

export interface Recording {
  schema: 2;
  /** The build: its commit, with `-dirty` for uncommitted changes, and whether it is the dev build. */
  build: { version: string; dev: boolean };
  url: string;
  userAgent: string;
  adapter: { vendor?: string; architecture?: string; description?: string };
  /** The page's clock: whether it is cross-origin isolated, and the smallest step it was seen to take, ms. */
  clock: { isolated: boolean; stepMs: number };
  /** Seconds asked for, and from the first frame to the last. */
  seconds: number;
  duration: number;
  /** `performance.now()` at the first frame. */
  startedAt: number;
  /** Initial seed (null if drawn), opening, key, fire parameters, tending choices and age in seconds. */
  fire: {
    seed: number | null;
    opening: Opening | 'restored';
    key: [number, number];
    params: Params & Tending;
    substeps: number;
    age: number;
  };
  start: RecordState;
  end: RecordState;
  frames: RecordFrame[];
  /** Level, state, parameter and tending changes, fresh fires, pauses and errors in order. A state event follows each level event. */
  events: RecordEvent[];
  gpu: {
    /** Whether the device has timestamp queries at all. */
    available: boolean;
    /** The greatest common divisor of every raw timestamp read, ns: 65536 where Chrome rounds them to 2^16 ns. */
    quantumNs: number | null;
    /** Drawn frames with every pass, or with `profile` every stage, timed: these have `gpuMs`. */
    framesTimed: number;
    /** Drawn frames with some of their times missing: no `gpuMs`, and left out of `passes` and `bySteps`. */
    framesPartial: number;
    /** Drawn frames with no GPU time: timing off, or the readback ring still busy. */
    framesUntimed: number;
    /**
     * Mean GPU milliseconds per timed frame: the sum of the spans, their union (`gpuMs`), and
     * the difference, the time passes ran side by side. NaN with no timed frame.
     */
    frame: { sumMs: number; unionMs: number; overlapMs: number };
    /** Mean milliseconds per timed frame of each pass's span, or with `profile` each stage's. */
    passes: Record<string, number>;
    /** The same for their own times, which add up to `frame.unionMs`. See `GpuStage.own`. */
    own: Record<string, number>;
    /** The timed frames by their solver steps, the spans' and own ms of each pass or stage summed over them, and the frames' sum and union. */
    bySteps: { steps: number; frames: number; ms: Record<string, number>; own: Record<string, number>; sumMs: number; unionMs: number }[];
    /** Each pass, or with `profile` each stage, as timed over the record. */
    stages: GpuStage[];
  };
  /** With `profile`: how the stages were timed, and the CPU's stages. */
  profile?: {
    /** How the GPU's stages were timed, or null with why not in `gpuUnavailable`. */
    method: Method | null;
    gpuUnavailable: string | null;
    queries: { count: number; ring: number } | null;
    /** Stages that could not be timed on their own, and the pass whose time holds theirs. */
    unavailable: Unavailable[];
    cpu: CpuStage[];
    /** The CPU spans of the page's start, before its first frame. */
    startup: { name: string; ms: number; parent: string | null }[];
  };
  errors: string[];
}

/**
 * A pass, or a stage of one, over a record. A frame may run it more than once (a stage of
 * each step). Its times count only from frames in which every run of it was timed.
 */
export interface GpuStage {
  name: string;
  /** A whole pass, or with `profile` a stage timed inside its pass or split into a pass of its own. `event/` names a pass for a change: a new size, spread or grid. */
  method: 'pass' | Method;
  /** Frames it ran in: every run timed, some, or none (past the frame's queries, a busy readback, a reading out of bounds). */
  frames: { complete: number; partial: number; skipped: number };
  /** Its runs in the complete frames, and their times. */
  runs: number;
  /** Its spans, from its begin to its end. */
  totalMs: number;
  meanMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  /**
   * Its own times: each instant of the frame is shared evenly among the passes and stages
   * running at it. Where it ran beside others, less than its span.
   */
  own: ReturnType<typeof spread>;
}

/** What the record needs from the page. */
export interface Page {
  state(): RecordState;
  fire(): Recording['fire'];
  timing: Timing | undefined;
  /** The CPU's stages, with `profile`. */
  cpu: CpuSpans | undefined;
  adapter: Recording['adapter'];
  version: string;
  dev: boolean;
}

/** The smallest step `performance.now()` takes, ms: about 0.1 when the page is not isolated, 0.005 when it is. */
function clockStep(): number {
  let a = performance.now();
  let best = Infinity;
  for (let seen = 0; seen < 5; ) {
    const b = performance.now();
    if (b !== a) {
      best = Math.min(best, b - a);
      a = b;
      seen++;
    }
  }
  return best;
}

export class Recorder {
  private readonly frames: RecordFrame[] = [];
  private readonly events: RecordEvent[] = [];
  private readonly errors: string[] = [];
  private readonly passes = new Map<string, number>();
  private readonly own = new Map<string, number>();
  private readonly stages = new Map<string, { ms: number[]; own: number[]; complete: number; partial: number; skipped: number; whole: boolean }>();
  private readonly bySteps = new Map<number, { frames: number; ms: Map<string, number>; own: Map<string, number>; sumMs: number; unionMs: number }>();
  private sumMs = 0;
  private unionMs = 0;
  private framesTimed = 0;
  private framesPartial = 0;
  private t0 = NaN;
  private head!: { startedAt: number; start: RecordState; fire: Recording['fire'] };
  private readonly stepMs = clockStep();
  /** The frame between `frame` and `drew`: drawn, and not done yet. */
  private drawing = -1;
  /** Whether the record still takes frames. */
  open = true;

  constructor(private readonly page: Page, private readonly seconds: number, private readonly done: (r: Recording) => void) {
    if (!(seconds > 0 && seconds < Infinity)) throw new RangeError('Expected a positive number of seconds');
    if (page.timing) {
      page.timing.onFrame = (tag, sum, union, stretches, span, own) => {
        const f = this.frames[tag];
        if (!f) return;
        // Each stage's runs in this frame: timed, missed, and their spans and own ms.
        const mine = new Map<string, { whole: boolean; ms: number[]; own: number[]; missed: number }>();
        stretches.forEach(({ name, whole }, i) => {
          let m = mine.get(name);
          if (!m) {
            m = { whole, ms: [], own: [], missed: 0 };
            mine.set(name, m);
          }
          if (Number.isNaN(span[i])) m.missed++;
          else {
            m.ms.push(span[i]);
            m.own.push(own[i]);
          }
        });
        let complete = stretches.length > 0;
        for (const [name, m] of mine) {
          let st = this.stages.get(name);
          if (!st) {
            st = { ms: [], own: [], complete: 0, partial: 0, skipped: 0, whole: m.whole };
            this.stages.set(name, st);
          }
          if (m.missed === 0) {
            st.complete++;
            st.ms.push(...m.ms);
          } else {
            complete = false;
            if (m.ms.length > 0) st.partial++;
            else st.skipped++;
          }
        }
        if (!complete) {
          if (!Number.isNaN(union)) this.framesPartial++;
          return;
        }
        f.gpuMs = union;
        f.gpuSumMs = sum;
        this.framesTimed++;
        this.sumMs += sum;
        this.unionMs += union;
        let group = this.bySteps.get(f.steps);
        if (!group) {
          group = { frames: 0, ms: new Map(), own: new Map(), sumMs: 0, unionMs: 0 };
          this.bySteps.set(f.steps, group);
        }
        group.frames++;
        group.sumMs += sum;
        group.unionMs += union;
        const add = (to: Map<string, number>, name: string, ms: number[]): void => {
          to.set(name, (to.get(name) ?? 0) + ms.reduce((x, y) => x + y, 0));
        };
        for (const [name, m] of mine) {
          // Own times only from whole frames: a reading left out hands its share to the others.
          this.stages.get(name)?.own.push(...m.own);
          add(this.passes, name, m.ms);
          add(group.ms, name, m.ms);
          add(this.own, name, m.own);
          add(group.own, name, m.own);
        }
      };
    }
  }

  /** At each display frame of the loop, drawn or not: the frame's index, or -1 once the record is over. */
  frame(now: number, drawn: boolean): number {
    if (!this.open) return -1;
    if (Number.isNaN(this.t0)) {
      this.t0 = now;
      this.head = { startedAt: now, start: this.page.state(), fire: this.page.fire() };
      this.page.cpu?.begin();
    } else if (now - this.t0 >= this.seconds * 1000) {
      void this.close();
      return -1;
    }
    this.frames.push({ t: now - this.t0, drawn, steps: 0, cpuMs: null, gpuMs: null, gpuSumMs: null });
    this.drawing = drawn ? this.frames.length - 1 : -1;
    return this.frames.length - 1;
  }

  /** What a drawn frame did. */
  drew(i: number, steps: number, cpuMs: number): void {
    const f = this.frames[i];
    if (!f) return;
    this.drawing = -1;
    f.steps = steps;
    f.cpuMs = cpuMs;
  }

  change(e: RecordChange): void {
    if (!this.open) return;
    // Keep an early stop. Other changes are in `start`.
    if (Number.isNaN(this.t0)) {
      if (e.kind !== 'error' && e.kind !== 'pause') return;
      this.events.push({ t: 0, frame: 0, ...e });
    } else {
      this.events.push({ t: performance.now() - this.t0, frame: this.drawing >= 0 ? this.drawing : this.frames.length, ...e });
    }
    if (e.kind === 'error') this.errors.push(e.message);
  }

  /** Ends the record now, as when the loop stops for good. */
  async close(): Promise<void> {
    if (!this.open) return;
    this.open = false;
    if (Number.isNaN(this.t0)) this.head = { startedAt: performance.now(), start: this.page.state(), fire: this.page.fire() };
    // The state and the CPU's stages at the last frame, before the page goes on while the readbacks drain.
    const end = this.page.state();
    const cpu = this.page.cpu;
    const cpuStages = cpu?.end() ?? [];
    const timing = this.page.timing;
    if (timing) {
      await timing.drain();
      timing.onFrame = undefined;
    }
    const frames = this.frames;
    const drawn = frames.filter((f) => f.drawn).length;
    const perFrame = (m: Map<string, number>): Record<string, number> => Object.fromEntries([...m].map(([k, v]) => [k, v / Math.max(this.framesTimed, 1)]));
    const method = timing?.method;
    const stages = [...this.stages].map(([name, st]) => ({
      name,
      method: st.whole || !method ? ('pass' as const) : method,
      frames: { complete: st.complete, partial: st.partial, skipped: st.skipped },
      runs: st.ms.length,
      ...spread(st.ms),
      own: spread(st.own),
    }));
    const bySteps = [...this.bySteps]
      .sort(([a], [b]) => a - b)
      .map(([steps, g]) => ({ steps, frames: g.frames, ms: Object.fromEntries(g.ms), own: Object.fromEntries(g.own), sumMs: g.sumMs, unionMs: g.unionMs }));
    const sumMs = this.sumMs / this.framesTimed;
    const unionMs = this.unionMs / this.framesTimed;
    this.done({
      schema: 2,
      build: { version: this.page.version, dev: this.page.dev },
      url: location.href,
      userAgent: navigator.userAgent,
      adapter: this.page.adapter,
      clock: { isolated: crossOriginIsolated, stepMs: this.stepMs },
      seconds: this.seconds,
      duration: frames.length ? frames[frames.length - 1].t : 0,
      ...this.head,
      end,
      frames,
      events: this.events,
      gpu: {
        available: timing !== undefined,
        quantumNs: timing?.quantumNs ?? null,
        framesTimed: this.framesTimed,
        framesPartial: this.framesPartial,
        framesUntimed: drawn - this.framesTimed - this.framesPartial,
        frame: { sumMs, unionMs, overlapMs: sumMs - unionMs },
        passes: perFrame(this.passes),
        own: perFrame(this.own),
        bySteps,
        stages,
      },
      ...(cpu
        ? {
            profile: {
              method: method ?? null,
              gpuUnavailable: method ? null : timing ? 'GPU timing is off' : 'this device has no timestamp queries',
              queries: method && timing ? timing.queries : null,
              unavailable: timing ? [...timing.unavailable.values()] : [],
              cpu: cpuStages,
              startup: cpu.startup,
            },
          }
        : {}),
      errors: this.errors,
    });
  }
}

/** A record in short: how long its drawn frames took and stood apart, ms. */
export function summary({ seconds, frames, gpu, events }: Recording) {
  // The short form gives the requested seconds and has nowhere to show an early pause.
  if (events.some(e => e.kind === 'pause')) throw new Error('Fire paused before the benchmark finished');
  const drawn = frames.filter(f => f.drawn);
  const stats = (all: (number | null)[]) => {
    const ms = all.filter(x => x !== null).sort((a, b) => a - b);
    const { meanMs, p50Ms, maxMs } = spread(ms);
    return ms.length ? { mean: meanMs, p50: p50Ms, p99: ms[Math.floor(0.99 * (ms.length - 1))], max: maxMs } : undefined;
  };
  return {
    seconds, frames: drawn.length, steps: drawn.reduce((n, f) => n + f.steps, 0), gpuFramesTimed: gpu.framesTimed,
    cpuMs: stats(drawn.map(f => f.cpuMs)), intervalMs: stats(drawn.slice(1).map((f, i) => f.t - drawn[i].t)),
    gpuMs: stats(drawn.map(f => f.gpuMs)), passes: gpu.passes,
  };
}
