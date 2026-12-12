import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Life } from '../src/life';
import { Rng, seedOf } from '../src/rng';
import { type Log, Scene, timber } from '../src/scene';

function hearth(seed: number, w: number, h: number, spread = 0.9) {
  const rng = new Rng(seedOf(seed));
  new Life(rng);
  return new Scene(rng.next(), w, h, spread);
}

// Probe the finished surfaces in world space, independently of the drop.
function solid(l: Scene['logs'][number], blocksKey: number) {
  const [x, y, z] = l.a;
  const dx = l.b[0] - x, dy = l.b[1] - y, dz = l.b[2] - z;
  const length = Math.hypot(dx, dy, dz), span = Math.hypot(dx, dz);
  const { roll, split } = timber(l, blocksKey);
  const bevel = 0.45 + 0.4 * split;
  const sin = Math.sin(roll), cos = Math.cos(roll);
  const radius = (t: number) => {
    const k = Math.min(2, Math.floor(3 * t));
    return (l.ra + t * (l.rb - l.ra)) * (l.girth[k] + (3 * t - k) * (l.girth[k + 1] - l.girth[k]));
  };
  let mass = 0, moment = 0;
  for (let i = 0; i < 60; i++) {
    const t = (i + 0.5) / 60;
    mass += radius(t) ** 2;
    moment += t * radius(t) ** 2;
  }
  return {
    balance: moment / mass,
    outside(px: number, py: number, pz: number) {
      const a = px - x, b = py - y, c = pz - z;
      const s = (a * dx + b * dy + c * dz) / length;
      const side = (c * dx - a * dz) / span, up = (b * length - s * dy) / span;
      const u = cos * side + sin * up, v = cos * up - sin * side;
      const r = radius(Math.max(0, Math.min(1, s / length)));
      const radial = Math.sqrt(u * u + v * v);
      const cut = 0.16 * r + 0.55 * Math.max(0, radial - 0.78 * r);
      return Math.max(cut - Math.min(s, length - s), radial - 0.995 * r, u - split * r, 0.95 * v - 0.32 * u - bevel * r);
    },
    sample(visit: (x: number, y: number, z: number, along: number) => void) {
      for (let j = 0; j < 64; j++) {
        const angle = j * Math.PI / 32;
        const u = Math.cos(angle), v = Math.sin(angle);
        const scale = 1 / Math.max(1 / 0.995, u / split, (0.95 * v - 0.32 * u) / bevel);
        const cut = (0.16 + 0.55 * Math.max(0, scale - 0.78)) / length;
        for (let i = 0; i <= 60; i++) {
          const t = cut * radius(0) + (1 - cut * (radius(0) + radius(1))) * i / 60;
          const r = radius(t) * scale;
          const down = -r * (sin * u + cos * v), side = r * (cos * u - sin * v);
          const along = t + down * dy / (length * span);
          visit(x + dx * along - dz * side / span, y + dy * t - down * span / length,
            z + dz * along + dx * side / span, along);
        }
      }
    },
  };
}

test('logs clear the floor and one another and have support on both sides of their weight', () => {
  for (const [seed, w, h, spread] of [
    [17, 1440, 900], [113, 2560, 1080], [17, 900, 1440], [10, 2560, 1080],
    [9, 1440, 900], [11, 2560, 1080], [29, 900, 1440], [38, 640, 640], [5, 1440, 900],
    [6, 3840, 1080, 1], [1, 1440, 900, 0], [77, 320, 1200],
  ]) {
    const scene = hearth(seed, w, h, spread);
    const floor = scene.bedBase(scene.bedHalf, 0);
    const blocksKey = new Uint32Array(scene.pack().buffer)[8];
    const logs = scene.logs.map(log => solid(log, blocksKey));
    assert.ok(logs.length);
    for (const [i, log] of logs.entries()) {
      const name = `seed ${seed}, ${w}×${h}, log ${i}`;
      let clearance = Infinity, first = Infinity, last = -Infinity;
      log.sample((x, y, z, along) => {
        let d = y - floor;
        for (let j = 0; j < i; j++) d = Math.min(d, logs[j].outside(x, y, z));
        clearance = Math.min(clearance, d);
        if (d < 0.002 || y <= scene.bedBase(x, z) + 0.002) {
          first = Math.min(first, along);
          last = Math.max(last, along);
        }
      });
      assert.ok(clearance > -0.0005, `${name} penetrates by ${-clearance} m`);
      assert.ok(first < log.balance && last > log.balance, `${name} supported only at ${first}..${last}`);
    }
  }
});

