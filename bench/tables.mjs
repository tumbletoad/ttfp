// Turns folders of run records into tables: per cell the median, the range and the number
// of valid runs of each number. Invalid runs are counted, not used.
//   node bench/tables.mjs DIR [DIR...] [--json]
// A cell is what was asked: build, size, settings and workload, so a run that failed counts
// against the cell it was asked for. Screen numbers come only from the pass with the observer,
// app and cost numbers only from the pass without it; a missing pass leaves its columns empty.
// A cell gets a row per work its runs recorded (the recorder's schema, so a schema-1 GPU sum
// is never pooled with a schema-2 union, and `app.work.signature`, the settings that define
// the work as the app itself recorded them) and per thermal state where its runs have more
// than one. Cases asked alike whose recorded work differs, across builds or within one, are
// named in the notes: a build that does less work than another is not compared with it.
// Runs whose steps a second differ by more than 2 % take rows of their own. A cell whose
// work the ask fixes (`low` or `common`, pinned quality) gives, beside its rows, the
// settings in which another machine's work differed.

import { createHash } from 'node:crypto';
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
  ], levels: true },
  screen: { pass: 'screen', cols: [
    ['presents fps', 'screen.presents.fps'],
    ['present interval p50 ms', 'screen.presents.intervalMs.p50'], ['present interval p99 ms', 'screen.presents.intervalMs.p99'],
    ['frames fps', 'screen.frames.fps'], ['late', 'screen.frames.late'], ['dropped', 'screen.frames.dropped'],
    ['Chrome swaps fps', 'screen.chrome.fps'],
    ['fresh estimate fps', 'screen.freshEstimate.fps'],
  ], levels: true },
  cost: { pass: 'cost', cols: [
    ['app CPU %', 'cost.cpuPct.app'], ['host CPU %', 'cost.cpuPct.host'], ['compositor CPU %', 'cost.cpuPct.compositor'],
    ['app Minstr/frame', 'cost.counters.app.perFrame.minstructions'],
    ['GPU ms/frame', 'cost.gpuMsPerFrame.mean'], ['GPU p99 ms', 'cost.gpuMsPerFrame.p99'], ['GPU busy %', 'cost.gpuBusyPct'],
    ['power W', 'cost.powerW.total'], ['above idle W', 'cost.powerW.aboveIdle'], ['app MB', 'cost.memMB.app'], ['host MB', 'cost.memMB.host'],
  ] },
};

/** What was asked, on which machine, whatever the build. */
export const caseOf = (r) => [r.machine, r.version, r.case.size,
  `fps ${r.mode.fps}`, r.mode.quality && `quality ${r.mode.quality}`, r.mode.solver && `solver ${r.mode.solver}`, r.mode.glyphs,
  `seed ${r.mode.seed}`, `intensity ${r.mode.intensity}`, ...r.mode.flags.filter((f) => f !== 'screen' && f !== 'no-screen')]
  .filter(Boolean).join(' ');
/** Runs that measured the same thing: machine, version, build, size, settings and workload. */
export const cellOf = (r) => caseOf(r).replace(`${r.machine} ${r.version} `, `${r.machine} ${r.version} ${(r.commit?.slice(0, 8) ?? 'unbuilt') + (r.dirty ? '+' : '')} `);
/** The work a run recorded: its recorder and its signature, less the steps a second, which `stepRows` groups. */
export function workOf(r) {
  const { stepsPerS, ...sig } = r.app?.work?.signature ?? {};
  return { recorder: r.app?.recorder ?? null, ...sig };
}
/**
 * Runs whose solver steps a second lie within STEPS_TOLERANCE of the lowest of their group
 * did the same work a second, and share a row; further apart they did different work (30
 * and 60 steps a second are twice the work). Returns the groups, lowest first, as {min, max}.
 */
