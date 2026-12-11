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
 * Late and dropped frames of one run of frames at one target rate. The definition:
 *
 * - The target rate is R frames a second, its period P = 1000 / R ms. `times` are when the
 *   frames happened, sorted ms. `quantum` is the display's vsync period V when the times are
 *   snapped to vsyncs (presents, swaps, a page's frame callbacks), or 0 for an app's own
 *   unsnapped times.
 * - The late limit L is the longest interval a perfect run at R shows, plus a tolerance:
 *   with a quantum, ceil(P / V) vsyncs plus half a vsync (timestamp noise, since real
 *   lateness comes in whole vsyncs); without one, P plus half a period (a frame later than
 *   that lands in the next slot). For 60 on a 75 Hz display L is 2.5 vsyncs, 33.3 ms.
 * - `late` is the number of intervals between frames longer than L, plus one when the
 *   first frame comes more than L after the span begins.
 * - `dropped` is the shortfall of frames against the target slots that elapsed, never below
 *   zero, counted from the timestamps over the whole span so no grid can hide it:
 *   - between the first and the last frame, the slots that elapsed are the fewest
 *     intervals a perfect run at R must have delivered by then, from any phase, less the
 *     intervals that came. With a quantum the display only delays a frame, by less than a
 *     vsync, so over N = round(stretch / V) vsyncs that is floor(N V / P); without one,
 *     stretch / P rounded;
 *   - a gap longer than L before the first frame or after the last (a frozen screen at an
 *     edge of the span) adds ceil((gap - L) / P) slots, as does a span with no frame at all.
 *
 * Over a stretch a snapped run cannot be told from a perfect one with one interval fewer,
 * so `dropped` can be one short; it never counts what a perfect run would deliver.
 * Returns {late, dropped}.
 */
export function cadence(times, { rate, quantum = 0, from, to }) {
  const P = 1000 / rate;
  const V = quantum;
  const L = V ? Math.ceil(P / V - 1e-9) * V + V / 2 : 1.5 * P;
  const edge = (gap) => (gap > L ? Math.ceil((gap - L) / P - 1e-9) : 0);
  if (!times.length) return { late: 0, dropped: from !== undefined && to !== undefined ? edge(to - from) : 0 };
  let late = 0;
  for (let i = 1; i < times.length; i++) if (times[i] - times[i - 1] > L) late++;
  const stretch = times.at(-1) - times[0];
  const n = times.length - 1;
  const slots = V ? Math.floor((Math.round(stretch / V) * V) / P + 1e-9) : Math.round(stretch / P);
  let dropped = Math.max(0, slots - n);
  if (from !== undefined && times[0] - from > L) { late++; dropped += edge(times[0] - from); }
  if (to !== undefined) dropped += edge(to - times.at(-1));
  return { late, dropped };
}