test('a wide fire has layered wood, room between core logs and repeatable placement', () => {
  for (const seed of [1, 6, 17, 23, 42, 71, 113, 338]) {
    const scene = hearth(seed, 2560, 1080);
    assert.deepEqual(scene.pack(), hearth(seed, 2560, 1080).pack());
    const { logs, bedHalf } = scene;
    assert.ok(logs.some(l => Math.min(l.a[0], l.b[0]) < -0.75 * bedHalf));
    assert.ok(logs.some(l => Math.max(l.a[0], l.b[0]) > 0.75 * bedHalf));
    const floor = scene.bedBase(bedHalf, 0);
    assert.ok(logs.some(l => Math.max(l.a[1], l.b[1]) > floor + 0.11));
    assert.ok(logs.some(l => Math.abs(l.a[2] - l.b[2]) > 0.12));
    const core = logs.filter(l => l.core);
    assert.ok(core.some(l => l.a[0] * l.b[0] < 0));
    assert.ok(core.reduce((sum, l) => sum + Math.abs(l.a[0] - l.b[0]), 0) < 1.8 * bedHalf);
  }
});

const length = (l: Log) => Math.hypot(...l.b.map((x, i) => x - l.a[i]));

function finish(scene: Scene) {
  for (let i = 0; i < 45; i++) if (!scene.advance(1 / 60)) return scene;
  assert.fail('the pile did not come to rest');
}

test('a slipping log gains speed only as it falls', () => {
  for (const [seed, base] of [[91, -1], [29, -2]]) {
    const scene = hearth(seed, 1440, 900).remove(base);
    const log = () => scene.logs.find(l => l.grain === 2)!;
    const u = solid(log(), new Uint32Array(scene.pack().buffer)[8]).balance;
    const center = ({ a, b }: Log) => a.map((v, i) => v + u * (b[i] - v));
    const [x, y, z] = center(log()), dt = 1 / 60;
    const tolerance = 0.0001; // The surface samples approximate the center of mass.
    let height = y, drop = 0;
    for (let i = 1; i <= 45 && scene.advance(dt); i++) {
      const [cx, cy, cz] = center(log());
      assert.ok(height - cy <= drop + 9.81 * dt * dt + tolerance, `seed ${seed}, step ${i} fell too far`);
      assert.ok(Math.hypot(cx - x, cz - z) <= 4.905 * (i * dt) ** 2 + tolerance, `seed ${seed}, step ${i} slid too far`);
      drop = Math.max(0, height - cy);
      height = cy;
    }
    assert.ok(height < y);
    assert.equal(scene.advance(dt), false);
  }
});

test('removing a support tips only its load and leaves a clear, stable rest', () => {
  const scene = hearth(17, 1440, 900);
  const next = scene.remove(0);
  const before = scene.logs.filter(l => l.grain !== 0);
  assert.deepEqual(next.logs, before);
  const i = before.findIndex(l => l.grain === 3);
  const end = next.landing(3)!;
  next.advance(1 / 60);
  assert.ok(next.logs[i].b[1] < before[i].b[1] && next.logs[i].b[1] > end.b[1]);
  assert.ok(Math.abs(length(next.logs[i]) - length(before[i])) < 1e-10);
  finish(next);
  assert.deepEqual(next.logs, before.with(i, end));
  assert.ok(end.b[1] < before[i].b[1] - 0.05);
  const key = new Uint32Array(next.pack().buffer)[8];
  const others = next.logs.filter(l => l !== end).map(l => solid(l, key));
  let clearance = Infinity, air = Infinity;
  solid(end, key).sample((x, y, z) => {
    for (const q of others) clearance = Math.min(clearance, q.outside(x, y, z));
    air = Math.min(air, y - next.bedBase(x, z));
  });
  assert.ok(clearance > -0.0005 && Math.min(air, clearance) < 0.002);
});

test('resize extends a tended bed once, remembers removals, and respects an empty fire', () => {
  const start = hearth(17, 1440, 900);
  const tended = finish(start.remove(0));
  assert.deepEqual(tended.fit(2880, 1800).logs, tended.logs);
  let scene = tended.fit(3840, 1080);
  assert.ok(scene.logs.length > tended.logs.length);
  assert.deepEqual(scene.logs.slice(0, tended.logs.length), tended.logs);
  assert.equal(scene.landing(0), undefined);
  assert.equal(new Set(scene.logs.map(l => l.grain)).size, scene.logs.length);
  assert.deepEqual(scene.fit(320, 1200).fit(3840, 1080).pack(), scene.pack());
  for (const l of scene.logs) scene = scene.remove(l.grain);
  assert.equal(scene.fit(5120, 1080).pack()[2], 0);
  assert.deepEqual(hearth(17, 1440, 900).pack(), start.pack());
});

test('an empty opening can grow and a cleared bed stays empty on widening', () => {
  const slit = hearth(8, 1, 1200);
  assert.equal(slit.logs.length, 0);
  const wide = slit.fit(1440, 900);
  assert.ok(wide.logs.length > 1);
  let empty = wide;
  for (const log of wide.logs) empty = empty.remove(log.grain);
  assert.equal(empty.fit(1, 1200).fit(3840, 1080).logs.length, 0);
});
