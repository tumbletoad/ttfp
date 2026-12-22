import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Cap } from '../src/pace';
import { CpuSpans } from '../src/profile';
import { type Page, type RecordState, type Recording, Recorder } from '../src/record';
import type { Timing } from '../src/timing';

Object.assign(globalThis, { location: { href: 'http://localhost/?seed=1' }, crossOriginIsolated: false });

const state: RecordState = {
  fps: '60', speed: 1, quality: 'auto', brightness: 'normal', level: 0, scale: 1, canvas: [1280, 720], viewport: [1280, 720], dpr: 1,
  solver: '3d', grid: [832, 384], slices: 12, volume: [416, 192, 12], flow: [208, 96, 12], visibility: 'visible', meter: false, timed: true,
};

/** A page whose timing hands each frame's GPU time back as the real one does, a few frames late. */
function page(
  now: RecordState = state,
  method?: Timing['method'],
  cpu?: CpuSpans,
): { page: Page; timing: { onFrame: Timing['onFrame']; drain(): Promise<void>; quantumNs: number } } {
  const timing = { onFrame: undefined as Timing['onFrame'], drain: async () => {}, quantumNs: 100000, method, queries: { count: 1024, ring: 8 }, unavailable: new Map() };
  return {
    timing,
    page: {
      state: () => ({ ...now }),
      fire: () => ({
        seed: 1, key: [1, 0], opening: 'stack', substeps: 1, age: 0,
        params: { burn: 0.6, spread: 0.9, draft: 0.5, chimney: 0.5, sparks: 0.5, autoFeed: true, target: 'medium', autoKind: 'mixed', clearSpent: true },
      }),
      timing: timing as unknown as Timing,
      cpu,
      adapter: {},
      version: 'test',
      dev: false,
    },
  };
}

test('a record of a capped 75 Hz display holds each frame, drawn or skipped, for its seconds', async () => {
  const { page: p, timing } = page();
  let result: Recording | undefined;
  const rec = new Recorder(p, 2, (r) => (result = r));
  const cap = new Cap(1000 / 60);
  const late: [number, number][] = [];
  for (let k = 0; rec.open; k++) {
    const now = 5000 + (k * 1000) / 75;
    const drawn = cap.take(now);
    const i = rec.frame(now, drawn);
    if (i < 0) break;
    if (!drawn) continue;
    rec.drew(i, 1, 0.2);
    late.push([i, 4]);
    if (k === 30) rec.change({ kind: 'level', from: 0, to: 1, gpuMs: 13 });
    // The GPU's time for a frame comes in two frames later. Tone begins half a ms before
    // the front ends: the spans sum to 4 ms, the frame took 3.5.
    if (late.length > 2) {
      const [tag, ms] = late.shift() as [number, number];
      timing.onFrame?.(tag, ms, 3.5, [{ name: 'front', whole: true }, { name: 'tone', whole: true }], [3, 1], [2.75, 0.75]);
    }
  }
  for (const [tag, ms] of late) timing.onFrame?.(tag, ms, 3.5, [{ name: 'front', whole: true }, { name: 'tone', whole: true }], [3, 1], [2.75, 0.75]);
  await new Promise((r) => setTimeout(r, 0));
  const r = result as Recording;
  assert.ok(r, 'the record ended');
  assert.equal(r.frames.length, 150);
  const drawn = r.frames.filter((f) => f.drawn);
  assert.ok(Math.abs(drawn.length - 120) <= 1, `${drawn.length} drawn`);
  assert.ok(r.frames.every((f) => f.t < 2000));
  assert.ok(drawn.every((f) => f.steps === 1 && f.gpuMs === 3.5 && f.gpuSumMs === 4));
  assert.ok(r.frames.filter((f) => !f.drawn).every((f) => f.cpuMs === null && f.gpuMs === null && f.gpuSumMs === null));
  assert.equal(r.gpu.framesTimed, drawn.length);
  assert.equal(r.gpu.framesUntimed, 0);
  assert.deepEqual(r.gpu.passes, { front: 3, tone: 1 });
  assert.deepEqual(r.gpu.own, { front: 2.75, tone: 0.75 });
  assert.deepEqual(r.gpu.frame, { sumMs: 4, unionMs: 3.5, overlapMs: 0.5 });
  assert.equal(r.gpu.quantumNs, 100000);
  assert.deepEqual(r.events.map((e) => e.kind), ['level']);
  assert.equal(timing.onFrame, undefined);
});

