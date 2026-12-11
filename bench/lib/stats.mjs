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
 * Frames judged against the cadence the app aims for, counting elapsed target slots
 * cumulatively over the whole span. `times` are the frames' times (ms) on a display at `hz`,
 * the display's own rate; `from` and `to` bound the span, so a frozen start or end counts.
 *
 * Each interval is a whole number of vsyncs, and a display at `hz` shows an app at `fps`
 * below it unevenly by design (60 on 75 Hz shows 1, 1, 1, 2 vsyncs), so a frame on time sits
 * up to one vsync behind its slot. A frame's lag is the slots elapsed since the span began
 * less the frames shown; the least lag of the span is on time, and every whole slot by which
 * the lag ever grows past it is a dropped frame. A frame that makes it grow is late. So a
 * steady rate below the target drops what it never drew, however slowly the deficit builds.
 */
export function cadence(times, hz, fps, from, to) {
  if (!times.length) return { late: 0, dropped: to > from ? Math.floor(((to - from) * Math.min(fps, hz)) / 1000) : 0 };
  if (from === undefined || from > times[0]) from = times[0];
  if (to === undefined) to = times.at(-1);
  const period = 1000 / Math.min(fps, hz);
  const perVsync = Math.min(fps, hz) / hz;
  const vsync = 1000 / hz;
  // A frozen start: the first frame comes within a slot and a vsync of the span's start.
  let dropped = Math.max(0, Math.floor((times[0] - from - vsync) / period + 1e-9));
  let late = dropped ? 1 : 0;
  // From the first frame on, the lag is the slots elapsed less the frames shown.
  let vsyncs = 0, prev = times[0], least = 0;
  const lag = (t, k) => {
    vsyncs += Math.max(0, Math.round((t - prev) / vsync));
    prev = t;
    return vsyncs * perVsync - k;
  };
  const lags = times.slice(1).map((t, i) => lag(t, i + 1));
  for (const l of lags) least = Math.min(least, l);
  // The end of the span is where the next frame would be; it only adds what it missed.
  if (to > prev) lags.push(lag(to, times.length));
  let grown = 0;
  lags.forEach((l, i) => {
    const total = Math.max(0, Math.floor(l - least + 1e-9));
    if (total > grown) {
      if (i < times.length - 1) late++;
      dropped += total - grown;
      grown = total;
    }
  });
  return { late, dropped };
}
