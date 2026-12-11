// The machine's test slot, held around every measurement, and what the run does to the
// machine while it holds it.
//
// `holdSlot` re-runs the calling script as a chain:
//
//   slot command (local/bench.json `slot`, as `lockf -k FILE`), which holds the lock
//     guardian (this file, `guard`): waits for the owner, then cleans up, then exits
//       owner (this file, `owner`): pauses the `pause` list, runs the worker, cleans up
//         worker: the script, which measures
//
// The lock is released only when the guardian exits, and the guardian exits only after the
// owner has ended and everything the run launched is confirmed gone and everything it paused
// is resumed. So killing the owner or the worker cannot hand the slot to a waiter early.
//
// The chain runs in a session of its own, outside the caller's process group: a lane that
// cancels its group (Ctrl+C, a SIGTERM or SIGKILL to the group) reaches only the caller,
// never the lock's holder. The caller passes a signal on to the guardian, which stops the
// worker through the owner and cleans up; if the caller dies, the guardian sees it and
// does the same. Killing the guardian or the slot command itself, by pid, still releases
// the lock at once; the owner then stops the worker and cleans up within half a second.
//
// A cancellation can come while the run still waits for the slot. The caller first leaves a
// mark beside the guardian's pid file. With no guardian yet, the slot command holds nothing,
// so the caller ends it; a guardian that starts anyway writes its pid file, then finds the
// mark (or the caller gone) and exits before it runs the owner, so a cancelled run never
// measures.
//
// Every process the run tracks is known by its pid and its start time, so a pid the system
// has reused for another process is never signalled. With `lockFile` in place of `slot` the
// guardian takes a lock file itself, which works on every OS.

import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, linkSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const OWNER = 'TTFP_BENCH_OWNER';
const REGISTRY = 'TTFP_BENCH_REGISTRY';
const PAUSED = 'TTFP_BENCH_PAUSED';
const CALLER = 'TTFP_BENCH_CALLER';
const GUARD_FILE = 'TTFP_BENCH_GUARD_FILE';
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];

let os = null;

/**
 * Returns {paused: [{pid, name}]} in the worker, which runs under the slot's owner. Anywhere
 * else it runs this script again under the slot and exits with its status.
 */
export async function holdSlot(config) {
  if (process.env[OWNER] && process.env[OWNER] === String(process.ppid)) {
    os = await (await import('../adapters/index.mjs')).adapter();
    return { paused: JSON.parse(process.env[PAUSED] ?? '[]') };
  }
  const guard = [process.execPath, SELF, 'guard', ...process.execArgv, ...process.argv.slice(1)];
  const [cmd, ...args] = config.slot ? [...config.slot, ...guard] : guard;
  const guardFile = join(tmpdir(), `ttfp-bench-guard-${process.pid}`);
  const child = spawn(cmd, args, {
    stdio: 'inherit', detached: true,
    env: { ...process.env, [OWNER]: '', [CALLER]: String(process.pid), [GUARD_FILE]: guardFile },
  });
  // A cancellation goes to the guardian, which ends the run and cleans up; wait for that.
  // Before the guardian is there, the slot command is still waiting and holds nothing.
  const cancel = () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    writeFileSync(`${guardFile}.cancel`, '');
    let guardian = 0;
    try { guardian = Number(readFileSync(guardFile, 'utf8')); } catch {}
    try { if (guardian) process.kill(guardian, 'SIGTERM'); else child.kill('SIGTERM'); } catch {}
  };
  for (const sig of SIGNALS) process.on(sig, cancel);
  const code = await exited(child);
  rmSync(guardFile, { force: true });
  rmSync(`${guardFile}.cancel`, { force: true });
  process.exit(code);
}

/** Notes, right after the spawn, a process the worker launched, so the slot stops it if need be. */
export function own(pid) {
  if (!process.env[REGISTRY] || !pid || !os) return;
  const start = os.identify([pid])[pid]?.start;
  if (start) appendFileSync(process.env[REGISTRY], JSON.stringify({ launched: pid, start }) + '\n');
}

