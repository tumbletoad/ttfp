import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mp4 } from '../src/mp4';

const HOLDERS = ['moov', 'trak', 'mdia', 'minf', 'dinf', 'stbl'];

/** Every box by its type, as a view on its body. Fails if a box does not end where the next one starts. */
function boxes(file: Uint8Array, from = 0, to = file.length, found: Record<string, { start: number; view: DataView }> = {}) {
  while (from < to) {
    const size = new DataView(file.buffer).getUint32(from), type = String.fromCharCode(...file.subarray(from + 4, from + 8));
    assert.ok(size >= 8 && from + size <= to, `${type} of ${size} bytes at ${from}`);
    if (HOLDERS.includes(type)) boxes(file, from + 8, from + size, found);
    else found[type] = { start: from + 8, view: new DataView(file.buffer, from + 8, size - 8) };
    from += size;
  }
  assert.equal(from, to);
  return found;
}

test('a player finds every frame of the file at its own time, also one sent early', async () => {
  const at = [0, 100_000, 33_000, 200_000];
  const shots = at.map((at, i) => ({ at, key: !i, data: new Uint8Array(3 + i).fill(10 + i) }));
  const file = new Uint8Array(await mp4(shots, 250_000, 640, 360, { codec: 'avc1.640028', description: new Uint8Array([1, 100, 0, 40]) }).arrayBuffer());
  const { mvhd, stts, ctts, stss, stsz, stco, mdat } = boxes(file);
  const row = (view: DataView, k: number) => view.getInt32(8 + 4 * k);
  let start = 0, byte = stco.view.getUint32(8);
  assert.equal(byte, mdat.start);
  shots.forEach((s, i) => {
    assert.ok(Math.abs((start + row(ctts.view, 2 * i + 1)) / 90_000 - s.at / 1e6) < 1e-4);
    start += row(stts.view, 2 * i + 1);
    const size = stsz.view.getUint32(12 + 4 * i);
    assert.deepEqual(file.slice(byte, byte + size), s.data);
    byte += size;
  });
  assert.equal(byte, file.length);
  assert.equal(start, 22_500);
  assert.equal(mvhd.view.getUint32(16), start);
  assert.deepEqual([row(stss.view, -1), row(stss.view, 0)], [1, 1]);
});
