import assert from 'node:assert/strict';
import test from 'node:test';
import { controls, fresh } from '../src/controls';
import { seedOf } from '../src/rng';

const seed = seedOf(17);
const saved = { spread: 0, chimney: 1, sparks: 0 };

test('a first visit varies the sparks without ever choosing Off', () => {
  const query = new URLSearchParams();
  const amounts = new Set<number>();
  for (let n = 0; n < 256; n++) {
    const { sparks } = controls(seedOf(n), query).params;
    assert.ok(sparks > 0 && sparks <= 1, `seed ${n} gave ${sparks}`);
    amounts.add(sparks);
  }
  assert.ok(amounts.size > 1);
});

test('a shared seed gives the same draw and width but keeps saved choices for the next fire', () => {
  const link = new URLSearchParams('seed=17&draft=0.27');
  const fire = controls(seed, link, saved);
  assert.deepEqual(fire.params, controls(seed, link).params);
  assert.equal(fire.params.draft, 0.27);
  assert.equal(fire.params.spread, 0.9);
  assert.deepEqual(fire.keep, saved);
});

test('a shared seed keeps the saved flame setting unless the address chooses another', () => {
  const high = { ...saved, burn: 0.75 };
  const link = new URLSearchParams('seed=17');
  const fire = controls(seed, link, high);
  assert.equal(fire.params.burn, 0.75);
  assert.deepEqual(fire.keep, high);
  link.set('burn', '0.2');
  assert.equal(controls(seed, link, high).params.burn, 0.2);
  assert.deepEqual(controls(seed, link, high).keep, high);
});

test('an address overrides one choice without forgetting a narrow bed or sparks off', () => {
  const fire = controls(seed, new URLSearchParams('chimney=0.23'), saved);
  assert.deepEqual(fire.keep, saved);
  assert.equal(fire.params.chimney, 0.23);
  assert.equal(fire.params.sparks, 0);
  assert.equal(fire.params.spread, 0);
  assert.equal(saved.chimney, 1);
});

test('bad preferences leave the other controls alone', () => {
  const chosen = controls(seed, new URLSearchParams(), { spread: -1, draft: 1.1, sparks: 0 });
  assert.deepEqual(chosen, controls(seed, new URLSearchParams(), { sparks: 0 }));
});

test('a reload keeps the active pile’s shape and leaves the other choices for fresh fires', () => {
  const pile = { burn: 0.6, draft: 0.27, chimney: 0.42, sparks: 0.4, spread: 0 };
  const wide = { burn: 0.75, draft: 0.9, chimney: 1, sparks: 0, spread: 0.9 };
  const fire = controls(seed, new URLSearchParams('chimney=0.28'), wide, pile);
  assert.deepEqual(fire.params, { ...pile, chimney: 0.28, burn: 0.75 });
  assert.deepEqual(fire.keep, wide);
  assert.deepEqual(controls(seed, new URLSearchParams(), fire.keep).params, wide);
  assert.equal(fresh(seed).spread, 0.9);
});
