import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Governor, type Level, recoveryLevel } from '../src/govern';
import { rateCap, Refresh } from '../src/pace';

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

test('a slower cap leaves room for both solver steps while still respecting a fixed GPU budget', () => {
  const { period } = rateCap('30')!;
  const g = new Governor(LEVELS, 0);
  for (let i = 0; i < 3; i++) assert.equal(g.judge(0, 15, undefined, period), 0);
  assert.equal(g.judge(0, 24, undefined, period), 0);
  assert.equal(g.judge(0, 24, undefined, period), 1);
  const fixed = new Governor(LEVELS, 0);
  assert.equal(fixed.judge(0, 15, 11, period), 0);
  assert.equal(fixed.judge(0, 15, 11, period), 1);
});

test('Auto honors the limit it started with until the next visit', () => {
  const saved = { losses: 1, level: 3 };
  const last = LEVELS.length - 1;
  const floor = recoveryLevel(saved, last);
  assert.equal(floor, 3);
  const governor = new Governor(LEVELS, floor);
  let level = governor.judge(4, undefined);
  assert.equal(level, 4);
  saved.losses = 0;
  for (let i = 0; i < 60; i++) level = governor.judge(level, 1);
  assert.equal(level, 3);
  assert.equal(recoveryLevel(saved, last), 0);
});

test('a second tab retrying from High cannot undo a retry below Low', () => {
  const last = LEVELS.length - 1;
  const saved = { losses: 1, level: 5 };
  assert.equal(recoveryLevel(saved, last, 1), 5);
  assert.equal(recoveryLevel(saved, last, 6), 6);
  assert.equal(recoveryLevel({ ...saved, losses: 0 }, last, 1), 1);
});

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

/** A visit after one that left `settled`: its windows with frames over 60 Hz, and what it leaves. */
function visit(gpu: Run['gpu'], settled: number, windows = 60): { late: number; settled: number } {
  const g = new Governor(LEVELS, 0, settled);
  let level = g.start;
  let late = 0;
  for (let i = 0; i < windows; i++) {
    const ms = gpu(level, i);
    if (ms !== undefined && ms > CAPPED) late++;
    level = g.judge(level, ms);
  }
  return { late, settled: g.settled };
}

test('a slower GPU stutters its way down on the first visit only, also after short ones', () => {
  for (const ms of [18, 30, 45]) {
    let last = visit(gpuOf(ms), 0);
    assert.ok(last.late > 0, `${ms} ms`);
    for (const windows of [60, 2, 2, 2, 2, 2, 2, 60]) {
      last = visit(gpuOf(ms), last.settled, windows);
      assert.equal(last.late, 0, `${ms} ms`);
    }
  }
});

test('detail lost to a passing load comes back over the next visits', () => {
  let { settled } = visit((l, i) => gpuOf(i < 8 ? 30 : 11)(l), 0);
  assert.ok(settled > 0);
  for (let i = 1; i < LEVELS.length; i++) settled = visit(gpuOf(11), settled).settled;
  assert.equal(settled, 0);
  assert.equal(visit(gpuOf(11), 3, 4).settled, 3, 'before the better level held');
});

