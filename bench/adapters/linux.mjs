// The Linux adapter (see interface.mjs), for a GNOME session on Wayland: launch the windows,
// observe the screen, read the costs, all as a normal user.
//
// On Wayland no client sees another's windows, and GNOME refuses its window list to all but
// its own portals. So each window the run opens reports itself. Its size and state come from
// the app: Ghostty's accessibility tree (AT-SPI), Chrome's DevTools. Its presents come, when
// the screen is observed, from libwayland's protocol log (WAYLAND_DEBUG=client) that the app
// writes to its stderr: every present the compositor reported for the window's surface
// (wp_presentation feedback). The log costs the app's own process, so a run that does not
// observe the screen starts the app without it.

import { execFileSync, spawn } from 'node:child_process';
import { closeSync, existsSync, fstatSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from '../lib/cdp.mjs';
import { loadConfig } from '../lib/config.mjs';
import { ownDir } from '../lib/slot.mjs';
import { mean, median, round } from '../lib/stats.mjs';

export const name = 'linux';

const HERE = dirname(fileURLToPath(import.meta.url));
// Each call is bounded, so a tool that hangs fails the run instead of holding the slot;
// SIGKILL, as a stopped tool ignores SIGTERM.
const sh = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000, killSignal: 'SIGKILL' });
const read = (file) => { try { return readFileSync(file, 'utf8').trim(); } catch { return null; } };

/** `root` and every descendant in `procs`. */
function treeOf(procs, root) {
  const out = [root];
  for (let i = 0; i < out.length; i++) for (const [p, x] of procs) if (x.ppid === out[i] && !out.includes(p)) out.push(p);
  return out;
}

/**
 * The graphical session's variables, taken from the user manager the first time a graphical
 * step needs them: a shell over SSH lacks them.
 */
