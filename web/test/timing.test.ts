import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Timing, sweep } from '../src/timing';

Object.assign(globalThis, { GPUBufferUsage: { QUERY_RESOLVE: 1, COPY_SRC: 2, MAP_READ: 4, COPY_DST: 8 }, GPUMapMode: { READ: 1 } });

/** A device whose readback holds the given raw timestamps, ns. */
function device(stamps: bigint[]): GPUDevice {
  const buffer = () => ({
    mapAsync: async () => {},
    getMappedRange: (_: number, size: number) => new BigInt64Array(stamps.concat(Array(size / 8).fill(0n)).slice(0, size / 8)).buffer,
    unmap: () => {},
  });
  return { createQuerySet: () => ({}), createBuffer: buffer } as unknown as GPUDevice;
}
const encoder = { resolveQuerySet: () => {}, copyBufferToBuffer: () => {} } as unknown as GPUCommandEncoder;

/** One frame of two passes: 2 ms, then one whose end is before its start. */
async function frame(timing: Timing): Promise<void> {
  timing.pass('front');
  timing.pass('tone');
  timing.finish(encoder)?.();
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
  assert.deepEqual(timing.report()?.passes, { front: 2 });
});

/** Union and own times of intervals given as [begin, end] pairs, NaN for one not read. */
function swept(iv: [number, number][]): { union: number; own: number[] } {
  const own: number[] = [];
  const begin = iv.map((i) => i[0]);
  const end = iv.map((i) => i[1]);
  const union = sweep(begin, end, iv.length, new Float64Array(2 * iv.length), own);
  // A frame nobody records takes the union alone, by another way.
  assert.equal(sweep(begin, end, iv.length, new Float64Array(2 * iv.length)), union);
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
  timing.finish(encoder)?.();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(timing.recent(), 3.5);
  const report = timing.report();
  assert.equal(report?.mean, 3.5);
  assert.deepEqual(report?.passes, { front: 3, tone: 1 });
});

test("a record gets the sum, the union, and each pass's span and own time", async () => {
  const timing = new Timing(device(overlapping));
  const got: unknown[] = [];
  timing.onFrame = (_tag, sum, union, _stretches, span, own) => got.push({ sum, union, span, own });
  timing.pass('front');
  timing.pass('tone');
  timing.finish(encoder, 0)?.();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(got, [{ sum: 4, union: 3.5, span: [3, 1], own: [2.75, 0.75] }]);
});

test('a 3D frame under profile: the rebuild, the transport beside the sources, the aux light beside the march', async () => {
  // µs, shaped as the M6 runs them. The rebuild's passes come in their own submission, 2.3 ms before the frame's.
  const passes: [string, number, number][] = [
    ['event/volume-adopt', -3000, -2500],
    ['event/volume-voxelize', -2500, -2400],
    ['event/volume-flags', -2400, -2300],
    ['sources/eddies', 0, 60],
    ['sources/gusts', 60, 120],
    ['sources/release', 120, 180],
    ['sources/totals', 180, 237],
    ['front/transport', 2, 1500],
    ['front/gas', 1500, 2000],
    ['front/pressure/0/smooth', 2000, 9000],
    ['front/to-front', 9000, 9100],
    ['sparks', 9100, 9150],
    ['light/emit', 9101, 9300],
    ['march/rays', 9300, 12900],
    ['light/aux', 9300, 10600],
    ['light/thermal', 12900, 13000],
    ['composite', 13000, 13400],
    ['tone', 13010, 13700],
  ];
  const stamps = passes.flatMap(([, b, e]) => [BigInt(10_000_000 + b * 1000), BigInt(10_000_000 + e * 1000)]);
  const timing = new Timing(device(stamps), 'split');
  let got: { sum: number; union: number; span: number[]; own: number[] } | undefined;
  timing.onFrame = (_tag, sum, union, _stretches, span, own) => (got = { sum, union, span, own });
  for (const [name] of passes) timing.pass(name);
  timing.finish(encoder, 0)?.();
  await new Promise((r) => setTimeout(r, 0));
  const r = got as NonNullable<typeof got>;
  const near = (a: number, b: number): void => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
  // The rebuild's 0.7 ms and the frame's 13.7 ms, without the gap between them.
  near(r.union, 14.4);
  near(r.sum, 16.374);
  near(timing.recent() as number, 14.4);
  near(r.own.reduce((x, y) => x + y, 0), r.union);
  r.own.forEach((o, i) => assert.ok(o <= r.span[i] + 1e-12, passes[i][0]));
  const own = (name: string): number => r.own[passes.findIndex(([n]) => n === name)];
  near(own('light/aux'), 0.65);
  near(own('march/rays'), 2.95);
  near(own('sources/eddies'), 0.031);
  near(own('event/volume-adopt'), 0.5);
});
