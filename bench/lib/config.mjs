// This machine's facts, from the git-ignored local/bench.json.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
// TTFP_BENCH_CONFIG names another file, for the slot's own tests.
const FILE = process.env.TTFP_BENCH_CONFIG || join(ROOT, 'local/bench.json');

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
