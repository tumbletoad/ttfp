import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Life } from '../src/life';
import { Rng, seedOf } from '../src/rng';
import { Scene, timber } from '../src/scene';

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

test('a wider view uncovers new logs once and the original pile stays put', () => {
  const small = hearth(17, 540, 1200);
  const wide = small.fit(2560, 1080);
  assert.ok(wide.logs.length > small.logs.length);
  assert.deepEqual(wide.logs.slice(0, small.logs.length), small.logs);
  const again = wide.fit(540, 1200, 0).fit(2560, 1080, 0.9);
  assert.deepEqual(again.logs, wide.logs);
  assert.equal(new Set(again.logs.map(l => l.grain)).size, again.logs.length);
});
