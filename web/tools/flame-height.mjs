// The flames' height from the light each step drew, so the 2D and the 3D solver are
// measured alike: after 10 s of fire, the mean, half and tenth over 10 s, sampled every
// quarter second, in headless Chrome. One line per query.
//
//   node tools/flame-height.mjs "&intensity=60" "&intensity=60&solver=3d"

import { chromium } from 'playwright-core';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const queries = process.argv.slice(2);
const executablePath = [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => p && existsSync(p));
const page = readFileSync(new URL('../dist/index.html', import.meta.url));
const server = createServer((_, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page)).listen(0, '127.0.0.1');
await new Promise((r) => server.on('listening', r));
const browser = await chromium.launch({ executablePath, headless: true, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
try {
  for (const q of queries) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    const tab = await context.newPage();
    await tab.goto(`http://127.0.0.1:${server.address().port}/?seed=1&still=1${q}`);
    await tab.waitForFunction(() => window.ttfp?.ready, null, { timeout: 30000 });
    await tab.evaluate(() => window.ttfp.run(10));
    const r = await tab.evaluate(() => window.ttfp.flameTopLight(10, 0.25));
    console.log(`${q.padEnd(40)} mean ${r.mean.toFixed(3)} m, half ${r.half.toFixed(3)} m, tenth ${r.tenth.toFixed(3)} m`);
    await context.close();
  }
} finally {
  await browser.close();
  server.close();
}
