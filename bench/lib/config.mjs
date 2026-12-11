// This machine's facts, from the git-ignored local/bench.json, and the slot every run holds.

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const FILE = join(ROOT, 'local/bench.json');

/**
 * {machine, slot: [command...], maxOtherCores, chrome?, ghostty?}. `slot` is the command that
 * takes the machine's test slot and runs its arguments while holding it, as `lockf -k FILE`.
 */
export function loadConfig() {
  if (!existsSync(FILE)) throw new Error(`no ${FILE}; copy bench/bench.example.json there and fill it in`);
  const c = JSON.parse(readFileSync(FILE, 'utf8'));
  for (const key of ['machine', 'slot']) if (!c[key]) throw new Error(`${FILE} has no "${key}"`);
  return { maxOtherCores: 1, ...c, slot: c.slot.map((s) => s.replace(/^~(?=\/)/, process.env.HOME)) };
}

const HELD = 'TTFP_BENCH_SLOT';

/**
 * Runs this script again under the slot command unless it already holds the slot, so no
 * measurement starts without it. Returns only in the process that holds the slot.
 */
export function holdSlot(config) {
  if (process.env[HELD] === config.slot.join(' ') && parentIs(config.slot)) return;
  const [cmd, ...args] = config.slot;
  const r = spawnSync(cmd, [...args, process.execPath, ...process.execArgv, ...process.argv.slice(1)], {
    stdio: 'inherit',
    env: { ...process.env, [HELD]: config.slot.join(' ') },
  });
  process.exit(r.status ?? 1);
}

/** True when this process's parent is the slot command, which holds the lock while we run. */
function parentIs(slot) {
  try {
    const parent = execFileSync('ps', ['-o', 'command=', '-p', String(process.ppid)], { encoding: 'utf8' }).trim();
    return parent.startsWith(slot.join(' '));
  } catch {
    return false;
  }
}
