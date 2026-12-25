import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { FLOOR } from '../src/camera';
import type { Fire } from '../src/fire';
import { Renderer } from '../src/render';
import { outline } from '../src/segments';
import { COLDEST, HOTTEST, type Taken, Thermometer, format, gas, half, material, ticks, warmth } from '../src/thermo';

const nx = 768, ny = 384, cell = 0.9 / ny;

function ledger(): Float32Array {
  const wood = new Float32Array(4 * 10);
  [[900, 1000, 1300], [0, 0, 0], [500, 700, 650]].forEach((s, slot) => s.forEach((k, i) => { wood[4 * (1 + 3 * slot + i)] = k; }));
  return wood;
}

function halfBits(v: number): number {
  if (v === 0) return 0;
  const u = new Uint32Array(new Float32Array([v]).buffer)[0];
  return ((u >> 16) & 0x8000) | ((((u >> 23) & 255) - 112) << 10) | ((u >> 13) & 1023);
}
const plain = (owner: number) => halfBits(-1 - owner);

function bytes(c: [number, number, number, number], front = 0, rise = 0, rows: number[] = []): ArrayBuffer {
  const b = new ArrayBuffer(24 + 4 * rows.length);
  new Uint16Array(b, 0, 5).set([halfBits(c[0]), c[1], halfBits(c[2]), halfBits(c[3]), halfBits(rise)]);
  new Uint8Array(b, 16, 4)[2] = front;
  new Float32Array(b, 24).set(rows);
  return b;
}
const taken = (extra: Partial<Taken> = {}): Taken => ({
  aim: 0, gen: 0, size: 24, gx: nx / 2, nx, cell, wood: ledger(), conditions: Array(10).fill('burning'), ...extra,
});

test('a log reads its own sections, mixed along the grain as the composite mixes them', () => {
  assert.equal(material(bytes([0, plain(0), 0, 0], 0), taken()).kelvin, 900);
  assert.equal(material(bytes([0, plain(0), 0, 0], 255), taken()).kelvin, 1300);
  assert.equal(material(bytes([0, plain(2), 0, 0], 85), taken()).kelvin, 500 + 200 * (3 * 85 / 255 - 0.5));
  const mid = material(bytes([0, plain(2), 0, 0], 128), taken()).kelvin!;
  assert.ok(Math.abs(mid - (700 + (650 - 700) * (3 * 128 / 255 - 1.5))) < 1e-3);
  // A piece being carried packs its slot above five marker bits, between -1 and 0.
  const carried = 0x8400 + (2 << 5) + 7;
  assert.ok(half(carried) > -1 && half(carried) < 0);
  assert.equal(material(bytes([0.3, carried, 0, 0], 0), taken()).kelvin, 500);
});

test('fuel and condition follow the pointed third of the visible log', () => {
  const t = taken();
  t.conditions.splice(7, 3, 'wet', 'burning', 'drying');
  t.wood[4 * 7 + 3] = 0.25;
  t.wood[4 * 8 + 3] = 0.998;
  const aim = (at: number) => material(bytes([0, plain(2), 0, 0], at), t).fuel;
  assert.equal(aim(84), '75% fuel left · wet');
  assert.equal(aim(85), '<1% fuel left · burning');
  assert.equal(aim(169), '<1% fuel left · burning');
  assert.equal(aim(170), '100% fuel left · drying');
  t.wood[4 * 7 + 3] = 1;
  assert.equal(aim(0), '0% fuel left · wet');
});

