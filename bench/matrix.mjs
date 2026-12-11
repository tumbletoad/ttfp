// Runs a list of cells N times each, alternating them so drift favors none, and writes every
// record under local/bench/<timestamp>/. Each run takes the slot itself, so other lanes get
// their turn between runs.
//   node bench/matrix.mjs --cell "terminal low" --cell "web2d max --quality high" [--runs 5]
//                         [--retries 2] [--name NAME] [-- run.mjs options for every cell]
// A cell is a version, a size and any run.mjs options.

import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig, ROOT } from './lib/config.mjs';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    cell: { type: 'string', multiple: true }, runs: { type: 'string', default: '5' },
    retries: { type: 'string', default: '2' }, name: { type: 'string' }, help: { type: 'boolean' },
  },
});
if (values.help || !values.cell?.length) {
  console.log('node bench/matrix.mjs --cell "VERSION SIZE [run.mjs options]" [--cell ...] [--runs 5] [--retries 2] [--name NAME] [-- options for every cell]');
  process.exit(values.help ? 0 : 2);
}
const cells = values.cell.map((c) => {
  const [version, size, ...rest] = c.split(/\s+/).filter(Boolean);
  return ['--version', version, '--size', size, ...rest, ...positionals];
});
const runs = Number(values.runs);
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const dir = join(ROOT, 'local/bench', values.name ? `${stamp}-${values.name}` : stamp);
mkdirSync(dir, { recursive: true });
const run = (args) => spawnSync(process.execPath, [join(ROOT, 'bench/run.mjs'), ...args], { encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'inherit'] });

// Idle power once before the batch, with nothing of ours running.
// A sample under other load is no baseline: then each run measures its own.
const sampled = JSON.parse(run(['--idle-only']).stdout);
const idle = sampled.otherCores <= loadConfig().maxOtherCores ? sampled : {};
const plan = { cells: values.cell, common: positionals, runs, idle: sampled, order: [] };
console.error(`idle power ${idle.powerW?.toFixed(2) ?? 'unavailable'} W; writing to ${dir}`);

// ABBA order: forward in even rounds, backward in odd ones, so a steady drift cancels.
for (let r = 0; r < runs; r++) {
  const order = cells.map((_, i) => i);
  if (r % 2) order.reverse();
  for (const c of order) {
    for (let attempt = 0; attempt <= Number(values.retries); attempt++) {
      const file = join(dir, `c${c}-r${r}${attempt ? `-retry${attempt}` : ''}.json`);
      const idleArg = idle.powerW !== undefined ? ['--idle-power', String(idle.powerW)] : [];
      const out = run([...cells[c], ...idleArg, '--out', file]);
      let record = null;
      try { record = JSON.parse(out.stdout); } catch {}
      plan.order.push({ cell: c, run: r, attempt, file: file.slice(dir.length + 1), valid: record?.valid ?? false, error: record ? undefined : `exit ${out.status}` });
      console.error(`cell ${c} run ${r}${attempt ? ` retry ${attempt}` : ''}: ${record ? (record.valid ? 'valid' : `invalid: ${record.invalidReasons.join('; ')}`) : `failed, exit ${out.status}`}`);
      writeFileSync(join(dir, 'matrix.json'), JSON.stringify(plan, null, 2) + '\n');
      if (record?.valid) break;
      // Other load passes; give it a minute before the next attempt.
      if (attempt < Number(values.retries)) await new Promise((r) => setTimeout(r, 60000));
    }
  }
}
console.log(dir);
