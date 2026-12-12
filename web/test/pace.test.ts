import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Cap, Refresh } from '../src/pace';

test('the default uses every 75 Hz refresh and keeps its budget through missed callbacks', () => {
  const refresh = new Refresh();
  for (let k = 0; k < 150; k++) {
    if (k > 75 && k % 2) continue;
    refresh.tick(Math.round((k * 10000) / 75) / 10);
    assert.equal(refresh.fps, 'uncapped');
  }
  assert.ok(Math.abs(refresh.period - 1000 / 75) < 0.1);
});

test('the default caps high rates even when some callbacks are missing', () => {
  for (const hz of [100, 120, 144, 165, 240]) {
    const refresh = new Refresh();
    for (let k = 0; k < hz; k++) {
      if (k % 3) refresh.tick((k * 1000) / hz);
    }
    assert.equal(refresh.fps, '60');
  }
});

/** Frames a capped display draws in `seconds` at `hz`, with each timestamp moved by up to `jitter` ms. */
function drawn(hz: number, seconds: number, jitter = 0): number {
  const cap = new Cap(1000 / 60);
  let count = 0;
  let seed = 1;
  const rand = (): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648 - 0.5;
  };
  for (let k = 0; k < hz * seconds; k++) {
    if (cap.take((k * 1000) / hz + 2 * jitter * rand())) count++;
  }
  return count;
}

test('a capped display draws 60 frames a second at every rate from 60 Hz up', () => {
  for (const hz of [60, 75, 120, 144, 165]) {
    const n = drawn(hz, 10);
    assert.ok(Math.abs(n - 600) <= 2, `${hz} Hz drew ${n} frames in 10 s`);
  }
});

test('a 60 Hz display with a millisecond of jitter draws every frame', () => {
  const n = drawn(60, 10, 1);
  assert.ok(n >= 598, `drew ${n} of 600`);
});

test('a display slower than 60 Hz draws every frame', () => {
  assert.equal(drawn(50, 10), 500);
});

test('after a stall the cadence starts again rather than catching up', () => {
  const cap = new Cap(1000 / 60);
  for (let k = 0; k < 10; k++) cap.take(k * (1000 / 144));
  // Half a second passes with no frames, then the display goes on at 144 Hz.
  let drawnAfter = 0;
  for (let k = 0; k < 144; k++) if (cap.take(500 + k * (1000 / 144))) drawnAfter++;
  assert.ok(Math.abs(drawnAfter - 60) <= 1, `drew ${drawnAfter} in the second after the stall`);
});
