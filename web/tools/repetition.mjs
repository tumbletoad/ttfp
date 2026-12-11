// Measures how much the fire repeats itself, headless, from the solver's own fields.
//
// - beads: periodicity along the flame columns. In each column of flame, the light's
//   wiggle around a running mean is autocorrelated over vertical lags; the score is the
//   height of the strongest repeat beyond the first dip, 0 for none and 1 for a perfect
//   chain. Averaged over columns and frames.
// - replay: at fixed points 0.15, 0.25 and 0.35 m up, every sixth column in sight, the
//   light's autocorrelation at lags of 1.5 to 25 s, after a 4 s running mean is taken
//   off: how far a spot replays what it did before. Each point counts by how much its
//   light moves, so points the flames rarely reach count little.
// - peaks: the same points' power spectra from 0.3 to 7 Hz, summed, and each frequency
//   against the frequencies around it, within a quarter of it either side: the most any
//   one stands out. A rhythm shared by the fire scores high; the slow rise of power
//   toward low frequencies and one quiet point cannot. Noise scores about 1.5. The
//   points are the same whatever the fire does, so runs compare.
//
// --drawn reads the light each step drew rather than the front view's fields, so the 2D and
// the 3D solver are measured alike.
//
//   node tools/repetition.mjs --seed 1 --size 1280x720 [--seconds 60] [--extra "&grid=256"] [--drawn]

import { chromium } from 'playwright-core';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : fallback;
};
const [w, h] = opt('size', '1280x720').split('x').map(Number);
const seconds = Number(opt('seconds', '60'));
const query = `seed=${opt('seed', '1')}&still=1${opt('extra', '')}`;
const exe = [opt('chrome'), process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => p && existsSync(p));

