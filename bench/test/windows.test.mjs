// The Windows adapter's reading of PresentMon, from captures in its v1 layout. These run on
// every OS: they start no helper.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { check } from '../adapters/interface.mjs';
import { presentMonTrace, screenFrames } from '../adapters/windows.mjs';

// QPC at 10 MHz, its zero at 1e9 ticks, as wall-clock ms.
const toWall = { qpc: (q) => (q - 1e9) / 1e4 };
const P = 1000 / 60;
const capture = (name) => presentMonTrace(readFileSync(new URL(`fixtures/presentmon-${name}.csv`, import.meta.url), 'utf8'), toWall, 60.0002);

test('the Windows adapter exports everything the interface asks', async () => {
  assert.deepEqual(check(await import('../adapters/windows.mjs')), []);
});

test('the window is the one swap chain of the measured process that shows frames in [from, to)', () => {
  const trace = capture('displayed');
  // Another process presents to a swap chain at the same address; it is not the window's.
  // A second chain of the measured process shows its only frame at `to`, outside the span.
  const seen = screenFrames(trace, [100], 100, 36 * P);
  assert.equal(seen.source, 'windows:presentmon');
  assert.equal(seen.all.length, 61);
  assert.ok(seen.all.every((t, i) => Math.abs(t - i * P) < 0.01));
  assert.equal(seen.refreshHz, 60.0002);
  assert.equal(seen.presentMode, 'composited');
  // With that frame inside the span, the window's frames cannot be told apart.
  assert.match(screenFrames(trace, [100], 100, 36 * P + 1).unavailable, /2 swap chains/);
  // A process that showed nothing.
  assert.match(screenFrames(trace, [999], 100, 500).unavailable, /no frame of processes 999/);
  // A span past the capture.
  assert.match(screenFrames(trace, [100], 500, 2000).unavailable, /does not cover/);
});

test('a dropped present is not a frame on the display', () => {
  const seen = screenFrames(capture('dropped'), [100], 100, 900);
  // 61 frames, of which 1, 4, ... 58 were dropped.
  assert.equal(seen.all.length, 41);
  assert.ok(!seen.all.some((t) => Math.abs(t - P) < 0.01), 'frame 1 was dropped');
});

test('an empty capture, or one in another layout, is unavailable', () => {
  assert.match(screenFrames(capture('empty'), [100], 0, 1000).unavailable, /no frame reach/);
  const v2 = presentMonTrace('Application,ProcessID,SwapChainAddress,PresentRuntime,CPUStartQPC,DisplayLatency\r\n', toWall, 60);
  assert.match(screenFrames(v2, [100], 0, 1000).unavailable, /lacks PresentMode, Dropped, QPCTime, msUntilDisplayed/);
});
