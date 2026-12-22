import assert from 'node:assert/strict';
import { test } from 'node:test';
import { controls, drawn } from '../src/controls';
import { seedOf } from '../src/rng';

const seed = seedOf(17);
const saved = { burn: 0.4, spread: 0, draft: 0.1, breeze: 1, chimney: 1, sparks: 0 };

test('a visit remembers only chosen controls and the address can override one', () => {
  const { params, keep } = controls(seed, new URLSearchParams('chimney=.713'), saved);
  assert.deepEqual(params, { ...saved, chimney: 0.713 });
  assert.deepEqual(keep, { burn: 0.4, spread: 0, draft: 0.1, breeze: 1, sparks: 0 });
  assert.equal(saved.chimney, 1);
  assert.deepEqual(controls(seed, new URLSearchParams(), { sparks: 0 }).keep, { sparks: 0 });
});

test('a seeded link recreates the same settings regardless of local choices', () => {
  const query = new URLSearchParams('seed=17&sparks=.08&spread=.853');
  const { params, keep } = controls(seed, query, saved);
  assert.deepEqual(params, { ...drawn(seed), burn: 0.6, sparks: 0.08, spread: 0.853, breeze: 0.5 });
  assert.deepEqual(keep, {});
});

test('a reload resumes this pile without turning its random values into preferences', () => {
  const restored = { burn: 0.75, spread: 0.4, draft: 0.8, breeze: 0, chimney: 0.2, sparks: 0.3 };
  const { params, keep } = controls(seed, new URLSearchParams('sparks=.6'), { draft: 0.1 }, restored);
  assert.deepEqual(params, { ...restored, sparks: 0.6 });
  assert.deepEqual(keep, { draft: 0.1 });
  assert.deepEqual(controls(seed, new URLSearchParams('seed=17'), saved, restored).keep, {});
});

test('invalid saved values leave the draw alone and address values stay bounded', () => {
  const bad = JSON.parse('{"sparks":false,"draft":"1","chimney":12,"spread":-1}');
  const { params, keep } = controls(seed, new URLSearchParams('sparks=-1&spread=3&draft=bad'), bad);
  assert.deepEqual(params, { ...drawn(seed), burn: 0.6, sparks: 0, spread: 1, breeze: 0.5 });
  assert.deepEqual(keep, {});
});

test('a cross draft from the address or a saved fire leaves the next visit alone', () => {
  const left = controls(seed, new URLSearchParams('breeze=0'), saved);
  assert.equal(left.params.breeze, 0);
  assert.equal(left.keep.breeze, undefined);
  const restored = controls(seed, new URLSearchParams(), saved, { ...saved, breeze: 0.25 });
  assert.equal(restored.params.breeze, 0.25);
  assert.equal(restored.keep.breeze, 1);
});
