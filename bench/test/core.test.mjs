import assert from 'node:assert/strict';
import { test } from 'node:test';
import { terminalApp, webApp } from '../lib/app.mjs';
import { freshEstimate } from '../lib/match.mjs';
import { cadence, inSpan, spread } from '../lib/stats.mjs';
import { countersOf, fillsDisplay, groups, measure, niceProblem, options, screenOf, throttledOf } from '../run.mjs';
import { exitBy } from '../lib/exit.mjs';
import { folderPlan } from '../matrix.mjs';
import { configFile, lowDisk } from '../lib/config.mjs';
import { cellOf, machineDiffs, summarize, workNotes } from '../tables.mjs';
import { lockFile, takeSlot } from '../lib/slot.mjs';
import { deadline, sizeWindow } from '../lib/web.mjs';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { check } from '../adapters/interface.mjs';
import { table } from '../lib/xctrace.mjs';

const V = 1000 / 75;
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** Frame times from intervals in vsyncs, starting at 0. */
const at = (vsyncs) => vsyncs.reduce((t, q) => [...t, t.at(-1) + q * V], [0]);
const repeat = (pattern, n) => Array.from({ length: n }, (_, i) => pattern[i % pattern.length]);

/** Unsnapped times: `n` frames every `period` ms from `start`. */
const even = (n, period, start = 0) => Array.from({ length: n }, (_, i) => start + i * period);
const P60 = 1000 / 60;

// The cadence table: each case with the value its definition gives, worked out by hand.
// Snapped cases are on a 75 Hz display (vsync V = 13.33 ms); a perfect 60 there shows
// intervals of 1 and 2 vsyncs, so the late limit is 2.5 vsyncs.
const CASES = [
  // 1,200 even 60 fps app times over 20 s: no slot of 60 is missed. At 75 the 19,983 ms
  // from first to last hold 1,499 slots and 1,199 intervals came: 300 dropped, and no
  // single interval passes 1.5 periods (20 ms), so none is late.
  ['even 60 against 60', even(1200, P60), { rate: 60 }, { late: 0, dropped: 0 }],
  ['even 60 against 75', even(1200, P60), { rate: 75 }, { late: 0, dropped: 300 }],
  // The display's own 4-of-5 rhythm for 60, from either phase.
  ['1,1,1,2 against 60', at(repeat([1, 1, 1, 2], 400)), { rate: 60, quantum: V }, { late: 0, dropped: 0 }],
  ['2,1,1,1 against 60', at(repeat([2, 1, 1, 1], 400)), { rate: 60, quantum: V }, { late: 0, dropped: 0 }],
  // 600 intervals over 800 vsyncs, 10,667 ms: 640 slots of 60.
  ['1,1,2 x 600 against 60', at(repeat([1, 1, 2], 600)), { rate: 60, quantum: V }, { late: 0, dropped: 40 }],
  // Every second vsync for 2 s: 74 intervals over 148 vsyncs, 1,973 ms, 118 slots of 60:
  // 44 dropped, one short of the 45 a perfect 60 on 75 Hz must show in [0, 2000) (120 less
  // the 75 that came), as a snapped stretch can be. The run is dropping at its end, so only
  // the last frame places the slot after it, which may be shown at 2,000 ms: none added.
  ['steady 37.5 against 60', at(repeat([2], 74)), { rate: 60, quantum: V, from: 0, to: 2000 }, { late: 0, dropped: 44 }],
  // A perfect 60 with one 100 ms interval: six periods where one was due, 5 dropped, 1 late.
  ['one 100 ms stall in 60', [...even(300, P60), ...even(300, P60, 299 * P60 + 100)], { rate: 60 }, { late: 1, dropped: 5 }],
  ['30 on 75 Hz, 2 and 3 vsyncs', at(repeat([2, 3], 400)), { rate: 30, quantum: V }, { late: 0, dropped: 0 }],
  ['75 at 75 with 1, 2, 4 vsyncs', at([1, 2, 4]), { rate: 75, quantum: V }, { late: 2, dropped: 4 }],
  // Frozen for 300 ms before the first frame. The first frames place their slots between
  // 10 and 13 ms before the first is shown; 17 slots of 60 fit before that and after 0, the
  // earliest at 6.7 ms.
  ['frozen start', at(repeat([1, 1, 1, 2], 80)).map((t) => t + 300), { rate: 60, quantum: V, from: 0 }, { late: 1, dropped: 17 }],
  // Frozen for 300 ms after the last frame (1,333 ms): its slot lies 10 to 13 ms before it,
  // and 18 slots of 60 are shown by 1,627 ms, before the span ends at 1,633 ms.
  ['frozen end', at(repeat([1, 1, 1, 2], 80)), { rate: 60, quantum: V, to: 100 * V + 300 }, { late: 0, dropped: 18 }],
  ['no frame in a second', [], { rate: 60, from: 0, to: 1000 }, { late: 0, dropped: 59 }],
];

for (const [name, times, opts, want] of CASES) {
  test(`cadence: ${name}`, () => assert.deepEqual(cadence(times, opts), want));
}

/**
 * The fewest intervals a perfect run at period P, shown on a display of vsync V, has
 * delivered N vsyncs after one of its frames, over every phase and starting frame.
 */
function bruteFewest(N, V, P) {
  let best = Infinity;
  for (let phase = 0; phase < P; phase += P / 211) {
    const shown = Array.from({ length: Math.ceil((N + 4) * V / P) + 6 }, (_, k) => Math.ceil((phase + k * P) / V - 1e-9));
    for (let a = 0; a + 1 < shown.length && shown.at(-1) - shown[a] > N; a++) {
      let k = 0;
      while (shown[a + k + 1] - shown[a] <= N) k++;
      best = Math.min(best, k);
    }
  }
  return best;
}

