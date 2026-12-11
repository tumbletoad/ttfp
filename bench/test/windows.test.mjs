// The Windows adapter's reading of PresentMon, from captures in its v1 layout, and the order
// of its focus requests, with a stand-in for the helper. These run on every OS and open no
// window: they start no helper.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { check } from '../adapters/interface.mjs';
import { focus, presentMonTrace, screenFrames, useHelper, windowsOf } from '../adapters/windows.mjs';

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

test('the focus is noted before the launch and asked for once after it; windowsOf only reads', async () => {
  const calls = [];
  let shown = false, input = 1234;
  useHelper((op, ...args) => {
    calls.push([op, ...args].join(' '));
    if (op === 'foreground') return { hwnd: 7, owner: 'editor.exe', input };
    if (op === 'input') return { input };
    if (op === 'windows') return shown ? [{ id: 42, x: 0, y: 0, w: 1920, h: 1080, dpi: 120, cls: 'CASCADIA_HOSTING_WINDOW_CLASS' }] : [];
    if (op === 'focus') return { granted: true };
    if (op === 'covers') return { covered: [{ owner: 'explorer.exe', cls: 'Shell_TrayWnd', x: 0, y: 1020, w: 1920, h: 60 }], foreground: false };
    if (op === 'refocus') return { restored: false, why: 'test' };
    throw new Error(`unexpected ${op}`);
  });
  try {
    // Before the launch: only a read of who has the focus.
    const launched = focus();
    assert.deepEqual(calls, ['foreground']);
    // The window appears a little after the launch; the focus is asked for once it is there.
    const granted = launched(1000);
    await new Promise((r) => setTimeout(r, 250));
    shown = true;
    assert.equal(await granted, true);
    // Reads of the windows until one is there, a check for input since the launch, then the one request.
    assert.deepEqual(calls.slice(-2), ['input', 'focus 42']);
    assert.ok(calls.slice(1, -2).every((c) => c === 'windows 1000') && calls.length > 4, calls.join(', '));
    // Samples read the windows and what covers them, and nothing else, even without the focus.
    calls.length = 0;
    for (let i = 0; i < 3; i++) {
      const [w] = await windowsOf(1000);
      // Points at 125%: 1920 px are 1536 points, and the covered strip is in points too.
      assert.deepEqual([w.w, w.h, w.foreground, w.covered[0].h], [1536, 864, false, 48]);
    }
    assert.deepEqual(calls, Array.from({ length: 3 }, () => ['windows 1000', 'covers 42']).flat());
    // Someone used the machine between the launch and the window: no request.
    calls.length = 0;
    const again = focus();
    input = 5678;
    assert.equal(await again(1000), false);
    assert.deepEqual(calls, ['foreground', 'windows 1000', 'input']);
  } finally {
    useHelper(null);
  }
});