test('a profiled record counts, for each stage, its complete, partial and skipped frames', async () => {
  const { page: p, timing } = page(state, 'split');
  let result: Recording | undefined;
  const rec = new Recorder(p, 1, (r) => (result = r));
  // Three steps a frame: the pressure stage runs three times, tone once.
  const stretches = [
    { name: 'front/pressure', whole: false },
    { name: 'front/pressure', whole: false },
    { name: 'front/pressure', whole: false },
    { name: 'tone', whole: true },
  ];
  for (let k = 0; rec.open; k++) {
    const i = rec.frame(5000 + (k * 1000) / 60, true);
    if (i < 0) break;
    rec.drew(i, 3, 0.2);
    // Frame 3's readback found the ring busy; frame 5 missed one reading of three.
    if (k === 3) timing.onFrame?.(i, NaN, NaN, stretches, [NaN, NaN, NaN, NaN], [NaN, NaN, NaN, NaN]);
    // Its missing reading hands its share of the time to the others, tone among them.
    else if (k === 5) timing.onFrame?.(i, 9, 9, stretches, [4, NaN, 4, 1], [4, NaN, 4, 2]);
    else timing.onFrame?.(i, 13, 12, stretches, [4, 4, 4, 1], [3.5, 3.5, 4, 1]);
  }
  await new Promise((r) => setTimeout(r, 0));
  const r = result as Recording;
  const n = r.frames.length;
  assert.equal(r.gpu.framesTimed, n - 2);
  assert.equal(r.gpu.framesPartial, 1);
  assert.equal(r.gpu.framesUntimed, 1);
  assert.equal(r.frames[5].gpuMs, null, 'a partial frame has no frame time');
  assert.equal(r.frames[3].gpuMs, null);
  assert.ok(r.frames.filter((f) => f.gpuMs !== null).every((f) => f.gpuMs === 12 && f.gpuSumMs === 13));
  const by = Object.fromEntries(r.gpu.stages.map((s) => [s.name, s]));
  assert.deepEqual(Object.keys(by), ['front/pressure', 'tone']);
  assert.deepEqual(by['front/pressure'].frames, { complete: n - 2, partial: 1, skipped: 1 });
  assert.equal(by['front/pressure'].runs, 3 * (n - 2));
  assert.equal(by['front/pressure'].method, 'split');
  assert.deepEqual(by.tone.frames, { complete: n - 1, partial: 0, skipped: 1 });
  assert.equal(by.tone.method, 'pass');
  // The partial frame is out of the means and the step groups.
  assert.deepEqual(r.gpu.passes, { 'front/pressure': 12, tone: 1 });
  assert.deepEqual(r.gpu.own, { 'front/pressure': 11, tone: 1 });
  assert.deepEqual(by['front/pressure'].own.maxMs, 4);
  assert.equal(by.tone.own.maxMs, 1, 'own times come from whole frames only');
  assert.equal(by.tone.maxMs, 1);
  assert.deepEqual(r.gpu.bySteps, [
    { steps: 3, frames: n - 2, ms: { 'front/pressure': 12 * (n - 2), tone: n - 2 }, own: { 'front/pressure': 11 * (n - 2), tone: n - 2 }, sumMs: 13 * (n - 2), unionMs: 12 * (n - 2) },
  ]);
});

test('each change names the first frame that runs with it', async () => {
  const { page: p } = page();
  let result: Recording | undefined;
  const rec = new Recorder(p, 1, (r) => (result = r));
  for (let k = 0; rec.open; k++) {
    const i = rec.frame(1000 + k * 20, true);
    if (i < 0) break;
    // A resize lands before frame 3's draw; the governor's level after frame 5's.
    if (k === 3) rec.change({ kind: 'state', ...state, canvas: [640, 360] });
    rec.drew(i, 1, 0.2);
    if (k === 5) rec.change({ kind: 'level', from: 0, to: 1, gpuMs: 13 });
    if (k === 8) rec.change({ kind: 'tending', autoFeed: false, target: 'small', autoKind: 'twig', clearSpent: false });
    if (k === 9) rec.change({ kind: 'params', spread: 0, draft: 0.1, chimney: 1, sparks: 0 });
    if (k === 10) rec.change({ kind: 'relight', key: [17, 0], opening: 'embers',
      params: { spread: 0, draft: 0.8, chimney: 1, sparks: 0 } });
  }
  rec.change({ kind: 'error', message: 'too late' });
  await new Promise((r) => setTimeout(r, 0));
  const r = result as Recording;
  assert.deepEqual(r.events.map((e) => [e.kind, e.frame]), [['state', 3], ['level', 6], ['tending', 9], ['params', 10], ['relight', 11]]);
  assert.equal(r.fire.params.autoFeed, true);
  assert.ok(r.events[2].kind === 'tending' && !r.events[2].autoFeed && r.events[2].autoKind === 'twig');
  assert.equal(r.fire.params.spread, 0.9);
  assert.ok(r.events[3].kind === 'params' && r.events[3].spread === 0 && r.events[3].sparks === 0);
  assert.ok(r.events[4].kind === 'relight' && r.events[4].params.draft === 0.8 && r.events[4].params.sparks === 0);
  assert.deepEqual(r.errors, []);
});

