import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Cap } from '../src/pace';
import { type Page, type RecordState, type Recording, Recorder } from '../src/record';
import type { Timing } from '../src/timing';

Object.assign(globalThis, { location: { href: 'http://localhost/?seed=1' }, crossOriginIsolated: false });

const state: RecordState = {
  fps: '60', quality: 'auto', level: 0, scale: 1, canvas: [1280, 720], viewport: [1280, 720], dpr: 1,
  grid: [832, 384], slices: 7, visibility: 'visible', meter: false, timed: true,
};

/** A page whose timing hands each frame's GPU time back as the real one does, a few frames late. */
function page(now: RecordState = state, method?: Timing['method']): { page: Page; timing: { onFrame: Timing['onFrame']; drain(): Promise<void>; quantumNs: number } } {
  const timing = { onFrame: undefined as Timing['onFrame'], drain: async () => {}, quantumNs: 100000, method, queries: { count: 1024, ring: 8 } };
  return {
    timing,
    page: {
      state: () => ({ ...now }),
      fire: () => ({ seed: 1, key: [1, 0], params: { intensity: 0.6, spread: 0.9, draft: 0.5, chimney: 0.5, sparks: 0.5 }, substeps: 2, age: 0 }),
      timing: timing as unknown as Timing,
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
    // The GPU's time for a frame comes in two frames later.
    if (late.length > 2) {
      const [tag, ms] = late.shift() as [number, number];
      timing.onFrame?.(tag, ms, [{ name: 'front', whole: true }, { name: 'tone', whole: true }], [3, 1]);
    }
  }
  for (const [tag, ms] of late) timing.onFrame?.(tag, ms, [{ name: 'front', whole: true }, { name: 'tone', whole: true }], [3, 1]);
  await new Promise((r) => setTimeout(r, 0));
  const r = result as Recording;
  assert.ok(r, 'the record ended');
  assert.equal(r.frames.length, 150);
  const drawn = r.frames.filter((f) => f.drawn);
  assert.ok(Math.abs(drawn.length - 120) <= 1, `${drawn.length} drawn`);
  assert.ok(r.frames.every((f) => f.t < 2000));
  assert.ok(drawn.every((f) => f.steps === 1 && f.gpuMs === 4));
  assert.ok(r.frames.filter((f) => !f.drawn).every((f) => f.cpuMs === null && f.gpuMs === null));
  assert.equal(r.gpu.framesTimed, drawn.length);
  assert.equal(r.gpu.framesUntimed, 0);
  assert.deepEqual(r.gpu.passes, { front: 3, tone: 1 });
  assert.equal(r.gpu.quantumNs, 100000);
  assert.deepEqual(r.events.map((e) => e.kind), ['level']);
  assert.equal(timing.onFrame, undefined);
});

test('a profiled record counts, for each stage, the runs it timed and the runs it skipped', async () => {
  const { page: p, timing } = page(state, 'split');
  let result: Recording | undefined;
  const rec = new Recorder(p, 1, (r) => (result = r));
  const stretches = [
    { name: 'front/1/transport', whole: false },
    { name: 'front/1/pressure', whole: false },
    { name: 'tone', whole: true },
  ];
  for (let k = 0; rec.open; k++) {
    const i = rec.frame(5000 + (k * 1000) / 60, true);
    if (i < 0) break;
    rec.drew(i, 1, 0.2);
    // Frame 3's readback found the ring busy; frame 5 ran out of queries for its last stage.
    if (k === 3) timing.onFrame?.(i, NaN, stretches, [NaN, NaN, NaN]);
    else if (k === 5) timing.onFrame?.(i, 2, stretches, [1, NaN, 1]);
    else timing.onFrame?.(i, 6, stretches, [1, 4, 1]);
  }
  await new Promise((r) => setTimeout(r, 0));
  const r = result as Recording;
  const n = r.frames.length;
  assert.equal(r.gpu.framesTimed, n - 1);
  assert.equal(r.gpu.framesUntimed, 1);
  const by = Object.fromEntries(r.gpu.stages.map((s) => [s.name, s]));
  assert.deepEqual(Object.keys(by), ['front/1/transport', 'front/1/pressure', 'tone']);
  assert.deepEqual([by['front/1/transport'].method, by['front/1/transport'].runs, by['front/1/transport'].skipped], ['split', n - 1, 1]);
  assert.deepEqual([by['front/1/pressure'].method, by['front/1/pressure'].runs, by['front/1/pressure'].skipped], ['split', n - 2, 2]);
  assert.deepEqual([by.tone.method, by.tone.runs, by.tone.skipped], ['pass', n - 1, 1]);
  assert.equal(by['front/1/pressure'].meanMs, 4);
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
  }
  rec.change({ kind: 'error', message: 'too late' });
  await new Promise((r) => setTimeout(r, 0));
  const r = result as Recording;
  assert.deepEqual(r.events.map((e) => [e.kind, e.frame]), [['state', 3], ['level', 6]]);
  assert.deepEqual(r.errors, []);
});

test('the end is the state at the last frame, not after the readbacks drain', async () => {
  const now = { ...state };
  const { page: p, timing } = page(now);
  timing.drain = async () => {
    now.level = 3;
  };
  let result: Recording | undefined;
  const rec = new Recorder(p, 1, (r) => (result = r));
  for (let k = 0; rec.open; k++) if (rec.frame(1000 + k * 20, false) < 0) break;
  await new Promise((r) => setTimeout(r, 0));
  assert.equal((result as Recording).end.level, 0);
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
