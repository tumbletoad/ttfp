import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BED_TOP, SLANT, SPAN_Z, WALL } from '../src/camera';
import { stands } from '../src/crumble';
import { FLIGHT, SPURT } from '../src/flight';
import { DT, STEP } from '../src/grid';
import { defaults, gasPerMeter, STEADY } from '../src/life';
import { Renderer } from '../src/render';
import { seedOf } from '../src/rng';
import { grip, inFrame, Scene, type Log, type WoodKind } from '../src/scene';
import { Wood } from '../src/wood';
import { hearth } from './hearth';

// Hold one fresh piece clear of the coals so the hand supplies the starting heat.
function fresh(kind: WoodKind = 'log') {
  const key = seedOf(17);
  let scene = new Scene(key, 1440, 900, 1);
  for (const log of scene.logs) scene = scene.remove(log.grain, 'hand');
  const log = scene.fresh('hand', kind)!;
  const yaw = Math.atan2(log.b[2] - log.a[2], log.b[0] - log.a[0]);
  scene = scene.place(grip(log, 0.5, [0, 0.4, 0], -yaw))!;
  const wood = new Wood(key);
  wood.layout(scene);
  const hit = scene.pick(0, 0.4)!;
  const parts = wood.material(hit.log.grain).parts;
  let t = 10;
  const step = () => wood.step(t += DT, 0, 0.001 * gasPerMeter(STEADY), 0);
  return { wood, scene, hit, parts, step };
}

test('one brush touch lights cold wood, water puts it out and the damp third dries', () => {
  const { wood, scene, hit, parts, step } = fresh();
  const [a, b, c] = parts;
  assert.equal(step(), 0);
  wood.spray('torch', hit);
  step();
  assert.ok(step() > 0);
  assert.ok(b.kelvin > 830 && b.left < b.initial);
  assert.equal(a.left, a.initial);
  assert.equal(c.left, c.initial);
  for (let i = 0; i < 15; i++) {
    wood.spray('water', hit);
    step();
  }
  assert.ok(b.kelvin < 420 && b.damp > 0.5);
  assert.ok(Math.max(a.damp, c.damp) < 0.25 * b.damp, 'the splash is strongest where it hits');
  const left = b.left;
  wood.layout(scene.fit(2560, 1080));
  for (let i = 0; i < 10 / DT; i++) step();
  assert.equal(b.left, left);
  assert.ok(b.damp > 0.2, 'a short dousing holds for ten seconds');
  for (let i = 0; i < 50 / DT; i++) step();
  assert.equal(b.damp, 0);
  wood.spray('torch', hit);
  assert.ok(step() > 0 && b.left < left);
});

test('only the wet face raises steam and the supply falls away as it cools', () => {
  const { wood, hit, parts, step } = fresh();
  assert.equal(wood.spray('water', hit), 0);
  assert.equal(wood.spray('torch', hit), 0);
  assert.equal(wood.spray('fuel', hit), 0);
  assert.equal(wood.spray('water', { ...hit, u: 0 }), 0);
  // A sliver of the spray still touches a hot neighbour after the centre is cold.
  wood.spray('torch', { ...hit, u: 1 });
  const aim = { ...hit, u: 0.505 };
  let last = wood.spray('water', aim);
  assert.ok(last > 0 && last <= 1);
  for (let i = 0; i < 20; i++) {
    step();
    const steam = wood.spray('water', aim);
    assert.ok(steam >= 0 && steam <= last);
    last = steam;
  }
  assert.ok(parts[1].kelvin < 373);
  assert.equal(last, 0);
});

test('a fresh log steams only as it dries and gives way to the hand', () => {
  const fire = hearth(17, 960, 600, 'embers'), params = defaults();
  fire.tending = { ...fire.tending, autoFeed: false };
  const log = fire.scene.fresh('hand', 'log')!;
  fire.tend(fire.scene.add(log)!);
  fire.advance(DT, params, 1);
  const { step, stepUint } = fire.volume.grid;
  const parts = fire['wood'].material(log.grain).parts;
  const sources = new Set<number>();
  for (let i = 0; i < 360; i++) {
    const before = parts.map(p => p.moisture);
    if (i === 120 - FLIGHT.fuel) fire.spray('fuel', 0.28, 0.6);
    fire.advance(DT, params, 1);
    const drying = parts.filter((p, j) => p.moisture < before[j]);
    if (i === 120) {
      assert.ok(drying.length && stepUint[STEP.tool]);
      assert.equal(step[STEP.aim], Math.fround(0.28));
    }
    if (step[STEP.steam] > 0) {
      assert.equal(stepUint[STEP.tool], 0);
      const face = fire.scene.pick(step[STEP.aim], step[STEP.aim + 1]);
      assert.ok(face && face.log.grain === log.grain && drying.includes(parts[Math.min(2, Math.floor(3 * face.u))]));
      sources.add(step[STEP.aim]);
    }
  }
  assert.ok(sources.size > parts.length && parts.every(p => !p.moisture));
});