test('cadence agrees with a brute-force count on random frame sequences', () => {
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  for (const [rate, hz] of [[60, 75], [30, 75], [60, 120], [50, 60], [60, 60]]) {
    const Vq = 1000 / hz, P = 1000 / rate;
    for (let k = 0; k < 60; k++) {
      // Intervals of 1 to 4 vsyncs, mostly the display's own rhythm.
      const n = 5 + Math.floor(rand() * 60);
      const steps = Array.from({ length: n }, () => (rand() < 0.8 ? Math.ceil(P / Vq - 1e-9) - (rand() < 0.5 && P / Vq % 1 ? 1 : 0) : 1 + Math.floor(rand() * 4)));
      const times = steps.reduce((t, q) => [...t, t.at(-1) + q * Vq], [0]);
      const N = steps.reduce((a, b) => a + b, 0);
      const want = Math.max(0, bruteFewest(N, Vq, P) - n);
      assert.equal(cadence(times, { rate, quantum: Vq }).dropped, want, `${rate} on ${hz} Hz, ${steps.join(',')}`);
      assert.equal(cadence(times, { rate, quantum: Vq }).late, steps.filter((q) => q * Vq > Math.ceil(P / Vq - 1e-9) * Vq + Vq / 2).length);
    }
  }
});

test('cadence finds the frames taken out of a perfect run', () => {
  let seed = 11;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  for (let k = 0; k < 300; k++) {
    const rate = [60, 30, 75][k % 3], P = 1000 / rate, hz = 75, Vq = 1000 / hz;
    const phase = rand() * P;
    const all = even(200, P, phase);
    // Take out up to 20 frames, never the first or the last.
    const gone = new Set(Array.from({ length: Math.floor(rand() * 21) }, () => 1 + Math.floor(rand() * 198)));
    const kept = all.filter((_, i) => !gone.has(i));
    // Unsnapped, with up to a quarter period of jitter: exact.
    const jittered = kept.map((t, i) => (i === 0 || i === kept.length - 1 ? t : t + (rand() - 0.5) * P / 2));
    assert.equal(cadence(jittered, { rate }).dropped, gone.size);
    // Snapped to the display: exact, or one short where a perfect run cannot be told apart.
    const snapped = kept.map((t) => Math.ceil(t / Vq - 1e-9) * Vq);
    const d = cadence(snapped, { rate, quantum: Vq }).dropped;
    assert.ok(d === gone.size || d === gone.size - 1, `${d} for ${gone.size}`);
  }
});

