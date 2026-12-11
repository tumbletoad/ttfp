import assert from 'node:assert/strict';
import { test } from 'node:test';
import { terminalApp, webApp } from '../lib/app.mjs';
import { freshAtMost } from '../lib/match.mjs';
import { cadence, spread } from '../lib/stats.mjs';
import { groups } from '../run.mjs';
import { cellOf, summarize } from '../tables.mjs';
import { check } from '../adapters/interface.mjs';
import { table } from '../lib/xctrace.mjs';

const V = 1000 / 75;

/** Frame times from intervals in vsyncs, starting at 0. */
const at = (vsyncs) => vsyncs.reduce((t, q) => [...t, t.at(-1) + q * V], [0]);
const repeat = (pattern, n) => Array.from({ length: n }, (_, i) => pattern[i % pattern.length]);

test('60 on a 75 Hz display: its own 1, 1, 1, 2 vsync rhythm is neither late nor dropped, from any phase', () => {
  assert.deepEqual(cadence(at(repeat([1, 1, 1, 2], 400)), 75, 60), { late: 0, dropped: 0 });
  assert.deepEqual(cadence(at(repeat([2, 1, 1, 1], 400)), 75, 60), { late: 0, dropped: 0 });
});

test('a gap of three vsyncs at 60 on 75 Hz is one late frame and one dropped', () => {
  assert.deepEqual(cadence(at([1, 1, 3, 1]), 75, 60), { late: 1, dropped: 1 });
});

test('a display-rate app misses a frame for every extra vsync', () => {
  assert.deepEqual(cadence(at([1, 2, 4]), 75, 75), { late: 2, dropped: 4 });
});

test('30 on 75 Hz alternates 2 and 3 vsyncs without a late frame', () => {
  assert.deepEqual(cadence(at(repeat([2, 3], 400)), 75, 30), { late: 0, dropped: 0 });
});

test('a steady 37.5 against a 60 target on 75 Hz drops what it never drew', () => {
  // Every interval is two vsyncs, which the 60 cadence allows one at a time; over a second
  // 60 slots pass and 37.5 frames come.
  const times = at(repeat([2], 75));
  const { late, dropped } = cadence(times, 75, 60, 0, 2000);
  assert.ok(Math.abs(dropped - (120 - 76)) <= 1, `${dropped} dropped`);
  assert.ok(late > 30, `${late} late`);
});

test('a screen frozen at either edge of the span counts its missed slots', () => {
  const times = at(repeat([1, 1, 1, 2], 80)).map((t) => t + 300);
  const end = times.at(-1);
  assert.ok(cadence(times, 75, 60, 0, end + 5).dropped >= 17, 'frozen start');
  assert.ok(cadence(times, 75, 60, 295, end + 300).dropped >= 17, 'frozen end');
  assert.equal(cadence(times, 75, 60, 295, end + 5).dropped, 0);
});

test('percentiles take the nearest rank', () => {
  assert.deepEqual(spread([1, 2, 3, 4, 100]), { p50: 3, p95: 100, p99: 100, max: 100 });
});

test('the fresh-frame bound never falls below the fresh frames, however the repeats fall', () => {
  // Ten writes 5 vsyncs apart; every other update is lost, and a repeat present comes a vsync
  // after each shown one and when each lost write was due. Five presents are fresh.
  const writes = Array.from({ length: 10 }, (_, k) => 1000 + k * 5 * V);
  const shown = [900];
  // The present 4 ms after an odd write shows the frame before it again.
  writes.forEach((t) => shown.push(t + 4, t + 4 + V));
  shown.sort((a, b) => a - b);
  const r = freshAtMost(writes, shown, V, 950, 2000);
  assert.ok(r.count >= 5, `${r.count}`);
  assert.ok(r.count <= 10);
  // A present with nothing written since the one before is never counted.
  assert.equal(freshAtMost([], shown, V, 950, 2000).count, 0);
});

