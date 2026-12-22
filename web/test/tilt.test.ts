import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lean, Tilt } from '../src/tilt';

const degrees = (r: number) => r * 180 / Math.PI;
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.5, `${a} degrees, expected ${b}`);

/** The angles a phone reports with its top `turn` degrees clockwise from up and its screen leaned back by `back`. */
function held(turn: number, back: number): [number, number] {
  const rad = Math.PI / 180, t = turn * rad, k = back * rad;
  const up = [-Math.sin(t) * Math.cos(k), Math.cos(t) * Math.cos(k), Math.sin(k)];
  const beta = Math.asin(up[1]);
  return [beta / rad, Math.atan2(-up[0], up[2]) / rad];
}

test('flames lean against the turn of the phone, by the same angle, also with the screen leaned back', () => {
  for (const back of [0, 30, 55]) for (const turn of [-25, -10, 0, 10, 25]) near(degrees(lean(...held(turn, back), 0)), -turn);
});

test('held sideways either way, up is again the top of the picture', () => {
  near(degrees(lean(...held(-90, 20), 90)), 0);
  near(degrees(lean(...held(90, 20), 270)), 0);
  near(degrees(lean(...held(-90 + 15, 20), 90)), -15);
  near(degrees(lean(...held(90 + 15, 20), -90)), -15);
});

test('flat on a table or upside down, the flames stay within reach', () => {
  assert.equal(Math.abs(lean(0, 0, 0)), 0);
  assert.equal(Math.abs(lean(5, 5, 0)), 0);
  for (let turn = -180; turn <= 180; turn += 15) assert.ok(Math.abs(lean(...held(turn, 0), 0)) <= 0.6);
});

function phone() {
  const heard = new Map<string, (e: unknown) => void>();
  const device = { requestPermission: async () => 'granted' };
  Object.assign(globalThis, {
    DeviceOrientationEvent: device, screen: { orientation: { angle: 0 } },
    window: { addEventListener: (n: string, f: (e: unknown) => void) => heard.set(n, f), removeEventListener: (n: string) => heard.delete(n) },
  });
  return { heard, device };
}
const settle = () => new Promise(done => setImmediate(done));

test('the sensor is read only while the visitor wants it, and a refusal leaves the flames upright', async () => {
  const { heard, device } = phone();
  const seen: number[] = [], tilt = new Tilt(up => seen.push(up));
  assert.equal(heard.size, 0);
  assert.equal(await tilt.follow(true), undefined);
  const [beta, gamma] = held(20, 30);
  heard.get('deviceorientation')!({ beta, gamma });
  near(degrees(tilt.up), -20);
  heard.get('deviceorientation')!({ beta: null, gamma: null });
  near(degrees(tilt.up), -20);
  await tilt.follow(false);
  assert.equal(heard.size, 0);
  assert.equal(seen.at(-1), 0);
  device.requestPermission = async () => 'denied';
  assert.equal(await tilt.follow(true), 'refused');
  assert.equal(heard.size, 0);
});

test('a visitor who asks hears when no angles come, and one good angle is enough', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { heard } = phone(), tilt = new Tilt(() => {});
  const silent = tilt.follow(true, true);
  await settle();
  // A computer without the sensor sends one event without angles.
  heard.get('deviceorientation')!({ beta: null, gamma: null });
  t.mock.timers.tick(2000);
  assert.equal(await silent, 'silent');
  assert.equal(heard.size, 0);

  const answered = tilt.follow(true, true);
  await settle();
  const [beta, gamma] = held(10, 30);
  heard.get('deviceorientation')!({ beta, gamma });
  assert.equal(await answered, undefined);
  t.mock.timers.tick(2000);
  assert.equal(heard.size, 1);

  // Switched off while it waits, there is nothing to say.
  await tilt.follow(false);
  const left = tilt.follow(true, true);
  await settle();
  await tilt.follow(false);
  t.mock.timers.tick(2000);
  assert.equal(await left, undefined);

  // Off and on again, only the second attempt counts.
  const first = tilt.follow(true, true);
  await settle();
  t.mock.timers.tick(250);
  await tilt.follow(false);
  t.mock.timers.tick(100);
  const second = tilt.follow(true, true);
  await settle();
  heard.get('deviceorientation')!({ beta, gamma });
  t.mock.timers.tick(2000);
  assert.deepEqual(await Promise.all([first, second]), [undefined, undefined]);
  assert.equal(heard.size, 1);
  near(degrees(tilt.up), -10);
});
