import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Timing } from '../src/timing';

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