const page = readFileSync(opt('page', new URL('../dist/index.html', import.meta.url)));
const server = createServer((_, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(page)).listen(0, '127.0.0.1');
await new Promise((r) => server.on('listening', r));
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--enable-unsafe-webgpu'] });

const hook = argv.includes('--drawn') ? 'drawnRows' : 'lightRows';
const rows = async (tab, j0, j1) => {
  const r = await tab.evaluate(async ([a, b, name]) => {
    const { light, cols, rows, cell } = await window.ttfp[name](a, b);
    const bytes = new Uint8Array(light.buffer);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { b64: btoa(s), cols, rows, cell };
  }, [j0, j1, hook]);
  return { ...r, light: new Float32Array(Buffer.from(r.b64, 'base64').buffer.slice(0)) };
};


function acf(x, maxLag) {
  const n = x.length;
  const m = x.reduce((a, b) => a + b, 0) / n;
  let v = 0;
  for (const e of x) v += (e - m) * (e - m);
  const out = new Float64Array(maxLag + 1);
  if (v === 0) return out;
  for (let lag = 0; lag <= maxLag; lag++) {
    let s = 0;
    for (let i = 0; i + lag < n; i++) s += (x[i] - m) * (x[i + lag] - m);
    out[lag] = s / v;
  }
  return out;
}

try {
  const tab = await (await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 })).newPage();
  await tab.goto(`http://127.0.0.1:${server.address().port}/?${query}`);
  await tab.waitForFunction(() => window.ttfp?.ready);
  await tab.evaluate(() => window.ttfp.run(12));
  const cell = await tab.evaluate(() => 0.8 / window.ttfp.size.grid[1]);
  const at = (m) => Math.round(m / cell);

  // Beads, over 40 frames 0.1 s apart.
  let beadSum = 0;
  let beadN = 0;
  const lags = [];
  const j0 = at(0.1);
  const j1 = at(0.7);
  for (let f = 0; f < 40; f++) {
    await tab.evaluate(() => window.ttfp.run(0.1));
    const { light, cols, rows: nr } = await rows(tab, j0, j1);
    const win = Math.max(4, at(0.03));
    for (let c = 0; c < cols; c += 2) {
      const p = [];
      for (let r = 0; r < nr; r++) p.push(light[r * cols + c]);
      const inside = p.map((v, i) => (v > 0.05 ? i : -1)).filter((i) => i >= 0);
      if (inside.length < at(0.08) || Math.max(...p) < 0.5) continue;
      const seg = p.slice(inside[0], inside[inside.length - 1] + 1);
      const wiggle = seg.map((v, i) => {
        let s = 0;
        let n = 0;
        for (let k = Math.max(0, i - win); k <= Math.min(seg.length - 1, i + win); k++) {
          s += seg[k];
          n++;
        }
        return v - s / n;
      });
      const r = acf(wiggle, Math.min(at(0.08), wiggle.length - 2));
      let k = 1;
      while (k + 1 < r.length && r[k + 1] < r[k]) k++;
      let best = 0;
      let bestLag = 0;
      for (let l = k; l < r.length; l++) {
        if (r[l] > best) {
          best = r[l];
          bestLag = l;
        }
      }
      beadSum += best;
      beadN++;
      if (best > 0.3) lags.push(bestLag * cell);
    }
  }

  // Replay and peaks, at three heights, sampled 15 times a second.
  const heights = [0.15, 0.25, 0.35].map(at);
  const series = [];
  const steps = Math.round(seconds * 15);
  for (let s = 0; s < steps; s++) {
    await tab.evaluate(() => window.ttfp.run(1 / 15));
    const rowsNow = [];
    for (const j of heights) rowsNow.push(await rows(tab, j, j + 1));
    series.push(rowsNow);
  }
  const cols = series[0][0].cols;
  let replaySum = 0;
  let weightSum = 0;
  let pooled;
  let moving = 0;
  const variances = [];
  for (let hIdx = 0; hIdx < heights.length; hIdx++) {
    for (let c = 0; c < cols; c += 6) {
      const raw = series.map((s) => s[hIdx].light[c]);
      // Only the fire's own motion counts: the slow swell of the whole fire is taken off.
      const half = 30;
      const x = raw.map((v, i) => {
        let sum = 0;
        let n = 0;
        for (let k = Math.max(0, i - half); k <= Math.min(raw.length - 1, i + half); k++) {
          sum += raw[k];
          n++;
        }
        return v - sum / n;
      });
      const r = acf(x, Math.min(25 * 15, x.length - 2));
      let replay = 0;
      for (let l = Math.round(1.5 * 15); l < r.length; l++) replay = Math.max(replay, r[l]);
      const n = x.length;
      const m = x.reduce((a, b) => a + b, 0) / n;
      const power = [];
      for (let k = Math.ceil((0.3 * n) / 15); k <= Math.floor((7 * n) / 15); k++) {
        let re = 0;
        let im = 0;
        for (let i = 0; i < n; i++) {
          const a = (2 * Math.PI * k * i) / n;
          re += (x[i] - m) * Math.cos(a);
          im -= (x[i] - m) * Math.sin(a);
        }
        power.push(re * re + im * im);
      }
      const variance = x.reduce((a, v) => a + (v - m) * (v - m), 0) / n;
      variances.push(variance);
      replaySum += variance * replay;
      weightSum += variance;
      pooled ??= new Float64Array(power.length);
      power.forEach((v, k) => (pooled[k] += v));
    }
  }
  const loudest = Math.max(...variances);
  for (const v of variances) if (v > 0.01 * loudest) moving++;
  const n = series.length;
  const first = Math.ceil((0.3 * n) / 15);
  let peak = 0;
  let top = 0;
  for (let k = 0; k < pooled.length; k++) {
    const reach = Math.max(3, Math.round(0.25 * (first + k)));
    const around = [];
    for (let q = Math.max(0, k - reach); q <= Math.min(pooled.length - 1, k + reach); q++) {
      if (Math.abs(q - k) > 1) around.push(pooled[q]);
    }
    around.sort((a, b) => a - b);
    const r = pooled[k] / Math.max(around[around.length >> 1], 1e-12);
    if (r > peak) {
      peak = r;
      top = k;
    }
  }
  lags.sort((a, b) => a - b);
  console.log(
    JSON.stringify({
      query,
      beads: +(beadSum / Math.max(beadN, 1)).toFixed(3),
      beadColumns: beadN,
      strongBeadShare: +(lags.length / Math.max(beadN, 1)).toFixed(3),
      beadSpacingMedianCm: lags.length ? +(100 * lags[Math.floor(lags.length / 2)]).toFixed(1) : null,
      replay: +(replaySum / Math.max(weightSum, 1e-12)).toFixed(3),
      peaks: +peak.toFixed(2),
      peakHz: +(((first + top) * 15) / n).toFixed(2),
      points: variances.length,
      moving,
      seconds,
    }),
  );
} finally {
  await browser.close();
  server.close();
}