export const STEPS_TOLERANCE = 0.02;
export function stepRows(values) {
  const groups = [];
  for (const v of [...new Set(values)].sort((a, b) => a - b)) {
    const g = groups.at(-1);
    if (g && v <= g.min * (1 + STEPS_TOLERANCE)) g.max = v;
    else groups.push({ min: v, max: v });
  }
  return groups;
}
const stepsOf = (r) => r.app?.work?.signature?.stepsPerS;
const sameSteps = (a, b) => (!a || !b ? !a === !b : Math.max(a.min, b.min) <= Math.min(a.min, b.min) * (1 + STEPS_TOLERANCE));
/** The settings two rows' work differs in, steps a second within the tolerance aside. */
function workDiff(a, b) {
  const keys = [...new Set([...Object.keys(a.signature), ...Object.keys(b.signature)])];
  const diff = keys.filter((k) => JSON.stringify(a.signature[k]) !== JSON.stringify(b.signature[k]))
    .map((k) => `${k} ${JSON.stringify(a.signature[k])} vs ${JSON.stringify(b.signature[k])}`);
  if (!sameSteps(a.stepsPerS, b.stepsPerS)) diff.push(`steps/s ${a.stepsPerS?.min ?? '–'} vs ${b.stepsPerS?.min ?? '–'}`);
  return diff;
}
/**
 * A cell whose work is fixed by what was asked: the same build at the `low` or `common` size,
 * at a pinned quality on the web (the terminal has none), should do the same work on every
 * machine. Its cell without the machine, or null for any other cell.
 */
const acrossOf = (r) => (['low', 'common'].includes(r.case.size) && (r.version === 'terminal' || (r.mode.quality && r.mode.quality !== 'auto'))
  ? cellOf(r).replace(`${r.machine} `, '') : null);
const hashOf = (work) => createHash('sha1').update(JSON.stringify(work)).digest('hex').slice(0, 8);
export const passOf = (r) => (r.mode.flags.includes('screen') ? 'screen' : 'cost');
const get = (r, path) => {
  // Millions of instructions read better than raw counts.
  if (path.endsWith('.minstructions')) { const n = get(r, path.replace(/minstructions$/, 'instructions')); return typeof n === 'number' ? n / 1e6 : n; }
  return path.split('.').reduce((o, k) => o?.[k], r);
};
/** The quality levels, or for the terminal the frame rates, the runs of one pass attained. */
const levelsOf = (rs) => [...new Set(rs.flatMap((r) => r.app?.work?.levels ?? Object.keys(r.app?.work?.fpsTiers ?? {}).map((f) => `${f} fps`)))]
  .sort((a, b) => parseFloat(a) - parseFloat(b));

/** A run's thermal state; a run with no thermal reading is unknown, not nominal, whatever `throttled` says. */
const thermalOf = (r) => (!r.env?.thermal?.length ? 'unknown' : r.env.throttled ? 'throttled' : 'nominal');

/** One summary per cell, or per cell, recorder schema and thermal state where a cell has several. */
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
    const works = [...new Set(valid.map((r) => hashOf(workOf(r))))];
    const steps = stepRows(valid.map(stepsOf).filter((x) => typeof x === 'number'));
    const stepRow = (r) => steps.find((g) => stepsOf(r) >= g.min && stepsOf(r) <= g.max) ?? null;
    const states = [...new Set(valid.map(thermalOf))].sort();
    const parts = (works.length ? works : [null]).flatMap((w) => (steps.length > 1 ? steps : [null]).flatMap((g) => (states.length > 1 || states[0] === 'unknown' ? states : [null]).map((hot) => [
      [works.length > 1 && `work ${w}`, g && `steps/s ${g.min === g.max ? g.min : `${g.min}–${g.max}`}`, hot].filter(Boolean).join(', '),
      (r) => (w === null || hashOf(workOf(r)) === w) && (g === null || stepRow(r) === g) && (hot === null || thermalOf(r) === hot),
    ])));
    for (const [i, [label, keep]] of parts.entries()) {
      const mine = valid.filter(keep);
      if (i && !mine.length) continue;
      const invalid = i === 0 ? rs.filter((r) => !r.valid) : [];
      const byPass = { screen: mine.filter((r) => passOf(r) === 'screen'), cost: mine.filter((r) => passOf(r) === 'cost') };
      const mineSteps = mine.map(stepsOf).filter((x) => typeof x === 'number');
      out.push({
        cell: label ? `${cell} [${label}]` : cell,
        case: caseOf(rs[0]),
        machine: rs[0].machine,
        across: acrossOf(rs[0]),
        work: mine.length ? hashOf(workOf(mine[0])) : null,
        signature: mine.length ? workOf(mine[0]) : null,
        stepsPerS: mineSteps.length ? { min: Math.min(...mineSteps), max: Math.max(...mineSteps) } : null,
        runs: { screen: byPass.screen.length, cost: byPass.cost.length },
        invalid: invalid.length,
        throttled: states.length > 1 ? 0 : mine.filter((r) => r.env.throttled).length,
        reasons: [...new Set(invalid.flatMap((r) => r.invalidReasons))],
        screenUnavailable: [...new Set(byPass.screen.map((r) => r.screen.unavailable).filter(Boolean))],
        levels: { screen: levelsOf(byPass.screen), cost: levelsOf(byPass.cost) },
        numbers: Object.fromEntries(Object.values(COLUMNS).flatMap(({ pass, cols }) => cols.map(([, path]) => {
          const xs = byPass[pass].map((r) => get(r, path)).filter((x) => typeof x === 'number');
          return [path, xs.length ? { median: round(median(xs), 2), min: round(Math.min(...xs), 2), max: round(Math.max(...xs), 2), n: xs.length } : null];
        }))),
      });
    }
  }
  return out;
}

