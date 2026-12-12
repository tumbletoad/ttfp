// Runs a list of cells N times each, alternating them so drift favors none, and writes every
// record under local/bench/<timestamp>-<machine>[-<name>]/, beside the config. Each run takes
// the slot itself, so other lanes get their turn between runs.
//   node bench/matrix.mjs --cell "terminal low" --cell "web3d max --quality high" [--runs 5]
//                         [--passes both|screen|cost] [--retries 2] [--name NAME] [--into DIR]
//                         [-- run.mjs options for every cell]
// Idle power is measured once per folder, before anything of it launches, and every run of
// the folder subtracts that one sample: an idle taken after a batch reads a warm machine.
// `--into DIR` adds a batch to a folder and reuses its idle sample.
// A cell is a version, a size and any run.mjs options. The screen observer costs the
// compositor and the GPU some work, so by default each run of a cell is two passes: one
// with the observer for the screen numbers, one without it for the cost numbers
// (tables.mjs takes each from its pass).

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { loadConfig, lowDisk, RECORDS, ROOT } from './lib/config.mjs';
import { source } from './lib/build.mjs';
import { failedRecord, options } from './run.mjs';

/**
 * The folder's plan (matrix.json) with its one idle sample: the folder's own when it has
 * one, else `sample()` taken now, before anything of the folder launches. A sample under
 * other load is no baseline, and a run's own idle would be warm, so then no run gets one and
 * the records leave above-idle power empty. A folder of another machine is refused: its
 * idle is no baseline here.
 */
export function folderPlan(dir, sample, machine) {
  const file = join(dir, 'matrix.json');
  const plan = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { machine, idle: null, batches: [] };
  // A plan written before plans named their machine: the folder's records name it.
  if (!plan.machine) {
    const record = readdirSync(dir).find((f) => f.endsWith('.json') && f !== 'matrix.json');
    plan.machine = record ? JSON.parse(readFileSync(join(dir, record), 'utf8')).machine : machine;
  }
  if (plan.machine !== machine) throw new Error(`${dir} holds records of ${plan.machine}, not ${machine}`);
  plan.batches ??= [];
  if (!plan.idle) {
    const at = new Date().toISOString();
    try { plan.idle = { ...sample(), at }; } catch (e) { plan.idle = { clean: false, error: `the idle sample failed: ${e.message}`, at }; }
  }
  return plan;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      cell: { type: 'string', multiple: true }, runs: { type: 'string', default: '5' },
      passes: { type: 'string', default: 'both' },
      retries: { type: 'string', default: '2' }, name: { type: 'string' }, into: { type: 'string' }, help: { type: 'boolean' },
    },
  });
  if (values.help || !values.cell?.length) {
    console.log('node bench/matrix.mjs --cell "VERSION SIZE [run.mjs options]" [--cell ...] [--runs 5] [--passes both|screen|cost] [--retries 2] [--name NAME] [--into DIR] [-- options for every cell]');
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
  const dir = values.into ?? join(RECORDS, [stamp, config.machine, values.name].filter(Boolean).join('-'));
  mkdirSync(dir, { recursive: true });
  const run = (args) => {
    const low = lowDisk(config);
    if (low) {
      console.error(`stopped: ${low}. Continue with --into ${dir} once there is room.`);
      process.exit(1);
    }
    return spawnSync(process.execPath, [join(ROOT, 'bench/run.mjs'), ...args], { encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  };

  const planFile = join(dir, 'matrix.json');
  const plan = folderPlan(dir, () => JSON.parse(run(['--idle-only']).stdout), config.machine);
  const idleArg = ['--idle-power', plan.idle.clean ? String(plan.idle.powerW) : 'none'];
  const batch = plan.batches.length;
  plan.batches.push({ cells: values.cell, common: positionals, runs, passes, startedAt: new Date().toISOString(), order: [] });
  // Now, so an interrupted first run keeps the cold idle sample and the batch's number.
  writeFileSync(planFile, JSON.stringify(plan, null, 2) + '\n');
  console.error(`idle power ${plan.idle.clean ? `${plan.idle.powerW.toFixed(2)} W, sampled ${plan.idle.at}` : 'not clean, so no above-idle power'}; batch ${batch}; writing to ${dir}`);

  // ABBA order: forward in even rounds, backward in odd ones, so a steady drift cancels; the
  // two passes of a run alternate their order the same way.
  for (let r = 0; r < runs; r++) {
    const order = cells.flatMap((_, c) => passes.map((pass) => ({ c, pass })));
    if (r % 2) order.reverse();
    for (const { c, pass } of order) {
      const args = [...cells[c], '--screen', pass === 'screen' ? 'on' : 'off'];
      for (let attempt = 0; attempt <= Number(values.retries); attempt++) {
        const file = join(dir, `b${batch}-c${c}-r${r}-${pass}${attempt ? `-retry${attempt}` : ''}.json`);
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
        plan.batches[batch].order.push({ cell: c, run: r, pass, attempt, file: basename(file), valid: record.valid });
        console.error(`cell ${c} run ${r} ${pass}${attempt ? ` retry ${attempt}` : ''}: ${record.valid ? 'valid' : `invalid: ${record.invalidReasons.join('; ')}`}`);
        writeFileSync(planFile, JSON.stringify(plan, null, 2) + '\n');
        if (record.valid) break;
        // A recorder that missed its deadline held the slot for minutes; the cell is topped up
        // later with --into rather than retried now.
        if (record.invalidReasons.some((r) => r.includes('had not ended by its deadline'))) break;
        // Other load passes; give it a minute before the next attempt.
        if (attempt < Number(values.retries)) await new Promise((res) => setTimeout(res, 60000));
      }
    }
  }
  console.log(dir);
}
