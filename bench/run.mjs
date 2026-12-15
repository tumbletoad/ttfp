// Runs one case and prints one run record (PLAN D1).
//   node bench/run.mjs --version terminal|web2d|web3d --size low|common|max [options]
// See `--help`.

import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir, cpus, getPriority } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { loadConfig, lowDisk, ROOT } from './lib/config.mjs';
import { disown, holdSlot, own, ownDir } from './lib/slot.mjs';
import { build, source } from './lib/build.mjs';
import { terminalApp, webApp } from './lib/app.mjs';
import { cadence, inSpan, round, spread } from './lib/stats.mjs';
import { ASSUMPTION, freshEstimate, METHOD } from './lib/match.mjs';
import { chromePresents, startChromeTrace } from './lib/chrome-trace.mjs';
import { BLANK, chromeProcesses, deadline, launchChrome, navigate, serve, sizeWindow, sleep } from './lib/web.mjs';
import { adapter } from './adapters/index.mjs';

export const SCHEMA = 'ttfp-bench-1';

/**
 * How far apart the app's own span and the cost reads may be at either end. The reads are
 * taken at the app's own ends, a few ms apart, so this only guards against a read gone wrong.
 */
const SPAN_GUARD_MS = 100;

/**
 * Sizes of PLAN D2: the web in device pixels of the page, the terminal in cells; null is full
 * screen. The common terminal grid is the largest that fits a window on all three machines at
 * each terminal's default font. The laptop binds it: Ghostty measured 7x16 px cells at 7 pt
 * there (1.25 scale), so 13 pt, Ghostty's default, gives 13x30 px cells, and its maximized
 * 1911x1088 px holds 147x36 (159x38 at 12 pt). The Mac holds 399x78 at full screen; the
 * desktop's Windows Terminal at 12 pt and 96 DPI is larger still.
 */
export const SIZES = {
  low: { web: [1280, 720], terminal: [120, 40] },
  common: { web: [1920, 1200], terminal: [147, 36] },
  max: { web: null, terminal: null },
};

const HELP = `node bench/run.mjs --version terminal|web2d|web3d --size low|common|max [options]

  --checkout PATH   the checkout to build and measure (default: this one)
  --fps F           terminal: auto, 60, 30, 20 (default auto); web: 60 or uncapped (default 60)
  --quality Q       web: auto, high, medium, low (default auto)
  --glyphs G        terminal: sextant or half (default sextant)
  --seed N          the fire's seed (default 1)
  --intensity P     pin intensity for a legacy web3d build
                    (terminal and web2d default to 60%)
  --warmup S        seconds before the measured span (default 10)
  --seconds S       the measured span (default 20)
  --screen on|off   observe the screen (default on); cost numbers are best taken with it off
  --idle-power W    the batch's idle power, measured before it launched anything, or none for no clean
                    sample (the record then has no above-idle power); without it the run measures 10 s itself
  --shot FILE       a screenshot of the window right after the span
  --out FILE        also write the record to FILE
  --keep            keep the scratch folder (traces, the app's own record)

node bench/run.mjs --idle-only   measures idle power for 10 s under the slot and prints it`;

export function options(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      version: { type: 'string' }, size: { type: 'string' }, checkout: { type: 'string' },
      fps: { type: 'string' }, quality: { type: 'string' }, glyphs: { type: 'string', default: 'sextant' },
      seed: { type: 'string', default: '1' }, intensity: { type: 'string' },
      warmup: { type: 'string', default: '10' }, seconds: { type: 'string', default: '20' },
      screen: { type: 'string', default: 'on' }, 'idle-power': { type: 'string' },
      shot: { type: 'string' }, out: { type: 'string' }, keep: { type: 'boolean' }, help: { type: 'boolean' },
    },
  });
  if (values.help) { console.log(HELP); process.exit(0); }
  const terminal = values.version === 'terminal';
  if (!['terminal', 'web2d', 'web3d'].includes(values.version)) throw new Error('--version must be terminal, web2d or web3d');
  if (!SIZES[values.size]) throw new Error('--size must be low, common or max');
  return {
    version: values.version,
    size: values.size,
    checkout: resolve(values.checkout ?? ROOT),
    fps: values.fps ?? (terminal ? 'auto' : '60'),
    quality: terminal ? null : values.quality ?? 'auto',
    glyphs: terminal ? values.glyphs : null,
    seed: values.seed,
    intensity: values.intensity === undefined && values.version === 'web3d' ? undefined : Number(values.intensity ?? 60),
    warmupS: Number(values.warmup),
    measuredS: Number(values.seconds),
    screen: values.screen !== 'off',
    idlePowerW: values['idle-power'] === undefined ? null : values['idle-power'] === 'none' ? NaN : Number(values['idle-power']),
    shot: values.shot && resolve(values.shot),
    out: values.out && resolve(values.out),
    keep: !!values.keep,
  };
}