test('xctrace tables resolve values written once and referred to after', () => {
  const xml = `<trace-query-result><node><schema name="t"><col><mnemonic>start</mnemonic></col><col><mnemonic>event-label</mnemonic></col></schema>
<row><start-time id="1" fmt="00:00.001">1000</start-time><narrative id="2" fmt="Surface 1 (ghostty (42):Frame 1:Surface 9)"><process id="3" fmt="ghostty (42)">42</process></narrative></row>
<row><start-time id="4" fmt="00:00.002">2000</start-time><narrative ref="2"/></row>
<row><sentinel/><sentinel/></row></node></trace-query-result>`;
  const rows = table(xml);
  assert.equal(rows.length, 3);
  assert.equal(rows[1].start.text, '2000');
  assert.equal(rows[1]['event-label'].fmt, 'Surface 1 (ghostty (42):Frame 1:Surface 9)');
});

/** A ttfp-record-1 file: frames every 16.67 ms from `began`, at 60. */
function ttfpRecord({ n = 300, sizes = [{ frame: 0, cells: [120, 40], glyphs: 'sextant', pixels: [240, 120], grid: [160, 80] }], missedAt = {}, fps = () => 60 } = {}) {
  const done = Array.from({ length: n }, (_, i) => 50 + i * (1000 / 60));
  return {
    schema: 'ttfp-record-1', started_unix_ms: 1_000_000, ended: 'seconds', errors: [], sizes,
    start: { seed: '1' },
    frames: {
      done_ms: done, busy_ms: done.map(() => 3), fps: done.map((_, i) => fps(i)), steps: done.map(() => 1),
      bytes: done.map(() => 1000), missed: done.map((_, i) => missedAt[i] ?? 0),
    },
  };
}

test('the terminal record is cut to the measured span', () => {
  const r = terminalApp(ttfpRecord({ missedAt: { 10: 2, 150: 1 } }), 1_001_000, 1_003_000);
  assert.ok(Math.abs(r.app.frames - 120) <= 1, `${r.app.frames} frames in 2 s at 60`);
  assert.equal(r.app.late, 1);
  assert.equal(r.app.dropped, 1);
  assert.deepEqual(r.cells, [120, 40]);
  assert.deepEqual(r.problems, []);
});

test('the terminal\'s tiers are its own record\'s, each from the write that began it', () => {
  // Auto: 60 for 100 frames, 30 after; the span covers both.
  const r = terminalApp(ttfpRecord({ fps: (i) => (i < 100 ? 60 : 30) }), 1_001_000, 1_004_000);
  assert.deepEqual(r.tiers.map((t) => t.fps), [60, 30]);
  assert.equal(r.tiers[1].from, 1_000_000 + 50 + 100 * (1000 / 60));
  assert.equal(r.app.work.tierChanges, 1);
});

test('a terminal that changed size inside the span is reported', () => {
  const sizes = [
    { frame: 0, cells: [49, 18], glyphs: 'sextant', pixels: [98, 54], grid: [64, 36] },
    { frame: 100, cells: [120, 40], glyphs: 'sextant', pixels: [240, 120], grid: [160, 80] },
  ];
  assert.match(terminalApp(ttfpRecord({ sizes }), 1_001_000, 1_003_000).problems.join(), /changed size/);
  assert.deepEqual(terminalApp(ttfpRecord({ sizes }), 1_002_000, 1_004_000).problems, []);
});

const STATE = { fps: '60', quality: 'high', level: 0, scale: 1, canvas: [1280, 720], viewport: [1280, 720], dpr: 2, grid: [832, 384], slices: 7, visibility: 'visible', meter: false, timed: true };
function pageRecord({ start = STATE, end = start, events = [], frames } = {}) {
  // Display frames at 75 Hz; the cap skips every fifth, and one drawn frame is missing.
  frames ??= Array.from({ length: 150 }, (_, i) => ({ t: i * V, drawn: i % 5 !== 4 && i !== 50, steps: 1, cpuMs: 0.1, gpuMs: 2 }));
  return { schema: 1, seconds: 2, duration: 149 * V, startedAt: 10, frames, events, errors: [], clock: { isolated: true }, gpu: { quantumNs: 1, framesPartial: 0 }, start, end, fire: {} };
}
const ASKED = { viewport: [1280, 720], solver: '2d' };