test('a wet twig stays wet through regrips, then catches under the brush', () => {
  const { wood, scene, hit, parts, step } = fresh('twig');
  const b = parts[1];
  for (let i = 0; i < 30; i++) {
    wood.spray('water', hit);
    assert.equal(step(), 0);
  }
  const damp = b.damp;
  for (let i = 0; i < 10; i++) {
    const held = scene.hold(hit.log, 0.5);
    wood.layout(held, true);
    wood.release(scene, 10 + 30 * DT);
    wood.layout(scene);
  }
  assert.ok(damp > 0.85 && b.moisture > 0);
  assert.equal(wood.material(hit.log.grain).parts[1].damp, damp);
  wood.spray('torch', hit);
  step();
  assert.ok(b.damp < 0.1 && step() > 0);
});

test('feed waits for heat, briefly strengthens combustion and cannot replace spent wood', () => {
  const dry = fresh();
  const { wood, hit, parts, step } = fresh();
  const b = parts[1];
  for (let i = 0; i < 18; i++) {
    wood.spray('fuel', hit);
    assert.equal(step(), 0);
    dry.step();
  }
  assert.equal(b.left, b.initial);
  assert.ok(b.coat > 0.5);
  dry.wood.spray('torch', dry.hit);
  wood.spray('torch', hit);
  let released = step();
  dry.step();
  const lit = step();
  released += lit;
  assert.ok(lit > 1.5 * dry.step());
  for (let i = 0; i < 20 / DT; i++) released += step();
  assert.equal(b.coat, 0);
  const spent = parts.reduce((sum, p) => sum + p.initial - p.left, 0);
  assert.ok(Math.abs(spent - released * DT) < 1e-10);
  for (const p of parts) p.left = 0;
  wood.spray('fuel', hit);
  wood.spray('torch', hit);
  assert.equal(step(), 0);
  assert.ok(parts.every(p => p.left === 0));
});

test('cutting a treated piece preserves both coatings on their own side of the cut', () => {
  const { scene, wood, hit, parts } = fresh();
  wood.spray('water', scene.pick(parts[0].x, 0.4)!);
  wood.spray('fuel', scene.pick(parts[2].x, 0.4)!);
  scene.crack = { grain: hit.log.grain, cut: 5 / 12, ratio: 2 };
  const split = wood.proceed(scene, true, 10);
  wood.layout(split);
  const after = split.logs.flatMap(l => wood.material(l.grain).parts);
  assert.equal(after.length, 6);
  for (const key of ['coat', 'damp'] as const) {
    const total = (p: typeof parts) => p.reduce((n, s) => n + s[key] * s.capacity, 0);
    assert.ok(total(parts) > 0 && Math.abs(total(after) - total(parts)) < 0.05 * total(parts));
    assert.equal(total(after.filter(s => key === 'coat' ? s.x < -0.07 : s.x > 0.07)), 0);
  }
});

test('a chop can divide newly laid wood before the next tick', () => {
  const fire = hearth();
  const before = fire.scene.logs.map(l => l.grain);
  const fresh = fire.scene.fresh()!;
  fire.tend(fire.scene.place({ ...fresh, a: [-0.18, 0.65, 0], b: [0.18, 0.65, 0] })!);
  fire.chop(fire.scene.pick(0, 0.65)!);
  fire.advance(DT, defaults(), 1);
  assert.deepEqual(fire.scene.logs.filter(l => l.source !== fresh.grain).map(l => l.grain), before);
  assert.equal(fire.scene.logs.length, before.length + 2);
  assert.ok(fire.probe().wood.every(Number.isFinite));
});

