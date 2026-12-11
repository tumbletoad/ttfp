// The Windows adapter (see interface.mjs): launch the windows, observe the screen, read the
// costs. Win32 calls go to a native helper (windows.cs) over a named pipe, synchronously,
// because the interface reads processes and the display without awaiting.
//
// local/bench.json on Windows also names:
//   windowsTerminal  a portable Windows Terminal (the unpackaged release with a `.portable`
//                    file), so the benchmark's window shares no process or settings with the
//                    user's own Terminal
//   presentMon       PresentMon's console build, the screen observer
//   appData          a scratch folder that ttfp sees as %APPDATA%, so it keeps no settings of
//                    the user's

import { execFileSync, spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync, writeSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../lib/config.mjs';
import { mean, round } from '../lib/stats.mjs';

export const name = 'windows';

const HERE = dirname(fileURLToPath(import.meta.url));
const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// ---------------------------------------------------------------- the native helper

let helper = null;

/** Asks windows.cs, started on first use; it lives until this process exits and closes its stdin. */
function ask(...request) {
  if (!helper) {
    const pipe = `ttfp-bench-${process.pid}`;
    const child = spawn('pwsh', ['-NoProfile', '-NonInteractive', '-File', join(HERE, 'windows.ps1'), pipe], {
      stdio: ['pipe', 'ignore', 'inherit'],
      windowsHide: true,
    });
    child.unref();
    child.stdin.unref?.();
    helper = { path: `\\\\.\\pipe\\${pipe}`, child };
  }
  let fd;
  // The first request waits for PowerShell to compile the helper, about a second.
  for (let i = 0; fd === undefined; i++) {
    try {
      fd = openSync(helper.path, 'r+');
    } catch (e) {
      if (i > 10000 || helper.child.exitCode !== null) throw new Error(`the Windows helper is not answering: ${e.message}`);
      wait(2);
    }
  }
  try {
    writeSync(fd, request.join(' ') + '\n');
    const chunks = [];
    const buf = Buffer.alloc(1 << 20);
    for (;;) {
      let n = 0;
      try {
        n = readSync(fd, buf);
      } catch (e) {
        if (e.code !== 'EOF') throw e;
      }
      if (!n) break;
      chunks.push(Buffer.from(buf.subarray(0, n)));
      if (buf[n - 1] === 10) break;
    }
    const reply = JSON.parse(Buffer.concat(chunks).toString());
    if (!reply.ok) throw new Error(`Windows helper, ${request[0]}: ${reply.error}`);
    return reply.result;
  } finally {
    closeSync(fd);
  }
}

/** Wall-clock ms of a QPC reading, from a pair read together. */
function clocks() {
  const c = ask('clock');
  return { qpc: (q) => c.unixMs + ((q - c.qpc) * 1000) / c.qpcHz };
}

// ---------------------------------------------------------------- display and session

function primary() {
  const d = ask('display').find((x) => x.primary);
  if (!d) throw new Error('no primary display');
  return d;
}

/**
 * The primary display: the one the harness opens its windows on, at (0, 0). The refresh rate
 * is DWM's composition rate (a ratio, as 59.94), else the mode's whole number.
 */
export function display() {
  const d = primary();
  return { widthPx: d.w, heightPx: d.h, scale: d.dpi / 96, refreshHz: d.dwmHz ? round(d.dwmHz, 3) : d.hz || null };
}

/**
 * The helper holds ES_DISPLAY_REQUIRED while it lives, which keeps the display on but does
 * not stop a screen saver. awake() is false while the session is locked or a screen saver
 * runs.
 */
export function keepAwake() {
  ask('ping');
  return {
    awake: () => {
      const e = ask('env');
      return !e.locked && !e.screenSaver;
    },
    stop: () => {},
  };
}

// ---------------------------------------------------------------- Windows Terminal

const PROFILE = '{5f1a6c3e-7b0d-4a8e-9a43-0c3f2b1d7e11}';

/**
 * Settings of the portable Terminal: Terminal's defaults (font, padding, colours) except a
 * profile that runs `command` and closes with it, a new window per launch at the primary's
 * origin, the asked size, and the scratch APPDATA passed on to ttfp. The command goes in the
 * profile, not on Terminal's command line, whose parser splits arguments at commas and
 * brackets.
 */
function terminalSettings({ command, cells, title, appData }) {
  return {
    $schema: 'https://aka.ms/terminal-profiles-schema',
    defaultProfile: PROFILE,
    windowingBehavior: 'useNew',
    launchMode: cells ? 'default' : 'fullscreen',
    initialCols: cells?.[0] ?? 120,
    initialRows: cells?.[1] ?? 40,
    initialPosition: '0,0',
    confirmCloseAllTabs: false,
    startOnUserLogin: false,
    profiles: {
      defaults: {},
      list: [{
        guid: PROFILE,
        name: 'ttfp-bench',
        commandline: command.map(quote).join(' '),
        tabTitle: title,
        suppressApplicationTitle: true,
        closeOnExit: 'always',
        bellStyle: 'none',
        // Keep this process's environment, with the scratch APPDATA, rather than reload
        // the user's from the registry.
        'compatibility.reloadEnvironmentVariables': false,
        environment: { APPDATA: appData },
      }],
    },
    schemes: [],
    actions: [],
  };
}

function terminalPaths() {
  const c = loadConfig();
  const wt = c.windowsTerminal;
  if (!wt || !existsSync(join(wt, '.portable'))) throw new Error(`local/bench.json: "windowsTerminal" must be a portable Windows Terminal (a folder with WindowsTerminal.exe and .portable), not ${wt}`);
  if (!c.appData) throw new Error('local/bench.json has no "appData", the scratch folder ttfp sees as %APPDATA%');
  return { wt, appData: c.appData };
}

/** Starts the portable Windows Terminal running `command` at `cells`, or full screen for null. */
export function launchTerminal({ command, cells, title }) {
  const { wt, appData } = terminalPaths();
  mkdirSync(join(wt, 'settings'), { recursive: true });
  mkdirSync(appData, { recursive: true });
  writeFileSync(join(wt, 'settings', 'settings.json'), JSON.stringify(terminalSettings({ command, cells, title, appData }), null, 2));
  const child = spawn(join(wt, 'WindowsTerminal.exe'), ['-w', 'new'], {
    env: { ...process.env, APPDATA: appData },
    stdio: 'ignore',
    detached: true,
  });
  const exited = new Promise((r) => child.on('exit', r));
  return { pid: child.pid, exited, kill: () => closeTree(child.pid) };
}

/** One argument as CreateProcess's parser reads it back (the MSVC rules). */
function quote(arg) {
  if (arg && !/[\s"]/.test(arg)) return arg;
  return '"' + arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
}

/** Asks the windows of `pid` to close, then ends what is left of its process tree. */
function closeTree(pid) {
  const alive = () => ask('procs').procs.some((p) => p.pid === pid);
  if (!alive()) return;
  for (const w of ask('windows', pid)) ask('close', w.id);
  for (let i = 0; i < 40 && alive(); i++) wait(50);
  if (alive()) {
    try {
      execFileSync('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore' });
    } catch {}
  }
}

// ---------------------------------------------------------------- Chrome

export function chrome(config) {
  return { path: config.chrome ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', flags: [] };
}

// ---------------------------------------------------------------- windows on screen

const seen = new Map();

/**
 * The windows of `pid` on screen, largest first, in pixels (points equal pixels at 96 DPI),
 * the title bar included and the invisible resize borders left out. The largest is brought
 * to the front and asked for the focus; `foreground` says whether its app has it, and
 * `covered` lists the parts other processes' visible windows still hide, such as the
 * taskbar over a full-screen window that does not have the focus.
 */
export async function windowsOf(pid) {
  const list = ask('windows', pid).filter((w) => w.w > 0 && w.h > 0 && w.cls !== 'PseudoConsoleWindow').sort((a, b) => b.w * b.h - a.w * a.h);
  if (list[0]) {
    const top = ask('top', list[0].id);
    list[0].covered = top.covered.map(({ owner, cls, x, y, w, h }) => ({ owner: `${owner} (${cls})`, x, y, w, h }));
    list[0].foreground = top.foreground;
  }
  for (const w of list) seen.set(w.id, w);
  return list.map(({ id, x, y, w, h, covered, foreground }) => ({ id, x, y, w, h, ...(covered && { covered, foreground }) }));
}

/** A PNG of the window: the screen's pixels where it is, as it is on top. */
export async function screenshot(windowId, file) {
  const w = seen.get(windowId);
  if (!w) throw new Error(`window ${windowId} was not seen by windowsOf`);
  ask('shot', w.x, w.y, w.w, w.h, file);
}

// ---------------------------------------------------------------- CPU and memory

/** Every process: CPU seconds from the kernel's accounting, private resident MB, parent, name, command. */
export function processes() {
  const out = new Map();
  for (const p of ask('procs').procs) {
    if (p.pid === 0) continue;
    out.set(p.pid, {
      ppid: p.ppid,
      cpuS: p.cpu100ns / 1e7,
      rssMB: p.privateWs / 2 ** 20,
      name: p.name,
      command: p.cmd ?? '',
    });
  }
  return out;
}

/** Each pid's start time (100 ns since 1601) and whether every thread of it is suspended, or null. */
export function identify(pids) {
  const now = new Map(ask('procs').procs.map((p) => [p.pid, p]));
  return Object.fromEntries(pids.map((pid) => {
    const p = now.get(pid);
    return [pid, p ? { start: p.start, stopped: p.stopped } : null];
  }));
}

/**
 * The app under the terminal: the process in its tree whose executable is command[0]'s file
 * and whose command line names the record file (command[2]). Windows Terminal runs it under
 * OpenConsole, with the command line as the profile gave it.
 */
export function appPid(procs, terminalPid, command) {
  const tree = [terminalPid];
  for (let i = 0; i < tree.length; i++) for (const [pid, p] of procs) if (p.ppid === tree[i] && !tree.includes(pid)) tree.push(pid);
  const exe = basename(command[0]).toLowerCase();
  return tree.find((pid) => procs.get(pid)?.name.toLowerCase() === exe && procs.get(pid).command.includes(command[2])) ?? null;
}

/** Suspends every thread of `pid`, as the `pause` list asks; resume() undoes it. */
export function pause(pid) {
  ask('suspend', pid);
}

export function resume(pid) {
  ask('resume', pid);
}

export function killTree(pid) {
  execFileSync('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore' });
}

/** PresentMon is a child of the harness, and its ETW session runs in the kernel: no helper outside. */
export function observerPids() {
  return [];
}

export function compositorPids(procs) {
  return [...procs].filter(([, p]) => p.name.toLowerCase() === 'dwm.exe').map(([pid]) => pid);
}

/** Windows has no load average: load1 is null, and startLoad measures the span. */
export function environment() {
  const e = ask('env');
  return { load1: null, powerMode: e.powerPlan ?? 'unknown', hags: e.hags };
}

/** The whole machine's busy CPU over the span, in cores, from GetSystemTimes. */
export function startLoad() {
  const a = ask('load');
  return {
    async stop() {
      const b = ask('load');
      return b.total > a.total ? ((b.busy - a.busy) / (b.total - a.total)) * b.cores : null;
    },
  };
}

// ---------------------------------------------------------------- power and the GPU

// NVML's clock event reasons that mean a cap: power, thermal, or the board slowing itself.
const CAPS = { 0x4: 'gpu-power-cap', 0x8: 'gpu-hw-slowdown', 0x20: 'gpu-sw-thermal', 0x40: 'gpu-hw-thermal', 0x80: 'gpu-power-brake' };

/**
 * Power over the span from two energy counters: the processor package from the Energy Meter
 * (RAPL) and the graphics board from NVML. The card's load, temperature, fan and clock
 * reasons are sampled once a second. `thermal` is ['Nominal'] or the caps the card hit.
 */
export function startPower() {
  const first = ask('power');
  const samples = [first];
  const timer = setInterval(() => {
    try {
      samples.push(ask('power'));
    } catch {}
  }, 1000);
  return {
    async stop() {
      clearInterval(timer);
      const last = ask('power');
      samples.push(last);
      const seconds = (last.qpc - first.qpc) / 1e7;
      const pkg = first.package && last.package && last.package.ms > first.package.ms
        ? ((last.package.pWh - first.package.pWh) * 3.6e-9) / ((last.package.ms - first.package.ms) / 1000)
        : null;
      const board = first.gpuEnergyMJ != null && last.gpuEnergyMJ != null ? (last.gpuEnergyMJ - first.gpuEnergyMJ) / 1000 / seconds : null;
      if (pkg === null && board === null) return { error: 'neither the Energy Meter nor NVML gave a reading', source: 'Energy Meter RAPL package + NVML board energy' };
      const caps = new Set();
      for (const s of samples) for (const [bit, label] of Object.entries(CAPS)) if (s.gpuReasons & Number(bit)) caps.add(label);
      const temps = samples.map((s) => s.gpuTempC).filter((v) => v != null);
      const fans = samples.map((s) => s.gpuFanPct).filter((v) => v != null);
      const util = samples.slice(1, -1).map((s) => s.gpuUtilPct).filter((v) => v != null);
      return {
        powerW: (pkg ?? 0) + (board ?? 0),
        cpuPackageW: round(pkg, 2),
        gpuBoardW: round(board, 2),
        source: [pkg !== null && 'Energy Meter RAPL package', board !== null && 'NVML board energy'].filter(Boolean).join(' + '),
        gpuBusyPct: util.length ? mean(util) : null,
        gpuTempC: temps.length ? Math.max(...temps) : null,
        gpuFanPct: fans.length ? [Math.min(...fans), Math.max(...fans)] : null,
        thermal: caps.size ? [...caps] : ['Nominal'],
        samples: samples.length,
      };
    },
  };
}

// ---------------------------------------------------------------- the screen observer (D4)

/**
 * PresentMon over every process for `seconds`. It needs membership of Performance Log Users
 * or an elevated session; without either the session is refused, and the trace says so.
 */
export function startScreen({ dir, seconds }) {
  const exe = loadConfig().presentMon;
  const toWall = clocks();
  const csv = join(dir, 'presentmon.csv');
  let pm = null;
  let log = '';
  if (exe && existsSync(exe)) {
    pm = spawn(exe, ['--output_file', csv, '--qpc_time', '--no_console_stats', '--session_name', `ttfp_bench_${process.pid}`, '--stop_existing_session', '--timed', String(Math.ceil(seconds)), '--terminate_after_timed'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    pm.stdout.on('data', (d) => (log += d));
    pm.stderr.on('data', (d) => (log += d));
  }
  const done = pm ? new Promise((r) => pm.on('exit', r)) : Promise.resolve(null);
  return {
    pid: pm?.pid,
    kill: () => pm?.exitCode === null && pm.kill(),
    async stop() {
      if (!pm) return { unavailable: `PresentMon not found at ${exe} (local/bench.json "presentMon")` };
      const code = await Promise.race([done, new Promise((r) => setTimeout(() => r('timeout'), (seconds + 20) * 1000))]);
      if (code === 'timeout') {
        pm.kill();
        return { unavailable: 'PresentMon did not end after its timed span' };
      }
      if (code !== 0 || !existsSync(csv)) {
        const why = /error: (.*)/.exec(log)?.[1] ?? log.trim().split('\n').pop();
        return { unavailable: `PresentMon exit ${code}: ${why}${/access denied/.test(log) ? ' (needs membership of Performance Log Users, then a new sign-in)' : ''}` };
      }
      return { toWall, rows: parseCsv(readFileSync(csv, 'utf8')) };
    },
  };
}

function parseCsv(text) {
  const [head, ...lines] = text.trim().split(/\r?\n/);
  const keys = head.split(',');
  return lines.map((l) => Object.fromEntries(l.split(',').map((v, i) => [keys[i], v])));
}

/**
 * When a present reached the display, in QPC ticks plus ms, from either of PresentMon's CSV
 * layouts: v1 (TimeInQPC + MsUntilDisplayed) or v2 (CPUStartQPC + DisplayLatency). NA: not shown.
 */
function displayedAt(r) {
  const [start, after] = 'TimeInQPC' in r ? [r.TimeInQPC, r.MsUntilDisplayed] : [r.CPUStartQPC, r.DisplayLatency];
  return after === undefined || after === 'NA' ? null : [Number(start), Number(after)];
}

/**
 * Every present of the window that `pids` draw that reached the display, from PresentMon.
 * The window is one swap chain; presents of a second one with frames in the span make it
 * unavailable, as they cannot be told apart from the window's own.
 */
export function screenFrames(trace, pids, from, to) {
  if (trace.unavailable) return { unavailable: trace.unavailable };
  const mine = trace.rows.filter((r) => pids.includes(Number(r.ProcessID)));
  if (!mine.length) return { unavailable: `PresentMon saw no present from processes ${pids.join(', ')}` };
  if (!('TimeInQPC' in mine[0]) && !('CPUStartQPC' in mine[0])) return { unavailable: `PresentMon's CSV has no QPC time: ${Object.keys(mine[0]).join(',')}` };
  const shown = (r) => { const d = displayedAt(r); return d && trace.toWall.qpc(d[0]) + d[1]; };
  let first = Infinity, last = -Infinity;
  for (const r of trace.rows) { const t = shown(r); if (t) { first = Math.min(first, t); last = Math.max(last, t); } }
  if (first > from || last < to) return { unavailable: 'PresentMon\'s trace does not cover the span' };
  const chains = new Map();
  for (const r of mine) {
    const t = shown(r);
    if (t) (chains.get(r.SwapChainAddress) ?? chains.set(r.SwapChainAddress, []).get(r.SwapChainAddress)).push({ t, mode: r.PresentMode ?? '' });
  }
  const active = [...chains].filter(([, ps]) => ps.some((p) => p.t >= from && p.t <= to));
  if (active.length !== 1) return { unavailable: `processes ${pids.join(', ')} presented to ${active.length} swap chains in the span, not one` };
  const presents = active[0][1];
  const direct = presents.filter((p) => /Independent Flip|Hardware/.test(p.mode)).length;
  return {
    source: 'windows:presentmon',
    all: presents.map((p) => p.t).sort((a, b) => a - b),
    refreshHz: primary().hz,
    presentMode: direct === 0 ? 'composited' : direct === presents.length ? 'direct' : 'mixed',
  };
}
