import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { tuck, untuck } from '../src/photo';

const chunk = (type: string, data: Buffer): Buffer => {
  const body = Buffer.concat([Buffer.from(type), data]), size = Buffer.alloc(4), check = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  check.writeUInt32BE(crc32(body));
  return Buffer.concat([size, body, check]);
};
/** A PNG of 1 by 1, with its picture in as many chunks as a browser might use. */
const png = (): Blob => {
  const head = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
  const picture = deflateSync(Buffer.from([0, 255, 120, 20]));
  return new Blob([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', picture.subarray(0, 5)),
    chunk('IDAT', picture.subarray(5)), chunk('IEND', Buffer.alloc(0))], { type: 'image/png' });
};
const chunks = async (photo: Blob) => {
  const bytes = Buffer.from(await photo.arrayBuffer()), found: { type: string; data: Buffer }[] = [];
  for (let at = 8; at < bytes.length;) {
    const size = bytes.readUInt32BE(at), body = bytes.subarray(at + 4, at + 8 + size);
    assert.equal(bytes.readUInt32BE(at + 8 + size), crc32(body));
    found.push({ type: body.subarray(0, 4).toString(), data: body.subarray(4) });
    at += 12 + size;
  }
  return found;
};

test('a photo gives back the fire put in it and stays a valid picture', async () => {
  const fire = JSON.stringify({ logs: Array.from({ length: 400 }, (_, i) => [i / 7, 'schürhaken']) });
  const plain = png(), photo = await tuck(plain, fire);
  assert.equal(photo.type, 'image/png');
  assert.equal(await untuck(photo), fire);
  const parts = await chunks(photo);
  assert.deepEqual(parts.map(p => p.type), ['IHDR', 'IDAT', 'IDAT', 'fiRe', 'IEND']);
  assert.deepEqual(parts.filter(p => p.type !== 'fiRe'), await chunks(plain));
  assert.ok(parts[3].data.length < fire.length / 3);
});

test('a picture without a fire, a cut off photo and other files give nothing or fail', async () => {
  const photo = await tuck(png(), 'x'.repeat(1000));
  for (const other of [png(), new Blob([]), new Blob(['not a picture at all']), photo.slice(0, 60)]) {
    assert.equal(await untuck(other), undefined);
  }
  await assert.rejects(untuck(photo.slice(0, photo.size - 24)));
});

test('a file made to unpack without end is dropped', async () => {
  const bomb = await tuck(png(), ' '.repeat(1 << 23));
  assert.ok(bomb.size < 20_000);
  assert.equal(inflateSync((await chunks(bomb))[3].data).length, 1 << 23);
  assert.equal(await untuck(bomb), undefined);
});