test('after a late sweep the first replacement gives off gas within a minute', () => {
  const fire = hearth(2, 390, 844), params = defaults();
  fire.tending = { autoFeed: true, target: 'small', autoKind: 'log', clearSpent: true };
  const run = (seconds: number) => { for (let i = 0; i < seconds * 60; i++) fire.advance(DT, params, 1); };
  run(420);
  const top = fire.scene.logs.at(-1)!;
  const next = fire.scene.fresh('tender')!.grain;
  fire.tend(fire.scene.remove(top.grain, 'hand'));
  run(60);
  const wood = fire['wood'];
  assert.ok(wood.material(next)?.parts.some(p => wood.data[4 * p.owner + 1] > 0));
});

// TTFP_SOAK=1 npm test follows the same fires for twelve minutes.
test('turning the flames down saves wood, and turned up they stay high because more is laid', () => {
  const [settle, burning] = process.env.TTFP_SOAK === '1' ? [4, 8] : [1, 1.5];
  const [smoulder, low, normal, high] = [0.2, 0.4, 0.6, 0.75].map(burn => {
    const fire = hearth(), params = { ...defaults(), burn };
    // A piece that breaks off another names its source.
    const laid = new Set<number>(), opening = fire.scene.logs.map(l => l.grain);
    let gas = 0;
    const run = (minutes: number) => {
      gas = 0;
      for (let i = 0; i < minutes * 3600; i++) {
        fire.advance(DT, params, 1);
        gas += fire['volume'].grid.step[STEP.flow] / (minutes * 3600);
        for (const l of fire.scene.logs) if (l.source === undefined && !opening.includes(l.grain)) laid.add(l.grain);
      }
      return gas;
    };
    run(settle);
    return { gas: run(burning), laid: laid.size, pieces: fire.scene.logs.length };
  });
  assert.ok(smoulder.gas > 0 && smoulder.gas < 0.5 * low.gas);
  assert.ok(low.gas < 0.6 * normal.gas && high.gas > 1.5 * normal.gas);
  assert.ok(smoulder.laid <= low.laid && low.laid < normal.laid && normal.laid < high.laid);
  assert.ok(high.pieces > 0.6 * normal.pieces);
});

function spentRider() {
  const fire = hearth();
  for (const part of fire['wood'].material(3).parts) part.left = 0;
  const params = defaults();
  for (let i = 0; i <= 60; i++) fire.advance(DT, params, 1);
  const [fade] = fire['renderer']['fades'];
  assert.equal(fade.grain, 3);
  return { fire, fade, params };
}

test('lifting a support hurries the crumbling only when the grip reaches a step', () => {
  const { fire, fade, params } = spentRider();
  const before = fire.scene, log = before.logs.find(l => l.grain === 0)!;
  const held = before.hold(grip(log, 0.5, [0, 0.5, 0]), 0.5);
  fire.tend(held, true, log.grain);
  fire.tend(before.resume(held, log.grain));
  fire.advance(DT, params, 1);
  assert.ok(fade.steps * DT > 7);
  fire.tend(held, true, log.grain);
  fire.advance(DT, params, 1);
  assert.ok(fade.steps > 0 && fade.steps * DT <= 0.4);
});

test('sweeping part of a broken support hurries what is left of spent wood', () => {
  const { fire, fade, params } = spentRider();
  const support = -1, unrelated = 8;
  fire.scene.crack = { grain: support, cut: 0.5, ratio: 2 };
  fire.advance(DT, params, 1);
  const pieces = fire.scene.logs.filter(l => l.source === support);
  assert.equal(pieces.length, 2);
  fire.tend(fire.scene.remove(unrelated, 'hand'));
  assert.ok(fade.steps * DT > 7);
  fire.tend(fire.scene.remove(pieces[1].grain, 'hand'));
  assert.ok(fade.steps > 0 && fade.steps * DT <= 0.4);
});

