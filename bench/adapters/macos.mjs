// The macOS adapter (see interface.mjs): launch the windows, observe the screen, read the costs.

import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { cpus, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { table } from '../lib/xctrace.mjs';
import { median, mean, round } from '../lib/stats.mjs';
import { ownDir } from '../lib/slot.mjs';
import { exitBy } from '../lib/exit.mjs';

const exec = promisify(execFile);
// Each call is bounded, so a tool that hangs fails the run instead of holding the slot;
// SIGKILL, as a stopped tool ignores SIGTERM.
const sh = (cmd, args, timeout = 60_000) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout, killSignal: 'SIGKILL' });
const bounded = (timeout) => ({ timeout, killSignal: 'SIGKILL' });

// The helper (macos-helper.swift), compiled once per version of its source.
const SOURCE = join(dirname(fileURLToPath(import.meta.url)), 'macos-helper.swift');
const HELPER = join(tmpdir(), `ttfp-bench-helper-${createHash('sha256').update(readFileSync(SOURCE)).digest('hex').slice(0, 12)}`);
function helper(...args) {
  if (!existsSync(HELPER)) {
    sh('swiftc', ['-O', '-o', `${HELPER}.${process.pid}`, SOURCE], 600_000);
    renameSync(`${HELPER}.${process.pid}`, HELPER);
  }
  return JSON.parse(sh(HELPER, args.map(String)));
}

export const name = 'macos';

/** Each pid's start time and whether it is stopped, or null when it is gone. */
export function identify(pids) {
  const out = helper('info', ...pids);
  return Object.fromEntries(pids.map((pid) => [pid, out[pid] ?? null]));
}

/** Pauses and resumes a process the machine's `pause` list names. */
export const pause = (pid) => process.kill(pid, 'SIGSTOP');
export const resume = (pid) => process.kill(pid, 'SIGCONT');

/** Stops a process the run launched detached, with every process of its group. */
export function killTree(pid) {
  try { process.kill(-pid, 'SIGKILL'); } catch { process.kill(pid, 'SIGKILL'); }
}

/**
 * The process under the terminal `terminalPid` that runs `command`, the app, or null: the
 * one whose executable is command[0]'s and whose arguments name its record file. Ghostty
 * runs it under `login`, whose arguments name the file too, and gives it a bare argv[0].
 */
export function appPid(procs, terminalPid, command) {
  const tree = [terminalPid];
  for (let i = 0; i < tree.length; i++) for (const [pid, p] of procs) if (p.ppid === tree[i] && !tree.includes(pid)) tree.push(pid);
  const exe = basename(command[0]);
  return tree.find((pid) => procs.get(pid)?.name.replace(/^-/, '') === exe && procs.get(pid).command.includes(command[2])) ?? null;
}

/** Instructions, cycles and energy each process has used so far, from proc_pid_rusage, with its start time. */
export function counters(pids) {
  const out = helper('rusage', ...pids);
  return { source: 'macos:proc_pid_rusage', byPid: Object.fromEntries(pids.map((pid) => [pid, out[pid] ?? null])) };
}

/** The main display: device pixels, scale and refresh rate, from its current mode. */
export function display() {
  const m = helper('display');
  return { widthPx: m.widthPx, heightPx: m.heightPx, scale: round(m.widthPx / m.widthPt, 3), refreshHz: m.refreshHz || null, points: [m.widthPt, m.heightPt] };
}

/**
 * Wakes the display and holds it awake while this process lives. Returns {awake(), stop()}:
 * awake() is false when the session reports the display asleep, as it does while it sleeps.
 */
export function keepAwake() {
  // The hold first, then the wake. A display woken while no display assertion was held went
  // off again 12 s later, though the hold was taken 2 s after the wake (pmset -g log).
  const hold = spawn('caffeinate', ['-d', '-i', '-w', String(process.pid)], { stdio: 'ignore' });
  for (let i = 0; i < 40 && !sh('pmset', ['-g', 'assertions']).includes(`pid ${hold.pid}(caffeinate)`); i++) sh('sleep', ['0.05']);
  sh('caffeinate', ['-u', '-t', '2']);
  return {
    awake: () => helper('locked') === 0,
    stop: () => hold.kill(),
  };
}

