import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gridFor, gridWithin } from '../src/fire';
import { Grid } from '../src/grid';

const MIB = 1024 * 1024;

test('a wide window on a device that binds 128 MiB gets a grid that fits it', () => {
  const asked = gridFor(1200, 300, 384);
  assert.ok(Grid.bytes(...asked, 1, true) > 128 * MIB, 'the case needs a grid larger than the limit');
  const fits = gridWithin(1200, 300, 384, 128 * MIB);
  assert.ok(fits, 'no grid fits');
  assert.ok(Grid.bytes(...fits, 1, true) <= 128 * MIB);
  assert.ok(fits[1] < asked[1] && fits[1] >= 256, `${fits[1]} rows`);
});

test('a device with room keeps the rows asked for', () => {
  assert.deepEqual(gridWithin(2560, 1440, 384, 1024 * MIB), gridFor(2560, 1440, 384));
});

test('a device that cannot hold the smallest grid gets none', () => {
  assert.equal(gridWithin(1920, 1080, 384, 1 * MIB), undefined);
});

test('rows asked for below the least are taken as the least, as the grid itself does', () => {
  assert.deepEqual(gridWithin(1280, 720, 64, 1024 * MIB), gridFor(1280, 720, 128));
  assert.deepEqual(gridWithin(1280, 720, 300, 1024 * MIB), gridFor(1280, 720, 300));
});
