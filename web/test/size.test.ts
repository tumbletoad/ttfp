import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FLAT, LABEL, TALL, UI_SIZES, fit, hits, step } from '../src/size';

// Windows in CSS pixels, from a narrow phone to a wide display, and laptops at 150% zoom.
const WINDOWS = [
  [236, 220], [236, 420], [320, 320], [320, 480], [360, 640], [390, 844], [480, 320], [568, 320], [740, 360], [844, 390],
  [440, 640], [476, 550], [540, 550], [540, 600], [768, 1024], [1024, 768], [800, 600],
  [911, 420], [911, 512], [1280, 600], [1366, 657], [1920, 969], [3200, 1333],
];

const each = (check: (f: ReturnType<typeof fit>, w: number, h: number, at: string) => void) => {
  for (const [w, h] of WINDOWS) for (const size of UI_SIZES) check(fit(w, h, size), w, h, `${w}x${h} at ${size}%`);
};
const ROW = 13.4;

test('every tile stays at least 44 pixels and fits its rows inside the window', () => {
  each(({ tile, gap, side, rows, bottom }, w, h, at) => {
    assert.ok(tile >= 44, at);
    // Twelve tiles centered with Settings in the corner, or a grid of seven, five or four columns that includes it.
    const row = rows === 1 ? ROW * tile + 2 * (tile + 12) : rows === 2 ? 7 * (tile + gap) + 4 : rows === 3 ? 5 * tile + 4 * gap : 4 * tile + 3 * gap;
    assert.ok(gap >= 4 - 1e-9, at);
    assert.ok(row + 2 * side <= w + 1e-9, at);
    // Three rows of the smallest tiles take up to half of a window that is small both ways. The smallest one
    // needs four, which leave it as soon as a tool is chosen.
    assert.ok(bottom < h * (rows > 3 ? (h >= 420 ? 0.5 : 0.94) : h >= 420 ? 0.38 : rows < 3 && h >= 300 ? 0.37 : 0.52), at);
  });
});

test('a phone gives its width to the tiles', () => {
  for (const [w, h] of [[320, 568], [360, 640], [390, 844], [430, 932]]) {
    const { rows, tile, gap, side } = fit(w, h, 100), at = `${w}x${h}`;
    // Seven of the smallest tiles do not fit beside each other on the narrowest one.
    assert.equal(rows, w < 356 ? 3 : 2, at);
    assert.ok((rows === 3 ? 5 * tile + 4 * gap : 7 * (tile + gap) + 4) >= 0.93 * w && side >= 6, at);
    assert.ok(tile >= w / 8.2, at);
  }
  // Turned on its side it has little height, so the tiles stay in one row.
  for (const [w, h] of [[844, 390], [932, 430]]) {
    const { rows, tile, bottom } = fit(w, h, 100);
    assert.ok(rows === 1 && tile >= 50 && bottom < 0.2 * h, `${w}x${h}`);
  }
});

test('the settings and the thermometer stay inside the window and clear of the tiles', () => {
  each((f, w, h, at) => {
    assert.ok(f.panel >= 1, at);
    // Where even its own size is too wide, the settings take the width that is left.
    if (f.panel > 1) assert.ok(340 * f.panel + 2 * f.side <= w + 1e-9, at);
    // The tiles stay in sight only where the settings fit below them without scrolling.
    if (f.roomy) assert.ok(f.rows === 1 && f.bottom + 12 + 410 * f.panel + 10 <= h + 1e-9, at);
    const [across, high] = f.bare ? f.strip : (f.flat ? FLAT : TALL).map(v => v * f.probe);
    assert.ok(f.probe >= 1 && across <= w, at);
    // The smallest window has no room even for the readings below three rows of tiles.
    if (h >= 300) assert.ok(f.bottom + 8 + high <= h, at);
    // The map's colors keep clear of what shows the readings, the tiles and the meter.
    assert.ok(f.legend >= 44 && f.legendTop >= 50 * f.meter && f.legendTop + f.legend < h - 40, at);
    if (!f.cramped) assert.ok(f.legendTop > f.bottom, at);
    if ((w - across) / 2 < 80) assert.ok(f.legendTop + f.legend < h - high, at);
    // Its numbers are 13 px high and 200 degrees apart, or twice that.
    assert.ok(f.legend * (f.sparse ? 400 : 200) / 1400 >= 12.5 * f.ui, at);
  });
});

