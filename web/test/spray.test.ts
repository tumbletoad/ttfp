import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BED_TOP, SLANT, SPAN_Z, WALL } from '../src/camera';
import { Fire, type SavedFire } from '../src/fire';
import { DT, STEP } from '../src/grid';
import { defaults, gasPerMeter, STEADY } from '../src/life';
import { FORMAT, sound } from '../src/photo';
import { Renderer } from '../src/render';
import { seedOf } from '../src/rng';
import { grip, inFrame, type Opening, Scene, type WoodKind } from '../src/scene';
import type { Passes } from '../src/timing';
import type { Kernels } from '../src/volume';
import { Wood } from '../src/wood';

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
  assert.equal(a.damp + c.damp, 0);
  const left = b.left;
  wood.layout(scene.fit(2560, 1080));
  for (let i = 0; i < 120; i++) step();
  assert.equal(b.left, left);
  assert.ok(b.damp > 0);
  for (let i = 0; i < 900; i++) step();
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
  for (let i = 0; i < 180; i++) released += step();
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
    assert.ok(total(parts) > 0 && Math.abs(total(after) - total(parts)) < 1e-10);
    assert.equal(total(after.filter(s => key === 'coat' ? s.x < -0.07 : s.x > 0.07)), 0);
  }
});

// Exercise the real Fire clock, picking, ledger and step packing. Stop at GPU dispatch.
function hearth(seed = 17, w = 1440, h = 900, start?: Opening | SavedFire) {
  Object.assign(globalThis, { GPUBufferUsage: {}, GPUTextureUsage: {} });
  const noop = () => {};
  const pass = { end: noop };
  const device = {
    limits: { maxStorageBufferBindingSize: 1 << 27, maxBufferSize: 1 << 27, maxTextureDimension3D: 2048 },
    createBuffer: ({ size }: { size: number }) => ({ size, getMappedRange: () => new ArrayBuffer(size), unmap: noop, destroy: noop }),
    createTexture: ({ size }: { size: number[] }) => ({ width: size[0], height: size[1], depthOrArrayLayers: size[2], destroy: noop }),
    createCommandEncoder: () => ({ beginComputePass: () => pass, finish: noop }),
    createBindGroup: noop,
    queue: { writeBuffer: noop, submit: noop },
  };
  const kernels = { device, pipes: {}, bind: () => noop } as unknown as Kernels;
  const renderer = {
    w, h, setGrid: noop, move: noop, project: noop, bindFrame: noop,
    device, surfaces: [], pipes: { remnant: { getBindGroupLayout: noop } }, timber: { heat: { left: noop } },
    setScene(_scene: Scene, poses: unknown) { Object.assign(this, { poses }); },
    ticks: 0, fades: [], fade: Renderer.prototype.fade, disturb: Renderer.prototype.disturb,
    sweepSpent: Renderer.prototype.sweepSpent, landed: Renderer.prototype.landed, drop: Renderer.prototype['drop'], alpha: 0,
  } as unknown as Renderer;
  const passes = { compute: () => pass, stage: () => pass } as unknown as Passes;
  return new Fire(kernels, renderer, passes, seedOf(seed), 128, defaults(), start);
}

test('a cross draft moves both layers of air without changing the wood or the gusts', () => {
  const fire = hearth(17, 960, 600);
  const base = defaults();
  const wind = (breeze: number) => {
    const trial = hearth(17, 960, 600);
    trial.advance(DT, { ...base, breeze }, 1);
    const s = trial.volume.grid.step;
    return { low: s[STEP.wind0], high: s[STEP.wind1], gust: s[STEP.gustAmp], wood: trial.save().wood };
  };
  const left = wind(0), off = wind(base.breeze), right = wind(1);
  const softLeft = wind(0.25), softRight = wind(0.75);
  assert.ok(left.low < 0 && left.high < left.low && right.low > 0 && right.high > right.low);
  assert.ok(Math.abs((left.low + right.low) / 2 - off.low) < 1e-6);
  assert.ok(Math.abs((left.high + right.high) / 2 - off.high) < 1e-6);
  for (const layer of ['low', 'high'] as const) {
    assert.ok(Math.abs((left[layer] + off[layer]) / 2 - softLeft[layer]) < 1e-6);
    assert.ok(Math.abs((right[layer] + off[layer]) / 2 - softRight[layer]) < 1e-6);
  }
  for (const draft of [left, softLeft, softRight, right]) {
    assert.equal(draft.gust, off.gust);
    assert.deepEqual(draft.wood, off.wood);
  }
  fire.advance(DT, { ...base, breeze: 1 }, 1);
  fire.advance(DT, { ...base, breeze: 0 }, 1);
  assert.ok(fire.volume.grid.step[STEP.wind0] < 0);
});

