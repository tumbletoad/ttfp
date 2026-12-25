import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FLOOR, SLANT } from '../src/camera';
import { DT } from '../src/grid';
import { Life } from '../src/life';
import { Material, SPAN } from '../src/material';
import { axes, drift, Poses } from '../src/poses';
import { Rng, seedOf } from '../src/rng';
import { grip, type Log, MAX_LOGS, Scene, timber } from '../src/scene';
import { bound, crook, endRingInto, extreme, pose, rim, rimInto, shape, touch, touchInto } from '../src/solid';
import { Wood } from '../src/wood';

function hearth(seed = 17) {
  const rng = new Rng(seedOf(seed));
  const wood = new Wood(new Life(rng).patches);
  let scene = new Scene(rng.next(), 1440, 900, 0.9);
  for (const l of scene.logs) scene = scene.remove(l.grain, 'hand');
  return { scene, wood };
}

const key = (s: Scene) => new Uint32Array(s.pack().buffer)[8];
const middle = (l: Log, i: number) => (l.a[i] + l.b[i]) / 2;

function beam(scene: Scene, x: number, y: number, z = 0): Log {
  const l = { ...scene.fresh()!, cuts: 0 };
  return { ...l, a: [x - 0.135, y, z], b: [x + 0.135, y, z], ra: 0.043, rb: 0.043,
    girth: [1, 1, 1, 1], roll: -timber(l, key(scene)).roll };
}

function sleep(s: Scene) {
  for (let i = 0; i < 360; i++) if (!s.advance(DT)) return s;
  assert.fail('wood did not settle');
}

test('a twig turned over rests on its arch on the bare hearth', () => {
  const { scene } = hearth(22);
  const twig = scene.fresh('hand', 'twig')!;
  const flipped = grip(twig, 0.5, [0, 0.24, 0.16], 0, Math.PI);
  const [rest] = sleep(scene.place(flipped)!).logs;
  const foot = extreme(shape(rest, key(scene)), 0, -1, 0, true);
  assert.ok(Math.abs(foot.y - FLOOR) < 0.002);
});

test('a twig across a narrow support leaves only a shallow hollow at the crossing', () => {
  const { scene } = hearth(30);
  const across = (s: Scene, angle: number) => {
    const l = s.fresh('hand', 'twig')!;
    const yaw = Math.atan2(l.b[2] - l.a[2], l.b[0] - l.a[0]);
    return s.place(grip(l, 0.5, [0, 0.35, 0], angle - yaw))!;
  };
  const stack = across(across(scene, Math.PI / 2), 0);
  const [base, twig] = stack.logs.map(l => shape(l, key(scene)));
  assert.ok(Math.abs(touch(base, twig)!.gap) < 0.0002);
  const r = (twig.log.ra + twig.log.rb) / 2 * twig.log.girth[1];
  const underside = twig.cy + twig.s * twig.bow!.x + twig.c * twig.bow!.y + r * rim(twig, 0, -1).up;
  assert.ok(underside - extreme(base, 0, 1, 0).y < 0.004);
});

test('a rolled twig breaks on the curved grain without spinning either fragment', () => {
  const { scene } = hearth(30);
  for (const pitch of [0.6, Math.PI / 2, Math.PI]) {
    const l = grip(scene.fresh('hand', 'twig')!, 0.5, [0, 0.5, 0], 0.3, pitch);
    l.roll = (l.roll ?? 0) + 1.1;
    const cut = 5 / 12, bow = shape(l, key(scene)).bow!;
    const basis = new Float64Array(9), child = new Float64Array(9);
    axes(basis, { ...l, roll: timber(l, key(scene)).roll });
    const [left, right] = scene.place(l)!.erode(l, cut).logs;
    assert.deepEqual(left.b, right.a);
    for (let i = 0; i < 3; i++) {
      const axis = l.a[i] + cut * (l.b[i] - l.a[i]);
      const rise = crook(cut, bow.k) * (bow.x * basis[3 + i] + bow.y * basis[6 + i]);
      assert.ok(Math.abs(left.b[i] - axis - rise) < 1e-8);
    }
    for (const piece of [left, right]) {
      axes(child, { ...piece, roll: timber(piece, key(scene)).roll });
      assert.ok(basis[3] * child[3] + basis[4] * child[4] + basis[5] * child[5] > 0.99);
    }
  }
});

test('a short piece dropped on either cut end comes to rest', () => {
  const { scene } = hearth(1);
  for (const d of [-0.05, 0.05]) {
    const l = beam(scene, -0.3, 0.32);
    l.ra = l.rb = 0.033;
    l.a = [-0.3, 0.32 - d, 0];
    l.b = [-0.3, 0.32 + d, 0];
    const resting = sleep(scene.place(l)!).logs[0];
    assert.ok(middle(resting, 1) < 0.24);
  }
});

test('a narrow flat coming down on either lip settles and carries the weight', () => {
  const { scene } = hearth(75);
  const piece = grip(scene.fresh()!, 0.5, [0.42, 0.31, 0.02]);
  const down = -Math.PI / 2 - timber(piece, key(scene)).roll;
  for (const roll of [down - 0.02, down, down + 0.02]) {
    const [load] = sleep(scene.place({ ...piece, roll })!).loads();
    const support = load.contacts.reduce((sum, c) => sum + c.force, 0);
    assert.ok(Math.abs(support - 9.81 * load.mass) < 0.25);
  }
});

test('a narrow split supports the weight of a heavier log at rest', () => {
  const { scene } = hearth();
  const split = beam(scene, 0, 0.24);
  const base = sleep(scene.place({ ...split, cuts: 2, roll: split.roll! + 1.7, ra: 0.025, rb: 0.025, mass: 0.1 })!);
  for (const y of [0.26, 0.31]) {
    const [, top] = sleep(base.place({ ...beam(base, 0, y), mass: 0.9 })!).loads();
    const support = top.contacts.reduce((sum, c) => sum + c.force, 0);
    assert.ok(Math.abs(support - 9.81 * top.mass) < 0.25);
  }
});

