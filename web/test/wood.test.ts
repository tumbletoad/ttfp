import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SLANT } from '../src/camera';
import { DT } from '../src/grid';
import { Life } from '../src/life';
import { Rng, seedOf } from '../src/rng';
import { grip, type Log, Scene } from '../src/scene';
import { Wood } from '../src/wood';

function hearth() {
  const rng = new Rng(seedOf(77));
  const wood = new Wood(new Life(rng).patches);
  const scene = new Scene(rng.next(), 320, 1200, 0.9);
  wood.layout(scene);
  return { wood, scene };
}

test('removing the last split keeps the bed empty, adding one lets it catch gradually', () => {
  const { wood, scene } = hearth();
  const empty = scene.remove(scene.logs[0].grain).fit(1440, 900);
  wood.layout(empty);
  assert.equal(wood.tend(empty, 3600), empty);
  assert.equal(wood.step(3600, empty.bedHalf, 0.08, 0), 0);
  const fresh = empty.place(grip(empty.fresh()!, 0.5, [0, 0.3, 0]))!;
  for (let i = 0; i < 60; i++) fresh.advance(DT);
  wood.layout(fresh);
  assert.equal(wood.step(3601, fresh.bedHalf, 0.08, 0), 0);
  for (let i = 1; i < 600; i++) wood.step(3601 + i * DT, fresh.bedHalf, 0.08, 0);
  assert.ok(wood.step(3611, fresh.bedHalf, 0.08, 0) > 0);
});

test('Add wood on an empty narrow bed lets the first piece catch from cold', () => {
  const { wood, scene } = hearth();
  const empty = scene.remove(scene.logs[0].grain);
  wood.layout(empty);
  const added = empty.add(empty.fresh()!)!;
  assert.equal(added.logs.length, 1);
  wood.layout(added);
  assert.equal(wood.step(65, added.bedHalf, 0.08, 0), 0);
  for (let i = 1; i < 600; i++) {
    if (added.advance(DT)) wood.layout(added);
    wood.step(65 + i * DT, added.bedHalf, 0.08, 0);
  }
  assert.ok(wood.step(75, added.bedHalf, 0.08, 0) > 0);
});

test('widening reveals partly burned wood and keeps a fresh addition cold', () => {
  const { wood, scene } = hearth();
  wood.step(8, 1, 0.08, 0);
  const heat = wood.data[4];
  const wide = scene.fit(1440, 900);
  const hand = wide.fresh()!;
  wood.layout(wide.place(hand)!, false, 8);
  assert.equal(wood.data[4], heat);
  assert.ok(wide.logs.length > scene.logs.length);
  for (const log of wide.logs.slice(scene.logs.length)) {
    const at = 4 + 12 * wood.slot(log.grain);
    assert.equal(wood.data[at], 730);
    assert.ok(wood.data[at + 3] > 0);
  }
  const at = 4 + 12 * wood.slot(hand.grain);
  assert.deepEqual([...wood.data.slice(at, at + 4)], [300, 0, 0, 0]);
});

test('a hot Add preview keeps its heat only if placed, even on an immediate retry', () => {
  for (const cancel of [true, false]) {
    const { wood, scene } = hearth();
    const empty = scene.remove(scene.logs[0].grain).fit(1440, 900);
    wood.layout(empty);
    const log = grip(empty.fresh()!, 0.5, [0, 0.07, 0]);
    wood.layout(empty.carry(log, 1), true);
    for (let i = 0; i < 400; i++) wood.step(10 + i * DT, empty.bedHalf, 0.08, 0);
    const start = 4 + 12 * wood.slot(log.grain);
    const hot = wood.data[start], dose = wood.data[start + 3];
    assert.ok(dose > 0);
    assert.ok(hot > 600);
    if (cancel) wood.release(empty);
    const placed = empty.place(log)!;
    wood.release(placed);
    wood.layout(placed);
    const placedAt = 4 + 12 * wood.slot(log.grain);
    assert.equal(wood.data[placedAt], cancel ? 300 : hot);
    assert.equal(wood.data[placedAt + 3], cancel ? 0 : dose);
    assert.equal(wood.step(17, empty.bedHalf, 0.08, 0) === 0, cancel);
  }
});

