import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RecordEvent, RecordFrame, Recording, RecordState } from '../src/record';
import { stutters } from '../src/stutter';

const REFRESH = 1000 / 60;
const state = { fps: 'uncapped', quality: 'auto', level: 0, canvas: [1080, 2340], visibility: 'visible' } as unknown as RecordState;

/** A record whose drawn frames stand `gaps` ms apart. */
function record(gaps: number[], events: RecordEvent[] = [], more: Partial<Recording> = {}): Recording {
  let t = 0;
  const frame = (): RecordFrame => ({ t, drawn: true, steps: 1, cpuMs: 2, gpuMs: 8, gpuSumMs: 8 });
  const frames = [frame(), ...gaps.map(ms => { t += ms; return frame(); })];
  return {
    build: { version: 'test', dev: false }, seconds: 30, duration: t, start: state, end: state, frames, events, errors: [], ...more,
  } as Partial<Recording> as Recording;
}

const steady = (n: number, ms = REFRESH): number[] => Array(n).fill(ms);
const change = (t: number, frame: number, to: Partial<RecordState>): RecordEvent => ({ t, frame, kind: 'state', ...state, ...to });
const near = (a: number, b: number): void => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);

test('one hitch stands alone, with the costs of the frame before it', () => {
  const r = record([...steady(60), 180, ...steady(60)]);
  Object.assign(r.frames[60], { steps: 3, cpuMs: 41, gpuMs: 15 });
  const s = stutters(r);
  assert.equal(s.long, 1);
  assert.equal(s.cluster, undefined);
  assert.equal(s.worst.length, 1);
  near(s.worst[0].at, 60 * REFRESH);
  near(s.worst[0].ms, 180);
  assert.deepEqual([s.worst[0].before.steps, s.worst[0].before.cpuMs, s.worst[0].before.gpuMs], [3, 41, 15]);
  near(s.gapMs!.p95Ms, REFRESH);
  near(s.gapMs!.maxMs, 180);
  assert.equal(s.cpuMs!.maxMs, 41);
});

test('close hitches form a cluster, and a distant longer one does not join it', () => {
  const s = stutters(record([...steady(10), 200, ...steady(120), 60, ...steady(20), 70, 80, ...steady(120), 90]));
  assert.equal(s.long, 5);
  assert.equal(s.cluster?.gaps, 3);
  near(s.cluster!.at, 10 * REFRESH + 200 + 120 * REFRESH);
  near(s.cluster!.ms, 60 + 20 * REFRESH + 70 + 80);
  assert.deepEqual(s.worst.map(g => Math.round(g.ms)), [200, 90, 80]);
});

test('frames skipped to hold the frame rate are not stutter', () => {
  // The display's rate, and the pattern of drawn and skipped callbacks that holds the cap.
  for (const [hz, fps, stride] of [[60, '30', [2]], [120, '60', [2]], [75, '60', [1, 1, 1, 2]], [75, '30', [2, 3]], [90, '60', [1, 2]]] as const) {
    const drawn = new Set<number>();
    for (let k = 0, n = 0; k < 10 * hz; k += stride[n++ % stride.length]) drawn.add(k);
    const frames = Array.from({ length: 10 * hz }, (_, k): RecordFrame => drawn.has(k)
      ? { t: k * 1000 / hz, drawn: true, steps: 1, cpuMs: 2, gpuMs: 8, gpuSumMs: 8 }
      : { t: k * 1000 / hz, drawn: false, steps: 0, cpuMs: null, gpuMs: null, gpuSumMs: null });
    const s = stutters(record([], [], { frames, end: { ...state, fps } }));
    assert.equal(s.long, 0, `${fps} fps at ${hz} Hz`);
    assert.deepEqual([s.drawn, s.skipped], [drawn.size, 10 * hz - drawn.size]);
    assert.equal(s.cpuMs!.p50Ms, 2, 'a skipped frame has no cost');
  }
});