test('the end is the state at the last frame, not after the readbacks drain', async () => {
  const now = { ...state };
  const { page: p, timing } = page(now);
  timing.drain = async () => {
    now.level = 3;
    now.brightness = 'bright';
    now.speed = 1;
  };
  let result: Recording | undefined;
  const rec = new Recorder(p, 1, (r) => (result = r));
  for (let k = 0; rec.open; k++) {
    if (rec.frame(1000 + k * 20, false) < 0) break;
    if (k === 3) now.brightness = 'dim';
    if (k === 5) now.speed = 0.25;
  }
  await new Promise((r) => setTimeout(r, 0));
  assert.equal((result as Recording).end.level, 0);
  assert.equal((result as Recording).start.brightness, 'normal');
  assert.equal((result as Recording).end.brightness, 'dim');
  assert.equal((result as Recording).start.speed, 1);
  assert.equal((result as Recording).end.speed, 0.25);
});

test('a pause ends the record even before its first draw and is not a failure', async () => {
  for (const frames of [0, 3]) {
    let result: Recording | undefined;
    const rec = new Recorder(page().page, 10, r => { result = r; });
    for (let i = 0; i < frames; i++) rec.drew(rec.frame(i * 16, true), 1, 0.2);
    rec.change({ kind: 'pause' });
    await rec.close();
    const r = result as Recording;
    assert.equal(r.frames.length, frames);
    assert.deepEqual(r.events.map(e => [e.kind, e.frame]), [['pause', frames]]);
    assert.deepEqual(r.errors, []);
  }
});

test('a device lost before the first frame is in the record', async () => {
  const { page: p } = page();
  let result: Recording | undefined;
  const rec = new Recorder(p, 1, (r) => (result = r));
  rec.change({ kind: 'state', ...state });
  rec.change({ kind: 'error', message: 'device lost: unknown' });
  await rec.close();
  const r = result as Recording;
  assert.deepEqual(r.frames, []);
  assert.deepEqual(r.errors, ['device lost: unknown']);
  assert.deepEqual(r.events, [{ t: 0, frame: 0, kind: 'error', message: 'device lost: unknown' }]);
});

test('the CPU stages count only inside the record, and freeze when it closes', async () => {
  const spans = new CpuSpans();
  const { page: p, timing } = page(state, 'split', spans);
  spans.open('pipelines');
  spans.close();
  spans.started();
  // Between the start and the record: not counted.
  spans.open('frame');
  spans.close();
  let result: Recording | undefined;
  const rec = new Recorder(p, 1, (r) => (result = r));
  // The next frame draws while the readbacks drain: not counted either.
  timing.drain = async () => {
    spans.open('frame');
    spans.close();
  };
  rec.frame(1000, true);
  spans.open('frame');
  spans.open('advance');
  spans.close();
  spans.close();
  rec.drew(0, 1, 0.1);
  await rec.close();
  const r = result as Recording;
  const cpu = Object.fromEntries((r.profile?.cpu ?? []).map((s) => [s.name, s]));
  assert.equal(cpu.frame.runs, 1);
  assert.deepEqual(cpu.advance.parents, ['frame']);
  assert.deepEqual(r.profile?.startup.map((s) => s.name), ['pipelines']);
});

test('without timestamp queries a profiled record still has its CPU stages', async () => {
  const spans = new CpuSpans();
  spans.started();
  const p: Page = { ...page(state, undefined, spans).page, timing: undefined };
  let result: Recording | undefined;
  const rec = new Recorder(p, 1, (r) => (result = r));
  rec.frame(1000, true);
  spans.open('frame');
  spans.close();
  rec.drew(0, 1, 0.1);
  await rec.close();
  const r = result as Recording;
  assert.equal(r.gpu.available, false);
  assert.equal(r.profile?.method, null);
  assert.equal(r.profile?.gpuUnavailable, 'this device has no timestamp queries');
  assert.equal(r.profile?.cpu[0].name, 'frame');
});