/** The process table with the time it was read: the middle of the read. */
function snapshot(os) {
  const t0 = Date.now();
  const procs = os.processes();
  return { at: (t0 + Date.now()) / 2, procs };
}

/**
 * Measures idle power for `seconds` with nothing of ours running. The whole machine's busy
 * CPU less the harness's own is the other load, which counts processes that came and went
 * inside the sample. A sample with more than `maxOtherCores` of it is taken again, three
 * times at most; `clean` says whether the last one was quiet enough to be a baseline.
 */
export async function idlePower(os, config, seconds = 10) {
  let r;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await sleep(30000);
    const power = os.startPower(seconds);
    const load = os.startLoad(seconds);
    const before = snapshot(os);
    await sleep(seconds * 1000);
    const after = snapshot(os);
    r = await power.stop();
    const busy = await load.stop();
    const ours = cpuPct(before.procs, after.procs, descendants(after.procs, process.ppid), (after.at - before.at) / 1000) / 100;
    r.otherCores = busy === null ? null : round(Math.max(0, busy - ours), 2);
    r.clean = r.powerW !== undefined && r.otherCores !== null && r.otherCores <= config.maxOtherCores;
    if (r.clean) break;
  }
  return r;
}

/**
 * Why a harness at priority `nice` (os.getPriority) measures no user's case, or null: what it
 * launches inherits the priority, as from a shell that lowers background jobs (zsh BG_NICE).
 */
export const niceProblem = (nice) => (nice > 0 ? `the harness ran at nice ${nice}, and the apps it launched with it, below a user's app` : null);

/** A record for a run that ended before it could measure, so a batch counts it. */
export function failedRecord(o, config, reason, extra = {}) {
  return {
    schema: SCHEMA, machine: config.machine, os: osName(),
    version: o.version, commit: extra.commit ?? null, dirty: extra.dirty ?? null,
    case: { size: o.size },
    mode: mode(o),
    timing: { startedAt: extra.startedAt ?? new Date().toISOString(), warmupS: o.warmupS, measuredS: null, startupMs: null },
    app: null,
    screen: { unavailable: 'the run failed' },
    cost: null,
    env: { paused: extra.paused ?? [] },
    valid: false,
    invalidReasons: [reason],
  };
}

const mode = (o) => ({
  fps: o.fps, quality: o.quality,
  solver: o.version === 'web3d' ? '3d' : o.version === 'web2d' ? '2d' : 'cpu',
  glyphs: o.glyphs, seed: o.seed, intensity: o.intensity,
  flags: [o.screen ? 'screen' : 'no-screen', ...(o.version === 'terminal' ? [] : ['timing'])],
});

export async function runCase(o, config, os, held = { paused: [] }) {
  const dir = mkdtempSync(join(tmpdir(), 'ttfp-bench-'));
  if (!o.keep) ownDir(dir);
  const startedAt = new Date().toISOString();
  const problems = [];
  let awake = null, src = {};
  try {
    // The build first, so even a run that fails at once is counted in the cell it was asked for.
    src = source(o.checkout);
    awake = os.keepAwake();
    const display = os.display();
    if (!awake.awake()) problems.push('the display was asleep at the start');
    const idle = o.idlePowerW === null ? await idlePower(os, config) : Number.isFinite(o.idlePowerW) ? { powerW: o.idlePowerW, clean: true } : { clean: false };
    const built = build(o.version, o.checkout);
    const run = o.version === 'terminal' ? await runTerminal(o, config, os, built, dir, display) : await runWeb(o, config, os, built, dir, display);
    if (!awake.awake()) problems.push('the display was asleep at the end');
    return assemble({ o, config, os, display, idle, ...src, startedAt, run, problems, held });
  } catch (e) {
    return failedRecord(o, config, `the run failed: ${e.message}`, { ...src, startedAt, paused: held.paused });
  } finally {
    awake?.stop();
    if (o.keep) console.error(`kept ${dir}`); else rmSync(dir, { recursive: true, force: true });
  }
}

