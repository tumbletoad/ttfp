import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CLOSEST, Look } from '../src/look';

const settle = (look: Look): number => { let n = 0; while (look.step(1 / 60)) n++; return n; };

test('what the pointer shows stays under it while you come closer and back away', () => {
  const look = new Look(), [u, v] = [0.7, 0.75];
  const start = look.at(u, v);
  for (const by of [1.3, 1.3, 1.3, 1 / 1.3]) {
    look.lean(by, u, v);
    for (let i = 0; i < 4; i++) {
      look.step(1 / 60);
      look.at(u, v).forEach((x, k) => assert.ok(Math.abs(x - start[k]) < 1e-9));
    }
  }
  assert.ok(settle(look) < 60, 'it comes to rest');
  assert.ok(Math.abs(look.span - 1 / 1.69) < 1e-9);
});

test('the window never leaves the picture, and backing away returns to all of it', () => {
  const look = new Look();
  look.lean(100, 0, 1, -3, 2);
  settle(look);
  assert.equal(look.zoom, CLOSEST);
  for (const [x, y] of [look.at(0, 0), look.at(1, 1)]) assert.ok(x >= 0 && y >= 0 && x <= 1 + 1e-9 && y <= 1 + 1e-9);
  look.follow(1, 0);
  settle(look);
  assert.ok(look.at(1, 0)[0] > 0.999 && look.at(1, 0)[1] < 0.001);
  look.lean(0);
  settle(look);
  assert.deepEqual([look.left, look.top, look.span], [0, 0, 1]);
  assert.equal(look.step(1 / 60), false);
});

test('a closer look is sharp in a common window and a large one keeps its size', () => {
  const look = new Look();
  assert.deepEqual(look.whole(1920, 1080), [1920, 1080]);
  look.lean(2);
  assert.deepEqual(look.whole(960, 600), [1920, 1200]);
  assert.deepEqual(look.whole(3840, 2160), [3840, 2160]);
  look.lean(9);
  const [w, h] = look.whole(1920, 1080);
  assert.ok(w * h <= 3840 * 2160 && Math.abs(w / h - 16 / 9) < 0.01);
});
