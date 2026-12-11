// Runs one case and prints one run record (PLAN D1).
//   node bench/run.mjs --version terminal|web2d|web3d --size low|common|max [options]
// See `--help`.

import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir, cpus } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { holdSlot, loadConfig, ROOT } from './lib/config.mjs';
import { build, source } from './lib/build.mjs';
import { terminalApp, webApp } from './lib/app.mjs';
import { cadence, round, spread } from './lib/stats.mjs';
import { newContent } from './lib/match.mjs';
import { BLANK, chromeProcesses, launchChrome, navigate, serve, sizeWindow, sleep } from './lib/web.mjs';
import { adapter } from './adapters/index.mjs';

export const SCHEMA = 'ttfp-bench-1';

/** Sizes of PLAN D2: the web in device pixels of the page, the terminal in cells; null is full screen. */
export const SIZES = {
  low: { web: [1280, 720], terminal: [120, 40] },
  // Provisional: the largest grid that fits all three machines is not known until each terminal is asked.
  common: { web: [1920, 1200], terminal: [160, 45] },
  max: { web: null, terminal: null },
};

const HELP = `node bench/run.mjs --version terminal|web2d|web3d --size low|common|max [options]

  --checkout PATH   the checkout to build and measure (default: this one)
  --fps F           terminal: auto, 60, 30, 20 (default auto); web: 60 or uncapped (default 60)
  --quality Q       web: auto, high, medium, low (default auto)
  --glyphs G        terminal: sextant or half (default sextant)
  --seed N          the fire's seed (default 1)
  --intensity P     intensity in percent (default 60)
  --warmup S        seconds before the measured span (default 10)
  --seconds S       the measured span (default 20)
  --screen on|off   observe the screen (default on)
  --idle-power W    idle power measured before the batch; without it the run measures 10 s itself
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
      seed: { type: 'string', default: '1' }, intensity: { type: 'string', default: '60' },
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
    intensity: Number(values.intensity),
    warmupS: Number(values.warmup),
    measuredS: Number(values.seconds),
    screen: values.screen !== 'off',
    idlePowerW: values['idle-power'] === undefined ? null : Number(values['idle-power']),
    shot: values.shot && resolve(values.shot),
    out: values.out && resolve(values.out),
    keep: !!values.keep,
  };
}

/**
 * Measures idle power for `seconds` with nothing of ours running. Other processes' load would
 * count as idle, so a sample during which they used more than `maxOtherCores` is taken again,
 * three times at most; `otherCores` says how quiet the last one was.
 */
export async function idlePower(os, config, seconds = 10) {
  let r;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await sleep(30000);
    const before = os.processes();
    const p = os.startPower(seconds);
    await sleep(seconds * 1000);
    const after = os.processes();
    r = await p.stop();
    const harness = new Set(descendants(after, process.pid));
    const others = [...after].filter(([pid]) => !harness.has(pid)).map(([pid]) => pid);
    r.otherCores = round(cpuPct(before, after, others, seconds) / 100, 2);
    if (r.otherCores <= config.maxOtherCores) break;
  }
  return r;
}

export async function runCase(o, config, os) {
  const dir = mkdtempSync(join(tmpdir(), 'ttfp-bench-'));
  const startedAt = new Date().toISOString();
  const problems = [];
  const awake = os.keepAwake();
  try {
    const display = os.display();
    if (!awake.awake()) problems.push('the display was asleep at the start');
    const idle = o.idlePowerW !== null ? { powerW: o.idlePowerW, otherCores: 0 } : await idlePower(os, config);
    const { commit, dirty } = source(o.checkout);
    const built = build(o.version, o.checkout);
    const run = o.version === 'terminal' ? await runTerminal(o, config, os, built, dir) : await runWeb(o, config, os, built, dir);
    if (!awake.awake()) problems.push('the display was asleep at the end');
    return assemble({ o, config, os, display, idle, commit, dirty, startedAt, run, problems });
  } finally {
    awake.stop();
    if (o.keep) console.error(`kept ${dir}`); else rmSync(dir, { recursive: true, force: true });
  }
}

/** Ghostty running `ttfp --record` for warm-up, span and a tail, then closing by itself. */
async function runTerminal(o, config, os, { bin }, dir) {
  const file = join(dir, 'app.json');
  const total = Math.ceil(o.warmupS + o.measuredS + 3);
  const cells = SIZES[o.size].terminal;
  const command = [bin, '--record', file, '--seconds', String(total), '--seed', o.seed, '--intensity', String(o.intensity),
    '--fps', o.fps, '--glyphs', o.glyphs, '--meter', 'off'];
  const launchedAt = Date.now();
  const term = os.launchTerminal({ command, cells, title: `ttfp-bench-${process.pid}`, ghostty: config.ghostty });
  const screen = o.screen ? os.startScreen({ dir, seconds: o.warmupS + o.measuredS + 5 }) : null;
  try {
    await sleep(3000);
    const windows = await os.windowsOf(term.pid);
    await sleep(launchedAt + o.warmupS * 1000 - Date.now());
    const span = await measure(o, os);
    const after = os.processes();
    if (o.shot && windows[0]) await os.screenshot(windows[0].id, o.shot);
    const power = await span.power;
    const ended = await Promise.race([term.exited.then(() => true), sleep((total + 15) * 1000 - (Date.now() - launchedAt)).then(() => false)]);
    if (!ended) { term.kill(); return { error: 'ttfp did not end by itself' }; }
    if (!existsSync(file)) return { error: 'ttfp wrote no record' };
    const rec = JSON.parse(readFileSync(file, 'utf8'));
    const app = terminalApp(rec, span.from, span.to);
    const appPid = descendants(span.before, term.pid).find((pid) => span.before.get(pid).name === 'ttfp' && span.before.get(pid).command.includes(file));
    const hostPids = descendants(span.before, term.pid).filter((pid) => pid !== appPid);
    const trace = screen ? await screen.stop() : null;
    return {
      span, after, power, windows, trace,
      app: app.app, appProblems: app.problems,
      cells: app.cells, glyphs: app.glyphs,
      expectedFps: app.expectedFps,
      appTimes: app.times,
      startupMs: app.firstFrameAt && Math.round(app.firstFrameAt - launchedAt),
      pids: { app: appPid ? [appPid] : [], host: hostPids, screen: [term.pid] },
      settings: app.start,
    };
  } finally {
    term.kill();
    screen?.kill();
  }
}

/** Our own Chrome on the built page, sized from the page, recording from the page's own loop. */
async function runWeb(o, config, os, { page: pageFile }, dir) {
  const server = await serve({ '/': readFileSync(pageFile, 'utf8'), '/blank': BLANK });
  const chrome = await launchChrome({ chrome: os.chrome(config), url: `${server.origin}/blank` });
  let screen = null;
  try {
    const view = await sizeWindow(chrome, SIZES[o.size].web);
    // `timing` gives GPU time per frame at every quality; Auto times the GPU anyway.
    const params = new URLSearchParams({ seed: o.seed, intensity: String(o.intensity), fps: o.fps, quality: o.quality, timing: '' });
    if (o.version === 'web3d') params.set('solver', '3d');
    const navAt = Date.now();
    await navigate(chrome, `${server.origin}/?${params}`);
    await chrome.page.eval(`new Promise((ok, fail) => { const t = performance.now(); (function f() {
      if (window.ttfp?.ready) ok(); else if (!document.getElementById('message')?.hidden) fail(new Error(document.getElementById('message').textContent));
      else if (performance.now() - t > 30000) fail(new Error('not ready in 30 s')); else setTimeout(f, 10); })(); })`);
    const readyAt = Date.now();
    screen = o.screen ? os.startScreen({ dir, seconds: o.warmupS + o.measuredS + 5 }) : null;
    const kinds = await chromeProcesses(chrome);
    const windows = await os.windowsOf(chrome.pid);
    const canvas = await chrome.page.eval('(() => { const c = document.querySelector("canvas"); return c && [c.width, c.height]; })()');
    await sleep(readyAt + o.warmupS * 1000 - Date.now());
    const hasRecord = await chrome.page.eval('typeof window.ttfp?.record === "function"');
    const timeOrigin = await chrome.page.eval('performance.timeOrigin');
    const span = await measure(o, os, hasRecord ? () => chrome.page.eval(`window.ttfp.record(${o.measuredS})`) : null);
    const after = os.processes();
    if (o.shot && windows[0]) await os.screenshot(windows[0].id, o.shot);
    const power = await span.power;
    const trace = screen ? await screen.stop() : null;
    const app = hasRecord ? webApp(span.result, timeOrigin) : { app: null, problems: ['the page has no ttfp.record()'] };
    return {
      span, after, power, windows, trace,
      app: app.app, appProblems: app.problems, gpuMs: app.gpuMs,
      viewportPx: app.viewport ?? [Math.round(view.w * view.dpr), Math.round(view.h * view.dpr)],
      canvasPx: app.canvas ?? canvas,
      expectedFps: o.fps === 'uncapped' ? Infinity : Number(o.fps),
      startupMs: readyAt - navAt,
      pids: { app: kinds.renderer, host: [...kinds.browser, ...kinds.gpu, ...kinds.other], screen: kinds.gpu },
      settings: app.settings ?? null,
    };
  } finally {
    screen?.kill();
    await chrome.close();
    server.close();
  }
}

/**
 * The measured span: CPU counters before and after, power through it, and the app's own
 * recording when it is one the harness starts. Returns {from, to, before, power, result}.
 */
async function measure(o, os, record) {
  const before = os.processes();
  const power = os.startPower(o.measuredS);
  const load = os.startLoad(o.measuredS);
  const from = Date.now();
  const result = record
    ? await Promise.race([record(), sleep((o.measuredS + 20) * 1000).then(() => { throw new Error('the page record did not end'); })])
    : await sleep(o.measuredS * 1000);
  const to = record ? from + o.measuredS * 1000 : Date.now();
  return { from, to, before, power: power.stop(), busyCores: await load.stop(), result };
}

function descendants(procs, root) {
  const out = [root];
  for (let i = 0; i < out.length; i++) for (const [pid, p] of procs) if (p.ppid === out[i] && !out.includes(pid)) out.push(pid);
  return out;
}

/** Percent of one core each group of pids used over the span, from the OS's own CPU time. */
function cpuPct(before, after, pids, seconds) {
  let s = 0;
  for (const pid of pids) if (before.has(pid) && after.has(pid)) s += after.get(pid).cpuS - before.get(pid).cpuS;
  return round((100 * s) / seconds, 1);
}

function assemble({ o, config, os, display, idle, commit, dirty, startedAt, run, problems }) {
  if (run.error) problems.push(run.error);
  const seconds = run.span ? (run.span.to - run.span.from) / 1000 : o.measuredS;
  const before = run.span?.before;
  const after = run.after;
  const mine = new Set([...(run.pids?.app ?? []), ...(run.pids?.host ?? [])]);
  const compositor = before ? os.compositorPids(after) : [];
  const harness = before ? [...new Set([...descendants(after, process.pid), ...os.observerPids(after)])] : [];
  for (const pid of [...compositor, ...harness]) mine.add(pid);
  const others = before ? [...after].filter(([pid]) => !mine.has(pid) && before.has(pid))
    .map(([pid, p]) => ({ pid, name: p.name, cpuPct: cpuPct(before, after, [pid], seconds) }))
    .filter((p) => p.cpuPct >= 2).sort((a, b) => b.cpuPct - a.cpuPct) : [];
  // Other load from the whole machine's busy time less ours, which also counts processes
  // that came and went inside the span; the list names the long-lived ones.
  const ours = before ? (cpuPct(before, after, [...mine], seconds) / 100) : 0;
  const busy = run.span?.busyCores;
  const otherCores = Math.max(others.reduce((a, p) => a + p.cpuPct, 0) / 100, busy !== null && busy !== undefined ? busy - ours : 0);
  if (otherCores > config.maxOtherCores) problems.push(`other processes used ${round(otherCores, 2)} cores, above ${config.maxOtherCores}`);
  for (const p of run.appProblems ?? []) problems.push(p);
  if (run.app && !run.app.frames) problems.push('the app finished no frame in the span');

  // The size, checked from the app itself.
  const terminal = o.version === 'terminal';
  const asked = SIZES[o.size][terminal ? 'terminal' : 'web'];
  const win = run.windows?.[0];
  const winPx = win && [Math.round(win.w * display.scale), Math.round(win.h * display.scale)];
  const fullscreen = asked === null;
  if (terminal && asked && run.cells && (run.cells[0] !== asked[0] || run.cells[1] !== asked[1])) problems.push(`the terminal has ${run.cells.join('x')} cells, not ${asked.join('x')}`);
  if (!terminal && asked && run.viewportPx && (run.viewportPx[0] !== asked[0] || run.viewportPx[1] !== asked[1])) problems.push(`the page is ${run.viewportPx.join('x')} device pixels, not ${asked.join('x')}`);
  if (fullscreen && winPx && (winPx[0] !== display.widthPx || winPx[1] !== display.heightPx)) problems.push(`the window is ${winPx.join('x')} pixels, not the full screen ${display.widthPx}x${display.heightPx}`);
  if (!win && run.span) problems.push('the window was not on screen');

  // The screen, judged against the cadence the app aimed for.
  let screen = { unavailable: 'not observed (--screen off)' };
  if (run.trace) {
    const seen = os.screenFrames(run.trace, run.pids.screen, run.span.from, run.span.to);
    if (seen.unavailable) screen = { unavailable: seen.unavailable };
    else {
      // A terminal may present its window again with nothing new in it; count only frames
      // that showed a new app frame (lib/match.mjs).
      const fresh = run.appTimes && newContent(run.appTimes, seen.times, 1000 / seen.refreshHz);
      if (fresh) seen.times = fresh.times;
      // The gaps from the span's start to the first frame and from the last to its end count
      // too, so a screen that froze at either edge shows as late frames.
      const edges = [run.span.from, ...seen.times, run.span.to];
      const intervals = edges.slice(1).map((t, i) => t - edges[i]);
      const expected = Math.min(run.expectedFps ?? seen.refreshHz, seen.refreshHz);
      screen = {
        source: `${os.name}:xctrace-display`,
        frames: seen.times.length,
        fps: round(seen.times.length / seconds, 2),
        intervalMs: spread(intervals),
        expectedFps: round(expected, 2),
        ...cadence(intervals, seen.refreshHz, expected),
        presentMode: seen.presentMode,
        ...(fresh && { matched: { repeats: fresh.duplicates, replaced: fresh.coalesced, lagMs: fresh.lagMs } }),
      };
      display.refreshHz = seen.refreshHz;
    }
  }
  const power = run.power ?? {};
  const env = os.environment();
  const thermal = power.thermal ?? [];
  const record = {
    schema: SCHEMA,
    machine: config.machine,
    os: `${os.name} ${process.platform === 'darwin' ? osVersion() : ''}`.trim(),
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
    mode: {
      fps: o.fps,
      quality: o.quality,
      solver: o.version === 'web3d' ? '3d' : o.version === 'web2d' ? '2d' : 'cpu',
      glyphs: terminal ? run.glyphs ?? o.glyphs : null,
      seed: o.seed,
      intensity: o.intensity,
      flags: [o.screen ? 'screen' : 'no-screen', ...(terminal ? [] : ['timing'])],
    },
    timing: { startedAt, warmupS: o.warmupS, measuredS: round(seconds, 3), startupMs: run.startupMs ?? null },
    app: run.app ?? null,
    screen,
    cost: {
      cpuPct: before ? {
        app: cpuPct(before, after, run.pids.app, seconds),
        host: cpuPct(before, after, run.pids.host, seconds),
        compositor: cpuPct(before, after, compositor, seconds),
        harness: cpuPct(before, after, harness, seconds),
      } : null,
      ...(run.gpuMs && { gpuMsPerFrame: run.gpuMs }),
      gpuBusyPct: round(power.gpuBusyPct, 1),
      memMB: after ? {
        app: round(sum(run.pids.app.map((pid) => after.get(pid)?.rssMB ?? 0)), 0),
        host: round(sum(run.pids.host.map((pid) => after.get(pid)?.rssMB ?? 0)), 0),
      } : null,
      powerW: power.powerW !== undefined ? {
        total: round(power.powerW, 2),
        idle: round(idle.powerW, 2),
        // An idle sample taken under other load is no baseline.
        aboveIdle: idle.powerW !== undefined && idle.otherCores <= config.maxOtherCores ? round(power.powerW - idle.powerW, 2) : null,
        source: 'powermetrics combined (CPU+GPU+ANE)',
      } : null,
    },
    env: {
      refreshHz: display.refreshHz,
      scale: display.scale,
      displayPx: [display.widthPx, display.heightPx],
      load1: env.load1,
      powerMode: env.powerMode,
      thermal,
      throttled: thermal.some((t) => t !== 'Nominal'),
      ...(power.clusters && { cpuClusters: power.clusters }),
      cores: cpus().length,
      otherCores: round(otherCores, 2),
      otherProcesses: others.slice(0, 8),
    },
    valid: problems.length === 0,
    invalidReasons: problems,
  };
  if (power.error) record.env.powerError = power.error;
  return record;
}

const sum = (xs) => xs.reduce((a, b) => a + b, 0);
function osVersion() {
  try { return readFileSync('/System/Library/CoreServices/SystemVersion.plist', 'utf8').match(/ProductVersion<\/key>\s*<string>([^<]+)/)[1]; } catch { return ''; }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const config = loadConfig();
  if (process.argv[2] === '--idle-only') {
    holdSlot(config);
    console.log(JSON.stringify(await idlePower(await adapter(), config)));
    process.exit(0);
  }
  const o = options(process.argv.slice(2));
  holdSlot(config);
  const record = await runCase(o, config, await adapter());
  const json = JSON.stringify(record, null, 2);
  if (o.out) writeFileSync(o.out, json + '\n');
  console.log(json);
}
