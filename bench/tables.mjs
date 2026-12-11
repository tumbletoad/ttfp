// Turns folders of run records into tables: per cell the median, the range and the number
// of valid runs of each number. Invalid runs are counted, not used.
//   node bench/tables.mjs DIR [DIR...] [--json]
// A cell is the same build, size, settings and workload. A cell run in two passes takes its
// screen numbers from the pass with the observer and its app and cost numbers from the pass
// without it. A cell with both hot and cool runs gets a row per thermal state.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { median, round } from './lib/stats.mjs';

/** The numbers each table shows, as [label, path into the record], and the pass they come from. */
export const COLUMNS = {
  app: { pass: 'cost', cols: [
    ['fps', 'app.fps'], ['frame p50 ms', 'app.frameMs.p50'], ['frame p99 ms', 'app.frameMs.p99'],
    ['late', 'app.late'], ['dropped', 'app.dropped'], ['errors', 'app.errors'],
  ] },
  screen: { pass: 'screen', cols: [
    ['presents fps', 'screen.presents.fps'],
    ['frames fps', 'screen.frames.fps'], ['late', 'screen.frames.late'], ['dropped', 'screen.frames.dropped'],
    ['Chrome swaps fps', 'screen.chrome.fps'],
    ['fresh at most fps', 'screen.freshAtMost.fps'], ['dropped at least', 'screen.freshAtMost.droppedAtLeast'],
  ] },
  cost: { pass: 'cost', cols: [
    ['app CPU %', 'cost.cpuPct.app'], ['host CPU %', 'cost.cpuPct.host'], ['compositor CPU %', 'cost.cpuPct.compositor'],
    ['GPU ms/frame', 'cost.gpuMsPerFrame.mean'], ['GPU busy %', 'cost.gpuBusyPct'],
    ['power W', 'cost.powerW.total'], ['above idle W', 'cost.powerW.aboveIdle'], ['app MB', 'cost.memMB.app'], ['host MB', 'cost.memMB.host'],
  ] },
};

/** Runs that measured the same thing: machine, version, build, size, settings and workload. */
export const cellOf = (r) => [r.machine, r.version, (r.commit?.slice(0, 8) ?? 'unbuilt') + (r.dirty ? '+' : ''), r.case.size,
  `fps ${r.mode.fps}`, r.mode.quality && `quality ${r.mode.quality}`, r.mode.solver && `solver ${r.mode.solver}`, r.mode.glyphs,
  `seed ${r.mode.seed}`, `intensity ${r.mode.intensity}`, ...r.mode.flags.filter((f) => f !== 'screen' && f !== 'no-screen')]
  .filter(Boolean).join(' ');
export const passOf = (r) => (r.mode.flags.includes('screen') ? 'screen' : 'cost');
const get = (r, path) => path.split('.').reduce((o, k) => o?.[k], r);

/** One summary per cell, or per cell and thermal state when a cell has both. */
export function summarize(records) {
  const cells = new Map();
  for (const r of records) {
    const k = cellOf(r);
    if (!cells.has(k)) cells.set(k, []);
    cells.get(k).push(r);
  }
  const out = [];
  for (const [cell, rs] of cells) {
    const valid = rs.filter((r) => r.valid);
    const hot = valid.filter((r) => r.env.throttled);
    const split = hot.length && hot.length < valid.length;
    const parts = split ? [['nominal', (r) => !r.env.throttled], ['throttled', (r) => r.env.throttled]] : [[null, () => true]];
    for (const [i, [thermal, keep]] of parts.entries()) {
      const mine = valid.filter(keep);
      const invalid = i === 0 ? rs.filter((r) => !r.valid) : [];
      const byPass = { screen: mine.filter((r) => passOf(r) === 'screen'), cost: mine.filter((r) => passOf(r) === 'cost') };
      const from = (pass) => (byPass[pass].length ? byPass[pass] : byPass[pass === 'cost' ? 'screen' : 'cost']);
      out.push({
        cell: thermal ? `${cell} [${thermal}]` : cell,
        runs: { screen: byPass.screen.length, cost: byPass.cost.length },
        invalid: invalid.length,
        throttled: thermal ? 0 : mine.filter((r) => r.env.throttled).length,
        reasons: [...new Set(invalid.flatMap((r) => r.invalidReasons))],
        screenUnavailable: [...new Set(byPass.screen.map((r) => r.screen.unavailable).filter(Boolean))],
        numbers: Object.fromEntries(Object.values(COLUMNS).flatMap(({ pass, cols }) => cols.map(([, path]) => {
          const xs = from(pass).map((r) => get(r, path)).filter((x) => typeof x === 'number');
          return [path, xs.length ? { median: round(median(xs), 2), min: round(Math.min(...xs), 2), max: round(Math.max(...xs), 2), n: xs.length } : null];
        }))),
      });
    }
  }
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { json: { type: 'boolean' } } });
  if (!positionals.length) { console.log('node bench/tables.mjs DIR [DIR...] [--json]'); process.exit(2); }
  const records = positionals.flatMap((dir) => readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'matrix.json')
    .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8'))).filter((r) => r.schema?.startsWith('ttfp-bench-')));
  const summary = summarize(records);
  if (values.json) { console.log(JSON.stringify(summary, null, 2)); return; }
  const fmt = (s) => (s ? (s.min === s.max ? `${s.median}` : `${s.median} (${s.min}–${s.max})`) : '–');
  const runs = (s, pass) => {
    const n = s.runs[pass] || s.runs[pass === 'cost' ? 'screen' : 'cost'];
    return `${n}${s.runs.screen && s.runs.cost ? ` ${s.runs[pass] ? pass : (pass === 'cost' ? 'screen' : 'cost')} pass` : ''}${s.invalid ? ` (+${s.invalid} invalid)` : ''}`;
  };
  for (const [name, { pass, cols }] of Object.entries(COLUMNS)) {
    console.log(`\n### ${name}: median (range) over valid runs\n`);
    console.log(`| cell | runs | ${cols.map(([l]) => l).join(' | ')} |`);
    console.log(`|---|---|${cols.map(() => '---').join('|')}|`);
    for (const s of summary) console.log(`| ${s.cell} | ${runs(s, pass)} | ${cols.map(([, p]) => fmt(s.numbers[p])).join(' | ')} |`);
  }
  const notes = summary.filter((s) => s.reasons.length || s.throttled || s.screenUnavailable.length);
  if (notes.length) {
    console.log('\n### notes\n');
    for (const s of notes) {
      if (s.throttled) console.log(`- ${s.cell}: ${s.throttled} valid runs throttled`);
      for (const x of s.screenUnavailable) console.log(`- ${s.cell}: screen unavailable: ${x}`);
      for (const x of s.reasons) console.log(`- ${s.cell}: invalid: ${x}`);
    }
  }
}