test('the figures leave every spot in sight and do not move back and forth', () => {
  each((f, w, h, at) => {
    const [across, high] = (f.flat ? FLAT : TALL).map(v => v * f.probe), room = { w, h, ui: f.ui, tiles: f.bottom }, r = 14 * f.ui;
    const stands = [{ ...room, across: f.strip[0], high: f.strip[1], foot: 4, slim: true }];
    if (!f.bare) stands.push({ ...room, across, high, foot: 0, slim: false });
    for (const s of stands) {
      let was = { x: 0, up: 0 }, moves = 0;
      for (let x = 0; x <= w; x += w / 24) for (let y = 0; y <= h; y += 2) {
        const now = step(s, x, y, was), left = w / 2 + now.x - s.across / 2, foot = h - now.up - s.foot, top = h - now.up - s.high;
        const spot = `${at}, ${s.slim ? 'readings' : 'instrument'}, ${x.toFixed()},${y}`;
        assert.ok(x + r <= left || x - r >= left + s.across || y + r <= top || y - r >= foot, spot);
        assert.ok(left >= 0 && left + s.across <= w && top >= 0, `${spot} leaves the window`);
        assert.deepEqual(step(s, x, y, now), now, `${spot} holds`);
        if (y && (now.x !== was.x || now.up !== was.up)) {
          moves++;
          // A tremble does not bring it back.
          assert.deepEqual(step(s, x, y - 4, now), now, spot);
        }
        was = now;
      }
      // At most once on the way down, for each column.
      assert.ok(moves <= 25, at);
    }
  });
});

test('raised readings keep clear of the menu button', () => {
  for (let w = 300; w <= 1000; w += 20) for (const h of [256, 320, 390]) {
    const across = Math.min(480, w - 60), menu = { wide: 60, low: 60 };
    const s = { w, h, ui: 1, across, high: 96, foot: 4, slim: true, tiles: 60, menu }, now = step(s, w / 2, h - 20, { x: 0, up: 0 });
    assert.ok(now.up > 0);
    // What finds no room there asks the meter for its own.
    if (h - now.up - s.high < menu.low && !hits(s)) assert.ok(w / 2 + now.x + across / 2 <= w - menu.wide && now.x >= 6 - (w - across) / 2, `${w}x${h}`);
    assert.equal(hits({ ...s, menu: undefined }), false, 'a mouse has no menu button');
  }
});

test('raised figures leave the tool its label at the top', () => {
  each((f, w, h, at) => {
    const [across, high] = f.flat ? FLAT : TALL;
    for (const s of [
      ...(f.bare ? [] : [{ across: across * f.probe, high: high * f.probe, foot: 0, slim: false }]),
      { across: f.strip[0], high: f.strip[1], foot: 4, slim: true },
    ]) {
      const { up } = step({ w, h, ui: f.ui, tiles: f.bottom, ...s }, w / 2, h * 0.95, { x: 0, up: 0 });
      if (up) assert.ok(h - up - s.high >= LABEL + 4, `${at}: ${h - up - s.high}`);
    }
  });
});

test('the meter fits beside the tiles, or gives way to them', () => {
  each((f, w, _h, at) => {
    if (!f.crowded) assert.ok(f.rows === 1 && f.meter >= 0.8 && 300 * f.meter + 8 <= (w - ROW * f.tile) / 2 + 1e-9, at);
    else assert.ok(f.meter <= f.ui + 1e-9 && 300 * f.meter + 8 <= w + 1e-9, at);
  });
  // The hint in the middle keeps clear of it, or goes below.
  each((f, w, _h, at) => { if (!f.beneath) assert.ok(300 * f.meter + 8 < w / 2 - 150 * f.ui, at); });
  assert.ok(!fit(1920, 969, 100).crowded && !fit(1440, 800, 100).beneath && fit(390, 844, 100).beneath);
});

test('the text over the fire keeps in step with the tiles, the settings and the meter', () => {
  // A wide display, where nothing is short of room.
  for (const size of [100, 125, 150] as const) {
    const f = fit(3780, 1500, size), k = size / 100;
    assert.deepEqual([f.tile, f.panel, f.meter, f.ui].map(v => +v.toFixed(6)), [88 * k, 1.5 * k, 1.5 * k, 1.5 * k]);
  }
  each((f, _w, _h, at) => assert.ok(f.ui >= 1, at));
});

test('a larger size in the settings does what the zoom of the browser does', () => {
  // Zoom leaves fewer CSS pixels in the same window, each of them larger.
  const parts = ['tile', 'gap', 'inset', 'bottom', 'ui', 'panel', 'meter', 'probe', 'legend', 'legendTop'] as const;
  const modes = ['rows', 'roomy', 'flat', 'bare', 'lines', 'crowded', 'beneath', 'cramped', 'sparse'] as const;
  for (const [w, h] of [[1024, 768], [1280, 720], [1366, 657], [1440, 800], [1920, 969], [2560, 1300], [3780, 1500]]) {
    for (const size of [125, 150] as const) {
      const z = size / 100, by = fit(w / z, h / z, 100), chosen = fit(w, h, size), at = `${w}x${h} at ${size}%`;
      for (const part of parts) assert.ok(Math.abs(by[part] * z - chosen[part]) < 1e-6, `${part} of ${at}: ${by[part] * z}, ${chosen[part]}`);
      for (const mode of modes) assert.equal(by[mode], chosen[mode], `${mode} of ${at}`);
    }
  }
  // Both keep enlarging while the window has room.
  for (const [w, h] of [[1920, 969], [2560, 1300], [3780, 1500]]) {
    const [one, more, most] = ([100, 125, 150] as const).map(size => fit(w, h, size));
    assert.ok(more.tile >= 1.24 * one.tile && more.ui >= 1.24 * one.ui, `${w}x${h}`);
    assert.ok(most.tile > 1.05 * more.tile && most.ui > 1.05 * more.ui, `${w}x${h}`);
  }
  // The text goes on growing where the row of tiles already fills the window.
  for (const [w, h] of [[1024, 768], [1280, 720], [1366, 657], [1440, 800], [390, 844]]) {
    let was = 0;
    for (const z of [1, 1.25, 1.5, 2]) {
      const { ui } = fit(w / z, h / z, 100);
      // A little is lost where the window itself runs out.
      assert.ok(ui * z > was * 0.97, `${w}x${h} at ${z}: ${was} to ${ui * z}`);
      was = ui * z;
    }
    assert.ok(was >= 1.3 * fit(w, h, 100).ui, `${w}x${h} at twice the size`);
  }
});

