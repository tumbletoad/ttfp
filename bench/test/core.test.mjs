import assert from 'node:assert/strict';
import { test } from 'node:test';
import { terminalApp, webApp } from '../lib/app.mjs';
import { freshEstimate } from '../lib/match.mjs';
import { cadence, spread } from '../lib/stats.mjs';
import { groups } from '../run.mjs';
import { cellOf, summarize } from '../tables.mjs';
import { lockFile } from '../lib/slot.mjs';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

test('a steady 1, 1, 2 vsync rhythm at 75 Hz is 56.25 fps and loses a 60 slot in every 16', () => {
  // 600 intervals span 800 vsyncs, 640 slots of 60: 40 never drawn, though no one gap is long.
  assert.deepEqual(cadence(at(repeat([1, 1, 2], 600)), 75, 60), { late: 40, dropped: 40 });
});

test('percentiles take the nearest rank', () => {
  assert.deepEqual(spread([1, 2, 3, 4, 100]), { p50: 3, p95: 100, p99: 100, max: 100 });
});

test('the fresh-frame estimate counts each write once at a constant lag, and no repeat', () => {
  // Ten writes 5 vsyncs apart, each shown 4 ms later and shown again a vsync after.
  const writes = Array.from({ length: 10 }, (_, k) => 1000 + k * 5 * V);
  const shown = [900, ...writes.flatMap((t) => [t + 4, t + 4 + V])];
  const r = freshEstimate(writes, shown, V, 950, 2000);
  assert.equal(r.count, 10);
  // A present with nothing written since the one before is never counted.
  assert.equal(freshEstimate([], shown, V, 950, 2000).count, 0);
});

