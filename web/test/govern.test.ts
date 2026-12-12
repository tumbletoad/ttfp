import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Governor, type Level } from '../src/govern';
import { Refresh } from '../src/pace';

const LEVELS: Level[] = [
  { scale: 1, rows: 384 },
  { scale: 0.85, rows: 384 },
  { scale: 0.75, rows: 320 },
  { scale: 0.75, rows: 256 },
  { scale: 0.6, rows: 256 },
  { scale: 0.6, rows: 192 },
  { scale: 0.5, rows: 128 },
];
const CAPPED = 1000 / 60;
/** 70% of a 60 Hz frame. */
const TARGET = 0.7 * CAPPED;

/**
 * A GPU whose time at a level is a fixed part, and `ms` more at the best level, split
 * between the grid's cells and the canvas's pixels by `cells`.
 */
const gpuOf =
  (ms: number, cells = 0.75, fixed = 0) =>
  (l: number): number =>
    fixed + ms * (cells * (LEVELS[l].rows / 384) ** 2 + (1 - cells) * LEVELS[l].scale ** 2);

interface Run {
  gpu: (level: number, window: number) => number | undefined;
  budget?: number;
  start?: number;
  timed?: boolean;
  windows?: number;
}

/** The level after each window of a second. */
function run(o: Run): number[] {
  const g = new Governor(LEVELS, 0);
  let level = o.start ?? 0;
  const levels: number[] = [];
  for (let i = 0; i < (o.windows ?? 600); i++) {
    const gpu = o.timed === false ? undefined : o.gpu(level, i);
    level = g.judge(level, gpu, o.budget);
    levels.push(level);
  }
  return levels;
}

const changes = (levels: number[]): number => levels.filter((l, i) => i > 0 && l !== levels[i - 1]).length;
const ups = (levels: number[]): number[] => levels.flatMap((l, i) => (i > 0 && l < levels[i - 1] ? [i] : []));

test('a steady load settles at a level that fits, from any level, and stays there', () => {
  for (const cells of [0, 0.5, 0.75, 1]) {
    for (const fixed of [0, 1.5]) {
      for (const ms of [4, 9, 12, 15, 20, 30, 60]) {
        const gpu = gpuOf(ms, cells, fixed);
        for (let start = 0; start < LEVELS.length; start++) {
          // 600 windows hold more than three waits for a step up, even doubled.
          const levels = run({ gpu, start });
          const end = levels[levels.length - 1];
          const label = `cells ${cells}, fixed ${fixed}, ${ms} ms, from ${start}: ${levels.slice(0, 40).join(' ')}`;
          assert.ok(gpu(end) <= TARGET || end === LEVELS.length - 1, label);
          assert.equal(changes(levels.slice(100)), 0, label);
          assert.ok(changes(levels) <= LEVELS.length, label);
        }
      }
    }
  }
});

test('a GPU too slow for the best level steps down and settles', () => {
  const gpu = gpuOf(25);
  const levels = run({ gpu, windows: 120 });
  const end = levels[levels.length - 1];
  assert.ok(end > 0 && gpu(end) <= TARGET && gpu(end - 1) > TARGET, levels.join(' '));
  assert.ok(levels.slice(30).every((l) => l === end), levels.join(' '));
});

test('a fast GPU climbs back to the best level after a spike', () => {
  const gpu = gpuOf(4);
  const levels = run({ gpu: (l, i) => gpu(l) + (i >= 20 && i < 26 ? 20 : 0), windows: 120 });
  assert.ok(Math.max(...levels.slice(20, 30)) > 0, levels.join(' '));
  assert.ok(levels.slice(80).every((l) => l === 0), levels.join(' '));
});

test('a step up that fails is not tried again under the same load', () => {
  // A cliff: levels 0 to 2 cost far more than their cells and pixels say.
  const cliff = [20, 18, 16, 6, 5, 4, 3];
  const levels = run({ gpu: (l) => cliff[l], start: 3 });
  assert.equal(ups(levels).length, 1, levels.slice(0, 40).join(' '));
  assert.ok(levels.slice(20).every((l) => l === 3), levels.slice(0, 40).join(' '));
});

test('a budget is kept to', () => {
  const gpu = gpuOf(8);
  const levels = run({ gpu, budget: 3, windows: 120 });
  const end = levels[levels.length - 1];
  assert.ok(gpu(end) <= 3 && gpu(end - 1) > 3, levels.join(' '));
  assert.ok(levels.slice(40).every((l) => l === end), levels.join(' '));
});

test('Auto keeps full detail with headroom, and missed callbacks cannot raise its budget', () => {
  const g = new Governor(LEVELS, 0);
  const refresh = new Refresh();
  for (let k = 0; k < 75; k++) refresh.tick((k * 1000) / 75);
  const judge = (ms: number) => g.judge(0, ms, undefined, refresh.period);
  for (let i = 0; i < 10; i++) assert.equal(judge(8.7), 0);
  assert.equal(judge(10), 0);
  for (let k = 75; k < 150; k += 2) refresh.tick((k * 1000) / 75);
  assert.equal(judge(10), 1);
  g.reset();
  for (let i = 0; i < 10; i++) assert.equal(g.judge(0, 10), 0);
});

test('Auto bounds the share of GPU time even at high refresh rates', () => {
  for (const hz of [90, 144, 240]) {
    const g = new Governor(LEVELS, 0);
    const period = 1000 / hz;
    for (let i = 0; i < 3; i++) assert.equal(g.judge(0, 0.65 * period, undefined, period), 0);
    assert.equal(g.judge(0, 0.8 * period, 10, period), 0);
    assert.equal(g.judge(0, 0.8 * period, undefined, period), 0);
    assert.equal(g.judge(0, 0.8 * period, undefined, period), 1);
  }
});

test('without the GPU timed it holds the level', () => {
  for (const start of [0, 3, 6]) {
    const levels = run({ gpu: gpuOf(40), start, timed: false });
    assert.ok(levels.every((l) => l === start), `from ${start}`);
  }
});

test('windows without a time, or with none at all, break a run and teach nothing', () => {
  // Two windows over the target with a gap between them are not two in a row.
  const gappy = run({ gpu: (l, i) => (i % 2 ? undefined : 20), windows: 60 });
  assert.ok(gappy.every((l) => l === 0), gappy.join(' '));
  // Zero and non-finite windows are no times: the climb back from level 3 still comes.
  const odd = [0, Number.NaN, Infinity];
  const fast = gpuOf(4);
  const levels = run({ gpu: (l, i) => (i < 30 ? odd[i % 3] : fast(l)), start: 3, windows: 200 });
  assert.equal(levels[levels.length - 1], 0, levels.join(' '));
});

test('a change made by hand is not taken for a failed step up', () => {
  const g = new Governor(LEVELS, 0);
  const fast = gpuOf(4);
  // Auto steps up from 3 to 2.
  let level = 3;
  for (let i = 0; i < 20 && level === 3; i++) level = g.judge(level, fast(level));
  assert.equal(level, 2);
  // The quality is chosen by hand, then Auto again, at level 0 on a heavy scene.
  g.reset();
  level = 0;
  for (let i = 0; i < 4; i++) level = g.judge(level, 27);
  assert.equal(level, 1);
  // The scene lightens: Auto climbs back to 0, as its ratios were left alone.
  for (let i = 0; i < 60; i++) level = g.judge(level, fast(level) / 2);
  assert.equal(level, 0);
});