test('a press takes a spent piece only where it still stands, also when its support goes later', () => {
  const { fire, fade } = spentRider();
  const renderer = fire['renderer'], [x, y] = [-0.21, 0.19];
  assert.equal(fire.scene.pickSaved(x, y, fade.saved!)!.log.grain, fade.grain);
  let gone = 0;
  while (gone < fade.steps && stands(fade.crumble!, fade.slot, x, y, gone * DT)) gone++;
  assert.ok(gone < fade.steps, 'the block never lets go');
  renderer['ticks'] = fade.born + gone;
  assert.ok(!fire.sweepSpent(x, y));
  fire.tend(fire.scene.remove(0, 'hand'));
  assert.ok(fade.whole && !fire.sweepSpent(x, y));
  renderer['ticks']--;
  let brushes = 0;
  Object.assign(fire, { sound: { brush() { brushes++; } } });
  // Finding it neither takes nor sounds it.
  const take = fire.spent(x, y)!, late = fire.spent(x, y)!;
  assert.deepEqual([renderer['fades'].length, brushes], [1, 0]);
  assert.ok(take());
  assert.deepEqual([renderer['fades'].length, brushes], [0, 1]);
  // Gone, it is not taken twice.
  assert.ok(!late() && !fire.sweepSpent(x, y));
  assert.equal(brushes, 1);
});

for (const cause of ['sweep', 'add', 'burnout']) test(`a support falls after ${cause} under a crumbling log`, () => {
  const fire = hearth(cause === 'add' ? 3 : 17), params = defaults();
  fire.tending = { ...fire.tending, autoFeed: false };
  const settle = () => { for (let i = 0; i < 240; i++) fire.advance(DT, params, 1); };
  for (let i = 0; i < 2; i++) {
    fire.tend(fire.scene.add(fire.scene.fresh()!, true)!);
    settle();
  }
  const [base, rider] = fire.scene.logs.slice(-2);
  for (const part of fire['wood'].material(rider.grain).parts) part.left = 0;
  fire.advance(DT, params, 1);
  const [fade] = fire['renderer']['fades'];
  assert.equal(fade.grain, rider.grain);
  assert.ok(fade.steps * DT > 7);
  if (cause === 'sweep') fire.tend(fire.scene.remove(3, 'hand'));
  else if (cause === 'add') fire.tend(fire.scene.add(fire.scene.fresh()!, true)!);
  else for (const part of fire['wood'].material(3).parts) part.left = 0;
  settle();
  assert.ok(fire.scene.logs.find(l => l.grain === base.grain)!.a[1] < base.a[1] - 0.04);
  assert.ok(cause === 'burnout' ? fade.steps * DT > 7 : fade.steps * DT <= 0.4);
});

test('a nearer log hides spent wood unless both faces reach the front of the depth buffer', () => {
  const { scene, hit, wood } = fresh();
  const live = scene.fresh()!;
  const at = (log: typeof live, z: number) => grip(log, 0.5, [0, 0.4 + SLANT * z, z]);
  const poses = { logs: [at(live, 0.18)] };
  const renderer: Renderer = Object.assign(Object.create(Renderer.prototype), hearth()['renderer'], { poses, alpha: 0 });
  const { slot, state } = wood.remnant(hit.log.grain)!;
  const depth = () => scene.pickSaved(0, 0.4, poses.logs)!.point[2];
  const front = depth();
  for (const [z, clamped] of [[0, false], [0.15, true]] as const) {
    poses.logs = [at(hit.log, z)];
    const saved = depth();
    assert.ok(front > saved);
    assert.equal(saved >= WALL + SPAN_Z, clamped);
    renderer.fade(scene, poses.logs[0], slot, state, 10, []);
    poses.logs = [at(live, 0.18)];
    assert.equal(renderer.spent(scene, 0, 0.4)?.() ?? false, clamped);
    poses.logs = [];
    assert.equal(renderer.spent(scene, 0, 0.4)?.() ?? false, !clamped);
  }

  // Moving away cannot uncover a part of the spent piece that was never copied.
  poses.logs = [at(hit.log, 0), at(live, 0.18)];
  renderer.fade(scene, poses.logs[0], slot, state, 10, []);
  poses.logs = [];
  assert.ok(!renderer.spent(scene, 0, 0.4));
});

test('taking the last wood in view pauses the tender, whatever the window or a cancelled piece does next', () => {
  for (const carried of [false, true]) {
    const fire = hearth(), params = defaults();
    const tick = (n: number) => { for (let i = 0; i < n; i++) fire.advance(DT, params, 1); };
    tick(120);
    fire.resize(390, 844, 128);
    tick(30);
    const seen = fire.scene.logs.filter(l => inFrame(l, fire.scene.halfWidth)), last = seen.pop()!;
    const take = (l: Log) => fire.tend(fire.scene.remove(l.grain, 'hand'));
    seen.forEach(take);
    if (carried) {
      fire.depart(fire.scene, last.grain);
      tick(1);
    } else take(last);
    fire.resize(1440, 900, 128);
    assert.ok(fire.scene.woodInView());
    tick(15);
    assert.ok(!fire.tended, carried ? 'carried out' : 'swept');
    const before = fire.scene, fresh = before.fresh()!;
    fire.tend(before.hold(grip(fresh, 0.5, [0, 0.5, 0]), 0.5), true);
    tick(5);
    fire.tend(before.resume(fire.scene, fresh.grain));
    assert.ok(!fire.tended, 'a new piece that went back');
    fire.destroy();
  }
});

