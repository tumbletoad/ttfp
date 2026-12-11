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

/** Whether a time lies in the span [from, to): a frame at `to` belongs to the next span. */
export const inSpan = (from, to) => (t) => t >= from && t < to;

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
 *   unsnapped times. The span is [from, to): a frame at `to` belongs to the next one, as the
 *   page's recorder cuts it.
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
 *   - before the first frame and after the last, the slots a perfect run must have shown
 *     inside the span. Each frame is shown after its slot by less than a vsync with a
 *     quantum, or by less than tau = P / 4 without (the lag allowed an app's own writes), so
 *     up to 8 frames at an edge bound the slot of the edge frame from both sides. Going a
 *     period at a time outward, a slot before the first frame counts when the earliest it
 *     can be shown is in the span, and one after the last frame when the latest it can be
 *     shown is. A span with no frame counts the slots any phase must show:
 *     (span - V) / P with a quantum, (span - 2 tau) / P without, rounded down.
 *
 * Between the first and the last frame a snapped run cannot be told from a perfect one with
 * one interval fewer, so `dropped` can be one short there. At the edges a snapped count is
 * exact up to timestamp noise, since the frames fix the slot to a fraction of a vsync. An
 * unsnapped count can be one short at each edge: at the start when the edge frames all lag
 * their slots alike, so the slot can sit up to tau earlier than they show; at the end when
 * a slot falls within tau of the span's end, where a write lagging it would land after, plus
 * the lag the last frames share.
 * It never counts what a perfect run would deliver.
 * Returns {late, dropped}.
 */
export function cadence(times, { rate, quantum = 0, from, to }) {
  const P = 1000 / rate;
  const V = quantum;
  const L = V ? Math.ceil(P / V - 1e-9) * V + V / 2 : 1.5 * P;
  const tau = P / 4;
  if (!times.length) {
    if (from === undefined || to === undefined) return { late: 0, dropped: 0 };
    return { late: 0, dropped: Math.max(0, Math.floor((to - from - (V || 2 * tau)) / P + 1e-9)) };
  }
  let late = 0;
  for (let i = 1; i < times.length; i++) if (times[i] - times[i - 1] > L) late++;
  const stretch = times.at(-1) - times[0];
  const n = times.length - 1;
  const slots = V ? Math.floor((Math.round(stretch / V) * V) / P + 1e-9) : Math.round(stretch / P);
  let dropped = Math.max(0, slots - n);
  if (from !== undefined) {
    if (times[0] - from > L) late++;
    const [lo] = slotOf(times, P, L, V || tau, 1);
    // The earliest a slot before the first frame can be shown, on the vsync after it.
    const earliest = V ? (x) => times[0] + Math.ceil((x - times[0]) / V + 1e-6) * V : (x) => x;
    for (let s = lo - P; earliest(s) >= from - 1e-9; s -= P) dropped++;
  }
  if (to !== undefined) {
    const [, hi] = slotOf(times, P, L, V || tau, -1);
    const latest = V ? (x) => times.at(-1) + Math.ceil((x - times.at(-1)) / V - 1e-6) * V : (x) => x + tau;
    for (let s = hi + P; latest(s) < to - 1e-9; s += P) dropped++;
  }
  return { late, dropped };
}

/**
 * The bounds [lo, hi] of the slot of the frame at one edge of `times` (dir 1 the first, -1
 * the last). Each frame is shown at most `late` after its slot, never before it, so up to 8
 * frames there, as consecutive slots, bound it from both sides. When they cannot be
 * consecutive slots of one perfect run (the bounds cross), the run is already dropping
 * there, and only the edge frame itself bounds it.
 */
function slotOf(times, P, L, late, dir) {
  const n = times.length;
  const edge = dir > 0 ? times[0] : times[n - 1];
  let lo = edge - late, hi = edge;
  for (let i = 1; i < Math.min(8, n); i++) {
    const t = dir > 0 ? times[i] : times[n - 1 - i];
    if (Math.abs(t - (dir > 0 ? times[i - 1] : times[n - i])) > L) break;
    lo = Math.max(lo, t - dir * i * P - late);
    hi = Math.min(hi, t - dir * i * P);
    if (lo > hi + 1e-9) return [edge - late, edge];
  }
  return [lo, hi];
}
