// A record of the page's own loop as a user gets it, for a benchmark. It watches the
// frames the loop draws and skips and the changes it makes; it never paces, stops or
// replaces the loop.

import { type CpuSpans, type CpuStage, spread } from './profile';
import type { Method, Timing, Unavailable } from './timing';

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
  /** The solver: the front view with its side views, or the 3D one with its volume's cells across, up and in depth. */
  solver: '2d' | '3d';
  volume: [number, number, number] | null;
  visibility: DocumentVisibilityState;
  meter: boolean;
  /** Whether the page timed its passes: under Auto, with a budget, `timing`, or the meter. */
  timed: boolean;
}

/**
 * What the loop changed: the governor's level, the state, a fresh fire, or an error. A
 * `rebuild` is the 3D solver's move to a new volume, for a new grid or level: its cells,
 * the milliseconds of JavaScript it took, and the milliseconds from its start until the
 * GPU had done all work submitted by its end, the pipelines' builds included, or null if
 * that came after the record's end.
 */
export type RecordChange =
  | { kind: 'level'; from: number; to: number; gpuMs: number | null }
  | ({ kind: 'state' } & RecordState)
  | { kind: 'rebuild'; volume: [number, number, number]; cpuMs: number; doneMs: number | null }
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
    /** Drawn frames with every pass, or with `profile` every stage, timed: these have `gpuMs`. */
    framesTimed: number;
    /** Drawn frames with some of their times missing: no `gpuMs`, and left out of `passes` and `bySteps`. */
    framesPartial: number;
    /** Drawn frames with no GPU time: timing off, or the readback ring still busy. */
    framesUntimed: number;
    /** Mean GPU milliseconds per timed frame for each pass, or with `profile` each stage. */
    passes: Record<string, number>;
    /** The timed frames by their solver steps, 0 to 3: how many, and the ms of each pass or stage summed over them. */
    bySteps: { steps: number; frames: number; ms: Record<string, number> }[];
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
    /** Stages that do work nothing reads in this run, so their time holds some waste. */
    dead: Dead[];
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
  /** A whole pass, or with `profile` a stage timed inside its pass or split into a pass of its own. `event/` names a pass for a change: a new size, spread, grid or chimney. */
  method: 'pass' | Method;
  /** Frames it ran in: every run timed, some, or none (past the frame's queries, a busy readback, a reading out of bounds). */
  frames: { complete: number; partial: number; skipped: number };
  /** Its runs in the complete frames, and their times. */
  runs: number;
  totalMs: number;
  meanMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
}

/** Work a stage does that nothing reads: the stage, the work, and why. */
export interface Dead {
  name: string;
  work: string;
  why: string;
}

/** What the record needs from the page. */
export interface Page {
  state(): RecordState;
  fire(): Recording['fire'];
  timing: Timing | undefined;
  /** The CPU's stages, with `profile`. */
  cpu: CpuSpans | undefined;
  dead: Dead[];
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
  private readonly stages = new Map<string, { ms: number[]; complete: number; partial: number; skipped: number; whole: boolean }>();
  private readonly bySteps = new Map<number, { frames: number; ms: Map<string, number> }>();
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
    if (page.timing) {
      page.timing.onFrame = (tag, ms, stretches, each) => {
        const f = this.frames[tag];
        if (!f) return;
        // Each stage's runs in this frame: timed, missed, and their ms.
        const mine = new Map<string, { whole: boolean; ms: number[]; missed: number }>();
        stretches.forEach(({ name, whole }, i) => {
          let m = mine.get(name);
          if (!m) {
            m = { whole, ms: [], missed: 0 };
            mine.set(name, m);
          }
          if (Number.isNaN(each[i])) m.missed++;
          else m.ms.push(each[i]);
        });
        let complete = stretches.length > 0;
        for (const [name, m] of mine) {
          let st = this.stages.get(name);
          if (!st) {
            st = { ms: [], complete: 0, partial: 0, skipped: 0, whole: m.whole };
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
          if (!Number.isNaN(ms)) this.framesPartial++;
          return;
        }
        f.gpuMs = ms;
        this.framesTimed++;
        let group = this.bySteps.get(f.steps);
        if (!group) {
          group = { frames: 0, ms: new Map() };
          this.bySteps.set(f.steps, group);
        }
        group.frames++;
        for (const [name, m] of mine) {
          const sum = m.ms.reduce((x, y) => x + y, 0);
          this.passes.set(name, (this.passes.get(name) ?? 0) + sum);
          group.ms.set(name, (group.ms.get(name) ?? 0) + sum);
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

  /** Keeps a change, and returns it as kept, for what is learnt of it later; undefined if it was not kept. */
  change<C extends RecordChange>(e: C): ({ t: number; frame: number } & C) | undefined {
    if (!this.open) return undefined;
    // Before the first frame only an error matters: the rest is in `start`.
    let kept: { t: number; frame: number } & C;
    if (Number.isNaN(this.t0)) {
      if (e.kind !== 'error') return undefined;
      kept = { t: 0, frame: 0, ...e };
    } else {
      kept = { t: performance.now() - this.t0, frame: this.drawing >= 0 ? this.drawing : this.frames.length, ...e };
    }
    this.events.push(kept);
    if (e.kind === 'error') this.errors.push(e.message);
    return kept;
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
    const passes: Record<string, number> = {};
    for (const [k, v] of this.passes) passes[k] = v / Math.max(this.framesTimed, 1);
    const method = timing?.method;
    const stages = [...this.stages].map(([name, st]) => ({
      name,
      method: st.whole || !method ? ('pass' as const) : method,
      frames: { complete: st.complete, partial: st.partial, skipped: st.skipped },
      runs: st.ms.length,
      ...spread(st.ms),
    }));
    const bySteps = [...this.bySteps].sort(([a], [b]) => a - b).map(([steps, g]) => ({ steps, frames: g.frames, ms: Object.fromEntries(g.ms) }));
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
        framesPartial: this.framesPartial,
        framesUntimed: drawn - this.framesTimed - this.framesPartial,
        passes,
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
              dead: this.page.dead,
              cpu: cpuStages,
              startup: cpu.startup,
            },
          }
        : {}),
      errors: this.errors,
    });
  }
}
