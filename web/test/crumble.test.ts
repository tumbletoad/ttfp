import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SLANT } from '../src/camera';
import { crumble, landed, lasts, MAX_CRUMBS, pose, stands } from '../src/crumble';
import { defaults } from '../src/life';
import { seedOf } from '../src/rng';
import { type Log, Scene, type V3 } from '../src/scene';

const scene = new Scene(seedOf(17), 1440, 900, defaults().spread);
const bed = (x: number, z: number) => scene.bedBase(x, z);
const holds = (log: Log) => scene.loads().find(l => l.log === log)!.contacts.filter(c => c.force > 0).map(c => c.u);

test('every block of a spent piece ends in the coals, and the last is gone in time', () => {
  for (const log of scene.logs) for (const pressed of [false, true]) {
    const c = crumble(log, bed, holds(log), pressed), end = lasts(c);
    assert.ok(c.crumbs.length === c.cols * c.rows && c.crumbs.length <= MAX_CRUMBS);
    assert.ok(pressed ? end < 3 : end > 7 && end < 11, `${end}`);
    for (const k of c.crumbs) {
      assert.deepEqual(pose(k, 0).slice(0, 2), [0, 0]);
      let last = 0;
      for (let t = 0; t <= end; t += 1 / 60) {
        const [drop, , , left] = pose(k, t);
        assert.ok(drop >= last && (t < k.loose ? left === 1 : left >= 0));
        last = drop;
      }
      assert.ok(last >= k.height, 'it stops above the bed');
      assert.equal(pose(k, end)[3] < 1e-9, true);
    }
  }
});

test('what still stands of a spent piece reaches the wood or the bed that carries it', () => {
  const turned = scene.logs.map(l => ({ ...l, a: l.b, b: l.a }));
  for (const log of [...scene.logs, ...turned]) for (const at of [[0.3], [0.1, 0.6]]) {
    const { cols, rows, crumbs } = crumble(log, bed, at, false);
    const flip = log.a[0] > log.b[0], under = (rows - 1) * cols;
    for (let col = 0; col < cols; col++) for (let row = 1; row < rows; row++) {
      assert.ok(crumbs[row * cols + col].loose < crumbs[(row - 1) * cols + col].loose);
    }
    for (let col = 0; col < cols; col++) {
      const u = (col + 0.5) / cols, near = at.map(h => flip ? 1 - h : h).sort((p, q) => Math.abs(p - u) - Math.abs(q - u))[0];
      const step = Math.sign(near - u);
      if (Math.abs(near - u) * cols > 1) assert.ok(crumbs[under + col + step].loose > crumbs[under + col].loose);
    }
  }
});

test('a point of the picture finds its block until that block lets go', () => {
  const [log] = scene.logs, a: V3 = [-0.2, 0.1, 0.05], b: V3 = [0.2, 0.1, 0.05];
  for (const ends of [{ a, b }, { a: b, b: a }]) {
    const c = crumble({ ...log, ...ends }, bed, [0.3], false);
    for (const { at: [x, y, z], loose } of c.crumbs) for (let slot = 0; slot < 24; slot++) {
      assert.ok(stands(c, slot, x, y - SLANT * z, loose - 1e-6) && !stands(c, slot, x, y - SLANT * z, loose));
    }
  }
});

test('each block lands once, whatever steps the time is cut in', () => {
  const c = crumble(scene.logs[0], bed, [0, 1], false);
  let n = 0;
  for (let i = 0; i < 60 * 12; i++) n += landed(c, (i - 1) / 60, i / 60).length;
  assert.equal(n, c.crumbs.length);
});