test('a short split can rock on the slope of the bed and still go to sleep', () => {
  const { scene } = hearth(30);
  const piece = beam(scene, 0.19, 0.31);
  const s = sleep(scene.place({ ...piece, ra: 0.04, rb: 0.04, cuts: 2, roll: -3,
    a: [0.19, 0.28, -0.11], b: [0.19, 0.34, -0.09] })!);
  assert.ok(middle(s.logs[0], 1) < 0.24);
});

test('a twig rocking on the bed settles without blocking the next delivery', () => {
  const { scene } = hearth(3);
  const twig = grip(scene.fresh('hand', 'twig')!, 0.5, [0.55, 0.24, -0.04], -0.1);
  const [load] = sleep(scene.place(twig)!).loads();
  assert.ok(load.contacts.some(c => c.force > 0));
});

test('the edge of the flat cut separates a stable stance from a slow fall', () => {
  let scene = new Scene(seedOf(17), 1440, 900, 0);
  for (const l of scene.logs) scene = scene.remove(l.grain, 'hand');
  const piece = beam(scene, -0.45, 0.18), half = 0.135;
  const balance = Math.atan2(0.78 * piece.ra, half - 0.16 * piece.ra);
  for (const sign of [-1, 1]) for (const margin of [-0.05, 0.05]) {
    const tilt = balance + margin, yaw = 0.75;
    const dx = half * Math.sin(tilt) * Math.cos(yaw), dz = half * Math.sin(tilt) * Math.sin(yaw);
    const dy = sign * half * Math.cos(tilt);
    const s = scene.place({ ...piece, a: [-0.45 - dx, 0.18 - dy, -dz], b: [-0.45 + dx, 0.18 + dy, dz] })!;
    const l = sleep(s).logs[0];
    const height = Math.abs(l.a[1] - l.b[1]);
    assert.ok(margin > 0 ? height < 0.08 : height > 0.25);
  }
});

test('a glancing cut-end contact finds the bevel and an axial impact finds the flat', () => {
  const { scene } = hearth();
  const a = shape(beam(scene, 0, 0.3), key(scene));
  const x = 0.27 - 2 * 0.16 * 0.043;
  const flat = touch(a, shape(beam(scene, x, 0.309), key(scene)))!;
  assert.ok(flat.nx > 0.999 && Math.abs(flat.gap) < 0.00005);
  const lip = touch(a, shape(beam(scene, x - 0.004, 0.374), key(scene)))!;
  assert.ok(lip.nx > 0.72 && lip.ny > 0.25 && Math.abs(lip.gap) < 0.002);
  assert.equal(touch(a, shape(beam(scene, x + 0.005, 0.309), key(scene))), undefined);
});

test('a hard throw moves the struck log, more for a heavier throw, until friction stops both', () => {
  const { scene } = hearth();
  const loaded = sleep(scene.place({ ...beam(scene, 0, 0.24), mass: 0.7 })!);
  function hit(mass: number) {
    const s = loaded.toss({ ...beam(loaded, -0.37, 0.226), mass }, 2.4, 0, 0.5)!;
    for (let i = 0; i < 8; i++) s.advance(DT);
    const shift = middle(s.logs[0], 0) - middle(loaded.logs[0], 0);
    sleep(s);
    assert.ok(middle(s.logs[0], 0) >= middle(loaded.logs[0], 0) + shift);
    assert.ok(s.logs[1].b[0] < s.logs[0].a[0] + 0.018);
    assert.equal(s.knocks.length, 1);
    return shift;
  }
  const light = hit(0.2), heavy = hit(1.3);
  assert.ok(light > 0.01 && heavy > 2 * light);
});

test('a gentle set-down rests near the crown but rolls clear of either shoulder', () => {
  const { scene } = hearth();
  const foot = beam(scene, 0, 0.24);
  const base = sleep(scene.place({ ...foot, roll: foot.roll! - Math.PI / 2 })!);
  for (const side of [-1, 1]) {
    const near = beam(base, 0, 0.24, side * 0.024);
    assert.ok(Math.abs(middle(sleep(base.place(near)!).logs[1], 2) - middle(near, 2)) < 0.003);
    for (const offset of [0.035, 0.037]) {
      const piece = beam(base, 0, 0.24, side * offset);
      const rolled = sleep(base.place(piece)!).logs[1];
      assert.ok(side * middle(rolled, 2) > 0.07);
      assert.ok(side * (piece.roll! - rolled.roll!) > 1);
    }
  }
});

test('wear on a shoulder releases a rolling rider but leaves the crown stable', () => {
  const wear = (seed: number, turn: number, z: number) => {
    const { scene } = hearth(seed);
    const foot = beam(scene, 0, 0.24);
    const base = sleep(scene.place({ ...foot, roll: foot.roll! + Math.PI / 2 })!);
    const rider = grip(beam(base, 0, 0.24), 0.5, [0, 0.24, z], turn);
    const stack = sleep(base.place(rider)!);
    const [support, top] = stack.logs;
    assert.ok(middle(top, 1) > middle(support, 1) + 0.07);
    const worn = sleep(stack.erode({ ...support, girth: [0.88, 0.88, 0.88, 0.88] }, 0));
    return { z: middle(worn.logs[1], 2), turn: worn.logs[1].roll! - top.roll! };
  };
  // One bearing point, then two on the same shoulder.
  for (const [seed, turn, offset] of [[17, 0.08, -0.025], [14, -0.08, -0.028]]) {
    assert.ok(Math.abs(wear(seed, turn, -0.008).z + 0.008) < 0.003);
    const rear = wear(seed, turn, offset);
    assert.ok(rear.z < -0.07 && rear.turn > 1);
  }
});

test('a rider balanced on a split rolls off when the split shifts under it', () => {
  let { scene } = hearth(5);
  const split = grip(scene.fresh('hand', 'split')!, 0.5, [0, 0.22, 0.015]);
  scene = sleep(scene.place(split)!);
  const rider = grip(scene.fresh()!, 0.5, [0.09, 0.25, 0.03], 0, -0.08);
  scene = sleep(scene.place(rider)!);
  const [foot, top] = scene.logs;
  assert.ok(scene.loads()[1].contacts.every(c => c.other === foot.grain));
  for (let i = 1; i <= 16; i++) {
    const x = middle(foot, 0) + 0.05 * i / 16;
    scene = scene.hold(grip(foot, 0.5, [x, middle(foot, 1), middle(foot, 2)]), 0.5);
    scene.advance(DT);
  }
  for (let i = 0; i < 12; i++) scene.advance(DT);
  scene = sleep(scene.place(scene.logs[0])!);
  assert.ok(middle(scene.logs[1], 2) < middle(top, 2) - 0.05);
  assert.ok(scene.loads()[1].contacts.some(c => c.other === undefined));
});