/** Ghostty running `ttfp --record` for warm-up, span and a tail, then closing by itself. */
async function runTerminal(o, config, os, { bin }, dir, display) {
  const file = join(dir, 'app.json');
  const total = Math.ceil(o.warmupS + o.measuredS + 3);
  const cells = SIZES[o.size].terminal;
  const command = [bin, '--record', file, '--seconds', String(total), '--seed', o.seed, '--intensity', String(o.intensity),
    '--fps', o.fps, '--glyphs', o.glyphs, '--meter', 'off'];
  const launchedAt = Date.now();
  const launched = os.focus?.();
  const term = os.launchTerminal({ command, cells, title: `ttfp-bench-${process.pid}`, ghostty: config.ghostty, screen: o.screen });
  own(term.pid);
  const focused = launched?.(term.pid).catch(() => false);
  const screen = o.screen ? os.startScreen({ dir, seconds: o.warmupS + o.measuredS + 5 }) : null;
  own(screen?.pid);
  try {
    await sleep(3000);
    await focused;
    const windows = await os.windowsOf(term.pid);
    await sleep(launchedAt + o.warmupS * 1000 - Date.now());
    // The app's process, as the adapter identifies it, read once the window is up.
    const appPid = os.appPid(os.processes(), term.pid, command);
    const span = await measure(o, os, { root: term.pid });
    if (o.shot && windows[0]) await os.screenshot(windows[0].id, o.shot);
    const ended = await Promise.race([term.exited.then(() => true), sleep((total + 15) * 1000 - (Date.now() - launchedAt)).then(() => false)]);
    if (!ended) return { error: 'ttfp did not end by itself' };
    if (!existsSync(file)) return { error: 'ttfp wrote no record' };
    const rec = JSON.parse(readFileSync(file, 'utf8'));
    const app = terminalApp(rec, span.from, span.to, { glyphs: o.glyphs, fps: o.fps, seed: o.seed, intensity: o.intensity });
    const tree = descendants(span.before, term.pid);
    const trace = screen ? await screen.stop() : null;
    disown(screen?.pid);
    return {
      span, windows, trace,
      app: app.app, appProblems: app.problems,
      cells: app.cells, glyphs: app.glyphs,
      tiers: app.tiers, writes: app.times,
      startupMs: app.firstFrameAt && Math.round(app.firstFrameAt - launchedAt),
      pids: { app: appPid ? [appPid] : [], host: tree.filter((pid) => pid !== appPid), screen: [term.pid] },
      ...(!appPid && { error: 'the app\'s process was not found under the terminal, so its CPU is unknown' }),
      screenSpan: { from: span.from, to: span.to },
      appSpan: app.span,
    };
  } finally {
    term.kill();
    screen?.kill();
    await Promise.race([term.exited, sleep(3000)]);
    disown(term.pid);
  }
}

