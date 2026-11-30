import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Governor } from '../src/govern';

const LEVELS = 7;

/**
 * The levels a governor sets over `windows` windows of a second, on a display that gives
 * `rate(level)` frames a second and a GPU that takes `gpu(level)` ms a frame, read only
 * where it can be timed and is: always with a budget, else while the governor samples.
 */
function run(o: { rate: (l: number) => number; gpu?: (l: number) => number; target?: number; budget?: number; windows?: number }): number[] {
  const g = new Governor(LEVELS);
  let level = 0;
  const levels: number[] = [];
  let timed = o.budget !== undefined;
  for (let i = 0; i < (o.windows ?? 40); i++) {
    const gpu = o.gpu && timed ? o.gpu(level) : undefined;
    level = g.judge(level, { rate: o.rate(level), target: o.target ?? 60, gpu, budget: o.budget }, o.gpu !== undefined);
    timed = o.budget !== undefined || g.sampling;
    levels.push(level);
  }
  return levels;
}

test('a healthy 50 Hz display keeps its quality where the GPU can be timed', () => {
  const levels = run({ rate: () => 50, gpu: () => 4 });
  assert.ok(levels.every((l) => l === 0), levels.join(' '));
});

test('a healthy 50 Hz display untimed tries one step down and takes it back', () => {
  const levels = run({ rate: () => 50 });
  assert.ok(Math.max(...levels) <= 1, levels.join(' '));
  assert.ok(levels.slice(2).every((l) => l === 0), levels.join(' '));
});

test('a GPU that cannot keep up steps down until it does, timed or not', () => {
  // 24, 20, 16, 12 and 8 ms a frame, and the frames a second that allows, at most 60.
  const gpu = (l: number): number => 24 - 4 * l;
  const rate = (l: number): number => Math.min(60, 1000 / gpu(l));
  // It settles where the frames keep up, 2 or 3, without falling further.
  for (const timed of [true, false]) {
    const levels = run({ rate, gpu: timed ? gpu : undefined });
    const last = levels.slice(-10);
    assert.ok(last.every((l) => l === last[0]) && rate(last[0]) >= 54 && Math.max(...levels) <= 3, `${timed ? 'timed' : 'untimed'}: ${levels.join(' ')}`);
  }
});

test('a budget steps down until the GPU keeps to it', () => {
  const levels = run({ rate: () => 60, gpu: (l) => 9 - l, budget: 4 });
  assert.equal(levels[levels.length - 1], 5, levels.join(' '));
});

test('a display that keeps up keeps the level', () => {
  assert.ok(run({ rate: () => 60, gpu: () => 5 }).every((l) => l === 0));
  assert.ok(run({ rate: () => 144, target: 144 }).every((l) => l === 0));
});
