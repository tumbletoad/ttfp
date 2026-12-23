import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Fire } from '../src/fire';
import { DT, STEP } from '../src/grid';
import { defaults } from '../src/life';
import { grip, inFrame, type Log } from '../src/scene';
import { hearth } from './hearth';

const params = defaults();
const run = (fire: Fire, seconds: number, p = params) => { for (let i = Math.round(seconds / DT); i > 0; i--) fire.advance(DT, p, 1); };
const manual = (fire: Fire) => { fire.tending = { ...fire.tending, autoFeed: false }; };
const take = (fire: Fire, logs: readonly Log[]) => { for (const l of logs) fire.tend(fire.scene.remove(l.grain, 'hand')); };
const inView = ({ scene }: Fire) => scene.logs.filter(l => inFrame(l, scene.halfWidth));
/** Wood laid since the pile counted `grain` pieces. One that broke off another names its source. */
const laid = ({ scene }: Fire, grain: number) => scene.logs.filter(l => l.grain >= grain && l.source === undefined).length;
const stock = (fire: Fire) => fire.scene.logs.flatMap(l => fire['wood'].material(l.grain).parts.map(p => [p.left, p.kelvin, p.moisture]));
const moved = (a: Log, b: Log) => Math.max(...[0, 1, 2].flatMap(i => [Math.abs(a.a[i] - b.a[i]), Math.abs(a.b[i] - b.b[i])]));

/** The same fire in a page opened afterwards. */
function reopen(fire: Fire, seed: number, w = fire.scene.width, h = fire.scene.height): Fire {
  const again = hearth(seed, w, h, JSON.parse(JSON.stringify(fire.save())));
  again.tending = fire.tending;
  return again;
}

test('a tower built by hand stands and burns on in a reopened page', () => {
  const fire = hearth(17);
  manual(fire);
  take(fire, fire.scene.logs.slice());
  for (let i = 0; i < 6; i++) {
    const log = fire.scene.fresh('hand', i % 3 ? 'split' : 'log')!;
    const yaw = Math.atan2(log.b[2] - log.a[2], log.b[0] - log.a[0]);
    const top = fire.scene.logs.reduce((y, l) => Math.max(y, l.a[1], l.b[1]), 0.1);
    fire.tend(fire.scene.place(grip(log, 0.5, [0, top + 0.09, 0.015], -yaw))!);
    run(fire, 6);
  }
  run(fire, 40);
  const again = reopen(fire, 17);
  assert.deepEqual(stock(again), stock(fire));
  const lay = fire.scene.logs.slice();
  run(fire, 10);
  run(again, 10);
  assert.deepEqual(again.scene.logs.map(l => l.grain), fire.scene.logs.map(l => l.grain));
  again.scene.logs.forEach((l, i) => assert.ok(moved(l, lay[i]) < 0.004, `${l.grain} moved ${moved(l, lay[i])} m`));
  const burned = stock(fire);
  stock(again).forEach((s, i) => s.forEach((v, j) => {
    const was = burned[i][j];
    assert.ok(Math.abs(v - was) <= 0.02 * Math.abs(was) + 1e-9, `${v} for ${was}`);
  }));
});

test('a fire that gets wood for a while burns out after it, also in a reopened page', () => {
  const fire = hearth(4);
  run(fire, 60);
  assert.equal(fire.supplyMinutes, Infinity);
  fire.tending = { ...fire.tending, target: 'small', hours: 0.05 };
  assert.equal(fire.supplyMinutes, 3);
  run(fire, 90);
  // Another setting does not start the time again.
  fire.tending = { ...fire.tending, clearSpent: false };
  const again = reopen(fire, 4);
  for (const f of [fire, again]) {
    assert.equal(f.supplyMinutes, 2);
    run(f, 88);
    assert.ok(f.tended && !f.dark);
    assert.equal(f.supplyMinutes, 1);
    run(f, 4);
    assert.ok(!f.tended);
    assert.equal(f.supplyMinutes, 0);
    const grain = f.scene['nextGrain'];
    run(f, 1200);
    assert.equal(laid(f, grain), 0);
    assert.ok(f.dark > 60 && f['bed'].at(0.4, 0) < 0.06);
    // The time without a flame decides when the screen may sleep, so a reload must not restart it.
    assert.equal(reopen(f, 4).dark, f.dark);
  }
  // Choosing no end brings it back, and so does switching to Manual and back.
  fire.tending = { ...fire.tending, hours: 0 };
  manual(again);
  again.tending = { ...again.tending, autoFeed: true };
  assert.equal(fire.supplyMinutes, Infinity);
  assert.equal(again.supplyMinutes, 3);
  for (const f of [fire, again]) {
    const grain = f.scene['nextGrain'];
    run(f, 120);
    assert.ok(laid(f, grain) > 0 && !f.dark);
  }
});