test('returning to an earlier pile keeps the full flame reach instead of starting the opening again', () => {
  const fire = hearth(), params = defaults();
  for (let i = 0; i < 30; i++) fire.advance(DT, params, 1);
  const early = structuredClone(fire.save());
  fire.tend(fire.scene.add(fire.scene.fresh()!)!);
  for (let i = 0; i < 240; i++) fire.advance(DT, params, 1);
  const back = hearth(17, 1440, 900, early);
  back.keepFlames(fire);
  fire.destroy();
  back.advance(DT, params, 1);
  assert.equal(back.steps, early.steps + 1);
  assert.equal(back.volume.grid.step[STEP.reach], Math.fround(back.reach()));
});

test('a fast swipe reaches the gas solver once and leaves no trail to the next mouse position', () => {
  const fire = hearth();
  const gust = () => {
    fire.advance(DT, defaults(), 1);
    const step = fire['volume'].grid.step;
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

test('a fresh log steams where moisture leaves it, without spraying or taking aim from a tool', () => {
  const fire = hearth(17, 960, 600), params = defaults();
  fire.tending = { ...fire.tending, autoFeed: false };
  for (const l of fire.scene.logs) fire.tend(fire.scene.remove(l.grain, 'hand'));
  const log = fire.scene.fresh('hand', 'log')!;
  fire.tend(fire.scene.place(grip(log, 0.5, [0, 0.28, 0]))!);
  fire.advance(DT, params, 1);
  const parts = fire['wood'].material(log.grain).parts;
  const { step, stepUint } = fire.volume.grid;
  let wisps = 0, dry = 0, sprayed = false;
  for (let i = 0; i < 360; i++) {
    const before = parts.map(s => s.moisture);
    const aiming = wisps >= 3 && !sprayed;
    if (aiming) fire.spray('fuel', 0.28, 0.6);
    fire.advance(DT, params, 1);
    const lost = parts.filter((s, j) => s.moisture < before[j]);
    if (aiming) {
      sprayed = true;
      assert.ok(lost.length && stepUint[STEP.tool]);
      assert.equal(step[STEP.steam], 0);
      assert.equal(step[STEP.aim], Math.fround(0.28));
      continue;
    }
    assert.equal(stepUint[STEP.tool], 0);
    assert.equal(step[STEP.steam] > 0, lost.length > 0);
    if (!lost.length) {
      if (before.every(n => !n)) dry++;
      continue;
    }
    assert.ok(lost.some(s => Math.abs(step[STEP.aim] - s.x) < 1e-6));
    wisps++;
  }
  assert.ok(sprayed && dry > 0);
});

test('a chop between adding wood and the next tick divides the new piece only once', () => {
  const fire = hearth();
  const before = fire.scene.logs.map(l => l.grain);
  const added = fire.scene.fresh()!;
  const log = { ...added, a: [-0.18, 0.65, 0], b: [0.18, 0.65, 0] } as typeof added;
  fire.tend(fire.scene.place(log)!);
  const hit = fire.scene.pick(0, 0.65)!;
  assert.equal(fire.chop(hit), undefined);
  fire.advance(DT, defaults(), 1);
  assert.deepEqual(fire.scene.logs.filter(l => l.source !== log.grain).map(l => l.grain), before);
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

test('turning the flames down saves wood, and turned up they stay high because more is laid', () => {
  const [smoulder, low, normal, high] = [0.2, 0.4, 0.6, 0.75].map(burn => {
    const fire = hearth(), params = { ...defaults(), burn };
    const first = fire.scene.fresh('tender')!.grain;
    let gas = 0;
    const run = (minutes: number) => {
      gas = 0;
      for (let i = 0; i < minutes * 3600; i++) {
        fire.advance(DT, params, 1);
        gas += fire['volume'].grid.step[STEP.flow] / (minutes * 3600);
      }
      return gas;
    };
    run(4);
    return { gas: run(8), laid: fire.scene.fresh('tender')!.grain - first, pieces: fire.scene.logs.length };
  });
  assert.ok(smoulder.gas > 0 && smoulder.gas < 0.5 * low.gas);
  assert.ok(low.gas < 0.6 * normal.gas && high.gas > 1.5 * normal.gas);
  assert.ok(smoulder.laid <= low.laid && low.laid < normal.laid && normal.laid < high.laid);
  assert.ok(high.pieces > 0.6 * normal.pieces);
});

test('wood laid on embers grows into a fire on Normal and hardly flames on Smoulder', () => {
  const [glow, fire] = [0.2, 0.6].map(burn => {
    const fire = hearth(17, 1440, 900, 'embers'), params = { ...defaults(), burn };
    fire.tending = { ...fire.tending, autoFeed: false };
    let gas = 0;
    for (let i = 0; i < 4 * 3600; i++) {
      const kind = i === 60 ? 'twig' : i === 1800 ? 'split' : i === 5400 ? 'log' : undefined;
      if (kind) fire.tend(fire.scene.add(fire.scene.fresh('hand', kind)!, true)!);
      fire.advance(DT, params, 1);
      if (i >= 2 * 3600) gas += fire['volume'].grid.step[STEP.flow];
    }
    return gas;
  });
  assert.ok(glow > 0 && glow < 0.25 * fire);
});

test('a pile built before lighting settles and reopens without warming, drying or losing fuel', () => {
  const fire = hearth(17, 960, 600, 'unlit'), params = { ...defaults(), burn: 0.6 };
  assert.equal(fire.tending.autoFeed, false);
  const twig = fire.scene.fresh('hand', 'twig')!;
  fire.tend(fire.scene.place(grip(twig, 0.5, [0, 0.55, 0]))!);
  fire.advance(DT, params, 1);
  const cold = fire.save();
  for (let i = 0; i < 600; i++) fire.advance(DT, params, 1);
  assert.ok(fire.scene.logs[0].a[1] < 0.3);
  const photo = JSON.parse(JSON.stringify({ format: FORMAT, seed: seedOf(17), params, fire: fire.save() }));
  assert.ok(sound(photo));
  assert.deepEqual(photo.fire.wood.fuel[0].parts, cold.wood.fuel[0].parts);
  assert.deepEqual(photo.fire.bed, cold.bed);
  const back = hearth(17, 960, 600, photo.fire);
  for (let i = 0; i < 300; i++) back.advance(DT, params, 1);
  assert.equal(back.opening, 'unlit');
  assert.deepEqual(back.save().wood.fuel[0].parts, cold.wood.fuel[0].parts);
  const pile = back.scene;
  const light = () => back['poses'].pileLight(1);
  const full = light();
  assert.ok(full > 0);
  back.kindle();
  assert.equal(light(), full);
  assert.equal(back.scene, pile);
  assert.equal(back.save().opening, 'embers');
  for (let i = 0; i < 90; i++) back.advance(DT, params, 1);
  assert.ok(light() > 0 && light() < full);
  for (let i = 90; i < 360; i++) back.advance(DT, params, 1);
  assert.equal(light(), 0);
  assert.ok(back.burning);
  assert.ok(back.save().wood.fuel[0].parts.some(p => p.left < p.initial));
});

test('fuel, a blowtorch or automatic feeding starts the prepared fire once', () => {
  for (const start of ['fuel', 'torch', 'auto'] as const) {
    const fire = hearth(17, 960, 600, 'unlit');
    let lights = 0;
    fire.onKindle = () => lights++;
    fire.spray('water', 0, BED_TOP);
    fire.advance(DT, defaults(), 1);
    assert.ok(fire.bed.at(0, 0) < 1);
    fire.spray('torch', 3, 3);
    fire.spray('copper', 0, BED_TOP);
    assert.equal(lights, 0);
    if (start === 'auto') fire.tending = { ...fire.tending, autoFeed: true };
    else fire.spray(start, 0, BED_TOP);
    assert.equal(lights, 1);
    fire.kindle();
    assert.equal(lights, 1);
    assert.equal(fire.tending.autoFeed, start === 'auto');
  }
});

test('copper salt falls onto the wood below and burns no differently', () => {
  const [salted, plain] = [hearth(), hearth()], params = defaults();
  const step = salted['volume'].grid.step, tool = salted['volume'].grid.stepUint;
  for (let i = 0; i < 120; i++) {
    salted.spray('copper', 0, 0.6);
    for (const fire of [salted, plain]) fire.advance(DT, params, 1);
    assert.ok(tool[STEP.tool] && !step[STEP.steam]);
    assert.ok(step[STEP.aim + 1] < 0.6 && salted.scene.pick(0, step[STEP.aim + 1]));
  }
  assert.deepEqual(salted['wood'].data, plain['wood'].data);
  assert.deepEqual(salted['bed'], plain['bed']);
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

test('grip light follows a fresh piece or grain zero down, and stops on removal', () => {
  for (const action of ['cancel', 'place', 'remove']) {
    const fire = hearth(), before = fire.scene, params = defaults();
    const log = action === 'cancel' ? before.logs.find(l => l.grain === 0)! : before.fresh()!;
    const poses = fire['poses'];
    fire.tend(before.hold(grip(log, 0.5, [0, 0.6, 0]), 0.5), true);
    fire.advance(DT, params, 1);
    assert.equal(poses.gripSlot, 1 + fire['wood'].slot(log.grain));
    assert.equal(poses.gripLight(1), 1);
    const held = fire.scene.logs.find(l => l.grain === log.grain)!;
    fire.tend(action === 'place' ? fire.scene.place(held)! : action === 'remove' ?
      fire.scene.remove(log.grain, 'hand') : before.resume(fire.scene, log.grain));
    fire.advance(DT, params, 1);
    if (action !== 'remove') {
      assert.equal(poses.gripSlot, 1 + fire['wood'].slot(log.grain));
      assert.equal(poses.gripLight(0), 1);
      for (let i = 0; i < 10; i++) fire.advance(DT, params, 1);
      assert.ok(poses.gripLight(1) > 0 && poses.gripLight(1) < 1);
      for (let i = 0; i < 15; i++) fire.advance(DT, params, 1);
    }
    assert.equal(poses.gripLight(1), 0);
  }
});

test('a fresh log cannot inherit light from a cancelled grip in the same slot', () => {
  const fire = hearth(), before = fire.scene, log = before.fresh()!;
  fire.tend(before.hold(grip(log, 0.5, [0, 0.6, 0]), 0.5), true);
  fire.advance(DT, defaults(), 1);
  const slot = fire['poses'].gripSlot;
  fire.tend(before.resume(fire.scene, log.grain));
  const replacement = fire.scene.fresh()!;
  assert.equal(replacement.grain, log.grain);
  fire.tend(fire.scene.add(replacement)!);
  fire.advance(DT, defaults(), 1);
  assert.equal(1 + fire['wood'].slot(replacement.grain), slot);
  assert.equal(fire['poses'].gripLight(1), 0);
});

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

test('a press takes a spent piece until its fade is halfway', () => {
  const { fire, fade } = spentRider();
  const renderer = fire['renderer'], [x, y] = [-0.21, 0.19];
  assert.equal(fire.scene.pickSaved(x, y, fade.saved!)!.log.grain, fade.grain);
  renderer['ticks'] = fade.start + fade.steps / 2 + 1;
  assert.ok(!fire.sweepSpent(x, y));
  renderer['ticks']--;
  assert.ok(fire.sweepSpent(x, y));
  assert.ok(!fire.sweepSpent(x, y) && !renderer['fades'].length);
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
    assert.equal(renderer.sweepSpent(scene, 0, 0.4), clamped);
    poses.logs = [];
    assert.equal(renderer.sweepSpent(scene, 0, 0.4), !clamped);
  }

  // Moving away cannot uncover a part of the spent piece that was never copied.
  poses.logs = [at(hit.log, 0), at(live, 0.18)];
  renderer.fade(scene, poses.logs[0], slot, state, 10, []);
  poses.logs = [];
  assert.ok(!renderer.sweepSpent(scene, 0, 0.4));
});

test('a lasting reveal or a placed log ends the pause, a glimpse or cancelled drag keeps it', () => {
  for (const action of ['glimpse', 'stay', 'place', 'cancel']) {
    const fire = hearth(), params = defaults();
    const tick = (n: number) => { for (let i = 0; i < n; i++) fire.advance(DT, params, 1); };
    tick(120);
    fire.resize(390, 844, 128);
    tick(30);
    let crop = fire.scene;
    for (const l of crop.logs) if (inFrame(l, crop.halfWidth)) crop = crop.remove(l.grain, 'hand');
    fire.tend(crop);
    // The last sweep can land just before a queued resize, before Wood sees the removal.
    if (action !== 'glimpse') tick(120);
    assert.ok(!fire.scene.woodInView() && fire.scene.clearedCrop);
    fire.resize(1440, 900, 128);
    const before = fire.scene;
    assert.ok(before.woodInView());
    if (action === 'place' || action === 'cancel') {
      const { log, u } = before.pick(0.4464, 0.29)!;
      fire.tend(before.hold(grip(log, u, [0, 0.36, 0]), u), true, log.grain);
      tick(25);
      const held = fire.scene.logs.find(l => l.grain === log.grain)!;
      fire.tend(action === 'place' ? fire.scene.place(held)! : before.resume(fire.scene, log.grain));
    }
    tick(action === 'stay' ? 120 : 15);
    fire.resize(390, 844, 128);
    assert.equal(fire.scene.woodInView(), action === 'place', action);
    const heat = fire.bed.at(0.2, 0);
    tick(5);
    assert.equal(fire.bed.at(0.2, 0) < heat, action === 'glimpse' || action === 'cancel', action);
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
  fire.resize(1440, 900, 192);
  fire.advance(DT, params, 3);
  assert.equal(front(), 1);
  fire.spray('water', 0, 0.5);
  fire.advance(DT, params, 3);
  assert.equal(front(), 1);
  fire.spray('water', 0, y);
  fire.advance(DT, params, 3);
  const cooled = front();
  assert.ok(cooled < 0.98 && fire.bed.at(0, -0.08) === 1);
  assert.ok(fire.volume.grid.bank.some(v => v < 1));
  fire.advance(0, params, 3);
  assert.equal(front(), cooled);
  fire.spray('fuel', 0, y);
  fire.advance(3 * DT, params, 3);
  assert.ok(front() > cooled && front() < cooled + 0.001);
  fire.spray('torch', 0, y);
  fire.advance(DT, params, 3);
  assert.equal(front(), 1);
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
      assert.deepEqual([...step.slice(STEP.aim, STEP.aim + 2)], [Math.fround(x), Math.fround(y)]);
      const cooled = fire.probe().wood.filter((heat, i) => i % 4 === 0 && before[i] - heat > 30);
      assert.ok(cooled.length >= 1 && cooled.length <= 2, 'only the touched thirds should cool');
      assert.equal(fire.bed.at(x, -0.08), 1, 'wood shelters the coals');
    }
    if (fire.steps === 2) fire.spray('torch', NaN, 0.5);
    if (fire.steps === 3) fire.spray('water', fire.scene.halfWidth + 0.01, 0.25);
    if (fire.steps >= 4 && fire.steps < 10) fire.spray('fuel', 0.15 * (fire.steps - 7), 0.2);
    if (fire.steps === 10) {
      assert.equal(step[STEP.aim], Math.fround(0.3));
      fire.spray('torch', 0.07, 0.2);
    }
  };
  for (let i = 0; i < 24; i += batch) fire.advance(batch * DT, params, 4);
  assert.equal(fire.steps, 24);
  assert.deepEqual(tools.slice(0, 12), [1, 0, 0, 0, 2, 2, 2, 2, 2, 2, 3, 0]);
  return { wood: fire.probe().wood, step, tools };
}

test('one sample per fixed step, identical with one to four steps per draw', () => {
  const single = play(1);
  assert.deepEqual(play(2), single);
  assert.deepEqual(play(3), single);
  assert.deepEqual(play(4), single);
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
      if (buffer === fire['sparkBuffer'] && offset === 16) marks.push((data as Float32Array)[2]);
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
    if (buffer === fire['sparkBuffer'] && offset === 16) bursts.push(data as Float32Array);
  };
  for (let i = 0; i < 30 && !bursts.length; i++) fire.advance(DT, params, 1);
  assert.equal(bursts.length, 1);
  const slots = bursts[0];
  assert.ok(slots[2] > 0 && slots[5] > 0 && slots[8] === 0 && slots[11] === 0);
});

test('hot gas rises to the top of the picture until the page says another way is up', () => {
  const fire = hearth(), params = defaults(), { step } = fire['volume'].grid;
  const up = () => [step[STEP.up], step[STEP.up + 1]];
  fire.advance(DT, params, 1);
  assert.deepEqual(up(), [0, 1]);
  fire.up = 0.4;
  fire.advance(DT, params, 1);
  assert.ok(up()[0] > 0 && up()[0] < 0.1, 'it leans there and does not jump');
  for (let i = 0; i < 120; i++) fire.advance(DT, params, 1);
  assert.ok(Math.abs(up()[0] - Math.sin(0.4)) < 1e-3 && Math.abs(up()[1] - Math.cos(0.4)) < 1e-3);
  fire.up = 0;
  for (let i = 0; i < 240; i++) fire.advance(DT, params, 1);
  assert.ok(Math.abs(up()[0]) < 1e-3);
});

test('a tap can light a piece placed since the last step', () => {
  const fire = hearth();
  const log = fire.scene.fresh()!;
  fire.tend(fire.scene.place(grip(log, 0.5, [0, 0.6, 0]))!);
  assert.equal(fire.scene.pick(0, 0.6)?.log.grain, log.grain);
  fire.spray('torch', 0, 0.6);
  fire.advance(DT, defaults(), 1);
  assert.ok(fire['wood'].material(log.grain).parts[1].kelvin > 570);
});

test('a water tap on a breaking log wets both sides of the crack once', () => {
  const fire = hearth(), intact = hearth();
  const x = -0.03, y = 0.244;
  const { log, u } = fire.scene.pick(x, y)!;
  assert.ok(Math.abs(u - 0.5) < 0.05);
  fire.scene.crack = { grain: log.grain, cut: 0.5, ratio: 2 };
  for (const f of [intact, fire]) {
    f.spray('water', x, y);
    f.advance(DT, defaults(), 1);
  }
  const dose = intact['wood'].material(log.grain).parts[1].damp;
  assert.ok(dose > 0);
  const pieces = fire.scene.logs.filter(l => l.source === log.grain);
  assert.equal(pieces.length, 2);
  const [left, right] = pieces.map(l => fire['wood'].material(l.grain).parts);
  for (const end of [left[2], right[0]]) assert.ok(Math.abs(end.damp - dose) < 1e-10);
  assert.equal(left[0].damp + right[2].damp, 0);
  assert.ok(fire.volume.grid.step[STEP.steam] > 0);
});

test('a brush touch catches the visible twig before it falls past the pointer', () => {
  const fire = hearth();
  const params = defaults();
  let scene = fire.scene;
  for (const log of scene.logs) scene = scene.remove(log.grain, 'hand');
  const twig = scene.fresh('hand', 'twig')!;
  fire.tend(scene.toss(grip(twig, 0.5, [0, 0.6, 0]), 0, -2, 0.5)!);
  fire.advance(DT, params, 3);
  const { a, b } = fire.scene.logs[0];
  const y = (a[1] + b[1] - SLANT * (a[2] + b[2])) / 2;
  assert.equal(fire.scene.pick(0, y)?.log.grain, twig.grain);
  fire.spray('torch', 0, y);
  fire.advance(DT, params, 3);
  assert.equal(fire.scene.pick(0, y), undefined);
  assert.ok(fire.probe().wood.some((value, i) => i % 4 === 0 && value > 570));
});

test('a breath wakes the coals that still glow, enough to light a twig', () => {
  const params = defaults();
  const revive = (seconds: number, breath: boolean) => {
    const fire = hearth();
    fire.tending = { ...fire.tending, autoFeed: false };
    fire.tend(new Scene(seedOf(17), 1440, 900, 1, 'embers').fit(1440, 900));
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
