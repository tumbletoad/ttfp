import assert from 'node:assert/strict';
import { test } from 'node:test';
import { updateFor } from '../src/updates';

const current = 'web-v1.9.9+1234567890abcdef';
const release = (v: string) => `web-v${v}\n${'a'.repeat(40)}\n`;

test('only newer stable releases offer a refresh on the main site', () => {
  for (const version of ['1.9.10', '1.10.0', '2.0.0']) {
    assert.equal(updateFor(current, false, release(version)), `v${version} is ready`);
  }
  for (const version of ['1.9.9', '1.9.8', '1.8.10', '0.12.12', '1.10.0-rc.2']) {
    assert.equal(updateFor(current, false, release(version)), undefined);
  }
});

test('preview notices follow the app content, even within one version', () => {
  const stamp = `${current}\n0123456789ab\n`;
  assert.equal(updateFor(current, true, stamp), undefined);
  assert.equal(updateFor(current, true, stamp.replace('0123456789ab', 'bbbbbbbbbbbb')), undefined);
  assert.equal(updateFor(current, true, stamp.replace('abcdef', 'aaaaaa')), 'New preview available');
  assert.equal(updateFor(current, true, stamp.replace('1.9.9', '1.10.0-rc.1')), 'New preview available');
  assert.equal(updateFor(current, true, release('1.10.0')), undefined);
  assert.equal(updateFor(current, false, stamp.replace('1.9.9', '2.0.0')), undefined);
});

test('an incomplete deployment or unexpected response cannot offer a refresh', () => {
  for (const text of ['', 'web-v2.0.0', '<html>Not found</html>', release('2.0.0') + 'extra', 'web-v2.0.0\ninvalid']) {
    for (const preview of [false, true]) assert.equal(updateFor(current, preview, text), undefined);
  }
});
