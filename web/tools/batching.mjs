// Checks that the fire does not depend on how a display's frames hand out its solver
// steps: the same steps one at a time, two at a time and three at a time, each on a
// fresh page with the same seed, must leave the front view's buffer the same to the bit.
// Check a fresh fire, a change of spread and a warm grid transfer between steps.
// Builds the page first, then runs it in headless Chrome with WebGPU and never opens a
// window.
//
//   node tools/batching.mjs [--steps 60] [--chrome <path>]

import { chromium } from 'playwright-core';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { chrome } from './chrome.mjs';

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : fallback;
};
const steps = Number(opt('steps', '60'));
const { executablePath, args } = chrome(opt('chrome'));

const built = spawnSync(process.execPath, ['build.mjs'], { cwd: fileURLToPath(new URL('..', import.meta.url)), stdio: 'inherit' });
if (built.status !== 0) process.exit(built.status ?? 1);
const page = readFileSync(new URL('../dist/index.html', import.meta.url));

// Each case: a canvas, the address's settings, and what happens, in steps and changes.
const cases = [
  { name: 'a fresh fire', size: [1280, 720], query: '', script: [steps] },
  { name: 'spread 0.9 to 0.8, 128 rows', size: [960, 360], query: '&grid=128&spread=0.9', script: [steps, { spread: 0.8 }, 42] },
  { name: 'hot wood, 192 rows to 128', size: [720, 450], query: '&grid=192', script: [481, { grid: 128 }, 30] },
];
const server = createServer((_, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(page);
}).listen(0, '127.0.0.1');
await new Promise((r) => server.on('listening', r));

const browser = await chromium.launch({ executablePath, headless: true, args: [...args, '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
let failed = false;
try {
  for (const c of cases) {
    const runs = [];
    for (const per of [1, 2, 3]) {
      const context = await browser.newContext({ viewport: { width: c.size[0], height: c.size[1] }, deviceScaleFactor: 1 });
      const tab = await context.newPage();
      await tab.goto(`http://127.0.0.1:${server.address().port}/?seed=1&still=1${c.query}`);
      await tab.waitForFunction(() => window.ttfp?.ready || !document.getElementById('message').hidden, null, { timeout: 30000 });
      const fields = await tab.evaluate(
        async ([script, k]) => {
          for (const s of script) {
            if (typeof s === 'number') await window.ttfp.batched(s, k);
            else if ('grid' in s) {
              const t = window.ttfp;
              const step = t.steps;
              t.grid(s.grid);
              const { grid, volume, flow, solver } = t.size;
              if (grid[1] !== s.grid || solver !== '3d' || volume[1] !== s.grid / 2 || flow[1] !== s.grid / 4) throw Error('wrong grid');
              const { light } = await t.lightRows(0, s.grid);
              if (t.steps !== step || !light.some(x => x > 0.1)) throw Error('fire went out between steps');
            } else window.ttfp.set(s);
          }
          const { f, at } = await window.ttfp.readFront();
          if (!f.every(Number.isFinite)) throw Error('non-finite projection');
          // A hash of each field, from its offset to the next field's.
          const bits = new Uint32Array(f.buffer);
          const starts = Object.entries(at).sort((x, y) => x[1] - y[1]);
          const hashes = {};
          starts.forEach(([name, from], i) => {
            const to = i + 1 < starts.length ? starts[i + 1][1] : bits.length;
            let h = 0x811c9dc5;
            for (let j = from; j < to; j++) h = Math.imul(h ^ bits[j], 0x01000193);
            hashes[name] = h >>> 0;
          });
          return hashes;
        },
        [c.script, per],
      );
      runs.push({ per, fields });
      await context.close();
    }
    const [first, ...rest] = runs;
    const steps = c.script.filter((s) => typeof s === 'number').reduce((a, b) => a + b, 0);
    for (const r of rest) {
      const differ = Object.keys(first.fields).filter((k) => first.fields[k] !== r.fields[k]);
      const verdict = differ.length ? `differ in ${differ.join(', ')}` : 'the same to the bit';
      console.log(`${c.name}, ${steps} steps, ${r.per} at a time against 1 at a time: ${verdict}`);
      if (differ.length) failed = true;
    }
  }
} finally {
  await browser.close();
  server.close();
}
process.exitCode = failed ? 1 : 0;