test('a glancing drop rolls down the near side about its grain', () => {
  const { scene } = hearth();
  const base = sleep(scene.place(beam(scene, 0, 0.24))!);
  const piece = beam(base, 0, 0.35, 0.044);
  const rolled = sleep(base.place(piece)!).logs[1];
  assert.ok(middle(rolled, 2) > middle(piece, 2) + 0.02);
  assert.ok(rolled.roll! < piece.roll! - 0.6);
  assert.ok(Math.abs(rolled.a[1] - rolled.b[1]) < 0.03);
});

test('gentle placements build a loaded tower, then erosion lowers it and removing a support drops it', () => {
  let { scene } = hearth();
  const top = () => middle(scene.logs.at(-1)!, 1);
  for (let i = 0; i < 6; i++) {
    const l = scene.fresh()!;
    const yaw = Math.atan2(l.b[2] - l.a[2], l.b[0] - l.a[0]);
    const target = grip(l, 0.5, [0, (i ? top() : 0.16) + 0.086, 0.015], -yaw);
    scene = scene.hold(target, 0.5);
    for (let j = 0; j < 6; j++) scene.advance(DT);
    scene = sleep(scene.place(scene.logs.at(-1)!)!);
  }
  const initial = top(), resting = scene.logs.slice();
  assert.ok(initial > 0.54);
  for (let tick = 0; tick < 600; tick++) assert.equal(scene.advance(DT), false);
  assert.ok(resting.every((l, i) => l === scene.logs[i]));
  const loads = scene.loads();
  const weight = loads.reduce((sum, l) => sum + 9.81 * l.mass, 0);
  const floor = loads[0].contacts.reduce((sum, c) => sum + (c.other === undefined ? c.force : 0), 0);
  assert.ok(floor > 0.85 * weight && floor < 1.15 * weight);
  const cut = scene.logs[1];
  const worn = { ...cut, girth: cut.girth.map(r => 0.91 * r) as Log['girth'] };
  scene = scene.erode(worn, 0);
  assert.equal(top(), initial);
  sleep(scene);
  assert.ok(top() < initial - 0.002);
  scene = scene.remove(cut.grain, 'hand');
  scene.advance(DT);
  assert.ok(top() > initial - 0.04);
  sleep(scene);
  assert.ok(top() < initial - 0.05);
});

test('a slightly offset tower comes to rest without sustained rocking', () => {
  let { scene } = hearth(2);
  for (let i = 0; i < 8; i++) {
    const l = scene.fresh()!;
    const yaw = Math.atan2(l.b[2] - l.a[2], l.b[0] - l.a[0]);
    const y = i ? middle(scene.logs.at(-1)!, 1) : 0.15;
    const target = grip(l, 0.5, [0.002 * i, y + 0.086, 0.015], -0.4 * Math.sin(2 * yaw));
    scene = scene.hold(target, 0.5);
    for (let j = 0; j < 12; j++) scene.advance(DT);
    scene = sleep(scene.place(scene.logs.at(-1)!)!);
  }
  assert.ok(middle(scene.logs.at(-1)!, 1) > 0.72);
});

test('tapping the top as a stack settles keeps the whole support chain awake', () => {
  let { scene } = hearth();
  for (let i = 0; i < 4; i++) scene = sleep(scene.place(beam(scene, 0, 0.24 + i * 0.086))!);
  const bottom = scene.logs[0].grain;
  scene = scene.place(scene.logs[0])!;
  for (let i = 0; i < 120 && !scene.landing(bottom); i++) {
    const tapped = scene.nudge(scene.logs[3].grain, 0.5, 0.005);
    tapped.advance(DT / 4);
    assert.equal(tapped.landing(bottom), undefined);
    scene.advance(DT / 4);
  }
  assert.ok(scene.landing(bottom));
});

test('a hard landing cannot drive a resting log through its support', () => {
  let { scene } = hearth();
  for (const y of [0.24, 0.33]) scene = sleep(scene.place(beam(scene, 0, y))!);
  const piece = beam(scene, 0, 0.48), k = key(scene);
  const pressed = scene.hold(piece, 0.5).hold(grip(piece, 0.5, [0, 0.14, 0]), 0.5);
  for (const pile of [pressed, scene.toss(piece, 0, -2.4, 0.5)!]) {
    for (let i = 0; i < 10; i++) {
      pile.advance(DT);
      const [a, b] = pile.logs;
      const gap = touch(shape(a, k), shape(b, k))?.gap ?? 0;
      assert.ok(gap > -0.003, String(gap));
    }
    assert.ok(middle(pile.logs[2], 1) < 0.4);
  }
});

test('a falling log leaves a sleeping one alone until it can reach it', () => {
  let { scene } = hearth();
  scene = sleep(scene.place(beam(scene, 0.34, 0.24))!);
  const base = scene.logs[0];
  const next = beam(scene, 0.34, middle(base, 1) + 0.0867);
  scene = scene.place(next)!;
  scene.advance(DT / 4);
  assert.equal(scene.landing(base.grain), base);
  scene.advance(DT);
  assert.ok(scene.touching(next.grain));
  assert.equal(scene.landing(base.grain), undefined);
});

test('coincident vertical witnesses still find the separating plane when a support moves', () => {
  const { scene } = hearth();
  const a = beam(scene, 0, 0.3);
  const b = { ...beam(scene, 0, 0.37), roll: 1.9 };
  const lower = shape(a, key(scene)), upper = shape(b, key(scene));
  const hit = touch(lower, upper)!, other = touch(upper, lower)!;
  assert.ok(hit.gap < 0 && hit.ny > 0.7);
  assert.ok(Math.abs(hit.gap - other.gap) < 0.00005 && other.ny < -0.7);
});

