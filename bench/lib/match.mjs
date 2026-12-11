// An estimate of how many of a window's presents showed new content. Ghostty presents its
// window again on wakeups that change nothing (a second present a vsync after an update, a
// timer every 600 ms), and the observer sees presents, not their content, so it cannot tell
// a fresh frame from a repeat. The estimate assumes the time from an app's write to its
// present is constant; where it varies, the estimate can be too low or too high.

export const ASSUMPTION = 'a constant write-to-present lag';
export const METHOD = 'presents with an app write finished since the present before, at the one '
  + 'constant lag in [-1, 3] vsyncs that counts the most';

/**
 * `app` are the app's write times and `shown` the window's presents, sorted wall-clock ms;
 * only presents within [from, to) count, and the present before `from` opens the first
 * interval. Returns {count, lagMs}.
 */
export function freshEstimate(app, shown, vsyncMs, from, to) {
  let best = { count: -1, lagMs: null };
  for (let lag = -vsyncMs; lag <= 3 * vsyncMs; lag += 0.25) {
    const count = fresh(app, shown, lag, from, to);
    if (count > best.count) best = { count, lagMs: Math.round(lag * 100) / 100 };
  }
  return best;
}

function fresh(app, shown, lag, from, to) {
  let count = 0, j = 0;
  for (let i = 1; i < shown.length; i++) {
    if (shown[i] >= to) break;
    let wrote = false;
    while (j < app.length && app[j] + lag <= shown[i]) { if (app[j] + lag > shown[i - 1]) wrote = true; j++; }
    if (wrote && shown[i] >= from) count++;
  }
  return count;
}