/** Our own Chrome on the built page, sized from the page, recording from the page's own loop. */
async function runWeb(o, config, os, { page: pageFile }, dir, display) {
  const server = await serve({ '/': readFileSync(pageFile, 'utf8'), '/blank': BLANK });
  let chrome = null, screen = null, chromeTrace = null;
  try {
    chrome = await launchChrome({ chrome: os.chrome(config, { screen: o.screen }), url: `${server.origin}/blank`, launched: os.focus?.() });
    const asked = SIZES[o.size].web ?? [display.widthPx, display.heightPx];
    await sizeWindow(chrome, fillsDisplay(SIZES[o.size].web, display) ? null : asked);
    // `timing` gives GPU time per frame at every quality; Auto times the GPU anyway.
    const params = new URLSearchParams({ seed: o.seed, fps: o.fps, quality: o.quality, timing: '' });
    if (o.intensity !== undefined) params.set('intensity', String(o.intensity));
    if (o.version === 'web3d') params.set('solver', '3d');
    const navAt = Date.now();
    await navigate(chrome, `${server.origin}/?${params}`);
    // The page gives up at 30 s itself; the deadline holds if its answer never comes.
    await deadline(35_000, () => 'the page was not ready in 35 s (its readiness check went unanswered)')(chrome.page.eval(`new Promise((ok, fail) => { const t = performance.now(); (function f() {
      if (window.ttfp?.ready) ok(); else if (!document.getElementById('message')?.hidden) fail(new Error(document.getElementById('message').textContent));
      else if (performance.now() - t > 30000) fail(new Error('not ready in 30 s')); else setTimeout(f, 10); })(); })`));
    const readyAt = Date.now();
    screen = o.screen ? os.startScreen({ dir, seconds: o.warmupS + o.measuredS + 5 }) : null;
    own(screen?.pid);
    const windows = await os.windowsOf(chrome.pid);
    await sleep(readyAt + o.warmupS * 1000 - Date.now());
    if (!(await chrome.page.eval('typeof window.ttfp?.record === "function"'))) return { error: 'the page has no ttfp.record()' };
    const timeOrigin = await chrome.page.eval('performance.timeOrigin');
    // Chrome's own account of the frames it presented, beside the observer's (PLAN D4).
    if (o.screen) chromeTrace = await startChromeTrace(chrome);
    const span = await measure(o, os, {
      root: chrome.pid,
      record: () => {
        // One evaluation arms the record and a frame callback, so no frame comes between
        // them: the callback runs in the record's first frame and gets that frame's time.
        const armed = chrome.page.eval(`(() => { window.ttfpBench = { done: window.ttfp.record(${o.measuredS}),
          started: new Promise((ok) => requestAnimationFrame((t) => ok(performance.timeOrigin + t))) }; })()`);
        const started = armed.then(() => chrome.page.eval('window.ttfpBench.started'));
        const done = armed.then(() => chrome.page.eval('window.ttfpBench.done', undefined, (o.measuredS + 60) * 1000))
          .then((r) => ({ result: r, from: timeOrigin + r?.startedAt, to: timeOrigin + r?.startedAt + r?.seconds * 1000 }));
        return { started, done };
      },
    });
    const presented = chromeTrace ? await chromeTrace.stop() : null;
    chromeTrace = null;
    if (o.shot && windows[0]) await os.screenshot(windows[0].id, o.shot);
    const kinds = await chromeProcesses(chrome);
    const trace = screen ? await screen.stop() : null;
    disown(screen?.pid);
    if (span.error) return { span, windows, error: `the page's record failed: ${span.error}` };
    const app = webApp(span.result, timeOrigin, {
      viewport: asked, solver: o.version === 'web3d' ? '3d' : '2d', hz: display.refreshHz,
      quality: o.quality, fps: o.fps, seed: o.seed, intensity: o.intensity,
    });
    const tree = descendants(span.before, chrome.pid);
    return {
      span, windows, trace,
      app: app.app, appProblems: app.problems, gpuMs: app.gpuMs,
      solver: app.solver, volume: app.volume,
      viewportPx: app.viewport, canvasPx: app.canvas,
      expectedFps: o.fps === 'uncapped' ? Infinity : Number(o.fps),
      startupMs: readyAt - navAt,
      pids: { app: kinds.renderer, host: tree.filter((pid) => !kinds.renderer.includes(pid)), screen: kinds.gpu },
      screenSpan: app.span,
      appSpan: app.span,
      chrome: presented && app.span ? chromePresents(presented, app.span, { rate: o.fps === '60' ? 60 : display.refreshHz, hz: display.refreshHz }) : null,
    };
  } finally {
    await chromeTrace?.stop().catch(() => {});
    screen?.kill();
    await chrome?.close();
    server.close();
  }
}

/**
 * The measured span, read at the app's own ends. A read is the CPU times and, where the
 * adapter gives them, the instruction and cycle counters of the tree under `root`, each with
 * the time it was read. Without a recording of its own (the terminal, whose record is cut to
 * the span) one read opens the span and one closes it `measuredS` later. With one, `record()`
 * starts it and returns {started, done}: the page begins at its next frame, which a busy page
 * reaches late, so reads run back to back until the page reports that frame (`started`, wall
 * ms), and again around its end until the recording is back (`done`: {result, from, to}); the
 * reads nearest the page's own `from` and `to` bound the span. Power and the whole machine's
 * load run from the opening reads to the closing ones; the measured process's windows are
 * sampled every two seconds.
 */