test('the hand and a second flight both advance and pick at the drawn pose', () => {
  const { scene } = hearth();
  const lower = scene.toss(beam(scene, 0, 0.35), 0.25, 0, 0.5)!;
  const upper = beam(lower, 0, 0.74);
  const moved = lower.hold(upper, 0.5).hold(grip(upper, 0.5, [0.2, 0.74, 0]), 0.5);
  const before = moved.logs.slice();
  const shown = moved.glide(DT, 0.5)!;
  for (const log of before) {
    const drawn = shown.get(log.grain)!;
    assert.ok(middle(drawn, 0) > 0);
    assert.equal(moved.pick(middle(drawn, 0), middle(drawn, 1) - SLANT * middle(drawn, 2), shown)?.log, drawn);
  }
  assert.deepEqual(moved.logs, before);
  moved.advance(DT);
  assert.ok(middle(moved.logs[1], 0) > middle(shown.get(upper.grain)!, 0));
  lower.advance(DT);
  assert.deepEqual(moved.logs[0], lower.logs[0]);
});

test('drawing a collision follows the substep trajectory without delivering its impact twice', () => {
  const { scene } = hearth();
  const stack = sleep(scene.place(beam(scene, 0, 0.35))!);
  const drop = beam(stack, 0.03, 0.56);
  const live = stack.toss(drop, 0, -2, 0.7)!, control = stack.toss(drop, 0, -2, 0.7)!;
  let together = false;
  for (let i = 0; i < 80; i++) {
    const half = control.copy();
    half.advance(DT / 2);
    const shown = live.glide(DT, 0.5);
    if (shown?.size === 2) together = true;
    for (const log of half.logs) if (shown?.has(log.grain)) assert.deepEqual(shown.get(log.grain), log);
    live.glide(DT, 2 / 3);
    live.advance(DT);
    control.advance(DT);
    assert.deepEqual(live.logs, control.logs);
    assert.deepEqual(live.strikes, control.strikes);
    assert.deepEqual(live.knocks, control.knocks);
  }
  assert.ok(together);
  assert.ok(control.strikes.length);
});

test('the full pile clears the last picture without adding previews to the gas sweep', () => {
  const rng = new Rng(seedOf(17)), wood = new Wood(new Life(rng).patches);
  let scene = new Scene(rng.next(), 44000, 900, 0.9);
  assert.equal(scene.logs.length, MAX_LOGS);
  Object.assign(globalThis, { GPUBufferUsage: { STORAGE: 128, COPY_DST: 8 } });
  let sweep = new Float32Array();
  const drawn = new Float32Array(16 * MAX_LOGS);
  const d = {
    createBuffer: ({ size }: { size: number }) => ({ size, getMappedRange: () => new ArrayBuffer(size), unmap() {} }),
    queue: { writeBuffer(buffer: GPUBuffer, offset: number, data: Float32Array, start = 0, count = data.length) {
      assert.ok(offset + 4 * count <= buffer.size);
      if (buffer === poses.sweep) sweep = data.slice(start, start + count);
      if (buffer === poses.transforms) drawn.set(data.subarray(start, start + count), offset / 4);
    } },
  };
  const poses = new Poses(d as unknown as GPUDevice, wood);
  wood.layout(scene);
  poses.update(scene, true);
  const [a, b] = poses.logs;
  const raised = (l: Log) => grip(l, 0.5, [middle(l, 0), 0.7, middle(l, 2)]);
  const rest = drawn.slice(0, 32);
  poses.preview(new Map([[a.grain, raised(a)], [b.grain, raised(b)]]));
  assert.notDeepEqual(drawn.slice(16, 32), rest.slice(16));
  const fresh = { ...a, grain: 2048 };
  const predicted = new Map([[a.grain, raised(a)], [fresh.grain, fresh]]);
  poses.preview(predicted);
  assert.ok(predicted.has(fresh.grain));
  assert.ok(!poses.shown?.has(fresh.grain));
  assert.deepEqual(drawn.slice(16, 32), rest.slice(16));
  assert.equal(sweep[0], 0);
  assert.equal(sweep[1], 4);
  poses.update(scene);
  assert.deepEqual(drawn.slice(0, 32), rest);
  assert.equal(sweep[0], 0);
  assert.equal(sweep[1], 2);
  assert.equal(poses.shown, undefined);

  // Keep the entire pile in the sweep, even pieces that hardly move.
  for (const log of scene.logs) poses.pick(log.grain);
  poses.picked = undefined;
  for (const log of scene.logs) scene = scene.nudge(log.grain, 0.5, 0.014);
  poses.preview(scene.glide(DT, 0.5)!);
  assert.equal(sweep[0], 0);
  assert.equal(sweep[1], 2 * MAX_LOGS);
  scene.advance(DT);
  poses.update(scene);
  assert.equal(sweep[0], 2 * MAX_LOGS);
  assert.equal(sweep[1], 3 * MAX_LOGS);
  assert.equal(sweep.length, 4 + 8 * sweep[1]);
  assert.equal(poses.shown, undefined);

  // A picture two ticks late clears a third pose of every piece, and no more.
  for (const late of [true, false]) {
    scene.advance(DT);
    poses.update(scene, false, !late);
    assert.equal(poses.behind, late);
    assert.equal(sweep[0], 2 * MAX_LOGS);
    assert.equal(sweep[1], late ? 2 * MAX_LOGS : 3 * MAX_LOGS);
  }

  const removed = poses.logs[0], shifted = poses.logs.at(-1)!;
  const visible = scene.glide(DT, 0.5)!;
  poses.preview(visible);
  scene = scene.remove(removed.grain, 'hand');
  wood.layout(scene);
  poses.update(scene);
  assert.equal(poses.logs[0], shifted);
  assert.equal(poses.material(shifted).index, 0);
  assert.equal(poses.material(shifted).id, wood.material(shifted.grain));
  assert.equal(sweep[0], 1);
  assert.equal(sweep[1], 1 + 2 * visible.size - Number(visible.has(removed.grain)));
  assert.equal(poses.shown, undefined);
});

