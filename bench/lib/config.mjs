// This machine's facts, from the git-ignored local/bench.json.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * Where this machine's config lives: TTFP_BENCH_CONFIG, else this checkout's local/bench.json,
 * else the main checkout's, which a worktree shares (local/ is git-ignored, so a worktree
 * starts without one).
 */
export function configFile(env = process.env, root = ROOT) {
  if (env.TTFP_BENCH_CONFIG) return env.TTFP_BENCH_CONFIG;
  const own = join(root, 'local/bench.json');
  if (existsSync(own)) return own;
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
    if (basename(common) === '.git') return join(dirname(common), 'local/bench.json');
  } catch {}
  return own;
}

const FILE = configFile();

/** Where a matrix writes its records: bench/ beside the config, in that local/ folder. */
export const RECORDS = join(dirname(FILE), 'bench');

/**
 * {machine, slot | lockFile, maxOtherCores, pause, chrome?, ghostty?}. `slot` is the command
 * that takes the machine's test slot and runs its arguments while holding it, as
 * `lockf -k FILE`; `lockFile` is a file the harness locks itself, on any OS. `pause` names
 * processes to pause while a run holds the slot.
 */
export function loadConfig() {
  if (!existsSync(FILE)) throw new Error(`no ${FILE}; copy bench/bench.example.json there and fill it in`);
  const c = JSON.parse(readFileSync(FILE, 'utf8'));
  if (!c.machine) throw new Error(`${FILE} has no "machine"`);
  if (!c.slot && !c.lockFile) throw new Error(`${FILE} has neither "slot" nor "lockFile"`);
  const home = (s) => s.replace(/^~(?=[\\/])/, process.env.HOME ?? process.env.USERPROFILE);
  return {
    maxOtherCores: 1, pause: [], ...c,
    ...(c.slot && { slot: c.slot.map(home) }),
    ...(c.lockFile && { lockFile: home(c.lockFile) }),
  };
}
