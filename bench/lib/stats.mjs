// Numbers shared by every adapter: percentiles, and frames counted against a cadence.

/** Nearest-rank percentile of `sorted` at q in [0, 1], as TTFP's own reports take it. */
export function percentile(sorted, q) {
  if (!sorted.length) return null;
  const rank = Math.max(1, Math.ceil(q * sorted.length));
  return sorted[Math.min(rank, sorted.length) - 1];
}

/** {p50, p95, p99, max} of `values`, rounded to microseconds, or null when there are none. */
export function spread(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const r = (v) => round(v, 3);
  return { p50: r(percentile(s, 0.5)), p95: r(percentile(s, 0.95)), p99: r(percentile(s, 0.99)), max: r(s.at(-1)) };
}

export function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function mean(values) {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

export function round(v, digits = 2) {
  if (v === null || v === undefined || !Number.isFinite(v)) return v ?? null;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

/** The value seen most often, ties to the first seen. */
export function mode(values) {
  const n = new Map();
  for (const v of values) n.set(v, (n.get(v) ?? 0) + 1);
  let best, count = 0;
  for (const [v, c] of n) if (c > count) [best, count] = [v, c];
  return best;
}

/**
 * Frames on the screen judged against the cadence the app aims for. A display at `hz` shows
 * an app at `fps` below it in whole vsyncs, so its intervals are uneven by design: 60 on 75 Hz
 * shows 1, 1, 1, 2 vsyncs. A frame is late when its interval holds more vsyncs than the
 * cadence ever needs, ceil(hz / fps). Dropped counts the app's frame periods an interval
 * skipped beyond its first vsync, so the cadence's own long intervals count none.
 */
export function cadence(intervalsMs, hz, fps) {
  const vsync = 1000 / hz;
  const target = Math.min(fps, hz);
  const allowed = Math.ceil(hz / target - 1e-9);
  let late = 0, dropped = 0;
  for (const ms of intervalsMs) {
    const q = Math.max(1, Math.round(ms / vsync));
    if (q > allowed) late++;
    dropped += Math.floor(((q - 1) * target) / hz + 1e-9);
  }
  return { late, dropped };
}