test('a picture that waits for the last tick clears the pieces from where it last drew them', () => {
  const rng = new Rng(seedOf(17)), wood = new Wood(new Life(rng).patches);
  let scene = new Scene(rng.next(), 1440, 900, 0.9);
  Object.assign(globalThis, { GPUBufferUsage: { STORAGE: 128, COPY_DST: 8 } });
  let sweep = new Float32Array();
  const d = {
    createBuffer: ({ size }: { size: number }) => ({ getMappedRange: () => new ArrayBuffer(size), unmap() {} }),
    queue: { writeBuffer(buffer: GPUBuffer, _: number, data: Float32Array, start = 0, count = data.length) {
      if (buffer === poses.sweep) sweep = data.slice(start, start + count);
    } },
  };
  const poses = new Poses(d as unknown as GPUDevice, wood);
  wood.layout(scene);
  poses.update(scene, true);
  const drawn = [...scene.logs], [a, b] = drawn;
  const covers = (from: number, l: Log) => {
    for (let i = 4 + 8 * from; i < 4 + 8 * sweep[1]; i += 8) {
      if (sweep.slice(i, i + 3).every((x, k) => x === Math.fround(l.a[k]))) return true;
    }
    return false;
  };
  const raise = (l: Log, y: number) => {
    const now = scene.logs.find(q => q.grain === l.grain)!;
    scene = scene.place({ ...now, a: [now.a[0], now.a[1] + y, now.a[2]], b: [now.b[0], now.b[1] + y, now.b[2]] })!;
  };
  raise(a, 0.1);
  raise(b, 0.1);
  assert.ok(poses.update(scene, false, false));
  assert.ok(poses.behind);
  assert.equal(poses.drawn(a.grain), a);
  assert.deepEqual([sweep[0], sweep[1]], [4, 4]);
  const halfway = scene.logs.find(l => l.grain === a.grain)!;
  raise(a, 0.1);
  assert.ok(poses.update(scene, false, false));
  assert.deepEqual([sweep[0], sweep[1]], [2, 2]);
  // Nothing moves on the last tick, but the picture still has to catch up.
  assert.ok(poses.update(scene));
  assert.ok(!poses.behind);
  assert.equal(sweep[0], 0);
  assert.equal(sweep[1], 4);
  for (const l of [a, b, ...scene.logs.filter(l => l.grain === a.grain || l.grain === b.grain)]) assert.ok(covers(0, l));
  assert.ok(!covers(0, halfway));
  assert.equal(poses.drawn(a.grain), scene.logs.find(l => l.grain === a.grain));
  assert.equal(poses.material(a).before, a);
  assert.ok(!poses.update(scene));

  // A piece that leaves takes the picture along at once, wherever it was last drawn.
  raise(b, 0.1);
  poses.update(scene, false, false);
  scene = scene.remove(b.grain, 'hand');
  wood.layout(scene);
  assert.ok(poses.update(scene, false, false));
  assert.ok(!poses.behind);
  assert.equal(sweep[0], 1);
  assert.equal(sweep[1], 2);
});

// The poses of a pile and what they last put on the GPU.
function watch(wood: Wood) {
  Object.assign(globalThis, { GPUBufferUsage: { STORAGE: 128, COPY_DST: 8 } });
  const gpu = { transforms: new Float32Array(32 * MAX_LOGS), scene: new Float32Array(), sweep: new Float32Array(2) };
  const d = {
    createBindGroup: () => ({}),
    createBuffer: ({ size }: { size: number }) => ({ getMappedRange: () => new ArrayBuffer(size), unmap() {}, destroy() {} }),
    queue: { writeBuffer(buffer: GPUBuffer, offset: number, data: Float32Array, start = 0, count = data.length) {
      const part = data.slice(start, start + count);
      if (buffer === poses.transforms) gpu.transforms.set(part, offset / 4);
      if (buffer === poses.scene) gpu.scene = part;
      if (buffer === poses.sweep) gpu.sweep = part;
    } },
  };
  const poses = new Poses(d as unknown as GPUDevice, wood);
  const row = (grain: number) => {
    const i = 16 * poses.logs.findIndex(l => l.grain === grain);
    return gpu.transforms.slice(i, i + 16);
  };
  const covers = (l: Log) => {
    for (let i = 4; i < 4 + 8 * gpu.sweep[1]; i += 8) {
      if (l.a.every((x, k) => gpu.sweep[i + k] === Math.fround(x))) return true;
    }
    return false;
  };
  return { poses, gpu, row, covers, device: d as unknown as GPUDevice };
}

test('batching redraws across carried heat expiry leaves the same obstacles on every step', () => {
  Object.assign(globalThis, { GPUBuffer: Object });
  const run = (batch: number) => {
    const rng = new Rng(seedOf(17)), wood = new Wood(new Life(rng).patches);
    const scene = new Scene(rng.next(), 1440, 900, 0.9);
    const { poses, row, device } = watch(wood);
    const pipe = { getBindGroupLayout() {} } as unknown as GPUComputePipeline;
    const heat = new Material(device, pipe, 64);
    heat.grid({} as GPUBuffer, 8, 8, true);
    const encoder = { beginComputePass: () => ({
      setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {},
    }) } as unknown as GPUCommandEncoder;
    wood.layout(scene);
    poses.update(scene, true);
    const [lifted, other] = scene.logs;
    poses.pick(lifted.grain);
    heat.bind(poses, {} as GPUBuffer);
    const step = (tick: number, draw: boolean) => {
      poses.tick = tick;
      if (poses.update(scene, false, draw) && !poses.behind) heat.prepare(encoder, poses);
      if (!poses.behind) poses.picked = undefined;
      return [poses.bounds[0], row(lifted.grain), row(other.grain)];
    };
    scene.logs[0] = { ...lifted };
    step(1, true);
    assert.equal(heat.left(wood.slot(lifted.grain), 1), 1);
    // After a long rest another log moves just as the first one's heat runs out.
    // The following tick both creep by far less than a pixel.
    const trace = [];
    for (let i = 0; i < 12; i++) {
      scene.logs[1] = { ...other, roll: (other.roll ?? 0) + 0.1 + i * 1e-6 };
      if (i) scene.logs[0] = { ...lifted, roll: (lifted.roll ?? 0) + i * 1e-6 };
      trace.push(step(1 + SPAN + i, (i + 1) % batch === 0));
    }
    return trace;
  };
  const single = run(1);
  for (const batch of [2, 3, 4]) assert.deepEqual(run(batch), single);
});

