import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Governor, type Level } from '../src/govern';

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
  gpu: (level: number, window: number) => number;
  period?: (window: number) => number;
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
    level = g.judge(level, gpu, o.period?.(i) ?? CAPPED, o.budget);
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

test('without the GPU timed it holds the level', () => {
  for (const start of [0, 3, 6]) {
    const levels = run({ gpu: gpuOf(40), start, timed: false });
    assert.ok(levels.every((l) => l === start), `from ${start}`);
  }
});

test('uncapped, the display period sets the target: 50 Hz and 144 Hz', () => {
  // 13 ms fits 70% of 20 ms but not of 16.7 ms.
  const gpu = gpuOf(13);
  assert.ok(run({ gpu, period: () => 20 }).every((l) => l === 0));
  assert.ok(run({ gpu, windows: 60 }).some((l) => l > 0));
  // At 144 Hz, 70% of the period is 4.9 ms: 4 ms holds, 6 ms steps down and settles.
  const p144 = (): number => 1000 / 144;
  assert.ok(run({ gpu: gpuOf(4), period: p144 }).every((l) => l === 0));
  const slow = gpuOf(6);
  const levels = run({ gpu: slow, period: p144, windows: 120 });
  const end = levels[levels.length - 1];
  assert.ok(end > 0 && slow(end) <= 0.7 * p144(), levels.join(' '));
  assert.ok(levels.slice(30).every((l) => l === end), levels.join(' '));
});

test('a period that has not held steady changes nothing', () => {
  const levels = run({ gpu: gpuOf(6), period: (i) => (i < 30 && i % 2 ? CAPPED : 1000 / 144), windows: 60 });
  assert.ok(levels.slice(0, 30).every((l) => l === 0), levels.join(' '));
  assert.ok(levels.slice(30).some((l) => l > 0), levels.join(' '));
});