test('only exposed coals take water and brush heat, once per tick even across pauses', () => {
  const fire = hearth();
  const params = defaults();
  const y = BED_TOP - 0.08 * SLANT;
  const front = () => fire.bed.at(0, 0.08);
  let scene = fire.scene;
  // Keep the tender active so only the spray changes the heat at the centre.
  const side = scene.logs.find(l => Math.min(l.a[0], l.b[0]) > 0.2);
  assert.ok(side);
  for (const log of scene.logs) if (log !== side) scene = scene.remove(log.grain, 'hand');
  fire.tend(scene);
  fire.spray('water', 0, y);
  assert.equal(fire.advance(0, params, 3), 0);
  assert.equal(front(), 1);
  fire.resize(1200, 900, 192);
  const run = (steps: number) => { for (let i = 0; i < steps; i++) fire.advance(DT, params, 3); };
  run(2 * FLIGHT.water);
  assert.equal(front(), 1);
  fire.spray('water', 0, 0.5);
  run(2 * FLIGHT.water + 1);
  assert.equal(front(), 1);
  fire.spray('water', 0, y);
  run(FLIGHT.water);
  assert.equal(front(), 1, 'the coals wait for the water to arrive');
  run(1);
  const cooled = front();
  assert.ok(cooled < 0.98 && fire.bed.at(0, -0.08) === 1);
  assert.ok(fire.volume.grid.bank.some(v => v < 1));
  fire.advance(0, params, 3);
  assert.equal(front(), cooled);
  run(SPURT);
  const doused = front();
  assert.ok(doused < cooled);
  fire.spray('fuel', 0, y);
  run(FLIGHT.fuel + 1);
  assert.ok(front() < doused, 'the water keeps cooling them, and cold fuel adds no heat');
  for (let i = 0; i < 40; i++) {
    fire.spray('torch', 0, y);
    run(1);
  }
  assert.ok(front() > 0.95);
});

function play(batch: number) {
  const fire = hearth();
  const params = defaults();
  const { step, stepUint } = fire.volume.grid;
  const before = fire.probe().wood.slice();
  const x = 0.033, y = 0.244;
  assert.ok(fire.scene.pick(x, y));
  const tools: number[] = [];
  fire.beforeStep = remaining => {
    assert.equal(remaining, batch - fire.steps % batch);
    if (fire.steps) tools.push(stepUint[STEP.tool]);
    if (fire.steps === 0) {
      fire.spray('fuel', 0.02, 0.7);
      fire.spray('water', x, y);
    }
    if (fire.steps === 1) {
      assert.deepEqual([...step.slice(STEP.hand, STEP.hand + 2)], [Math.fround(x), Math.fround(y)]);
      assert.equal(stepUint[STEP.sent], 1);
    }
    if (fire.steps === FLIGHT.water + 1) {
      assert.deepEqual([...step.slice(STEP.aim, STEP.aim + 2)], [Math.fround(x), Math.fround(y)]);
      const cooled = fire.probe().wood.filter((heat, i) => i % 4 === 0 && before[i] - heat > 30);
      assert.ok(cooled.length >= 1 && cooled.length <= 2, 'only the touched thirds should cool');
      assert.equal(fire.bed.at(x, -0.08), 1, 'wood shelters the coals');
    }
    if (fire.steps === 7) fire.spray('torch', NaN, 0.5);
    if (fire.steps === 8) fire.spray('water', fire.scene.halfWidth + 0.01, 0.25);
    if (fire.steps >= 12 && fire.steps < 18) fire.spray('fuel', 0.15 * (fire.steps - 15), 0.2);
    if (fire.steps === 30) {
      assert.equal(step[STEP.aim], Math.fround(0.3), 'all of a sweep still in the air falls where it ended');
      fire.spray('torch', 0.07, 0.2);
    }
  };
  for (let i = 0; i < 48; i += batch) fire.advance(batch * DT, params, 4);
  assert.equal(fire.steps, 48);
  const landed = (tool: number) => tools.flatMap((t, i) => t === tool ? [i] : []);
  const from = (at: number, n: number) => Array.from({ length: n }, (_, i) => at + i);
  assert.deepEqual(landed(1), from(FLIGHT.water, SPURT));
  assert.deepEqual(landed(2), from(12 + FLIGHT.fuel, 6));
  assert.deepEqual(landed(3), from(30 + FLIGHT.torch, SPURT - FLIGHT.torch));
  return { wood: fire.probe().wood, step, tools };
}