test('the fresh-frame estimate is no bound when the lag varies', () => {
  // Six 60 fps writes shown at vsyncs 1, 2, 3, 5, 7, 8 of a 75 Hz display: all six are
  // fresh, yet no one lag explains them, and the estimate gives five.
  const writes = Array.from({ length: 6 }, (_, k) => k * (1000 / 60) + 1);
  const shown = [0, ...[1, 2, 3, 5, 7, 8].map((n) => n * V)];
  assert.equal(freshEstimate(writes, shown, V, 0, 200).count, 5);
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
function pageRecord({ start = STATE, end = start, events = [], frames, gpuMs = 2, gpuSumMs = 2 } = {}) {
  // Display frames at 75 Hz; the cap skips every fifth, and one drawn frame is missing.
  frames ??= Array.from({ length: 150 }, (_, i) => ({ t: i * V, drawn: i % 5 !== 4 && i !== 50, steps: 1, cpuMs: 0.1, gpuMs, gpuSumMs }));
  const frame = { sumMs: gpuSumMs, unionMs: gpuMs, overlapMs: gpuSumMs - gpuMs };
  return { schema: 2, seconds: 2, duration: 149 * V, startedAt: 10, frames, events, errors: [], clock: { isolated: true }, gpu: { quantumNs: 1, framesPartial: 0, frame }, start, end, fire: {} };
}
// `hz` is the display's refresh rate as the adapter measured it.
const ASKED = { viewport: [1280, 720], solver: '2d', hz: 75 };

test('the web record counts drawn frames and judges them against the cap', () => {
  const r = webApp(pageRecord(), 0, ASKED);
  assert.equal(r.app.frames, 119);
  assert.equal(r.app.late, 1);
  assert.equal(r.app.dropped, 1);
  assert.equal(r.gpuMs.mean, 2);
  assert.deepEqual(r.span, { from: 10, to: 2010 });
  assert.deepEqual(r.problems, []);
});

test('a web record without the display\'s refresh rate counts no late frames, and says so', () => {
  const r = webApp(pageRecord(), 0, { ...ASKED, hz: null });
  assert.equal(r.app.dropped, null);
  assert.match(r.problems.join(), /refresh rate is unknown/);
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
  assert.match(webApp({ schema: 2 }, 0, ASKED).problems.join(), /malformed/);
  assert.match(webApp(null, 0, ASKED).problems.join(), /malformed/);
});

test('a schema-1 web record, whose GPU time is a sum of passes, is refused', () => {
  const r = webApp({ ...pageRecord(), schema: 1 }, 0, ASKED);
  assert.equal(r.app, null);
  assert.match(r.problems.join(), /schema 1/);
});

test('with overlapping passes the GPU time is the union, and the sum keeps its own name', () => {
  // Two passes of 2 ms each that overlap by 1 ms: a union of 3 ms, a sum of 4.
  const r = webApp(pageRecord({ gpuMs: 3, gpuSumMs: 4 }), 0, ASKED);
  assert.equal(r.gpuMs.mean, 3);
  assert.equal(r.gpuMs.p99, 3);
  assert.equal(r.gpuMs.sumMean, 4);
  assert.deepEqual(r.gpuMs.recorder, { sumMs: 4, unionMs: 3, overlapMs: 1 });
  assert.equal(r.app.recorder, 'web-record-2');
});

test('the web cadence is set by the display, not by the page\'s own callbacks', () => {
  // Auto (no 60 cap) at 75 Hz, but the page's callbacks come every 1, 1, 2 vsyncs: 56.25 Hz.
  const times = at(repeat([1, 1, 2], 112)).filter((t) => t < 2000);
  const frames = times.map((t) => ({ t, drawn: true, steps: 1, cpuMs: 0.1, gpuMs: 2, gpuSumMs: 2 }));
  const r = webApp(pageRecord({ start: { ...STATE, fps: 'auto' }, frames }), 0, ASKED);
  assert.ok(r.app.work.rafHz < 57, `${r.app.work.rafHz}`);
  // 150 slots of 75 Hz in 2 s, about 113 frames.
  assert.ok(Math.abs(r.app.dropped - (150 - frames.length)) <= 2, `${r.app.dropped} dropped`);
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

test('tables leave a missing pass empty, and show the levels each pass attained', () => {
  const rec = (pass, over) => ({
    schema: 'ttfp-bench-1', machine: 'm', version: 'web2d', commit: 'abcdef12', dirty: false, case: { size: 'max' },
    mode: { fps: 'auto', quality: 'auto', solver: '2d', glyphs: null, seed: '1', intensity: 60, flags: [pass] },
    app: { recorder: 'web-record-2', fps: 60, work: { levels: [0, 1] } }, screen: { presents: { fps: 59, intervalMs: { p50: 13.3, p99: 26.7 } } },
    cost: { cpuPct: { app: 77 } }, env: { throttled: false }, valid: true, invalidReasons: [], ...over,
  });
  // Only a screen run: its 77% CPU must not stand in for the cost pass.
  const [row] = summarize([rec('screen')]);
  assert.equal(row.numbers['cost.cpuPct.app'], null);
  assert.equal(row.numbers['app.fps'], null);
  assert.equal(row.numbers['screen.presents.intervalMs.p99'].median, 26.7);
  assert.deepEqual(row.levels, { screen: [0, 1], cost: [] });
  // A schema-1 record is another row of the same cell, and a failed run counts in the cell.
  const old = rec('screen', { app: { recorder: 'web-record-1', fps: 30 } });
  const failed = rec('screen', { app: null, valid: false, invalidReasons: ['the run failed: x'] });
  assert.equal(cellOf(rec('screen')), cellOf(failed));
  const rows = summarize([rec('screen'), old, failed]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].invalid, 1);
  assert.ok(rows.every((r) => r.numbers['screen.presents.fps'].n === 1));
});

test('tables keep workloads and thermal states apart, and count runs that failed', () => {
  const rec = (over) => ({
    schema: 'ttfp-bench-1', machine: 'm', version: 'terminal', commit: 'abcdef12', dirty: false, case: { size: 'low' },
    mode: { fps: 'auto', quality: null, solver: 'cpu', glyphs: 'sextant', seed: '1', intensity: 60, flags: ['no-screen'] },
    app: { fps: 60 }, screen: {}, cost: {}, env: { throttled: false }, valid: true, invalidReasons: [], ...over,
  });
  assert.notEqual(cellOf(rec()), cellOf(rec({ mode: { ...rec().mode, seed: '2' } })));
  assert.equal(cellOf(rec()), cellOf(rec({ mode: { ...rec().mode, flags: ['no-screen'] } })));
  const rows = summarize([rec(), rec({ env: { throttled: true }, app: { fps: 50 } }), rec({ valid: false, invalidReasons: ['the run failed: x'] })]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].invalid, 1);
  assert.deepEqual(rows.map((r) => r.numbers['app.fps'].median), [60, 50]);
});

test('the portable lock is written whole, taken from a dead holder, and waited for from a live one', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ttfp-bench-test-'));
  const path = join(dir, 'lock');
  // Pid 1 runs with start "s1"; every other pid but ours is gone.
  const adapter = { identify: (pids) => Object.fromEntries(pids.map((p) => [p, p === 1 ? { start: 's1' } : p === process.pid ? { start: 'me' } : null])) };
  try {
    const release = await lockFile(adapter, path);
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { pid: process.pid, start: 'me' });
    release();
    assert.equal(existsSync(path), false);
    // A holder whose pid now names another process is stale.
    writeFileSync(path, JSON.stringify({ pid: 1, start: 'older' }));
    (await lockFile(adapter, path))();
    // A live holder is waited for.
    writeFileSync(path, JSON.stringify({ pid: 1, start: 's1' }));
    let got = false;
    const waiting = lockFile(adapter, path).then((r) => { got = true; return r; });
    await new Promise((ok) => setTimeout(ok, 1500));
    assert.equal(got, false);
    rmSync(path);
    (await waiting)();
    assert.equal(got, true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the macOS adapter exports everything the interface asks', async () => {
  assert.deepEqual(check(await import('../adapters/macos.mjs')), []);
});