test('the probe reads the foremost saved log through holes until live wood takes over', () => {
  // One texel per surface. The live pile has already reused slot zero.
  const pixel = (owner: number, front: number, depth: number) => [
    Uint8Array.of(0, 0, 0, depth), Uint8Array.of(0, 0, front, 0),
    Object.assign(new Uint8Array(bytes([0, owner, 0, 0]), 0, 8), { width: 100, height: 100 }),
  ];
  const fade = { start: 0, steps: 600, whole: true, saved: [], rect: [38, 70, 13, 11] };
  const fades = [
    { ...fade, slot: 0, state: ledger().slice(-12), textures: pixel(plain(0), 85, 120) },
    { ...fade, slot: 1, state: ledger().slice(4, 16), textures: pixel(0x8400 + (1 << 5) + 7, 255, 120) },
  ];
  const read = (depth: number, alpha = 0) => {
    const surfaces: Uint8Array[] = pixel(plain(0), 0, depth);
    const renderer = Object.assign(Object.create(Renderer.prototype), { surfaces, fades, ticks: 300, alpha });
    const grid = { nx, ny, h: cell, gas: new Uint8Array(8) };
    const fire = { probe: () => ({ ...renderer.probe, wood: ledger(), conditions: taken().conditions, grid }) } as unknown as Fire;
    const buffer = new Uint8Array(512);
    const meter: Thermometer = Object.assign(Object.create(Thermometer.prototype), {
      on: true, seen: 0, v: 0.8, due: 0, buffer: { size: buffer.length },
    });
    meter.encode({
      copyBufferToBuffer() {},
      copyTextureToBuffer({ texture, origin }: { texture: Uint8Array; origin: number[] }, { offset = 0 }) {
        if (texture === grid.gas) return;
        assert.deepEqual(origin, surfaces.includes(texture) ? [50, 80] : [12, 10]);
        buffer.set(texture, offset);
      },
    } as unknown as GPUCommandEncoder, fire);
    const t = meter['taken']!;
    const { label, kelvin, fuel } = material(buffer.buffer.slice(0, t.size), t);
    assert.equal(!!fuel, label === 'Log', 'a fading piece never borrows the new owner’s fuel');
    return [label, kelvin];
  };
  assert.deepEqual(read(121), ['Spent log', 1300]);
  fades[1].textures = pixel(plain(2), 255, 120);
  assert.deepEqual(read(121), ['Spent log', 600]);
  assert.deepEqual(read(122), ['Log', 900]);
  assert.deepEqual(read(121, 0.01), ['Log', 900]);
});

test('a burned-out or unknown slot reads as an edge, with no number', () => {
  assert.deepEqual(material(bytes([0, plain(1), 0, 0]), taken()), { label: 'Log', note: 'edge' });
  assert.equal(material(bytes([0, plain(9), 0, 0]), taken()).kelvin, undefined);
});

test('the embers read the heat their glow is drawn from, at the pixel\'s own spot on the bed', () => {
  const field = (i: number, j: number) => 1100 + 80 * Math.sin(i / 7) + 3 * j;
  const gx = 400.37, from = 380, count = 40, a = (FLOOR + 0.015) / cell - 0.5, j = Math.floor(a);
  const rows = [0, 1].flatMap(r => Array.from({ length: count }, (_, n) => field(from + n, j + r)));
  for (const mark of [-2, -1.5, -1.25, -1]) {
    const ax = gx + (-mark - 1.5) * 0.08 / cell - 0.5, i = Math.floor(ax), f = ax - i;
    const at = (r: number) => field(i, j + r) + (field(i + 1, j + r) - field(i, j + r)) * f;
    const want = at(0) + (at(1) - at(0)) * (a - j) - 137;
    const t = taken({ gx, rows: { from, count, j, fy: a - j } });
    const r = material(bytes([mark, halfBits(1), 0, -137 + 2048], 0, 0, rows), t);
    assert.equal(r.label, 'Embers');
    assert.ok(Math.abs(r.kelvin! - want) < 0.05, `${mark}: ${r.kelvin} vs ${want}`);
  }
});

test('stone has no reading, cooled coals and gas reach room temperature', () => {
  const t = taken({ rows: { from: 360, count: 40, j: 66, fy: 0.5 } });
  assert.equal(material(bytes([0.2, halfBits(1), 0, 0], 0, 0, new Array(80).fill(900)), t).note, 'no temperature here');
  for (const [base, want] of [[300, 300], [820, 755]]) {
    const b = bytes([-1.5, halfBits(1), 0, -100], 0, 0, new Array(80).fill(base));
    assert.equal(material(b, t).kelvin, want);
  }
  assert.equal(format(gas(0), 'C'), '≈ 30 °C');
  assert.equal(format(gas(900), 'C'), '≈ 930 °C');
  assert.equal(format(gas(1390), 'C'), '≈ 1420 °C');
  assert.equal(format(gas(1390), 'F'), '≈ 2580 °F');
});