/** Starts Ghostty running `command` in a window of `cells` [cols, rows], or full screen. */
export function launchTerminal({ command, cells, title, ghostty = '/Applications/Ghostty.app/Contents/MacOS/ghostty' }) {
  const size = cells ? [`--window-width=${cells[0]}`, `--window-height=${cells[1]}`] : ['--fullscreen=true'];
  const child = spawn(ghostty, [
    // The user's own configuration stays out, so every machine runs Ghostty's defaults.
    '--config-default-files=false',
    ...size,
    `--title=${title}`,
    '--quit-after-last-window-closed=true',
    '--confirm-close-surface=false',
    '--window-save-state=never',
    '--resize-overlay=never',
    '-e', ...command,
  ], { stdio: 'ignore', detached: true });
  return { pid: child.pid, exited: new Promise((r) => child.on('exit', r)), kill: () => child.kill() };
}

export function chrome(config) {
  return { path: config.chrome ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', flags: [] };
}

/** xctrace's GPU scratch files in the user's temporary folder, by recording address. */
let userTemp = null;
function gpuScratch() {
  userTemp ??= sh('getconf', ['DARWIN_USER_TEMP_DIR']).trim();
  const out = new Map();
  for (const f of readdirSync(userTemp)) {
    const a = f.match(/^xrgpu_aps_(0x[0-9a-f]+)_\d+$/)?.[1];
    if (a) out.set(a, [...(out.get(a) ?? []), join(userTemp, f)]);
  }
  return out;
}

/** `pid` and its descendants, parents first, from `ps -axo pid=,ppid=` output. */
function treeOf(pid, table) {
  const rows = table.trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number));
  const tree = [pid];
  for (let i = 0; i < tree.length; i++) for (const [p, pp] of rows) if (pp === tree[i]) tree.push(p);
  return tree;
}

/** The paths that `pid` and its descendants hold open and `keep` accepts, from lsof. */
async function openFiles(pid, keep) {
  const tree = treeOf(pid, (await exec('ps', ['-axo', 'pid=,ppid='], bounded(10_000))).stdout);
  // lsof exits 1 when one of the pids has gone; what it read is still good.
  const { stdout = '' } = await exec('lsof', ['-p', tree.join(','), '-Fn'], bounded(10_000)).catch((e) => e);
  return [...new Set(stdout.split('\n').filter((l) => l.startsWith('n')).map((l) => l.slice(1)).filter(keep))];
}

/** The on-screen windows of `pid`, largest first: id and bounds in points, the title bar included. */
export async function windowsOf(pid) {
  return helper('windows', pid);
}

export async function screenshot(windowId, file) {
  await exec('screencapture', ['-x', '-o', '-l', String(windowId), file], bounded(30_000));
}

/** CPU seconds, resident megabytes, parent, name and command of every process, from `ps`. */
export function processes() {
  const names = new Map();
  for (const line of sh('ps', ['-axo', 'pid=,comm=']).split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(.*)$/);
    if (m) names.set(Number(m[1]), m[2].split('/').pop());
  }
  const out = new Map();
  for (const line of sh('ps', ['-axo', 'pid=,ppid=,time=,rss=,command=']).split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+([\d:.]+)\s+(\d+)\s+(.*)$/);
    if (!m) continue;
    const pid = Number(m[1]);
    const cpuS = m[3].split(':').reduce((acc, part) => acc * 60 + Number(part), 0);
    out.set(pid, { ppid: Number(m[2]), cpuS, rssMB: Number(m[4]) / 1024, name: names.get(pid) ?? '', command: m[5] });
  }
  return out;
}

/** Instruments' helpers, which the system starts for xctrace outside the harness's tree. */
export function observerPids(procs) {
  return [...procs].filter(([, p]) => /com\.apple\.dt\.instruments|\/xctrace(\s|$)/.test(p.command)).map(([pid]) => pid);
}

export function compositorPids(procs) {
  return [...procs].filter(([, p]) => /\/WindowServer(\s|$)/.test(p.command)).map(([pid]) => pid);
}

/** The load, the power mode and the thermal pressure now. */
export function environment() {
  const load1 = Number(sh('sysctl', ['-n', 'vm.loadavg']).match(/[\d.]+/)[0]);
  const low = /lowpowermode\s+1/.test(sh('pmset', ['-g']));
  return { load1, powerMode: low ? 'low' : 'normal' };
}

/**
 * The whole machine's busy CPU over the next `seconds`, in cores, from `iostat`. It counts
 * processes that start and end inside the span, which per-process snapshots miss.
 */
export function startLoad(seconds) {
  const child = spawn('iostat', ['-n', '0', '-C', '-w', String(Math.max(1, Math.round(seconds))), '-c', '2'], { stdio: ['ignore', 'pipe', 'ignore'] });
  let text = '';
  child.stdout.on('data', (d) => (text += d));
  const done = new Promise((r) => child.on('exit', r));
  return {
    async stop() {
      await Promise.race([done, new Promise((r) => setTimeout(r, 3000))]);
      child.kill();
      const last = text.trim().split('\n').at(-1).trim().split(/\s+/).map(Number);
      return Number.isFinite(last[0]) ? ((last[0] + last[1]) / 100) * cpus().length : null;
    },
  };
}