export async function measure(o, os, { root, record } = {}) {
  const read = () => {
    const s = snapshot(os);
    return { ...s, counters: countersRead(os, s.procs, root) };
  };
  const reads = [read()];
  const rec = record?.();
  rec?.done.catch(() => {});
  let start = reads[0].at;
  if (rec) {
    let first = null;
    rec.started.then((t) => { first = t; }, () => { first = NaN; });
    for (const until = Date.now() + 3000; first === null && Date.now() < until;) { await tick(); reads.push(read()); }
    reads.push(read());
    if (Number.isFinite(first)) start = first;
  }
  const power = os.startPower(o.measuredS);
  const load = os.startLoad(o.measuredS);
  const end = start + o.measuredS * 1000;
  const windows = [];
  while (Date.now() < end - 100) {
    windows.push(await os.windowsOf(root));
    await sleep(Math.max(0, Math.min(2000, end - 100 - Date.now())));
  }
  let back = false;
  rec?.done.then(() => { back = true; }, () => { back = true; });
  await sleep(Math.max(0, (rec ? end - 60 : end) - Date.now()));
  // Power and load end with the first read at the span's end, not when the recording is back.
  let ending = null;
  // Handled here too, so a stop that fails before it is awaited reaches runCase as an error.
  const stop = () => { const p = Promise.all([power.stop(), load.stop()]); p.catch(() => {}); return p; };
  for (const until = end + 1000; ;) {
    reads.push(read());
    if (!ending && Date.now() >= end) ending = stop();
    await tick();
    if (!rec || (back && Date.now() >= end + 60) || Date.now() >= until) break;
  }
  ending ??= stop();
  windows.push(await os.windowsOf(root));
  let result = null, error = null, from = reads[0].at, to = reads.at(-1).at;
  if (rec) {
    try {
      ({ result, from, to } = await Promise.race([rec.done, sleep(20000).then(() => { throw new Error('it did not end'); })]));
    } catch (e) { error = e.message; }
  }
  const a = nearest(reads, Number.isFinite(from) ? from : start);
  const b = nearest(reads, Number.isFinite(to) ? to : end);
  const [powerEnd, busyCores] = await ending;
  return {
    from: a.at, to: b.at, before: a.procs, after: b.procs, reads: reads.length,
    counters: [a.counters, b.counters], windowSamples: windows,
    power: powerEnd, busyCores, result, error,
  };
}

const tick = () => new Promise((r) => setImmediate(r));

/** The read taken nearest the time `t`. */
export const nearest = (reads, t) => reads.reduce((a, b) => (Math.abs(b.at - t) < Math.abs(a.at - t) ? b : a));

/** The counters of the tree under `root`, timed, to check the read against the CPU snapshot it stands beside. */
function countersRead(os, procs, root) {
  if (!os.counters) return { unavailable: 'this adapter reads no instruction counters' };
  const t0 = Date.now();
  const c = os.counters(descendants(procs, root));
  return { ...c, at: (t0 + Date.now()) / 2, readMs: Date.now() - t0 };
}

/**
 * Whether the web's asked viewport ([w, h] device pixels, null for full screen) takes the
 * full-screen path: a normal window with its title bar cannot show a viewport the size of
 * the whole display.
 */
export const fillsDisplay = (px, display) => px === null || (px[0] === display.widthPx && px[1] === display.heightPx);

export function descendants(procs, root) {
  const out = [root];
  for (let i = 0; i < out.length; i++) for (const [pid, p] of procs) if (p.ppid === out[i] && !out.includes(pid)) out.push(pid);
  return out.filter((pid) => procs.has(pid));
}

/**
 * The processes each cost is charged to, disjoint: the app, its host (the rest of the
 * terminal's or the browser's tree), the compositor, and the harness (the slot's owner and
 * everything under it, and the observer's helpers outside it), less the other three.
 */
export function groups(procs, { app, host, compositor, harnessRoot, observer }) {
  const a = new Set(app);
  const h = new Set(host.filter((pid) => !a.has(pid)));
  const c = compositor.filter((pid) => !a.has(pid) && !h.has(pid));
  const taken = new Set([...a, ...h, ...c]);
  const harness = [...new Set([...descendants(procs, harnessRoot), ...observer])].filter((pid) => !taken.has(pid));
  return { app: [...a], host: [...h], compositor: c, harness };
}

/** Percent of one core a group of pids used over the span, from the OS's own CPU time. */
function cpuPct(before, after, pids, seconds) {
  let s = 0;
  for (const pid of pids) if (before.has(pid) && after.has(pid)) s += after.get(pid).cpuS - before.get(pid).cpuS;
  return round((100 * s) / seconds, 1);
}

