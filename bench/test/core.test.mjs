import assert from 'node:assert/strict';
import { test } from 'node:test';
import { terminalApp, webApp } from '../lib/app.mjs';
import { newContent } from '../lib/match.mjs';
import { cadence, spread } from '../lib/stats.mjs';
import { table } from '../lib/xctrace.mjs';

const V = 1000 / 75;

test('60 on a 75 Hz display: its own 1, 1, 1, 2 vsync rhythm is neither late nor dropped', () => {
  const steady = Array.from({ length: 40 }, (_, i) => (i % 4 === 3 ? 2 : 1) * V);
  assert.deepEqual(cadence(steady, 75, 60), { late: 0, dropped: 0 });
});

test('a gap of three vsyncs at 60 on 75 Hz is one late frame and one dropped', () => {
  assert.deepEqual(cadence([V, V, 3 * V, V], 75, 60), { late: 1, dropped: 1 });
});

test('a display-rate app misses a frame for every extra vsync', () => {
  assert.deepEqual(cadence([V, 2 * V, 4 * V], 75, 75), { late: 2, dropped: 4 });
});

test('30 on 75 Hz alternates 2 and 3 vsyncs without a late frame', () => {
  assert.deepEqual(cadence([2 * V, 3 * V, 2 * V, 3 * V], 75, 30), { late: 0, dropped: 0 });
});

test('percentiles take the nearest rank', () => {
  assert.deepEqual(spread([1, 2, 3, 4, 100]), { p50: 3, p95: 100, p99: 100, max: 100 });
});

test('screen frames that repeat the last frame do not count as new, and replaced frames do', () => {
  // The app writes every 5 vsyncs; the screen shows each write 4 ms later and again a vsync after.
  const app = [0, 1, 2, 3, 4, 5].map((k) => 100 + k * 5 * V);
  const shown = app.flatMap((t) => [t + 4, t + 4 + V]);
  const r = newContent(app, shown, V);
  // Each write is one new frame and its repeat is not; the first screen frame opens the span.
  assert.ok(r.times.length >= 5 && r.times.length <= 6, `${r.times.length} new frames`);
  assert.equal(r.times.length + r.duplicates, shown.length - 1);
  assert.equal(r.coalesced, 0);
  // Writes every 3 vsyncs, each shown at the vsync after it; one write comes 1 ms after
  // another and is replaced before any screen frame shows it.
  const writes = Array.from({ length: 60 }, (_, k) => 1000 + k * 3 * V + 2);
  writes.splice(30, 0, writes[29] + 1);
  const seen = [...new Set(writes.map((t) => Math.ceil((t + 3) / V) * V))];
  const r2 = newContent(writes, seen, V);
  assert.equal(r2.coalesced, 1);
  assert.equal(r2.times.length, seen.length - 1);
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
function ttfpRecord({ n = 300, sizes = [{ frame: 0, cells: [120, 40], glyphs: 'sextant', pixels: [240, 120], grid: [160, 80] }], missedAt = {} } = {}) {
  const done = Array.from({ length: n }, (_, i) => 50 + i * (1000 / 60));
  return {
    schema: 'ttfp-record-1', started_unix_ms: 1_000_000, ended: 'seconds', errors: [], sizes,
    start: { seed: '1' },
    frames: {
      done_ms: done, busy_ms: done.map(() => 3), fps: done.map(() => 60), steps: done.map(() => 1),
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

test('a terminal that changed size inside the span is reported', () => {
  const sizes = [
    { frame: 0, cells: [49, 18], glyphs: 'sextant', pixels: [98, 54], grid: [64, 36] },
    { frame: 100, cells: [120, 40], glyphs: 'sextant', pixels: [240, 120], grid: [160, 80] },
  ];
  assert.match(terminalApp(ttfpRecord({ sizes }), 1_001_000, 1_003_000).problems.join(), /changed size/);
  assert.deepEqual(terminalApp(ttfpRecord({ sizes }), 1_002_000, 1_004_000).problems, []);
});

test('the web record counts drawn frames and judges them against the cap', () => {
  const state = { fps: '60', quality: 'high', level: 0, scale: 1, canvas: [1280, 720], viewport: [1280, 720], dpr: 2, grid: [832, 384], slices: 7, visibility: 'visible' };
  // Display frames at 75 Hz; the cap skips every fifth, and one drawn frame is missing.
  const frames = Array.from({ length: 150 }, (_, i) => ({ t: i * V, drawn: i % 5 !== 4 && i !== 50, steps: 1, cpuMs: 0.1, gpuMs: 2 }));
  const rec = { schema: 1, seconds: 2, startedAt: 10, frames, events: [], errors: [], clock: { isolated: true }, gpu: { quantumNs: 1 }, start: state, end: state, fire: {} };
  const r = webApp(rec, 0);
  assert.equal(r.app.frames, 119);
  assert.equal(r.app.late, 1);
  assert.equal(r.app.dropped, 1);
  assert.equal(r.gpuMs.mean, 2);
  assert.deepEqual(r.problems, []);
});
