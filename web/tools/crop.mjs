// Cuts a rectangle out of a frame that capture.mjs wrote, at full resolution.
//
//   node tools/crop.mjs in.png out.png x y w h

import { writeFileSync } from 'node:fs';
import { png, readFrame } from './png.mjs';

const [src, dst, x0, y0, cw, ch] = process.argv.slice(2);
const { px, stride, w, h } = readFrame(src);
const [x, y, W, H] = [x0, y0, cw, ch].map(Number);
if (![x, y, W, H].every(Number.isInteger) || x < 0 || y < 0 || W <= 0 || H <= 0 || x + W > w || y + H > h) {
  throw new Error(`Crop must fit inside the ${w}x${h} frame`);
}
writeFileSync(dst, png(px.subarray(y * stride + 4 * x), W, H, stride));
