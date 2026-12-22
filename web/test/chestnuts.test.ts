import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Chestnuts } from '../src/chestnuts';
import { seedOf } from '../src/rng';

/** Holds a pan at height `y` for some seconds. A shaken one goes back and forth for one second in every four. */
function cook(y: number, seconds: number, shaken: boolean, coals = 0.9, gas = 80, pan = new Chestnuts({ x: 0, y }, seedOf(7))) {
  for (let i = 0; i < 60 * seconds; i++) {
    pan.gas = gas;
    pan.goal.x = shaken && i % 240 < 60 ? (i % 20 < 10 ? 0.05 : -0.05) : 0;
    pan.step(coals, 1 / 60);
  }
  return pan;
}
const all = (pan: Chestnuts) => {
  const tastes: string[] = [];
  while (!pan.eaten) tastes.push(pan.eat());
  return tastes;
};
const good = (tastes: string[]) => tastes.filter(t => t.endsWith('Perfect.')).length;

test('shaken they get soft at any height, sooner low over the coals, and left alone they burn where they lie', () => {
  for (const [y, seconds] of [[0.1, 82], [0.15, 86], [0.25, 110], [0.35, 140]]) {
    assert.ok(good(all(cook(y, seconds, true))) >= 5, `${y} m`);
    for (let s = 60; s <= 200; s += 10) assert.equal(good(all(cook(y, s, false))), 0, `${y} m, ${s} s`);
  }
  assert.deepEqual(new Set(all(cook(0.15, 86, false))), new Set(['Burnt on one side. Shake the pan.']));
  assert.deepEqual(new Set(all(cook(0.15, 20, true))), new Set(['Raw and hard.']));
});

test('the side that lies on the iron burns, whichever way up a chestnut lies', () => {
  const ways = new Set<boolean>();
  for (const seed of [1, 2, 3, 4]) {
    const pan = cook(0.15, 60, false, 0.9, 80, new Chestnuts({ x: 0, y: 0.15 }, seedOf(seed))), data = new Float32Array(64);
    pan.pack(data);
    pan.nuts.forEach((_, i) => {
      // As drawn, the flat cheek lies down until half a turn puts the round one there.
      const [roll, flat, round] = data.slice(12 + 8 * i, 15 + 8 * i), flatDown = Math.cos(roll) > 0;
      ways.add(flatDown);
      const [down, up] = flatDown ? [flat, round] : [round, flat];
      assert.ok(down > 0.2 && up === 0, `${roll}, ${flat}, ${round}`);
    });
  }
  assert.equal(ways.size, 2);
});

test('in the flames they are done sooner and soon burnt, and dead coals do nothing', () => {
  assert.ok(good(all(cook(0.15, 71, true, 0.9, 500))) >= 5);
  assert.equal(good(all(cook(0.15, 90, true, 0.9, 500))), 0);
  const cold = cook(0.15, 60, true, 0, 0);
  assert.ok(cold.iron < 300 && cold.nuts.every(n => !n.done && !n.gape));
});

test('a quick move makes them hop and turn, they stay in the pan and never share a place', () => {
  const pan = new Chestnuts({ x: 0, y: 0.15 }, seedOf(3)), turns = pan.nuts.map(n => n.turns);
  let hop = 0;
  for (let i = 0; i < 1200; i++) {
    if (i === 300) assert.ok(!hop, 'a pan held still does not stir them');
    pan.goal.x = i < 300 ? 0 : i % 20 < 10 ? 0.05 : -0.05;
    pan.step(0, 1 / 60);
    if (i > 60) hop = Math.max(hop, ...pan.nuts.map(n => n.up));
    for (const n of pan.nuts) assert.ok(Math.hypot(n.x, n.z) < 0.075 && n.up < 0.1);
  }
  assert.ok(hop > 0.004, `${hop} m`);
  assert.ok(pan.nuts.filter((n, i) => n.turns !== turns[i]).length >= 5);
  cook(0.15, 2, false, 0, 0, pan);
  pan.nuts.forEach((a, i) => pan.nuts.slice(i + 1).forEach(b => assert.ok(Math.hypot(a.x - b.x, a.z - b.z) > 0.03)));
});

test('a smooth hand can shake the pan, and a calm one moves it without stirring them', () => {
  const turned = (x: (t: number) => number) => {
    const pan = cook(0.15, 4, false, 0, 0), turns = pan.nuts.map(n => n.turns);
    for (let i = 0; i < 300; i++) {
      pan.goal.x = x(i / 60);
      pan.step(0, 1 / 60);
    }
    return pan.nuts.filter((n, i) => n.turns !== turns[i]).length;
  };
  assert.ok(turned(t => 0.05 * Math.sin(4 * Math.PI * t)) >= 5);
  assert.equal(turned(t => 0.15 * (1 - Math.cos(Math.PI * Math.min(1, t)))), 0);
});

test('a tap takes the chestnut under it and Enter the best one', () => {
  const pan = cook(0.15, 86, true), [first] = pan.nuts;
  pan.eat({ x: pan.x + first.x, y: pan.y - 0.43 * first.z + 0.01 });
  assert.ok(!pan.nuts.includes(first) && pan.nuts.length === 6);
  const best = pan.nuts[3];
  for (const n of pan.nuts) if (n !== best) n.shell.fill(3);
  assert.match(pan.eat(), /Perfect/);
  assert.ok(!pan.nuts.includes(best));
});