/**
 * Where cases asked alike recorded different work: per case, each other work's differing
 * settings against the first, and steps a second that spread by more than 1 % in a row.
 */
export function workNotes(summary) {
  const notes = [];
  const byCase = new Map();
  for (const s of summary) if (s.work) byCase.set(s.case, [...(byCase.get(s.case) ?? []), s]);
  for (const [c, rows] of byCase) {
    const first = rows[0];
    for (const s of rows.slice(1)) {
      const diff = workDiff(first, s);
      if (diff.length) notes.push(`${c}: ${s.cell} did other work than ${first.cell}: ${diff.join('; ')}`);
    }
  }
  for (const [c, rows] of byCase) {
    const steps = rows.filter((s) => s.stepsPerS).flatMap((s) => [s.stepsPerS.min, s.stepsPerS.max]);
    if (steps.length && Math.max(...steps) > Math.min(...steps) * 1.01) notes.push(`${c}: solver steps a second range ${Math.min(...steps)} to ${Math.max(...steps)}, more than 1 % apart`);
  }
  return notes;
}

/**
 * For each row of a cell whose work is fixed by what was asked (`acrossOf`), the settings in
 * which its work differs from the same cell's on another machine, as `on m: diff`.
 */
export function machineDiffs(summary) {
  const out = new Map();
  for (const s of summary) {
    if (!s.across || !s.work) continue;
    const diffs = summary.filter((o) => o.across === s.across && o.machine !== s.machine && o.work)
      .map((o) => [o.machine, workDiff(s, o)]).filter(([, d]) => d.length)
      .map(([m, d]) => `on ${m}: ${d.join('; ')}`);
    if (diffs.length) out.set(s, diffs);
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
  if (values.json) { const across = machineDiffs(summary); console.log(JSON.stringify(summary.map((s) => ({ ...s, unlikeOtherMachines: across.get(s) ?? [] })), null, 2)); return; }
  const fmt = (s) => (s ? (s.min === s.max ? `${s.median}` : `${s.median} (${s.min}–${s.max})`) : '–');
  const runs = (s, pass) => `${s.runs[pass]} ${pass} pass${s.invalid ? ` (+${s.invalid} invalid)` : ''}`;
  const across = machineDiffs(summary);
  for (const [name, { pass, cols, levels }] of Object.entries(COLUMNS)) {
    console.log(`\n### ${name}: median (range) over valid runs of the ${pass} pass\n`);
    const head = ['cell', 'runs', ...(levels ? ['levels'] : []), ...cols.map(([l]) => l), ...(across.size ? ['work unlike other machines'] : [])];
    console.log(`| ${head.join(' | ')} |`);
    console.log(`|${head.map(() => '---').join('|')}|`);
    for (const s of summary) {
      const row = [s.cell, runs(s, pass), ...(levels ? [s.levels[pass].join(', ') || '–'] : []), ...cols.map(([, p]) => fmt(s.numbers[p])),
        ...(across.size ? [across.get(s)?.join('<br>') ?? ''] : [])];
      console.log(`| ${row.join(' | ')} |`);
    }
  }
  const notes = summary.filter((s) => s.reasons.length || s.throttled || s.screenUnavailable.length);
  const work = workNotes(summary);
  if (notes.length || work.length) {
    console.log('\n### notes\n');
    for (const x of work) console.log(`- ${x}`);
    for (const s of notes) {
      if (s.throttled) console.log(`- ${s.cell}: ${s.throttled} valid runs throttled`);
      for (const x of s.screenUnavailable) console.log(`- ${s.cell}: screen unavailable: ${x}`);
      for (const x of s.reasons) console.log(`- ${s.cell}: invalid: ${x}`);
    }
  }
}
