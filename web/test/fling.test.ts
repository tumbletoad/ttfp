import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fling } from '../src/tend';

type Sample = { x: number; y: number; t: number };

/** A hand moving at `vx`, `vy` m/s for `seconds`, reported `hz` times a second. */
function stroke(vx: number, vy: number, seconds: number, hz: number, from: Sample = { x: 0, y: 0.3, t: 1 }): Sample[] {
  const out = [from];
  for (let i = 1; i <= Math.round(seconds * hz); i++) {
    const dt = i / hz;
    out.push({ x: from.x + vx * dt, y: from.y + vy * dt, t: from.t + dt });
  }
  return out;
}

const then = (trail: Sample[], dt: number, dx = 0, dy = 0) => {
  const last = trail.at(-1)!;
  return [...trail, { x: last.x + dx, y: last.y + dy, t: last.t + dt }];
};

const near = (v: { x: number; y: number }, x: number, y: number, tolerance: number) =>
  assert.ok(Math.hypot(v.x - x, v.y - y) <= tolerance, `(${v.x}, ${v.y}) vs (${x}, ${y})`);

test('a release takes the speed of its last stroke, however the pointer reports it', () => {
  for (const [vx, vy] of [[1.6, 0.4], [-1.2, 0.9], [0, 2]]) {
    // A mouse at 1000 Hz, one at 125 Hz, and events coalesced to 60 frames a second.
    for (const hz of [1000, 125, 60]) {
      const trail = stroke(vx, vy, 0.3, hz);
      near(fling(trail), vx, vy, 0.01);
      // The release repeats the last position a moment later.
      near(fling(then(trail, 0.008)), vx, vy, 0.05);
    }
  }
});

test('a pause before the release, a click and small or slow moves throw nothing', () => {
  const flick = stroke(2, 0.5, 0.2, 125);
  assert.deepEqual(fling(then(flick, 0.15)), { x: 0, y: 0 });
  // A few pixels of jitter after the pause.
  assert.deepEqual(fling(then(then(then(flick, 0.15), 0.008, 0.002, -0.001), 0.008, -0.001, 0.002)), { x: 0, y: 0 });
  assert.deepEqual(fling([{ x: 0, y: 0.3, t: 1 }]), { x: 0, y: 0 });
  assert.deepEqual(fling(then([{ x: 0, y: 0.3, t: 1 }], 0.03, 0.006)), { x: 0, y: 0 });
  assert.deepEqual(fling(stroke(0.3, 0.1, 0.5, 125)), { x: 0, y: 0 });
});

test('a short flick uses the time the hand actually moved', () => {
  for (const hz of [50, 100, 1000]) near(fling(stroke(1, 0, 0.02, hz)), 1, 0, 0.01);
});

test('a stroke that turns back before the release keeps only its end, and speed has a limit', () => {
  const flick = stroke(2.5, 0, 0.2, 125);
  const back = fling(stroke(-1, 0, 0.06, 125, flick.at(-1)));
  assert.ok(back.x < -0.5 && Math.abs(back.y) < 1e-9, `${back.x}`);
  near(fling(stroke(12, 5, 0.1, 125)), 3 * 12 / 13, 3 * 5 / 13, 1e-9);
  // Two reports with one time stamp do not divide by zero.
  const v = fling(then(flick, 0, 0.01));
  assert.ok(Number.isFinite(v.x) && Math.hypot(v.x, v.y) <= 3 + 1e-9);
});
