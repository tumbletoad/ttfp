import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FLOOR } from '../src/camera';
import type { Fire } from '../src/fire';
import { Renderer } from '../src/render';
import { type Taken, Thermometer, airflow, format, gas, half, material } from '../src/thermo';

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
  const b = new ArrayBuffer(16 + 4 * rows.length);
  new Uint16Array(b, 0, 4).set([halfBits(c[0]), c[1], halfBits(c[2]), halfBits(c[3])]);
  new Uint8Array(b, 8, 4)[2] = front;
  new Float32Array(b, 12).set([rise, ...rows]);
  return b;
}
const taken = (extra: Partial<Taken> = {}): Taken => ({
  aim: 0, gen: 0, size: 16, gx: nx / 2, nx, cell, wood: ledger(), conditions: Array(10).fill('burning'), ...extra,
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
  const aim = (at: number) => material(bytes([0, plain(2), 0, 0], at), t).note;
  assert.equal(aim(84), 'Fuel 75% · wet');
  assert.equal(aim(85), 'Fuel <1% · burning');
  assert.equal(aim(169), 'Fuel <1% · burning');
  assert.equal(aim(170), 'Fuel 100% · drying');
});

test('the probe reads the foremost saved log through holes until live wood takes over', () => {
  // One texel per surface. The live pile has already reused slot zero.
  const pixel = (owner: number, front: number, depth: number) => [
    Uint8Array.of(0, 0, 0, depth), Uint8Array.of(0, 0, front, 0),
    Object.assign(new Uint8Array(bytes([0, owner, 0, 0]), 0, 8), { width: 100, height: 100 }),
  ];
  const fade = { start: 0, steps: 600, saved: [], rect: [38, 70, 13, 11] };
  const fades = [
    { ...fade, slot: 0, state: ledger().slice(-12), textures: pixel(plain(0), 85, 120) },
    { ...fade, slot: 1, state: ledger().slice(4, 16), textures: pixel(0x8400 + (1 << 5) + 7, 255, 120) },
  ];
  const read = (depth: number, alpha = 0) => {
    const surfaces: Uint8Array[] = pixel(plain(0), 0, depth);
    const renderer = Object.assign(Object.create(Renderer.prototype), { surfaces, fades, ticks: 300, alpha });
    const grid = { nx, ny, h: cell, at: { heat: 0 } };
    const fire = { probe: () => ({ ...renderer.probe, wood: ledger(), conditions: taken().conditions, grid }) } as unknown as Fire;
    const buffer = new Uint8Array(512);
    const meter: Thermometer = Object.assign(Object.create(Thermometer.prototype), {
      on: true, u: 0.5, v: 0.8, due: 0, buffer: { size: buffer.length },
    });
    meter.encode({
      copyBufferToBuffer() {},
      copyTextureToBuffer({ texture, origin }: { texture: Uint8Array; origin: number[] }, { offset = 0 }) {
        assert.deepEqual(origin, surfaces.includes(texture) ? [50, 80] : [12, 10]);
        buffer.set(texture, offset);
      },
    } as unknown as GPUCommandEncoder, fire);
    const t = meter['taken']!;
    const { label, kelvin, note } = material(buffer.buffer.slice(0, t.size), t);
    assert.equal(note.includes('Fuel'), label === 'Log', 'a fading piece never borrows the new owner’s fuel');
    return [label, kelvin];
  };
  assert.deepEqual(read(121), ['Spent log', 1300]);
  fades[1].textures = pixel(plain(2), 255, 120);
  assert.deepEqual(read(121), ['Spent log', 600]);
  assert.deepEqual(read(122), ['Log', 900]);
  assert.deepEqual(read(121, 0.01), ['Log', 900]);
});

test('a burned-out or unknown slot reads as an edge, with no number', () => {
  assert.deepEqual(material(bytes([0, plain(1), 0, 0]), taken()), { label: 'Log', note: 'Log edge' });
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
  assert.equal(material(bytes([0.2, halfBits(1), 0, 0], 0, 0, new Array(80).fill(900)), t).note, 'No surface reading');
  for (const [base, want] of [[300, 300], [820, 755]]) {
    const b = bytes([-1.5, halfBits(1), 0, -100], 0, 0, new Array(80).fill(base));
    assert.equal(material(b, t).kelvin, want);
  }
  assert.equal(format(gas(0), 'C'), '≈ 30 °C');
  assert.equal(format(gas(900), 'C'), '≈ 930 °C');
  assert.equal(format(gas(1390), 'C'), '≈ 1420 °C');
  assert.equal(format(gas(1390), 'F'), '≈ 2580 °F');
});

test('air travels up the picture for positive vertical flow and has no direction at rest', () => {
  assert.equal(airflow(0.03, -0.02), 'Air still');
  assert.equal(airflow(-0.3, 0.4), 'Air 0.5 m/s up left');
  assert.equal(airflow(0.7, -0.64), 'Air 0.9 m/s down right');
  assert.equal(airflow(-2.51, -0.1), 'Air 2.5 m/s left');
  assert.equal(airflow(NaN, 0), 'Air —');
});

