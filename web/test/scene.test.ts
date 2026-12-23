import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Life } from '../src/life';
import { Rng, seedOf } from '../src/rng';
import { DT } from '../src/grid';
import { SLANT } from '../src/camera';
import { canWidenPile, grip, inFrame, leaves, type Log, Scene, timber, type WoodKind } from '../src/scene';
import { BENT, extreme, sectionArea, shape, touch } from '../src/solid';

function hearth(seed: number, w: number, h: number, spread = 0.9) {
  const rng = new Rng(seedOf(seed));
  new Life(rng);
  return new Scene(rng.next(), w, h, spread);
}

test('a wider bed needs room for more wood before it changes the starting pile', () => {
  for (const [w, h] of [[412, 785], [360, 668], [390, 664], [960, 600]]) {
    const center = hearth(17, w, h, 0), wide = hearth(17, w, h);
    assert.ok(wide.bedHalf > center.bedHalf);
    assert.equal(canWidenPile(w, h), wide.logs.length > center.logs.length);
  }
});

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
  for (let i = 0; i < 360; i++) if (!scene.advance(1 / 60)) return scene;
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
    for (let i = 1; i <= 360 && scene.advance(dt); i++) {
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

test('picking finds the front surface on the ray, including while wood moves', () => {
  const scene = hearth(17, 1440, 900);
  const back = scene.logs.find(l => l.grain === 1)!;
  const x = (back.a[0] + back.b[0]) / 2, z = (back.a[2] + back.b[2]) / 2;
  const y = (back.a[1] + back.b[1]) / 2 - SLANT * z;
  const hit = scene.pick(x, y)!;
  assert.notEqual(hit.log, back);
  assert.ok(hit.point[2] > z);
  assert.ok(Math.abs(hit.point[1] - SLANT * hit.point[2] - y) < 1e-10);
  const projection = hit.point.reduce((sum, v, i) => sum + (v - hit.log.a[i]) * (hit.log.b[i] - hit.log.a[i]), 0);
  assert.ok(Math.abs(hit.u - projection / length(hit.log) ** 2) < 1e-10);
  assert.equal(scene.pick(x, 0.85), undefined);
  assert.equal(scene.pick(x, 0.02), undefined);
  const moving = scene.place(grip(hit.log, 0.5, [0, 0.6, 0]))!;
  moving.advance(1 / 60);
  assert.equal(moving.pick(0, 0.6)?.log, moving.logs.find(l => l.grain === hit.log.grain));
  assert.equal(moving.pickSaved(x, y, scene.logs)?.log, hit.log, 'the saved pile still shows the wood in front');
});

test('removing a support tips its load and leaves a clear, stable rest', () => {
  const scene = hearth(17, 1440, 900);
  const next = scene.remove(0);
  const before = scene.logs.filter(l => l.grain !== 0);
  assert.deepEqual(next.logs, before);
  const i = before.findIndex(l => l.grain === 3);
  assert.equal(next.landing(3), undefined);
  next.advance(1 / 60);
  assert.ok(next.logs[i].b[1] < before[i].b[1]);
  assert.ok(Math.abs(length(next.logs[i]) - length(before[i])) < 1e-10);
  finish(next);
  const end = next.landing(3)!;
  assert.equal(next.logs[i], end);
  assert.equal(next.logs.find(l => l.grain === 8), before.find(l => l.grain === 8));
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

test('a grip starts on the picked wood and stops at the stone', () => {
  const scene = hearth(17, 1440, 900), log = scene.logs[0];
  const picked = scene.hold(log, 0.5).logs.find(l => l.grain === log.grain)!;
  assert.ok(Math.abs(picked.a[1] - log.a[1]) < 1e-6);
  const floor = scene.bedBase(scene.bedHalf, 0);
  const pressed = grip(log, 0.5, [0.5, floor, 0.17]);
  let alone = scene;
  for (const l of scene.logs.slice(1)) alone = alone.remove(l.grain, 'hand');
  const held = finish(alone.hold(pressed, 0.5)).logs[0];
  let low = Infinity;
  solid(held, new Uint32Array(scene.pack().buffer)[8]).sample((_, y) => { low = Math.min(low, y); });
  assert.ok(Math.abs(low - floor) < 0.0005);
});

test('a grip has leverage, a preview is reversible and a piece keeps its dimensions', () => {
  const scene = hearth(17, 1440, 900), original = scene.pack();
  const l = scene.logs.at(-1)!;
  const hand: [number, number, number] = [0.25, 0.45, 0.03];
  const held = grip(l, 0.75, hand, 0.06);
  hand.forEach((v, k) => assert.ok(Math.abs(held.a[k] * 0.25 + held.b[k] * 0.75 - v) < 1e-10));
  assert.ok(held.b[1] - held.a[1] > l.b[1] - l.a[1]);
  const preview = scene.place(held)!;
  assert.equal(preview.landing(l.grain), undefined);
  assert.equal(finish(preview).logs.at(-1), preview.landing(l.grain));
  assert.deepEqual(scene.pack(), original);
  let moved = finish(scene.nudge(l.grain, 0.8, 0.013));
  assert.notDeepEqual(moved.logs.at(-1), l);
  for (let i = 0; i < 8; i++) {
    const piece = moved.logs.at(-1)!;
    moved = finish(moved.place(grip(piece, 0.5, [i % 2 ? -0.25 : 0.25, 0.5, 0.03]))!);
    const now = moved.logs.at(-1)!;
    assert.ok(Math.abs(length(now) - length(l)) < 1e-10);
    assert.deepEqual({ ...now, a: l.a, b: l.b, roll: l.roll }, { ...l, roll: l.roll });
  }
});

test('cancelling a grip keeps the bed and wood revealed by an intermediate quality level', () => {
  for (const [w, h, scale] of [[643, 360, 1], [667, 364, 0.75], [390, 844, 0.75]]) {
    const before = hearth(17, w, h, 0.55);
    const resize = (s: Scene) => s.fit(Math.round(w * 0.85), Math.round(h * 0.85))
      .fit(Math.round(w * scale), Math.round(h * scale));
    const log = before.fresh()!;
    const held = resize(before.hold(log, 0.5));
    const back = before.resume(held, log.grain);
    assert.equal(back.bedHalf, held.bedHalf);
    assert.deepEqual(back.logs, resize(before).logs);
  }
});

test('a cancelled preview counts only wood already visible when the last original leaves', () => {
  let before = hearth(1, 469, 357);
  for (const log of before.logs.slice(0, -1)) before = before.remove(log.grain, 'hand');
  const last = before.logs[0].grain;
  const log = grip(before.fresh()!, 0.5, [0, 0.6, 0]);
  const held = before.hold(log, 0.5);
  const wider = held.fit(399, 303);
  const back = before.resume(wider.remove(last, 'hand'), log.grain);
  assert.ok(back.woodInView());
  assert.equal(back.clearedCrop, false);
  assert.ok(back.fit(900, 357).logs.length > back.logs.length);

  const cleared = held.remove(last, 'hand').fit(399, 303);
  assert.equal(before.resume(cleared, log.grain).logs.length, 0);
});

test('a later quality step cannot change whether the last exit cleared the view', () => {
  let before = hearth(401, 490, 723, 1);
  for (const log of before.logs.slice(1)) before = before.remove(log.grain, 'hand');
  const last = before.logs[0].grain;
  const log = grip(before.fresh('hand', 'split')!, 0.5, [0, 0.64, 0]);
  const held = before.hold(log, 0.5).fit(417, 615);

  const hidden = held.remove(last, 'hand').fit(368, 542);
  assert.ok(hidden.woodInView());
  assert.ok(before.resume(hidden, log.grain).clearedCrop);

  const seen = held.fit(368, 542).remove(last, 'hand').fit(294, 434);
  assert.ok(!seen.woodInView());
  assert.ok(!before.resume(seen, log.grain).clearedCrop);
});

test('cancelling above the pile leaves newly exposed wood at rest on the bed', () => {
  const before = hearth(22, 1415, 772, 0.55);
  const log = grip(before.fresh()!, 0.5, [0, 0.72, 0]);
  const wider = before.hold(log, 0.5).fit(1203, 656);
  const resting = before.fit(1203, 656);
  assert.ok(resting.logs.length > before.logs.length);
  const back = before.resume(wider, log.grain);
  assert.equal(back.advance(DT), false);
  assert.deepEqual(back.loads(), resting.loads());
});

test('a continuing throw leaves its old spot free for newly exposed wood', () => {
  const start = hearth(12, 667, 364, 0.55);
  const split = grip(start.fresh('hand', 'split')!, 0.5, [-0.56, 0.24, 0.015]);
  const before = start.toss(split, 2, 1.4, 0.5)!;
  const log = grip(before.fresh()!, 0.5, [0, 0.64, 0]);
  const held = before.hold(log, 0.5);
  for (let i = 0; i < 7; i++) held.advance(DT);
  const wider = held.fit(567, 309);
  wider.advance(DT);
  const back = before.resume(wider, log.grain);
  assert.ok(wider.logs.length > held.logs.length);
  assert.deepEqual(back.logs, wider.logs.filter(l => l.grain !== log.grain));
});

test('cancelling over a crowded edge keeps each revealed piece and its dimensions', () => {
  for (const [seed, w, h, spread, x] of [[19, 1415, 772, 0.55, 0.75], [3, 987, 353, 0.9, 0.9]]) {
    const before = hearth(seed, w, h, spread);
    const log = grip(before.fresh()!, 0.5, [x * before.halfWidth, 0.17, 0.04]);
    const wider = before.hold(log, 0.5).fit(Math.round(w * 0.85), Math.round(h * 0.85));
    const back = before.resume(wider, log.grain);
    for (const piece of wider.logs) {
      if (piece.grain === log.grain) continue;
      const restored = back.logs.find(l => l.grain === piece.grain);
      assert.ok(restored, `missing grain ${piece.grain}`);
      assert.ok(Math.abs(length(restored) - length(piece)) < 1e-10);
      assert.deepEqual(restored.girth, piece.girth);
    }
  }
});

test('cancelling a lift keeps revealed wood clear of the support put back under it', () => {
  const before = hearth(9, 667, 364, 0.55);
  const log = before.logs.find(l => l.grain === -4)!;
  const held = before.hold(log, 0.5).hold(grip(log, 0.5, [0, 0.5, 0]), 0.5);
  for (let i = 0; i < 30; i++) held.advance(DT);
  const wider = held.fit(567, 309);
  const back = before.resume(wider, log.grain);
  assert.ok(back.logs.length > before.logs.length);
  const key = new Uint32Array(back.pack().buffer)[8];
  const pile = back.logs.map(l => shape(l, key));
  for (const p of pile) for (const q of pile) {
    if (p !== q) assert.ok(!touch(p, q, -0.002), `overlap between ${p.log.grain} and ${q.log.grain}`);
  }
});

test('cancelling a grip leaves newly revealed wood that went out of frame gone', () => {
  const before = hearth(1, 667, 364, 0.55), log = before.fresh()!;
  const wider = before.hold(grip(log, 0.5, [0, 0.47, 0]), 0.5).fit(567, 309);
  const revealed = wider.logs.find(l => l.grain !== log.grain && !before.logs.some(b => b.grain === l.grain))!;
  const now = wider.remove(revealed.grain, 'hand').fit(500, 273);
  const back = before.resume(now, log.grain);
  assert.ok(!back.logs.some(l => l.grain === revealed.grain));
  assert.equal(back.bedHalf, wider.bedHalf);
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
  assert.equal(scene.pick(0, 0.2), undefined);
  const fresh = scene.fresh()!;
  const next = finish(scene.place(fresh)!);
  assert.deepEqual(next.logs.map(l => l.grain), [fresh.grain]);
  assert.notEqual(next.remove(fresh.grain).fresh()?.grain, fresh.grain);
  assert.deepEqual(scene.fresh(), fresh);
  assert.deepEqual(hearth(17, 1440, 900).pack(), start.pack());
});

test('a blocked gesture keeps the original wood and a tight placement can use depth', () => {
  const scene = hearth(17, 1440, 900);
  const old = scene.pack(), spare = scene.fresh();
  const log = scene.logs.find(l => l.grain === -4)!;
  assert.equal(scene.place(grip(log, 0.5, [1.5, 0.5, 0])), undefined);
  assert.deepEqual(scene.pack(), old);
  assert.deepEqual(scene.fresh(), spare);
  const nudged = finish(scene.nudge(log.grain, 0.75, 0.014));
  assert.notDeepEqual(nudged.landing(log.grain), log);
  const moved = finish(scene.place(grip(log, 0.85, [0, 0.5, 0.07], 0.18))!);
  assert.equal(moved.logs.length, scene.logs.length);
  assert.ok(Math.abs(length(moved.landing(log.grain)!) - length(log)) < 1e-10);
  assert.deepEqual(scene.pack(), old);
});

test('a log cabin carries its weight across the flue and keeps its shape when the view widens', () => {
  for (const seed of [1, 7, 17, 81, 113]) {
    const key = seedOf(seed);
    const cabin = new Scene(key, 390, 844, 0.9, 'cabin');
    assert.equal(cabin.logs.length, 8);
    for (const [i, { log, mass, contacts }] of cabin.loads().entries()) {
      const axis = i % 4 < 2 ? 0 : 2;
      assert.ok(log.a[axis] * log.b[axis] > 0, 'leaves the middle open');
      assert.ok(overlap(cabin, log.grain) < 0.0005);
      const weight = contacts.reduce((sum, c) => sum + c.force, 0);
      assert.ok(Math.abs(weight - 9.81 * mass) < 1e-6);
      if (i < 2) continue;
      const supports = contacts.filter(c => c.force > 0).map(c => c.other);
      const below = i - i % 2 - 2;
      assert.deepEqual(new Set(supports), new Set(cabin.logs.slice(below, below + 2).map(l => l.grain)));
    }
    assert.ok(!cabin.advance(DT));
    const again = Scene.restore(key, JSON.parse(JSON.stringify(cabin.save())));
    assert.deepEqual(again.fit(2560, 900).logs, cabin.logs);
    const loose = cabin.remove(cabin.logs[0].grain, 'hand');
    for (let i = 0; i < 180; i++) loose.advance(DT);
    assert.equal(loose.logs.length, 7);
    assert.ok(middle(loose.logs.at(-1)!)[1] < middle(cabin.logs.at(-1)!)[1] - 0.005);
  }
});

test('an empty opening can grow and a cleared bed stays empty until wood is added', () => {
  const slit = hearth(8, 1, 1200);
  assert.equal(slit.logs.length, 0);
  const wide = slit.fit(1440, 900);
  assert.ok(wide.logs.length > 1);
  let empty = wide;
  for (const log of wide.logs) empty = empty.remove(log.grain);
  assert.equal(empty.fit(1, 1200).fit(3840, 1080).logs.length, 0);
  assert.equal(finish(empty.place(empty.fresh()!)!).logs.length, 1);
});

test('after a visitor clears the hearth, wider views show only the wood laid since', () => {
  const start = hearth(17, 390, 844);
  const relaid = (by?: 'hand') => {
    let scene = start;
    for (const l of start.logs) scene = finish(scene.remove(l.grain, by));
    return finish(scene.place(scene.fresh()!)!);
  };
  const laid = relaid('hand'), wide = laid.fit(1920, 1200);
  assert.deepEqual(wide.logs, laid.logs);
  // The laid piece burns out and the tender brings another.
  const spent = wide.remove(laid.logs[0].grain);
  const next = spent.place(spent.fresh('tender')!, 'tender')!;
  assert.equal(next.fit(3840, 1080).logs.length, 1);

  // Wood that burned out by itself leaves the rest of the hearth to be revealed.
  assert.ok(relaid().fit(1920, 1200).logs.length > 1);
});

test('successive additions in a tall window keep some of each new log in view', () => {
  let scene = hearth(0, 320, 1200);
  for (let i = 0; i < 6; i++) {
    const next = finish(scene.add(scene.fresh()!)!);
    assert.deepEqual(next.logs.slice(0, -1).map(l => l.grain), scene.logs.map(l => l.grain));
    const { a, b } = next.logs.at(-1)!;
    assert.ok(Math.min(a[0], b[0]) <= scene.halfWidth && Math.max(a[0], b[0]) >= -scene.halfWidth);
    scene = next;
  }
});

test('Add lays wood near its own supports even with a tall tower to one side', () => {
  const start = hearth(17, 1920, 1200);
  const piece = start.fresh()!;
  const side = start.place(grip(piece, 0.5, [-0.62, 0.87, 0]))!;
  const added = side.add(side.fresh()!);
  assert.ok(added);
  assert.equal(added.logs.length, side.logs.length + 1);
  assert.ok(added.logs.at(-1)!.a[1] < 0.55);
});

test('splitting a log does not use up a place for fresh wood', () => {
  let scene = hearth(17, 1440, 900);
  while (scene.logs.length < 63) scene = scene.place(scene.fresh('tender')!, 'tender')!;
  scene = scene.erode(scene.logs.find(l => l.grain === 0)!, 0.5);
  assert.equal(scene.logs.length, 64);
  const extra = scene.fresh();
  assert.ok(extra);
  scene = scene.place(grip(extra, 0.5, [0, 0.5, 0]))!;
  assert.equal(scene.logs.length, 65);
  assert.equal(scene.fresh(), undefined);
});

test('fresh grain survives a large expansion, release and removal across resizes', () => {
  const narrow = hearth(17, 320, 1200);
  const piece = narrow.fresh()!;
  const wide = finish(narrow.place(piece)!).fit(320, 16);
  assert.ok(wide.logs.length > 64);
  const moved = finish(wide.place(grip(wide.landing(piece.grain)!, 0.5, [0.01, 0.5, 0.04], 0.06))!);
  const revealed = moved.logs.find(l => l.core && l.a[0] > 0.4)!;
  const [x, y, z] = middle(revealed);
  const picked = moved.pick(x, y - SLANT * z)!.log;
  assert.notEqual(picked.grain, piece.grain);
  const left = finish(moved.remove(picked.grain));
  const back = left.fit(320, 1200).fit(320, 16);
  assert.deepEqual(back.pack(), left.pack());
  const full = back.fit(6400, 100);
  assert.equal(full.landing(picked.grain), undefined);
  assert.deepEqual(full.landing(piece.grain), left.landing(piece.grain));
  assert.equal(new Set(full.logs.map(l => l.grain)).size, full.logs.length);
  assert.ok(full.logs.length <= 255);
});

test('a freed piece tips down from a single end onto both bearings', () => {
  let scene = hearth(17, 1440, 900);
  for (const l of scene.logs) scene = scene.remove(l.grain, 'hand');
  const flat = (x: number, y: number) => {
    const l = scene.fresh()!;
    return grip(l, 0.5, [x, y, 0], -Math.atan2(l.b[2] - l.a[2], l.b[0] - l.a[0]));
  };
  scene = finish(scene.place(flat(0, 0.24))!);
  const held = scene.hold(flat(0.165, 0.304), 0.5);
  const piece = held.logs.at(-1)!;
  const released = held.place(piece)!;
  assert.equal(released.logs.at(-1), piece);
  const end = finish(released).logs.at(-1)!;
  assert.ok(end.b[1] < piece.b[1] - 0.05);
  const key = new Uint32Array(released.pack().buffer)[8];
  const body = solid(end, key), base = solid(released.logs[0], key);
  let first = Infinity, last = -Infinity;
  body.sample((x, y, z, t) => {
    if (y < released.bedBase(x, z) + 0.002 || base.outside(x, y, z) < 0.002) {
      first = Math.min(first, t);
      last = Math.max(last, t);
    }
  });
  assert.ok(first < body.balance && last > body.balance);
});

/** The deepest a log cuts into the other wood, in meters. */
function overlap(scene: Scene, grain: number) {
  const key = new Uint32Array(scene.pack().buffer)[8];
  const others = scene.logs.filter(l => l.grain !== grain).map(l => solid(l, key));
  let d = 0;
  solid(scene.logs.find(l => l.grain === grain)!, key).sample((x, y, z) => {
    for (const o of others) d = Math.min(d, o.outside(x, y, z));
  });
  return -d;
}

const middle = ({ a, b }: Log) => a.map((v, i) => (v + b[i]) / 2);

test('changing stock previews the same grain as a round log, a cleft wedge or a short bent twig', () => {
  for (const seed of [1, 2, 17, 42, 113]) {
    const scene = hearth(seed, 1440, 900), key = new Uint32Array(scene.pack().buffer)[8];
    const log = scene.fresh()!, split = scene.fresh('hand', 'split')!, twig = scene.fresh('hand', 'twig')!;
    assert.deepEqual(scene.fresh('hand', 'log'), log);
    assert.deepEqual(scene.fresh('hand', 'split'), split);
    assert.deepEqual(scene.fresh('hand', 'twig'), twig);
    assert.equal(split.grain, log.grain);
    assert.equal(twig.grain, log.grain);
    // The shader must distinguish bark-covered flats from exposed cuts.
    const barkOn = (l: Log) => (scene.pack([l])[16 + 12] & 1) !== 0;
    assert.ok(barkOn(log) && barkOn(twig) && !barkOn(split));
    assert.ok(scene.logs.every(l => !barkOn(l)));
    assert.ok(timber(log, key).split > 0.75);
    // The cleft faces meet in a ridge inside the round. Seen from the hearth camera, the ridge points
    // within 0.4 radians of the viewer, so both faces show. Its angle from vertical towards the viewer
    // is atan2(0.68, 0.95) less the roll, and the viewer looks down by atan(SLANT).
    const face = timber(split, key), ridge = Math.atan2(0.68, 0.95) - face.roll;
    assert.ok(face.wedge && face.split < 0.12 && Math.abs(ridge - (Math.PI / 2 - Math.atan(SLANT))) < 0.4);
    assert.ok(timber(twig, key).split > 0.75);
    assert.ok(Math.min(twig.ra, twig.rb) < 0.75 * Math.max(twig.ra, twig.rb));
    assert.ok(length(twig) < 0.75 * length(log));
    assert.ok(scene.mass(twig) < scene.mass(split) / 3 && scene.mass(split) < scene.mass(log) / 2);
  }
});

test('a fresh twig arches up between its ends and is picked where it is drawn', () => {
  for (const seed of [1, 17, 42]) {
    const scene = hearth(seed, 1440, 900), key = new Uint32Array(scene.pack().buffer)[8];
    const twig = scene.fresh('hand', 'twig')!, straight = { ...twig, cuts: twig.cuts & ~BENT };
    const arch = shape(twig, key), flat = shape(straight, key);
    const top = extreme(flat, 0, 1, 0).y, rise = extreme(arch, 0, 1, 0).y - top;
    assert.ok(rise > 0.3 * Math.min(twig.ra, twig.rb), `rises ${rise}`);
    for (const end of [1, -1]) assert.equal(extreme(arch, end, 0, 0).x, extreme(flat, end, 0, 0).x);
    // The axis stays inside the twig, and the arch above the straight top can be picked.
    const [x, y, z] = middle(twig);
    for (const [l, at, hits] of [[twig, y, true], [twig, top + 0.4 * rise, true], [straight, top + 0.4 * rise, false]] as const) {
      const placed = scene.place(l)!;
      assert.equal(placed.pick(x, at - SLANT * z)?.log.grain === twig.grain, hits);
    }
  }
});

test('a cleft wedge counts the corner both cuts remove only once', () => {
  for (const cut of [0.02, 0.1]) {
    let inside = 0;
    const n = 600;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const x = -1 + 2 * (i + 0.5) / n, y = -1 + 2 * (j + 0.5) / n;
      if (x * x + y * y < 1 && x < cut && 0.95 * y - 0.32 * x < 0.45 + 0.4 * cut) inside++;
    }
    assert.ok(Math.abs(sectionArea(cut, true) - 4 * inside / n / n) < 0.01);
  }
});

test('new stock follows the hand, can be picked in flight and comes to rest on the pile', () => {
  const scene = hearth(17, 1440, 900);
  const reach = (kind: WoodKind) => {
    const l = scene.fresh('hand', kind)!;
    const start = scene.hold(grip(l, 0.5, [-0.12, 0.52, 0]), 0.5);
    const held = start.hold(grip(l, 0.5, [0.12, 0.52, 0]), 0.5);
    held.advance(DT);
    const x = middle(held.logs.at(-1)!)[0];
    finish(held);
    const dropped = held.place(held.logs.at(-1)!)!;
    const shown = dropped.glide(DT, 0.5)!;
    const flying = shown.get(l.grain)!;
    const [mx, my, mz] = middle(flying);
    assert.equal(dropped.pick(mx, my - SLANT * mz, shown)?.log, flying);
    const landed = finish(dropped).landing(l.grain)!;
    assert.equal(landed.kind, kind);
    assert.ok(Math.abs(length(landed) - length(l)) < 1e-9);
    assert.ok(dropped.loads().at(-1)!.contacts.some(c => c.other !== undefined && c.force > 0));
    assert.ok(overlap(dropped, l.grain) < 0.0005);
    return x;
  };
  const log = reach('log');
  assert.ok(reach('split') > log && reach('twig') > log);
});

test('fracture keeps the stock, cut face and mass while exposing two new ends', () => {
  const scene = hearth(17, 1440, 900), key = new Uint32Array(scene.pack().buffer)[8];
  for (const kind of ['split', 'twig'] as const) {
    const log = scene.fresh('hand', kind)!;
    const broken = scene.place(log)!.erode(log, 0.5);
    const [left, right] = broken.logs.slice(-2);
    for (const piece of [left, right]) {
      assert.equal(piece.kind, kind);
      assert.equal(piece.source, log.grain);
      assert.deepEqual(timber(piece, key), timber(log, key));
    }
    assert.ok(Math.abs(left.mass! + right.mass! - scene.mass(log)) < 1e-9);
    const packed = broken.pack([left, right]);
    assert.equal(packed[16 + 12], (log.cuts & ~BENT) | 8);
    assert.equal(packed[32 + 12], (log.cuts & ~BENT) | 4);
  }
});

test('a log sliding clear of a bevel stays at the height of the hand', () => {
  const scene = hearth(17, 1440, 900), log = scene.fresh()!;
  for (const x of [0.1599, 0.16, 0.1601]) {
    const held = grip(log, 0.5, [x, 0.266, 0.115], 0.5);
    assert.ok(Math.abs(middle(scene.hold(held, 0.5).logs.at(-1)!)[1] - 0.266) < 0.0001);
  }
});

test('dragging a twig by its tip across a log keeps it from sinking through', () => {
  const scene = hearth(17, 1440, 900), key = new Uint32Array(scene.pack().buffer)[8];
  const twig = grip(scene.fresh('hand', 'twig')!, 0.5, [0, 0.565, 0.015], 0, Math.PI / 2);
  const drag = scene.hold(twig, 0.5).hold(grip(twig, 1, [0.4, 0.22, 0.015]), 1);
  for (let i = 0; i < 12; i++) {
    drag.advance(DT);
    const pile = drag.logs.map(log => shape(log, key)), piece = pile.pop()!;
    for (const log of pile) assert.ok(!touch(log, piece, -Math.max(twig.ra, twig.rb)), `buried on step ${i + 1}`);
  }
  assert.ok(drag.logs.at(-1)!.b[0] > 0.3);
});

test('thrown wood flies an arc and comes to rest clear of the pile at its own length', () => {
  const scene = hearth(17, 1440, 900), log = scene.fresh()!;
  for (const [vx, vy, u] of [[2, 0.5, 0.5], [-2.5, 1, 0.5], [0, 2.5, 0.95]]) {
    const thrown = scene.toss(log, vx, vy, u)!;
    const path = [middle(log)];
    let flying = 0;
    for (; thrown.advance(1 / 60); flying += thrown.landing(log.grain) ? 0 : 1) {
      const now = thrown.logs.find(l => l.grain === log.grain)!;
      path.push(middle(now));
      assert.ok(Math.abs(length(now) - length(log)) < 1e-9);
      assert.ok(Math.max(now.a[1], now.b[1]) < 0.9);
      assert.ok(path.length < 360, 'the throw did not come to rest');
    }
    assert.ok(flying >= 8, `flew ${flying} steps`);
    const [x0, y0] = path[0], [x1, y1] = path[1], [x2, y2] = path[2];
    if (!u || u === 0.5) assert.ok(Math.abs((x1 - x0) * 60 - vx) < 0.01, `${(x1 - x0) * 60} m/s`);
    assert.ok(Math.abs((y2 - 2 * y1 + y0) * 3600 + 9.81) < 0.5, `${(y2 - 2 * y1 + y0) * 3600} m/s²`);
    assert.ok(Math.sign(path.at(-1)![0] - x0) === Math.sign(vx) || !vx);
    assert.ok(overlap(thrown, log.grain) < 0.0005);
    assert.equal(thrown.logs.at(-1)!.grain, log.grain);
  }
});

test('a throw stops at the wood it meets instead of passing through', () => {
  const scene = hearth(17, 1440, 900), fresh = scene.fresh()!;
  for (const z of [0, 0.17]) {
    const log = { ...fresh, a: [-0.75, 0.3, z] as Log['a'], b: [-0.45, 0.3, z] as Log['b'] };
    const thrown = scene.toss(log, 2.5, 0, 0.5)!;
    for (let i = 0; i < 360 && thrown.advance(DT); i++) assert.ok(overlap(thrown, log.grain) < 0.0005);
    assert.equal(thrown.advance(DT), false);
    // The straight path would carry it past the middle of the hearth.
    assert.ok(middle(thrown.logs.at(-1)!)[0] < -0.2);
  }
});

test('drawing a throw between ticks leaves the landing and impacts on the fixed clock', () => {
  const scene = hearth(17, 1440, 900), log = scene.fresh()!;
  const control = scene.toss(log, -2, 1.2, 0.3)!, thrown = scene.toss(log, -2, 1.2, 0.3)!;
  const from = middle(thrown.logs.at(-1)!);
  const shown = thrown.glide(DT, 0.5)!;
  const flying = shown.get(log.grain)!;
  const [x, y, z] = middle(flying);
  assert.equal(thrown.pick(x, y - SLANT * z, shown)?.log, flying);
  assert.ok(x < from[0]);
  for (let i = 0; i < 180; i++) {
    thrown.glide(DT, 0.75);
    const moving = control.advance(DT);
    assert.equal(thrown.advance(DT), moving);
    assert.deepEqual(thrown.logs, control.logs);
    assert.deepEqual(thrown.knocks, control.knocks);
    if (!i) assert.ok(middle(thrown.logs.at(-1)!)[0] < x);
    if (!moving) break;
  }
  assert.equal(thrown.glide(DT, 0.5), undefined);
});

test('a throw lands the same however the steps are batched, can be caught, and loads nothing in flight', () => {
  const scene = hearth(17, 1440, 900), log = scene.fresh()!;
  const land = (dt: number) => {
    const thrown = scene.toss(log, -2, 1.2, 0.3)!;
    for (let i = 0; i < 300 && thrown.advance(dt); i++);
    return thrown.pack();
  };
  assert.deepEqual(land(1 / 30), land(1 / 60));
  const thrown = scene.toss(log, -2, 1.2, 0.3)!;
  for (let i = 0; i < 5; i++) thrown.advance(1 / 60);
  const now = thrown.logs.at(-1)!;
  assert.equal(thrown.landing(log.grain), undefined);
  const caught = thrown.hold(now, 0.5);
  for (const end of ['a', 'b'] as const) caught.logs.at(-1)![end].forEach((v, i) => assert.ok(Math.abs(v - now[end][i]) < 1e-9));
  const then = finish(caught).logs.at(-1)!;
  assert.ok(Math.abs(middle(then)[0] - middle(now)[0]) < 0.002);
  // Wood passing overhead is not a load on the piece below it.
  const under = scene.logs.find(l => l.grain === 3)!;
  const over = { ...log, a: [under.a[0], under.a[1] + 0.3, under.a[2]] as Log['a'], b: [under.b[0], under.b[1] + 0.3, under.b[2]] as Log['b'] };
  const passing = scene.toss(over, 0, 0, 0.5)!;
  passing.advance(1 / 60);
  assert.deepEqual(passing.loads().find(l => l.log.grain === 3), scene.loads().find(l => l.log.grain === 3));
  assert.deepEqual(passing.loads().at(-1)?.contacts, []);
});

test('wood moved under a throw stays in the hand, the throw flies on, and a real hit still stops it', () => {
  const scene = hearth(17, 1440, 900), log = scene.fresh()!;
  const under = scene.logs.find(l => l.grain === 3)!, [x, y, z] = middle(under);
  const over = { ...log, a: [under.a[0], under.a[1] + 0.3, under.a[2]] as Log['a'], b: [under.b[0], under.b[1] + 0.3, under.b[2]] as Log['b'] };
  const thrown = scene.toss(over, 0.2, 0, 0.5)!;
  thrown.advance(1 / 60);
  const held = grip(under, 0.5, [x, y + 0.03, z]);
  const moved = thrown.hold(held, 0.5);
  for (let i = 0; i < 5; i++) {
    moved.advance(DT);
    thrown.advance(DT);
    assert.deepEqual(moved.logs.find(l => l.grain === log.grain), thrown.logs.find(l => l.grain === log.grain));
  }
  const piece = moved.logs.find(l => l.grain === 3)!;
  for (const end of ['a', 'b'] as const) assert.ok(Math.abs(piece[end][1] - held[end][1]) < 0.005);
  const [, top] = middle(moved.logs.find(l => l.grain === log.grain)!);
  const hit = moved.hold(grip(under, 0.5, [x + 0.01, top - 0.02, z]), 0.5);
  for (let i = 0; i < 12; i++) hit.advance(DT);
  assert.ok(hit.strikes.some(h => h.grain === log.grain));
  assert.ok(middle(hit.logs.at(-1)!)[1] > middle(hit.logs.find(l => l.grain === 3)!)[1]);
});

test('a low throw under overhanging wood stops at its edge and never comes up through it', () => {
  const scene = hearth(17, 1440, 900), fresh = scene.fresh()!;
  const log = { ...fresh, ra: 0.018, rb: 0.018, a: [-0.488, 0.18, 0.092] as Log['a'], b: [-0.348, 0.18, 0.092] as Log['b'] };
  const thrown = scene.toss(log, 2, 0, 0.5)!;
  let stop = Infinity, worst = 0;
  for (let i = 0; i < 360 && thrown.advance(DT); i++) {
    const [, y] = middle(thrown.logs.find(l => l.grain === log.grain)!);
    if (stop === Infinity && thrown.landing(log.grain)) stop = y;
    worst = Math.max(worst, overlap(thrown, log.grain));
  }
  assert.ok(middle(thrown.logs.find(l => l.grain === log.grain)!)[1] <= stop + 0.01);
  assert.ok(worst < 0.0005, `${worst} m`);
});

function knocked(scene: Scene) {
  const out = [];
  for (let i = 0; i < 240 && scene.advance(1 / 60); i++) out.push(...scene.knocks.splice(0));
  return out;
}

test('wood throws sparks where it lands or breaks, once, and a copy throws none', () => {
  const scene = hearth(17, 1440, 900);
  const fallen = scene.remove(0);
  const landed = knocked(fallen);
  const end = fallen.landing(3)!;
  assert.equal(landed.length, 1);
  const [{ x, sparks }] = landed;
  assert.ok(sparks >= 2 && x >= Math.min(end.a[0], end.b[0]) && x <= Math.max(end.a[0], end.b[0]));
  assert.deepEqual(knocked(fallen), []);
  assert.deepEqual(scene.knocks, []);
  assert.deepEqual(fallen.fit(1920, 900).knocks, []);

  const log = scene.logs.find(l => scene.erode(l, 0.5).logs.length > scene.logs.length)!;
  const broken = scene.erode(log, 0.5);
  assert.equal(broken.knocks.length, 1);
  assert.ok(Math.abs(broken.knocks[0].x - (log.a[0] + log.b[0]) / 2) < 1e-9);
});

test('a held log knocks once when driven into the pile, at any phase of a step, not while pressed or sliding', () => {
  const scene = hearth(17, 1440, 900), log = scene.logs.at(-1)!;
  const [x, y, z] = log.a.map((v, i) => (v + log.b[i]) / 2);
  const drive = (speed: number, offset: number) => {
    let s = finish(scene.hold(grip(log, 0.5, [x, y + offset, z]), 0.5));
    const sparks: number[] = [];
    for (let i = 0, at = y + offset; i < 60; i++) {
      at = Math.max(at - speed / 60, y - 0.05);
      const held = s.logs.find(l => l.grain === log.grain)!;
      s = s.hold(grip(held, 0.5, [x + (at > y - 0.05 ? 0 : 0.002 * i), at, z]), 0.5);
      s.advance(DT);
      sparks.push(...s.knocks.map(k => k.sparks));
    }
    return sparks;
  };
  // Contact lands early, midway and late in a step of 1/60 s at 1 m/s.
  const bursts = [0.15, 0.1533, 0.1567].map(offset => drive(1, offset));
  for (const b of bursts) assert.deepEqual(b, bursts[0]);
  assert.equal(bursts[0].length, 1);
  assert.deepEqual(drive(0.3, 0.15), []);
});

test('a throw knocks where it hits and the struck piece can knock again at its next impact', () => {
  const scene = hearth(17, 1440, 900), fresh = scene.fresh()!;
  const log = { ...fresh, a: [-0.75, 0.3, 0] as Log['a'], b: [-0.45, 0.3, 0] as Log['b'] };
  const thrown = scene.toss(log, 2.5, 0, 0.5)!;
  const flight = knocked(thrown);
  assert.ok(flight.length > 1);
  assert.ok(flight[0].y > flight[1].y);
  assert.ok(flight[0].sparks >= 2 && flight[0].x > -0.75 && flight[0].x < 0);
  // Dropped hard straight onto the wood it rests on, it strikes before it travels.
  const rest = finish(scene.place(grip(fresh, 0.5, [0.1, 0.5, 0]))!).logs.at(-1)!;
  const slam = scene.toss(rest, 0, -2, 0.5)!;
  slam.advance(DT);
  assert.ok(slam.knocks.length > 0);
  assert.ok(Number.isFinite(slam.knocks[0].y) && slam.knocks[0].x >= Math.min(rest.a[0], rest.b[0]) - 0.05 && slam.knocks[0].x <= Math.max(rest.a[0], rest.b[0]) + 0.05);
});

test('the share in the picture clips the axis at all four edges through the slant, and wood leaves under half', () => {
  const axis = (ax: number, ay: number, bx: number, by: number, z: number) => ({ a: [ax, ay + SLANT * z, z], b: [bx, by - SLANT * z, -z] } as Log);
  for (const z of [-0.125, 0, 0.125]) {
    for (const [ax, ay, bx, by, share] of [[-0.5, 0.4, 0.5, 0.4, 1], [0.25, 0.4, 0.75, 0.4, 0.5], [0.5, 0.4, 0.8, 0.4, 0],
      [0, 0.8, 0, 1, 0.5], [0, 0.2, 0, -0.2, 0.5], [-0.55, 0.65, -0.35, 1.05, 0.375], [-0.56, 0.86, -0.46, 0.96, 0]]) {
      assert.ok(Math.abs(inFrame(axis(ax, ay, bx, by, z), 0.5) - share) < 1e-12);
    }
  }
  assert.deepEqual([leaves(1, 0.5), leaves(1, 0.5 - 1e-12), leaves(0.5, 0.49), leaves(0.4, 0.3), leaves(0.4, 0.39, 0.4)],
    [false, false, true, false, true]);
});

function exits(scene: Scene) {
  const out: number[] = [];
  for (let i = 0; i < 600 && scene.advance(DT, out) && !out.length; i++);
  return out;
}

test('wood leaves the picture by a throw or a fall, but not where it was laid', () => {
  const scene = hearth(17, 1440, 900, 1), log = scene.fresh()!;
  for (const [vx, vy] of [[3, 0.5], [0.4, 3]]) assert.deepEqual(exits(scene.toss(log, vx, vy, 0.5)!), [log.grain]);
  assert.deepEqual(exits(scene.toss(log, -1, 0.5, 0.5)!), []);
  let bare = scene;
  for (const l of scene.logs) bare = bare.remove(l.grain, 'hand');
  const level = (s: Scene, x: number, y: number) => {
    const l = s.fresh()!;
    return grip(l, 0.5, [x, y, 0], -Math.atan2(l.b[2] - l.a[2], l.b[0] - l.a[0]));
  };
  bare = finish(bare.place(level(bare, 0, 0.24))!);
  const loose = level(bare, 0.165, 0.304);
  assert.deepEqual(exits(bare.fit(350, 900).place(loose)!), [loose.grain]);
  const tipping = bare.hold(loose, 0.5).fit(350, 900);
  const beam = tipping.logs.at(-1)!;
  assert.deepEqual(exits(tipping.place(beam)!), [beam.grain]);
  for (let seed = 1; seed <= 30; seed++) {
    const narrow = hearth(seed, 200, 900);
    assert.deepEqual(exits(narrow.add(narrow.fresh()!)!), []);
  }
  // A new piece carried in and let go at the edge still rolls out.
  const edge = hearth(9, 200, 900), fresh = edge.fresh()!;
  const held = edge.hold(grip(fresh, 0.5, [edge.halfWidth - 0.005, 0.56, (fresh.a[2] + fresh.b[2]) / 2]), 0.5);
  assert.deepEqual(exits(held.place(held.logs.find(l => l.grain === fresh.grain)!)!), [fresh.grain]);
});

test('a split end settling on the hearth stays when half of it slips past the edge', () => {
  let scene = hearth(1, 320, 1200);
  for (const l of scene.logs) scene = scene.remove(l.grain, 'hand');
  const log = scene.fresh()!;
  const level = grip(log, 0.5, [0.05, 0.24, 0], -Math.atan2(log.b[2] - log.a[2], log.b[0] - log.a[0]));
  const laid = finish(scene.place(level)!);
  const split = laid.erode(laid.logs[0], 0.45);
  assert.ok(inFrame(split.logs[1], split.halfWidth) > 0.5);
  assert.deepEqual(exits(split), []);
  const end = finish(split).logs[1];
  const shown = inFrame(end, split.halfWidth);
  assert.ok(shown > 0.4 && shown < 0.5);
  // A low throw would otherwise stop with only a sliver still showing.
  const sliding = split.toss(end, 0.75, 0, 0.5)!;
  assert.deepEqual(exits(sliding), [end.grain]);
  const left = inFrame(sliding.logs[1], sliding.halfWidth);
  assert.ok(left > 0 && left <= 1 / 3);
});

test('going back to the pile before a gesture keeps wood that left gone and other throws in flight', () => {
  const scene = hearth(17, 1440, 900, 1), a = scene.fresh()!;
  const thrown = scene.toss(a, 3, 0.5, 0.5)!, b = thrown.fresh()!;
  const before = thrown.toss(b, -0.5, 2, 0.5)!;
  const flying = before.fit(before.width, before.height);
  assert.deepEqual(exits(flying), [a.grain]);
  const now = flying.remove(a.grain, 'hand'), back = before.resume(now, 0);
  const pose = (s: Scene) => s.logs.find(l => l.grain === b.grain);
  assert.ok(!back.logs.some(l => l.grain === a.grain));
  assert.deepEqual(pose(back), pose(now));
  assert.notDeepEqual(pose(back), pose(before));
});

test('wood thrown wholly out of sight leaves even when under half of it showed', () => {
  const scene = hearth(1, 1440, 900).fit(800, 900), log = scene.logs.find(l => l.grain === 9)!;
  const shown = inFrame(log, scene.halfWidth);
  assert.ok(shown > 0 && shown < 0.5);
  assert.deepEqual(exits(scene.toss(log, 1.5 * Math.sign(log.a[0] + log.b[0]), 1, 0.5)!), [9]);
});