test('cadence counts the frames taken off the edges of a perfect run', () => {
  // One second at 60 with its slots half a period inside the edges; two frames off each end.
  const run = even(60, P60, P60 / 2);
  assert.deepEqual(cadence(run.slice(2, -2), { rate: 60, from: 0, to: 1000 }), { late: 1, dropped: 4 });
  assert.deepEqual(cadence(run, { rate: 60, from: 0, to: 1000 }), { late: 0, dropped: 0 });
  // With a slot right at the start, the frames after it may all lag their slots by up to
  // tau, so that slot cannot be placed in the span: one short there, and only there.
  const onEdge = even(60, P60);
  assert.equal(cadence(onEdge.slice(2, -2), { rate: 60, from: 0, to: 1000 }).dropped, 3);

  let seed = 5;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  for (const [rate, hz] of [[60, 75], [30, 75], [60, 60], [60, 120], [50, 60], [60, 0], [30, 0]]) {
    const P = 1000 / rate, Vq = hz ? 1000 / hz : 0, tau = P / 4;
    for (let k = 0; k < 400; k++) {
      const from = rand() * 50, to = from + 1000, vsync = rand() * Vq;
      const phase = rand() * P;
      const slots = Array.from({ length: 70 }, (_, i) => from - 3 * P + phase + i * P);
      // Shown on the vsync after the slot, or up to tau after it without a display.
      const shown = slots.map((s) => (Vq ? vsync + Math.ceil((s - vsync) / Vq - 1e-9) * Vq : s + rand() * tau * 0.99));
      const keep = shown.map((t, i) => [t, slots[i]]).filter(([t]) => t >= from && t < to);
      const a = Math.floor(rand() * 4), b = Math.floor(rand() * 4);
      const cut = keep.slice(a, keep.length - b);
      const d = cadence(cut.map(([t]) => t), { rate, quantum: Vq, from, to }).dropped;
      assert.equal(cadence(keep.map(([t]) => t), { rate, quantum: Vq, from, to }).dropped, 0, `${rate} on ${hz}: a perfect run`);
      if (Vq) assert.equal(d, a + b, `${rate} on ${hz} Hz, ${a} and ${b} off`);
      else {
        // One short at the start only when the first slot taken lies within tau of `from`,
        // and at the end only when the last lies within tau of `to`, plus the lag the frames
        // left at that end share.
        const shared = Math.min(...cut.slice(-8).map(([t, slot]) => t - slot));
        const short = (a && keep[0][1] < from + tau ? 1 : 0) + (b && keep.at(-1)[1] + tau + shared >= to ? 1 : 0);
        assert.ok(d <= a + b && d >= a + b - short, `${rate} unsnapped, ${a} and ${b} off: ${d}`);
      }
    }
  }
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

test('xctrace attributes a shared frame whichever app comes first', async () => {
  const { screenFrames } = await import('../adapters/macos.mjs');
  const ns = (ms) => ({ text: String(ms * 1e6) });
  const seen = (...labels) => screenFrames({
    startedAt: 0, vsyncs: even(11, 10).map((ms) => ({ timestamp: ns(ms) })),
    surfaces: labels.map((label, i) => ({ start: ns(i * 10), 'event-label': { fmt: `Surface 1 (${label})` } })),
  }, [42], 0, 100);
  const app = 'App (42):Frame 1.234:Surface 9';
  const other = 'Other (142):Frame 2:Surface 3';
  const result = seen(`${app}/${other}`, `${other}/${app}`, other, `${app}x/${other}`, 'App (42):Frame 3:Surface 9');
  assert.deepEqual(result.all, [0, 10, 40]);
  assert.equal(result.surfaces, 1);
  assert.match(seen(`${app}/App (42):Frame 4:Surface 8`).unavailable, /2 surfaces/);
});

/** A ttfp-record-1 file: frames every 16.67 ms from `began`, at 60. */
const SETTINGS = { seed: '1', intensity: 0.6, spread: 0.5, draft: 0.4, chimney: 0.3, sparks: 0.7, fps: 'auto', glyphs: 'sextant', meter: 'off' };
const TERMINAL_ASKED = { glyphs: 'sextant', fps: 'auto', seed: '1', intensity: 60 };
/** A ttfp-record-1 file: frames every 16.67 ms from `began` at 60, with a 100 ms stall after frame `stallAt`. */
function ttfpRecord({ n = 300, sizes = [{ frame: 0, cells: [120, 40], glyphs: 'sextant', pixels: [240, 120], grid: [160, 80] }], missedAt = {}, fps = () => 60, stallAt = Infinity, start = SETTINGS, end = start } = {}) {
  const done = Array.from({ length: n }, (_, i) => 50 + i * (1000 / 60) + (i > stallAt ? 100 - 1000 / 60 : 0));
  return {
    schema: 'ttfp-record-1', started_unix_ms: 1_000_000, ended: 'seconds', errors: [], sizes,
    start, end,
    frames: {
      done_ms: done, busy_ms: done.map(() => 3), fps: done.map((_, i) => fps(i)), steps: done.map(() => 1),
      bytes: done.map(() => 1000), missed: done.map((_, i) => missedAt[i] ?? 0),
    },
  };
}

test('the terminal record is cut to the measured span and judged by the shared cadence', () => {
  // A 100 ms stall after frame 100, inside the span: 1 late, 5 dropped. ttfp's own count
  // (missed) is kept beside it.
  const r = terminalApp(ttfpRecord({ stallAt: 100, missedAt: { 101: 5 } }), 1_001_000, 1_003_000, TERMINAL_ASKED);
  assert.ok(Math.abs(r.app.frames - 115) <= 1, `${r.app.frames} frames in 2 s at 60 with a stall`);
  assert.equal(r.app.late, 1);
  assert.equal(r.app.dropped, 5);
  assert.equal(r.app.work.missedByApp, 5);
  assert.deepEqual(r.cells, [120, 40]);
  assert.deepEqual(r.problems, []);
  assert.equal(r.app.work.signature.stepsPerS, r.app.frames / 2);
});

test('a terminal run that did other work than asked is a problem', () => {
  const half = [{ frame: 0, cells: [120, 40], glyphs: 'half', pixels: [120, 80], grid: [120, 80] }];
  const problems = (over, asked = TERMINAL_ASKED) => terminalApp(ttfpRecord(over), 1_001_000, 1_003_000, asked).problems.join();
  assert.match(problems({ sizes: half, start: { ...SETTINGS, glyphs: 'half' } }), /half glyphs, not sextant/);
  assert.match(problems({ start: { ...SETTINGS, fps: '30' } }), /frame rate 30, not auto/);
  assert.match(problems({ start: { ...SETTINGS, seed: '2' } }), /seed 2, not 1/);
  assert.match(problems({ start: { ...SETTINGS, intensity: 0.3 } }), /intensity 0.3, not 0.6/);
  assert.match(problems({ end: { ...SETTINGS, draft: 0.1 } }), /draft changed/);
  assert.match(problems({ start: { ...SETTINGS, meter: 'on' }, end: { ...SETTINGS, meter: 'on' } }), /meter/);
});

test('the terminal\'s tiers are its own record\'s, each from the write that began it', () => {
  // Auto: 60 for 100 frames, 30 after; the span covers both.
  const r = terminalApp(ttfpRecord({ fps: (i) => (i < 100 ? 60 : 30) }), 1_001_000, 1_004_000);
  assert.deepEqual(r.tiers.map((t) => t.fps), [60, 30]);
  assert.equal(r.tiers[1].from, 1_000_000 + 50 + 100 * (1000 / 60));
  assert.equal(r.app.work.tierChanges, 1);
});

/** A ttfp record from intervals: `steps` [ms, fps] pairs, each the interval into a write and the rate it was written at. */
function tierRecord(first, steps) {
  const done = [50], fps = [first];
  for (const [ms, rate] of steps) { done.push(done.at(-1) + ms); fps.push(rate); }
  const rec = ttfpRecord({ n: done.length });
  Object.assign(rec.frames, { done_ms: done, fps });
  return { rec, from: 1_000_000 + done[0], to: 1_000_000 + done.at(-1) };
}

test('across a rate change the write that begins the new tier closes the old one', () => {
  const P30 = 1000 / 30;
  const cases = [
    // 30 then 60, perfectly paced: the first 60 write came one 30 period after the last 30.
    ['30 to 60, perfect', 30, [...repeat([[P30, 30]], 59), [P30, 60], ...repeat([[P60, 60]], 120)], { late: 0, dropped: 0 }],
    // The 30 tier missed the slot that the transition write was due in: one 30 slot.
    ['30 to 60, a miss at the change', 30, [...repeat([[P30, 30]], 59), [2 * P30, 60], ...repeat([[P60, 60]], 120)], { late: 1, dropped: 1 }],
    ['60 to 30, perfect', 60, [...repeat([[P60, 60]], 119), [P60, 30], ...repeat([[P30, 30]], 60)], { late: 0, dropped: 0 }],
    // The 60 tier missed its last slot: the transition write came two 60 periods late.
    ['60 to 30, a miss at the change', 60, [...repeat([[P60, 60]], 119), [2 * P60, 30], ...repeat([[P30, 30]], 60)], { late: 1, dropped: 1 }],
  ];
  const got = cases.map(([name, first, steps]) => {
    const { rec, from, to } = tierRecord(first, steps);
    const r = terminalApp(rec, from, to);
    assert.equal(r.app.work.tierChanges, 1, name);
    return [name, { late: r.app.late, dropped: r.app.dropped }];
  });
  assert.deepEqual(got, cases.map(([name, , , want]) => [name, want]));
});

test('a terminal that changed size inside the span is reported', () => {
  const sizes = [
    { frame: 0, cells: [49, 18], glyphs: 'sextant', pixels: [98, 54], grid: [64, 36] },
    { frame: 100, cells: [120, 40], glyphs: 'sextant', pixels: [240, 120], grid: [160, 80] },
  ];
  assert.match(terminalApp(ttfpRecord({ sizes }), 1_001_000, 1_003_000, TERMINAL_ASKED).problems.join(), /changed size/);
  assert.deepEqual(terminalApp(ttfpRecord({ sizes }), 1_002_000, 1_004_000, TERMINAL_ASKED).problems, []);
});

const STATE = { fps: '60', quality: 'high', level: 0, scale: 1, canvas: [1280, 720], viewport: [1280, 720], dpr: 2, grid: [832, 384], slices: 7, visibility: 'visible', meter: false, timed: true };
function pageRecord({ start = STATE, end = start, events = [], frames, gpuMs = 2, gpuSumMs = 2, fire = FIRE } = {}) {
  // Display frames at 75 Hz; the cap skips every fifth, and three drawn frames are missing.
  frames ??= Array.from({ length: 150 }, (_, i) => ({ t: i * V, drawn: i % 5 !== 4 && (i < 50 || i > 52), steps: 1, cpuMs: 0.1, gpuMs, gpuSumMs }));
  const frame = { sumMs: gpuSumMs, unionMs: gpuMs, overlapMs: gpuSumMs - gpuMs };
  return { schema: 2, seconds: 2, duration: 149 * V, startedAt: 10, frames, events, errors: [], clock: { isolated: true }, gpu: { quantumNs: 1, framesPartial: 0, frame }, start, end, fire };
}
const FIRE = { seed: 1, key: [1, 2], params: { intensity: 0.6, spread: 0.5, draft: 0.4, chimney: 0.3, sparks: 0.7 }, substeps: 2, age: 0 };
// `hz` is the display's refresh rate as the adapter measured it.
const ASKED = { viewport: [1280, 720], solver: '2d', hz: 75, quality: 'high', fps: '60', seed: '1', intensity: 60 };

test('web3d can burn by wood alone while older fires still check their pinned intensity', () => {
  const request = (version, ...args) => options(['--version', version, '--size', 'low', ...args]).intensity;
  const { intensity, ...params } = FIRE.params;
  const record = pageRecord({ start: { ...STATE, solver: '3d' }, fire: { ...FIRE, params } });
  const checkFire = (value) => webApp(record, 0, { ...ASKED, solver: '3d', intensity: value }).problems;
  assert.deepEqual(checkFire(request('web3d')), []);
  assert.match(checkFire(request('web3d', '--intensity', '60')).join(), /intensity/);
  assert.equal(request('web2d'), 60);
  assert.equal(request('terminal'), 60);
});

test('the web record counts drawn frames and judges them against the cap', () => {
  // Frames 50 to 52 missing: one gap of 5 vsyncs, late; 3 taken out, and over the snapped
  // stretch the count is one short of that, as the cadence's definition allows.
  const r = webApp(pageRecord(), 0, ASKED);
  assert.equal(r.app.frames, 117);
  assert.equal(r.app.late, 1);
  assert.equal(r.app.dropped, 2);
  assert.equal(r.gpuMs.mean, 2);
  assert.deepEqual(r.span, { from: 10, to: 2010 });
  assert.deepEqual(r.problems, []);
});

test('a web record without the display\'s refresh rate counts no late frames, and says so', () => {
  const r = webApp(pageRecord(), 0, { ...ASKED, hz: null });
  assert.equal(r.app.dropped, null);
  assert.match(r.problems.join(), /refresh rate is unknown/);
});

test('a lighter web workload cannot pass as the pinned quality, cap, seed or intensity asked', () => {
  const problems = (over, asked = ASKED) => webApp(pageRecord(over), 0, asked).problems.join();
  // The page reports Low (level 4) for a High request.
  const low = { ...STATE, quality: 'low', level: 4, scale: 0.6, grid: [544, 256] };
  assert.match(problems({ start: low }), /quality low, then high, not high|quality low/);
  assert.match(problems({ start: low }), /level 4/);
  // High asked and reported, but the governor stepped down within the span.
  const down = [{ t: 500, frame: 37, kind: 'level', from: 0, to: 1, gpuMs: 20 }, { t: 500, frame: 37, kind: 'state', ...STATE, level: 1, scale: 0.85 }];
  assert.match(problems({ events: down }), /level 0, then 1, not the high quality's level 0 throughout/);
  assert.match(problems({ start: { ...STATE, fps: 'uncapped' }, end: { ...STATE, fps: 'uncapped' } }), /frame rate uncapped, not 60/);
  assert.match(problems({ fire: { ...FIRE, seed: 2 } }), /seed 2, not 1/);
  assert.match(problems({ fire: { ...FIRE, params: { ...FIRE.params, intensity: 0.3 } } }), /intensity 0.3, not 0.6/);
  // The same run at Auto is fine, and its signature leaves out what the governor chose.
  const auto = webApp(pageRecord({ start: { ...STATE, quality: 'auto' }, events: down.slice(0, 1), end: { ...STATE, quality: 'auto', level: 1 } }), 0, { ...ASKED, quality: 'auto' });
  assert.deepEqual(auto.problems, []);
  assert.equal(auto.app.work.signature.grid, undefined);
  assert.deepEqual(webApp(pageRecord(), 0, ASKED).app.work.signature.grid, [[832, 384]]);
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

test('the web benchmark keeps the gas and flow grids distinct', () => {
  const start = { ...STATE, solver: '3d', volume: [416, 192, 12], flow: [208, 96, 12], slices: 12 };
  const rec = pageRecord({ start, fire: { ...FIRE, substeps: 1 } });
  const { app, problems } = webApp(rec, 0, { ...ASKED, solver: '3d' });
  assert.deepEqual(problems, []);
  assert.deepEqual(app.work.signature.volume, [[416, 192, 12]]);
  assert.deepEqual(app.work.signature.flow, [[208, 96, 12]]);
  assert.deepEqual(app.work.flow, [start.flow, start.flow]);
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
  // Uncapped at 75 Hz, but the page's callbacks come every 1, 1, 2 vsyncs: 56.25 Hz.
  const times = at(repeat([1, 1, 2], 112)).filter((t) => t < 2000);
  const frames = times.map((t) => ({ t, drawn: true, steps: 1, cpuMs: 0.1, gpuMs: 2, gpuSumMs: 2 }));
  const uncapped = { ...STATE, fps: 'uncapped' };
  const r = webApp(pageRecord({ start: uncapped, frames }), 0, { ...ASKED, fps: 'uncapped' });
  assert.ok(r.app.work.rafHz < 57, `${r.app.work.rafHz}`);
  // 113 frames over 149 vsyncs, 149 slots of 75: 37 dropped.
  assert.equal(frames.length, 113);
  assert.equal(r.app.dropped, 37);
});

test('instruction counters: a missing read, another process or a skewed read is unavailable, never zero', () => {
  const read = (at, byPid) => ({ source: 's', at, readMs: 5, byPid });
  const one = (instructions, start = 'a') => ({ instructions, cycles: instructions / 2, start });
  const g = { app: [4], host: [3, 5] };
  const ok = countersOf([read(10, { 4: one(100), 3: one(10), 5: one(20) }), read(1010, { 4: one(1100), 3: one(40), 5: one(50) })], [0, 1000], g, 10);
  assert.deepEqual(ok.app, { instructions: 1000, cycles: 500, processes: 1, perFrame: { instructions: 100, cycles: 50 } });
  assert.equal(ok.host.instructions, 60);
  // The app's pid unread at the end.
  const gone = countersOf([read(10, { 4: one(100), 3: one(10), 5: one(20) }), read(1010, { 4: null, 3: one(40), 5: one(50) })], [0, 1000], g, 10);
  assert.match(gone.app.unavailable, /pid 4 at the end/);
  assert.equal(gone.host.instructions, 60);
  // The pid names another process at the end.
  assert.match(countersOf([read(10, { 4: one(100) }), read(1010, { 4: one(5, 'b') })], [0, 1000], { app: [4], host: [] }, 10).app.unavailable, /another process/);
  // No app process identified.
  assert.match(countersOf([read(10, {}), read(1010, {})], [0, 1000], { app: [], host: [] }, 10).app.unavailable, /no process/);
  // A read 80 ms from its CPU snapshot.
  assert.match(countersOf([read(80, { 4: one(1) }), read(1010, { 4: one(2) })], [0, 1000], { app: [4], host: [] }, 10).unavailable, /80 ms/);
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
    cost: { cpuPct: { app: 77 } }, env: { throttled: false, thermal: ['Nominal'] }, valid: true, invalidReasons: [], ...over,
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

test('tables name a build that recorded less work than another for the same case', () => {
  const sig = { solver: '2d', quality: 'high', fps: '60', viewport: [[1280, 720]], level: [0], grid: [[832, 384]], seed: 1, stepsPerS: 60 };
  const rec = (commit, over = {}) => ({
    schema: 'ttfp-bench-1', machine: 'm', version: 'web2d', commit, dirty: false, case: { size: 'low' },
    mode: { fps: '60', quality: 'high', solver: '2d', glyphs: null, seed: '1', intensity: 60, flags: ['no-screen', 'timing'] },
    app: { recorder: 'web-record-2', fps: 60, work: { signature: { ...sig, ...over } } }, screen: {}, cost: {}, env: { throttled: false, thermal: ['Nominal'] }, valid: true, invalidReasons: [],
  });
  const rows = summarize([rec('aaaaaaaa'), rec('bbbbbbbb', { grid: [[544, 256]] })]);
  assert.equal(rows.length, 2);
  const notes = workNotes(rows);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /bbbbbbbb.*did other work than.*aaaaaaaa.*grid \[\[832,384\]\] vs \[\[544,256\]\]/);
});

test('a cell whose simulation falls short of its 60 steps a second stays one row, and shows what it attained', () => {
  // The laptop's web 3D at High: five runs that attained 26.3 to 27.2 of 60 steps a second.
  const sig = { solver: '3d', quality: 'high', fps: '60', viewport: [[1920, 1200]], level: [0], grid: [[768, 384]], volume: [[256, 128, 64]], seed: 1 };
  const rec = (stepsPerS) => ({
    schema: 'ttfp-bench-1', machine: 'laptop', version: 'web3d', commit: 'c381f5dc', dirty: false, case: { size: 'low' },
    mode: { fps: '60', quality: 'high', solver: '3d', glyphs: null, seed: '1', intensity: 60, flags: ['no-screen', 'timing'] },
    app: { recorder: 'web-record-2', fps: 9, work: { signature: { ...sig, stepsPerS } } }, screen: {}, cost: {}, env: { throttled: false, thermal: ['Nominal'] }, valid: true, invalidReasons: [],
  });
  const rows = summarize([26.3, 26.6, 26.9, 27, 27.2].map(rec));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].runs.cost, 5);
  assert.deepEqual(rows[0].numbers['app.work.signature.stepsPerS'], { median: 26.9, min: 26.3, max: 27.2, n: 5 });
  assert.deepEqual(workNotes(rows), []);
});

test('tables name, beside its rows, the work a pinned cell did differently on another machine', () => {
  const rec = (machine, grid, over = {}) => ({
    schema: 'ttfp-bench-1', machine, version: 'web2d', commit: 'aaaaaaaa', dirty: false, case: { size: 'common' },
    mode: { fps: '60', quality: 'high', solver: '2d', glyphs: null, seed: '1', intensity: 60, flags: ['no-screen'] },
    app: { recorder: 'web-record-2', fps: 60, work: { signature: { solver: '2d', quality: 'high', viewport: [[1920, 1080]], grid: [grid], stepsPerS: 60 } } },
    screen: {}, cost: {}, env: { throttled: false, thermal: ['Nominal'] }, valid: true, invalidReasons: [], ...over,
  });
  const rows = summarize([rec('m1', [512, 320]), rec('m2', [256, 160])]);
  const across = machineDiffs(rows);
  assert.deepEqual(rows.map((r) => across.get(r)), [['on m2: grid [[512,320]] vs [[256,160]]'], ['on m1: grid [[256,160]] vs [[512,320]]']]);
  // The same work on both machines, or a cell the ask does not fix (Auto quality), says nothing.
  assert.equal(machineDiffs(summarize([rec('m1', [512, 320]), rec('m2', [512, 320])])).size, 0);
  const auto = (m, g) => rec(m, g, { mode: { ...rec(m, g).mode, quality: 'auto' } });
  assert.equal(machineDiffs(summarize([auto('m1', [512, 320]), auto('m2', [256, 160])])).size, 0);
});

test('tables keep workloads and thermal states apart, and count runs that failed', () => {
  const rec = (over) => ({
    schema: 'ttfp-bench-1', machine: 'm', version: 'terminal', commit: 'abcdef12', dirty: false, case: { size: 'low' },
    mode: { fps: 'auto', quality: null, solver: 'cpu', glyphs: 'sextant', seed: '1', intensity: 60, flags: ['no-screen'] },
    app: { fps: 60 }, screen: {}, cost: {}, env: { throttled: false, thermal: ['Nominal'] }, valid: true, invalidReasons: [], ...over,
  });
  assert.notEqual(cellOf(rec()), cellOf(rec({ mode: { ...rec().mode, seed: '2' } })));
  assert.equal(cellOf(rec()), cellOf(rec({ mode: { ...rec().mode, flags: ['no-screen'] } })));
  const rows = summarize([rec(), rec({ env: { throttled: true, thermal: ['Serious'] }, app: { fps: 50 } }), rec({ valid: false, invalidReasons: ['the run failed: x'] })]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].invalid, 1);
  assert.deepEqual(rows.map((r) => r.numbers['app.fps'].median), [60, 50]);
  // A run whose adapter read no thermal state is neither nominal nor throttled.
  const unknown = summarize([rec(), rec({ env: { throttled: null }, app: { fps: 40 } })]);
  assert.equal(unknown.length, 2);
  assert.deepEqual(unknown.map((r) => r.numbers['app.fps'].median), [60, 40]);
  assert.match(unknown[1].cell, /unknown/);
  // A cell whose runs all lack a thermal reading says so; so do records written before the
  // reading could be null, whose `throttled: false` came from an empty list.
  const all = summarize([rec({ env: { throttled: null, thermal: [] } }), rec({ env: { throttled: false, thermal: [] } })]);
  assert.equal(all.length, 1);
  assert.match(all[0].cell, /\[unknown\]/);
  assert.equal(throttledOf([]), null);
  assert.equal(throttledOf(['Nominal']), false);
  assert.equal(throttledOf(['Nominal', 'Moderate']), true);
});

test('the portable lock is written whole, taken from a dead holder, and waited for from a live one', { timeout: 5000 }, async (t) => {
  advanceClock(t, 100);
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
    await sleep(1500);
    assert.equal(got, false);
    rmSync(path);
    (await waiting)();
    assert.equal(got, true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// Leave a turn between ticks so an answered call can clear its timer.
function advanceClock(t, turn) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const advance = () => {
    t.mock.timers.tick(turn);
    timer = setImmediate(advance);
  };
  let timer = setImmediate(advance);
  t.after(() => clearImmediate(timer));
}

test('a browser wait whose call is never answered fails at its deadline, with the step it was on', { timeout: 5000 }, async (t) => {
  advanceClock(t, 1);
  const cdp = { send: async () => ({ windowId: 1 }) };
  const silent = { targetId: 't', eval: () => new Promise(() => {}) };
  const t0 = Date.now();
  await assert.rejects(sizeWindow({ cdp, page: silent }, [1280, 720], 300), /window was not sized in 0.3 s \(waiting for it to be shown/);
  assert.equal(Date.now() - t0, 300);
  // A page that answers, but with a window never shown, fails the same way.
  const hidden = { targetId: 't', eval: async () => ({ ow: 0, oh: 0 }) };
  await assert.rejects(sizeWindow({ cdp, page: hidden }, [1280, 720], 300), /outer size 0x0/);
});

test('a series of browser calls shares one deadline', { timeout: 5000 }, async (t) => {
  advanceClock(t, 1);
  const start = Date.now();
  const within = deadline(300, () => 'over');
  await within(sleep(150));
  await within(sleep(100));
  // Only 50 ms remain for the third call.
  await assert.rejects(within(sleep(150)), /over/);
  assert.equal(Date.now() - start, 300);
});

// A private lock alone would still recover runs from the user's registry.
function slotEnv(dir) {
  return { ...process.env, TTFP_BENCH_CONFIG: join(dir, 'bench.json'), LOCALAPPDATA: dir, HOME: dir, XDG_STATE_HOME: dir };
}

// Only the first run waits for release. If the second ever measures, leave its mark and exit.
const SLOT_WORKER = `
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { holdSlot } from ${JSON.stringify(new URL('../lib/slot.mjs', import.meta.url).href)};
import { loadConfig } from ${JSON.stringify(new URL('../lib/config.mjs', import.meta.url).href)};
await holdSlot(loadConfig());
const [name, dir] = process.argv.slice(2);
writeFileSync(join(dir, name + '.measured'), '');
while (name === 'a' && !existsSync(join(dir, 'a.release'))) await new Promise((ok) => setTimeout(ok, 50));
`;

// The slot needs this system's adapter, which may arrive in a later change than the core.
const ADAPTER = { darwin: 'macos', win32: 'windows', linux: 'linux' }[process.platform];
const NO_ADAPTER = ADAPTER && existsSync(new URL(`../adapters/${ADAPTER}.mjs`, import.meta.url)) ? false : 'no adapter for this system';

// First, with time to spare: an adapter may build a helper on its first call (macOS compiles one).
test('this system\'s adapter tells a live process from a gone one', { timeout: 300_000, skip: NO_ADAPTER }, async () => {
  const os = await import(`../adapters/${ADAPTER}.mjs`);
  const ids = os.identify([process.pid, 2 ** 22 + 7]);
  assert.equal(typeof ids[process.pid]?.start, 'string');
  assert.equal(ids[2 ** 22 + 7], null);
});

for (const kind of ['lockFile', ...(process.platform === 'darwin' ? ['lockf'] : [])]) {
  test(`a run cancelled while it waits for the slot (${kind}) ends at once and never measures`, { timeout: 30_000, skip: NO_ADAPTER }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ttfp-bench-test-'));
    const lock = join(dir, 'lock');
    writeFileSync(join(dir, 'bench.json'), JSON.stringify({ machine: 'test', pause: [], ...(kind === 'lockf' ? { slot: ['lockf', '-k', lock] } : { lockFile: lock }) }));
    writeFileSync(join(dir, 'worker.mjs'), SLOT_WORKER);
    const env = slotEnv(dir);
    const closed = [];
    const run = (name) => {
      // The guardian, owner and worker inherit stdout. The caller can exit before
      // them, but the pipe stays open until the last of them has finished.
      const child = spawn(process.execPath, [join(dir, 'worker.mjs'), name, dir], { env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
      closed.push(once(child, 'close'));
      child.stdout.resume();
      return child;
    };
    const ended = (child) => child.exitCode !== null || child.signalCode !== null;
    const until = async (cond, ms) => { for (const t0 = Date.now(); !cond() && Date.now() - t0 < ms;) await sleep(50); return cond(); };
    const a = run('a');
    let b = null;
    try {
      assert.ok(await until(() => existsSync(join(dir, 'a.measured')), 10_000), 'the first run measures');
      b = run('b');
      await sleep(1500);
      assert.equal(existsSync(join(dir, 'b.measured')), false, 'the second run waits');
      assert.ok(b.kill('SIGINT'), 'the waiting run is still alive');
      assert.ok(await until(() => ended(b), 3000), 'the cancelled run ends while the slot is held');
      writeFileSync(join(dir, 'a.release'), '');
      await Promise.all(closed);
      assert.equal(existsSync(join(dir, 'b.measured')), false, 'the cancelled run never measures');
    } finally {
      writeFileSync(join(dir, 'a.release'), '');
      for (const c of [a, b]) if (c && !ended(c)) c.kill('SIGTERM');
      await Promise.all(closed);
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('a cancellation that comes while the slot recovers earlier runs releases the slot and starts no owner', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ttfp-bench-test-'));
  const path = join(dir, 'lock');
  const adapter = { identify: (pids) => Object.fromEntries(pids.map((p) => [p, p === process.pid ? { start: 'me' } : null])) };
  try {
    let cancelled = false;
    // The signal arrives while recovery awaits.
    const recovery = async () => { await sleep(50); cancelled = true; await sleep(50); };
    assert.equal(await takeSlot(adapter, { lockFile: path }, () => cancelled, recovery), null);
    assert.equal(existsSync(path), false, 'the slot is released');
    // Without a cancellation the slot is held, and released by its owner.
    const release = await takeSlot(adapter, { lockFile: path }, () => false, async () => {});
    assert.equal(existsSync(path), true);
    release();
    assert.equal(existsSync(path), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the macOS adapter exports everything the interface asks', async () => {
  assert.deepEqual(check(await import('../adapters/macos.mjs')), []);
});

test('the cost reads stand at the page\'s own ends though its record starts late, and power and load end with them', { timeout: 10_000 }, async (t) => {
  // Keep the gaps between reads independent of how busy the test runner is.
  const read = 4, turn = 1;
  advanceClock(t, turn);
  const stops = [];
  const os = {
    processes: () => { t.mock.timers.tick(read); return new Map([[1, { ppid: 0, cpuS: Date.now() / 1000 }]]); },
    startPower: () => ({ stop: async () => { stops.push(Date.now()); return { powerW: 1 }; } }),
    startLoad: () => ({ stop: async () => { stops.push(Date.now()); return 0; } }),
    windowsOf: async () => [],
  };
  let page = null, back = null;
  // The page's first frame comes 70 ms after the call and reports itself 20 ms later; its
  // record covers 500 ms from that frame and is back 150 ms after it ends.
  const record = () => {
    const from = Date.now() + 70;
    page = { from, to: from + 500 };
    return { started: sleep(90).then(() => from), done: sleep(720).then(() => { back = Date.now(); return { result: 'rec', ...page }; }) };
  };
  const span = await measure({ measuredS: 0.5 }, os, { root: 1, record });
  assert.equal(span.result, 'rec');
  // The nearest sample should be within half the time between reads.
  const half = (read + turn) / 2;
  assert.ok(Math.abs(span.from - page.from) <= half, `start ${span.from - page.from} ms off`);
  assert.ok(Math.abs(span.to - page.to) <= half, `end ${span.to - page.to} ms off`);
  assert.equal(stops.length, 2);
  for (const s of stops) assert.ok(s >= page.to && s < page.to + read + turn && s < back, `power or load ended ${s - page.to} ms after the span, the record ${back - page.to} ms after`);
});

test('a web viewport the size of the whole display takes the full-screen path', () => {
  const laptop = { widthPx: 1920, heightPx: 1200 };
  const mac = { widthPx: 6400, heightPx: 2666 };
  assert.equal(fillsDisplay([1920, 1200], laptop), true);
  assert.equal(fillsDisplay([1920, 1200], mac), false);
  assert.equal(fillsDisplay([1280, 720], laptop), false);
  assert.equal(fillsDisplay(null, mac), true);
});

test('the screen span is [from, to): a present exactly at its end belongs to the next', () => {
  const os = { screenFrames: () => ({ source: 's', all: [990, 1000, 1500, 2000], refreshHz: 60, presentMode: 'composited' }) };
  const s = screenOf(os, { pids: { screen: [] }, trace: {}, screenSpan: { from: 1000, to: 2000 } }, 60);
  assert.equal(s.presents.count, 2);
  const t = screenOf(os, { pids: { screen: [] }, trace: {}, screenSpan: { from: 1000, to: 2000 }, writes: [1000, 2000] }, 60);
  assert.equal(t.writes, 1);
  // The fresh-frame estimate: the write shown exactly at the end is not counted.
  assert.equal(freshEstimate([995, 1495, 1995], [990, 1000, 1500, 2000], 10, 1000, 2000).count, 2);
  // The one span test the validator and Chrome's trace use too.
  assert.deepEqual([999, 1000, 1999, 2000].map(inSpan(1000, 2000)), [false, true, true, false]);
});

test('every batch of a matrix folder subtracts the one idle sample taken before the folder\'s first run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ttfp-bench-test-'));
  try {
    let n = 0;
    const sample = () => ({ powerW: 4 + 2 * n++, clean: true });
    const first = folderPlan(dir, sample, 'm');
    assert.equal(first.idle.powerW, 4);
    first.batches.push({ order: [] });
    writeFileSync(join(dir, 'matrix.json'), JSON.stringify(first));
    // A later batch, on a warm machine, takes no sample of its own.
    const later = folderPlan(dir, sample, 'm');
    assert.equal(later.idle.powerW, 4);
    assert.equal(later.batches.length, 1);
    assert.equal(n, 1);
    // Another machine's folder is no baseline here.
    assert.throws(() => folderPlan(dir, sample, 'other'), /records of m, not other/);
    // A plan from before plans named their machine takes it from the folder's records.
    const old = mkdtempSync(join(dir, 'o-'));
    writeFileSync(join(old, 'matrix.json'), JSON.stringify({ idle: { powerW: 4, clean: true }, order: [] }));
    writeFileSync(join(old, 'c0-r0-cost.json'), JSON.stringify({ machine: 'm' }));
    assert.throws(() => folderPlan(old, sample, 'other'), /records of m, not other/);
    assert.equal(folderPlan(old, sample, 'm').machine, 'm');
    // A sample that fails is no baseline, and says why.
    const failed = folderPlan(mkdtempSync(join(dir, 'f-')), () => { throw new Error('no powermetrics'); });
    assert.equal(failed.idle.clean, false);
    assert.match(failed.idle.error, /no powermetrics/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('counters the system will not give keep the system\'s own reason', () => {
  const none = { unavailable: 'perf_event_paranoid is 4', at: 0, readMs: 0 };
  assert.deepEqual(countersOf([none, none], [0, 1000], { app: [4], host: [] }, 10), { unavailable: 'perf_event_paranoid is 4' });
});

test('the config is found in the main checkout\'s local/ from a worktree, unless named or the worktree has its own', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ttfp-bench-test-'));
  try {
    const main = join(dir, 'main'), wt = join(dir, 'wt');
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: main, stdio: 'ignore', windowsHide: true });
    mkdirSync(join(main, 'local'), { recursive: true });
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'x');
    git('worktree', 'add', '-q', '--detach', wt);
    writeFileSync(join(main, 'local/bench.json'), '{}');
    assert.equal(realpathSync.native(configFile({}, wt)), realpathSync.native(join(main, 'local/bench.json')));
    assert.equal(configFile({ TTFP_BENCH_CONFIG: '/elsewhere.json' }, wt), '/elsewhere.json');
    mkdirSync(join(wt, 'local'));
    writeFileSync(join(wt, 'local/bench.json'), '{}');
    assert.equal(configFile({}, wt), join(wt, 'local/bench.json'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an adapter can import the slot at the top of its file', { timeout: 60_000, skip: NO_ADAPTER }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ttfp-bench-test-'));
  try {
    const bench = join(dir, 'bench');
    cpSync(new URL('..', import.meta.url), bench, { recursive: true });
    const file = join(bench, `adapters/${ADAPTER}.mjs`);
    writeFileSync(file, `import { own } from '../lib/slot.mjs';\n${readFileSync(file, 'utf8')}`);
    writeFileSync(join(dir, 'bench.json'), JSON.stringify({ machine: 'test', pause: [], lockFile: join(dir, 'lock') }));
    writeFileSync(join(dir, 'worker.mjs'), `import { holdSlot } from ${JSON.stringify(pathToFileURL(join(bench, 'lib/slot.mjs')).href)};
import { loadConfig } from ${JSON.stringify(pathToFileURL(join(bench, 'lib/config.mjs')).href)};
await holdSlot(loadConfig());
process.stdout.write('measured');`);
    const child = spawn(process.execPath, [join(dir, 'worker.mjs')], { env: slotEnv(dir), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const [code] = await once(child, 'close');
    assert.equal(out.trim(), 'measured');
    assert.equal(code, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('no run starts with less free space than the floor', () => {
  const free = (gb) => ({ bavail: (gb * 2 ** 30) / 4096, bsize: 4096 });
  assert.match(lowDisk({ minFreeGB: 20 }, free(19.5)), /only 19\.5 GB is free .* floor of 20 GB/);
  assert.equal(lowDisk({ minFreeGB: 20 }, free(20)), null);
});

test('a recorder that never exits is ended at its deadline, and the wait fails', { timeout: 10_000 }, async (t) => {
  const child = spawn(process.execPath, ['-e', `
    process.on('SIGINT', () => process.send('interrupted'));
    setInterval(() => {}, 1000);
    process.send('ready');
  `], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true });
  t.after(() => child.kill('SIGKILL'));
  await once(child, 'message');
  const windows = process.platform === 'win32';
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  // Watch the real signals. The OS can report the exit a turn after the kill.
  const signals = t.mock.method(child, 'kill');
  const advance = async (ms, sent) => {
    t.mock.timers.tick(ms - 1);
    await new Promise(setImmediate);
    assert.equal(signals.mock.callCount(), sent);
    t.mock.timers.tick(1);
  };
  const wait = assert.rejects(exitBy(child, Date.now() + 200, 'the recorder'), {
    message: `the recorder had not ended by its deadline, so it was ${windows ? 'interrupted' : 'killed'}`,
  });
  await advance(200, 0);
  // Windows ends the child on SIGINT. Elsewhere it must survive until the forced kill.
  if (!windows) {
    await once(child, 'message');
    await advance(5000, 1);
  }
  await wait;
  assert.equal(child.signalCode, windows ? 'SIGINT' : 'SIGKILL');
});

test('a niced harness makes the run invalid', () => {
  assert.match(niceProblem(5), /nice 5/);
  assert.equal(niceProblem(0), null);
});
