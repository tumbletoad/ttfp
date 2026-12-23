import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EmberBed } from '../src/bed';
import { DT } from '../src/grid';
import { gasPerMeter, Life } from '../src/life';
import { Rng, seedOf } from '../src/rng';
import { grip, Scene } from '../src/scene';
import { Wood } from '../src/wood';

function cleared() {
  const rng = new Rng(seedOf(17));
  const wood = new Wood(new Life(rng).patches);
  let scene = new Scene(rng.next(), 1440, 900, 0.9);
  for (const log of scene.logs) scene = scene.remove(log.grain, 'hand');
  wood.layout(scene);
  const bed = new EmberBed();
  bed.fit(scene.bedHalf);
  wood.bedHeat = (x, z) => bed.at(x, z);
  return { bed, wood, scene };
}

test('switching tending changes the rate, leaving a small hot centre on a cleared hearth', () => {
  const { bed, wood, scene } = cleared();
  const edge = () => bed.at(0.5, 0);
  const wait = (seconds: number) => {
    for (let i = 0; i < seconds / DT; i++) bed.step(scene, wood);
  };
  assert.equal(bed.step(scene, wood), false);
  wood.autoFeed = false;
  wait(DT);
  assert.ok(edge() > 0.99 && edge() < 1);
  wait(30);
  assert.ok(edge() > 0.25 && edge() < 0.75);
  wait(270);
  const bank = new Float32Array(401);
  bed.project(bank, 0.005);
  // In still room air the bed in thermal() reaches 1230 K at full heat.
  const celsius = 300 + 930 * bank[200] - 273.15;
  assert.ok(celsius >= 300 && celsius <= 600);
  assert.ok(bank[240] < 0.01 && edge() < 0.01);
  assert.ok(bank[0] < 0.01, 'the strip also cools beyond the bed');
  wood.autoFeed = true;
  wait(DT);
  assert.ok(edge() < 0.01);
  wait(60);
  assert.ok(edge() > 0.98 && bed.at(0, 0) > 0.98);
});

test('clearing the last piece lets automatic coals cool until the visitor adds wood', () => {
  const { bed, wood, scene } = cleared();
  const log = scene.fresh()!;
  const pile = scene.add(log)!;
  wood.layout(pile);
  const empty = pile.remove(log.grain, 'hand');
  wood.layout(empty);
  assert.ok(wood.autoFeed);
  for (let i = 0; i < 300 / DT; i++) bed.step(empty, wood);
  assert.ok(bed.at(0, 0) > 0.5 && bed.at(0, 0) < 0.6);
  assert.ok(bed.at(0.5, 0) < 0.01);
  const fresh = empty.add(empty.fresh()!)!;
  wood.layout(fresh, false, 300);
  for (let i = 0; i < 60 / DT; i++) bed.step(fresh, wood);
  assert.ok(bed.at(0.5, 0) > 0.98);
});

test('a recovered automatic bed stops uploading and can take another hit', () => {
  const { bed, wood, scene } = cleared();
  bed.disturb(0, 0, -1);
  assert.ok(bed.step(scene, wood));
  for (let i = 0; i < 240 / DT; i++) bed.step(scene, wood);
  assert.equal(bed.step(scene, wood), false);
  assert.equal(bed.at(0, 0), 1);
  bed.disturb(0, 0, -0.5);
  assert.ok(bed.step(scene, wood));
  assert.ok(bed.at(0, 0) < 0.51);
});

test('a water hit and a hot spot stay local and survive crop and widening', () => {
  const { bed, wood, scene } = cleared();
  bed.disturb(0.4, 0.08, -2, 0.12);
  assert.equal(bed.at(0.4, 0.08), 0);
  assert.equal(bed.at(0.4, -0.08), 1);
  assert.equal(bed.at(-0.4, 0.08), 1);
  assert.ok(bed.step(scene, wood));
  const bank = new Float32Array(301);
  bed.project(bank, 0.005);
  assert.ok(bank[230] < 0.8 && bank[70] === 1);
  // Halfway to the next column, the hit cools both sides equally.
  assert.ok(bank[226] > bank[230]);
  assert.equal(bank[226], bank[234]);
  bed.fit(0.2);
  bed.fit(2);
  const wider = new Float32Array(601);
  bed.project(wider, 0.005);
  assert.deepEqual(wider.subarray(150, 451), bank);
  bed.disturb(0.4, 0.08, 2, 0.12);
  assert.equal(bed.at(0.4, 0.08), 1);
});

test('a burning log reheats the coals up close but lets them cool when held high', () => {
  function change(y: number) {
    const { bed, wood, scene } = cleared();
    wood.autoFeed = false;
    bed.disturb(0, 0, -0.2);
    const start = bed.at(0, 0);
    const pile = scene.place(grip(scene.fresh()!, 0.5, [0, y, 0]))!;
    wood.layout(pile);
    wood.spray('torch', pile.pick(0, y)!);
    let gas = 0;
    for (let i = 0; i < 1 / DT; i++) {
      gas += DT * wood.step(10 + i * DT, pile.bedHalf, 0.001 * gasPerMeter(0.6), 0);
      bed.step(pile, wood);
    }
    assert.ok(gas > 0);
    return bed.at(0, 0) - start;
  }
  assert.ok(change(0.23) > 0);
  assert.ok(change(0.5) < 0);
});

function relight(x?: number) {
  const { bed, wood, scene } = cleared();
  wood.autoFeed = false;
  for (let i = 0; i < 300 / DT; i++) bed.step(scene, wood);
  const piece = x === undefined ? scene.add(scene.fresh()!)! : scene.place({
    ...scene.fresh()!, a: [x - 0.06, 0.24, 0], b: [x + 0.06, 0.24, 0],
    ra: 0.009, rb: 0.009, girth: [1, 1, 1, 1],
  })!;
  wood.layout(piece, false, 300);
  const supply = 0.001 * gasPerMeter(0.6);
  let gas = 0;
  for (let i = 0; i < (x === undefined ? 60 : 30) / DT; i++) {
    const time = 300 + i * DT;
    if (piece.advance(DT)) wood.layout(piece, false, time);
    gas += DT * wood.step(time, piece.bedHalf, supply, 0);
    bed.step(piece, wood);
  }
  const bank = new Float32Array(401);
  bed.project(bank, 0.005);
  return { gas, bank };
}

test('Quick Add on an empty hearth lands on the remaining hot coals', () => {
  assert.ok(relight().gas > 0);
});

test('the same kindling catches over residual coals and warms them, but stays cold out wide', () => {
  const centre = relight(0);
  assert.ok(centre.gas > 0);
  assert.ok(centre.bank[200] > 0.75 && centre.bank[300] < 0.01);
  assert.equal(relight(0.5).gas, 0);
  assert.deepEqual(relight(0), centre);
});
