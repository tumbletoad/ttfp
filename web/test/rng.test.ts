import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lattice, noise, seedOf } from '../src/rng';

test('noise follows the same four corners after changing fires and returning', () => {
  for (const seed of [17, 17 + 2 ** 32, 17 + 2 ** 16, 17]) {
    const key = seedOf(seed);
    for (const [x, y] of [[-1, 0], [0, 0], [256, 0], [0, 256], [0, 0]]) {
      const top = lattice(key, x, y) + lattice(key, x + 1, y);
      const bottom = lattice(key, x, y + 1) + lattice(key, x + 1, y + 1);
      assert.equal(noise(key, x + 0.5, y + 0.5), (top + bottom) / 4);
      assert.equal(noise(key, x + 0.5, y), top / 2);
    }
  }
});