test('cancelling Add during a natural vacancy still lets the tender refill it', () => {
  const { wood, scene } = hearth();
  wood.step(5, 1, 1e6, 0);
  const empty = wood.tend(scene, 6);
  wood.layout(empty);
  wood.layout(empty.carry(empty.fresh()!, 1), true);
  wood.release(empty);
  wood.layout(empty);
  assert.equal(wood.tend(empty, 8).logs.length, 1);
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

test('after a crop the tender replaces the last burning log close enough to catch', () => {
  const rng = new Rng(seedOf(53));
  const wood = new Wood(new Life(rng).patches);
  let scene = new Scene(rng.next(), 1440, 900, 0.9);
  const last = scene.logs[0].grain;
  wood.layout(scene);
  for (const log of scene.logs.slice(1)) scene = scene.remove(log.grain);
  scene = scene.fit(320, 1200);
  wood.layout(scene);
  const reach = scene.reach(scene.spread);
  // Spend stock faster, keeping the real cooling and settling steps.
  for (let t = 0; t < 60; t++) {
    for (let i = 0; i < 60; i++) {
      if (scene.advance(DT)) wood.layout(scene);
      wood.step(t + i * DT, reach, 4, 0);
    }
    scene = wood.tend(scene, t + 1);
    wood.layout(scene);
  }
  assert.ok(scene.logs.every(log => log.grain !== last));
  assert.ok(wood.step(60, reach, 0.08, 0) > 0);
});

test('only the end that catches scorches, and cooling cannot undo it', () => {
  const { wood, scene } = hearth();
  const empty = scene.remove(scene.logs[0].grain).fit(1440, 900);
  const log = grip(empty.fresh()!, 0.97, [0.075, 0.205, 0.01]);
  const held = empty.carry(log, 1);
  wood.layout(held, true);
  const start = 4 * (1 + 3 * wood.slot(log.grain));
  const end = start + 8;
  assert.equal(wood.data[end + 3], 0);
  for (let i = 0; i < 360; i++) wood.step(10 + i * DT, 1, 0.08, 0);
  const dose = wood.data[end + 3], heat = wood.data[end];
  assert.ok(dose > 0);
  assert.equal(wood.data[start + 3], 0);
  wood.layout(held.fit(720, 1280), true);
  for (let i = 0; i < 1200; i++) wood.step(16 + i * DT, 0, 0, 0);
  assert.ok(wood.data[end] < heat);
  assert.equal(wood.data[end + 3], dose);
});

test('a replacement comes over the lip and settles without jumping through a support', () => {
  const rng = new Rng(seedOf(16));
  new Life(rng);
  const scene = new Scene(rng.next(), 2560, 1080, 0.9);
  const next = scene.place(scene.fresh('tender')!, 'tender')!;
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

test('a panorama can replace its wood above the hand limit, up to the picking limit', () => {
  const rng = new Rng(seedOf(17));
  new Life(rng);
  const full = new Scene(rng.next(), 640, 16, 0.9);
  assert.equal(full.logs.length, 255);
  assert.equal(full.fresh('tender'), undefined);
  const gap = full.remove(full.logs.at(-1)!.grain);
  assert.equal(gap.fresh(), undefined);
  const piece = gap.fresh('tender')!;
  assert.equal(gap.place(piece), undefined);
  assert.equal(gap.place(piece, 'tender')!.logs.length, 255);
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

test('removing a fragment preserves the fractional target and delays refilling a lone stub', () => {
  const rng = new Rng(seedOf(53));
  const wood = new Wood(new Life(rng).patches);
  const scene = new Scene(rng.next(), 1440, 900, 0.9);
  wood.layout(scene);
  // Spend one loaded span while the other pieces keep all their stock.
  let span = scene;
  for (const l of scene.logs) if (l.grain !== -2) span = span.remove(l.grain);
  wood.layout(span, true);
  for (let i = 0; i <= 1200; i++) wood.step(i * DT, scene.bedHalf, 4, 0);
  const broken = wood.tend(scene, 20);
  const children = broken.logs.filter(l => l.source === -2);
  assert.equal(children.length, 2);
  wood.layout(broken);
  const less = broken.remove(children[0].grain);
  for (let i = 0; i < 60; i++) less.advance(DT);
  wood.layout(less, false, 21);
  assert.equal(wood.tend(less, 120).logs.length, less.logs.length);

  let last = less;
  for (const l of less.logs) if (l.grain !== children[1].grain) last = last.remove(l.grain);
  for (let i = 0; i < 60; i++) last.advance(DT);
  wood.layout(last, false, 121);
  assert.equal(wood.tend(last, 122).logs.length, 1);
  assert.equal(wood.tend(last, 200).logs.length, 2);
});

test('a cancelled lift keeps the stock, heat and slot of the absent piece', () => {
  const { wood, scene } = hearth();
  const grain = scene.logs[0].grain;
  wood.step(1, 1, 0.08, 0);
  const slot = wood.slot(grain);
  const heat = wood.data[4 + 12 * slot];
  const lifted = scene.remove(grain);
  wood.layout(lifted, true);
  assert.equal(wood.step(2, 1, 0.08, 0), 0);
  wood.layout(lifted.fit(540, 1200), true);
  wood.layout(scene);
  assert.equal(wood.slot(grain), slot);
  assert.equal(wood.data[4 + 12 * slot], heat);
  assert.equal(wood.tend(scene, 30), scene);
});

test('a spent stick burns back from its ends to a short coal, with its grain in place', () => {
  const rng = new Rng(seedOf(17));
  const wood = new Wood(new Life(rng).patches);
  let scene = new Scene(rng.next(), 1440, 900, 0.9);
  wood.layout(scene);
  const size = (l: Log) => Math.hypot(...l.a.map((x, i) => x - l.b[i]));
  const point = (l: Log, s: number) => l.a.map((x, i) => x + (s - (l.grainOffset ?? 0)) / size(l) * (l.b[i] - x));
  let gone = 0, shorter = 0;
  for (let t = 1; t <= 900 && gone < 4; t++) {
    for (let i = 0; i < 60; i++) {
      if (scene.advance(DT)) wood.layout(scene);
      wood.step(t + i * DT, scene.bedHalf, 0.35, 0);
    }
    const next = wood.tend(scene, t);
    for (const l of scene.logs) {
      const now = next.logs.find(n => n.grain === l.grain);
      if (!now) {
        if (next.logs.some(n => n.source === (l.source ?? l.grain) && !scene.logs.includes(n))) continue;
        gone++;
        assert.ok(size(l) < 0.07, `a stick of ${size(l)} m vanished`);
      } else if (size(l) - size(now) > 0.005) {
        shorter++;
        // The same fibres stay where they were in the hearth.
        const s = (now.grainOffset ?? 0) + size(now) / 2;
        assert.ok(Math.hypot(...point(l, s).map((x, i) => x - point(now, s)[i])) < 1e-9);
      }
    }
    if (next !== scene) wood.layout(next);
    scene = next;
  }
  assert.ok(gone >= 4 && shorter > 4);
});

test('a stick whose ends have burnt out still burns back, and leaves other wood alone', () => {
  const rng = new Rng(seedOf(17));
  const wood = new Wood(new Life(rng).patches);
  let scene = new Scene(rng.next(), 1440, 900, 0.9);
  wood.layout(scene);
  const stick = scene.logs.find(l => l.grain === 8)!;
  const { parts } = wood['logs'].get(8)!;
  // The other wood is whole, so only this stick has anything to lose.
  for (const s of wood['active']) if (!parts.includes(s)) s.left = s.initial;
  parts.forEach((s, i) => s.left = i === 1 ? 0.15 * s.capacity : 0);
  wood['nextFeed'] = Infinity;
  const size = (l: Log) => Math.hypot(...l.a.map((x, i) => x - l.b[i]));
  for (let t = 1; t <= 10; t++) {
    const next = wood.tend(scene, t);
    for (const l of scene.logs) if (l.grain !== 8) assert.ok(next.logs.includes(l), `piece ${l.grain} was refitted`);
    while (next.advance(DT));
    wood.layout(next);
    scene = next;
  }
  const now = scene.logs.find(l => l.grain === 8)!;
  assert.ok([...now.a, ...now.b, ...now.girth].every(Number.isFinite));
  assert.ok(size(now) < size(stick) - 0.02);
});

test('a burn that has to wait for falling wood costs the stick no length', () => {
  const rng = new Rng(seedOf(17));
  const wood = new Wood(new Life(rng).patches);
  let scene = new Scene(rng.next(), 1440, 900, 0.9);
  wood.layout(scene);
  const { parts } = wood['logs'].get(8)!;
  for (const s of wood['active']) if (!parts.includes(s)) s.left = s.initial;
  for (const s of parts) s.left = 0.05 * s.capacity;
  wood['nextFeed'] = Infinity;
  const lifted = scene.remove(-4);
  assert.ok(lifted.advance(DT));
  const before = wood['logs'].get(8)!.dry;
  assert.equal(wood.tend(lifted, 1), lifted);
  assert.equal(wood['logs'].get(8)!.dry, before);
});

test('a stick that is burning back keeps its wood and grain in the hand and goes on after the drop', () => {
  const rng = new Rng(seedOf(17));
  const wood = new Wood(new Life(rng).patches);
  let scene = new Scene(rng.next(), 1440, 900, 0.9), t = 0;
  wood.layout(scene);
  wood['nextFeed'] = Infinity;
  const size = (l: Log) => Math.hypot(...l.a.map((x, i) => x - l.b[i]));
  const second = (holding = false) => {
    for (let i = 0; i < 60; i++) {
      if (scene.advance(DT)) wood.layout(scene, holding, t);
      wood.step(t + i * DT, scene.bedHalf, 0.35, 0);
    }
    t++;
    if (holding) return;
    scene = wood.tend(scene, t);
    wood.layout(scene, false, t);
  };
  // The first stick to burn back by a few centimetres.
  let stick: Log | undefined;
  while (!stick && t < 900) {
    second();
    stick = scene.logs.find(l => !l.source && (l.grainOffset ?? 0) > 0.02 && size(l) > 0.12);
  }
  assert.ok(stick);
  const { grain } = stick, find = () => scene.logs.find(l => l.grain === grain)!;
  const left = () => wood['logs'].get(grain)!.parts.reduce((sum, s) => sum + s.left, 0);
  const same = (l: Log) => {
    assert.ok(Math.abs(size(l) - size(stick!)) < 1e-9);
    assert.deepEqual([l.girth, l.grainOffset, l.ra, l.rb], [stick!.girth, stick!.grainOffset, stick!.ra, stick!.rb]);
  };
  while (scene.advance(DT));
  const before = scene, slot = wood.slot(grain), stock = left();
  const lift = () => {
    scene = before.carry(grip(find(), 0.5, [0.1, 0.45, 0.05], 0.3), 1);
    wood.layout(scene, true, t);
    second(true);
    same(find());
  };
  lift();
  scene = before;
  wood.layout(scene, false, t);
  assert.equal(find(), before.logs.find(l => l.grain === grain));
  assert.equal(wood.slot(grain), slot);
  lift();
  scene = scene.place(find())!;
  wood.layout(scene, false, t);
  while (scene.advance(DT));
  same(find());
  assert.ok(left() <= stock);
  for (let i = 0; i < 20 && size(find()) > size(stick) - 0.01; i++) second();
  assert.ok(size(find()) < size(stick) - 0.01);
});

test('the piece that is furthest behind changes first, wherever it lies in the pile', () => {
  for (const back of [false, true]) {
    const rng = new Rng(seedOf(17));
    const wood = new Wood(new Life(rng).patches);
    const scene = new Scene(rng.next(), 1440, 900, 0.9);
    wood.layout(scene);
    wood['nextFeed'] = Infinity;
    for (const { parts } of wood['logs'].values()) for (const s of parts) s.left = s.initial;
    // One piece is due by a little, the other by almost twice that.
    const pair = [scene.logs[1], scene.logs.at(-2)!];
    if (back) pair.reverse();
    pair.forEach((l, i) => { for (const s of wood['logs'].get(l.grain)!.parts) s.left = (i ? 0.68 : 0.78) * s.initial; });
    const next = wood.tend(scene, 1);
    assert.notEqual(next, scene);
    const thick = (l: Log) => Math.max(...l.girth);
    const changed = scene.logs.filter(l => thick(next.logs.find(n => n.grain === l.grain)!) < thick(l));
    assert.deepEqual(changed.map(l => l.grain), [pair[1].grain]);
  }
});
