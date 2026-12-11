// Runs dist/index.html in headless Chrome with WebGPU, writes frames to PNG and prints
// GPU and CPU timings. Never opens a window.
//
//   node tools/capture.mjs --size 2560x1440 --spread 1 --intensity 60 --seconds 12 \
//     --frames 6 --every 2 --out local-frames/default
//   node tools/capture.mjs --size 2560x1440 --bench 60
//   node tools/capture.mjs --loop 5 --record --seconds 12 --extra "&quality=high"
//
// --loop S lets the page's own loop burn S seconds first, with --record a record of it
// in progress, then steps the fire on to the same --seconds of fire as without. It
// prints a digest of the fire's state before the frames, to compare runs to the bit.
//
// --chrome points at a Chrome or Edge executable, else CHROME, else the usual places.

import { chromium } from 'playwright-core';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : fallback;
};
const [w, h] = opt('size', '1280x720').split('x').map(Number);
const out = opt('out', 'local-frames/run');
const seconds = Number(opt('seconds', '12'));
const frames = Number(opt('frames', '1'));
const every = Number(opt('every', '2'));
const bench = opt('bench');
const loop = opt('loop');
const query = new URLSearchParams({ seed: opt('seed', '1'), timing: '1' });
for (const k of ['intensity', 'spread', 'draft', 'chimney', 'sparks', 'grid', 'scale']) {
  const v = opt(k);
  if (v !== undefined) query.set(k, v);
}
if (!bench && !loop) query.set('still', '1');

const candidates = [
  opt('chrome'),
  process.env.CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);
const executablePath = candidates.find((p) => existsSync(p));

const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function png(rgba, width, height) {
  const raw = Buffer.alloc((4 * width + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (4 * width + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + 4 * width * y, 4 * width).copy(raw, y * (4 * width + 1) + 1);
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const page = readFileSync(new URL('../dist/index.html', import.meta.url));
const server = createServer((_, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(page);
}).listen(0, '127.0.0.1');
await new Promise((r) => server.on('listening', r));
const url = `http://127.0.0.1:${server.address().port}/fp/?${query}${opt('extra', '')}`;

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--enable-unsafe-webgpu', '--enable-webgpu-developer-features', '--ignore-gpu-blocklist', '--disable-gpu-vsync'],
});
try {
  const context = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  const tab = await context.newPage();
  const errors = [];
  tab.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') errors.push(m.text());
  });
  tab.on('pageerror', (e) => errors.push(String(e)));
  await tab.goto(url);
  await tab.waitForFunction(() => window.ttfp?.ready || !document.getElementById('message').hidden, null, { timeout: 30000 });
  const failed = await tab.evaluate(() => !document.getElementById('message').hidden && document.getElementById('message').textContent);
  if (failed) throw new Error(`the page failed: ${failed}`);
  const info = await tab.evaluate(() => ({ adapter: window.ttfp.adapter, size: window.ttfp.size }));
  console.log(JSON.stringify(info));
  if (bench) {
    const r = await tab.evaluate((s) => window.ttfp.bench(s), Number(bench));
    console.log(JSON.stringify(r, null, 1));
  } else {
    mkdirSync(out, { recursive: true });
    const t0 = Date.now();
    if (loop) {
      if (argv.includes('--record')) {
        const r = await tab.evaluate((s) => window.ttfp.record(s), Number(loop));
        const drawn = r.frames.filter((f) => f.drawn);
        console.log(`recorded ${r.frames.length} frames, ${drawn.length} drawn, ${drawn.reduce((a, f) => a + f.steps, 0)} steps, ${r.gpu.framesTimed} timed, errors ${r.errors.length}`);
      } else {
        await tab.waitForTimeout(Number(loop) * 1000);
      }
      await tab.evaluate(() => window.ttfp.stop());
      await tab.evaluate(() => window.ttfp.run(0));
    }
    const left = seconds - (await tab.evaluate(() => window.ttfp.steps)) / 60;
    if (left < 0) throw new Error(`the loop ran past ${seconds} s of fire`);
    await tab.evaluate((s) => window.ttfp.run(s), left);
    console.log(`ran ${seconds} s of fire in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    const digest = await tab.evaluate(async () => {
      const { f } = await window.ttfp.readFront();
      return [...new Uint8Array(await crypto.subtle.digest('SHA-256', f.buffer))].map((b) => b.toString(16).padStart(2, '0')).join('');
    });
    console.log(`fire state sha256 ${digest}`);
    for (let f = 0; f < frames; f++) {
      if (f > 0) await tab.evaluate((s) => window.ttfp.run(s), every / 60);
      // The page's backing size comes with its pixels: under Auto it may not be --size.
      const shot = await tab.evaluate(async () => {
        const { width, height, rgba } = await window.ttfp.capture();
        let s = '';
        for (let i = 0; i < rgba.length; i += 0x8000) s += String.fromCharCode(...rgba.subarray(i, i + 0x8000));
        return { width, height, b64: btoa(s) };
      });
      const file = join(out, `frame-${String(f).padStart(3, '0')}.png`);
      writeFileSync(file, png(new Uint8Array(Buffer.from(shot.b64, 'base64')), shot.width, shot.height));
      if (shot.width !== w || shot.height !== h) console.log(`frames are ${shot.width}x${shot.height}, the canvas's backing size`);
      console.log(file);
    }
  }
  if (errors.length) console.log('console:', [...new Set(errors)].slice(0, 20).join('\n'));
} finally {
  await browser.close();
  server.close();
}