test('a settling pile keeps the poses on the GPU within a sixteenth of a pixel', () => {
  const rng = new Rng(seedOf(17)), wood = new Wood(new Life(rng).patches);
  let scene = new Scene(rng.next(), 1440, 900, 0.9);
  const some = watch(wood), all = watch(wood);
  wood.layout(scene);
  // Track every awake piece exactly for comparison.
  for (const log of scene.logs) all.poses.pick(log.grain);
  all.poses.picked = undefined;
  for (const { poses } of [some, all]) poses.update(scene, true);
  // Both uploads take the fitted mesh to the same place. Look at the widest points around both ends.
  const near = (l: Log, slack: number) => {
    const { rest, basis: f } = some.poses.material(l), rows = [some.row(l.grain), all.row(l.grain)];
    for (const end of [rest.a, rest.b]) for (let i = 0; i < 8; i++) {
      const y = bound(rest) * Math.cos(i * Math.PI / 4), z = bound(rest) * Math.sin(i * Math.PI / 4);
      const p = end.map((v, k) => v + y * f[3 + k] + z * f[6 + k]);
      const [u, v] = rows.map(m => m[15] ? [0, 1, 2].map(k => m[k] * p[0] + m[4 + k] * p[1] + m[8 + k] * p[2] + m[12 + k]) : p);
      assert.ok(Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]) < slack + 1e-6);
    }
  };
  const drawn = new Map(scene.logs.map(l => [l.grain, { log: l, row: some.row(l.grain) }]));
  for (const l of scene.logs.slice(0, 2)) scene = scene.nudge(l.grain, 0.5, 0.014);
  let quiet = 0;
  for (let tick = 0; tick < 150; tick++) {
    // Every third tick each piece gets a new pose in the same place.
    if (tick % 3 === 1) scene.logs.forEach((l, i) => { scene.logs[i] = { ...l }; });
    else scene.advance(DT);
    if (tick === 50) scene = scene.remove(scene.logs[1].grain, 'hand');
    if (tick === 90) scene = scene.erode({ ...scene.logs[0], girth: [0.92, 0.92, 0.92, 0.92] }, 0.5);
    wood.layout(scene);
    const draw = tick % 2 === 1;
    const follow = some.poses.update(scene, false, draw);
    assert.ok(all.poses.update(scene, false, draw) || !follow);
    if (!follow && all.poses.bounds[1]) quiet++;
    assert.deepEqual(some.gpu.scene, all.gpu.scene);
    for (const l of scene.logs) near(l, scene.pitch / 16);
    if (follow) assert.ok(some.gpu.sweep[1] <= all.gpu.sweep[1]);
    if (some.poses.behind) continue;
    // Whatever changed since the last picture is cleared from there and drawn here.
    for (const [grain, was] of drawn) if (!scene.logs.some(l => l.grain === grain)) {
      assert.ok(some.covers(was.log));
      drawn.delete(grain);
    }
    for (const { grain } of scene.logs) {
      const was = drawn.get(grain), row = some.row(grain), log = some.poses.drawn(grain)!;
      if (!was || row.some((x, i) => x !== was.row[i])) {
        assert.ok(some.covers(log));
        if (was) assert.ok(some.covers(was.log));
      }
      drawn.set(grain, { log, row });
    }
  }
  assert.ok(quiet > 10);
  // A new layout takes every pose as it is.
  for (const { poses } of [some, all]) poses.update(scene, true);
  for (const l of scene.logs) near(l, 0);
});

test('slow wood is drawn again once some point of it has moved a sixteenth of a pixel', () => {
  const rng = new Rng(seedOf(17)), wood = new Wood(new Life(rng).patches);
  const scene = new Scene(rng.next(), 1440, 900, 0.9);
  const { poses, gpu, covers } = watch(wood);
  wood.layout(scene);
  poses.update(scene, true);
  const limit = scene.pitch / 16, { grain } = scene.logs[0];
  const change = (to: Partial<Log>, layout = false) => {
    scene.logs[0] = { ...scene.logs[0], ...to };
    return poses.update(scene, layout);
  };
  const creep = (d: number): Partial<Log> => {
    const { a, b } = scene.logs[0];
    return { a: [a[0] + d, a[1], a[2]], b: [b[0] + d, b[1], b[2]] };
  };
  const from = poses.drawn(grain)!;
  assert.ok(!change(creep(0.6 * limit)));
  assert.equal(poses.drawn(grain), from);
  assert.ok(change(creep(0.6 * limit)));
  assert.equal(poses.drawn(grain), scene.logs[0]);
  assert.deepEqual([...gpu.sweep.slice(0, 2)], [2, 2]);
  assert.ok(covers(from) && covers(scene.logs[0]));

  const turn = limit / bound(from);
  assert.ok(!change({ roll: (scene.logs[0].roll ?? 0) + 0.2 * turn }));
  assert.ok(change({ roll: scene.logs[0].roll! + 2 * turn }));

  // The heading of a piece on end can turn around while both ends stay put.
  const { a, b } = scene.logs[0], length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  assert.ok(change({ a: [0, 0.3, 0], b: [limit / 8, 0.3 + length, 0] }));
  const upright = scene.logs[0];
  assert.ok(change({ b: [-limit / 8, 0.3 + length, 0] }));
  assert.ok(drift(upright, scene.logs[0]) > bound(upright));

  assert.ok(!change(creep(0.6 * limit)));
  change({}, true);
  assert.equal(poses.drawn(grain), scene.logs[0]);
});