/**
 * Samples power, GPU residency and thermal pressure once a second for `seconds` with
 * powermetrics. stop() returns {powerW, gpuBusyPct, thermal: [levels]}.
 */
export function startPower(seconds) {
  const child = spawn('sudo', ['-n', 'powermetrics', '--samplers', 'cpu_power,gpu_power,thermal', '-i', '1000', '-n', String(seconds)], { stdio: ['ignore', 'pipe', 'pipe'] });
  let text = '';
  child.stdout.on('data', (d) => (text += d));
  const done = new Promise((r) => child.on('exit', r));
  return {
    async stop() {
      await Promise.race([done, new Promise((r) => setTimeout(r, 3000))]);
      const mw = [...text.matchAll(/Combined Power \(CPU \+ GPU \+ ANE\): (\d+) mW/g)].map((m) => Number(m[1]) / 1000);
      const idle = [...text.matchAll(/GPU idle residency:\s+([\d.]+)%/g)].map((m) => Number(m[1]));
      const thermal = [...new Set([...text.matchAll(/Current pressure level: (\w+)/g)].map((m) => m[1]))];
      if (!mw.length) return { error: `powermetrics gave no samples: ${text.slice(0, 200) || 'no output'}`, source: 'powermetrics' };
      // Each CPU cluster's mean active residency and clock: the same work takes twice the
      // CPU time on the efficiency cores, so this explains CPU numbers that differ.
      const clusters = {};
      for (const name of new Set([...text.matchAll(/(\w+)-Cluster HW active frequency/g)].map((m) => m[1]))) {
        const at = (re) => mean([...text.matchAll(re)].map((m) => Number(m[1])));
        clusters[name] = {
          activePct: round(at(new RegExp(`${name}-Cluster HW active residency:\\s+([\\d.]+)%`, 'g')), 1),
          mhz: Math.round(at(new RegExp(`${name}-Cluster HW active frequency: (\\d+) MHz`, 'g'))),
        };
      }
      return { powerW: mean(mw), samples: mw.length, gpuBusyPct: idle.length ? 100 - mean(idle) : null, thermal, clusters, source: 'powermetrics combined power (CPU+GPU+ANE)' };
    },
  };
}

/**
 * Records the display with Instruments' Display instrument for `seconds`. stop() waits for the
 * trace and returns a function that turns it into frames of the processes in `pids` within a
 * wall-clock span.
 */
