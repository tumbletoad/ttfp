import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Timing, sweep } from '../src/timing';

Object.assign(globalThis, { GPUBufferUsage: { QUERY_RESOLVE: 1, COPY_SRC: 2, MAP_READ: 4, COPY_DST: 8 }, GPUMapMode: { READ: 1 } });

/** A device whose readback holds the given raw timestamps, ns. */
function device(stamps: bigint[], mapAsync = async () => {}): GPUDevice {
  const buffer = () => ({
    mapAsync,
    getMappedRange: (_: number, size: number) => new BigInt64Array(stamps.concat(Array(size / 8).fill(0n)).slice(0, size / 8)).buffer,
    unmap: () => {},
  });
  return { createQuerySet: () => ({}), createBuffer: buffer, createCommandEncoder: () => encoder, queue: { submit: () => {} } } as unknown as GPUDevice;
}
const encoder = { resolveQuerySet: () => {}, copyBufferToBuffer: () => {}, finish: () => ({}) } as unknown as GPUCommandEncoder;

/** One frame of two passes: 2 ms, then one whose end is before its start. */
async function frame(timing: Timing): Promise<void> {
  timing.pass('front');
  timing.pass('tone');
  timing.finish();
  timing.flush();
  await new Promise((r) => setTimeout(r, 0));
}
const stamps = [0n, 2_000_000n, 5_000_000n, 4_000_000n];

test('with profile, a frame with a pass not read stays out of the live window', async () => {
  const timing = new Timing(device(stamps), 'split');
  await frame(timing);
  assert.equal(timing.recent(), undefined);
  assert.equal(timing.report(), undefined);
});

test('without profile, a frame counts with the passes that were read, as on main', async () => {
  const timing = new Timing(device(stamps));
  await frame(timing);
  assert.equal(timing.recent(), 2);
  assert.equal(timing.report()?.mean, 2);
});

test('a frame with no pass read does not lower the mean', async () => {
  const timing = new Timing(device([4_000_000n, 1_000_000n]));
  timing.pass('front');
  timing.finish();
  timing.flush();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(timing.recent(), undefined);
});

/** Union and own times of intervals given as [begin, end] pairs, NaN for one not read. */
function swept(iv: [number, number][]): { union: number; own: number[] } {
  const own: number[] = [];
  const begin = iv.map((i) => i[0]);
  const end = iv.map((i) => i[1]);
  const union = sweep(begin, end, iv.length, new Uint32Array(iv.length), own);
  // The meter gets the same total when nobody records.
  assert.equal(sweep(begin, end, iv.length, new Uint32Array(iv.length)), union);
  return { union, own };
}

test('passes one after another: the union is their sum, each owns its span', () => {
  assert.deepEqual(swept([[0, 2], [3, 4], [4, 7]]), { union: 6, own: [2, 1, 3] });
});

test('a pass inside another shares the time it runs with it', () => {
  assert.deepEqual(swept([[0, 10], [2, 4]]), { union: 10, own: [9, 1] });
});

test('passes that partly overlap share the overlap', () => {
  assert.deepEqual(swept([[0, 3], [2, 6], [5, 8]]), { union: 8, own: [2.5, 3, 2.5] });
});

test('identical passes share all of it', () => {
  assert.deepEqual(swept([[1, 5], [1, 5], [1, 5]]), { union: 4, own: [4 / 3, 4 / 3, 4 / 3] });
});

test('out-of-order and nested passes keep their shares in submission order', () => {
  const r = swept([[6, 9], [0, 10], [4, 6], [1, 3], [2, 2]]);
  assert.deepEqual(r, { union: 10, own: [1.5, 6.5, 1, 1, 0] });
});

test('a pass not read is left out, and the others own the union', () => {
  const r = swept([[0, 4], [NaN, NaN], [3, 5]]);
  assert.equal(r.union, 5);
  assert.deepEqual(r.own, [3.5, NaN, 1.5]);
});

// The front runs 0 to 3 ms, tone from 2.5 to 3.5: their spans add up to 4 ms, the frame took 3.5.
const overlapping = [0n, 3_000_000n, 2_500_000n, 3_500_000n];

test("the meter and the governor get a frame's GPU time as the union of its passes", async () => {
  const timing = new Timing(device(overlapping));
  timing.pass('front');
  timing.pass('tone');
  timing.finish();
  timing.flush();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(timing.recent(), 3.5);
  assert.equal(timing.report()?.mean, 3.5);
});

test("the meter keeps the last second's GPU time until the next second's first frame is read", async () => {
  const now = [0n, 2_000_000n];
  const timing = new Timing(device(now));
  await frame(timing);
  assert.equal(timing.report()?.mean, 2);
  // The governor's report empties the window; the readbacks of the frames since are still out.
  assert.equal(timing.recent(), 2);
  now[1] = 5_000_000n;
  await frame(timing);
  assert.equal(timing.recent(), 5);
  assert.equal(timing.report()?.mean, 5);
});