/**
 * What the observer saw of the window in the screen span. Every version reports the
 * presents. For the web each present is one new frame, as validate.mjs checks, judged
 * against the cap, and Chrome's own count stands beside it, also when the observer fails. A
 * terminal presents again with nothing new, so its fresh frames are only estimated, with the
 * method and its assumption, beside its writes.
 */
export function screenOf(os, run, expectedFps) {
  const seen = os.screenFrames(run.trace, run.pids.screen, run.screenSpan.from, run.screenSpan.to);
  if (seen.unavailable) return { unavailable: seen.unavailable, ...(run.chrome && { chrome: run.chrome }) };
  const { from, to } = run.screenSpan;
  const seconds = (to - from) / 1000;
  const presents = seen.all.filter(inSpan(from, to));
  const edges = [from, ...presents, to];
  const intervals = edges.slice(1).map((t, i) => t - edges[i]);
  const out = {
    source: seen.source,
    refreshHz: seen.refreshHz,
    presentMode: seen.presentMode,
    presents: { count: presents.length, fps: round(presents.length / seconds, 2), intervalMs: spread(intervals) },
  };
  if (run.writes) {
    const writes = run.writes.filter(inSpan(from, to));
    const est = freshEstimate(run.writes, seen.all, 1000 / seen.refreshHz, from, to);
    return {
      ...out,
      frames: null,
      writes: writes.length,
      freshEstimate: { count: est.count, fps: round(est.count / seconds, 2), lagMs: est.lagMs, assumption: ASSUMPTION, method: METHOD },
    };
  }
  const expected = Math.min(expectedFps, seen.refreshHz);
  return {
    ...out,
    frames: {
      count: presents.length, fps: round(presents.length / seconds, 2),
      expectedFps: round(expected, 2), ...cadence(presents, { rate: expected, quantum: 1000 / seen.refreshHz, from, to }),
      basis: 'one present per drawn frame (validate.mjs)',
    },
    ...(run.chrome && { chrome: run.chrome }),
  };
}

