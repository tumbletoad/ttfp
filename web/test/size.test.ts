import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UI_SIZES, fit } from '../src/size';

// Windows in CSS pixels, from a narrow phone to a wide display, and laptops at 150% zoom.
const WINDOWS = [
  [236, 220], [320, 480], [360, 640], [390, 844], [480, 320], [568, 320], [740, 360], [844, 390],
  [440, 640], [476, 550], [540, 550], [540, 600], [768, 1024], [1024, 768], [800, 600],
  [911, 420], [911, 512], [1280, 600], [1366, 657], [1920, 969], [3200, 1333],
];

const each = (check: (f: ReturnType<typeof fit>, w: number, h: number, at: string) => void) => {
  for (const [w, h] of WINDOWS) for (const size of UI_SIZES) check(fit(w, h, size), w, h, `${w}x${h} at ${size}%`);
};
const ROW = 12.64;

test('every tile stays at least 44 pixels and fits its rows inside the window', () => {
  each(({ tile, gap, inset, rows, bottom }, w, h, at) => {
    assert.ok(tile >= 44, at);
    // Ten tiles centered with Settings in the corner, or a grid of six or four columns that includes it.
    const side = 2 * Math.max(12, inset);
    const width = rows === 1 ? ROW * tile + 2 * (tile + 12) + side : (rows === 2 ? 6 * (tile + gap) + 4 : 4 * tile + 3 * gap) + side;
    assert.ok(gap >= 4 - 1e-9, at);
    assert.ok(width <= w + 1e-9, at);
    assert.ok(bottom < h * (h >= 300 ? 0.36 : 0.75), at);
  });
});

test('the settings and the thermometer stay inside the window and clear of the tiles', () => {
  each((f, w, h, at) => {
    assert.ok(f.panel >= 1, at);
    assert.ok(340 * f.panel + 24 <= Math.max(w, 340 + 24) + 1e-9, at);
    // The tiles stay in sight only where the settings fit below them without scrolling.
    if (f.roomy) assert.ok(f.rows === 1 && f.bottom + 12 + 410 * f.panel + 10 <= h + 1e-9, at);
    assert.ok(f.probe >= 1 && f.probe <= f.panel, at);
    if (w >= 476) assert.ok(12 + 212 * f.probe + 12.5 < w / 2, at);
    else if (h >= 480) {
      const height = (h >= 560 ? 170 : 152) * f.probe;
      assert.ok(f.bottom + 8 + height + 12.5 < h * f.split, at);
      assert.ok(h * f.split + 12.5 < h - 10 - height, at);
    }
  });
});

test('the meter fits beside the tiles, or gives way to them', () => {
  each((f, w, _h, at) => {
    if (!f.crowded) assert.ok(f.rows === 1 && f.meter >= 0.75 && 300 * f.meter + 8 <= (w - ROW * f.tile) / 2 + 1e-9, at);
    else assert.equal(f.meter, 1, at);
  });
  assert.ok(!fit(1280, 720, 100).crowded);
});

test('the size asked for shows in the tiles and the settings where there is room', () => {
  const [small, normal, large] = ([67, 100, 125] as const).map(size => fit(1920, 969, size));
  assert.ok(small.tile < normal.tile && normal.tile < large.tile);
  assert.ok(small.panel < normal.panel && normal.panel === 1.5);
  assert.ok([small, normal, large].every(f => f.roomy));
});
