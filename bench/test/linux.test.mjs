import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseLog, screenFrames } from '../adapters/linux.mjs';

// Lines as libwayland 1.22 writes them for Chrome on GNOME.
const START = `[10:00:00.000000]  -> xdg_wm_base#20.get_xdg_surface(new id xdg_surface#41, wl_surface#23)
[10:00:00.000100]  -> xdg_surface#41.get_toplevel(new id xdg_toplevel#42)
[10:00:00.000200]  -> xdg_surface#41.set_window_geometry(10, 10, 780, 577)
[10:00:00.001000] {Default Queue} discarded wp_presentation#27.clock_id(1)
[10:00:00.010000] {Display Queue}  -> wp_presentation#27.feedback(wl_surface#23, new id wp_presentation_feedback#46)
[10:00:00.011000] {Display Queue}  -> wp_presentation#27.feedback(wl_surface#23, new id wp_presentation_feedback#47)
`;
const MORE = `[10:00:00.020000] wp_presentation_feedback#46.presented(0, 100, 5000000, 16666049, 0, 1, 7)
[10:00:00.021000] wp_presentation_feedback#47.discarded()
[10:00:00.030000]  -> wp_presentation#27.feedback(wl_surface#23, new id wp_presentation_feedback#46)
[10:00:00.040000] wp_presentation_feedback#46.presented(0, 100, 21666049, 16666049, 0, 2, 15)
[10:00:00.050000]  -> xdg_toplevel#42.destroy()
`;

test('the protocol log gives the window, its surface and each present of it, as the log grows', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ttfp-linux-test-'));
  try {
    const file = join(dir, '1.log');
    writeFileSync(file, START + MORE.slice(0, 30));
    const log = parseLog(file);
    let s = log.update();
    assert.equal(s.clockId, 1);
    assert.deepEqual([...s.toplevels.values()].map((w) => w.surface), [23]);
    assert.equal(s.presents.length, 0);
    appendFileSync(file, MORE.slice(30));
    s = log.update();
    assert.deepEqual(s.presents.map((p) => [p.mono, p.surface, p.flags]), [[100005, 23, 7], [100021.666049, 23, 15]]);
    assert.equal(s.discarded, 1);
    assert.equal(s.toplevels.size, 0, 'a destroyed window is closed');
    assert.equal(Math.round(s.windows[0].to - s.windows[0].from), 50);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const trace = (windows, presents) => ({
  logs: [{ pid: 10, tree: [10, 11], alive: true, clockId: 1, firstAt: 0, lastAt: 900, windows, presents }],
  stoppedAt: 1000,
});
const one = [{ n: 1, surface: 23, from: 0, to: null }];
const at = (ts, surface = 23, flags = 7) => ts.map((t) => ({ t, surface, refreshNs: 16666049, flags }));

test('the presents of the one window a process tree had open, found from a child of the logged process', () => {
  const r = screenFrames(trace(one, at([100, 117, 133, 150])), [11], 110, 140);
  assert.deepEqual(r.all, [100, 117, 133, 150]);
  assert.equal(r.refreshHz, 60.002);
  assert.equal(r.presentMode, 'composited');
  assert.equal(screenFrames(trace(one, at([100, 117], 23, 15)), [10], 105, 120).presentMode, 'direct');
});

test('presents that cannot be bound to the one window make the screen unavailable', () => {
  const two = [...one, { n: 2, surface: 50, from: 120, to: null }];
  assert.match(screenFrames(trace(two, at([100, 117])), [10], 110, 140).unavailable, /2 windows/);
  const popup = [...at([100, 117, 133]), ...at([125], 60)];
  assert.match(screenFrames(trace(one, popup), [10], 110, 140).unavailable, /other surfaces/);
  assert.match(screenFrames(trace(one, at([100])), [99], 110, 140).unavailable, /0 protocol logs/);
  assert.match(screenFrames(trace(one, at([100, 117])), [10], -5, 140).unavailable, /began after/);
  assert.match(screenFrames(trace(one, at([100, 117])), [10], 110, 1200).unavailable, /read 200 ms before/);
  assert.match(screenFrames(trace(one, []), [10], 110, 140).unavailable, /never presented/);
});

test('the span is [from, to): a window that opens at its end is outside it, and a still window is a measured zero', () => {
  const later = [...one, { n: 2, surface: 50, from: 140, to: null }];
  assert.deepEqual(screenFrames(trace(later, at([100, 117, 133])), [10], 110, 140).all, [100, 117, 133]);
  assert.match(screenFrames(trace(later, at([100, 117, 133])), [10], 110, 141).unavailable, /2 windows/);
  const still = screenFrames(trace(one, at([100, 117])), [10], 200, 500);
  assert.deepEqual(still.all.filter((t) => t >= 200 && t < 500), []);
  assert.equal(still.refreshHz, 60.002, 'a still span takes the window\'s rate');
});

test('the mode and the rate come from the span\'s own presents, not a warm-up frame', () => {
  const presents = [...at([50], 23, 7), ...at([100, 117, 133], 23, 15).map((p) => ({ ...p, refreshNs: 8333333 }))];
  const r = screenFrames(trace(one, presents), [10], 90, 140);
  assert.equal(r.presentMode, 'direct');
  assert.equal(r.refreshHz, 120);
  assert.deepEqual(r.all, [50, 100, 117, 133], 'the whole timeline stays for the freshness matching');
});