test('after forget, or a second with no frame read, the meter shows no GPU time', async () => {
  const timing = new Timing(device(stamps));
  await frame(timing);
  timing.report();
  timing.forget();
  assert.equal(timing.recent(), undefined);
  await frame(timing);
  timing.report();
  assert.equal(timing.report(), undefined);
  assert.equal(timing.recent(), undefined);
});

test('a late read and a draw awaiting resolve survive a tab change only in the recording', async () => {
  for (const method of [undefined, 'inside', 'split'] as const) {
    const reads: (() => void)[] = [];
    const timing = new Timing(device(overlapping, () => new Promise<void>(resolve => reads.push(resolve))), method);
    const got: number[][] = [];
    timing.onFrame = (tag, sum, union) => got.push([tag, sum, union]);
    timing.pass('front');
    timing.pass('tone');
    timing.finish(0);
    timing.pass('front');
    timing.finish(1);
    timing.forget();
    timing.forget();
    timing.pass('frame');
    timing.finish(2);
    const drained = timing.drain();

    reads[1]();
    await Promise.resolve();
    assert.equal(timing.recent(), undefined);
    reads[2]();
    reads[0]();
    await drained;
    assert.deepEqual(got, [[1, 3, 3], [2, 3, 3], [0, 4, 3.5]]);
    assert.equal(timing.recent(), 3);
    assert.deepEqual(timing.report(), { mean: 3, passes: new Set(['frame']) });
  }
});

test('an ordinary report keeps a read in flight for the next window, with the passes it had', async () => {
  const timing = new Timing(device(overlapping));
  timing.pass('map');
  timing.finish();
  timing.pass('front');
  timing.pass('tone');
  timing.finish();
  await Promise.resolve();
  timing.flush();
  assert.deepEqual(timing.report(), { mean: 3, passes: new Set(['map']) });
  assert.equal(timing.recent(), 3);
  await Promise.resolve();
  assert.equal(timing.recent(), 3.5);
  assert.deepEqual(timing.report(), { mean: 3.5, passes: new Set(['front', 'tone']) });
});

test("a record gets the sum, the union, and each pass's span and own time", async () => {
  const timing = new Timing(device(overlapping));
  const got: unknown[] = [];
  timing.onFrame = (_tag, sum, union, _stretches, span, own) => got.push({ sum, union, span, own });
  timing.pass('front');
  timing.pass('tone');
  timing.finish(0);
  timing.flush();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(got, [{ sum: 4, union: 3.5, span: [3, 1], own: [2.75, 0.75] }]);
});

test('a record hears only of its own frames, also when their read fails', async () => {
  for (const fails of [false, true]) {
    const timing = new Timing(device(overlapping, async () => { if (fails) throw new Error('lost'); }));
    const got: number[][] = [];
    timing.onFrame = (tag, sum, union) => got.push([tag, sum, union]);
    timing.pass('front');
    timing.finish();
    timing.pass('front');
    timing.finish(1);
    await timing.drain();
    assert.deepEqual(got, [fails ? [1, NaN, NaN] : [1, 3, 3]]);
  }
});

/** A timer of frames of one 2 ms pass, and what its device was asked for, in order. */
function logged(buffer?: object): { timing: Timing; log: string[] } {
  const log: string[] = [];
  const own = { resolveQuerySet: (_set: unknown, first: number, n: number) => log.push('resolve ' + first + ' ' + n), copyBufferToBuffer: () => log.push('copy'), finish: () => ({}) };
  const dev = device([0n, 2_000_000n]) as unknown as Record<string, unknown>;
  if (buffer) dev.createBuffer = () => buffer;
  dev.createCommandEncoder = () => (log.push('encoder'), own);
  dev.queue = { submit: () => log.push('submit') };
  return { timing: new Timing(dev as unknown as GPUDevice), log };
}

test("a frame is resolved in a command buffer of its own, submitted before the next frame's first pass", async () => {
  const { timing, log } = logged();
  timing.pass('front');
  timing.finish();
  assert.deepEqual(log, []);
  timing.pass('front');
  timing.pass('tone');
  assert.deepEqual(log, ['encoder', 'resolve 0 2', 'copy', 'submit']);
  timing.finish();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(timing.report()?.mean, 2);
  timing.flush();
  timing.flush();
  assert.deepEqual(log.slice(4), ['encoder', 'resolve 0 4', 'copy', 'submit']);
});

test('with timing switched off, the frame that ended is still read, and an untimed one asks for nothing', async () => {
  const { timing, log } = logged();
  timing.pass('front');
  timing.finish();
  timing.enabled = false;
  assert.equal(timing.pass('front'), undefined);
  timing.finish();
  timing.pass('front');
  timing.finish();
  timing.flush();
  assert.deepEqual(log, ['encoder', 'resolve 0 2', 'copy', 'submit']);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(timing.recent(), 2);
});

