// The frame tools write 8-bit RGBA PNGs with filter zero on every row.
import { readFileSync } from 'node:fs';
import { crc32, deflateSync, inflateSync } from 'node:zlib';

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function chunk(type, data) {
  const buf = Buffer.alloc(12 + data.length);
  buf.writeUInt32BE(data.length);
  buf.write(type, 4);
  buf.set(data, 8);
  buf.writeUInt32BE(crc32(buf.subarray(4, -4)), 8 + data.length);
  return buf;
}

export function png(rgba, w, h, stride = 4 * w) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(w, 0);
  header.writeUInt32BE(h, 4);
  header.set([8, 6], 8);
  const raw = Buffer.alloc((4 * w + 1) * h);
  for (let y = 0; y < h; y++) {
    raw.set(rgba.subarray(y * stride, y * stride + 4 * w), y * (4 * w + 1) + 1);
  }
  return Buffer.concat([
    signature,
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export function readFrame(file) {
  const buf = readFileSync(file);
  // IHDR is always first. One or more IDAT chunks hold the pixels.
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  const idat = [];
  for (let p = signature.length; p < buf.length;) {
    const len = buf.readUInt32BE(p);
    if (buf.toString('ascii', p + 4, p + 8) === 'IDAT') idat.push(buf.subarray(p + 8, p + 8 + len));
    p += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  // Skip the first filter byte and step over the rest without copying the whole frame.
  return { w, h, px: raw.subarray(1), stride: 4 * w + 1 };
}