test('one sample per fixed step, identical with one to four steps per draw', () => {
  const single = play(1);
  assert.deepEqual(play(2), single);
  assert.deepEqual(play(3), single);
  assert.deepEqual(play(4), single);
});

test('a wide swipe reaches the gas solver once and leaves no trail to the mouse', () => {
  const fire = hearth();
  const gust = () => {
    fire.advance(DT, defaults(), 1);
    const step = fire.volume.grid.step;
    return Array.from(step.slice(STEP.stroke + 2, STEP.stroke + 4));
  };
  fire.stir(0.25, 0.625, { x: -0.25, y: 0.5 });
  assert.deepEqual(gust(), [0.5, 0.125]);
  fire.stir(0.125, 0.625);
  assert.deepEqual(gust(), [0, 0]);
  fire.stir(0.125, 0.5);
  assert.deepEqual(gust(), [0, -0.125]);
  assert.deepEqual(gust(), [0, 0]);
});

test('only dragging against the coals brushes ash, without a spark burst', () => {
  const slide = (y: number, z: number) => {
    const fire = hearth(), params = defaults();
    let scene = fire.scene;
    for (const log of scene.logs) scene = scene.remove(log.grain, 'hand');
    const log = scene.fresh()!;
    const hold = (x: number) => {
      fire.tend(scene.hold(grip(log, 0.5, [x, y, z]), 0.5), true);
      fire.advance(DT, params, 1);
      scene = fire.scene;
    };
    for (let i = 0; i < 60; i++) hold(-0.15);
    const marks: number[] = [];
    fire['k'].device.queue.writeBuffer = (buffer, offset, data) => {
      if (buffer === fire['particles'].sparks && offset === 16) marks.push((data as Float32Array)[2]);
    };
    for (let i = 1; i <= 60; i++) hold(-0.15 + i * 0.005);
    const count = marks.length;
    for (let i = 0; i < 60; i++) fire.advance(DT, params, 1);
    const settled = marks.length;
    for (let i = 0; i < 30; i++) fire.advance(DT, params, 1);
    assert.equal(marks.length, settled);
    assert.ok(marks.every(force => force < 0));
    return count;
  };
  assert.equal(slide(0.4, 0), 0);
  assert.equal(slide(0.17, 0.17), 0);
  assert.ok(slide(0.17, 0) > 0);
});

test('two sliding landings keep both bursts without an extra ash mark', () => {
  const fire = hearth(), params = defaults();
  let scene = fire.scene;
  for (const log of scene.logs) scene = scene.remove(log.grain, 'hand');
  for (const x of [-0.47, 0.18]) {
    const log = grip(scene.fresh()!, 0.5, [x, 0.52, 0]);
    scene = scene.toss(log, 0.8, 0, 0.5)!;
  }
  fire.tend(scene);
  const bursts: Float32Array[] = [];
  fire['k'].device.queue.writeBuffer = (buffer, offset, data) => {
    if (buffer === fire['particles'].sparks && offset === 16) bursts.push(data as Float32Array);
  };
  for (let i = 0; i < 30 && !bursts.length; i++) fire.advance(DT, params, 1);
  assert.equal(bursts.length, 1);
  const slots = bursts[0];
  assert.ok(slots[2] > 0 && slots[5] > 0 && slots[8] === 0 && slots[11] === 0);
});

test('a tap can light a piece placed since the last step', () => {
  const fire = hearth();
  const log = fire.scene.fresh()!;
  fire.tend(fire.scene.place(grip(log, 0.5, [0, 0.6, 0]))!);
  assert.equal(fire.scene.pick(0, 0.6)?.log.grain, log.grain);
  fire.spray('torch', 0, 0.6);
  for (let i = 0; i <= SPURT; i++) fire.advance(DT, defaults(), 1);
  assert.ok(fire['wood'].material(log.grain).parts[1].kelvin > 570);
});

