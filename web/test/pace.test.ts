import assert from 'node:assert/strict';
import { test } from 'node:test';
import { batch, Cap, Clock, rateCap, Refresh } from '../src/pace';

test('the default draws at even intervals, including on displays that cannot divide down to 60', () => {
  const frames = 1200;
  for (const [hz, stride] of [
    [60, 1], [72, 1], [75, 1], [90, 1], [100, 1], [119.88, 2], [120, 2],
    [144, 1], [165, 1], [180, 3], [239.76, 4], [240, 4],
  ]) {
    const refresh = new Refresh();
    const cap = rateCap('60', true)!;
    const draws: number[] = [];
    for (let k = 0; k < 2 * frames; k++) {
      const now = Math.round((k * 10000) / hz) / 10;
      refresh.tick(now);
      if (refresh.fps !== '60' || cap.take(now)) draws.push(k);
    }
    const settled = draws.filter((k) => k >= frames);
    assert.equal(settled.length, frames / stride, `${hz} Hz`);
    assert.ok(settled.slice(1).every((k, i) => k - settled[i] === stride), `${hz} Hz`);
  }
});

test('a steady display gets its cap within a quarter second', () => {
  const refresh = new Refresh();
  for (let k = 0; k <= 30; k++) refresh.tick(Math.round(k * 10000 / 120) / 10);
  assert.equal(refresh.fps, '60');
});

test('short touch boosts settle at 60 fps even across measurement windows', () => {
  for (let offset = 0; offset < 72; offset++) {
    const refresh = new Refresh();
    const cap = rateCap('60', true)!;
    let t = 0;
    refresh.tick(0);
    const tick = (hz: number) => {
      t += 1000 / hz;
      const now = Math.round(t * 10) / 10;
      refresh.tick(now);
      return refresh.fps === '60' && cap.take(now);
    };
    for (let i = 0; i < 120 + offset; i++) tick(60);
    assert.equal(refresh.fps, 'uncapped');
    for (let burst = 0; burst < 4; burst++) {
      let drawn = 0;
      for (let i = 0; i < 12; i++) {
        if (tick(120)) drawn++;
        if (i >= 7 || burst) assert.equal(refresh.fps, '60');
      }
      if (burst) assert.equal(drawn, 6);
      for (let i = 0; i < 90; i++) assert.ok(tick(60));
    }
    // The short burst alone must not halve the budget for an explicit Match display.
    assert.ok(refresh.period > 14);
  }
});

test('a short boost tolerates millisecond rounding without mistaking 110 or 130 Hz for 120', () => {
  for (const hz of [110, 119.88, 120, 130]) {
    const refresh = new Refresh();
    for (let k = 0; k <= 60; k++) refresh.tick(k * 1000 / 60);
    for (let k = 1; k <= 12; k++) {
      const t = 1000 + k * 1000 / hz;
      refresh.tick(hz === 120 || hz === 119.88 ? Math.round(t) : t);
    }
    assert.equal(refresh.fps, hz === 110 || hz === 130 ? 'uncapped' : '60', hz + ' Hz');
  }
});

test('isolated short gaps and non-divisible rates do not keep the touch cap', () => {
  for (const hz of [60, 72, 75, 90, 144]) {
    const refresh = new Refresh();
    let t = 0;
    refresh.tick(0);
    for (let i = 0; i < 240; i++) {
      t += 1000 / (i < (hz === 60 ? 2 : 12) ? 120 : hz);
      refresh.tick(t);
    }
    assert.equal(refresh.fps, 'uncapped', hz + ' Hz');
  }
});

test('uneven timestamps preserve the refresh rate with and without skipped callbacks', () => {
  for (const hz of [75, 120, 144, 165, 180, 240]) {
    for (const skip of [0, 3, 13]) {
      const refresh = new Refresh();
      for (let k = 0; k <= 240; k++) {
        if (skip && k % skip === 2) continue;
        refresh.tick(k * 1000 / hz + 0.45 * (1 - k % 3));
      }
      assert.equal(refresh.fps, hz % 60 === 0 ? '60' : 'uncapped', hz + ' Hz');
      assert.ok(Math.abs(1000 / refresh.period - hz) < 2);
    }
  }
});

