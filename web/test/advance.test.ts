import assert from 'node:assert/strict';
import { test } from 'node:test';
import { advance } from '../src/advance';
import { DT } from '../src/grid';
import { Clock } from '../src/pace';

test('one frame preserves the fraction of a step already on display', () => {
  for (const gap of [0, 0.0001, 0.008, 0.0164, 0.0166, 0.0167, 0.0333]) {
    const clock = new Clock();
    clock.take(gap, 4, 2);
    const before = clock.alpha;
    for (let i = 0; i < 30; i++) assert.equal(clock.take(DT, 2), 1);
    assert.ok(Math.abs(clock.alpha - before) < 1e-8);
  }
});

test('tap once or hold, and make just the last photo even if the press is interrupted', () => {
  const timers = new Map<number, () => void>();
  const tick = () => {
    const fn = timers.get(1)!;
    timers.clear();
    fn();
  };
  const win = Object.assign(new EventTarget(), {
    setTimeout(fn: () => void) { timers.set(1, fn); return 1; },
    clearTimeout(id: number) { timers.delete(id); },
  });
  const doc = Object.assign(new EventTarget(), { hidden: false });
  Object.assign(globalThis, { window: win, document: doc });
  const button = Object.assign(new EventTarget(), { focus() {}, setPointerCapture() {} });
  const send = (target: EventTarget, name: string, fields: object = {}) =>
    target.dispatchEvent(Object.assign(new Event(name), fields));
  const actions: string[] = [];
  const control = advance(button as HTMLButtonElement, first => actions.push(first ? 'start' : 'step'), () => actions.push('photo'));
  const tap = { isPrimary: true, button: 0, pointerId: 7 };
  send(button, 'pointerdown', tap);
  send(win, 'pointerup', tap);
  send(button, 'click', { detail: 1 });
  assert.equal(timers.size, 0);
  assert.deepEqual(actions.splice(0), ['start', 'photo']);
  send(button, 'pointerdown', tap);
  send(win, 'pointerup', { pointerId: 9 });
  tick();
  send(win, 'pointercancel', tap);
  send(button, 'lostpointercapture', tap);
  assert.equal(timers.size, 0);
  assert.deepEqual(actions.splice(0), ['start', 'step', 'photo']);
  const key = { code: 'Period', key: '.', preventDefault() {} };
  control.key(key as KeyboardEvent);
  control.key({ ...key, repeat: true } as KeyboardEvent);
  tick();
  doc.hidden = true;
  send(doc, 'visibilitychange');
  send(win, 'keyup', key);
  assert.equal(timers.size, 0);
  assert.deepEqual(actions.splice(0), ['start', 'step', 'photo']);
  const space = () => Object.assign(new Event('keyup', { cancelable: true }), { key: ' ', code: 'Space' });
  assert.ok(control.key({ key: ' ', code: 'Space', target: button, preventDefault() {} } as unknown as KeyboardEvent));
  assert.equal(win.dispatchEvent(space()), false);
  assert.equal(win.dispatchEvent(space()), true);
  assert.deepEqual(actions.splice(0), ['start', 'photo']);
  send(button, 'click', { detail: 0 });
  assert.deepEqual(actions, ['start', 'photo']);
});
