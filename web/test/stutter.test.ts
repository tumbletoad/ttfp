import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Fps, rateCap } from '../src/pace';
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

/** The frames the loop makes of callbacks at `times`, in the tenths of a ms a browser gives, under its own frame rate limit. */
function offered(times: number[], fps: Fps): RecordFrame[] {
  const cap = rateCap(fps);
  return times.map(exact => {
    const t = Math.round(exact * 10) / 10;
    return !cap || cap.take(t)
      ? { t, drawn: true, steps: 1, cpuMs: 2, gpuMs: 8, gpuSumMs: 8 }
      : { t, drawn: false, steps: 0, cpuMs: null, gpuMs: null, gpuSumMs: null };
  });
}

const every = (n: number, ms: number, from = 0): number[] => Array.from({ length: n }, (_, k) => from + k * ms);
const steady = (n: number, ms = REFRESH): number[] => Array(n).fill(ms);
const change = (t: number, frame: number, to: Partial<RecordState>): RecordEvent => ({ t, frame, kind: 'state', ...state, ...to });
const near = (a: number, b: number): void => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);

test('one hitch stands alone, with the costs of the frame before it', () => {
  const r = record([...steady(60), 180, ...steady(60)]);
  Object.assign(r.frames[60], { steps: 3, cpuMs: 41, gpuMs: 15 });
  const s = stutters(r);
  assert.deepEqual([s.long, s.times, s.clusters.length, s.clusters[0].gaps], [1, 1, 1, 1]);
  const { at, ms, before } = s.clusters[0].longest;
  near(at, 60 * REFRESH);
  near(ms, 180);
  assert.deepEqual([before.steps, before.cpuMs, before.gpuMs], [3, 41, 15]);
  near(s.gapMs!.p95Ms, REFRESH);
  near(s.gapMs!.maxMs, 180);
  assert.equal(s.cpuMs!.maxMs, 41);
});

test('close hitches form a cluster that leads, and a distant longer one does not join it', () => {
  const s = stutters(record([...steady(10), 200, ...steady(120), 60, ...steady(20), 70, 80, ...steady(120), 90]));
  assert.deepEqual([s.long, s.times], [5, 3]);
  assert.deepEqual(s.clusters.map(c => [c.gaps, Math.round(c.longest.ms)]), [[3, 80], [1, 200], [1, 90]]);
  near(s.clusters[0].at, 10 * REFRESH + 200 + 120 * REFRESH);
  near(s.clusters[0].ms, 60 + 20 * REFRESH + 70 + 80);
  const many = stutters(record(Array(5).fill([...steady(120), 100]).flat()));
  assert.equal(many.times, 5);
  assert.ok(many.clusters.length < 5, 'the result stays short');
});

test('two seconds at 30 fps in a steady half minute at 60 Hz are a cluster', () => {
  const times = [...every(840, REFRESH), ...every(60, 2 * REFRESH, 14000), ...every(841, REFRESH, 16000)];
  for (const fps of ['uncapped', '60'] as const) {
    const frames = offered(times, fps);
    assert.ok(new Set(frames.slice(841, 900).map((f, i) => (f.t - frames[840 + i].t).toFixed(1))).size > 1, 'the gaps round to 33.3 and 33.4 ms');
    const s = stutters(record([], [], { frames, start: { ...state, fps }, end: { ...state, fps } }));
    // Too few of the gaps for the table to show them.
    assert.ok(s.gapMs!.p95Ms < 17);
    assert.deepEqual([s.long, s.times], [60, 1]);
    assert.ok(Math.abs(s.clusters[0].at - 14000) < 0.2 && Math.abs(s.clusters[0].ms - 2000) < 0.2);
  }
});

test('frames skipped to hold the frame rate are not stutter', () => {
  for (const [hz, fps] of [[40, '30'], [60, '30'], [72, '30'], [75, '30'], [60.2, '60'], [72, '60'], [75, '60'], [90, '60'], [120, '60'], [144, '60']] as const) {
    const frames = offered(every(Math.round(30 * hz), 1000 / hz), fps), drawn = frames.filter(f => f.drawn).length;
    const s = stutters(record([], [], { frames, start: { ...state, fps }, end: { ...state, fps } }));
    assert.equal(s.long, 0, `${fps} fps at ${hz} Hz`);
    assert.ok(s.skipped > 0);
    assert.deepEqual([s.drawn, s.skipped], [drawn, frames.length - drawn]);
    assert.equal(s.cpuMs!.p50Ms, 2, 'a skipped frame has no cost');
  }
});

test('at 30 fps a late callback counts only when the picture waits for it', () => {
  const at30: Partial<Recording> = { start: { ...state, fps: '30' }, end: { ...state, fps: '30' } };
  const without = (k: number) => stutters(record([], [], { ...at30, frames: offered(every(600, REFRESH).filter((_, i) => i !== k), '30') }));
  // The loop draws the even callbacks and would have skipped the odd one.
  assert.equal(without(301).long, 0);
  assert.equal(without(300).long, 1);
});

