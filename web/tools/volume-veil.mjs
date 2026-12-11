// How much flame veils the logs in the 3D solver, for each query: after START seconds
// (12 by default) at 100%, over the next 5 s, the mean cover and light the steps drew over
// the cells of the front view whose rays all meet a log, by how deep they meet it. From the
// side view, the heat in front of the middle row at bed height, and how fast it moves
// toward the viewer.
//
//   START=30 node tools/volume-veil.mjs "" "&exposed=0.1"

import { chromium } from 'playwright-core';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const start = Number(process.env.START ?? 12);
const queries = process.argv.slice(2);
const page = readFileSync(new URL('../dist/index.html', import.meta.url));
const executablePath = [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => p && existsSync(p));
const server = createServer((_, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(page)).listen(0, '127.0.0.1');
await new Promise((r) => server.on('listening', r));
const browser = await chromium.launch({ executablePath, headless: true, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
try {
  for (const q of queries) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const tab = await ctx.newPage();
    await tab.goto(`http://127.0.0.1:${server.address().port}/?seed=1&still=1&solver=3d&intensity=100${q}`);
    await tab.waitForFunction(() => window.ttfp?.ready, null, { timeout: 30000 });
    await tab.evaluate((t) => window.ttfp.run(t), start);
    const acc = {};
    const n = 10;
    let front = [0, 0, 0];
    for (let s = 0; s < n; s++) {
      await tab.evaluate(() => window.ttfp.run(0.5));
      const v = await tab.evaluate(() => window.ttfp.veil());
      for (const [k, b] of Object.entries(v)) {
        acc[k] ??= [0, 0, b.cells];
        acc[k][0] += b.cover / n;
        acc[k][1] += b.light / n;
      }
      const sd = await tab.evaluate(() => window.ttfp.side());
      // In front of the middle row, z 0.03 to 0.15 m, at bed height, y 0.07 to 0.2 m.
      const h = 0.8 / sd.ny;
      let heat = 0, out = 0, cells = 0;
      for (let y = Math.floor(0.07 / h); y < Math.ceil(0.2 / h); y++) {
        for (let z = Math.floor(0.23 / h); z < Math.ceil(0.35 / h); z++) {
          const k = y * sd.nz + z;
          heat += sd.heat[k];
          out += Math.max(sd.w[k], 0);
          cells++;
        }
      }
      front = [front[0] + heat / cells / n, front[1] + out / cells / n, 0];
    }
    const f = (x) => x.toFixed(3);
    console.log(`${(q || 'base').padEnd(34)} cover front ${f(acc.front[0])} middle ${f(acc.middle[0])} back ${f(acc.back[0])} | light front ${f(acc.front[1])} middle ${f(acc.middle[1])} | ahead heat ${front[0].toFixed(0)} K, forward ${f(front[1])} m/s`);
    await ctx.close();
  }
} finally {
  await browser.close();
  server.close();
}
