import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BED_TOP } from '../src/camera';
import { FLIGHT } from '../src/flight';
import { DT, STEP } from '../src/grid';
import { defaults } from '../src/life';
import type { Landing } from '../src/scene';
import { Mix } from '../src/sound';
import { hearth } from './hearth';

// Record starts against a controllable audio clock. tools/controls.mjs checks actual playback.
function listen() {
  const starts: { offset: number; rate: number; level: number }[] = [];
  type Output = { gain?: { value?: number } };
  const outputs = new WeakMap<object, Output>();
  const node = { connect(to: Output) { outputs.set(this, to); return to; } };
  const clock = {
    currentTime: 1,
    createGain: () => ({ ...node, gain: { setTargetAtTime() {}, setValueCurveAtTime() {} } }),
    createStereoPanner: () => ({ ...node, pan: { setTargetAtTime() {} } }),
    createDynamicsCompressor: () => ({ ...node, threshold: {}, knee: {}, ratio: {}, attack: {}, release: {} }),
    createBufferSource() {
      const playbackRate = { value: 1 };
      return { ...node, playbackRate, stop() {}, start(_time: number, offset: number) {
        // Follow the voice through its fade to the first level set by the mixer.
        let out = outputs.get(this);
        while (out && out.gain?.value === undefined) out = outputs.get(out);
        starts.push({ offset, rate: playbackRate.value, level: out?.gain?.value ?? 0 });
      } };
    },
  };
  return { clock, starts, mix: new Mix(clock as unknown as AudioContext, {} as AudioBuffer, 65) };
}

test('air and draft alone cannot play a fire on an empty, cold bed', () => {
  const { mix, starts, clock } = listen();
  const fire = hearth(17, 960, 540, 'embers');
  const s = fire.volume.grid.step;
  s[STEP.half] = s[STEP.wind0] = s[STEP.chimney] = s[STEP.gustAmp] = s[STEP.eddyAmp] = 1;
  const step = () => mix.step(s, fire.scene, fire['wood'], fire.bed, undefined, 0, 0, 60);
  step();
  assert.equal(starts.length, 0);
  clock.currentTime++;
  s[STEP.flow] = 0.5;
  step();
  assert.ok(starts.length > 0);
});

test('the first hot contact can hiss even if the stream hit cold wood first', () => {
  const { mix, starts, clock } = listen();
  mix.land('water', 0, 0, 1);
  assert.equal(starts.length, 0, 'a miss cannot splash or hiss');
  mix.land('water', 0, 0.5, 0);
  assert.equal(starts.length, 1, 'cold splash');
  clock.currentTime += 1 / 60;
  mix.land('water', 0, 0.5, 0.8);
  assert.equal(starts.length, 2, 'steam joins the stream');
  clock.currentTime += 1 / 60;
  mix.land('water', 0, 0.5, 1);
  assert.equal(starts.length, 2, 'no second onset in the same splash');
  mix.land('fuel', 0, 1, 1);
  assert.equal(starts.length, 3, 'a simultaneous fuel hit has its own splash and no steam');
});

test('a fuel pour starts with one soft contact, even on hot wood', () => {
  const { mix, starts, clock } = listen();
  mix.land('water', 0, 1, 0);
  for (let i = 0; i < 60; i++) {
    mix.land('fuel', 0, 1, 1);
    clock.currentTime += DT;
  }
  assert.equal(starts.length, 2);
  assert.ok(starts[1].level > 0 && starts[1].level < starts[0].level / 2);
  clock.currentTime += 0.5;
  mix.land('fuel', 0, 1, 1);
  assert.equal(starts.length, 3, 'a new pour can be heard');
});

test('a spark burst after a lull can be heard without ticking for every spark', t => {
  t.mock.method(Math, 'random', () => 0.95); // Skip every optional snap.
  const { mix, starts, clock } = listen();
  const burst = mix.bursts['heard'];
  clock.currentTime += 3;
  burst(0.25, 1, 0);
  assert.equal(starts.length, 0);
  burst(0.25, 2, 0);
  assert.equal(starts.length, 1);
  clock.currentTime += 0.1;
  burst(0.25, 4, 0);
  assert.equal(starts.length, 1, 'one accent for a close cluster');
  clock.currentTime += 3;
  burst(-0.2, 2, 0);
  assert.equal(starts.length, 2, 'the next distinct burst sounds too');
});

test('a stream in flight can splash without boosting the next press into open air', () => {
  const liquids = ['water', 'fuel'] as const;
  for (const first of liquids) for (const second of liquids) {
    const fire = hearth(17, 960, 540, 'embers'), params = { ...defaults(), sparks: 0 };
    const { mix, starts } = listen();
    fire.sound = mix;
    let heard = false;
    mix.step = (s, _scene, _wood, _bed, sending, contact) => {
      if (!s[STEP.contact]) return;
      assert.equal(sending?.x, 0.2);
      assert.equal(contact, 0);
      heard = true;
    };
    for (let i = 0; i < FLIGHT[first]; i++) {
      fire.spray(first, -0.1, BED_TOP);
      fire.advance(DT, params, 1);
    }
    fire.spray(second, 0.2, 0.6, true);
    fire.advance(DT, params, 1);
    assert.ok(heard && starts.length > 0, 'the earlier stream still lands');
  }
});

test('two logs landing together give one strong knock and a softer second one', () => {
  const { mix, starts, clock } = listen();
  const log: Landing = { grain: 1, x: -0.5, z: 0, mass: 1, energy: 0.4, speed: 1.2, on: 'wood' };
  mix.strike(log);
  clock.currentTime += 0.05;
  mix.strike({ ...log, grain: 2 });
  clock.currentTime += 0.5;
  mix.strike({ ...log, grain: 3 });
  assert.equal(starts.length, 3);
  assert.ok(starts.every(s => s.rate >= 0.85 && s.rate <= 1.05), 'heavy logs stay near the recorded pitch');
  assert.ok(starts[1].level > 0 && starts[1].level < 0.7 * starts[0].level);
  assert.equal(starts[2].level, starts[0].level, 'a separate landing has its full weight');
});

test('a log gets one light rebound while new pieces can land in quick succession', () => {
  const { mix, starts, clock } = listen();
  const log: Landing = { grain: 1, x: -0.5, z: 0, mass: 1, energy: 0.4, speed: 1.2, on: 'wood' };
  mix.strike(log);
  for (let i = 0; i < 4; i++) {
    clock.currentTime += 0.12;
    mix.strike({ ...log, energy: 0.12 });
  }
  assert.equal(starts.length, 2);
  assert.ok(starts[1].level < starts[0].level / 4, 'the rebound sits behind the first impact');
  for (let grain = 2; grain < 12; grain++) {
    clock.currentTime += 0.03;
    mix.strike({ ...log, grain, mass: 0.02 });
  }
  assert.equal(starts.length, 12);
  assert.ok(starts[2].rate > starts[0].rate, 'light pieces sound higher');
  for (let i = 1; i < starts.length; i++) assert.notEqual(starts[i].offset, starts[i - 1].offset);
});