let joined = false;
function session() {
  if (joined || process.env.WAYLAND_DISPLAY) return;
  for (const line of sh('systemctl', ['--user', 'show-environment']).split('\n')) {
    const m = line.match(/^(WAYLAND_DISPLAY|DISPLAY|XAUTHORITY|DBUS_SESSION_BUS_ADDRESS|XDG_SESSION_TYPE|XDG_CURRENT_DESKTOP)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
  joined = true;
}

const helper = (...args) => { session(); return sh('python3', [join(HERE, 'linux.py'), ...args]); };
const gdbus = (dest, path, method, ...args) => { session(); return sh('gdbus', ['call', '--session', '--dest', dest, '--object-path', path, '--method', method, ...args]); };

// ---------------------------------------------------------------- display and session

export function display() {
  const d = JSON.parse(helper('display'));
  return { widthPx: d.widthPx, heightPx: d.heightPx, scale: d.scale, refreshHz: round(d.refreshHz, 3) };
}

/**
 * Holds GNOME's idle and suspend inhibitor until this process exits. awake() is false while
 * the screen shield (blank or lock) is up or Mutter has the display powered down.
 */
export function keepAwake() {
  session();
  const hold = spawn('gnome-session-inhibit', ['--app-id', 'ttfp-bench', '--reason', 'benchmark run', '--inhibit', 'idle:suspend',
    'tail', `--pid=${process.pid}`, '-f', '/dev/null'], { stdio: 'ignore' });
  return {
    awake: () => /\(false,\)/.test(gdbus('org.gnome.ScreenSaver', '/org/gnome/ScreenSaver', 'org.gnome.ScreenSaver.GetActive'))
      && /<0>/.test(gdbus('org.gnome.Mutter.DisplayConfig', '/org/gnome/Mutter/DisplayConfig', 'org.freedesktop.DBus.Properties.Get', 'org.gnome.Mutter.DisplayConfig', 'PowerSaveMode')),
    stop: () => hold.kill(),
  };
}

/**
 * The window alone: Chrome's page, from Chrome itself, without the window's title bar. A
 * Wayland client cannot learn where its window is or what is above it, and the monitor's
 * picture would hold the rest of the desktop, so a terminal window has no picture.
 */
export async function screenshot(windowId, file) {
  const [pid, n] = windowId.split('.').map(Number);
  if (debuggingPort(pid)) return pageShot(pid, n, file);
  process.stderr.write('no screenshot: Wayland gives no picture of a terminal window alone\n');
}

// ---------------------------------------------------------------- launching, with the protocol log

let logs = null;

/** The folder the launched apps write their protocol logs to, one `<pid>.log` each, gone when this process ends. */
function logDir() {
  if (!logs) {
    logs = mkdtempSync(join(tmpdir(), 'ttfp-bench-wayland-'));
    ownDir(logs);
    process.on('exit', () => rmSync(logs, { recursive: true, force: true }));
  }
  return logs;
}

/**
 * [path, args] that start `bin args`, with the protocol log if `screen` and surely without it
 * otherwise, even if this process has WAYLAND_DEBUG set; `exec` keeps the pid the app's.
 */
function logged(bin, args, screen) {
  if (!screen) return ['/usr/bin/env', ['-u', 'WAYLAND_DEBUG', bin, ...args]];
  return ['/bin/sh', ['-c', `export WAYLAND_DEBUG=client; exec "$@" 2>>'${logDir()}'/$$.log`, basename(bin), bin, ...args]];
}

/**
 * Ghostty running `command` at `cells`, or full screen, with its defaults rather than the
 * user's configuration. Without decorations, because Ghostty's docs say GTK sizes the grid
 * right only then: with them, 120x40 asked gave 118x37.
 */
export function launchTerminal({ command, cells, title, ghostty = 'ghostty', screen = true }) {
  session();
  const size = cells ? ['--window-decoration=none', `--window-width=${cells[0]}`, `--window-height=${cells[1]}`] : ['--fullscreen=true'];
  const [bin, args] = logged(ghostty, [
    '--config-default-files=false',
    '--gtk-single-instance=false',
    ...size,
    `--title=${title}`,
    '--quit-after-last-window-closed=true',
    '--confirm-close-surface=false',
    '--resize-overlay=never',
    '-e', ...command,
  ], screen);
  const child = spawn(bin, args, { stdio: 'ignore', detached: true });
  return { pid: child.pid, exited: new Promise((r) => child.on('exit', r)), kill: () => child.kill() };
}

/** Chrome on Wayland; WebGPU on this platform's AMD driver needs Vulkan. */
export function chrome(config, { screen = true } = {}) {
  session();
  const [path, flags] = logged(config.chrome ?? '/usr/bin/google-chrome', ['--ozone-platform=wayland', '--enable-features=Vulkan'], screen);
  return { path, flags };
}

// ---------------------------------------------------------------- the protocol log

const LINE = /^\[(\d\d):(\d\d):(\d\d)\.(\d+)\] (?:\{[^}]*\} )?( -> )?(?:discarded )?(\w+)[#@](\d+)\.(\w+)\((.*)\)\s*$/;
const id = (arg) => Number(arg.match(/[#@](\d+)$/)?.[1]);

/**
 * Reads a growing protocol log as it is written. libwayland stamps each line with the UTC
 * time of day; a present's time is the compositor's own, on the clock it names (1 is
 * CLOCK_MONOTONIC, which process.hrtime reads too).
 */
export function parseLog(file) {
  const s = {
    clockId: null, firstAt: null, lastAt: null,
    surfaceOf: new Map(), // xdg_surface -> wl_surface
    toplevels: new Map(), // live xdg_toplevel -> window
    windows: [], // every window: {n, surface, from, to}
    feedback: new Map(), // wp_presentation_feedback -> wl_surface
    presents: [], // {t, surface, refreshNs, flags}
    discarded: 0,
  };
  let offset = 0, rest = '';
  const wall = (h, m, sec, frac) => {
    const now = Date.now();
    const day = now - (now % 86400000);
    const t = day + ((Number(h) * 60 + Number(m)) * 60 + Number(sec)) * 1000 + Number(`0.${frac}`) * 1000;
    return t - now > 43200000 ? t - 86400000 : t;
  };
  function line(text) {
    const m = LINE.exec(text);
    if (!m) return;
    const at = wall(m[1], m[2], m[3], m[4]);
    s.firstAt ??= at;
    s.lastAt = at;
    const [request, iface, obj, msg, raw] = [!!m[5], m[6], Number(m[7]), m[8], m[9]];
    const args = raw.split(', ');
    if (request) {
      if (iface === 'xdg_wm_base' && msg === 'get_xdg_surface') s.surfaceOf.set(id(args[0]), id(args[1]));
      else if (iface === 'xdg_surface' && msg === 'get_toplevel') {
        const w = { n: s.windows.length + 1, surface: s.surfaceOf.get(obj), from: at, to: null };
        s.windows.push(w);
        s.toplevels.set(id(args[0]), w);
      } else if (iface === 'xdg_toplevel' && msg === 'destroy') {
        const w = s.toplevels.get(obj);
        if (w) w.to = at;
        s.toplevels.delete(obj);
      } else if (iface === 'wp_presentation' && msg === 'feedback') s.feedback.set(id(args[1]), id(args[0]));
      return;
    }
    if (iface === 'wp_presentation' && msg === 'clock_id') s.clockId = Number(args[0]);
    else if (iface === 'wp_presentation_feedback' && msg === 'presented') {
      const [hi, lo, nsec, refresh, , , flags] = args.map(Number);
      s.presents.push({ mono: (hi * 2 ** 32 + lo) * 1000 + nsec / 1e6, surface: s.feedback.get(obj), refreshNs: refresh, flags });
      s.feedback.delete(obj);
    } else if (iface === 'wp_presentation_feedback' && msg === 'discarded') {
      s.discarded++;
      s.feedback.delete(obj);
    }
  }
  return {
    state: s,
    update() {
      if (!existsSync(file)) return s;
      const fd = openSync(file, 'r');
      try {
        const size = fstatSync(fd).size;
        const buf = Buffer.alloc(Math.max(0, size - offset));
        const n = buf.length ? readSync(fd, buf, 0, buf.length, offset) : 0;
        offset += n;
        const lines = (rest + buf.subarray(0, n).toString('utf8')).split('\n');
        rest = lines.pop();
        for (const l of lines) line(l);
      } finally {
        closeSync(fd);
      }
      return s;
    },
  };
}

const parsers = new Map();
function logOf(pid) {
  const file = logs && join(logs, `${pid}.log`);
  if (!file || !existsSync(file)) return null;
  if (!parsers.has(pid)) parsers.set(pid, parseLog(file));
  return parsers.get(pid).update();
}

// ---------------------------------------------------------------- windows, as the apps report them

/**
 * The DevTools port of the Chrome that `pid` is, from its profile; null for any other process.
 * Chrome rewrites its command line as one line, so the arguments are found in that line.
 */
function debuggingPort(pid) {
  const line = (read(`/proc/${pid}/cmdline`) ?? '').replaceAll('\0', ' ');
  const profile = line.match(/--user-data-dir=(\S+)/)?.[1];
  if (!profile || !/--remote-debugging-port=0\b/.test(line)) return null;
  return Number(read(join(profile, 'DevToolsActivePort'))?.split('\n')[0]) || null;
}

const browsers = new Map(); // pid -> {cdp, sessions: Map(targetId -> sessionId)}
async function browser(pid) {
  if (!browsers.has(pid)) browsers.set(pid, connect(debuggingPort(pid)).then((cdp) => ({ cdp, sessions: new Map() })));
  return browsers.get(pid);
}

/** Each page target's window, from Chrome: [{windowId, targetId, bounds}]. */
async function chromeWindows(pid) {
  const { cdp } = await browser(pid);
  const { targetInfos } = await cdp.send('Target.getTargets');
  const out = new Map();
  for (const t of targetInfos.filter((x) => x.type === 'page')) {
    const { windowId, bounds } = await cdp.send('Browser.getWindowForTarget', { targetId: t.targetId });
    if (!out.has(windowId)) out.set(windowId, { windowId, targetId: t.targetId, bounds });
  }
  return [...out.values()];
}

/** Runs `expression` in the page `targetId`, attached once, without enabling any domain. */
async function inPage(pid, targetId, method, params) {
  const b = await browser(pid);
  if (!b.sessions.has(targetId)) b.sessions.set(targetId, (await b.cdp.send('Target.attachToTarget', { targetId, flatten: true })).sessionId);
  return b.cdp.send(method, params, b.sessions.get(targetId));
}

async function pageShot(pid, windowId, file) {
  const win = (await chromeWindows(pid)).find((w) => w.windowId === windowId);
  if (!win) return void process.stderr.write(`no screenshot: Chrome has no window ${windowId}\n`);
  const { data } = await inPage(pid, win.targetId, 'Page.captureScreenshot', { format: 'png' });
  writeFileSync(file, Buffer.from(data, 'base64'));
}

let a11y = null;
/** The AT-SPI helper, started once: it answers each line of pids with those processes' windows. */
function accessible(pids) {
  if (!a11y) {
    session();
    const child = spawn('python3', [join(HERE, 'linux.py'), 'windows'], { stdio: ['pipe', 'pipe', 'ignore'] });
    a11y = { child, waiting: [], rest: '' };
    child.stdout.on('data', (d) => {
      const lines = (a11y.rest + d).split('\n');
      a11y.rest = lines.pop();
      for (const l of lines) a11y.waiting.shift()?.(JSON.parse(l));
      if (!a11y.waiting.length) { child.unref(); child.stdin.unref(); child.stdout.unref(); }
    });
    child.on('exit', () => { for (const r of a11y.waiting) r([]); a11y = null; });
  }
  const { child } = a11y;
  child.ref(); child.stdin.ref(); child.stdout.ref();
  // A helper alive but silent for 10 s is ended; the run fails instead of waiting.
  return new Promise((ok, fail) => {
    const timer = setTimeout(() => { fail(new Error('the AT-SPI helper did not answer in 10 s')); child.kill('SIGKILL'); }, 10_000);
    a11y.waiting.push((v) => { clearTimeout(timer); ok(v); });
    child.stdin.write(pids.join(' ') + '\n');
  });
}

/**
 * The windows of `pid` open now, largest first, in logical pixels (points), the title bar
 * included, as the app itself reports them: Chrome through its DevTools (its outer size,
 * which on Wayland includes the shadow it draws), any other app through its accessibility tree. A Wayland client knows neither where its window is nor what
 * covers it, so x and y are 0 and `covered` is left out; a minimized or hidden one is not listed.
 */
export async function windowsOf(pid) {
  if (debuggingPort(pid)) {
    const out = [];
    for (const w of await chromeWindows(pid)) {
      if (w.bounds.windowState === 'minimized') continue;
      const { result } = await inPage(pid, w.targetId, 'Runtime.evaluate', { expression: '[document.visibilityState, document.hasFocus()]', returnByValue: true });
      const [visibility, focus] = result.value;
      if (visibility === 'visible') out.push({ id: `${pid}.${w.windowId}`, x: 0, y: 0, w: w.bounds.width, h: w.bounds.height, foreground: focus });
    }
    return out.sort((a, b) => b.w * b.h - a.w * a.h);
  }
  return (await accessible(treeOf(processes(), pid))).filter((w) => w.showing)
    .map((w) => ({ id: `${pid}.${w.pid}-${w.n}`, x: 0, y: 0, w: w.w, h: w.h, foreground: w.active }))
    .sort((a, b) => b.w * b.h - a.w * a.h);
}

// ---------------------------------------------------------------- the screen observer (D4)

/** Wall-clock ms minus CLOCK_MONOTONIC ms. */
const monoToWall = () => performance.timeOrigin + performance.now() - Number(process.hrtime.bigint()) / 1e6;

/**
 * The protocol logs the launched apps write all along; stop() reads them to the end. Each
 * log keeps the pids its app had started by then, so the core's pids (Chrome's GPU process)
 * find the log of the process that speaks Wayland (Chrome's browser process).
 */
export function startScreen() {
  return {
    pid: undefined,
    kill() {},
    async stop() {
      if (!logs) return { unavailable: 'no app ran with its protocol log' };
      const procs = processes();
      const stoppedAt = Date.now();
      const offset = monoToWall();
      const out = [];
      for (const f of logs ? readdirSync(logs) : []) {
        const pid = Number(f.replace(/\.log$/, ''));
        const s = logOf(pid);
        if (!s) continue;
        out.push({
          pid, tree: treeOf(procs, pid), alive: procs.has(pid), clockId: s.clockId, firstAt: s.firstAt, lastAt: s.lastAt, discarded: s.discarded,
          windows: s.windows.map((w) => ({ n: w.n, surface: w.surface, from: w.from, to: w.to })),
          presents: s.presents.map((p) => ({ t: p.mono + offset, surface: p.surface, refreshNs: p.refreshNs, flags: p.flags })),
        });
      }
      return { logs: out, stoppedAt };
    },
  };
}

const ZERO_COPY = 0x8;

/**
 * Every present of the measured window, from the log of the app that drew it: the
 * compositor's wp_presentation feedback for the window's surface. The log must cover the
 * span [from, to), the window must be the only one the app had open in it, and no other
 * surface of the app may have been presented in it, or the presents are not the window's
 * alone. A window with working feedback that presented nothing in the span stood still:
 * that is a measured zero.
 */
export function screenFrames(trace, pids, from, to) {
  if (trace.unavailable) return trace;
  const mine = trace.logs.filter((l) => pids.some((p) => l.tree.includes(p)));
  if (mine.length !== 1) return { unavailable: `${mine.length} protocol logs belong to processes ${pids.join(', ')}, not one` };
  const log = mine[0];
  if (log.clockId !== 1) return { unavailable: `the compositor's presentation clock is ${log.clockId}, not CLOCK_MONOTONIC` };
  if (log.firstAt === null || log.firstAt > from) return { unavailable: 'the protocol log began after the span' };
  if (trace.stoppedAt < to) return { unavailable: `the log was read ${Math.round(to - trace.stoppedAt)} ms before the span ended` };
  if (!log.alive && log.lastAt < to) return { unavailable: `the app's protocol log ended ${Math.round(to - log.lastAt)} ms before the span did` };
  const open = log.windows.filter((w) => w.from < to && (w.to ?? Infinity) > from);
  if (open.length !== 1) return { unavailable: `the app had ${open.length} windows open in the span, not one` };
  const surface = open[0].surface;
  if (surface === undefined) return { unavailable: 'the window\'s surface is not in the log' };
  const inside = (p) => p.t >= from && p.t < to;
  const others = new Set(log.presents.filter((p) => p.surface !== surface && inside(p)).map((p) => p.surface));
  if (others.size) return { unavailable: `the app presented ${others.size} other surfaces in the span, so the window's presents cannot be told apart` };
  const presents = log.presents.filter((p) => p.surface === surface);
  if (!presents.length) return { unavailable: 'the window was never presented, so its feedback is not known to work' };
  // The span's own presents give the mode and the rate, so a warm-up frame cannot relabel
  // them; a span that stood still takes them from the window's whole life.
  const span = presents.filter(inside);
  const basis = span.length ? span : presents;
  const direct = basis.filter((p) => p.flags & ZERO_COPY).length;
  return {
    source: 'linux:wayland-presentation-feedback',
    all: presents.map((p) => p.t).sort((a, b) => a - b),
    refreshHz: round(1e9 / median(basis.map((p) => p.refreshNs)), 3),
    presentMode: direct === 0 ? 'composited' : direct === basis.length ? 'direct' : 'mixed',
  };
}

// ---------------------------------------------------------------- processes

let units = null;
const unit = () => (units ??= { tick: Number(sh('getconf', ['CLK_TCK'])), page: Number(sh('getconf', ['PAGESIZE'])) });

/** /proc/<pid>/stat's fields after the name, which may hold spaces and parentheses. */
function stat(pid) {
  const text = read(`/proc/${pid}/stat`);
  if (!text) return null;
  const close = text.lastIndexOf(')');
  return { comm: text.slice(text.indexOf('(') + 1, close), f: text.slice(close + 2).split(' ') };
}

/** Every process: CPU seconds and resident MB from the kernel's accounting, parent, executable name, command. */
export function processes() {
  const { tick, page } = unit();
  const out = new Map();
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    const s = stat(d);
    if (!s) continue;
    let exe = null;
    try { exe = basename(readlinkSync(`/proc/${d}/exe`)).replace(/ \(deleted\)$/, ''); } catch {}
    // Fields from `state` on: ppid is 2nd, utime 12th, stime 13th, rss 22nd (stat(5) 4, 14, 15, 24).
    out.set(Number(d), {
      ppid: Number(s.f[1]),
      cpuS: (Number(s.f[11]) + Number(s.f[12])) / tick,
      rssMB: (Number(s.f[21]) * page) / 2 ** 20,
      name: exe ?? s.comm,
      command: (read(`/proc/${d}/cmdline`) ?? '').replaceAll('\0', ' ').trim(),
    });
  }
  return out;
}

/** Each pid's start (clock ticks after boot) and whether it is stopped, or null when gone. */
export function identify(pids) {
  return Object.fromEntries(pids.map((pid) => {
    const s = stat(pid);
    return [pid, s ? { start: s.f[19], stopped: s.f[0] === 'T' || s.f[0] === 't' } : null];
  }));
}

export const pause = (pid) => process.kill(pid, 'SIGSTOP');
export const resume = (pid) => process.kill(pid, 'SIGCONT');

/** Kills `pid` and every descendant. Ghostty's command runs in a session of its own, outside Ghostty's group. */
export function killTree(pid) {
  const procs = processes();
  for (const p of treeOf(procs, pid)) { try { process.kill(p, 'SIGKILL'); } catch {} }
}

/** The process under the terminal whose executable is command[0]'s and whose arguments name command[2]. */
export function appPid(procs, terminalPid, command) {
  const exe = basename(command[0]);
  return treeOf(procs, terminalPid).find((pid) => procs.get(pid)?.name === exe && procs.get(pid).command.includes(command[2])) ?? null;
}

/** GNOME's compositor, Mutter, runs inside gnome-shell. */
export function compositorPids(procs) {
  return [...procs].filter(([, p]) => p.name === 'gnome-shell').map(([pid]) => pid);
}

/** The observer is the apps' own protocol log: no helper of its own. */
export function observerPids() {
  return [];
}

/** Instruction and cycle counters need perf_event_open, which this kernel may close to users. */
export function counters() {
  const level = read('/proc/sys/kernel/perf_event_paranoid');
  return { unavailable: `perf_event_open is closed to a normal user here (kernel.perf_event_paranoid = ${level}), and the harness uses no root` };
}

// ---------------------------------------------------------------- load, power and heat

/** The load average, and the power profile and supply: `balanced, on AC`. */
export function environment() {
  const load1 = Number(read('/proc/loadavg').split(' ')[0]);
  const profile = read('/sys/firmware/acpi/platform_profile') ?? 'unknown';
  const ac = readdirSync('/sys/class/power_supply').some((d) => read(`/sys/class/power_supply/${d}/type`) === 'Mains' && read(`/sys/class/power_supply/${d}/online`) === '1');
  return { load1, powerMode: `${profile}, ${ac ? 'on AC' : 'on battery'}` };
}

/** Busy and total jiffies of the whole machine, from /proc/stat. */
function jiffies() {
  const v = read('/proc/stat').split('\n')[0].split(/\s+/).slice(1).map(Number);
  const total = v.reduce((a, b) => a + b, 0);
  return { busy: total - v[3] - v[4], total };
}

/** The whole machine's busy CPU over the span, in cores; it counts processes that came and went. */
export function startLoad() {
  const a = jiffies();
  return {
    async stop() {
      const b = jiffies();
      return b.total > a.total ? ((b.busy - a.busy) / (b.total - a.total)) * cpus().length : null;
    },
  };
}

/** The hwmon folder of the sensor chip `chip`. */
function hwmon(chip) {
  const dir = '/sys/class/hwmon';
  const d = readdirSync(dir).find((h) => read(`${dir}/${h}/name`) === chip);
  return d && `${dir}/${d}`;
}

/** The Tctl at which this machine counts as hot, from local/bench.json's `hotC`; null if it names none. */
function hotC() {
  try { return loadConfig().hotC ?? null; } catch { return null; }
}

/**
 * Samples power, GPU load, temperatures and clocks four times a second. Power is amdgpu's
 * PPT, the SMU's estimate for the whole APU package (CPU and GPU), the one power reading a
 * user may read here: RAPL's energy counters are root's. A reading that fails stays missing,
 * never a zero. `thermal` is ['Nominal'], or hot once Tctl reached the machine's `hotC`;
 * empty, an unknown state, when the machine names no limit or no temperature was read. The
 * sensors report no limit of their own, and the SMU's throttle flags are not a user's to read.
 */
export function startPower() {
  const gpu = hwmon('amdgpu');
  const cpu = hwmon('k10temp');
  const source = 'amdgpu hwmon power1_average (PPT, the whole APU package; RAPL is root-only)';
  if (!gpu) return { stop: async () => ({ error: 'no amdgpu hwmon: this adapter reads power only from an AMD APU', source }) };
  const freqs = readdirSync('/sys/devices/system/cpu').filter((d) => /^cpu\d+$/.test(d)).map((d) => `/sys/devices/system/cpu/${d}/cpufreq/scaling_cur_freq`);
  // A sensor file's value in `unit`s of it, or null when it cannot be read.
  const num = (f, unit = 1) => { const v = Number(read(f) ?? NaN); return Number.isFinite(v) ? v / unit : null; };
  const samples = [];
  const sample = () => samples.push({
    w: num(`${gpu}/power1_average`, 1e6),
    busy: num(`${gpu}/device/gpu_busy_percent`),
    sclk: num(`${gpu}/freq1_input`, 1e6),
    edge: num(`${gpu}/temp1_input`, 1000),
    tctl: cpu ? num(`${cpu}/temp1_input`, 1000) : null,
    mhz: mean(freqs.map((f) => num(f, 1000)).filter((v) => v !== null)),
  });
  const first = jiffies();
  sample();
  const timer = setInterval(sample, 250);
  return {
    async stop() {
      clearInterval(timer);
      sample();
      const last = jiffies();
      const col = (k) => samples.map((s) => s[k]).filter((v) => v !== null);
      const max = (k) => (col(k).length ? round(Math.max(...col(k)), 1) : null);
      const avg = (k, f = (v) => round(v, 1)) => (col(k).length ? f(mean(col(k))) : null);
      if (!col('w').length) return { error: `no power reading succeeded in ${samples.length} samples`, source };
      const limit = hotC();
      const thermal = limit === null || max('tctl') === null ? [] : max('tctl') >= limit ? [`hot: Tctl reached ${max('tctl')} °C, at or above ${limit}`] : ['Nominal'];
      return {
        powerW: mean(col('w')),
        samples: samples.length,
        powerSamples: col('w').length,
        gpuBusyPct: avg('busy', (v) => v),
        thermal,
        clusters: {
          cpu: { activePct: round((100 * (last.busy - first.busy)) / (last.total - first.total), 1), mhz: avg('mhz', Math.round), tempC: max('tctl') },
          gpu: { activePct: avg('busy'), mhz: avg('sclk', Math.round), tempC: max('edge') },
        },
        source,
      };
    },
  };
}
