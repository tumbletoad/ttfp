// Runs dist/index.html in headless Chrome with WebGPU, writes frames to PNG and prints
// GPU and CPU timings. Never opens a window.
//
//   node tools/capture.mjs --size 2560x1440 --spread 1 --seconds 12 \
//     --frames 6 --every 2 --out local-frames/default
//   node tools/capture.mjs --size 2560x1440 --bench 60
//   node tools/capture.mjs --loop 5 --record --seconds 12 --extra "&quality=high"
//
// --loop S lets the page's own loop burn S seconds first, with --record a record of it
// in progress, then steps the fire on to the same --seconds of fire as without. It
// prints a digest of the fire's state before the frames, to compare runs to the bit.
//
// --chrome points at a Chrome or Edge executable, else CHROME, else the usual places.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { opt, withChrome } from './chrome.mjs';
import { png } from './png.mjs';

const [w, h] = opt('size', '1280x720').split('x').map(Number);
const out = opt('out', 'local-frames/run');
const seconds = Number(opt('seconds', '12'));
const frames = Number(opt('frames', '1'));
const every = Number(opt('every', '2'));
const bench = opt('bench');
const loop = opt('loop');
const query = new URLSearchParams({ seed: opt('seed', '1'), timing: '1' });
for (const k of ['burn', 'spread', 'draft', 'chimney', 'sparks', 'grid', 'scale']) {
  const v = opt(k);
  if (v !== undefined) query.set(k, v);
}
if (!bench && !loop) query.set('still', '1');

const flags = ['--enable-webgpu-developer-features', '--ignore-gpu-blocklist', '--disable-gpu-vsync'];
await withChrome({ flags }, async (browser, origin) => {
  // The page takes the first value of a name, so --extra can still choose another quality.
  const url = `${origin}/fp/?${query}${opt('extra', '')}${bench ? '&quality=high&fps=uncapped' : ''}`;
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
  const info = await tab.evaluate(() => ({ adapter: window.ttfp.adapter, size: window.ttfp.size, tending: window.ttfp.tending }));
  console.log(JSON.stringify(info));
  if (bench) {
    const r = await tab.evaluate((s) => window.ttfp.record(s), Number(bench));
    const drawn = r.frames.filter((f) => f.drawn);
    const stats = (values) => {
      const xs = values.filter((x) => x !== null).sort((a, b) => a - b);
      const at = (share) => xs[Math.floor(share * (xs.length - 1))];
      return xs.length ? { mean: xs.reduce((a, b) => a + b, 0) / xs.length, p50: at(0.5), p99: at(0.99), max: at(1) } : undefined;
    };
    console.log(JSON.stringify({
      seconds: r.seconds, frames: drawn.length, steps: drawn.reduce((a, f) => a + f.steps, 0), gpuFramesTimed: r.gpu.framesTimed,
      cpuMs: stats(drawn.map((f) => f.cpuMs)), intervalMs: stats(r.frames.slice(1).map((f, i) => f.t - r.frames[i].t)),
      gpuMs: stats(drawn.map((f) => f.gpuMs)), passes: r.gpu.passes,
    }, null, 1));
  } else {
    mkdirSync(out, { recursive: true });
    const t0 = Date.now();
    if (loop) {
      if (process.argv.includes('--record', 2)) {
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
        if (rgba.toBase64) return { width, height, b64: rgba.toBase64() };
        let s = '';
        for (let i = 0; i < rgba.length; i += 0x8000) s += String.fromCharCode(...rgba.subarray(i, i + 0x8000));
        return { width, height, b64: btoa(s) };
      });
      const file = join(out, `frame-${String(f).padStart(3, '0')}.png`);
      writeFileSync(file, png(Buffer.from(shot.b64, 'base64'), shot.width, shot.height));
      if (shot.width !== w || shot.height !== h) console.log(`frames are ${shot.width}x${shot.height}, the canvas's backing size`);
      console.log(file);
    }
  }
  if (errors.length) console.log('console:', [...new Set(errors)].slice(0, 20).join('\n'));
});
