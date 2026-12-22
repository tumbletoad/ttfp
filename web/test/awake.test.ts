import assert from 'node:assert/strict';
import { test } from 'node:test';
import { awake } from '../src/awake';

/** A browser's screen lock. `allow` says whether it grants the next request. */
function browser() {
  const held = new Set<{ released: boolean; release(): Promise<void> }>();
  const page = {
    allow: true, asked: 0, held,
    request: async () => {
      page.asked++;
      if (!page.allow) throw new DOMException('Permission was denied', 'NotAllowedError');
      const lock = { released: false, release: async () => { lock.released = true; held.delete(lock); } };
      held.add(lock);
      return lock;
    },
    hide: () => { for (const lock of held) void lock.release(); },
  };
  return page;
}
const settle = () => new Promise(r => setTimeout(r));

test('one lock keeps the display on, comes back with the tab and goes with the switch', async () => {
  const page = browser();
  let on = true;
  const update = awake(() => on, page as unknown as WakeLock);
  update();
  update();
  await settle();
  assert.deepEqual([page.held.size, page.asked], [1, 1]);
  page.hide();
  update();
  await settle();
  assert.equal(page.held.size, 1);
  // Switched off before the browser has answered.
  page.hide();
  update();
  await Promise.resolve();
  assert.equal(page.asked, 3);
  on = false;
  update();
  await settle();
  assert.equal(page.held.size, 0);
});

test('a refused lock is asked for again at the next press', async () => {
  const page = browser(), update = awake(() => true, page as unknown as WakeLock);
  page.allow = false;
  update();
  await settle();
  assert.equal(page.held.size, 0);
  page.allow = true;
  update();
  await settle();
  assert.equal(page.held.size, 1);
});
