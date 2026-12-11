// The machine's test slot, held around every measurement, and what the run does to the
// machine while it holds it.
//
// `holdSlot` re-runs the calling script as: the slot command (local/bench.json `slot`, as
// `lockf -k FILE`) running this file as the slot's owner, which runs the script as its
// worker. The owner pauses the processes `pause` names, starts the worker, and when the
// worker ends, however it ends, stops what the worker launched and resumes what it paused
// before the slot command releases the lock. A watchdog does the same if the owner itself
// is killed. With `lockFile` in place of `slot` the owner takes a lock file itself, which
// works on every OS.

import { spawn } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const OWNER = 'TTFP_BENCH_OWNER';
const REGISTRY = 'TTFP_BENCH_REGISTRY';
const PAUSED = 'TTFP_BENCH_PAUSED';

/**
 * Returns {paused: [{pid, name}]} in the worker, which runs under the slot's owner. Anywhere
 * else it runs this script again under the slot and exits with its status.
 */
export async function holdSlot(config) {
  if (process.env[OWNER] && process.env[OWNER] === String(process.ppid)) {
    return { paused: JSON.parse(process.env[PAUSED] ?? '[]') };
  }
  const owner = [process.execPath, SELF, 'owner', ...process.execArgv, ...process.argv.slice(1)];
  const [cmd, ...args] = config.slot ? [...config.slot, ...owner] : owner;
  const child = spawn(cmd, args, { stdio: 'inherit', env: { ...process.env, [OWNER]: '' } });
  // Ctrl+C reaches the whole group; the owner ends the run and cleans up, so wait for it.
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => {});
  const code = await new Promise((r) => child.on('exit', (c, s) => r(c ?? (s ? 1 : 0))));
  process.exit(code);
}

/** Notes, right after the spawn, a process the worker launched, so the slot's owner stops it. */
export function own(pid) {
  if (process.env[REGISTRY] && pid) appendFileSync(process.env[REGISTRY], JSON.stringify({ launched: pid }) + '\n');
}

/** Notes that a launched process has ended, so its number, if reused, is left alone. */
export function disown(pid) {
  if (process.env[REGISTRY] && pid) appendFileSync(process.env[REGISTRY], JSON.stringify({ ended: pid }) + '\n');
}

function registry(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

async function cleanup(os, file) {
  const entries = registry(file);
  const ended = new Set(entries.map((e) => e.ended).filter(Boolean));
  for (const e of entries) if (e.launched && !ended.has(e.launched)) { try { os.killTree(e.launched); } catch {} }
  for (const e of entries) if (e.paused) { try { os.resume(e.paused); } catch {} }
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Takes `path` as an exclusive lock, waiting while a live process holds it. Returns release(). */
async function lockFile(path) {
  for (;;) {
    try {
      const fd = openSync(path, 'wx');
      writeSync(fd, String(process.pid));
      closeSync(fd);
      return () => rmSync(path, { force: true });
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const holder = Number(readFileSync(path, 'utf8'));
      if (!holder || !alive(holder)) { rmSync(path, { force: true }); continue; }
      await sleep(1000);
    }
  }
}

async function owner(argv) {
  const { loadConfig } = await import('./config.mjs');
  const { adapter } = await import('../adapters/index.mjs');
  const config = loadConfig();
  const os = await adapter();
  const release = config.lockFile ? await lockFile(config.lockFile) : () => {};
  const dir = mkdtempSync(join(tmpdir(), 'ttfp-bench-slot-'));
  const file = join(dir, 'registry.jsonl');
  appendFileSync(file, '');
  const watchdog = spawn(process.execPath, [SELF, 'watch', String(process.pid), file], { stdio: 'ignore', detached: true });
  watchdog.unref();
  // Pause what the machine's list names, other than this run's own processes.
  const paused = [];
  if (config.pause?.length) {
    for (const [pid, p] of os.processes()) {
      if (!config.pause.includes(p.name) || pid === process.pid) continue;
      try {
        appendFileSync(file, JSON.stringify({ paused: pid, name: p.name }) + '\n');
        os.pause(pid);
        paused.push({ pid, name: p.name });
      } catch {}
    }
  }
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => {});
  const worker = spawn(process.execPath, argv, {
    stdio: 'inherit',
    env: { ...process.env, [OWNER]: String(process.pid), [REGISTRY]: file, [PAUSED]: JSON.stringify(paused) },
  });
  // The worker is stopped too if the owner dies first, so it never measures without the slot.
  appendFileSync(file, JSON.stringify({ launched: worker.pid }) + '\n');
  // The slot command holds the lock; if it dies the lock is gone, so the run stops.
  const parent = process.ppid;
  const guard = setInterval(() => { if (process.ppid !== parent) worker.kill('SIGKILL'); }, 500);
  const code = await new Promise((r) => worker.on('exit', (c, s) => r(c ?? (s ? 1 : 0))));
  clearInterval(guard);
  appendFileSync(file, JSON.stringify({ ended: worker.pid }) + '\n');
  await cleanup(os, file);
  try { process.kill(watchdog.pid); } catch {}
  rmSync(dir, { recursive: true, force: true });
  release();
  process.exit(code);
}

/** Waits for the owner to die and cleans up after it, if it did not itself. */
async function watch(ownerPid, file) {
  const { adapter } = await import('../adapters/index.mjs');
  const os = await adapter();
  while (alive(ownerPid)) await sleep(500);
  if (existsSync(file)) await cleanup(os, file);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, ...rest] = process.argv.slice(2);
  if (mode === 'owner') await owner(rest);
  else if (mode === 'watch') await watch(Number(rest[0]), rest[1]);
}
