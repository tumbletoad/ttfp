// Turns a folder of run records into tables: per cell the median, the range and the number
// of valid runs of each number. Invalid runs are counted, not used.
//   node bench/tables.mjs DIR [DIR...] [--json]

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { median, round } from './lib/stats.mjs';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { json: { type: 'boolean' } } });
if (!positionals.length) { console.log('node bench/tables.mjs DIR [DIR...] [--json]'); process.exit(2); }

/** The numbers each table shows, as [label, path into the record]. */
export const COLUMNS = {
  app: [
    ['fps', 'app.fps'], ['frame p50 ms', 'app.frameMs.p50'], ['frame p99 ms', 'app.frameMs.p99'],
    ['late', 'app.late'], ['dropped', 'app.dropped'], ['errors', 'app.errors'],
  ],
  screen: [
    ['fps', 'screen.fps'], ['interval p50 ms', 'screen.intervalMs.p50'], ['interval p99 ms', 'screen.intervalMs.p99'],
    ['late', 'screen.late'], ['dropped', 'screen.dropped'],
  ],
  cost: [
    ['app CPU %', 'cost.cpuPct.app'], ['host CPU %', 'cost.cpuPct.host'], ['compositor CPU %', 'cost.cpuPct.compositor'],
    ['GPU ms/frame', 'cost.gpuMsPerFrame.mean'], ['GPU busy %', 'cost.gpuBusyPct'],
    ['power W', 'cost.powerW.total'], ['above idle W', 'cost.powerW.aboveIdle'], ['app MB', 'cost.memMB.app'], ['host MB', 'cost.memMB.host'],
  ],
};

const records = positionals.flatMap((dir) => readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'matrix.json')
  .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8'))).filter((r) => r.schema?.startsWith('ttfp-bench-')));

/** Runs that measured the same thing: machine, version, commit, size and mode. */
const key = (r) => [r.machine, r.version, r.commit.slice(0, 8) + (r.dirty ? '+' : ''), r.case.size,
  `fps ${r.mode.fps}`, r.mode.quality && `quality ${r.mode.quality}`, r.mode.glyphs, ...r.mode.flags].filter(Boolean).join(' ');

const cells = new Map();
for (const r of records) {
  const k = key(r);
  if (!cells.has(k)) cells.set(k, { valid: [], invalid: 0, throttled: 0, reasons: new Set() });
  const c = cells.get(k);
  if (r.valid) { c.valid.push(r); if (r.env.throttled) c.throttled++; } else { c.invalid++; r.invalidReasons.forEach((x) => c.reasons.add(x)); }
}

const get = (r, path) => path.split('.').reduce((o, k) => o?.[k], r);
const summary = [...cells].map(([cell, c]) => ({
  cell, runs: c.valid.length, invalid: c.invalid, throttled: c.throttled, reasons: [...c.reasons],
  screenUnavailable: [...new Set(c.valid.map((r) => r.screen.unavailable).filter(Boolean))],
  numbers: Object.fromEntries(Object.values(COLUMNS).flat().map(([label, path]) => {
    const xs = c.valid.map((r) => get(r, path)).filter((x) => typeof x === 'number');
    return [path, xs.length ? { median: round(median(xs), 2), min: round(Math.min(...xs), 2), max: round(Math.max(...xs), 2), n: xs.length } : null];
  })),
}));

if (values.json) { console.log(JSON.stringify(summary, null, 2)); process.exit(0); }

const fmt = (s) => (s ? (s.min === s.max ? `${s.median}` : `${s.median} (${s.min}–${s.max})`) : '–');
for (const [name, cols] of Object.entries(COLUMNS)) {
  console.log(`\n### ${name}: median (range) over valid runs\n`);
  console.log(`| cell | runs | ${cols.map(([l]) => l).join(' | ')} |`);
  console.log(`|---|---|${cols.map(() => '---').join('|')}|`);
  for (const s of summary) console.log(`| ${s.cell} | ${s.runs}${s.invalid ? ` (+${s.invalid} invalid)` : ''} | ${cols.map(([, p]) => fmt(s.numbers[p])).join(' | ')} |`);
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
