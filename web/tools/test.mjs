// Runs the unit tests in test/, which need no GPU: bundles each with esbuild and runs it
// with Node's own test runner.
//
//   node tools/test.mjs

import { build } from 'esbuild';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const wgsl = { name: 'wgsl', setup: (b) => b.onLoad({ filter: /\.wgsl$/ }, () => ({ contents: '', loader: 'text' })) };
const dir = join(root, 'test');
const out = mkdtempSync(join(tmpdir(), 'ttfp-web-test-'));
try {
  const files = readdirSync(dir).filter((f) => f.endsWith('.test.ts'));
  for (const f of files) {
    await build({ entryPoints: [join(dir, f)], bundle: true, platform: 'node', format: 'esm', outfile: join(out, f.replace(/\.ts$/, '.mjs')), logLevel: 'warning', plugins: [wgsl] });
  }
  const run = spawnSync(process.execPath, ['--test', ...files.map((f) => join(out, f.replace(/\.ts$/, '.mjs')))], { stdio: 'inherit' });
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(out, { recursive: true, force: true });
}
