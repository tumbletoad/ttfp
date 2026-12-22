// Tiles equally sized frames from capture.mjs into one contact sheet, each shrunk by a factor.
//
//   node tools/sheet.mjs --out sheet.png --cols 3 --shrink 2 a.png b.png ...

import { writeFileSync } from 'node:fs';
import { png, readFrame } from './png.mjs';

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

const images = argv.map(readFrame);
const { w, h } = images[0];
if (images.some(im => im.w !== w || im.h !== h)) throw new Error('Use frames of the same size for a sheet');
const tw = Math.floor(w / shrink);
const th = Math.floor(h / shrink);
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
        for (let dy = 0; dy < shrink; dy++) {
          const row = (y * shrink + dy) * im.stride;
          for (let dx = 0; dx < shrink; dx++) s += im.px[row + 4 * (x * shrink + dx) + c];
        }
        sheet[4 * ((oy + y) * W + ox + x) + c] = Math.round(s / (shrink * shrink));
      }
      sheet[4 * ((oy + y) * W + ox + x) + 3] = 255;
    }
  }
});

writeFileSync(out, png(sheet, W, H));
console.log(`${out}: ${images.length} frames, ${W}x${H}`);