test('a steadily slow page is judged by its own pace', () => {
  const s = stutters(record([...steady(40, 100), 300, ...steady(40, 100)]));
  assert.equal(s.long, 1);
  assert.equal(s.gapMs!.p50Ms, 100);
});

test('a missing GPU time stays missing', () => {
  const r = record(steady(4));
  r.frames[0].gpuMs = r.frames[1].gpuMs = null;
  const some = stutters(r);
  assert.equal(some.gpuTimed, 3);
  assert.equal(some.gpuMs!.p50Ms, 8);
  for (const f of r.frames) f.gpuMs = null;
  const none = stutters(r);
  assert.equal(none.gpuTimed, 0);
  assert.equal(none.gpuMs, null);
  assert.equal(none.worst[0].before.gpuMs, null);
});

test('time in a hidden tab is left out', () => {
  const gaps = [...steady(20), 9000, ...steady(20), 100, ...steady(20)];
  const [away, back] = [change(400, 21, { visibility: 'hidden' }), change(9300, 21, {})];
  const s = stutters(record(gaps, [away, back]));
  near(s.hiddenMs, 9000);
  assert.equal(s.long, 1);
  near(s.worst[0].ms, 100);
  assert.equal(s.ended, undefined);
  // One more frame can arrive after the tab was hidden.
  const late = stutters(record([...steady(20), 30, 9000, ...steady(20)], [away, change(9400, 22, {})]));
  near(late.hiddenMs, 9030);
  assert.equal(late.long, 0);
  // The time ran out before the tab came back.
  for (const events of [[change(400, 21, { visibility: 'hidden' })], [change(400, 21, { visibility: 'hidden' }), change(60000, 21, {})]]) {
    const over = stutters(record(steady(20), events));
    assert.equal(over.ended, 'hidden');
    assert.equal(over.hiddenMs, 0);
  }
});

test('an early pause leaves a partial result', () => {
  for (const frames of [0, 1, 30]) {
    const r = record(steady(Math.max(0, frames - 1)), [{ t: 0, frame: frames, kind: 'pause' }]);
    r.frames.length = frames;
    const s = stutters(r);
    assert.equal(s.ended, 'paused');
    assert.equal(s.drawn, frames);
    assert.equal(s.gapMs === null, frames < 2);
    assert.equal(s.worst.length, frames < 2 ? 0 : 1);
    assert.equal(s.long, 0);
  }
});

test('a gap names the nearest change of level, size or fire', () => {
  const at = 120 * REFRESH, gaps = [...steady(120), 150, ...steady(120)];
  const nearest = (...events: RecordEvent[]) => stutters(record(gaps, events)).worst[0].change;
  assert.equal(nearest(), undefined);
  assert.equal(nearest(change(at - 1500, 30, { level: 1 })), undefined);
  assert.deepEqual(nearest(change(at + 20, 121, { level: 1 })), { text: 'Level 0 to 1', away: 0 });
  const after = nearest(change(at - 900, 66, { canvas: [900, 1950] }), change(at + 150 + 300, 139, { canvas: [900, 1950], fps: '30' }))!;
  assert.equal(after.text, 'New frame rate');
  near(after.away, 300);
  // Coming back to the tab reports the state again without a change.
  assert.equal(nearest(change(at - 100, 114, {})), undefined);
});

test('the level changes are listed with where the level began and ended', () => {
  const events = [change(2000, 120, { level: 1 }), change(3000, 180, { level: 1, canvas: [900, 1950] }), change(4000, 240, { level: 3 })];
  const s = stutters(record(steady(300), events, { end: { ...state, level: 3, canvas: [900, 1950] } }));
  assert.deepEqual(s.levels, [0, 3]);
  assert.deepEqual(s.levelsAt, [2000, 4000]);
  assert.notEqual(s.canvas[0], s.canvas[1]);
});