test('a pose that repeats still counts after a pickup, a preview, a late picture or a new shape', () => {
  const rng = new Rng(seedOf(17)), wood = new Wood(new Life(rng).patches);
  const scene = new Scene(rng.next(), 1440, 900, 0.9);
  const { poses, gpu, row, covers } = watch(wood);
  wood.layout(scene);
  poses.update(scene, true);
  const { grain } = scene.logs[0];
  const again = (change: Partial<Log> = {}, draw = true) => {
    scene.logs[0] = { ...scene.logs[0], ...change };
    return poses.update(scene, false, draw);
  };
  assert.ok(!again());

  const rest = row(grain);
  poses.preview(new Map([[grain, grip(scene.logs[0], 0.5, [0, 0.7, 0])]]));
  assert.notDeepEqual(row(grain), rest);
  assert.ok(again());
  assert.deepEqual(row(grain), rest);
  assert.deepEqual([...gpu.sweep.slice(0, 2)], [0, 2]);
  assert.ok(!again());

  const from = poses.drawn(grain)!;
  const raised = ([x, y, z]: Log['a']): Log['a'] => [x, y + 0.1, z];
  assert.ok(again({ a: raised(from.a), b: raised(from.b) }, false));
  assert.ok(poses.behind);
  assert.ok(again());
  assert.ok(!poses.behind);
  assert.deepEqual([...gpu.sweep.slice(0, 2)], [0, 2]);
  assert.ok(covers(from) && covers(scene.logs[0]));
  assert.equal(poses.material(from).before, from);
  // The move is over, so nothing trails it.
  assert.ok(!again());
  assert.equal(poses.material(from).before, poses.material(from).now);

  assert.ok(again({ girth: [0.9, 0.9, 0.9, 0.9] }));
  assert.equal(poses.refit, 1);
  poses.pick(grain);
  assert.ok(again());
  poses.picked = undefined;
  assert.ok(again());
});

test('the uploaded transform turns the seeded grain once, including after a mesh refit', () => {
  const { scene, wood } = hearth();
  Object.assign(globalThis, { GPUBufferUsage: { STORAGE: 128, COPY_DST: 8 } });
  const transform = new Float32Array(16);
  const d = {
    createBuffer: ({ size }: { size: number }) => ({ getMappedRange: () => new ArrayBuffer(size), unmap() {} }),
    queue: { writeBuffer(buffer: GPUBuffer, offset: number, data: Float32Array) {
      if (buffer === poses.transforms && !offset) transform.set(data.subarray(0, 16));
    } },
  };
  const poses = new Poses(d as unknown as GPUDevice, wood);
  let s = scene.place({ ...beam(scene, 0, 0.45), roll: 0 })!;
  const update = () => {
    wood.layout(s);
    poses.update(s, true);
  };
  update();
  const rolled = { ...s.logs[0], roll: Math.PI / 2 };
  s = s.place(rolled)!;
  update();
  assert.equal(poses.refit, 0);
  assert.ok(Math.abs(transform[9] - 1) < 1e-6);
  s = s.erode({ ...rolled, girth: [0.92, 0.92, 0.92, 0.92] }, 0.5);
  update();
  assert.equal(poses.refit, 2);
  assert.ok(Math.abs(transform[9] - 1) < 1e-6);
  for (const l of s.logs) {
    const frame = timber(l, key(s));
    assert.equal(frame.roll, timber(rolled, key(s)).roll);
    assert.equal(l.source, rolled.grain);
  }
});

test('a refit on end keeps the same split face through vertical', () => {
  const { scene, wood } = hearth();
  const upright = beam(scene, 0.3, 0.4);
  upright.a = [0.3, 0.3, 0.1];
  upright.b = [0.3, 0.5, 0.1];
  const p = shape({ ...upright, cuts: 2, roll: 0 }, key(scene));
  p.dx = -1;
  const s = scene.place(pose(p))!;
  let dx = 0, dz = 0, zx = 0, zz = 1;
  Object.assign(globalThis, { GPUBufferUsage: { STORAGE: 128, COPY_DST: 8 } });
  const d = {
    createBuffer: ({ size }: { size: number }) => ({ getMappedRange: () => new ArrayBuffer(size), unmap() {} }),
    queue: { writeBuffer(buffer: GPUBuffer, offset: number, data: Float32Array) {
      if (buffer === poses.scene) { dx = data[19] - data[16]; dz = data[21] - data[18]; }
      if (buffer === poses.transforms && !offset && data[15]) { zx = data[2]; zz = data[10]; }
    } },
  };
  const poses = new Poses(d as unknown as GPUDevice, wood);
  wood.layout(s);
  poses.update(s, true);
  // timber() normalizes (-dz, 0, dx) before the transform takes it to -z.
  assert.ok((-zx * dz + zz * dx) / Math.hypot(dx, dz) < -0.99999);
});

test('widening onto an old bearing balances the additional load at that edge', () => {
  const rng = new Rng(seedOf(3));
  new Life(rng);
  const scene = new Scene(rng.next(), 1440, 900, 0.9);
  const wide = sleep(scene.fit(3840, 1080, 1));
  assert.equal(wide.logs[0], scene.logs[0]);
  const support = wide.loads().find(l => l.log.grain === 8)!;
  assert.ok(support.contacts.some(c => c.force < -1 && scene.logs.every(q => q.grain !== c.other)));
  const net = support.contacts.reduce((sum, c) => sum + c.force, 0);
  assert.ok(Math.abs(net - 9.81 * support.mass) < 0.25);
});

test('letting go preserves momentum in free air or against a stop', () => {
  const { scene } = hearth();
  for (const blocked of [true, false]) {
    const start = blocked ? 0.24 : 0.6;
    const piece = beam(scene, 0, start);
    const hold = sleep(scene.hold(piece, 0.5)).hold(beam(scene, 0.05, blocked ? 0.05 : start), 0.5);
    for (let i = 0; i < (blocked ? 25 : 1); i++) hold.advance(DT);
    const last = hold.logs[0];
    const released = hold.place(last)!, flick = hold.toss(last, 0, -3, 0.5)!;
    released.advance(DT);
    flick.advance(DT);
    assert.deepEqual(flick.logs, released.logs);
    if (blocked) {
      assert.ok(Math.abs(middle(last, 1) - middle(released.logs[0], 1)) < 0.003);
      assert.equal(flick.knocks.length, 0);
    } else assert.ok(middle(released.logs[0], 0) - middle(last, 0) > 0.01);
  }
});

