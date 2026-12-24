import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { BED_TOP, SLANT } from '../src/camera';
import { FLIGHT, SPURT } from '../src/flight';
import { DT, SPRAY, SPRAY_FLOATS, SPRAY_LASTS, STEP, STREAMS } from '../src/grid';
import { defaults, gasPerMeter, STEADY } from '../src/life';
import { seedOf } from '../src/rng';
import { grip, Scene } from '../src/scene';
import { Wood } from '../src/wood';
import { hearth } from './hearth';

// One log on its own, clear of the coals and of other flames.
function lone() {
  const key = seedOf(17);
  let scene = new Scene(key, 1440, 900, 1);
  for (const log of scene.logs) scene = scene.remove(log.grain, 'hand');
  const log = scene.fresh('hand', 'log')!;
  const yaw = Math.atan2(log.b[2] - log.a[2], log.b[0] - log.a[0]);
  scene = scene.place(grip(log, 0.5, [0, 0.4, 0], -yaw))!;
  const wood = new Wood(key);
  wood.layout(scene);
  const hit = scene.pick(0, 0.4)!;
  let t = 10;
  const step = () => wood.step(t += DT, 0, 0.001 * gasPerMeter(STEADY), 0);
  return { wood, scene, hit, parts: wood.material(hit.log.grain).parts, step };
}

test('a burning end lights the rest of a coated log in turn, and stops where the fuel does', () => {
  const caught = [[], [0, 1, 2], [0, 1]].map(coated => {
    const { wood, hit, parts, step } = lone();
    for (const i of coated) for (let n = 0; n < 40; n++) wood.spray('fuel', { ...hit, u: (i + 0.5) / 3 });
    wood.spray('torch', { ...hit, u: 1 / 6 });
    const lit: number[] = [];
    for (let n = 0; n < 180; n++) {
      step();
      parts.forEach((p, i) => { if (p.kelvin > 700) lit[i] ??= n; });
    }
    return lit;
  });
  const [dry, coated, half] = caught;
  assert.equal(dry[1], undefined);
  assert.ok(coated[0] < coated[1] && coated[1] < coated[2], 'the flare travels along the grain');
  assert.ok(half[1] !== undefined && half[2] === undefined, 'bare wood does not catch from the coat beside it');
});

test('lingering with the torch draws more gas than a touch, and the wood pays for it', () => {
  const gas = [1, 60].map(steps => {
    const { wood, hit, parts, step } = lone();
    let released = 0;
    for (let n = 0; n < 120; n++) {
      if (n < steps) wood.spray('torch', hit);
      const flow = step();
      if (n >= 60) released += flow * DT;
    }
    const spent = parts.reduce((sum, p) => sum + p.initial - p.left, 0);
    assert.ok(released > 0 && spent >= released - 1e-12);
    return released;
  });
  assert.ok(gas[1] > 1.5 * gas[0]);
});

test('water survives a resize, stays on a piece that fades and is gone once it dries', () => {
  const { wood, scene, hit, parts, step } = lone();
  step();
  assert.ok(!wood.films.any);
  for (let n = 0; n < 20; n++) wood.spray('water', hit);
  step();
  const damp = () => parts.map(p => p.damp), before = damp();
  assert.ok(before[1] > 0.6);
  wood.layout(scene.fit(2560, 1080));
  assert.deepEqual(damp(), before);
  const film = wood.films.get(hit.log.grain)!;
  assert.equal(wood.remnant(hit.log.grain)!.state[1], film.index + 1);
  for (let n = 0; n < 90 / DT; n++) step();
  assert.ok(!wood.films.any && damp().every(x => x === 0));
  assert.equal(wood.remnant(hit.log.grain)!.state[1], 0);
});

test('the solver learns whether a tool meets wood, coals or only air', () => {
  const fire = hearth(), params = defaults();
  const { step } = fire.volume.grid;
  const contact = (x: number, y: number) => {
    fire.spray('fuel', x, y, true);
    for (let n = 0; n <= FLIGHT.fuel; n++) fire.advance(DT, params, 1);
    return step[STEP.contact];
  };
  assert.equal(contact(0.033, 0.244), 1);
  assert.equal(contact(0, 0.7), 0);
  let scene = fire.scene;
  for (const log of scene.logs) scene = scene.remove(log.grain, 'hand');
  fire.tend(scene);
  assert.ok(contact(0, BED_TOP - 0.05 * SLANT) > 0.9);
  for (let n = 0; n < SPURT; n++) fire.advance(DT, params, 1);
  assert.equal(step[STEP.contact], 0, 'a tap lands and is over');
  assert.equal(step[STEP.half], Math.fround(fire.scene.halfWidth));
});

test('the spray runs only while a tool works and its drops are in the air', () => {
  const fire = hearth(), params = defaults();
  const run = (steps: number) => { for (let n = 0; n < steps; n++) fire.advance(DT, params, 1); };
  run(10);
  assert.ok(!fire.volume.spraying, 'an untouched fire');
  fire.spray('water', 0, 0.7);
  run(1);
  assert.ok(fire.volume.spraying);
  fire.resize(1440, 900, 192);
  assert.ok(fire.volume.spraying, 'a new grid keeps what is in the air');
  run(SPURT + FLIGHT.water + SPRAY_LASTS);
  assert.ok(!fire.volume.spraying);
});

test('the shader and the page agree on the spray buffer', () => {
  const source = ['jet', 'stream'].map(name => readFileSync(`src/gpu/${name}.wgsl`, 'utf8')).join('');
  const value = (name: string) => Number(source.match(new RegExp(`const ${name}: u32 = (\\d+)u;`))![1]);
  for (const [tool, steps] of [[1, FLIGHT.water], [2, FLIGHT.fuel], [3, FLIGHT.torch]]) {
    // select(select(torch, fuel, tool == 2u), water, tool == 1u)
    const [torch, fuel, water] = /select\(select\((\d+)\.0, (\d+)\.0, tool == 2u\), (\d+)\.0/.exec(source)!.slice(1).map(Number);
    assert.equal([water, fuel, torch][tool - 1], steps);
  }
  assert.equal(value('PUFFS') + value('BEADS'), SPRAY);
  assert.equal(3 * value('LINKS'), STREAMS);
  assert.equal(value('RING_AT') + 4 * value('RING') + 8 * SPRAY, SPRAY_FLOATS);
});
