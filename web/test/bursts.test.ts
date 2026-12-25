import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Bursts } from '../src/bursts';
import { BURSTS } from '../src/grid';

test('a late read never holds up the next spark step or brings back a silenced pop', async () => {
  Object.assign(globalThis, { GPUBufferUsage: { MAP_READ: 1, COPY_DST: 8 }, GPUMapMode: { READ: 1 } });
  const heard: number[][] = [], copies: number[] = [];
  const listener = new Bursts((...args) => heard.push(args));
  let finish: () => void;
  const buffer = {
    mapState: 'unmapped',
    mapAsync() {
      buffer.mapState = 'pending';
      return new Promise<void>(resolve => { finish = resolve; });
    },
    getMappedRange: () => Float32Array.of(3, -0.5, 6, 0.25).buffer,
    unmap() { buffer.mapState = 'unmapped'; },
    destroy() { buffer.mapState = 'destroyed'; },
  };
  const device = { createBuffer: () => buffer } as unknown as GPUDevice;
  const encoder = { copyBufferToBuffer(_s: GPUBuffer, offset: number, to: unknown, from: number, size: number) {
    assert.equal(offset, 4 * BURSTS);
    assert.equal(to, buffer);
    assert.equal(from, 0);
    copies.push(size);
  } } as unknown as GPUCommandEncoder;
  const step = (sparks = 1) => {
    const listen = listener.listen(sparks);
    listener.copy(device, encoder, {} as GPUBuffer)?.submitted();
    return listen;
  };
  assert.deepEqual([step(0), step(), step(), step(), step()], [0, 2, 1, 1, 1]);
  assert.deepEqual(Array.from({ length: 10 }, () => step()), [2, 1, 1, 1, 2, 1, 1, 1, 2, 1]);
  assert.deepEqual(copies, [16]);
  finish!();
  await Promise.resolve();
  assert.deepEqual(heard, [[0.25, 3, 6]]);
  assert.deepEqual([step(), step()], [1, 1]);
  assert.deepEqual(copies, [16, 16]);
  listener.stop();
  finish!();
  await Promise.resolve();
  assert.equal(buffer.mapState, 'destroyed');
  assert.equal(heard.length, 1);
});
