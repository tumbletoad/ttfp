import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SLANT } from '../src/camera';
import { DT } from '../src/grid';
import { Life } from '../src/life';
import { Rng, seedOf } from '../src/rng';
import { Scene } from '../src/scene';
import { Wood } from '../src/wood';

function hearth() {
  const rng = new Rng(seedOf(77));
  const wood = new Wood(new Life(rng).patches);
  const scene = new Scene(rng.next(), 320, 1200, 0.9);
  wood.layout(scene);
  return { wood, scene };
}

test('widening reveals partly burned wood', () => {
  const { wood, scene } = hearth();
  wood.step(8, 1, 0.08, 0);
  const heat = wood.data[4];
  const wide = scene.fit(1440, 900);
  wood.layout(wide);
  assert.equal(wood.data[4], heat);
  assert.ok(wide.logs.length > scene.logs.length);
  for (const log of wide.logs.slice(scene.logs.length)) {
    const at = 4 + 12 * wood.slot(log.grain);
    assert.ok(wood.data[at] > 570 && wood.data[at + 3] > 0);
  }
});

test('burnt wood leaves its last stock in the coals and its replacement starts cold', () => {
  const { wood, scene } = hearth();
  // Exhaust an identical piece to measure the opening stock.
  const stock = hearth().wood.step(5, 1, 1e6, 0) * DT;
  let spent = 0;
  for (let i = 0; i < 6000 && spent < 0.97 * stock; i++) {
    spent += wood.step(5 + i * DT, 1, stock, 0) * DT;
  }
  const empty = wood.tend(scene, 120);
  assert.equal(empty.logs.length, 0);
  assert.ok(wood.coals > 0);
  assert.ok(Math.abs(spent + wood.coals - stock) < 1e-8);
  wood.layout(empty);
  const replacement = wood.tend(empty, 121);
  assert.equal(replacement.logs.length, 1);
  assert.notEqual(replacement.logs[0].grain, scene.logs[0].grain);
  wood.layout(replacement);
  const at = 4 * (1 + 3 * wood.slot(replacement.logs[0].grain));
  assert.deepEqual([...wood.data.slice(at, at + 4)], [300, 0, 0, 0]);
  assert.equal(wood.step(121, 1, 0.08, 0), 0);
});

test('a replacement comes over the lip and settles without jumping through a support', () => {
  const rng = new Rng(seedOf(16));
  new Life(rng);
  const scene = new Scene(rng.next(), 2560, 1080, 0.9);
  const next = scene.place(scene.fresh()!)!;
  const incoming = () => next.logs.at(-1)!;
  const heights = () => [incoming().a, incoming().b].map(([_, y, z]) => y - SLANT * z);
  const length = () => Math.hypot(...incoming().b.map((x, i) => x - incoming().a[i]));
  const size = length();
  let y = heights();
  assert.ok(Math.max(...y) < 0);
  for (let i = 0; i < 90; i++) {
    next.advance(DT);
    const h = heights();
    assert.ok(h.every((v, j) => Math.abs(v - y[j]) < 0.035));
    assert.ok(Math.abs(length() - size) < 1e-10);
    y = h;
  }
  assert.equal(incoming(), next.landing(incoming().grain));
});

test('a panorama can replace its wood up to the picking limit', () => {
  const rng = new Rng(seedOf(17));
  new Life(rng);
  const full = new Scene(rng.next(), 640, 16, 0.9);
  assert.equal(full.logs.length, 255);
  assert.equal(full.fresh(), undefined);
  const gap = full.remove(full.logs.at(-1)!.grain);
  const piece = gap.fresh()!;
  assert.equal(gap.place(piece)!.logs.length, 255);
});

test('a fracture transfers only heat and scorch from the part each fragment occupied', () => {
  const rng = new Rng(seedOf(17));
  const wood = new Wood(new Life(rng).patches);
  let scene = new Scene(rng.next(), 1440, 900, 0.9);
  wood.layout(scene);
  // Spend stock faster, without changing the order of the heat and fall steps.
  for (let t = 1; t <= 90; t++) {
    for (let i = 0; i < 60; i++) {
      if (scene.advance(DT)) wood.layout(scene);
      wood.step(t + i * DT, scene.bedHalf, 2, 0);
    }
    const prior = new Map(scene.logs.map(l => [l.grain, wood.slot(l.grain)]));
    const next = wood.tend(scene, t);
    if (scene === next) continue;
    const old = wood.data.slice();
    wood.layout(next);
    const children = next.logs.filter(l => l.source !== undefined).sort((a, b) => a.grain - b.grain);
    if (children.length) {
      assert.equal(children.length, 2);
      const source = children[0].source!;
      const skin = (data: Float32Array, slot: number) => [0, 1, 2].map(i => {
        const k = 4 * (1 + 3 * slot + i);
        return [data[k], data[k + 3]];
      });
      const before = skin(old, prior.get(source)!);
      assert.ok(new Set(before.map(p => p[0])).size > 1);
      assert.ok(new Set(before.map(p => p[1])).size > 1);
      const after = children.flatMap(l => {
        const base = 16 + 16 * next.logs.indexOf(l);
        assert.equal(next.pack()[base + 13], source);
        return skin(wood.data, wood.slot(l.grain));
      });
      const lengths = children.map(l => Math.hypot(l.a[0] - l.b[0], l.a[1] - l.b[1], l.a[2] - l.b[2]));
      assert.ok(Math.min(...lengths) >= 0.09);
      assert.ok(Math.abs(lengths[0] - lengths[1]) > 0.01);
      const cut = lengths[0] / (lengths[0] + lengths[1]);
      let startAt = 0;
      for (const [j, current] of after.entries()) {
        const endAt = j < 3 ? (j + 1) * cut : 3 - (5 - j) * (1 - cut);
        const from = before.filter((_, i) => i + 1 > startAt + 1e-6 && i < endAt - 1e-6);
        for (const [k, value] of current.entries()) {
          const values = from.map(pair => pair[k]);
          assert.ok(value >= Math.min(...values) && value <= Math.max(...values));
        }
        startAt = endAt;
      }
      return;
    }
    scene = next;
  }
  assert.fail('no span broke');
});