test('one smouldering twig counts as a fire, and the trace of gas it leaves does not', () => {
  const fire = hearth(3, 960, 600, 'embers'), smoulder = { ...params, burn: 0.2 };
  manual(fire);
  fire.tend(fire.scene.add(fire.scene.fresh('hand', 'twig')!, true)!);
  for (let i = 0; i < 13; i++) {
    run(fire, 60, smoulder);
    assert.ok(fire.dark < 200, `${fire.dark} s without a flame`);
  }
  run(fire, 540, smoulder);
  assert.ok(fire['volume'].grid.step[STEP.flow] > 0 && fire.dark > 300);
});

const firstFeedLimit = 150;

test('an automatic fire keeps its pile and its schedule, also in another window', () => {
  const fire = hearth(4), first = fire.scene['nextGrain'];
  run(fire, firstFeedLimit);
  assert.ok(laid(fire, first) > 0);
  const grain = fire.scene['nextGrain'];
  for (const [w, h] of [[1440, 900], [390, 844], [2400, 900]]) {
    const again = reopen(fire, 4, w, h);
    const grains = again.scene.logs.map(l => l.grain);
    assert.ok(fire.scene.logs.every(l => grains.includes(l.grain)), `${w}x${h}`);
    run(again, 5);
    assert.equal(laid(again, grain), 0, 'reopening does not bring wood by itself');
    run(again, 400);
    assert.ok(laid(again, grain) > 0, `the tender goes on at ${w}x${h}`);
  }
});

test('a pile at rest does not stir when the page reopens', () => {
  for (const seed of [6, 10, 17]) {
    const fire = hearth(seed, 960, 600);
    run(fire, 6);
    const lay = fire.scene.logs.slice(), again = reopen(fire, seed);
    run(again, 2);
    again.scene.logs.forEach((l, i) => assert.ok(moved(l, lay[i]) < 1e-6, `seed ${seed}, ${l.grain} moved ${moved(l, lay[i])} m`));
  }
});

test('a piece on its way in lands where it was going', () => {
  const fire = hearth(4), first = fire.scene['nextGrain'];
  for (let i = 0; i < firstFeedLimit / DT && !laid(fire, first); i++) run(fire, DT);
  assert.ok(laid(fire, first), `no wood arrived in ${firstFeedLimit} seconds`);
  run(fire, 0.3);
  const { grain } = fire.scene.logs.at(-1)!;
  const again = reopen(fire, 4);
  run(fire, 6);
  run(again, 6);
  const at = (f: Fire) => f.scene.logs.find(l => l.grain === grain)!;
  assert.ok(moved(at(again), at(fire)) < 0.06, `${moved(at(again), at(fire))} m apart`);
});

