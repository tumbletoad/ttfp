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
 * cumulatively. `times` are the frames' times (ms) on a display at `hz`; `from` and `to`
 * bound the span, so a frozen start or end counts too.
 *
 * Each interval is a whole number of vsyncs, and a display at `hz` shows an app at `fps`
 * below it unevenly by design (60 on 75 Hz shows 1, 1, 1, 2 vsyncs). So the frames' place
 * on the slot grid, in slots since `from`, sits up to one vsync behind their slot: a frame
 * on time lies within that band of the frames before it. A frame further behind is late,
 * and the whole slots it fell behind are dropped; the grid then continues from it, as an
 * app that lost a frame goes on from the next slot. A steady rate below the target falls
 * behind a little every frame and so drops what it never drew.
 */
export function cadence(times, hz, fps, from, to) {
  // Without a span the first frame anchors the grid.
  const anchored = from === undefined || from >= times[0];
  if (anchored) from = times[0];
  if (to === undefined) to = times.at(-1);
  const target = Math.min(fps, hz);
  const perVsync = target / hz;
  const vsync = 1000 / hz;
  // The band of on-time phases is found from the recent frames, so a slow drift between
  // the app's clock and the display's moves it along.
  const window = 2 * Math.ceil(hz / target) + 2;
  const recent = [0];
  let late = 0, dropped = 0, vsyncs = 0, behind = 0, prev = from;
  const place = (t, k) => {
    vsyncs += Math.max(0, Math.round((t - prev) / vsync));
    prev = t;
    const phase = vsyncs * perVsync - k - behind;
    const floor = Math.min(phase, ...recent);
    const missed = Math.max(0, Math.floor(phase - floor + 1e-9));
    behind += missed;
    recent.push(phase - missed);
    if (recent.length > window) recent.shift();
    return missed;
  };
  (anchored ? times.slice(1) : times).forEach((t, i) => {
    const missed = place(t, i + 1);
    if (missed) { late++; dropped += missed; }
  });
  // The end of the span is where the next frame would be: slots it passed with no frame
  // are dropped.
  if (to > prev) dropped += place(to, times.length + (anchored ? 0 : 1));
  return { late, dropped };
}