test('the airflow sample uses the temperature cell and leaves the rows of coal heat intact', () => {
  for (const v of [0.2, 0.81]) {
    const grid = { nx, ny, h: cell, at: { heat: 0, mu: nx * ny, mv: 2 * nx * ny } };
    const fire = {
      probe: () => ({ c: { width: 960, height: 600 }, spent: () => [], wood: ledger(), conditions: taken().conditions, grid }),
    } as unknown as Fire;
    const copies: [number, number][] = [];
    const probe: Thermometer = Object.assign(Object.create(Thermometer.prototype), {
      on: true, flow: true, u: 0.2, v, due: 0, buffer: { size: 512 },
    });
    probe.encode({
      copyTextureToBuffer() {},
      copyBufferToBuffer(_: unknown, src: number, _dst: unknown, to: number) { copies.push([src, to]); },
    } as unknown as GPUCommandEncoder, fire);
    const t = probe['taken']!;
    const start = 16 + 8 * (t.rows?.count ?? 0);
    assert.equal(t.wind, start);
    assert.deepEqual(copies.slice(-2), [[copies[0][0] + grid.at.mu * 4, start], [copies[0][0] + grid.at.mv * 4, start + 4]]);
    assert.equal(t.size, start + 8);
  }
});

test('the heat scale follows the unit at the same pin and a fresh probe starts on the ordinary fire', () => {
  const scale = { hidden: true }, labels = Array.from({ length: 3 }, () => ({ textContent: '' }));
  const status = { textContent: '' };
  const root = {
    querySelectorAll: (s: string) => s.startsWith('[data-scale]') ? labels : Array.from({ length: 5 }, () => ({})),
    querySelector: (s: string) => s === '[data-scale]' ? scale : { addEventListener() {}, setAttribute() {} },
    style: { setProperty() {} }, classList: { toggle() {} },
  } as unknown as HTMLElement;
  const probe = new Thermometer({} as GPUDevice, root, status as HTMLElement);
  probe.toggle();
  probe.aim(0.35, 0.6);
  probe.pin();
  probe.air();
  assert.ok(probe.flow && !probe.mapped);
  probe.map();
  assert.ok(probe.mapped && !scale.hidden);
  assert.deepEqual(labels.map(l => l.textContent), ['30 °C', '730 °C', '1430 °C']);
  probe.switchUnit();
  assert.deepEqual(labels.map(l => l.textContent), ['80 °F', '1340 °F', '2600 °F']);
  probe.map();
  assert.ok(probe.flow && !probe.mapped && scale.hidden);
  assert.deepEqual([probe.pinned, probe.u, probe.v], [true, 0.35, 0.6]);
  probe.map();
  probe.toggle(false);
  probe.toggle();
  assert.ok(!probe.flow && !probe.mapped && !probe.pinned && scale.hidden);
});

test('the probe never waits for a read, moves without announcing stale heat and releases its buffer', async () => {
  Object.assign(globalThis, { GPUBufferUsage: { MAP_READ: 1, COPY_DST: 8 }, GPUMapMode: { READ: 1 } });
  let now = 0, requests = 0, destroyed = 0, finish!: () => void;
  Object.defineProperty(performance, 'now', { value: () => now, configurable: true });
  let rise = 900;
  const device = {
    createBuffer: ({ size }: { size: number }) => ({
      size,
      mapAsync: () => new Promise<void>(resolve => { requests++; finish = resolve; }),
      getMappedRange: () => bytes([0, plain(0), 0, 0], 0, rise),
      unmap() {},
      destroy: () => destroyed++,
    }),
  } as unknown as GPUDevice;
  const cells = Array.from({ length: 5 }, () => ({ textContent: '' }));
  const root = {
    querySelectorAll: () => cells,
    querySelector: () => ({ addEventListener() {}, setAttribute() {} }),
    classList: { add() {}, toggle() {} },
    style: { setProperty() {} },
  } as unknown as HTMLElement;
  const live = { textContent: '' } as HTMLElement;
  const thermometer = new Thermometer(device, root, live);
  const fire = {
    probe: () => ({ c: { width: 1920, height: 1200 }, spent: () => [], wood: ledger(), conditions: taken().conditions, grid: { nx, ny, h: cell, at: { heat: 0 } } }),
  } as unknown as Fire;
  let column = -1;
  const encoder = {
    copyTextureToBuffer() {},
    copyBufferToBuffer(_src: unknown, from: number, _dst: unknown, to: number) {
      if (to === 12) column = from / 4 % nx;
    },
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
  thermometer.aim(47.5 / 1920, 0.4);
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
  assert.equal(cells[4].textContent, 'Fuel 100% · burning');
  assert.match(live.textContent!, /Fuel 100% · burning/);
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
  frame(2250);
  await complete();
  assert.match(live.textContent!, /Peak gas ≈ 270 °C/);
  frame(2510);
  thermometer.reset();
  await complete();
  assert.equal(cells[3].textContent, '—');
  frame(2770);
  thermometer.toggle(false);
  await complete();
  frame(3030);
  assert.equal(requests, 11);
  assert.equal(destroyed, 1);
});
