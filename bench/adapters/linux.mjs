// The Linux adapter (see interface.mjs), for a GNOME session on Wayland: launch the windows,
// observe the screen, read the costs, all as a normal user.
//
// On Wayland no client sees another's windows, and GNOME refuses its window list to all but
// its own portals. So each window the run opens reports itself: the adapter starts Ghostty
// and Chrome with libwayland's protocol log (WAYLAND_DEBUG=client) on their stderr, and
// reads from it the window (xdg_toplevel and its geometry) and every present the compositor
// reported for the window's surface (wp_presentation feedback). The log is written by the
// app's own process, so its cost falls in the app's host; TTFP_BENCH_WAYLAND_LOG=off starts
// the apps without it, to measure that cost, and leaves the runs without a window.

import { execFileSync, spawn } from 'node:child_process';
import { closeSync, existsSync, fstatSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, readlinkSync, rmSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mean, median, round } from '../lib/stats.mjs';

export const name = 'linux';

const HERE = dirname(fileURLToPath(import.meta.url));
const sh = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const read = (file) => { try { return readFileSync(file, 'utf8').trim(); } catch { return null; } };
const LOG = process.env.TTFP_BENCH_WAYLAND_LOG !== 'off';

// A shell over SSH lacks the graphical session's variables; the user manager has them.
if (process.platform === 'linux' && !process.env.WAYLAND_DISPLAY) {
  for (const line of sh('systemctl', ['--user', 'show-environment']).split('\n')) {
    const m = line.match(/^(WAYLAND_DISPLAY|DISPLAY|XAUTHORITY|DBUS_SESSION_BUS_ADDRESS|XDG_SESSION_TYPE|XDG_CURRENT_DESKTOP)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}

const helper = (...args) => sh('python3', [join(HERE, 'linux.py'), ...args]);
const gdbus = (dest, path, method, ...args) => sh('gdbus', ['call', '--session', '--dest', dest, '--object-path', path, '--method', method, ...args]);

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
  const hold = spawn('gnome-session-inhibit', ['--app-id', 'ttfp-bench', '--reason', 'benchmark run', '--inhibit', 'idle:suspend',
    'tail', `--pid=${process.pid}`, '-f', '/dev/null'], { stdio: 'ignore' });
  return {
    awake: () => /\(false,\)/.test(gdbus('org.gnome.ScreenSaver', '/org/gnome/ScreenSaver', 'org.gnome.ScreenSaver.GetActive'))
      && /<0>/.test(gdbus('org.gnome.Mutter.DisplayConfig', '/org/gnome/Mutter/DisplayConfig', 'org.freedesktop.DBus.Properties.Get', 'org.gnome.Mutter.DisplayConfig', 'PowerSaveMode')),
    stop: () => hold.kill(),
  };
}

/** The whole monitor: a Wayland client cannot learn where its window is placed. */
export async function screenshot(windowId, file) {
  helper('shot', file);
}

// ---------------------------------------------------------------- launching, with the protocol log

let logs = null;

/** The folder the launched apps write their protocol logs to, one `<pid>.log` each, gone when this process ends. */
function logDir() {
  if (!logs) {
    logs = mkdtempSync(join(tmpdir(), 'ttfp-bench-wayland-'));
    // Imported here: slot.mjs imports this adapter while it is itself still loading.
    import('../lib/slot.mjs').then((slot) => slot.ownDir(logs));
    process.on('exit', () => rmSync(logs, { recursive: true, force: true }));
  }
  return logs;
}

/** [path, args] that start `bin args` with the protocol log; `exec` keeps the pid the app's. */
function logged(bin, args) {
  if (!LOG) return [bin, args];
  return ['/bin/sh', ['-c', `export WAYLAND_DEBUG=client; exec "$@" 2>>'${logDir()}'/$$.log`, basename(bin), bin, ...args]];
}

/**
 * Ghostty running `command` at `cells`, or full screen, with its defaults rather than the
 * user's configuration. Without decorations, because Ghostty's docs say GTK sizes the grid
 * right only then: with them, 120x40 asked gave 118x37.
 */
export function launchTerminal({ command, cells, title, ghostty = 'ghostty' }) {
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
  ]);
  const child = spawn(bin, args, { stdio: 'ignore', detached: true });
  return { pid: child.pid, exited: new Promise((r) => child.on('exit', r)), kill: () => child.kill() };
}

