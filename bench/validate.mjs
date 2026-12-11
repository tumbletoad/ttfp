// Validates the screen observer (PLAN D4): a window changes its cadence in a known pattern,
// and the observer, filtered to that window's process and to each segment, must report it.
//   node bench/validate.mjs --target terminal|web [--out FILE]
// Terminal: a script in Ghostty redraws at 25, 15, 37.5 and 0 frames a second.
// Web: a WebGPU page draws on every 1st, 2nd, 3rd and 5th display frame, then not at all.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { adapter } from './adapters/index.mjs';
import { loadConfig } from './lib/config.mjs';
import { disown, holdSlot, own, ownDir } from './lib/slot.mjs';
import { round } from './lib/stats.mjs';
import { freshEstimate } from './lib/match.mjs';
import { chromePresents, startChromeTrace } from './lib/chrome-trace.mjs';
import { BLANK, chromeProcesses, launchChrome, navigate, serve, sleep } from './lib/web.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
// The terminal's first segment is a still lead-in while the trace starts; it is not compared.
const TERMINAL = [[0, 5], [25, 4], [15, 4], [37.5, 4], [0, 3], [60, 4]];
const WEB = [[1, 4], [2, 4], [3, 4], [5, 4], [0, 3]];

// WebGPU, as the fire draws: each drawn frame clears the canvas to a new colour.
const PAGE = `<!doctype html><meta charset=utf-8><title>TTFP bench pattern</title>
<body style="margin:0;background:#000"><canvas style="width:100vw;height:100vh;display:block"></canvas><script type=module>
const c = document.querySelector('canvas'); c.width = innerWidth * devicePixelRatio; c.height = innerHeight * devicePixelRatio;
const device = await (await navigator.gpu.requestAdapter()).requestDevice();
const ctx = c.getContext('webgpu'); const format = navigator.gpu.getPreferredCanvasFormat();
ctx.configure({ device, format, alphaMode: 'opaque' });
const draw = (n) => {
  const e = device.createCommandEncoder();
  const h = (n * 0.37) % 1;
  e.beginRenderPass({ colorAttachments: [{ view: ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: h, g: 1 - h, b: 0.5, a: 1 } }] }).end();
  device.queue.submit([e.finish()]);
};
window.pattern = (segments) => new Promise((done) => {
  const marks = [], draws = []; let s = -1, until = 0, n = 0, k = 0;
  const wall = (t) => performance.timeOrigin + t;
  function frame(t) {
    if (t >= until) {
      if (s >= 0) marks[s].to = wall(t);
      if (++s === segments.length) return done({ marks, draws });
      until = t + segments[s][1] * 1000; k = 0; marks.push({ every: segments[s][0], from: wall(t) });
    }
    const every = segments[s][0];
    if (every && k++ % every === 0) { draw(n++); draws.push(wall(t)); }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
});
window.ready = true;
</script>`;

const { values } = parseArgs({ options: { target: { type: 'string', default: 'terminal' }, out: { type: 'string' } } });
const config = loadConfig();
await holdSlot(config);
const os = await adapter();
const awake = os.keepAwake();
const dir = mkdtempSync(join(tmpdir(), 'ttfp-validate-'));
ownDir(dir);
let result;
try {
  result = values.target === 'web' ? await web() : await terminal();
} finally {
  awake.stop();
  rmSync(dir, { recursive: true, force: true });
}
const json = JSON.stringify(result, null, 2);
if (values.out) writeFileSync(values.out, json + '\n');
console.log(json);

async function terminal() {
  const file = join(dir, 'pattern.json');
  const total = TERMINAL.reduce((a, [, s]) => a + s, 0);
  const term = os.launchTerminal({ command: [process.execPath, join(HERE, 'lib/pattern-term.mjs'), file, JSON.stringify(TERMINAL)], cells: [120, 40], title: `ttfp-validate-${process.pid}`, ghostty: config.ghostty });
  own(term.pid);
  const screen = os.startScreen({ dir, seconds: total + 6 });
  own(screen.pid);
  try {
    await Promise.race([term.exited, sleep((total + 20) * 1000)]);
    const trace = await screen.stop();
    const { marks, writes } = JSON.parse(readFileSync(file, 'utf8'));
    return compare('terminal', trace, [term.pid], marks.slice(1).map((m) => ({ label: `${m.fps} fps`, ...m })), writes);
  } finally {
    term.kill();
    screen.kill();
    await Promise.race([term.exited, sleep(3000)]);
    disown(term.pid);
  }
}