test('a tumbling beam keeps both cut faces and its pitch speed through vertical', () => {
  const { scene } = hearth();
  for (const sign of [-1, 1]) {
    const turn = 0.26, roll = -0.49;
    const l = { ...grip(beam(scene, 0, 0.55), 0.5, [0, 0.55, 0], turn), roll };
    const flight = scene.toss(l, 0, 2.4, 0.5 + sign * 0.45)!;
    const frame = new Float64Array(9);
    const x = Math.cos(turn), z = Math.sin(turn), c = Math.cos(roll), s = Math.sin(roll);
    for (let i = 1; i <= 28; i++) {
      flight.advance(DT);
      const pitch = sign * i * DT * 8;
      const h = Math.sin(pitch), d = Math.cos(pitch);
      axes(frame, flight.logs[0]);
      const expected = [d * x, h, d * z,
        -c * z - s * x * h, s * d, c * x - s * z * h,
        s * z - c * x * h, c * d, -s * x - c * z * h];
      expected.forEach((value, j) => assert.ok(Math.abs(frame[j] - value) < 1e-8));
    }
    const original = sleep(flight).logs[0];
    const refit = sleep(flight.erode({ ...original }, 0)).logs[0];
    axes(frame, original);
    const after = new Float64Array(9);
    axes(after, refit);
    assert.ok(after.every((x, i) => Math.abs(x - frame[i]) < 0.01));
  }
});

test('rim and end-ring supports follow the cuts and taper across scratch reuse', () => {
  const { scene } = hearth(41);
  const k = key(scene);
  const pieces = [
    shape(beam(scene, 0, 0.3), k),
    shape({ ...beam(scene, 0.02, 0.36, 0.01), cuts: 2, roll: 1.3 }, k),
    shape(grip(scene.fresh('hand', 'twig')!, 0.5, [0.01, 0.34, -0.01], 0.6, 0.25), k),
    shape(grip(scene.fresh('hand', 'split')!, 0.5, [-0.02, 0.38, 0.02], -0.4, -0.3), k),
  ];
  const rOut = { side: 0, up: 0 }, eOut = { s: 0, r: 0 };
  for (const p of pieces) {
    for (const [side, up] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.4], [-0.4, 0.9], [0.5, -0.8]]) {
      for (const sec of [p.bark, p.flat, ...p.caps]) {
        // Find the farthest point on the clipped circle without using cached corner coordinates.
        const u = p.c * side + p.s * up, v = p.c * up - p.s * side;
        const length = Math.hypot(u, v);
        const x = u / length, y = v / length;
        const score = (q: { x: number; y: number }) => u * q.x + v * q.y;
        const best = length && x <= sec.split && 0.95 * y - 0.32 * x <= sec.bevel
          ? { x, y } : sec.corners.reduce((a, b) => score(a) >= score(b) ? a : b);
        rimInto(p, side, up, sec, rOut);
        assert.ok(Math.abs(rOut.side - sec.radius * (p.c * best.x - p.s * best.y)) < 1e-12);
        assert.ok(Math.abs(rOut.up - sec.radius * (p.s * best.x + p.c * best.y)) < 1e-12);
        for (const index of [0, 3]) {
          const r = p.radii[index], slope = (p.radii[index === 0 ? 1 : 2] - r) / (p.length / 3);
          const fraction = 0.16 + 0.55 * Math.max(0, Math.hypot(rOut.side, rOut.up) - 0.78);
          const inset = fraction * Math.min(0.35 * p.length, r / (1 - fraction * slope));
          endRingInto(p, index, r, rOut.side, rOut.up, eOut);
          assert.ok(Math.abs(eOut.s - (index === 0 ? p.start + inset : p.end - inset)) < 1e-12);
          assert.ok(Math.abs(eOut.r - (r + slope * inset)) < 1e-12);
        }
      }
    }
  }
});

test('a contact scratch record survives alternating hits and misses at the margin', () => {
  const { scene } = hearth(41);
  const k = key(scene), first = beam(scene, 0, 0.3);
  const a = shape({ ...first, roll: first.roll! + Math.PI }, k);
  const hit = { x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, gap: 0 };
  // Along the uncut sides the distance is the centre separation minus the two bark radii.
  for (const gap of [0.002, 0.004, -0.001, 0.008, 0.001]) {
    const z = 2 * a.radii[0] * a.bark.radius + gap;
    const b = shape(beam(scene, 0, 0.3, z), k);
    assert.equal(touchInto(a, b, 0.003, hit), gap < 0.003);
    if (gap < 0.003) {
      assert.ok(Math.abs(hit.gap - gap) < 1e-6);
      assert.ok(hit.nz > 0.999);
    }
  }
});

test('depth-separated and bowed piles keep every contact through wake propagation and settling', () => {
  let { scene } = hearth(19);
  for (const z of [-0.075, 0.075]) {
    scene = sleep(scene.place(beam(scene, 0, 0.24, z))!);
  }
  // Drop a bowed twig across both rails and a heavy log onto one rail so sleepers wake through the chain.
  const twig = grip(scene.fresh('hand', 'twig')!, 0.5, [0, 0.34, 0], Math.PI / 2);
  scene = sleep(scene.place(twig)!);
  const drop = beam(scene, 0.02, 0.44, 0.075);
  scene = sleep(scene.place(drop)!);
  const k = key(scene);
  for (let i = 0; i < scene.logs.length; i++) {
    for (let j = i + 1; j < scene.logs.length; j++) {
      const gap = touch(shape(scene.logs[i], k), shape(scene.logs[j], k))?.gap ?? 0;
      assert.ok(gap > -0.003, `excessive overlap ${gap} between ${i} and ${j}`);
    }
  }
  const loads = scene.loads();
  const weight = loads.reduce((sum, l) => sum + 9.81 * l.mass, 0);
  const bedSupport = loads.reduce((sum, l) =>
    sum + l.contacts.reduce((s, c) => s + (c.other === undefined ? c.force : 0), 0), 0);
  assert.ok(bedSupport > 0.85 * weight && bedSupport < 1.15 * weight);
});
