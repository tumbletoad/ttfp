import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SLANT } from '../src/camera';
import { Life } from '../src/life';
import { axes } from '../src/poses';
import { Rng, seedOf } from '../src/rng';
import { Scene, smooth, type Log } from '../src/scene';
import { lift } from '../src/tend';

function pile() {
  const rng = new Rng(seedOf(17));
  new Life(rng);
  return new Scene(rng.next(), 1440, 900, 0.9);
}

const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} vs ${b}`);

test('the picked bark stays under the hand while either end swings', () => {
  const scene = pile();
  const basis = (log: Log) => {
    const b = new Float64Array(9);
    axes(b, log);
    return b;
  };
  for (const [x, y] of [[-0.18, 0.235], [0.59, 0.27], [0.033, 0.244]]) {
    const hit = scene.pick(x, y)!;
    const a = basis(hit.log);
    for (const [dx, dy, swing] of [[0, 0, 0], [0.01, 0.02, 0.008], [-0.12, 0.26, 0.019], [0.15, 0.21, -0.02]]) {
      const hand = { x: x + dx, y: y + dy };
      const held = lift(hit, hand, dy ? 1 : 0, swing);
      if (!dy) for (const end of ['a', 'b'] as const) held[end].forEach((v, k) => close(v, hit.log[end][k]));
      const b = basis(held);
      const at = held.a.map((v, i) => hit.point.reduce((sum, p, j) =>
        sum + (p - hit.log.a[j]) * (a[j] * b[i] + a[j + 3] * b[i + 3] + a[j + 6] * b[i + 6]), v));
      close(at[0], hand.x);
      close(at[1] - SLANT * at[2], hand.y);
    }
  }
});

test('lifting a support frees its load while keeping the original pile available to cancel', () => {
  const scene = pile(), before = scene.pack();
  const hit = scene.pick(0.033, 0.244)!;
  assert.equal(hit.log.grain, 0);
  const held = lift(hit, { x: -0.1, y: 0.55 }, 1, 0);
  const next = scene.carry(held, 1);
  const moving = next.logs.at(-1)!;
  assert.equal(moving.grain, 0);
  assert.ok(next.advance(1 / 60));
  assert.equal(next.logs.at(-1), moving);
  assert.notDeepEqual(next.logs.find(l => l.grain === 3), scene.landing(3));
  const released = next.place(moving)!;
  close(released.logs.at(-1)!.a[1] - SLANT * released.logs.at(-1)!.a[2], held.a[1] - SLANT * held.a[2]);
  assert.ok(released.advance(1 / 60));
  assert.ok(released.logs.at(-1)!.a[1] < held.a[1]);
  assert.deepEqual(scene.pack(), before);
});

test('a short downward pull releases a support in place, even after a pause', () => {
  const scene = pile(), hit = scene.pick(-0.08, 0.122)!;
  const before = scene.pack();
  for (const dwell of [1, 30]) {
    const held = lift(hit, { x: -0.08, y: 0.117 }, smooth(0.005 / 0.12), -0.002, undefined, scene.draw(hit.log));
    const grip = scene.carry(held, 0.018, scene);
    for (let i = 0; i < dwell; i++) grip.advance(1 / 60);
    const log = grip.logs.find(l => l.grain === hit.log.grain)!;
    const next = grip.place(log)!;
    next.advance(1 / 60);
    const released = next.logs.find(l => l.grain === log.grain)!;
    for (const end of ['a', 'b'] as const) {
      assert.ok(Math.abs(log[end][1] - hit.log[end][1]) < 0.01);
      assert.ok(Math.abs(released[end][1] - log[end][1]) < 0.01);
    }
    for (let i = 0; i < 60; i++) next.advance(1 / 60);
    assert.equal(next.advance(1 / 60), false);
    assert.deepEqual(scene.pack(), before);
  }
});

test('lifting a pinched end makes progress as its load tips off', () => {
  const scene = pile(), hit = scene.pick(-0.08, 0.122)!;
  let next = scene, log = hit.log;
  for (let i = 1; i <= 28; i++) {
    const held = lift(hit, { x: -0.08, y: 0.122 + i * 0.01 }, smooth(i / 12), 0.012, undefined, scene.draw(hit.log));
    next = next.carry(held, 0.018, scene);
    next.advance(1 / 60);
    const prior = log;
    log = next.logs.find(l => l.grain === hit.log.grain)!;
    for (const end of ['a', 'b'] as const) assert.ok(Math.abs(log[end][1] - prior[end][1]) < 0.03);
  }
  assert.ok(log.b[1] > hit.log.b[1] + 0.15);
});
