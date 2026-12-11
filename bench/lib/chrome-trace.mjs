// Chrome's own account of the frames it presented, traced over the DevTools protocol beside
// the OS's screen observer (PLAN D4), the same on every OS. Its display compositor (viz)
// marks each frame it draws and swaps to the window as STEP_DRAW_AND_SWAP, and its frame
// reporter gives each display frame's fate.

import { cadence, spread, round } from './stats.mjs';

const CATEGORIES = ['graphics.pipeline', 'disabled-by-default-devtools.timeline.frame', 'blink.user_timing'];
const SYNC = 'ttfp-bench-sync';

/** Starts tracing. stop() returns {events, sync} for chromePresents. */
export async function startChromeTrace({ cdp, page }) {
  const events = [];
  let done;
  const complete = new Promise((r) => (done = r));
  cdp.on((m) => {
    if (m.method === 'Tracing.dataCollected') events.push(...m.params.value);
    else if (m.method === 'Tracing.tracingComplete') done();
  });
  await cdp.send('Tracing.start', { traceConfig: { includedCategories: CATEGORIES, excludedCategories: ['*'] }, transferMode: 'ReportEvents' });
  let stopped = null;
  return {
    stop() {
      stopped ??= (async () => {
        // A mark ties the trace's clock to the page's: its trace time and its page time.
        const sync = await page.eval(`(() => ({ at: performance.mark('${SYNC}').startTime, timeOrigin: performance.timeOrigin }))()`);
        await cdp.send('Tracing.end');
        await Promise.race([complete, new Promise((r) => setTimeout(r, 10000))]);
        return { events, sync };
      })();
      return stopped;
    },
  };
}

/**
 * The frames Chrome drew and swapped within the wall-clock span {from, to}, and how its
 * frame reporter judged the display frames there; with `judge` {rate, hz}, also its late and
 * dropped swaps by `cadence`, the swaps being paced by the display's vsync. Returns {source,
 * presented, fps, intervalMs, late?, dropped?, reporter: {state: count}} or {unavailable}.
 */
export function chromePresents({ events, sync }, { from, to }, judge) {
  const mark = events.find((e) => e.name === SYNC);
  if (!mark) return { unavailable: 'Chrome\'s trace has no sync mark' };
  const wall = (ts) => sync.timeOrigin + sync.at + (ts - mark.ts) / 1000;
  const inside = (t) => t >= from && t <= to;
  const swaps = events.filter((e) => e.args?.chrome_graphics_pipeline?.step === 'STEP_DRAW_AND_SWAP')
    .map((e) => wall(e.ts)).filter(inside).sort((a, b) => a - b);
  // The sync mark shows the trace was recording, so no swap in the span is a count of 0.
  const reporter = {};
  for (const e of events) {
    if (e.name !== 'PipelineReporter' || e.ph !== 'b' || !inside(wall(e.ts))) continue;
    const state = e.args?.frame_reporter?.state ?? 'unknown';
    reporter[state] = (reporter[state] ?? 0) + 1;
  }
  const edges = [from, ...swaps, to];
  return {
    source: 'chrome trace: viz STEP_DRAW_AND_SWAP',
    presented: swaps.length,
    fps: round(swaps.length / ((to - from) / 1000), 2),
    intervalMs: spread(edges.slice(1).map((t, i) => t - edges[i])),
    ...(judge?.hz > 0 && cadence(swaps, { rate: Math.min(judge.rate, judge.hz), quantum: 1000 / judge.hz, from, to })),
    reporter,
  };
}