test('a visit without GPU times leaves what the last one settled at', () => {
  assert.equal(visit(() => undefined, 5).settled, 5);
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

test('a second spike after returning to a level that fit still lets Auto recover', () => {
  const levels = run({
    gpu: (l, i) => ([10, 11, 20, 21].includes(i) ? 14 : l ? 7 : 9),
  });
  assert.deepEqual([levels[11], levels[19], levels[21]], [1, 0, 1]);
  assert.equal(ups(levels).length, 2);
  assert.ok(levels.slice(22, 28).every((l) => l === 1));
  assert.ok(levels.slice(60).every((l) => l === 0));
});

test('Auto can climb back through an intermediate level after two bursts', () => {
  const quiet = gpuOf(7.4);
  const levels = run({
    gpu: (l, i) => quiet(l) * ((i >= 10 && i < 15) || (i >= 21 && i < 24) ? 1.8 : 1),
  });
  assert.deepEqual([levels[14], levels[20], levels[23]], [2, 1, 2]);
  assert.ok(levels.slice(60).every((l) => l === 0));
});

test('a failed climb at 144 Hz leaves room to recover with a longer draw period', () => {
  for (const [period, full, low] of [
    [undefined, 6, 4.4],
    [1000 / 60.04, 6, 4.4],
    [1000 / 90, 4.2, 3.1],
    [CAPPED, 8.57, 6.8],
  ] as const) {
    const g = new Governor(LEVELS, 0);
    g.reset();
    let level = 0;
    for (let i = 0; i < 60; i++) {
      const cost = [10, 11, 20, 21].includes(i) ? [6, 4.6] : i >= 34 && i < 38 ? [6.8, 4.55] : [4, 2.88];
      level = g.judge(level, cost[level], undefined, 1000 / 144);
    }
    assert.equal(level, 1);
    g.reset();
    for (let i = 0; i < 60; i++) level = g.judge(level, level ? low : full, undefined, period);
    assert.equal(level, 0);
  }
});

test('a spike during a retry does not hold Auto down in a smaller window', () => {
  const g = new Governor(LEVELS, 0);
  let level = 0;
  for (let i = 0; i < 120; i++) {
    if (i === 36) {
      assert.equal(level, 1);
      g.reset();
    }
    const cost = [10, 11, 20, 21].includes(i) ? [14.18, 11.25] : i >= 34 && i < 42 ? [16, 12.36] : [8.57, 6.8];
    level = g.judge(level, cost[level] * (i < 36 ? 1 : 0.65));
  }
  assert.equal(level, 0);
});

test('a level that ran steadily gets one retry even if both settled windows are slow', () => {
  for (const lasting of [false, true]) {
    const slow = (i: number) => lasting ? i >= 10 : [10, 11, 19, 20].includes(i);
    const levels = run({ gpu: (l, i) => l ? 7 : slow(i) ? 14 : 9 });
    assert.equal(ups(levels).length, 2);
    assert.equal(levels.at(-1), lasting ? 1 : 0);
  }
});

test('relighting during a failed climb cannot restart the same climb every time', () => {
  const g = new Governor(LEVELS, 0);
  let level = 0;
  let climbs = 0;
  for (let i = 0; i < 300; i++) {
    if (i % 10 === 0) g.reset();
    const next = g.judge(level, level ? 4.4 : 14);
    if (next < level) climbs++;
    level = next;
  }
  assert.equal(climbs, 1);
  assert.equal(level, 1);
});

test('Auto tries a costly level only once per frame rate across repeated switches and resizes', () => {
  const g = new Governor(LEVELS, 0);
  let level = 1;
  let climbs = 0;
  for (let i = 0; i < 600; i++) {
    const capped = i % 120 >= 60;
    if (i % 20 === 0) g.reset();
    const gpu = capped ? [14, 4.4] : [6.8, 2.88];
    const next = g.judge(level, gpu[level], undefined, capped ? undefined : 1000 / 144);
    if (next < level) climbs++;
    level = next;
  }
  assert.equal(climbs, 2);
  assert.equal(level, 1);
});

test('one cheap window after settling does not earn another try at an expensive level', () => {
  let full = 0;
  const levels = run({
    start: 1,
    gpu: (l) => (l ? 7 : ++full === 2 ? 9 : 14),
  });
  assert.equal(ups(levels).length, 1);
  assert.equal(levels.at(-1), 1);
});

test('a budget is kept to', () => {
  const gpu = gpuOf(8);
  const levels = run({ gpu, budget: 3, windows: 120 });
  const end = levels[levels.length - 1];
  assert.ok(gpu(end) <= 3 && gpu(end - 1) > 3, levels.join(' '));
  assert.ok(levels.slice(40).every((l) => l === end), levels.join(' '));
});

test('on battery the picture gets lighter, and what it had comes back once plugged in', () => {
  for (const [ms, plugged] of [[3, 0], [6, 0], [11, 0], [14, 2], [40, 5]]) {
    const gpu = gpuOf(ms);
    const g = new Governor(LEVELS, 0);
    let level = 0;
    const settle = (battery: boolean, windows: number) => {
      for (let i = 0; i < windows; i++) level = g.judge(level, gpu(level), undefined, CAPPED, battery);
      return level;
    };
    assert.equal(settle(false, 60), plugged);
    const light = settle(true, 60);
    assert.equal(g.settled, plugged);
    assert.ok(gpu(light) <= CAPPED / 4 || light === LEVELS.length - 1, `${ms} ms, level ${light}`);
    assert.ok(ms > 3 ? light > plugged : light === plugged);
    assert.equal(settle(true, 3600), light);
    assert.equal(settle(false, 1), plugged);
    assert.equal(settle(false, 600), plugged);
    assert.equal(settle(true, 1), light);
    // The next visit knows both, and tries one level better.
    const next = new Governor(LEVELS, 0, g.settled, g.unplugged);
    assert.equal(next.start, Math.max(0, plugged - 1));
    assert.equal(next.judge(next.start, gpu(next.start), undefined, CAPPED, true), Math.max(0, light - 1));
  }
});

test('a passing load on battery is forgotten over the next visits', () => {
  // The last number is the windows on battery before the plug goes in, if it does.
  for (const [settled, unplugged, onBattery] of [[0, 3, 60], [3, undefined, 60], [3, 3, 20]] as const) {
    // The first visit on battery starts by the level for the plug, so a slow GPU need not stutter.
    // None starts above the level a lost device left.
    for (const best of [0, 4]) {
      const first = new Governor(LEVELS, best, settled, unplugged);
      assert.equal(first.judge(best, 4, undefined, CAPPED, true), Math.max(best, 2));
    }
    let g = new Governor(LEVELS, 0, settled, unplugged);
    for (let visit = 0; visit < 4; visit++) {
      let level = g.start;
      for (let i = 0; i < 60; i++) level = g.judge(level, gpuOf(4)(level), undefined, CAPPED, i < onBattery);
      g = new Governor(LEVELS, 0, g.settled, g.unplugged);
    }
    assert.equal(g.unplugged, 0);
    if (onBattery < 60) assert.equal(g.settled, 0);
  }
});

test('the battery changes nothing for a budget or where the browser cannot time the GPU', () => {
  for (const [gpu, budget] of [[gpuOf(9), 4], [gpuOf(9), 12], [() => undefined, undefined]] as const) {
    const [level, plugged] = [true, false].map((unplug) => {
      const g = new Governor(LEVELS, 0, 0, 4);
      const levels = [0];
      for (let i = 0; i < 120; i++) levels.push(g.judge(levels[i], gpu(levels[i]), budget, CAPPED, unplug && i < 60));
      return levels;
    });
    assert.deepEqual(level, plugged);
  }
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

test('bare coals never raise the quality or prove a level, and still lower it when they cost too much', () => {
  for (const [ms, budget, unplug, end] of [[7, undefined, false, 2], [1, undefined, false, 2], [5.5, undefined, true, 3], [9, 6, false, 4]] as const) {
    const g = new Governor(LEVELS, 0, 4), coals = gpuOf(ms / (gpuOf(1)(2)));
    let level = 2;
    for (let i = 0; i < 120; i++) level = g.judge(level, i ? coals(level) : 9, budget, CAPPED, unplug && i > 0, i > 0);
    assert.equal(level, end, `${ms} ms, budget ${budget}, unplugged ${unplug}`);
    if (level === 2) assert.equal(g.settled, 4);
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
