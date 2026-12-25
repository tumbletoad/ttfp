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
  const starts: { offset: number; rate: number }[] = [];
  const node = { connect: (to: unknown) => to };
  const clock = {
    currentTime: 1,
    createGain: () => ({ ...node, gain: { setTargetAtTime() {}, setValueCurveAtTime() {} } }),
    createStereoPanner: () => ({ ...node, pan: { setTargetAtTime() {} } }),
    createDynamicsCompressor: () => ({ ...node, threshold: {}, knee: {}, ratio: {}, attack: {}, release: {} }),
    createBufferSource() {
      const playbackRate = { value: 1 };
      return { ...node, playbackRate, stop() {}, start(_time: number, offset: number) {
        starts.push({ offset, rate: playbackRate.value });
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

test('a log gets one light rebound while new pieces can land in quick succession', () => {
  const { mix, starts, clock } = listen();
  const log: Landing = { grain: 1, x: -0.5, z: 0, mass: 1, energy: 0.4, speed: 1.2, on: 'wood' };
  mix.strike(log);
  for (let i = 0; i < 4; i++) {
    clock.currentTime += 0.12;
    mix.strike({ ...log, energy: 0.12 });
  }
  assert.equal(starts.length, 2);
  for (let grain = 2; grain < 12; grain++) {
    clock.currentTime += 0.03;
    mix.strike({ ...log, grain, mass: 0.02 });
  }
  assert.equal(starts.length, 12);
  assert.ok(starts[2].rate > starts[0].rate, 'light pieces sound higher');
  for (let i = 1; i < starts.length; i++) assert.notEqual(starts[i].offset, starts[i - 1].offset);
});
