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
function page(): { page: Page; timing: { onFrame: Timing['onFrame']; drain(): Promise<void>; quantumNs: number } } {
  const timing = { onFrame: undefined as Timing['onFrame'], drain: async () => {}, quantumNs: 100000 };
  return {
    timing,
    page: {
      state: () => ({ ...state }),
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
      timing.onFrame?.(tag, ms, ['front', 'tone'], [3, 1]);
    }
  }
  for (const [tag, ms] of late) timing.onFrame?.(tag, ms, ['front', 'tone'], [3, 1]);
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