test('more zoom never shrinks the tiles, the text or the instrument while the rows stay the same', () => {
  for (const [w, h] of [...WINDOWS, [1280, 720], [1440, 813], [1100, 700], [2200, 1100]]) {
    if (w < 320 || h < 320) continue;
    let was = fit(w, h, 100), before = 1;
    for (let step = 1; step <= 20; step++) {
      const z = 1 + step / 20, now = fit(w / z, h / z, 100), at = `${w}x${h} at ${z.toFixed(2)}`;
      if (now.rows === was.rows) for (const part of ['tile', 'ui'] as const) {
        assert.ok(now[part] * z >= was[part] * before - 1e-9, `${part} of ${at}: ${was[part] * before} to ${now[part] * z}`);
      }
      if (!now.bare && !was.bare && now.flat === was.flat) assert.ok(now.probe * z >= was.probe * before - 1e-9, at);
      was = now;
      before = z;
    }
  }
});

test('a larger size in the settings never shrinks the instrument', () => {
  // Every shape of window from a small phone to a desktop, where the instrument stands up, lies flat or changes over.
  for (let w = 350; w <= 2000; w += 15) for (let h = 360; h <= 1200; h += 20) {
    let was = fit(w, h, 67);
    for (const size of [100, 125, 150] as const) {
      const now = fit(w, h, size), at = `${w}x${h} at ${size}%`;
      assert.equal(now.bare, was.bare, at);
      if (now.bare) continue;
      const [across, high] = (now.flat ? FLAT : TALL).map(v => v * now.probe);
      assert.ok(across + 12 <= w && now.bottom + 8 + high <= h, `${at}: ${across} by ${high} below ${now.bottom}`);
      if (now.flat === was.flat) assert.ok(now.probe >= was.probe - 1e-9, `${at}: ${was.probe} to ${now.probe}`);
      // It never stands up again once a smaller size laid it flat.
      assert.ok(now.flat || !was.flat, at);
      was = now;
    }
  }
  for (const [w, h] of [[480, 700], [540, 720]]) {
    const [more, most] = ([125, 150] as const).map(size => fit(w, h, size));
    assert.ok(!more.flat && !most.flat && more.probe >= 1.25 - 1e-9 && most.probe >= more.probe, `${w}x${h}`);
  }
});

test('a larger size in the settings keeps the instrument and its keys', () => {
  each((f, w, h, at) => {
    assert.equal(f.bare, fit(w, h, 100).bare, at);
    // Each key is 48 px at the instrument's own size.
    if (!f.bare) assert.ok(48 * f.probe >= 44, at);
  });
  for (const [w, h] of [[390, 844], [844, 390], [360, 640], [430, 932], [932, 430], [1024, 480]]) {
    for (const size of UI_SIZES) {
      const f = fit(w, h, size), at = `${w}x${h} at ${size}%`;
      const [across, high] = (f.flat ? FLAT : TALL).map(v => v * f.probe);
      assert.ok(!f.bare && across + 12 <= w && f.bottom + 8 + high <= h, at);
      assert.ok(f.probe >= fit(w, h, 100).probe, at);
    }
  }
});

test('the size asked for shows in the tiles and the settings where there is room', () => {
  const [small, normal, large] = ([67, 100, 125] as const).map(size => fit(1920, 969, size));
  assert.ok(small.tile < normal.tile && normal.tile < large.tile);
  assert.ok(small.panel < normal.panel && normal.panel === 1.5);
  assert.ok([small, normal, large].every(f => f.roomy));
});

test('the fireworks lie in one row, in two where one has no room, and three by three in the narrowest windows', () => {
  each(({ rack, columns, side }, w, _h, at) => {
    assert.ok([9, 5, 3].includes(columns), at);
    assert.ok(rack >= 44 && columns * rack + (columns - 1) * 4 + 11 <= w - 2 * side + 1e-9, at);
  });
  for (const [w, columns] of [[236, 3], [320, 5], [390, 5], [430, 5], [457, 5], [458, 9], [463, 9], [568, 9], [844, 9]]) {
    const f = fit(w, 568, 100);
    assert.ok(f.columns === columns && f.rack >= (columns === 9 ? 44 : 48), `${w}: ${f.columns} of ${f.rack} px`);
  }
});