/** The page's thermometer as far as the probe touches it. */
function face() {
  const classes = new Set<string>(), vars: Record<string, string> = {};
  const el = () => ({ textContent: '', hidden: false, attributes: {} as Record<string, string>, vars: {} as Record<string, string>,
    addEventListener() {}, setAttribute(k: string, v: string) { this.attributes[k] = v; },
    style: { setProperty(this: void, _k: string, _v: string) {} } });
  const cells = Array.from({ length: 5 }, el), lit = [el(), el()], numbers = Array.from({ length: 7 }, el);
  const parts: Record<string, ReturnType<typeof el>> = { '[data-scale]': el(), '[data-map]': el(), '[data-unit]': el(), '[data-close]': el(), '[data-off]': el() };
  const root = {
    querySelectorAll: (s: string) => ({ '[data-cell]': cells, '[data-lit]': lit, '[data-scale] span': numbers })[s] ?? [],
    querySelector: (s: string) => parts[s],
    classList: { toggle(name: string, on: boolean) { classes[on ? 'add' : 'delete'](name); } },
    style: { setProperty(k: string, v: string) { vars[k] = v; } },
  } as unknown as HTMLElement;
  return { root, cells, lit, numbers, classes, vars, scale: parts['[data-scale]'] };
}

test('the heat scale follows the unit at the same pin and a fresh probe starts on the ordinary fire', () => {
  const f = face(), status = { textContent: '' };
  const probe = new Thermometer({} as GPUDevice, f.root, status as HTMLElement, () => {});
  const shown = () => f.numbers.filter(n => !n.hidden).map(n => n.textContent);
  probe.toggle();
  probe.aim(-0.3, 0.6);
  probe.pin();
  probe.map();
  assert.ok(probe.mapped && !f.scale.hidden);
  assert.deepEqual(shown(), ['200', '400', '600', '800', '1000', '1200', '1400']);
  probe.switchUnit();
  assert.deepEqual(shown(), ['400', '800', '1200', '1600', '2000', '2400']);
  probe.map();
  assert.ok(!probe.mapped && f.scale.hidden);
  assert.deepEqual([probe.pinned, probe.x, probe.v], [true, -0.3, 0.6]);
  probe.map();
  probe.toggle(false);
  probe.toggle();
  assert.ok(!probe.mapped && !probe.pinned && f.scale.hidden);
});