test("a record's last frame is read when the record drains, with no frame after it", async () => {
  const { timing } = logged();
  const got: number[] = [];
  timing.onFrame = (tag, _sum, union) => got.push(tag, union);
  timing.pass('front');
  timing.finish(7);
  await timing.drain();
  assert.deepEqual(got, [7, 2]);
});

test('ordinary timing includes moving wood in the union and resolves the preceding draw first', async () => {
  const timing = new Timing(device(overlapping));
  const got: unknown[] = [];
  timing.onFrame = (tag, sum, union, spans) => got.push([tag, sum, union, spans.map(s => s.name)]);
  const event = timing.event;
  timing.pass('tone');
  timing.finish(1);
  event('wood');
  timing.pass('front');
  timing.finish(2);
  await timing.drain();
  assert.deepEqual(got, [[1, 3, 3, ['tone']], [2, 4, 3.5, ['event/wood', 'front']]]);
  assert.equal(timing.report()?.mean, 3.25);
  assert.equal(timing.recent(), 3.25);
});

test('two full rebuilds and four moving steps leave room for the entire draw at 30 fps', () => {
  const { timing, log } = logged();
  let queries = 0;
  const check = (writes: GPUComputePassTimestampWrites | undefined) => {
    assert.equal(writes?.beginningOfPassWriteIndex, queries++);
    assert.equal(writes?.endOfPassWriteIndex, queries++);
  };
  for (let i = 0; i < 6; i++) {
    const rebuild = i < 2;
    for (const name of rebuild ? ['carry-heat', 'ground', 'resample'] : ['obstacles']) check(timing.event(name));
    check(timing.event('fit'));
    check(timing.event('carry-wood'));
    for (let tile = 0; tile < 8 * 9; tile++) {
      check(timing.event('wood-depth'));
      check(timing.event(rebuild ? 'surfaces' : 'wood'));
    }
    if (!rebuild) for (const name of ['sources', 'front', 'sparks']) check(timing.pass(name));
    check(timing.pass('light'));
  }
  for (const name of ['frame', 'composite', 'bloom', 'tone']) check(timing.pass(name));
  timing.finish();
  timing.flush();
  assert.deepEqual(log, ['encoder', 'resolve 0 ' + queries, 'copy', 'submit']);
});

test('a full query set or switching timing off mid-frame cannot report a prefix as a draw', async () => {
  const { timing, log } = logged();
  const got: number[] = [];
  timing.onFrame = (_tag, _sum, union) => got.push(union);
  for (let i = 0; i < timing.queries.count / 2; i++) assert.ok(timing.event('wood'));
  assert.equal(timing.pass('tone'), undefined);
  timing.finish(1);
  timing.event('ground');
  timing.enabled = false;
  assert.equal(timing.pass('frame'), undefined);
  timing.finish(2);
  await timing.drain();
  assert.deepEqual(log, []);
  assert.deepEqual(got, [NaN, NaN]);
  assert.equal(timing.recent(), undefined);
  timing.enabled = true;
  assert.equal(timing.pass('tone')?.beginningOfPassWriteIndex, 0);
  timing.finish(3);
  await timing.drain();
  assert.deepEqual(got, [NaN, NaN, 2]);
});

test('enabling timing after untimed layout work cannot report just the draw', async () => {
  const { timing, log } = logged();
  const got: number[] = [];
  timing.onFrame = (_tag, _sum, union) => got.push(union);
  timing.enabled = false;
  timing.event('ground');
  timing.enabled = true;
  timing.forget();
  timing.pass('tone');
  timing.finish(1);
  await timing.drain();
  assert.deepEqual(log, []);
  assert.deepEqual(got, [NaN]);
  assert.equal(timing.recent(), undefined);

  timing.enabled = false;
  timing.pass('tone');
  timing.finish(2);
  timing.enabled = true;
  timing.pass('tone');
  timing.finish(3);
  await timing.drain();
  assert.deepEqual(got, [NaN, 2]);
  assert.equal(timing.recent(), 2);
});

test('with every readback still out, a frame is dropped without an encoder, and a record is told', () => {
  const { timing, log } = logged({ mapAsync: () => new Promise<void>(() => {}), getMappedRange: () => new ArrayBuffer(0), unmap: () => {} });
  const got: number[] = [];
  timing.onFrame = (tag, _sum, union) => got.push(tag, union);
  for (let f = 0; f < 5; f++) {
    timing.pass('front');
    timing.finish(f);
  }
  timing.flush();
  assert.equal(log.filter((x) => x === 'encoder').length, 4);
  assert.deepEqual(got, [4, NaN]);
});
