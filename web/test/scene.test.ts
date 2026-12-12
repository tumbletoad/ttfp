import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Life } from '../src/life';
import { Rng, seedOf } from '../src/rng';
import { FLOOR, Scene } from '../src/scene';

function hearth(seed: number, w: number, h: number, spread = 0.9) {
  const rng = new Rng(seedOf(seed));
  new Life(rng);
  return new Scene(rng.next(), w, h, spread);
}

// Probe the finished surfaces in world space, independently of the drop.
function solid(l: Scene['logs'][number]) {
  const [x, y, z] = l.a;
  const dx = l.b[0] - x, dy = l.b[1] - y, dz = l.b[2] - z;
  const length = Math.hypot(dx, dy, dz), span = Math.hypot(dx, dz);
  const rings = l.girth.map((g, i) => g * ((3 - i) * l.ra + i * l.rb) / 3);
  const radius = (t: number) => {
    const k = Math.min(2, Math.floor(3 * t));
    return rings[k] + (3 * t - k) * (rings[k + 1] - rings[k]);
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
      const radial = Math.sqrt(Math.max(0, a * a + b * b + c * c - s * s));
      return Math.max(-s, s - length, radial - radius(Math.max(0, Math.min(1, s / length))));
    },
    sample(visit: (x: number, y: number, z: number, along: number) => void) {
      for (let i = 0; i <= 60; i++) {
        const t = i / 60, r = radius(t);
        for (let j = 0; j < 48; j++) {
          const down = r * Math.cos(j * Math.PI / 24), side = r * Math.sin(j * Math.PI / 24);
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
    [38, 640, 640], [5, 1440, 900], [6, 3840, 1080, 1], [1, 1440, 900, 0], [23, 320, 1200],
  ]) {
    const scene = hearth(seed, w, h, spread);
    const logs = scene.logs.map(solid);
    assert.ok(logs.length);
    for (const [i, log] of logs.entries()) {
      const name = `seed ${seed}, ${w}×${h}, log ${i}`;
      let clearance = Infinity, first = Infinity, last = -Infinity;
      log.sample((x, y, z, along) => {
        let d = y - FLOOR;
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
    assert.ok(logs.some(l => Math.max(l.a[1], l.b[1]) > 0.17));
    assert.ok(logs.some(l => Math.abs(l.a[2] - l.b[2]) > 0.12));
    const core = logs.filter(l => l.solid);
    assert.ok(core.some(l => l.a[0] * l.b[0] < 0));
    assert.ok(core.reduce((sum, l) => sum + Math.abs(l.a[0] - l.b[0]), 0) < 1.8 * bedHalf);
  }
});
