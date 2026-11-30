// Checks that the fire does not depend on how a display's frames hand out its solver
// steps: 60 steps one at a time, two at a time and three at a time, each on a fresh page
// with the same seed, must leave the front view's buffer the same to the bit. Runs
// dist/index.html in headless Chrome with WebGPU and never opens a window.
//
//   node tools/batching.mjs [--steps 60] [--chrome <path>]

import { chromium } from 'playwright-core';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : fallback;
};
const steps = Number(opt('steps', '60'));
const executablePath = [
  opt('chrome'),
  process.env.CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
]
  .filter(Boolean)
  .find((p) => existsSync(p));

const page = readFileSync(new URL('../dist/index.html', import.meta.url));
const server = createServer((_, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(page);
}).listen(0, '127.0.0.1');
await new Promise((r) => server.on('listening', r));

const browser = await chromium.launch({ executablePath, headless: true, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
let failed = false;
try {
  const runs = [];
  for (const per of [1, 2, 3]) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    const tab = await context.newPage();
    await tab.goto(`http://127.0.0.1:${server.address().port}/?seed=1&still=1`);
    await tab.waitForFunction(() => window.ttfp?.ready || !document.getElementById('message').hidden, null, { timeout: 30000 });
    const fields = await tab.evaluate(
      async ([n, k]) => {
        await window.ttfp.batched(n, k);
        const { f, at } = await window.ttfp.readFront();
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
      [steps, per],
    );
    runs.push({ per, fields });
    await context.close();
  }
  const [first, ...rest] = runs;
  for (const r of rest) {
    const differ = Object.keys(first.fields).filter((k) => first.fields[k] !== r.fields[k]);
    const verdict = differ.length ? `differ in ${differ.join(', ')}` : 'the same to the bit';
    console.log(`${steps} steps, ${r.per} at a time against 1 at a time: ${verdict}`);
    if (differ.length) failed = true;
  }
} finally {
  await browser.close();
  server.close();
}
process.exitCode = failed ? 1 : 0;