/** Notes a scratch folder the worker made, so the slot removes it if the worker cannot. */
export function ownDir(path) {
  if (process.env[REGISTRY] && path) appendFileSync(process.env[REGISTRY], JSON.stringify({ dir: path }) + '\n');
}

/** Notes that a launched process has ended, so it is left alone. */
export function disown(pid) {
  if (process.env[REGISTRY] && pid) appendFileSync(process.env[REGISTRY], JSON.stringify({ ended: pid }) + '\n');
}

const exited = (child) => new Promise((r) => child.on('exit', (c, s) => r(c ?? (s ? 1 : 0))));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const note = (file, entry) => appendFileSync(file, JSON.stringify(entry) + '\n');

function registry(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

/**
 * Stops what the run launched and has not seen end, waits until each is confirmed gone, and
 * resumes what the run itself paused, each only while it is still the same process.
 */
async function cleanup(adapter, file) {
  const entries = registry(file);
  const ended = new Set(entries.filter((e) => e.ended).map((e) => e.ended));
  const resumed = new Set(entries.filter((e) => e.resumed).map((e) => e.resumed));
  const same = (pid, start) => adapter.identify([pid])[pid]?.start === start;
  const launched = entries.filter((e) => e.launched && !ended.has(e.launched) && same(e.launched, e.start));
  for (const e of launched) { try { adapter.killTree(e.launched); } catch {} }
  for (const e of launched) {
    for (let i = 0; i < 100 && same(e.launched, e.start); i++) await sleep(100);
    if (!same(e.launched, e.start)) note(file, { ended: e.launched });
  }
  // Scratch folders, once what wrote to them is gone.
  for (const e of entries) if (e.dir) rmSync(e.dir, { recursive: true, force: true });
  // A pause is noted before the signal; resume it if that process is stopped now.
  for (const e of entries) {
    if (!e.pausing || resumed.has(e.pausing)) continue;
    const now = adapter.identify([e.pausing])[e.pausing];
    if (now?.start === e.start && now.stopped) { try { adapter.resume(e.pausing); } catch {} }
    note(file, { resumed: e.pausing });
    resumed.add(e.pausing);
  }
}

/**
 * Takes `path` as an exclusive lock, waiting while a live process holds it. The file is born
 * with its owner in it: written aside, then linked into place, which fails if it exists.
 * Returns release(), or null once `stop()` holds while it waits.
 */
export async function lockFile(adapter, path, stop = () => false) {
  const me = JSON.stringify({ pid: process.pid, start: adapter.identify([process.pid])[process.pid]?.start });
  const aside = `${path}.${process.pid}`;
  writeFileSync(aside, me);
  try {
    for (;;) {
      try {
        linkSync(aside, path);
        return () => { try { if (readFileSync(path, 'utf8') === me) unlinkSync(path); } catch {} };
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        let holder = null;
        try { holder = JSON.parse(readFileSync(path, 'utf8')); } catch {}
        if (stop()) return null;
        if (!holder?.pid) { await sleep(1000); continue; }
        const live = adapter.identify([holder.pid])[holder.pid]?.start === holder.start;
        // Remove a stale lock only if it still holds what was read.
        if (!live) { try { if (readFileSync(path, 'utf8') === JSON.stringify(holder)) unlinkSync(path); } catch {} continue; }
        await sleep(1000);
      }
    }
  } finally {
    rmSync(aside, { force: true });
  }
}

/** Directly under the slot command: runs the owner and cleans up after it, however it ends. */
async function guard(argv) {
  // First, so the caller can reach this process from now on.
  const guardFile = process.env[GUARD_FILE];
  if (guardFile) writeFileSync(guardFile, String(process.pid));
  let owner = null, cancelled = false;
  const cancel = () => { if (!cancelled) { cancelled = true; owner?.kill('SIGTERM'); } };
  for (const sig of SIGNALS) process.on(sig, cancel);
  const caller = Number(process.env[CALLER]);
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  const parent = process.ppid;
  // Cancelled while it waited: by a signal, by the caller's mark, or by the caller's end.
  const stop = () => cancelled || (guardFile && existsSync(`${guardFile}.cancel`)) || (caller && !alive(caller)) || process.ppid !== parent;
  const ended = (code, release = () => {}) => {
    if (guardFile) rmSync(guardFile, { force: true });
    release();
    process.exit(code);
  };

  const { loadConfig } = await import('./config.mjs');
  const adapter = await (await import('../adapters/index.mjs')).adapter();
  const config = loadConfig();
  const release = config.lockFile ? await lockFile(adapter, config.lockFile, stop) : () => {};
  if (!release || stop()) ended(1, release ?? undefined);
  const dir = mkdtempSync(join(tmpdir(), 'ttfp-bench-slot-'));
  const file = join(dir, 'registry.jsonl');
  writeFileSync(file, '');
  owner = spawn(process.execPath, [SELF, 'owner', ...argv], { stdio: 'inherit', env: { ...process.env, [REGISTRY]: file } });
  // The slot command holds the lock; if it dies the lock is gone, so the run stops at once.
  // A cancellation from the caller, or the caller gone: the owner stops the worker.
  const watch = setInterval(() => {
    if (process.ppid !== parent) owner.kill('SIGKILL');
    else if (caller && !alive(caller)) cancel();
  }, 250);
  const code = await exited(owner);
  clearInterval(watch);
  await cleanup(adapter, file);
  rmSync(dir, { recursive: true, force: true });
  // The caller removes it too, unless it was killed.
  ended(code, release);
}

/** Pauses the machine's list, runs the worker, and cleans up when it ends. */
async function owner(argv) {
  const { loadConfig } = await import('./config.mjs');
  const adapter = await (await import('../adapters/index.mjs')).adapter();
  const config = loadConfig();
  const file = process.env[REGISTRY];
  let worker = null, stopping = false;
  // Only the guardian signals the owner: it stops the run.
  for (const sig of SIGNALS) process.on(sig, () => { stopping = true; worker?.kill('SIGKILL'); });
  // Pause only what is running now, and note each before the signal, with its start time.
  const paused = [];
  const named = [...adapter.processes()].filter(([pid, p]) => config.pause?.includes(p.name) && pid !== process.pid);
  const ids = adapter.identify(named.map(([pid]) => pid));
  for (const [pid, p] of named) {
    const id = ids[pid];
    if (!id || id.stopped) continue;
    note(file, { pausing: pid, start: id.start });
    try { adapter.pause(pid); paused.push({ pid, name: p.name }); } catch {}
  }
  if (stopping) { await cleanup(adapter, file); process.exit(1); }
  worker = spawn(process.execPath, argv, {
    stdio: 'inherit',
    env: { ...process.env, [OWNER]: String(process.pid), [PAUSED]: JSON.stringify(paused) },
  });
  const start = adapter.identify([worker.pid])[worker.pid]?.start;
  if (start) note(file, { launched: worker.pid, start });
  // If the guardian dies, the lock is gone: stop the worker.
  const parent = process.ppid;
  const watch = setInterval(() => { if (process.ppid !== parent) worker.kill('SIGKILL'); }, 500);
  const code = await exited(worker);
  clearInterval(watch);
  note(file, { ended: worker.pid });
  await cleanup(adapter, file);
  // Without its guardian no one else removes the registry.
  if (process.ppid !== parent) rmSync(dirname(file), { recursive: true, force: true });
  process.exit(code);
}

// Not awaited at the top level: an adapter that imports this module would otherwise wait
// for this module's evaluation, which waits for the adapter.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, ...rest] = process.argv.slice(2);
  const main = { guard, owner }[mode];
  main?.(rest).catch((e) => { console.error(e); process.exit(1); });
}
