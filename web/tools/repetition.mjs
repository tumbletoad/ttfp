// Measures how much the fire repeats itself, headless, from the solver's own fields.
//
// - beads: periodicity along the flame columns. In every other column, the light's
//   wiggle around a running mean is autocorrelated over vertical lags; the score is the
//   height of the strongest repeat beyond the first dip, 0 for none and 1 for a perfect
//   chain. Averaged over columns and frames.
// - replay: at fixed points 5, 15 and 25 cm above the surface, every sixth column in sight, the
//   light's autocorrelation at lags of 1.5 to 25 s, after a 4 s running mean is taken
//   off: how far a spot replays what it did before. Each point counts by how much its
//   light moves, so points the flames rarely reach count little.
// - peaks: the same points' power spectra from 0.3 to 7 Hz, summed, and each frequency
//   against the frequencies around it, within a quarter of it either side: the most any
//   one stands out. A rhythm shared by the fire scores high; the slow rise of power
//   toward low frequencies and one quiet point cannot. Noise scores about 1.5. The
//   points are the same whatever the fire does, so runs compare.
//
//   node tools/repetition.mjs --seed 1 --size 1280x720 [--seconds 60] [--extra "&grid=256"]

import { readFileSync } from 'node:fs';
import { opt, withChrome } from './chrome.mjs';

const [w, h] = opt('size', '1280x720').split('x').map(Number);
const seconds = Number(opt('seconds', '60'));
const query = `seed=${opt('seed', '1')}&still=1${opt('extra', '')}`;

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

const page = readFileSync(opt('page', new URL('../dist/index.html', import.meta.url)));
await withChrome({ page, headers: { 'content-type': 'text/html' } }, async (browser, origin) => {
  const tab = await (await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 })).newPage();
  await tab.goto(`${origin}/?${query}`);
  await tab.waitForFunction(() => window.ttfp?.ready);
  // Older --page builds used a fixed surface 10 cm up.
  const { cell, cols, bedSurface = 0.1 } = await tab.evaluate(async () => {
    await window.ttfp.run(12);
    const { cell, cols, bedSurface } = await window.ttfp.lightRows(0, 1);
    return { cell, cols, bedSurface };
  });
  const at = (m) => Math.round(m / cell);
  const above = (m) => at(bedSurface + m);

  // Take all heights at one instant and send only the columns the analysis uses.
  const sample = async (dt, starts, height, stride) => {
    const b64 = await tab.evaluate(async ({ dt, starts, height, stride, cols }) => {
      await window.ttfp.run(dt);
      const packed = new Float32Array(starts.length * height * Math.ceil(cols / stride));
      let i = 0;
      for (const j of starts) {
        const { light } = await window.ttfp.lightRows(j, j + height);
        for (let r = 0; r < height; r++) {
          for (let c = 0; c < cols; c += stride) packed[i++] = light[r * cols + c];
        }
      }
      const bytes = new Uint8Array(packed.buffer);
      if (bytes.toBase64) return bytes.toBase64();
      let s = '';
      for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(s);
    }, { dt, starts, height, stride, cols });
    // Copy just this sample out of the pool, at an aligned offset for floats.
    const { buffer, byteOffset, byteLength } = Buffer.from(b64, 'base64');
    return new Float32Array(buffer.slice(byteOffset, byteOffset + byteLength));
  };

  // Beads, over 40 frames 0.1 s apart.
  let beadSum = 0;
  let beadN = 0;
  const lags = [];
  const j0 = above(0);
  const nr = above(0.6) - j0;
  for (let f = 0; f < 40; f++) {
    const light = await sample(0.1, [j0], nr, 2);
    const width = light.length / nr;
    const win = Math.max(4, at(0.03));
    for (let c = 0; c < width; c++) {
      const p = [];
      for (let r = 0; r < nr; r++) p.push(light[r * width + c]);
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
  const heights = [0.05, 0.15, 0.25].map(above);
  const n = Math.round(seconds * 15);
  if (!(n > 0)) throw new RangeError('Expected at least one sample');
  const stride = 6;
  const points = heights.length * Math.ceil(cols / stride);
  const series = Array.from({ length: points }, () => new Float64Array(n));
  for (let s = 0; s < n; s++) {
    const light = await sample(1 / 15, heights, 1, stride);
    for (let point = 0; point < points; point++) series[point][s] = light[point];
  }
  let replaySum = 0;
  let weightSum = 0;
  const variances = [];
  for (const [point, raw] of series.entries()) {
    // Only the fire's own motion counts: the slow swell of the whole fire is taken off.
    const half = 30;
    const x = raw.map((v, i) => {
      const lo = Math.max(0, i - half), hi = Math.min(n, i + half + 1);
      let sum = 0;
      for (let k = lo; k < hi; k++) sum += raw[k];
      return v - sum / (hi - lo);
    });
    const r = acf(x, Math.min(25 * 15, n - 2));
    let replay = 0;
    for (let l = Math.round(1.5 * 15); l < r.length; l++) replay = Math.max(replay, r[l]);
    const mean = x.reduce((a, b) => a + b, 0) / n;
    for (let i = 0; i < n; i++) x[i] -= mean;
    series[point] = x;
    const variance = x.reduce((a, v) => a + v * v, 0) / n;
    variances.push(variance);
    replaySum += variance * replay;
    weightSum += variance;
  }
  const loudest = Math.max(...variances);
  const moving = variances.filter(v => v > 0.01 * loudest).length;

  // Every point uses the same sampling times. Share one frequency at a time.
  const first = Math.ceil((0.3 * n) / 15);
  const cos = new Float64Array(n), sin = new Float64Array(n);
  const pooled = [];
  for (let k = first; k <= Math.floor((7 * n) / 15); k++) {
    for (let i = 0; i < n; i++) {
      const a = (2 * Math.PI * k * i) / n;
      cos[i] = Math.cos(a);
      sin[i] = Math.sin(a);
    }
    let power = 0;
    for (const x of series) {
      let re = 0, im = 0;
      for (let i = 0; i < n; i++) {
        re += x[i] * cos[i];
        im -= x[i] * sin[i];
      }
      power += re * re + im * im;
    }
    pooled.push(power);
  }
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
});