test('a log that breaks where water just landed stays wet on both sides of the crack', () => {
  const fire = hearth();
  const x = -0.03, y = 0.244;
  const { log, u } = fire.scene.pick(x, y)!;
  assert.ok(Math.abs(u - 0.5) < 0.05);
  fire.spray('water', x, y);
  let steam = 0;
  for (let i = 0; i < FLIGHT.water + SPURT; i++) {
    fire.advance(DT, defaults(), 1);
    steam = Math.max(steam, fire.volume.grid.step[STEP.steam]);
  }
  assert.ok(steam > 0);
  fire.scene.crack = { grain: log.grain, cut: 0.5, ratio: 2 };
  fire.advance(DT, defaults(), 1);
  const pieces = fire.scene.logs.filter(l => l.source === log.grain);
  assert.equal(pieces.length, 2);
  const [left, right] = pieces.map(l => fire['wood'].material(l.grain).parts);
  for (const [wet, dry] of [[left[2], left[0]], [right[0], right[2]]]) assert.ok(wet.damp > 0.2 && dry.damp < 0.25 * wet.damp);
});

test('a twig that falls through the flame of the torch catches', () => {
  const fire = hearth();
  const params = defaults();
  let scene = fire.scene;
  for (const log of scene.logs) scene = scene.remove(log.grain, 'hand');
  const twig = scene.fresh('hand', 'twig')!;
  fire.tend(scene.toss(grip(twig, 0.5, [0, 0.6, 0]), 0, -0.4, 0.5)!);
  fire.advance(DT, params, 3);
  const { a, b } = fire.scene.logs[0];
  const y = (a[1] + b[1] - SLANT * (a[2] + b[2])) / 2 - 0.05;
  assert.equal(fire.scene.pick(0, y), undefined);
  let met = false;
  for (let i = 0; i < 12; i++) {
    fire.spray('torch', 0, y);
    fire.advance(DT, params, 3);
    met ||= !!fire.scene.pick(0, y);
  }
  assert.ok(met && !fire.scene.pick(0, y), 'it falls past');
  assert.ok(fire.probe().wood.some((value, i) => i % 4 === 0 && value > 570));
});

test('a breath wakes the coals that still glow, enough to light a twig', () => {
  const params = defaults();
  const revive = (seconds: number, breath: boolean) => {
    const fire = hearth(17, 1440, 900, 'embers');
    fire.tending = { ...fire.tending, autoFeed: false };
    const run = (seconds: number, blow = false) => {
      for (let i = 0; i < seconds * 60; i++) {
        if (blow) fire.blow(0.4);
        fire.advance(DT, params, 1);
      }
    };
    run(seconds);
    const before = fire['bed'].at(0.4, 0);
    run(6, breath);
    const breathing = () => fire['volume'].grid.step.slice(STEP.breath, STEP.breath + 2);
    assert.equal(breathing()[1] > 0.9, breath);
    // Auto can change the grid while the last of a breath fades.
    fire.resize(1440, 900, 192);
    run(DT);
    assert.equal(Math.abs(breathing()[0] - 0.4) < 1e-6 && breathing()[1] > 0.8, breath);
    const twig = fire.scene.fresh('hand', 'twig')!;
    fire.tend(fire.scene.place(grip(twig, 0.5, [0.4, 0.2, 0], 0))!);
    run(20);
    assert.equal(breathing()[1], 0);
    const parts = fire['wood'].material(fire.scene.logs[0].grain)!.parts;
    return { before, after: fire['bed'].at(0.4, 0), aside: fire['bed'].at(-0.4, 0), left: parts.reduce((s, p) => s + p.left / p.initial, 0) };
  };
  const [idle, blown] = [false, true].map(b => revive(90, b));
  assert.equal(blown.before, idle.before);
  assert.equal(blown.aside, idle.aside);
  assert.ok(idle.after < idle.before && blown.after > 3 * blown.before);
  assert.ok(idle.left === 3 && blown.left < 3);
  // Nothing wakes a bed that has gone out.
  const [cold, still] = [true, false].map(b => revive(240, b));
  assert.deepEqual(cold, still);
});
