// Runs a list of cells N times each, alternating them so drift favors none, and writes every
// record under local/bench/<timestamp>/. Each run takes the slot itself, so other lanes get
// their turn between runs.
//   node bench/matrix.mjs --cell "terminal low" --cell "web2d max --quality high" [--runs 5]
//                         [--passes both|screen|cost] [--retries 2] [--name NAME]
//                         [-- run.mjs options for every cell]
// A cell is a version, a size and any run.mjs options. The screen observer costs the
// compositor and the GPU some work, so by default each run of a cell is two passes: one
// with the observer for the screen numbers, one without it for the cost numbers
// (tables.mjs takes each from its pass).

import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig, ROOT } from './lib/config.mjs';
import { source } from './lib/build.mjs';
import { failedRecord, options } from './run.mjs';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    cell: { type: 'string', multiple: true }, runs: { type: 'string', default: '5' },
    passes: { type: 'string', default: 'both' },
    retries: { type: 'string', default: '2' }, name: { type: 'string' }, help: { type: 'boolean' },
  },
});
if (values.help || !values.cell?.length) {
  console.log('node bench/matrix.mjs --cell "VERSION SIZE [run.mjs options]" [--cell ...] [--runs 5] [--passes both|screen|cost] [--retries 2] [--name NAME] [-- options for every cell]');
  process.exit(values.help ? 0 : 2);
}
const passes = { both: ['screen', 'cost'], screen: ['screen'], cost: ['cost'] }[values.passes];
if (!passes) throw new Error('--passes must be both, screen or cost');
const config = loadConfig();
const cells = values.cell.map((c) => {
  const [version, size, ...rest] = c.split(/\s+/).filter(Boolean);
  return ['--version', version, '--size', size, ...rest, ...positionals];
});
const runs = Number(values.runs);
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const dir = join(ROOT, 'local/bench', values.name ? `${stamp}-${values.name}` : stamp);
mkdirSync(dir, { recursive: true });
const run = (args) => spawnSync(process.execPath, [join(ROOT, 'bench/run.mjs'), ...args], { encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'inherit'] });

// Idle power once before the batch, with nothing of ours running. A sample under other
// load is no baseline: then each run measures its own.
let sampled = {};
try { sampled = JSON.parse(run(['--idle-only']).stdout); } catch {}
const idle = sampled.clean ? sampled : {};
const plan = { cells: values.cell, common: positionals, runs, passes, idle: sampled, order: [] };
console.error(`idle power ${idle.powerW?.toFixed(2) ?? 'unavailable'} W; writing to ${dir}`);

// ABBA order: forward in even rounds, backward in odd ones, so a steady drift cancels; the
// two passes of a run alternate their order the same way.
for (let r = 0; r < runs; r++) {
  const order = cells.flatMap((_, c) => passes.map((pass) => ({ c, pass })));
  if (r % 2) order.reverse();
  for (const { c, pass } of order) {
    const args = [...cells[c], '--screen', pass === 'screen' ? 'on' : 'off'];
    for (let attempt = 0; attempt <= Number(values.retries); attempt++) {
      const file = join(dir, `c${c}-r${r}-${pass}${attempt ? `-retry${attempt}` : ''}.json`);
      const idleArg = idle.powerW !== undefined ? ['--idle-power', String(idle.powerW)] : [];
      const out = run([...args, ...idleArg, '--out', file]);
      let record = null;
      try { record = JSON.parse(out.stdout); } catch {}
      if (!record) {
        // The run died before it wrote a record: write one for it, so the cell counts it.
        const o = options(args);
        let src = {};
        try { src = source(o.checkout); } catch {}
        record = failedRecord(o, config, `the run exited ${out.status ?? out.signal} without a record`, src);
        writeFileSync(file, JSON.stringify(record, null, 2) + '\n');
      }
      plan.order.push({ cell: c, run: r, pass, attempt, file: file.slice(dir.length + 1), valid: record.valid });
      console.error(`cell ${c} run ${r} ${pass}${attempt ? ` retry ${attempt}` : ''}: ${record.valid ? 'valid' : `invalid: ${record.invalidReasons.join('; ')}`}`);
      writeFileSync(join(dir, 'matrix.json'), JSON.stringify(plan, null, 2) + '\n');
      if (record.valid) break;
      // Other load passes; give it a minute before the next attempt.
      if (attempt < Number(values.retries)) await new Promise((res) => setTimeout(res, 60000));
    }
  }
}
console.log(dir);