function assemble({ o, config, os, display, idle, commit, dirty, startedAt, run, problems, held }) {
  if (run.error) problems.push(run.error);
  const span = run.span;
  const seconds = span ? (span.to - span.from) / 1000 : null;
  const before = span?.before;
  const after = span?.after;
  const g = before ? groups(after, {
    app: run.pids?.app ?? [], host: run.pids?.host ?? [], compositor: os.compositorPids(after),
    harnessRoot: process.ppid, observer: os.observerPids(after),
  }) : null;
  const mine = new Set(g ? Object.values(g).flat() : []);
  const others = before ? [...after].filter(([pid]) => !mine.has(pid) && before.has(pid))
    .map(([pid, p]) => ({ pid, name: p.name, cpuPct: cpuPct(before, after, [pid], seconds) }))
    .filter((p) => p.cpuPct >= 2).sort((a, b) => b.cpuPct - a.cpuPct) : [];
  // Other load from the whole machine's busy time less ours, which also counts processes
  // that came and went inside the span; the list names the long-lived ones.
  const ours = before ? cpuPct(before, after, [...mine], seconds) / 100 : 0;
  const busy = span?.busyCores;
  const otherCores = Math.max(others.reduce((a, p) => a + p.cpuPct, 0) / 100, busy !== null && busy !== undefined ? busy - ours : 0);
  const nice = getPriority();
  if (niceProblem(nice)) problems.push(niceProblem(nice));
  if (otherCores > config.maxOtherCores) problems.push(`other processes used ${round(otherCores, 2)} cores, above ${config.maxOtherCores}`);
  for (const p of run.appProblems ?? []) problems.push(p);
  if (run.app && !run.app.frames) problems.push('the app finished no frame in the span');

  // The spans: the costs' (CPU reads), the app's own record's, and the screen's. The reads
  // are taken at the app's own ends; what is left between them is the skew, kept in the record.
  const spans = span && run.appSpan ? {
    cost: [0, round(span.to - span.from, 1)],
    app: [round(run.appSpan.from - span.from, 1), round(run.appSpan.to - span.from, 1)],
    ...(run.screenSpan && { screen: [round(run.screenSpan.from - span.from, 1), round(run.screenSpan.to - span.from, 1)] }),
  } : null;
  const skewMs = spans && [spans.app[0], round(spans.app[1] - spans.cost[1], 1)];
  if (skewMs?.some((s) => Math.abs(s) > SPAN_GUARD_MS)) problems.push(`the app's record and the cost reads were ${round(Math.max(...skewMs.map(Math.abs)), 0)} ms apart at an end, above ${SPAN_GUARD_MS}`);

  // One content window for the whole span; a window under 64 points on a side, such as the
  // title strip macOS gives a full-screen window, is a decoration and is only listed.
  const content = (ws) => ws.filter((w) => w.w >= 64 && w.h >= 64);
  const samples = span?.windowSamples ?? [];
  const counts = samples.map((ws) => content(ws).length);
  const ids = new Set(samples.flatMap((ws) => content(ws).map((w) => w.id)));
  if (samples.length && (counts.some((n) => n !== 1) || ids.size !== 1)) problems.push(`the measured process showed ${[...new Set(counts)].join(' or ')} windows in the span (${ids.size} distinct), not one`);
  const shown = samples.map((ws) => content(ws)[0]).filter(Boolean);
  const coveredBy = [...new Set(shown.flatMap((w) => (w.covered ?? []).map((c) => c.owner)))];
  if (coveredBy.length) problems.push(`the window was partly covered by ${coveredBy.join(', ')}`);
  const away = shown.filter((w) => w.foreground === false).length;
  if (away) problems.push(`the window's app did not have the focus in ${away} of ${shown.length} samples`);

  // The size, checked from the app itself; the web's at every moment of the span in webApp.
  const terminal = o.version === 'terminal';
  const asked = SIZES[o.size][terminal ? 'terminal' : 'web'];
  const win = run.windows?.[0];
  const winPx = win && [Math.round(win.w * display.scale), Math.round(win.h * display.scale)];
  const fullscreen = terminal ? asked === null : fillsDisplay(asked, display);
  if (terminal && asked && run.cells && (run.cells[0] !== asked[0] || run.cells[1] !== asked[1])) problems.push(`the terminal has ${run.cells.join('x')} cells, not ${asked.join('x')}`);
  if (fullscreen && winPx && (winPx[0] !== display.widthPx || winPx[1] !== display.heightPx)) problems.push(`the window is ${winPx.join('x')} pixels, not the full screen ${display.widthPx}x${display.heightPx}`);
  if (!win && span) problems.push('the window was not on screen');

  const screen = !o.screen ? { unavailable: 'not observed (--screen off)' }
    : run.trace && run.screenSpan ? screenOf(os, run, run.expectedFps) : { unavailable: 'no trace', ...(run.chrome && { chrome: run.chrome }) };
  if (screen.refreshHz) display.refreshHz = screen.refreshHz;
  const power = span?.power ?? {};
  const env = os.environment();
  const thermal = power.thermal ?? [];
  const record = {
    schema: SCHEMA,
    machine: config.machine,
    os: osName(),
    version: o.version,
    commit, dirty,
    case: {
      size: o.size,
      widthPx: terminal ? winPx?.[0] ?? null : run.viewportPx?.[0] ?? null,
      heightPx: terminal ? winPx?.[1] ?? null : run.viewportPx?.[1] ?? null,
      ...(terminal ? { cells: run.cells ?? null } : { canvasPx: run.canvasPx ?? null }),
      windowPx: winPx ?? null,
      fullscreen,
    },
    // What was asked; what the app reported running is in app.work.
    mode: mode(o),
    timing: {
      startedAt, warmupS: o.warmupS, measuredS: round(seconds, 3), startupMs: run.startupMs ?? null,
      ...(spans && { spansMs: spans, skewMs, guardMs: SPAN_GUARD_MS, reads: span.reads }),
    },
    windows: samples.length ? {
      samples: samples.length, content: [...new Set(counts)], decorations: [...new Set(samples.map((ws) => ws.length - content(ws).length))],
      // In how many samples the window's app had the focus, where the adapter tells.
      foreground: shown.some((w) => 'foreground' in w) ? shown.filter((w) => w.foreground).length : null,
      coveredBy,
    } : null,
    app: run.app ?? null,
    screen,
    cost: {
      cpuPct: g ? {
        // No identified app process is an unknown, not an idle app.
        app: g.app.length ? cpuPct(before, after, g.app, seconds) : null,
        host: cpuPct(before, after, g.host, seconds),
        compositor: cpuPct(before, after, g.compositor, seconds),
        harness: cpuPct(before, after, g.harness, seconds),
      } : null,
      ...(run.gpuMs && { gpuMsPerFrame: run.gpuMs }),
      counters: g ? countersOf(span.counters, [span.from, span.to], g, run.app?.frames) : null,
      gpuBusyPct: round(power.gpuBusyPct, 1),
      memMB: g ? {
        app: round(sum(g.app.map((pid) => after.get(pid)?.rssMB ?? 0)), 0),
        host: round(sum(g.host.map((pid) => after.get(pid)?.rssMB ?? 0)), 0),
      } : null,
      powerW: power.powerW !== undefined ? {
        total: round(power.powerW, 2),
        idle: round(idle.powerW, 2),
        // An idle sample under other load is no baseline.
        aboveIdle: idle.clean && idle.powerW !== undefined ? round(power.powerW - idle.powerW, 2) : null,
        source: power.source,
      } : null,
    },
    env: {
      refreshHz: display.refreshHz,
      scale: display.scale,
      displayPx: [display.widthPx, display.heightPx],
      load1: env.load1,
      powerMode: env.powerMode,
      nice,
      thermal,
      throttled: throttledOf(thermal),
      ...(power.clusters && { cpuClusters: power.clusters }),
      cores: cpus().length,
      otherCores: round(otherCores, 2),
      otherProcesses: others.slice(0, 8),
      paused: held.paused,
      ...(power.error && { powerError: power.error }),
    },
    valid: problems.length === 0,
    invalidReasons: problems,
  };
  return record;
}

