import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UI_SIZES, fit } from '../src/size';

// Windows in CSS pixels, from a narrow phone to a wide display, and laptops at 150% zoom.
const WINDOWS = [
  [236, 220], [320, 480], [360, 640], [390, 844], [480, 320], [568, 320], [740, 360], [844, 390],
  [440, 640], [476, 550], [540, 550], [540, 600], [768, 1024], [1024, 768], [800, 600],
  [911, 420], [911, 512], [1280, 600], [1366, 657], [1920, 969], [3200, 1333],
];

test('every target stays at least 44 pixels and the controls stay inside the window', () => {
  for (const [w, h] of WINDOWS) {
    for (const size of UI_SIZES) {
      const f = fit(w, h, size);
      const at = `${w}x${h} at ${size}%`;
      assert.ok(f.button >= 1 && f.panel >= 1, at);
      assert.ok(f.probe >= 1 && f.probe <= f.panel, at);
      if (w >= 476) {
        assert.ok(12 + 212 * f.probe + 12.5 < w / 2, at);
      } else if (h >= 480) {
        const height = (h >= 560 ? 170 : 152) * f.probe;
        assert.ok(f.meterTop + 50 * f.meter + 8 + height + 12.5 < h * f.split, at);
        assert.ok(h * f.split + 12.5 < h - 10 - height, at);
      }
      assert.ok(208 * f.button + 24 <= w + 1e-9, at);
      assert.ok(340 * f.panel + 24 <= Math.max(w, 340 + 24) + 1e-9, at);
    }
  }
});

test('the open tray stays below the controls with room for the sweep button', () => {
  for (const [w, h] of WINDOWS) {
    for (const size of UI_SIZES) {
      const { button, tray, across, compact } = fit(w, h, size);
      const at = `${w}x${h} at ${size}%`;
      const height = compact ? (across ? 149 : h <= 350 ? 148 : 238) : across ? 218 : 340;
      assert.ok(tray >= 1 && height * tray + button * 44 + 27 <= h + 1e-9, at);
      if (across) assert.ok(456 * tray + 24 <= w + 1e-9, at);
    }
  }
});

test('the meter sits beside the buttons where it fits, and below them elsewhere', () => {
  for (const [w, h] of WINDOWS) {
    for (const size of UI_SIZES) {
      const f = fit(w, h, size);
      const at = `${w}x${h} at ${size}%`;
      if (f.meterTop === 0) assert.ok(300 * f.meter + 12 + 208 * f.button + 8 <= w, at);
      else assert.ok(f.meterTop >= 10 + 44 * f.button, at);
    }
  }
});

test('the size asked for is the size drawn where there is room', () => {
  const f = fit(1920, 969, 100);
  assert.deepEqual([f.button, f.panel, f.meter, f.meterTop], [2, 1.5, 1.5, 0]);
  const small = fit(1920, 969, 67);
  assert.deepEqual([small.panel, small.meter], [1, 1]);
});
