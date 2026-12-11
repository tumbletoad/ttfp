// A record of the page's own loop as a user gets it, for a benchmark. It watches the
// frames the loop draws and skips and the changes it makes; it never paces, stops or
// replaces the loop.

import { type CpuStage, cpu, spread } from './profile';
import type { Method, Timing } from './timing';

/** One display frame: a `requestAnimationFrame` callback of the loop. */
export interface RecordFrame {
  /** The callback's timestamp, ms after the first frame of the record. */
  t: number;
  /** Whether the frame was drawn, or skipped to hold the frame rate at 60. */
  drawn: boolean;
  /** Solver steps the frame ran. */
  steps: number;
  /** Milliseconds of JavaScript to step and draw, or null when skipped. */
  cpuMs: number | null;
  /** GPU milliseconds of the passes the frame encoded, or null when they were not timed. */
  gpuMs: number | null;
}

/** How the page runs and what it draws at a moment. */
export interface RecordState {
  fps: '60' | 'uncapped';
  quality: 'auto' | 'high' | 'medium' | 'low';
  /** The quality level, 0 the best, and its render scale. */
  level: number;
  scale: number;
  /** The canvas's backing size, the window's viewport, both in device pixels, and the ratio of device to CSS pixels. */
  canvas: [number, number];
  viewport: [number, number];
  dpr: number;
  /** The front view's grid, and the side views' slices. */
  grid: [number, number];
  slices: number;
  visibility: DocumentVisibilityState;
  meter: boolean;
  /** Whether the page timed its passes: under Auto, with a budget, `timing`, or the meter. */
  timed: boolean;
}

/** What the loop changed: the governor's level, the state, a fresh fire, or an error. */
export type RecordChange =
  | { kind: 'level'; from: number; to: number; gpuMs: number | null }
  | ({ kind: 'state' } & RecordState)
  | { kind: 'relight'; key: [number, number] }
  | { kind: 'error'; message: string };
/**
 * A change, when it happened, ms after the record's first frame, and the index of the
 * first frame that runs with it: the frame being drawn for a change made before its
 * draw (a resize), else the next one (a level the governor chose after drawing). Errors
 * before the first frame are kept at `t` 0 and `frame` 0.
 */
export type RecordEvent = { t: number; frame: number } & RecordChange;

export interface Recording {
  schema: 1;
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
  /** The fire: the number in `seed`, or null for a drawn seed, its key, the knobs, and its age at the start, seconds. */
  fire: {
    seed: number | null;
    key: [number, number];
    params: { intensity: number; spread: number; draft: number; chimney: number; sparks: number };
    substeps: number;
    age: number;
  };
  start: RecordState;
  end: RecordState;
  frames: RecordFrame[];
  /** Level changes, every change of state, fresh fires and errors, in order. A state event follows each level event. */
  events: RecordEvent[];
  gpu: {
    /** Whether the device has timestamp queries at all. */
    available: boolean;
    /** The greatest common divisor of every raw timestamp read, ns: 65536 where Chrome rounds them to 2^16 ns. */
    quantumNs: number | null;
    framesTimed: number;
    /** Drawn frames with no GPU time: timing off, or the readback ring still busy. */
    framesUntimed: number;
    /** Mean GPU milliseconds per timed frame for each pass, or with `profile` each stage. */
    passes: Record<string, number>;
    /** Each pass, or with `profile` each stage, as timed over the record. */
    stages: GpuStage[];
  };
  /** With `profile`: how the stages were timed, and the CPU's stages. */
  profile?: {
    method: Method;
    queries: { count: number; ring: number };
    cpu: CpuStage[];
    /** The CPU spans of the page's start, before its first frame. */
    startup: { name: string; ms: number; parent: string | null }[];
  };
  errors: string[];
}

/** A pass, or a stage of one, over a record: its times when they were taken, ms. */
export interface GpuStage {
  name: string;
  /** A whole pass, or with `profile` a stage timed inside its pass or split into a pass of its own. */
  method: 'pass' | Method;
  runs: number;
  /** Runs it was in that went untimed: past the frame's queries, a busy readback, a reading out of bounds. */
  skipped: number;
  totalMs: number;
  meanMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
}

/** What the record needs from the page. */
export interface Page {
  state(): RecordState;
  fire(): Recording['fire'];
  timing: Timing | undefined;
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
  private readonly stages = new Map<string, { ms: number[]; skipped: number; whole: boolean }>();
  private framesTimed = 0;
  private t0 = NaN;
  private head!: { startedAt: number; start: RecordState; fire: Recording['fire'] };
  private readonly stepMs = clockStep();
  /** The frame between `frame` and `drew`: drawn, and not done yet. */
  private drawing = -1;
  /** Whether the record still takes frames. */
  open = true;

  constructor(private readonly page: Page, private readonly seconds: number, private readonly done: (r: Recording) => void) {
    if (page.timing) {
      page.timing.onFrame = (tag, ms, stretches, each) => {
        const f = this.frames[tag];
        if (!f) return;
        stretches.forEach(({ name, whole }, i) => {
          let st = this.stages.get(name);
          if (!st) {
            st = { ms: [], skipped: 0, whole };
            this.stages.set(name, st);
          }
          if (Number.isNaN(each[i])) st.skipped++;
          else st.ms.push(each[i]);
        });
        if (Number.isNaN(ms)) return;
        f.gpuMs = ms;
        this.framesTimed++;
        stretches.forEach(({ name }, i) => Number.isNaN(each[i]) || this.passes.set(name, (this.passes.get(name) ?? 0) + each[i]));
      };
    }
  }

  /** At each display frame of the loop, drawn or not: the frame's index, or -1 once the record is over. */
  frame(now: number, drawn: boolean): number {
    if (!this.open) return -1;
    if (Number.isNaN(this.t0)) {
      this.t0 = now;
      this.head = { startedAt: now, start: this.page.state(), fire: this.page.fire() };
      cpu?.reset();
    } else if (now - this.t0 >= this.seconds * 1000) {
      void this.close();
      return -1;
    }
    this.frames.push({ t: now - this.t0, drawn, steps: 0, cpuMs: null, gpuMs: null });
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
    // Before the first frame only an error matters: the rest is in `start`.
    if (Number.isNaN(this.t0)) {
      if (e.kind !== 'error') return;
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
    // The state at the last frame, before the page changes while the readbacks drain.
    const end = this.page.state();
    const timing = this.page.timing;
    if (timing) {
      await timing.drain();
      timing.onFrame = undefined;
    }
    const frames = this.frames;
    const drawn = frames.filter((f) => f.drawn).length;
    const passes: Record<string, number> = {};
    for (const [k, v] of this.passes) passes[k] = v / Math.max(this.framesTimed, 1);
    const method = timing?.method;
    const stages = [...this.stages].map(([name, st]) => ({ name, method: st.whole || !method ? ('pass' as const) : method, runs: st.ms.length, skipped: st.skipped, ...spread(st.ms) }));
    this.done({
      schema: 1,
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
        framesUntimed: drawn - this.framesTimed,
        passes,
        stages,
      },
      ...(timing && method && cpu ? { profile: { method, queries: timing.queries, cpu: cpu.summary(), startup: cpu.startup } } : {}),
      errors: this.errors,
    });
  }
}