test('each part of a record is judged by the frame rate chosen for it', () => {
  // 60 fps with a burst of missed refreshes, then a choice of 30 fps for the longer part.
  const first = [...every(300, REFRESH), ...every(30, 2 * REFRESH, 5000), ...every(120, REFRESH, 6000)];
  const frames = [...offered(first, '60'), ...offered(every(1200, REFRESH, 8000), '30')];
  const s = stutters(record([], [change(8000, first.length, { fps: '30' })], { frames, start: { ...state, fps: '60' }, end: { ...state, fps: '30' } }));
  assert.deepEqual([s.long, s.times], [30, 1]);
});

test('a steadily slow page is judged by its own pace', () => {
  const s = stutters(record([...steady(40, 100), 300, ...steady(40, 100)]));
  assert.equal(s.long, 1);
  assert.equal(s.gapMs!.p50Ms, 100);
});

test('a missing GPU time stays missing', () => {
  const r = record([...steady(4), 100]);
  r.frames[0].gpuMs = r.frames[1].gpuMs = null;
  const some = stutters(r);
  assert.equal(some.gpuTimed, 4);
  assert.equal(some.gpuMs!.p50Ms, 8);
  for (const f of r.frames) f.gpuMs = null;
  const none = stutters(r);
  assert.equal(none.gpuTimed, 0);
  assert.equal(none.gpuMs, null);
  assert.equal(none.clusters[0].longest.before.gpuMs, null);
});

test('time in a hidden tab is left out', () => {
  const gaps = [...steady(20), 9000, ...steady(20), 100, ...steady(20)];
  const [away, back] = [change(400, 21, { visibility: 'hidden' }), change(9300, 21, {})];
  const s = stutters(record(gaps, [away, back]));
  near(s.hiddenMs, 9000);
  assert.equal(s.long, 1);
  near(s.clusters[0].longest.ms, 100);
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
  for (const events of [[away], [away, change(60000, 22, {})]]) {
    assert.equal(stutters(record([...steady(20), 30], events)).ended, 'hidden', 'also with one more frame after it was hidden');
  }
  // Someone can leave between asking for a check and its first frame.
  const early = stutters(record([5000, ...steady(20)], [change(4990, 1, {})], { start: { ...state, visibility: 'hidden' } }));
  near(early.hiddenMs, 5000);
  assert.deepEqual([early.long, early.ended], [0, undefined]);
});

test('an early pause leaves a partial result', () => {
  for (const frames of [0, 1, 30]) {
    const r = record(steady(Math.max(0, frames - 1)), [{ t: 0, frame: frames, kind: 'pause' }]);
    r.frames.length = frames;
    const s = stutters(r);
    assert.equal(s.ended, 'paused');
    assert.equal(s.drawn, frames);
    assert.equal(s.gapMs === null, frames < 2);
    assert.deepEqual([s.long, s.clusters], [0, []]);
  }
});

test('a cluster names the nearest change of level, size or fire', () => {
  const at = 120 * REFRESH, gaps = [...steady(120), 150, ...steady(120)];
  const nearest = (...events: RecordEvent[]) => stutters(record(gaps, events)).clusters[0].change;
  assert.equal(nearest(), undefined);
  assert.equal(nearest(change(at - 1500, 30, { level: 1 })), undefined);
  assert.deepEqual(nearest(change(at + 20, 121, { level: 1 })), { text: 'Level 0 to 1', away: 0 });
  const after = nearest(change(at - 900, 66, { canvas: [900, 1950] }), change(at + 150 + 300, 139, { canvas: [900, 1950], fps: '30' }))!;
  assert.equal(after.text, 'New frame rate');
  near(after.away, 300);
  // Coming back to the tab reports the state again without a change.
  assert.equal(nearest(change(at - 100, 114, {})), undefined);
  // The change that a long cluster began with counts, however late its longest gap.
  const [long] = stutters(record([...steady(120), ...steady(60, 2 * REFRESH), 60, ...steady(200)], [change(at + 5, 121, { level: 1 })])).clusters;
  assert.deepEqual([long.gaps, long.change], [61, { text: 'Level 0 to 1', away: 0 }]);
});

test('the level changes are listed with where the level began and ended', () => {
  const events = [change(2000, 120, { level: 1 }), change(3000, 180, { level: 1, canvas: [900, 1950] }), change(4000, 240, { level: 3 })];
  const s = stutters(record(steady(300), events, { end: { ...state, level: 3, canvas: [900, 1950] } }));
  assert.deepEqual(s.levels, [0, 3]);
  assert.deepEqual(s.levelsAt, [2000, 4000]);
  assert.notEqual(s.canvas[0], s.canvas[1]);
});