test('the numbers beside the map stand on the colors the shader gives those temperatures', () => {
  const shader = readFileSync('src/gpu/heat-map.wgsl', 'utf8'), page = readFileSync('template.html', 'utf8');
  const drawn = [...shader.slice(shader.indexOf('let stops'), shader.indexOf('let t =')).matchAll(/vec3f\((\d+), (\d+), (\d+)\)/g)]
    .map(m => '#' + m.slice(1).map(v => Number(v).toString(16).padStart(2, '0')).join(''));
  const bar = page.match(/linear-gradient\(0deg, (#17[^)]*)\)/)![1].split(', ');
  assert.deepEqual(bar, drawn);
  const step = Number(shader.match(/AMBIENT\) \/ (\d+)\.0/)![1]);
  assert.equal(COLDEST + step * (drawn.length - 1), HOTTEST);
  for (const unit of ['C', 'F'] as const) for (const { text, at } of ticks(unit)) {
    const kelvin = COLDEST + at * (HOTTEST - COLDEST);
    assert.ok(at > 0 && at < 1);
    assert.ok(Math.abs(kelvin - (unit === 'C' ? Number(text) + 273.15 : (Number(text) + 459.67) / 1.8)) < 1e-9);
  }
  assert.deepEqual([warmth(0), warmth(300), warmth(1000), warmth(5000)], [0, 0, 0.5, 1]);
});

test('0 and T each go round digits, heat map and off, and only change how it looks in between', () => {
  const f = face(), probe = new Thermometer({} as GPUDevice, f.root, { textContent: '' } as HTMLElement, () => {});
  const state = () => probe.on ? (probe.compact ? 'readings ' : 'instrument ') + (probe.mapped ? 'map' : 'fire') : 'off';
  const go = (step: 'cycle' | 'glance' | 'map' | 'shrink') => { probe[step](); return state(); };
  assert.deepEqual([go('cycle'), go('cycle'), go('cycle')], ['instrument fire', 'instrument map', 'off']);
  assert.deepEqual([go('glance'), go('glance'), go('glance')], ['readings fire', 'readings map', 'off']);
  assert.equal(go('map'), 'readings map', 'the map alone');
  probe.aim(0.2, 0.4);
  probe.pin();
  probe.switchUnit();
  assert.equal(go('cycle'), 'instrument map', '0 brings the instrument back as it was');
  assert.equal(go('shrink'), 'readings map');
  assert.deepEqual([probe.pinned, probe.x, probe.v, probe.unit], [true, 0.2, 0.4, 'F']);
  assert.ok(f.classes.has('compact') && f.classes.has('pinned'));
  assert.equal(go('glance'), 'off');
  assert.equal(go('cycle'), 'instrument fire', 'the next start has the instrument again');
});

test('a display digit lights the segments that make it', () => {
  const parts = (text: string) => outline(text).split('Z').length - 1;
  assert.deepEqual([...'0123456789'].map(parts), [6, 2, 5, 5, 4, 5, 6, 3, 7, 6]);
  assert.deepEqual([parts('----'), parts('    '), parts(' 684')], [4, 0, 17]);
});

test('the probe never waits for a read, moves without announcing stale heat and releases its buffer', async () => {
  Object.assign(globalThis, { GPUBufferUsage: { MAP_READ: 1, COPY_DST: 8 }, GPUMapMode: { READ: 1 } });
  let now = 0, requests = 0, destroyed = 0, finish!: () => void;
  Object.defineProperty(performance, 'now', { value: () => now, configurable: true });
  let rise = 900, surface = plain(0);
  const device = {
    createBuffer: ({ size }: { size: number }) => ({
      size,
      mapAsync: () => new Promise<void>(resolve => { requests++; finish = resolve; }),
      getMappedRange: () => bytes([0, surface, 0, 0], 0, rise),
      unmap() {},
      destroy: () => destroyed++,
    }),
  } as unknown as GPUDevice;
  const { root, cells, lit, classes } = face();
  const live = { textContent: '' } as HTMLElement;
  const thermometer = new Thermometer(device, root, live, () => {});
  const fire = {
    probe: () => ({ c: { width: 1920, height: 1200 }, spent: () => [], wood: ledger(), conditions: taken().conditions, grid: { nx, ny, h: cell } }),
  } as unknown as Fire;
  let column = -1;
  const encoder = {
    copyTextureToBuffer({ origin }: { origin: number[] }, { offset }: { offset?: number }) {
      if (offset === 8) column = origin[0];
    },
    copyBufferToBuffer() {},
  } as unknown as GPUCommandEncoder;
  const frame = (ms: number) => {
    now = ms;
    thermometer.encode(encoder, fire);
    thermometer.submitted();
  };
  const complete = async () => { finish(); await new Promise(resolve => setImmediate(resolve)); };
  frame(0);
  assert.equal(requests, 0);
  thermometer.toggle();
  thermometer.aim((47.5 - 960) / 1200, 0.4);
  frame(100);
  assert.equal(column, 92, 'a pin on a gas cell edge reads the cell to the right, like the map');
  frame(400);
  assert.equal(requests, 1, 'one outstanding read');
  thermometer.nudge(0.01, 0);
  thermometer.pin();
  await complete();
  assert.equal(live.textContent, 'Thermometer on.');
  assert.equal(cells[3].textContent, '—', 'the old aim never appears at a new pin');
  frame(420);
  await complete();
  assert.match(live.textContent!, /Pinned\. Log ≈ 630 °C, Peak gas ≈ 930 °C/);
  assert.equal(cells[4].textContent, '100% fuel left · burning');
  assert.match(live.textContent!, /100% fuel left · burning/);
  frame(635);
  assert.equal(requests, 2, 'at most four reads per second');
  rise = 100;
  frame(690);
  await complete();
  const cooling = cells[3].textContent;
  assert.notEqual(cooling, format(gas(900), 'C'));
  assert.notEqual(cooling, format(gas(100), 'C'));
  thermometer.nudge(0.01, 0);
  assert.equal(cells[1].textContent, '—', 'moving a pin clears its previous log');
  assert.equal(cells[4].textContent, '');
  frame(950);
  await complete();
  assert.equal(cells[3].textContent, format(gas(100), 'C'));
  rise = 900;
  frame(1210);
  thermometer.aim(0.2, 0.3, true);
  assert.equal(cells[3].textContent, format(gas(100), 'C'), 'no blink during a drag');
  await complete();
  assert.equal(cells[3].textContent, format(gas(900, 400), 'C'), 'a moving probe stays live');
  frame(1470);
  thermometer.aim(0.3, 0.3, true);
  thermometer.settle();
  await complete();
  assert.equal(cells[3].textContent, '—', 'release supersedes an unfinished drag read');
  rise = 510;
  frame(1730);
  await complete();
  assert.equal(cells[3].textContent, format(gas(510), 'C'));
  assert.match(live.textContent!, /Log ≈ 630 °C, Peak gas ≈ 540 °C/);
  thermometer.aim(0.3, 0.3, true);
  thermometer.pin(true);
  assert.equal(cells[3].textContent, format(gas(510), 'C'), 'pinning the same point keeps its reading');
  thermometer.nudge(0.01, 0, true);
  frame(1990);
  thermometer.nudge(0.01, 0, true);
  assert.equal(cells[3].textContent, format(gas(510), 'C'), 'holding an arrow keeps the probe live');
  rise = 240;
  await complete();
  assert.equal(cells[3].textContent, format(gas(240), 'C'));
  thermometer.settle();
  assert.equal(cells[3].textContent, '—', 'key release commits the final aim');
  surface = 0;
  frame(2250);
  await complete();
  assert.match(live.textContent!, /Surface no temperature here, Peak gas ≈ 270 °C/);
  assert.equal(cells[4].textContent, '', 'the fuel line stays clear in open air');
  assert.deepEqual(cells.slice(0, 4).map(c => c.textContent), ['Peak gas', format(gas(240), 'C'), 'Surface', '—'], 'over open air the gas leads');
  assert.deepEqual(lit.map(p => p.attributes.d), [outline(' 270'), outline('----')]);
  rise = 900;
  frame(2510);
  thermometer.map();
  await complete();
  assert.equal(cells[1].textContent, format(gas(240), 'C'), 'switching views skips the pending sample without blanking the pin');
  frame(2770);
  thermometer.reset();
  await complete();
  assert.equal(cells[1].textContent, '—');
  assert.ok(classes.has('unread') && lit.every(p => p.attributes.d === outline('----')), 'nothing stale stays lit');
  frame(3030);
  thermometer.toggle(false);
  await complete();
  frame(3290);
  assert.equal(requests, 12);
  assert.equal(destroyed, 1);
});

test('a pin stays on its log in a wider window, and waits at the edge of a narrower one', () => {
  Object.assign(globalThis, { GPUBufferUsage: { MAP_READ: 1, COPY_DST: 8 } });
  let now = 0, column = -1;
  Object.defineProperty(performance, 'now', { value: () => now += 250, configurable: true });
  const { root, vars } = face();
  const picture = { width: 960, height: 600 };
  const fire = { probe: () => ({ c: picture, spent: () => [], wood: ledger(), conditions: [], grid: { nx, ny, h: cell } }) } as unknown as Fire;
  const encoder = {
    copyTextureToBuffer({ texture, origin }: { texture: unknown; origin: number[] }) { if (texture === picture) column = origin[0]; },
    copyBufferToBuffer() {},
  } as unknown as GPUCommandEncoder;
  const thermometer = new Thermometer({ createBuffer: () => ({ size: 512 }) } as unknown as GPUDevice, root, {} as HTMLElement, () => {});
  const reads = (width: number): number[] => {
    picture.width = width;
    thermometer.resize(width, picture.height);
    thermometer.encode(encoder, fire);
    return [column, Number(vars['--x'])];
  };
  thermometer.toggle();
  thermometer.aim(0.5, 0.4);
  thermometer.pin();
  // The pixel read, and the crosshair's distance from the middle in heights of the picture.
  assert.deepEqual(reads(960), [780, 0.5]);
  assert.deepEqual(reads(1200), [900, 0.5]);
  assert.deepEqual(reads(400), [399, 1 / 3], 'the edge');
  assert.deepEqual(reads(960), [780, 0.5], 'back on its log');
  reads(400);
  thermometer.nudge(-0.0825, 0);
  assert.equal(reads(960)[0], 630, 'a nudge starts from the edge, where the crosshair was');
  reads(400);
  thermometer.resize(960, 600);
  thermometer.aim(0.7, 0.4, true);
  assert.equal(Number(vars['--x']), 0.7, 'a new pin in the wider window needs no reading first');
});
