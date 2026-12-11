// How the flames flicker as a viewer sees them, from the light each step drew: after 10 s
// of fire, 20 s at 60 steps a second, at every eighth column in sight, 0.1, 0.2 and 0.3 m
// above the bed. For each query:
//   change  the mean change from one step to the next, per unit of mean light
//   peak    the frequency the summed spectrum of the light's swing peaks at, 0.3 to 15 Hz
//   centre  the spectrum's power-weighted mean frequency, 0.3 to 15 Hz
//   fast    the share of the swing's power above 5 Hz, of that from 0.3 to 15 Hz
//   swing   the swing's root mean square, per unit of mean light
//   jitter  the share of the swing's power above 15 Hz, of all above 0.3 Hz
// The swing is each point's light less its mean over a second around each step.
//
//   node tools/flicker.mjs "&intensity=100" "&intensity=100&solver=3d"

import { chromium } from 'playwright-core';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const queries = process.argv.slice(2);
const executablePath = [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => p && existsSync(p));
const page = readFileSync(new URL('../dist/index.html', import.meta.url));
const server = createServer((_, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page)).listen(0, '127.0.0.1');
await new Promise((r) => server.on('listening', r));
const browser = await chromium.launch({ executablePath, headless: true, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });

/** Power at the first `most` frequencies of a real series, by a plain DFT. */
function power(x, most) {
  const n = x.length;
  const out = new Float64Array(n >> 1);
  for (let k = 1; k < Math.min(most, n >> 1); k++) {
    let re = 0;
    let im = 0;
    for (let t = 0; t < n; t++) {
      const a = (2 * Math.PI * k * t) / n;
      re += x[t] * Math.cos(a);
      im -= x[t] * Math.sin(a);
    }
    out[k] = re * re + im * im;
  }
  return out;
}

try {
  for (const q of queries) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    const tab = await context.newPage();
    await tab.goto(`http://127.0.0.1:${server.address().port}/?seed=1&still=1${q}`);
    await tab.waitForFunction(() => window.ttfp?.ready, null, { timeout: 30000 });
    await tab.evaluate(() => window.ttfp.run(10));
    const r = await tab.evaluate(() => window.ttfp.lightSeries([0.1, 0.2, 0.3], 8, 20));
    const { points, steps, light } = r;
    const rate = 60;
    const n = steps;
    const sum = new Float64Array(n >> 1);
    let change = 0;
    let amp = 0;
    let level = 0;
    let used = 0;
    for (let p = 0; p < points; p++) {
      const x = new Float64Array(n);
      for (let t = 0; t < n; t++) x[t] = light[t * points + p];
      const mean = x.reduce((a, b) => a + b, 0) / n;
      if (mean < 0.02) continue;
      used++;
      level += mean;
      for (let t = 1; t < n; t++) change += Math.abs(x[t] - x[t - 1]);
      const swing = new Float64Array(n);
      for (let t = 0; t < n; t++) {
        let s = 0;
        let c = 0;
        for (let u = Math.max(0, t - 30); u <= Math.min(n - 1, t + 30); u++) {
          s += x[u];
          c++;
        }
        swing[t] = x[t] - s / c;
      }
      for (let t = 0; t < n; t++) amp += swing[t] * swing[t];
      const pw = power(swing, n >> 1);
      for (let k = 0; k < pw.length; k++) sum[k] += pw[k];
    }
    let best = 0;
    let bestF = 0;
    let total = 0;
    let moment = 0;
    let fast = 0;
    let above = 0;
    let all = 0;
    for (let k = 1; k < sum.length; k++) {
      const f = (k * rate) / n;
      if (f >= 0.3) all += sum[k];
      if (f > 15) above += sum[k];
      if (f < 0.3 || f > 15) continue;
      total += sum[k];
      moment += f * sum[k];
      if (f > 5) fast += sum[k];
      if (sum[k] > best) {
        best = sum[k];
        bestF = f;
      }
    }
    console.log(`${q.padEnd(44)} points ${used}, change ${((change / (n - 1)) / level).toFixed(3)}, peak ${bestF.toFixed(2)} Hz, centre ${(moment / total).toFixed(2)} Hz, fast ${(fast / total).toFixed(3)}, swing ${(Math.sqrt(amp / (used * n)) / (level / used)).toFixed(3)}, jitter ${(above / all).toFixed(4)}`);
    await context.close();
  }
} finally {
  await browser.close();
  server.close();
}