async function web() {
  const server = await serve({ '/': PAGE, '/blank': BLANK });
  const chrome = await launchChrome({ chrome: os.chrome(config), url: `${server.origin}/blank` });
  let screen;
  try {
    const { windowId } = await chrome.cdp.send('Browser.getWindowForTarget', { targetId: chrome.page.targetId });
    await chrome.cdp.send('Browser.setWindowBounds', { windowId, bounds: { left: 0, top: 0, width: 660, height: 400 } });
    await navigate(chrome, `${server.origin}/`);
    await chrome.page.eval('new Promise((ok) => { const f = () => (window.ready ? ok() : setTimeout(f, 10)); f(); })');
    const kinds = await chromeProcesses(chrome);
    const total = WEB.reduce((a, [, s]) => a + s, 0);
    screen = os.startScreen({ dir, seconds: total + 8 });
    own(screen.pid);
    await sleep(5000); // the trace's own start
    const chromeTrace = await startChromeTrace(chrome);
    const { marks, draws } = await chrome.page.eval(`pattern(${JSON.stringify(WEB)})`);
    const presented = await chromeTrace.stop();
    const trace = await screen.stop();
    const segments = marks.map((m) => ({ label: m.every ? `every ${m.every} vsync` : 'still', ...m, every: m.every }));
    const out = compare('web', trace, kinds.gpu, segments, draws);
    // Chrome's own swaps per segment, beside the observer's presents, and without them when
    // the observer is unavailable.
    const swaps = segments.map((s) => {
      const c = chromePresents(presented, { from: s.from + 100, to: s.to });
      const seconds = (s.to - s.from - 100) / 1000;
      return { segment: s.label, drawn: draws.filter((t) => t >= s.from + 100 && t <= s.to).length, chromeSwaps: c.presented ?? null, chromeSwapsFps: c.presented === undefined ? null : round(c.presented / seconds, 2), ...(c.unavailable && { chromeUnavailable: c.unavailable }) };
    });
    if (out.unavailable) return { ...out, chrome: swaps };
    for (const [i, row] of out.segments.entries()) Object.assign(row, { chromeSwaps: swaps[i].chromeSwaps });
    return out;
  } finally {
    screen?.kill();
    await chrome.close();
    server.close();
  }
}

/**
 * Per segment: what the window drew, what the observer saw of it, and the intervals in vsyncs.
 * For the terminal, also the estimate of fresh frames that run.mjs reports.
 */
function compare(target, trace, pids, segments, drawn) {
  const all = os.screenFrames(trace, pids, segments[0].from, segments.at(-1).to);
  if (all.unavailable) return { target, pids, unavailable: all.unavailable };
  const vs = 1000 / all.refreshHz;
  const out = { target, pids, refreshHz: all.refreshHz, segments: [] };
  for (const s of segments) {
    // Skip the first 100 ms of a segment, where the last frame of the one before still shows.
    const from = s.from + 100, to = s.to, seconds = (to - from) / 1000;
    const inside = (t) => t >= from && t <= to;
    const shown = all.all.filter(inside);
    const d = drawn.filter(inside).length;
    const q = (times) => {
      const h = {};
      for (let i = 1; i < times.length; i++) { const n = Math.round((times[i] - times[i - 1]) / vs); h[n] = (h[n] ?? 0) + 1; }
      return h;
    };
    const row = { segment: s.label, seconds: round(seconds, 2), drawn: d, drawnFps: round(d / seconds, 2), presents: shown.length, presentsFps: round(shown.length / seconds, 2), vsyncsBetweenPresents: q(shown) };
    if (target === 'terminal') {
      const est = freshEstimate(drawn, all.all, vs, from, to);
      Object.assign(row, { freshEstimate: est.count, lagMs: est.lagMs });
    }
    out.segments.push(row);
  }
  return out;
}
