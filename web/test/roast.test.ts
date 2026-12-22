import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Marshmallow } from '../src/roast';

/** Holds one still at height `y`, in gas this much hotter than the room, until `done` or two minutes. */
function hold(y: number, gas: number, coals: number, done: (m: Marshmallow, seconds: number) => boolean) {
  const m = new Marshmallow({ x: 0, y });
  let seconds = 0;
  do {
    m.gas = gas;
    m.step(coals, 1 / 60);
    seconds += 1 / 60;
  } while (seconds < 120 && !done(m, seconds));
  return { m, seconds };
}
const golden = (m: Marshmallow) => m.taste.startsWith('Golden brown');

test('over the coals it turns golden all round in about half a minute and waits a few seconds to be eaten', () => {
  const { m, seconds } = hold(0.12, 80, 0.9, golden);
  assert.ok(seconds > 15 && seconds < 45, `${seconds} s`);
  assert.ok(!m.burning && Math.min(...m.toast) > 0.4 * Math.max(...m.toast));
  assert.ok(hold(0.12, 80, 0.9, (_, s) => s > seconds + 6).m.taste === m.taste);
  assert.equal(hold(0.12, 80, 0.9, (_, s) => s > 5).m.taste, 'Still cold.');
});

test('higher up it takes longer and over dead coals nothing happens', () => {
  assert.ok(hold(0.4, 80, 0.9, golden).seconds > hold(0.12, 80, 0.9, golden).seconds);
  const { m } = hold(0.12, 0, 0, () => false);
  assert.equal(m.taste, 'Still cold.');
});

test('browned fast in the flames it stays firm inside, where patience melts it', () => {
  const quick = hold(0.3, 900, 0.9, m => m.taste.startsWith('Golden, but firm')), slow = hold(0.12, 80, 0.9, golden);
  assert.ok(quick.seconds < 0.6 * slow.seconds, `${quick.seconds} and ${slow.seconds} s`);
  assert.ok(quick.m.middle < slow.m.middle);
});

test('in the flames it catches fire, a swing or a breath puts it out and what is left is charcoal', () => {
  const catches = () => hold(0.3, 1200, 0.9, m => m.burning);
  const { m, seconds } = catches();
  assert.ok(m.burning && seconds > 5 && seconds < 25, `${seconds} s`);
  for (let i = 0; i < 60 && m.burning; i++) {
    m.gas = 0;
    m.goal.x = i % 20 < 10 ? 0.3 : -0.3;
    m.step(0, 1 / 60);
  }
  assert.ok(!m.burning);
  const blown = catches().m;
  blown.blow();
  blown.gas = 0;
  blown.step(0, 1 / 60);
  assert.ok(!blown.burning);
  // Left alone it burns out by itself.
  const left = catches().m;
  for (let i = 0; i < 20 * 60; i++) {
    left.gas = 0;
    left.step(0, 1 / 60);
  }
  assert.ok(!left.burning);
  assert.equal(left.taste, 'Charcoal.');
});