test('coarse timestamps preserve the rate when every third callback is missing', () => {
  for (const hz of [120, 240]) {
    const refresh = new Refresh();
    const precision = hz === 120 ? 2 : 1;
    for (let k = 0; k < 240; k++) {
      if (k % 3 !== 1) refresh.tick(Math.round(k * 1000 / hz / precision) * precision);
    }
    assert.equal(refresh.fps, '60');
    assert.ok(Math.abs(1000 / refresh.period - hz) < 2);
  }
});

test('missing callbacks cannot change a known 120 Hz cadence into 60 Hz', () => {
  const refresh = new Refresh();
  const cap = rateCap('60', true)!;
  let draws = 0;
  for (let k = 0; k < 240; k++) {
    if (k >= 120 && k % 2) continue;
    const now = (k * 1000) / 120;
    refresh.tick(now);
    if (refresh.fps === '60' && cap.take(now) && k >= 120) draws++;
  }
  assert.equal(refresh.fps, '60');
  assert.equal(draws, 60);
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

test('30 fps keeps the fire at sixty steps per second, even with uneven draw intervals', () => {
  assert.equal(rateCap('uncapped'), undefined);
  const { most, regular } = batch['30'];
  for (const hz of [30, 34, 50, 59.94, 60, 75, 90, 120, 144]) {
    const cap = rateCap('30')!, clock = new Clock();
    let last = 0, frames = 0, steps = 0;
    for (let k = 0; k < hz * 10; k++) {
      const now = Math.round(k * 10000 / hz) / 10;
      if (!cap.take(now)) continue;
      frames++;
      const taken = clock.take((now - last) / 1000, most, regular);
      if (k && hz % 30 === 0) assert.equal(taken, 2, `${hz} Hz jumped at ${now} ms`);
      steps += taken;
      last = now;
    }
    assert.ok(Math.abs(frames - 300) <= 1, `${hz} Hz drew ${frames} frames`);
    assert.ok(Math.abs(steps - last * 60 / 1000) <= 1, `${hz} Hz took ${steps} steps`);
  }
});

test('30 fps keeps an even stride on fractional refresh rates', () => {
  for (const [hz, stride] of [[59.94, 2], [60.004, 2], [119.88, 4]]) {
    const cap = rateCap('30')!;
    for (let k = 0; k < hz * 60; k++) {
      const now = Math.round(k * 10000 / hz) / 10;
      assert.equal(cap.take(now), k % stride === 0, `${hz} Hz at callback ${k}`);
    }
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

test('rounded frame times keep a steady step without gaining time', () => {
  const clock = new Clock();
  let last = 0;
  for (let i = 1; i <= 120; i++) {
    const now = Math.round(i * 10000 / 60) / 10000;
    assert.equal(clock.take(now - last, 3), 1);
    last = now;
  }
  assert.equal(clock.take(0.0083, 3), 0);
  assert.equal(clock.take(0.0083, 3), 1);
  assert.equal(clock.alpha, 0);
  assert.equal(clock.take(0.0165, 3), 0);
  assert.equal(clock.take(0.25, 3), 3);
  assert.equal(clock.take(0, 3), 0);
  assert.equal(clock.take(1 / 60, 1), 1);
  assert.equal(clock.take(0.0333, 3), 1);
  assert.equal(clock.take(0, 3), 0);
});

test('ticks still count when successive timestamps round in opposite directions', () => {
  const clock = new Clock();
  let last = 0;
  for (const ms of [16.6, 33.3, 49.9, 66.7, 83.2, 100]) {
    assert.equal(clock.take((ms - last) / 1000, 3), 1);
    last = ms;
  }
});
