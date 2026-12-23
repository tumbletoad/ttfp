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

// On a PR the checkout is a merge. Check the first parent before narrowing.
// New files, deletions and configuration can all change module resolution.
function affected(files, inputs) {
  const base = process.env.WEB_TEST_BASE;
  if (!base) return files;
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  const parent = git('rev-parse', '--verify', 'HEAD^');
  if (parent.status !== 0 || parent.stdout.trim() !== base) return files;
  const diff = git('diff-tree', '-r', '--no-relative', '--no-renames', '--ignore-submodules=none', base, 'HEAD', '--');
  if (diff.error || diff.status !== 0 || !diff.stdout.endsWith('\n')) return files;
  const allowed = /^(src\/.+\.(ts|wgsl)|test\/.+\.ts|tools\/.+\.mjs|README\.md|template\.html)$/;
  const changed = new Set();
  for (const line of diff.stdout.slice(0, -1).split('\n')) {
    const file = /^:100644 100644 [a-f0-9]+ [a-f0-9]+ M\tweb\/(.+)$/.exec(line)?.[1];
    if (!file || file === 'tools/test.mjs' || !allowed.test(file)) return files;
    changed.add(file);
  }

  // Follow imports even through modules optimized out of the bundle.
  // Tests that read files outside the graph (e.g. via node:fs) always run.
  return files.filter((file) => {
    const deps = new Set([`test/${file}`]);
    for (const path of deps) {
      if (changed.has(path) || !inputs[path]) return true;
      for (const dep of inputs[path].imports) {
        if (!dep.external) deps.add(dep.path);
        else if (dep.path !== 'node:test' && dep.path !== 'node:assert/strict') return true;
      }
    }
    return false;
  });
}

// Node sorts the paths before starting workers. Put the long fire simulations
// first so short checks can fill the gaps as workers finish.
const first = ['keep', 'feed', 'spray', 'tend', 'scene', 'wood', 'mechanics'];
const order = new Map(first.map((name, i) => [`${name}.test.ts`, i]));
const bundle = (file) => `${order.get(file) ?? 'z'}-${file.slice(0, -3)}`;

const wgsl = { name: 'wgsl', setup: (b) => b.onLoad({ filter: /\.wgsl$/ }, () => ({ contents: '', loader: 'text' })) };
const dir = join(root, 'test');
const out = mkdtempSync(join(tmpdir(), 'ttfp-web-test-'));
try {
  const files = readdirSync(dir).filter((f) => f.endsWith('.test.ts'));
  const { metafile } = await build({
    absWorkingDir: root, metafile: true,
    entryPoints: files.map((f) => ({ in: join(dir, f), out: bundle(f) })), outdir: out, outExtension: { '.js': '.mjs' },
    bundle: true, platform: 'node', format: 'esm', logLevel: 'warning', plugins: [wgsl],
  });
  const tests = affected(files, metafile.inputs);
  console.log(`Running ${tests.length} of ${files.length} test files`);
  if (tests.length) {
    const run = spawnSync(process.execPath, ['--test', ...tests.map((f) => join(out, `${bundle(f)}.mjs`))], { stdio: 'inherit' });
    process.exitCode = run.status ?? 1;
  }
} finally {
  rmSync(out, { recursive: true, force: true });
}
