// Which frames on the screen showed new content. Ghostty presents its window again on wakeups
// that change nothing (a second frame one vsync after each update, and a timer every 600 ms),
// so its count of presented frames overstates what a user sees change. A screen frame shows
// new content when the app finished a frame since the screen frame before it.

/**
 * `app` and `shown` are sorted wall-clock ms. The two clocks and the app-to-screen latency
 * differ by an unknown lag, found as the one that gives the most screen frames exactly one
 * new app frame each. Returns {times, duplicates, coalesced, lagMs}: the screen frames with
 * new content, those without, and app frames replaced before any screen frame showed them.
 */
export function newContent(app, shown, vsyncMs) {
  const tried = [];
  for (let lag = -vsyncMs; lag <= 3 * vsyncMs; lag += 0.25) tried.push({ lag, single: groups(app, shown, lag).single });
  // Many lags pair the frames alike; the middle of the longest run of best lags is the one
  // farthest from pairing an update with the repeat a vsync after it.
  const top = Math.max(...tried.map((t) => t.single));
  let run = [], longest = [];
  for (const t of tried) {
    run = t.single === top ? [...run, t.lag] : [];
    if (run.length > longest.length) longest = run;
  }
  const lag = longest[longest.length >> 1];
  const best = groups(app, shown, lag);
  return { times: best.times, duplicates: best.duplicates, coalesced: best.coalesced, lagMs: Math.round(lag * 100) / 100 };
}

function groups(app, shown, lag) {
  const times = [];
  let j = 0, single = 0, duplicates = 0, coalesced = 0;
  // App frames before the first screen frame belong to the screen before the span.
  while (j < app.length && app[j] + lag <= shown[0]) j++;
  for (let i = 1; i < shown.length; i++) {
    let n = 0;
    while (j < app.length && app[j] + lag <= shown[i]) { n++; j++; }
    if (n === 0) duplicates++;
    else { times.push(shown[i]); coalesced += n - 1; if (n === 1) single++; }
  }
  return { times, single, duplicates, coalesced };
}
