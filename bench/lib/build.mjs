// Builds the checkout under test in release mode and names its commit.

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

// Bounded, as the run holds the machine's slot while it builds: 30 minutes covers a cold build.
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32', windowsHide: true, timeout: 30 * 60_000, killSignal: 'SIGKILL' });

export function source(checkout) {
  const commit = run('git', ['rev-parse', 'HEAD'], checkout).trim();
  const dirty = run('git', ['status', '--porcelain'], checkout).trim() !== '';
  return { commit, dirty };
}

/** Builds and returns what to launch: the ttfp binary, or the built page. */
export function build(version, checkout) {
  if (version === 'terminal') {
    // Older checkouts have the crate at the root. Build and launch from the
    // same target even if the caller has set CARGO_TARGET_DIR.
    const crate = existsSync(join(checkout, 'terminal/Cargo.toml')) ? join(checkout, 'terminal') : checkout;
    run('cargo', ['build', '--release', '--quiet', '--target-dir', 'target'], crate);
    const bin = join(crate, 'target/release', process.platform === 'win32' ? 'ttfp.exe' : 'ttfp');
    if (!existsSync(bin)) throw new Error(`no binary at ${bin}`);
    return { bin };
  }
  const web = join(checkout, 'web');
  if (!existsSync(join(web, 'node_modules'))) run('npm', ['ci', '--silent'], web);
  run('npm', ['run', 'build', '--silent'], web);
  const page = join(web, 'dist/index.html');
  if (!existsSync(page)) throw new Error(`no page at ${page}`);
  return { page };
}