test('the web record counts drawn frames and judges them against the cap', () => {
  const r = webApp(pageRecord(), 0, ASKED);
  assert.equal(r.app.frames, 119);
  assert.equal(r.app.late, 1);
  assert.equal(r.app.dropped, 1);
  assert.equal(r.gpuMs.mean, 2);
  assert.deepEqual(r.span, { from: 10, to: 2010 });
  assert.deepEqual(r.problems, []);
});

test('a web record from another solver than the one asked is a problem', () => {
  // The 2D build names no solver; asked for 3D, it must not pass as 3D.
  assert.match(webApp(pageRecord(), 0, { ...ASKED, solver: '3d' }).problems.join(), /2d solver, not the 3d/);
  const three = { ...STATE, solver: '3d', volume: [288, 128, 64] };
  const r = webApp(pageRecord({ start: three }), 0, { ...ASKED, solver: '3d' });
  assert.deepEqual(r.problems, []);
  assert.equal(r.solver, '3d');
  assert.deepEqual(r.volume, [288, 128, 64]);
});

test('a web page resized during the span is a problem, though it started and ended at the size', () => {
  const resized = { t: 500, frame: 37, kind: 'state', ...STATE, viewport: [1000, 600] };
  const back = { t: 900, frame: 67, kind: 'state', ...STATE };
  assert.match(webApp(pageRecord({ events: [resized, back] }), 0, ASKED).problems.join(), /1000x600/);
});

test('a malformed web record is a problem, not a crash', () => {
  assert.match(webApp({ schema: 1 }, 0, ASKED).problems.join(), /malformed/);
});

test('the CPU groups are disjoint: the app and its host are not charged to the harness too', () => {
  // owner 1 -> worker 2 -> chrome 3 -> renderer 4, gpu 5; worker -> xctrace 6; WindowServer 7.
  const tree = [[1, 0], [2, 1], [3, 2], [4, 3], [5, 3], [6, 2], [7, 0], [8, 0]];
  const procs = new Map(tree.map(([pid, ppid]) => [pid, { ppid, cpuS: 0, name: '', command: '' }]));
  const g = groups(procs, { app: [4], host: [3, 5], compositor: [7], harnessRoot: 1, observer: [8] });
  assert.deepEqual(g, { app: [4], host: [3, 5], compositor: [7], harness: [1, 2, 6, 8] });
  const all = Object.values(g).flat();
  assert.equal(new Set(all).size, all.length);
});

test('tables keep workloads and thermal states apart, and count runs that failed', () => {
  const rec = (over) => ({
    schema: 'ttfp-bench-1', machine: 'm', version: 'terminal', commit: 'abcdef12', dirty: false, case: { size: 'low' },
    mode: { fps: 'auto', quality: null, solver: 'cpu', glyphs: 'sextant', seed: '1', intensity: 60, flags: ['screen'] },
    app: { fps: 60 }, screen: {}, cost: {}, env: { throttled: false }, valid: true, invalidReasons: [], ...over,
  });
  assert.notEqual(cellOf(rec()), cellOf(rec({ mode: { ...rec().mode, seed: '2' } })));
  assert.equal(cellOf(rec()), cellOf(rec({ mode: { ...rec().mode, flags: ['no-screen'] } })));
  const rows = summarize([rec(), rec({ env: { throttled: true }, app: { fps: 50 } }), rec({ valid: false, invalidReasons: ['the run failed: x'] })]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].invalid, 1);
  assert.deepEqual(rows.map((r) => r.numbers['app.fps'].median), [60, 50]);
});

test('the macOS adapter exports everything the interface asks', async () => {
  assert.deepEqual(check(await import('../adapters/macos.mjs')), []);
});
