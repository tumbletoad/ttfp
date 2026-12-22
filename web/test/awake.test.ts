import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Awake } from '../src/awake';

/** A browser's screen lock: `allow` says whether the next request is granted. */
function browser() {
  const held = new Set<object>();
  const screen = {
    allow: true,
    asked: 0,
    request: async () => {
      screen.asked++;
      if (!screen.allow) throw new DOMException('Permission was denied', 'NotAllowedError');
      const lock = { released: false, release: async () => { lock.released = true; held.delete(lock); } };
      held.add(lock);
      return lock;
    },
    hide: () => { for (const lock of held) void (lock as { release(): void }).release(); },
  };
  return { screen, held, awake: new Awake(screen as unknown as WakeLock) };
}
const settle = () => new Promise(r => setTimeout(r));

test('one lock holds the display, comes back with the tab and goes with the switch', async () => {
  const { screen, held, awake } = browser();
  awake.want(true);
  await awake.ask();
  await settle();
  assert.equal(held.size, 1);
  await awake.ask();
  assert.equal(screen.asked, 1, 'a press while the lock is held asks for nothing');
  screen.hide();
  await awake.ask();
  assert.equal(held.size, 1);
  awake.want(false);
  assert.equal(held.size, 0);
  await awake.ask();
  assert.equal(held.size, 0);
});

test('a refused lock is asked for again at the next press', async () => {
  const { screen, held, awake } = browser();
  screen.allow = false;
  awake.want(true);
  await settle();
  assert.equal(held.size, 0);
  screen.allow = true;
  await awake.ask();
  assert.equal(held.size, 1);
});

test('wanting the lock every second does not ask a browser that refused every second', async () => {
  const { screen, awake } = browser();
  screen.allow = false;
  for (let i = 0; i < 5; i++) {
    awake.want(true);
    await settle();
  }
  assert.equal(screen.asked, 1);
});

test('switching off while the browser decides leaves no lock behind', async () => {
  const { held, awake } = browser();
  awake.want(true);
  awake.want(false);
  await settle();
  assert.equal(held.size, 0);
});

test('a browser without the lock leaves the fire alone', async () => {
  const awake = new Awake(undefined);
  awake.want(true);
  await awake.ask();
  awake.want(false);
});