/** Chrome on Wayland; WebGPU on this platform's AMD driver needs Vulkan. */
export function chrome(config) {
  const [path, flags] = logged(config.chrome ?? '/usr/bin/google-chrome', ['--ozone-platform=wayland', '--enable-features=Vulkan']);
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
    geometry: new Map(), // xdg_surface -> [w, h]
    toplevels: new Map(), // live xdg_toplevel -> window
    windows: [], // every window: {n, xdg, surface, from, to, configured}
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
        const w = { n: s.windows.length + 1, xdg: obj, surface: s.surfaceOf.get(obj), from: at, to: null, configured: null };
        s.windows.push(w);
        s.toplevels.set(id(args[0]), w);
      } else if (iface === 'xdg_surface' && msg === 'set_window_geometry') s.geometry.set(obj, [Number(args[2]), Number(args[3])]);
      else if (iface === 'xdg_toplevel' && msg === 'destroy') {
        const w = s.toplevels.get(obj);
        if (w) w.to = at;
        s.toplevels.delete(obj);
      } else if (iface === 'wp_presentation' && msg === 'feedback') s.feedback.set(id(args[1]), id(args[0]));
      return;
    }
    if (iface === 'wp_presentation' && msg === 'clock_id') s.clockId = Number(args[0]);
    else if (iface === 'xdg_toplevel' && msg === 'configure') {
      const w = s.toplevels.get(obj);
      if (w && Number(args[0]) > 0) w.configured = [Number(args[0]), Number(args[1])];
    } else if (iface === 'wp_presentation_feedback' && msg === 'presented') {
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

/** Each window's size: the geometry it set, else the size the compositor gave it. */
const sizeOf = (s, w) => s.geometry.get(w.xdg) ?? w.configured;

/**
 * The windows of `pid` open now, largest first, from its own protocol log: in logical
 * pixels (points), the title bar included, without client-side shadows. A Wayland client
 * knows neither where its window is nor what covers it, so x and y are 0 and `covered` and
 * `foreground` are left out.
 */
export async function windowsOf(pid) {
  const s = logOf(pid);
  if (!s) return [];
  return [...s.toplevels.values()].map((w) => ({ w, size: sizeOf(s, w) })).filter((x) => x.size)
    .map(({ w, size }) => ({ id: `${pid}.${w.n}`, x: 0, y: 0, w: size[0], h: size[1] }))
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
      if (!LOG) return { unavailable: 'the apps ran without their protocol log (TTFP_BENCH_WAYLAND_LOG=off)' };
      const procs = processes();
      const stoppedAt = Date.now();
      const offset = monoToWall();
      const out = [];
      for (const f of logs ? readdirSync(logs) : []) {
        const pid = Number(f.replace(/\.log$/, ''));
        const s = logOf(pid);
        if (!s) continue;
        const tree = [pid];
        for (let i = 0; i < tree.length; i++) for (const [p, x] of procs) if (x.ppid === tree[i] && !tree.includes(p)) tree.push(p);
        out.push({
          pid, tree, alive: procs.has(pid), clockId: s.clockId, firstAt: s.firstAt, lastAt: s.lastAt, discarded: s.discarded,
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
 * compositor's wp_presentation feedback for the window's surface. The window must be the
 * only one the app had open in the span, and no other surface of the app may have been
 * presented in it, or the presents are not the window's alone.
 */
export function screenFrames(trace, pids, from, to) {
  if (trace.unavailable) return trace;
  const mine = trace.logs.filter((l) => pids.some((p) => l.tree.includes(p)));
  if (mine.length !== 1) return { unavailable: `${mine.length} protocol logs belong to processes ${pids.join(', ')}, not one` };
  const log = mine[0];
  if (log.clockId !== 1) return { unavailable: `the compositor's presentation clock is ${log.clockId}, not CLOCK_MONOTONIC` };
  if (log.firstAt === null || log.firstAt > from) return { unavailable: 'the protocol log began after the span' };
  if (!log.alive && log.lastAt < to) return { unavailable: `the app's protocol log ended ${Math.round(to - log.lastAt)} ms before the span did` };
  const open = log.windows.filter((w) => w.from <= to && (w.to ?? Infinity) >= from);
  if (open.length !== 1) return { unavailable: `the app had ${open.length} windows open in the span, not one` };
  const surface = open[0].surface;
  const inside = (p) => p.t >= from && p.t <= to;
  const others = new Set(log.presents.filter((p) => p.surface !== surface && inside(p)).map((p) => p.surface));
  if (others.size) return { unavailable: `the app presented ${others.size} other surfaces in the span, so the window's presents cannot be told apart` };
  const presents = log.presents.filter((p) => p.surface === surface);
  if (!presents.some(inside)) return { unavailable: 'the window was never presented in the span' };
  const direct = presents.filter((p) => p.flags & ZERO_COPY).length;
  return {
    source: 'linux:wayland-presentation-feedback',
    all: presents.map((p) => p.t).sort((a, b) => a - b),
    refreshHz: round(1e9 / median(presents.map((p) => p.refreshNs)), 3),
    presentMode: direct === 0 ? 'composited' : direct === presents.length ? 'direct' : 'mixed',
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
  const tree = [pid];
  for (let i = 0; i < tree.length; i++) for (const [p, x] of procs) if (x.ppid === tree[i] && !tree.includes(p)) tree.push(p);
  for (const p of tree) { try { process.kill(p, 'SIGKILL'); } catch {} }
}

/** The process under the terminal whose executable is command[0]'s and whose arguments name command[2]. */
export function appPid(procs, terminalPid, command) {
  const tree = [terminalPid];
  for (let i = 0; i < tree.length; i++) for (const [pid, p] of procs) if (p.ppid === tree[i] && !tree.includes(pid)) tree.push(pid);
  const exe = basename(command[0]);
  return tree.find((pid) => procs.get(pid)?.name === exe && procs.get(pid).command.includes(command[2])) ?? null;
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

// Tctl at which the label says hot. The 7840U's limit is 100 °C, and firmware throttles near it.
const HOT_C = 95;

/**
 * Samples power, GPU load, temperatures and clocks four times a second. Power is amdgpu's
 * PPT, the SMU's estimate for the whole APU package (CPU and GPU), the one power reading a
 * user may read here: RAPL's energy counters are root's. `thermal` is ['Nominal'], or hot
 * when Tctl reached HOT_C; the SMU's own throttle flags are not readable as a user.
 */
export function startPower() {
  const gpu = hwmon('amdgpu');
  const cpu = hwmon('k10temp');
  if (!gpu) return { stop: async () => ({ error: 'no amdgpu hwmon: this adapter reads power only from an AMD APU', source: 'amdgpu hwmon' }) };
  const freqs = readdirSync('/sys/devices/system/cpu').filter((d) => /^cpu\d+$/.test(d)).map((d) => `/sys/devices/system/cpu/${d}/cpufreq/scaling_cur_freq`);
  const num = (f) => { const v = read(f); return v === null ? null : Number(v); };
  const samples = [];
  const sample = () => samples.push({
    w: num(`${gpu}/power1_average`) / 1e6,
    busy: num(`${gpu}/device/gpu_busy_percent`),
    sclk: num(`${gpu}/freq1_input`) / 1e6,
    edge: num(`${gpu}/temp1_input`) / 1000,
    tctl: cpu ? num(`${cpu}/temp1_input`) / 1000 : null,
    mhz: mean(freqs.map(num).filter((v) => v !== null)) / 1000,
  });
  const first = jiffies();
  sample();
  const timer = setInterval(sample, 250);
  return {
    async stop() {
      clearInterval(timer);
      sample();
      const last = jiffies();
      const col = (k) => samples.map((s) => s[k]).filter((v) => v !== null && Number.isFinite(v));
      const max = (k) => (col(k).length ? round(Math.max(...col(k)), 1) : null);
      const hot = max('tctl') >= HOT_C;
      return {
        powerW: mean(col('w')),
        samples: samples.length,
        gpuBusyPct: mean(col('busy')),
        thermal: hot ? [`hot: Tctl reached ${max('tctl')} °C`] : ['Nominal'],
        clusters: {
          cpu: { activePct: round((100 * (last.busy - first.busy)) / (last.total - first.total), 1), mhz: Math.round(mean(col('mhz'))), tempC: max('tctl') },
          gpu: { activePct: round(mean(col('busy')), 1), mhz: Math.round(mean(col('sclk'))), tempC: max('edge') },
        },
        source: 'amdgpu hwmon power1_average (PPT, the whole APU package; RAPL is root-only)',
      };
    },
  };
}
