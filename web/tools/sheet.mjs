// Tiles frames that capture.mjs wrote into one contact sheet, each shrunk by a factor.
//
//   node tools/sheet.mjs --out sheet.png --cols 3 --shrink 2 a.png b.png ...

import { readFileSync, writeFileSync } from 'node:fs';
import { deflateSync, inflateSync } from 'node:zlib';

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = argv[i + 1];
  argv.splice(i, 2);
  return v;
};
const out = opt('out', 'sheet.png');
const cols = Number(opt('cols', '3'));
const shrink = Number(opt('shrink', '2'));

/** Reads an 8-bit RGBA PNG with filter 0 on every row, as capture.mjs writes them. */
function read(file) {
  const buf = readFileSync(file);
  let p = 8;
  let w = 0;
  let h = 0;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString('ascii', p + 4, p + 8);
    const data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
    } else if (type === 'IDAT') idat.push(data);
    p += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const px = new Uint8Array(4 * w * h);
  for (let y = 0; y < h; y++) px.set(raw.subarray(y * (4 * w + 1) + 1, (y + 1) * (4 * w + 1)), 4 * w * y);
  return { w, h, px };
}

const images = argv.map(read);
const tw = Math.floor(images[0].w / shrink);
const th = Math.floor(images[0].h / shrink);
const rows = Math.ceil(images.length / cols);
const W = tw * cols;
const H = th * rows;
const sheet = new Uint8Array(4 * W * H);
images.forEach((im, n) => {
  const ox = (n % cols) * tw;
  const oy = Math.floor(n / cols) * th;
  for (let y = 0; y < th; y++) {
    for (let x = 0; x < tw; x++) {
      for (let c = 0; c < 3; c++) {
        let s = 0;
        for (let dy = 0; dy < shrink; dy++) for (let dx = 0; dx < shrink; dx++) s += im.px[4 * ((y * shrink + dy) * im.w + x * shrink + dx) + c];
        sheet[4 * ((oy + y) * W + ox + x) + c] = Math.round(s / (shrink * shrink));
      }
      sheet[4 * ((oy + y) * W + ox + x) + 3] = 255;
    }
  }
});

const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (b) => {
  let c = 0xffffffff;
  for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
const raw = Buffer.alloc((4 * W + 1) * H);
for (let y = 0; y < H; y++) Buffer.from(sheet.buffer, 4 * W * y, 4 * W).copy(raw, y * (4 * W + 1) + 1);
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr.set([8, 6, 0, 0, 0], 8);
writeFileSync(out, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
console.log(`${out}: ${images.length} frames, ${W}x${H}`);