const sum = (xs) => xs.reduce((a, b) => a + b, 0);

/** Whether the machine throttled in the span, or null when the adapter read no thermal state. */
export const throttledOf = (thermal) => (thermal.length ? thermal.some((t) => t !== 'Nominal') : null);

/** How far a counter read may stand from the CPU snapshot at its end of the span. */
const COUNTER_SKEW_MS = 50;

/**
 * The two ends' instruction and cycle reads cut to the app and its host, also per frame.
 * A process counts only when both ends read it and name the same start time; a group with
 * any process unread, or none, is unavailable with the reason, never a zero.
 */
export function countersOf([a, b], [from, to], g, frames) {
  if (a.unavailable || b.unavailable) return { unavailable: a.unavailable ?? b.unavailable };
  const skewMs = [round(a.at - from, 1), round(b.at - to, 1)];
  const out = { source: a.source, skewMs, readMs: [a.readMs, b.readMs] };
  if (skewMs.some((s) => Math.abs(s) > COUNTER_SKEW_MS)) return { ...out, unavailable: `a counter read stood ${Math.max(...skewMs.map(Math.abs))} ms from its CPU snapshot, above ${COUNTER_SKEW_MS}` };
  const group = (pids) => {
    if (!pids.length) return { unavailable: 'no process of this group was identified' };
    const unread = pids.filter((pid) => !a.byPid[pid] || !b.byPid[pid]);
    if (unread.length) return { unavailable: `no counter read of pid ${unread.join(', ')} at ${unread.map((pid) => (a.byPid[pid] ? 'the end' : 'the start')).join(', ')}` };
    const other = pids.filter((pid) => a.byPid[pid].start !== b.byPid[pid].start);
    if (other.length) return { unavailable: `pid ${other.join(', ')} named another process at the end` };
    const d = (k) => sum(pids.map((pid) => b.byPid[pid][k] - a.byPid[pid][k]));
    const instructions = d('instructions'), cycles = d('cycles');
    return {
      instructions, cycles, processes: pids.length,
      ...(frames && { perFrame: { instructions: Math.round(instructions / frames), cycles: Math.round(cycles / frames) } }),
    };
  };
  return { ...out, app: group(g.app), host: group(g.host) };
}
function osName() {
  if (process.platform !== 'darwin') return process.platform;
  try { return `macos ${readFileSync('/System/Library/CoreServices/SystemVersion.plist', 'utf8').match(/ProductVersion<\/key>\s*<string>([^<]+)/)[1]}`; } catch { return 'macos'; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = loadConfig();
  const low = lowDisk(config);
  if (low) { console.error(`not started: ${low}`); process.exit(1); }
  if (process.argv[2] === '--idle-only') {
    await holdSlot(config);
    console.log(JSON.stringify(await idlePower(await adapter(), config)));
    process.exit(0);
  }
  const o = options(process.argv.slice(2));
  const held = await holdSlot(config);
  const record = await runCase(o, config, await adapter(), held);
  const json = JSON.stringify(record, null, 2);
  if (o.out) writeFileSync(o.out, json + '\n');
  console.log(json);
  process.exit(0);
}