export function startScreen({ dir, seconds }) {
  const trace = join(dir, 'screen.trace');
  const gpuBefore = gpuScratch();
  const child = spawn('xcrun', ['xctrace', 'record', '--instrument', 'Display', '--all-processes',
    '--time-limit', `${Math.ceil(seconds)}s`, '--no-prompt', '--output', trace], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  // The leader of its own group, so the slot's killTree ends it. Its recording service
  // (DTServiceHub) leads a group of its own; it ends when xctrace has gone.
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  // After its time limit xctrace processes the recording's GPU data before it exits: up to
  // 76 s measured (web 3D max), so 180 s more is its deadline; it has hung for 32 minutes.
  const deadline = Date.now() + (Math.ceil(seconds) + 180) * 1000;
  let ended = false;
  child.on('exit', () => { ended = true; });
  // xctrace ignores TMPDIR. Its recording service writes a scratch .ktrace of the whole
  // recording into the user's temporary folder and leaves it there, found through this
  // recording's own processes. It also writes the GPU data, 12 files of 1.3 to 2.2 GB in all,
  // which it removes only if it ends on its own; no process holds them open, so they are this
  // recording's if their address is the one new address of its first 10 s, listed once at
  // the end of that window. Other agents' Instruments write to the same folder: with two new
  // addresses, neither is taken.
  const scratch = (async () => {
    const until = Date.now() + 10_000;
    let ktrace = null;
    while (!ktrace && !ended && Date.now() < until) {
      ktrace = (await openFiles(child.pid, (p) => /\/instruments[^/]*\.ktrace$/.test(p)).catch(() => []))[0] ?? null;
      if (ktrace) ownDir(ktrace);
      else await new Promise((r) => setTimeout(r, 250));
    }
    if (!ended) await new Promise((r) => setTimeout(r, Math.max(0, until - Date.now())));
    // A recorder that has ended removed its own GPU data: a set still there is another's.
    if (ended) return { ktrace, gpu: null };
    const fresh = [...gpuScratch()].filter(([a]) => !gpuBefore.has(a));
    const gpu = fresh.length === 1 ? fresh[0][0] : null;
    for (const path of gpu ? fresh[0][1] : []) ownDir(path);
    return { ktrace, gpu };
  })();
  return {
    pid: child.pid,
    kill: () => child.exitCode === null && child.kill('SIGINT'),
    async stop() {
      try {
        const code = await exitBy(child, deadline, `xctrace, recording ${Math.ceil(seconds)} s,`, () => {
          // The service too, listed while xctrace still parents it; the group kill needs no list.
          let tree = [];
          try { tree = treeOf(child.pid, sh('ps', ['-axo', 'pid=,ppid='], 10_000)); } catch {}
          killTree(child.pid);
          for (const pid of tree) try { process.kill(pid, 'SIGKILL'); } catch {}
        });
        if (!existsSync(trace)) return { unavailable: `xctrace wrote no trace (exit ${code}): ${log.trim().slice(-200)}` };
        const xp = (schema) => `/trace-toc/run[@number="1"]/data/table[@schema="${schema}"]`;
        const exp = async (args) => (await exec('xcrun', ['xctrace', 'export', '--input', trace, ...args], { maxBuffer: 1 << 30, ...bounded(120_000) })).stdout;
        const toc = await exp(['--toc']);
        const startedAt = Date.parse(toc.match(/<start-date>([^<]+)<\/start-date>/)?.[1]);
        const surfaces = table(await exp(['--xpath', xp('displayed-surfaces-interval')]));
        const vsyncs = table(await exp(['--xpath', xp('display-vsyncs-interval')]));
        return { startedAt, surfaces, vsyncs, trace };
      } finally {
        const { ktrace, gpu } = await scratch;
        for (const path of [ktrace, ...(gpu ? gpuScratch().get(gpu) ?? [] : [])]) if (path) rmSync(path, { force: true });
      }
    },
  };
}

/**
 * Presents of the window of `pids` on the display, from a trace startScreen recorded. Each row
 * of displayed-surfaces-interval is one composited frame on the display and names the frame
 * of every process it took a new surface from, as "ghostty (76122):Frame 3:Surface 62". The
 * surface rotates through the window's swap chain, so the window is bound by exclusivity:
 * the process is the run's own instance, which draws only the measured window, and a
 * composited frame that takes two surfaces from it leaves the presents unattributable. Returns {source, all: [ms...],
 * refreshHz, presentMode, surfaces} with the presents of the whole trace, or {unavailable}.
 */
export function screenFrames(trace, pids, from, to) {
  if (trace.unavailable) return trace;
  if (!Number.isFinite(trace.startedAt)) return { unavailable: 'the trace has no start time' };
  if (!trace.vsyncs.length) return { unavailable: 'the trace saw no vsync: the display slept or is off' };
  if (trace.startedAt > from) return { unavailable: `the screen trace began ${Math.round(trace.startedAt - from)} ms after the span` };
  const ticks = trace.vsyncs.map((r) => Number(r.timestamp.text) / 1e6).sort((a, b) => a - b);
  const vsyncMs = median(ticks.slice(1).map((t, i) => t - ticks[i]));
  const mine = new RegExp(`\\((${pids.join('|')})\\):Frame [\\d.]+:Surface (\\d+)[/)]`, 'g');
  const all = [];
  const surfaces = new Set();
  let direct = 0;
  for (const r of trace.surfaces) {
    const label = r['event-label']?.fmt ?? '';
    const frames = [...label.matchAll(mine)];
    if (!frames.length) continue;
    const at = trace.startedAt + Number(r.start.text) / 1e6;
    if (frames.length > 1 && at >= from && at < to) return { unavailable: `a display frame at ${Math.round(at - from)} ms into the span took ${frames.length} surfaces from processes ${pids.join(', ')}, so the window's presents cannot be told apart` };
    for (const f of frames) surfaces.add(f[2]);
    all.push(at);
    if (/yes/i.test(r['direct-to-display']?.fmt ?? '')) direct++;
  }
  const lastAt = trace.startedAt + ticks.at(-1);
  if (lastAt < to) return { unavailable: `the screen trace ended ${Math.round(to - lastAt)} ms before the span did` };
  all.sort((a, b) => a - b);
  if (!all.some((t) => t >= from && t < to)) return { unavailable: `no frame of processes ${pids.join(', ')} reached the display in the span` };
  return {
    source: 'macos:xctrace-display',
    all,
    refreshHz: round(1000 / vsyncMs, 2),
    presentMode: direct === 0 ? 'composited' : direct === all.length ? 'direct' : 'mixed',
    surfaces: surfaces.size,
  };
}