test('the air slows down over bare coals and is back at full speed for anything that stirs it', () => {
  const fire = hearth(17, 960, 600, 'embers');
  manual(fire);
  /** Steps of the air in a second, while `act` runs before each step. */
  const air = (act = () => {}) => {
    let steps = 0;
    for (let i = 0; i < 60; i++) {
      const before = fire['volume'].current;
      act();
      run(fire, DT);
      steps += Number(fire['volume'].current !== before);
    }
    return steps;
  };
  assert.equal(air(), 60);
  run(fire, 10);
  assert.equal(air(), 15);
  let x = 0;
  for (const act of [() => fire.blow(0), () => fire.spray('fuel', 0, 0.3), () => fire.stir(x += 0.002, 0.3)]) {
    assert.equal(air(act), 60);
    // The gas it left still has to clear, and a breath takes a moment to end.
    assert.equal(air(), 60);
    run(fire, 12);
    assert.ok(fire.resting);
  }
  fire.tend(fire.scene.add(fire.scene.fresh('hand', 'twig')!, true)!);
  assert.equal(air(), 60);
  run(fire, 20);
  assert.equal(air(), 60);
});

test('a start on embers leaves the whole bed to the visitor, even on a wider reload', () => {
  const fire = hearth(17, 390, 844, 'embers');
  manual(fire);
  run(fire, 4);
  assert.equal(fire.scene.logs.length, 0);
  const again = reopen(fire, 17, 1440, 900);
  assert.equal(again.scene.logs.length, 0);
  const twig = again.scene.fresh('hand', 'twig')!;
  again.tend(again.scene.add(twig)!);
  run(again, 4);
  assert.deepEqual(again.scene.fit(2560, 900).logs.map(l => l.grain), [twig.grain]);
  assert.ok(again['wood'].material(twig.grain).parts.some(s => s.left < s.initial));
});

test('a hearth cleared by hand stays clear and lets its coals cool', () => {
  const fire = hearth(9);
  run(fire, 5);
  take(fire, fire.scene.logs.slice());
  run(fire, 60);
  const again = reopen(fire, 9);
  assert.equal(again.bed.at(0.5, 0), fire.bed.at(0.5, 0));
  run(again, 120);
  assert.equal(again.scene.logs.length, 0);
  assert.ok(again.bed.at(0.5, 0) < fire.bed.at(0.5, 0));
  again.tend(again.scene.add(again.scene.fresh()!)!);
  run(again, DT);
  assert.equal(again.scene.logs.length, 1);
  assert.equal(again.scene.fit(2400, 900).logs.length, 1, 'a wider window reveals no other wood');
});

test('wood taken in the moment the page closes counts as taken by hand', () => {
  for (const carried of [false, true]) {
    const fire = hearth(104, 960, 600);
    run(fire, 4);
    take(fire, fire.scene.logs.slice(1));
    run(fire, 2);
    const [last] = fire.scene.logs;
    // Neither has reached a step of the fire yet.
    if (carried) fire.depart(fire.scene, last.grain);
    else take(fire, [last]);
    const again = reopen(fire, 104);
    run(again, 90);
    assert.equal(again.scene.logs.length, 0, carried ? 'carried out' : 'swept');
  }
});

test('a narrow window cleared by hand gets no wood while more lies out of view', () => {
  const fire = hearth(4);
  run(fire, 5);
  fire.resize(390, 844, 128);
  take(fire, inView(fire));
  assert.ok(fire.scene.logs.length > 0);
  const again = reopen(fire, 4), grain = again.scene['nextGrain'];
  run(again, 120);
  assert.equal(laid(again, grain), 0);
});

test('a wide fire reopened in a narrow window widens again without new or doubled wood', () => {
  for (const seed of [4, 17, 65]) {
    for (const clear of [false, true]) {
      const fire = hearth(seed);
      manual(fire);
      run(fire, 5);
      fire.resize(390, 844, 128);
      run(fire, 1);
      if (clear) take(fire, inView(fire));
      const again = reopen(fire, seed);
      for (let x = -fire.scene.bedHalf; x < fire.scene.bedHalf; x += 0.01) {
        assert.equal(again.scene.bedBase(x, 0.07), fire.scene.bedBase(x, 0.07), `seed ${seed}, coals at ${x}`);
      }
      const wide = (f: Fire) => f.scene.fit(1440, 900).logs.map(l => l.grain);
      const grains = wide(again);
      assert.deepEqual(grains, wide(fire), `seed ${seed}${clear ? ', cleared' : ''}`);
      assert.equal(new Set(grains).size, grains.length);
    }
  }
});
