import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gridFor, gridWithin } from '../src/fire';
import { DEPTH_CELLS, sampleSteps } from '../src/grid';

const MIB = 1024 * 1024;
/** The solver keeps a word for each cell of gas, which has half the grid's columns and rows. */
const largest = ([nx, ny]: [number, number]) => 4 * (nx / 2) * (ny / 2) * DEPTH_CELLS;

test('one second of flame readings covers exactly sixty steps', () => {
  assert.deepEqual([...sampleSteps(1, 0.1)], Array(10).fill(6));
  assert.deepEqual([...sampleSteps(1, 0.125)], [8, 7, 8, 7, 8, 7, 8, 7]);
});

test('a wide window on a device that binds 8 MiB gets a grid that fits it', () => {
  const asked = gridFor(1440, 300, 384);
  assert.ok(largest(asked) > 8 * MIB, 'the case needs a grid larger than the limit');
  const fits = gridWithin(1440, 300, 384, 8 * MIB);
  assert.ok(fits, 'no grid fits');
  assert.ok(largest(fits) <= 8 * MIB);
  assert.ok(fits[1] < asked[1] && fits[1] >= 256, `${fits[1]} rows`);
});

test('the 3D textures fit the default maximum width on a panoramic display', () => {
  const fits = gridWithin(6000, 500, 384, 1024 * MIB);
  assert.ok(fits && fits[0] / 2 <= 2048);
});

test('the device limit applies to gas textures in both directions', () => {
  const fits = gridWithin(1440, 900, 384, 1024 * MIB, 256);
  assert.ok(fits && fits[0] / 2 <= 256 && fits[1] < 384);
  assert.deepEqual(gridWithin(200, 1000, 384, 1024 * MIB, 128), gridFor(200, 1000, 256));
  assert.equal(gridWithin(1440, 900, 384, 1024 * MIB, 100), undefined);
});

test('a device with room keeps the rows asked for', () => {
  assert.deepEqual(gridWithin(2560, 1440, 384, 1024 * MIB), gridFor(2560, 1440, 384));
});

test('a device that cannot hold the smallest grid gets none', () => {
  assert.equal(gridWithin(1920, 1080, 384, 0.25 * MIB), undefined);
});

test('rows asked for below the least are taken as the least, as the grid itself does', () => {
  assert.deepEqual(gridWithin(1280, 720, 64, 1024 * MIB), gridFor(1280, 720, 128));
  assert.deepEqual(gridWithin(1280, 720, 300, 1024 * MIB), gridFor(1280, 720, 300));
});
