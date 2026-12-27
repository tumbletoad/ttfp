import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BED_TOP } from '../src/camera';
import { FLIGHT } from '../src/flight';
import { DT, STEP } from '../src/grid';
import { defaults } from '../src/life';
import type { Landing } from '../src/scene';
import { clip, SOUNDS, versions } from '../src/clips';
import type { Cue } from '../src/fireworks';
import { Reports } from '../src/report';
import { Mix } from '../src/sound';
import { hearth } from './hearth';

// Record starts against a controllable audio clock. tools/controls.mjs checks actual playback.
function listen(sampleRate = 8000, samples = new Float32Array(Math.round(sampleRate * 9.2))) {
  type Parameter = { value?: number; curve?: Float32Array };
  type Output = { type?: string; gain?: Parameter; pan?: Parameter };
  const starts: {
    offset: number; rate: number; level: number; pan: number; shelved: boolean; current: () => number;
    detail?: { gain: Parameter; curve: Float32Array }; shelf?: Parameter;
  }[] = [];
  const outputs = new WeakMap<object, Output[]>();
  const node = { connect(to: Output) {
    if (to) outputs.set(this, [...(outputs.get(this) ?? []), to]);
    return to;
  } };
  function routes(from: object, path: Output[] = []): Output[][] {
    const next = outputs.get(from);
    if (!next) return [path];
    return next.flatMap(to => {
      assert.ok(!path.includes(to), 'cycle in audio routing');
      return routes(to, [...path, to]);
    });
  }
  const clock = {
    currentTime: 1,
    createGain: () => ({ ...node, gain: {
      value: undefined as number | undefined, curve: undefined as Float32Array | undefined,
      setTargetAtTime(value: number) { this.value = value; },
      setValueCurveAtTime(curve: Float32Array) { this.curve = curve; },
    } }),
    createBiquadFilter: () => ({ ...node, frequency: {}, gain: {
      value: 0, setTargetAtTime(value: number) { this.value = value; },
    } }),
    createStereoPanner: () => ({ ...node, pan: {
      value: 0, setTargetAtTime(value: number) { this.value = value; },
    } }),
    createDynamicsCompressor: () => ({ ...node, threshold: {}, knee: {}, ratio: {}, attack: {}, release: {} }),
    createBufferSource() {
      const playbackRate = { value: 1 };
      return { ...node, playbackRate, stop() {}, start(_time: number, offset: number) {
        const [path, extra] = routes(this);
        // The fade has a curve. The first explicit gain is the voice's level.
        const out = path.find(n => n.gain?.value !== undefined);
        const place = path.find(n => n.pan);
        const shelf = path.find(n => n.type === 'highshelf')?.gain;
        const shelved = (shelf?.value ?? 0) < 0;
        const current = () => out?.gain?.value ?? 0;
        let detail;
        if (extra) {
          const high = extra.findIndex(n => n.type === 'highpass');
          assert.ok(high > 0 && extra.includes(out!) && extra.includes(place!), 'detail shares level and position');
          assert.equal(extra.find(n => n.type === 'highshelf')?.gain, shelf);
          detail = { gain: extra[high + 1].gain!, curve: extra[high - 1].gain!.curve! };
        }
        starts.push({ offset, rate: playbackRate.value, level: current(), shelved, current, detail, shelf,
          get pan() { return place?.pan?.value ?? 0; } });
      } };
    },
  };
  const buffer = { sampleRate, getChannelData: () => samples } as AudioBuffer;
  return { clock, starts, mix: new Mix(clock as unknown as AudioContext, buffer, 65) };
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

test('the fire keeps its pitch across fades and the little cracks follow the burn', t => {
  t.mock.method(Math, 'random', () => 0.7);
  const fire = hearth(), wood = fire['wood'];
  const [left, right] = wood.material(fire.scene.logs[0].grain).parts;
  left.x = -0.5;
  right.x = 0.5;
  const s = fire.volume.grid.step;
  s[STEP.half] = s[STEP.wind0] = 1;
  function play(flow: number, share: number) {
    const { mix, starts, clock } = listen();
    const tick = (s: { offset: number }) => s.offset >= 9.2 && s.offset < 10.8;
    s[STEP.flow] = flow;
    wood.data[4 * left.owner + 1] = flow * share;
    wood.data[4 * right.owner + 1] = flow * (1 - share);
    for (let i = 0; i < 80; i++) {
      mix.step(s, fire.scene, wood, fire.bed, undefined, 0, 0, 0);
      if (!i) assert.ok(!starts.some(tick), 'the first step has no elapsed burn time');
      clock.currentTime += 0.05;
    }
    const bed = starts.filter(s => s.offset < 23 && !tick(s));
    assert.ok(bed.length >= 8, 'kept playing after the initial four voices');
    assert.ok(bed.every(s => s.rate === 1), 'crossfades must not bend the steady fire');
    assert.ok(bed.every(s => s.shelved), 'the treble cut reaches all steady fire layers');
    return starts.filter(tick);
  }
  const low = play(0.06, 0.85), high = play(1.5, 0.15);
  assert.ok(high.length > low.length && low.length > 0);
  assert.ok(high[1].level < high[0].level, 'close followers stay softer');
  // Each tick comes from a burning section, farther to the side than the weighted center.
  assert.ok(low.every(s => s.pan < -0.3) && high.every(s => s.pan > 0.3));
  assert.ok(high.every(s => s.rate === 1), 'the small cracks keep their recorded pitch');
  assert.ok(high.every(s => !s.shelved), 'individual cracks bypass the treble cut');
  for (let i = 0; i < high.length; i++) {
    assert.ok(!high.slice(Math.max(0, i - 8), i).some(s => s.offset === high[i].offset));
  }
});

test('a gust lifts both sides of the fire and recedes without pumping a held tool', () => {
  const { mix, starts, clock } = listen();
  const fire = hearth(), s = fire.volume.grid.step;
  s[STEP.half] = s[STEP.flow] = 1;
  const tool = { tool: 'water' as const, id: 1, held: true, x: -0.5, y: 0.2, sent: 2 };
  const step = (wind: number) => {
    s[STEP.wind0] = wind;
    mix.step(s, fire.scene, fire['wood'], fire.bed, tool, 1, 0, 0);
    clock.currentTime += 0.05;
  };
  step(0);
  const sides = starts.filter(s => s.offset < 9.2);
  const water = starts.find(s => s.offset >= 25.6 && s.offset < 28.16)!;
  assert.ok(!water.shelved, 'the fire filter leaves the stream alone');
  assert.equal(sides.length, 2);
  step(0.35);
  assert.ok(sides.every(s => s.current() > s.level));
  assert.equal(water.current(), water.level);
  step(0);
  assert.ok(sides.every(s => s.current() === s.level));
});

test('quiet fire brings out the recorded detail on each side as wood burns and gusts pass', t => {
  t.mock.method(Math, 'random', () => 0.5);
  const rate = 44100;
  const samples = new Float32Array(Math.round(9.2 * rate));
  // One short rustle in the first recording. Each voice starts partway through its own strip.
  for (let i = Math.round(2.3 * rate); i < 2.32 * rate; i++) samples[i] = i % 2 ? 0.2 : -0.2;
  const { mix, starts, clock } = listen(rate, samples);
  const fire = hearth(), wood = fire['wood'], s = fire.volume.grid.step;
  const [part] = wood.material(fire.scene.logs[0].grain).parts;
  s[STEP.half] = 1;
  const step = (flow: number, flame: number, wind: number) => {
    s[STEP.flow] = wood.data[4 * part.owner + 1] = flow;
    part.flame = flame;
    s[STEP.wind0] = wind;
    mix.step(s, fire.scene, wood, fire.bed, undefined, 0, 0, 0);
    clock.currentTime += 0.05;
  };
  step(0.04, 0.2, 0);
  const sides = starts.filter(s => s.detail);
  assert.equal(sides.length, 2);
  const [left, right] = sides.map(s => s.detail!);
  assert.ok(left.curve.some(v => v > 0) && left.curve.some(v => v === 0));
  assert.ok(right.curve.every(v => v === 0), 'no borrowed detail from the other side');
  assert.ok(Math.abs(left.curve.findIndex(v => v > 0) / left.curve.length - 0.5) < 0.02);
  const quiet = sides[0].shelf!.value!, low = left.gain.value!;
  step(0.04, 0.8, 0);
  const hot = left.gain.value!;
  assert.ok(hot > low && low > 0);
  step(0.04, 0.8, 0.3);
  const gust = left.gain.value!;
  assert.ok(gust > hot && right.gain.value === gust);
  for (let i = 0; i < 40; i++) step(0.04, 0.8, 0.3);
  assert.ok(left.gain.value! < gust, 'steady wind lets the extra detail recede');
  step(1, 0.8, 0.3);
  assert.ok(sides[0].shelf!.value! > quiet, 'the broad rush returns on a fuller fire');
  step(0, 0, 0.3);
  assert.equal(left.gain.value, 0, 'bare coals have no wood detail');
  assert.ok(starts.every(s => !!s.detail === (s.offset < 9.2)), 'only the two sides use the envelope');
});

test('small fractures follow the same burning wood and stop when it goes out', t => {
  t.mock.method(Math, 'random', () => 0.4);
  const fire = hearth(), wood = fire['wood'], s = fire.volume.grid.step;
  const [left, right] = wood.material(fire.scene.logs[0].grain).parts;
  s[STEP.half] = s[STEP.flow] = 1;
  right.x = 0.6;
  function crack(kelvin: number) {
    const { mix, starts, clock } = listen();
    const step = (share: number) => {
      wood.data[4 * left.owner + 1] = share;
      wood.data[4 * right.owner + 1] = 1 - share;
      mix.step(s, fire.scene, wood, fire.bed, undefined, 0, 0, 0);
      clock.currentTime += 0.05;
      return starts.filter(s => s.offset >= 9.2 && s.offset < 10.8);
    };
    left.x = -0.6;
    left.kelvin = kelvin;
    left.flame = 0.8;
    let ticks = step(1);
    while (!ticks.length && clock.currentTime < 2) ticks = step(1);
    assert.equal(ticks.length, 1);
    left.x = -0.3;
    const [, follower] = step(0.1);
    assert.ok(follower.pan < 0 && follower.pan > ticks[0].pan);
    assert.ok(follower.level > 0 && follower.level < ticks[0].level);
    assert.equal(step(0).length, 2, 'the crack cannot jump to the other burning section');
    return ticks[0].level;
  }
  assert.ok(crack(1100) > crack(650));
});

test('rapid wood cracks soften close followers and recover after a gap', t => {
  t.mock.method(Math, 'random', () => 0.3);
  const fire = hearth(), wood = fire['wood'], s = fire.volume.grid.step;
  const [part] = wood.material(fire.scene.logs[0].grain).parts;
  part.kelvin = 1100;
  part.flame = 0.8;
  s[STEP.half] = s[STEP.flow] = wood.data[4 * part.owner + 1] = 1;

  function play(...extra: number[]) {
    const { mix, starts, clock } = listen();
    // The same crack at 1.2 s, with or without two more ticks before the follower at 1.3 s.
    for (const time of [1, 1.1, 1.2, ...extra, 1.3, 1.334, 1.47]) {
      clock.currentTime = time;
      mix.step(s, fire.scene, wood, fire.bed, undefined, 0, 0, 0);
    }
    const ticks = starts.filter(s => s.offset >= 9.2 && s.offset < 10.8);
    assert.equal(ticks.length, 4 + extra.length);
    return ticks.slice(-3).map(s => s.level);
  }

  const [single, next, rested] = play();
  const [late, attack, recovered] = play(1.233, 1.267);
  assert.ok(late > 0 && late < single / 2, 'a crowded follower stays audible but recedes');
  assert.equal(attack, next, 'a new crack cuts through the group');
  assert.equal(recovered, rested, 'the follower returns to full strength after a gap');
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

test('a fuel surge follows new patches, settles and ignores stale slots', () => {
  const fire = hearth(17, 960, 540, 'embers'), s = fire.volume.grid.step;
  const { mix, starts, clock } = listen();
  s[STEP.half] = 1;
  function step(...positions: number[]) {
    positions.forEach((x, i) => s.set([x, 0, 0, 1], STEP.flares + 4 * i));
    mix.step(s, fire.scene, fire['wood'], fire.bed, undefined, 0, positions.length, 90);
    clock.currentTime += 0.04;
  }
  step(-0.5);
  const [roar] = starts, steady = roar.level;
  assert.ok(steady > 0 && roar.pan < 0);
  step(-0.5);
  assert.equal(roar.current(), steady, 'enabling sound over an existing flare has no attack');
  step(-0.5, 0.5, 0.5);
  assert.ok(roar.current() > 2 * steady && roar.pan > 0.3, 'the first patch has not changed');
  for (let i = 0; i < 30; i++) {
    if (i % 2) step(-0.5, 0.5, 0.5);
    else step(0.5, 0.5, -0.5);
  }
  assert.equal(roar.current(), steady, 'reordering the patches does not keep the surge going');
  step();
  assert.equal(roar.current(), 0, 'old positions still in the buffer are silent');
});

test('fuel poured on cold coals waits for a flame before it roars', () => {
  const fire = hearth(17, 960, 540, 'embers'), params = { ...defaults(), sparks: 0 };
  fire.tending = { ...fire.tending, autoFeed: false };
  const bed = fire.bed.save();
  fire.bed.restore({ ...bed, heat: bed.heat.fill(0), outside: 0, undisturbed: false });
  const { mix, starts, clock } = listen();
  fire.sound = mix;
  const step = (tool: 'fuel' | 'torch') => {
    fire.spray(tool, -0.3, BED_TOP);
    fire.advance(DT, params, 1);
    clock.currentTime += DT;
  };
  const roaring = () => starts.some(s => s.offset >= 17.6 && s.offset < 23);
  for (let i = 0; i < 120; i++) step('fuel');
  assert.ok(starts.some(s => s.offset === 41.43) && !roaring());
  for (let i = 0; i < 60 && !roaring(); i++) step('torch');
  assert.ok(roaring() && fire.volume.grid.stepUint[STEP.burning] > 0);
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
  assert.ok(starts.every(s => !s.shelved), 'spark bursts keep their sharp attack');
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

test('every firework sound is finite, starts and ends quiet, and stays below full scale', () => {
  for (const name of SOUNDS) {
    const all = Array.from({ length: versions(name) }, (_, v) => clip(name, v, 22050));
    for (const c of all) {
      let most = 0, sum = 0;
      for (const v of c) {
        assert.ok(Number.isFinite(v), name);
        most = Math.max(most, Math.abs(v));
        sum += v;
      }
      assert.ok(most > 0.4 && most <= 0.96, `${name} peaks at ${most}`);
      assert.ok(Math.abs(sum / c.length) < 0.02, `${name} rests at ${sum / c.length}`);
      assert.ok(Math.abs(c.at(-1)!) < 0.01, `${name} ends at ${c.at(-1)}`);
    }
    // No two versions are the same shot.
    for (let v = 1; v < all.length; v++) assert.ok(all[v].some((x, i) => Math.abs(x - (all[v - 1][i] ?? 0)) > 0.05), name);
    assert.deepEqual(clip(name, 0, 22050), all[0], 'the same version always sounds the same');
  }
});

/** Enough of an audio graph to count what plays. */
function ears(sampleRate = 8000) {
  const param = () => ({ value: 0, setTargetAtTime(v: number) { this.value = v; }, setValueAtTime() {}, linearRampToValueAtTime() {} });
  const node = () => ({ connect: (to: unknown) => to, disconnect() {} });
  let made = 0;
  const live = new Set<{ onended?: () => void; buffer?: { made: number }; to?: { gain: { value: number } }; until: number; pan?: number; at: number; left: number; playbackRate: { value: number } }>();
  let played = 0, dry = 0;
  const context = {
    currentTime: 0, sampleRate,
    createGain: () => ({ ...node(), gain: param() }), createStereoPanner: () => ({ ...node(), pan: param() }),
    createConvolver: node, createWaveShaper: node,
    createDynamicsCompressor: () => ({ ...node(), threshold: {}, knee: {}, ratio: {}, attack: {}, release: {} }),
    createBuffer: (_n: number, length: number, rate: number) => ({ length, duration: length / rate, made: made++, copyToChannel() {} }),
    createBufferSource() {
      const source = { ...node(), to: undefined as { gain: { value: number } } | undefined, connect<T>(to: T) { Object.assign(source, { to }); return to; }, buffer: undefined as { duration: number; made: number } | undefined, playbackRate: { ...param(), value: 1 }, until: Infinity, at: 0, left: 0, onended: undefined as (() => void) | undefined,
        start(at = 0, offset = 0) { played++; live.add(source); source.at = at; source.left = source.buffer!.duration - offset; source.until = Math.max(at, context.currentTime) + source.buffer!.duration / source.playbackRate.value; },
        stop(at = 0) { source.until = Math.min(source.until, at); } };
      return source;
    },
  };
  const pass = (seconds: number) => {
    // How much of its clip each one plays meanwhile, and for how long one has nothing left before its time is up.
    for (const s of live) {
      const time = Math.min(s.until, context.currentTime + seconds) - Math.max(s.at, context.currentTime);
      if (time > 0) s.left -= time * s.playbackRate.value;
      if (time > 0 && s.left < 0) dry += time;
    }
    context.currentTime += seconds;
    for (const s of live) if (s.until <= context.currentTime) {
      live.delete(s);
      s.onended?.();
    }
  };
  return { context, live, pass, played: () => played, dry: () => dry, reports: new Reports(context as unknown as BaseAudioContext, {} as AudioNode) };
}

test('the sounds of the fireworks are worked out in between, and one that is not ready is skipped', async () => {
  const { reports, live, pass } = ears();
  const all = () => reports.step([{ kind: 'bang', x: 0, power: 1 }, { kind: 'light', x: 0, power: 1 }], [{ id: 1, kind: 'fuse', x: 0, level: 1 }], x => x);
  all();
  assert.equal(live.size, 0);
  // The page gets its turn while they are made.
  let turns = 0, done = false;
  void reports.ready.then(() => { done = true; });
  while (!done) {
    turns++;
    await new Promise(next => setTimeout(next));
  }
  assert.ok(turns > 3, `${turns}`);
  all();
  assert.equal(live.size, 3);
  pass(9);
  // The next pile finds them ready.
  const again = ears();
  await again.reports.ready;
  again.reports.step([{ kind: 'bang', x: 0, power: 1 }], [], x => x);
  assert.equal(again.live.size, 1);
});

test('a thread of its own works the sounds out, and the page does it where that thread fails', async () => {
  const asked: string[] = [], bang = [{ kind: 'bang', x: 0, power: 1 }] as const;
  let open = 0;
  class Worker {
    onmessage?: (e: { data: unknown }) => void;
    onerror?: () => void;
    constructor() { open++; }
    postMessage(what: Parameters<typeof clip>) {
      setTimeout(() => {
        asked.push(what.join(' '));
        if (what[2] === 6000 && asked.length > 3) this.onerror?.();
        else this.onmessage?.({ data: clip(...what) });
      });
    }
    terminate() { open--; }
  }
  Object.assign(globalThis, { Worker, __CLIPS__: '' });
  try {
    for (const rate of [7000, 6000]) {
      asked.length = 0;
      const { reports, live } = ears(rate);
      await reports.ready;
      const all = 2 + SOUNDS.reduce((sum, name) => sum + versions(name), 0);
      assert.equal(asked.length, rate === 7000 ? all : 4);
      assert.equal(open, 0, 'the thread ends with its work');
      reports.step(bang, [], x => x);
      assert.equal(live.size, 1);
    }
  } finally { Reflect.deleteProperty(globalThis, 'Worker'); }
});

test('a storm of fireworks keeps a bounded number of voices and leaves none behind', async () => {
  const { reports, live, pass } = ears();
  await reports.ready;
  let most = 0;
  for (let i = 0; i < 600; i++) {
    const cues = i % 3 ? [] : (['bang', 'snap', 'burst', 'launch', 'crackle', 'land'] as const).map(kind => ({ kind, x: 0, power: 1 }));
    const hums = Array.from({ length: 20 }, (_, id) => ({ id, kind: 'fuse' as const, x: 0, level: 1 }));
    reports.step(cues, hums, x => x);
    most = Math.max(most, live.size);
    pass(1 / 60);
  }
  assert.ok(most > 10 && most < 48, `${most} voices`);
  for (let i = 0; i < 300; i++) {
    reports.step([], [], x => x);
    pass(1 / 60);
  }
  assert.equal(live.size, 0);
});

test('after a dense moment the next shots are heard, and a soft one never cuts off a fresh loud one', async () => {
  const { reports, live, pass, played } = ears();
  await reports.ready;
  const hear = (...cues: Cue[]) => {
    const before = played();
    reports.step(cues, [], x => x);
    return played() - before;
  };
  assert.ok(hear(...Array.from({ length: 40 }, () => ({ kind: 'burst' as const, x: 0, power: 1, size: 1 }))) < 40);
  pass(0.08);
  assert.equal(hear({ kind: 'rise', x: 0, power: 1 }), 0);
  // Their tails still ring, too soft to matter.
  pass(1);
  assert.ok(live.size > 20);
  for (const kind of ['rise', 'loft', 'launch', 'burst', 'light', 'crackle'] as const) assert.equal(hear({ kind, x: 0, power: 0.8 }), 1, kind);
  assert.equal(hear({ kind: 'land', x: 0, power: 1 }), 0, 'a landing waits for a free place');
});

test('a sound that starts is heard, however many follow at once', async () => {
  const { reports, live, pass } = ears();
  await reports.ready;
  const all = new Set(live);
  for (let i = 0; i < 240; i++) {
    // The soft ones come first, the loud ones after them want their place.
    reports.step(i % 3 ? [] : [0.35, 0.7, 1].flatMap(power => Array.from({ length: 6 }, (): Cue => ({ kind: i % 2 ? 'launch' : 'burst', x: 0, power, size: power }))), [], x => x);
    for (const s of live) all.add(s);
    pass(1 / 60);
  }
  // The last 0.06 s of one that makes way is its fade.
  const least = Math.min(...[...all].map(s => s.until - s.at)) - 0.06;
  assert.ok(all.size > 60 && least > 0.05, `one of ${all.size} fades after ${least} s`);
});

test('a heavy firework lands lower than a light one, and many landings leave room for the rest', async () => {
  const { reports, live, pass } = ears();
  await reports.ready;
  const rates = [0.33, 1].map(size => {
    reports.step([{ kind: 'land', x: 0, power: 1, size }], [], x => x);
    const [{ playbackRate }] = live;
    pass(2);
    return playbackRate.value;
  });
  assert.ok(rates[0] > 1.3 * rates[1], `${rates}`);
  reports.step(Array.from({ length: 40 }, () => ({ kind: 'land', x: 0, power: 1, size: 1 })), [], x => x);
  const landed = live.size;
  reports.step(Array.from({ length: 4 }, () => ({ kind: 'launch', x: 0, power: 0.6 })), [], x => x);
  assert.equal(live.size, landed + 4);
});

test('a big cracker sounds heavier, louder and longer than any small one', async () => {
  // How much of it is deep, and what is left after a quarter of a second.
  const weigh = (name: 'bang' | 'boom') => Array.from({ length: versions(name) }, (_, v) => {
    const shot = clip(name, v, 22050);
    let low = 0, deep = 0, late = 0;
    shot.forEach((x, i) => {
      low += (x - low) * 0.05;
      deep += low * low;
      if (i > 0.25 * 22050) late += x * x;
    });
    return { deep, late };
  });
  const [small, big] = [weigh('bang'), weigh('boom')];
  for (const key of ['deep', 'late'] as const) {
    const [least, most] = [Math.min(...big.map(b => b[key])), Math.max(...small.map(b => b[key]))];
    assert.ok(least > 1.1 * most, `${key}: ${least} against ${most}`);
  }
  const { reports, live, pass } = ears(8100);
  await reports.ready;
  const loud = (['bang', 'boom'] as const).map(kind => {
    reports.step([{ kind, x: 0, power: 1 }], [], x => x);
    const [{ to }] = live;
    pass(4);
    return to!.gain.value;
  });
  assert.ok(loud[1] > 1.2 * loud[0], `${loud}`);
});

test('a cracker in the open cracks, one between the logs thuds, and no two in a row are the same', async () => {
  // The versions run from sharp to heavy.
  const heavy = Array.from({ length: versions('bang') }, (_, v) => {
    let low = 0, sum = 0, all = 0;
    for (const x of clip('bang', v, 22050).subarray(0, 3300)) {
      low += (x - low) * 0.08;
      sum += low * low;
      all += x * x;
    }
    return sum / all;
  });
  const half = heavy.length >> 1, mean = (all: number[]) => all.reduce((a, b) => a + b, 0) / all.length;
  assert.ok(mean(heavy.slice(-half)) > 1.5 * mean(heavy.slice(0, half)), `${heavy}`);
  // One that ends right after its crack sounds like a stick on wood, a little later like a box.
  for (let v = 0; v < versions('bang'); v++) {
    const shot = clip('bang', v, 22050), rms = (from: number, to: number) => {
      const part = shot.subarray(from * 22050, to * 22050);
      return Math.sqrt(part.reduce((sum, x) => sum + x * x, 0) / part.length);
    };
    assert.ok(rms(0.06, 0.2) > 0.325 * rms(0, 0.02), `version ${v} stops short`);
  }
  const { reports, live, pass } = ears(8100);
  await reports.ready;
  const [open, between, shut] = [0, 0.5, 1].map(shut => Array.from({ length: 60 }, () => {
    reports.step([{ kind: 'bang', x: 0, power: 1, shut }], [], x => x);
    const [{ buffer, to }] = live;
    pass(2);
    assert.ok(to!.gain.value > 0.6, 'every one keeps its punch');
    return buffer!.made;
  }));
  assert.ok(Math.max(...open) < Math.min(...shut));
  assert.equal(new Set([...open, ...between, ...shut]).size, versions('bang'), 'each version has its place');
  const finales = Array.from({ length: 60 }, () => {
    reports.step([{ kind: 'snap', x: 0, power: 1, size: 1 }], [], x => x);
    const [{ buffer }] = live;
    pass(2);
    return buffer!.made;
  });
  assert.ok(Math.max(...finales) < Math.max(...shut), 'the deepest thud belongs to a buried cracker');
  for (const all of [open, between, shut]) {
    assert.ok(new Set(all).size > 2);
    for (let i = 1; i < all.length; i++) assert.notEqual(all[i], all[i - 1]);
  }
});

test('of many feathers at once a few lead on both sides and the rest stay behind', async () => {
  const { reports, live, pass } = ears();
  await reports.ready;
  const throws = (...xs: number[]) => {
    const before = new Set(live);
    reports.step(xs.map(x => ({ kind: 'rush', x, power: 1, size: 0.5 })), [], x => x);
    return [...live].filter(s => !before.has(s)).map(s => s.to!.gain.value);
  };
  const tail = throws(-0.4, -0.3, -0.2, -0.1, 0.1, 0.2, 0.3, 0.4), most = Math.max(...tail);
  assert.equal(tail.length, 8, 'each one is heard');
  assert.equal(tail.filter(level => level > 0.9 * most).length, 2);
  assert.equal(tail.filter(level => level < 0.4 * most).length, 6);
  // Jitter can bring consecutive shots in the return sweep as close as 100 ms.
  for (const x of [-0.4, -0.2, 0.2, 0.4]) {
    pass(0.1);
    assert.ok(throws(x)[0] > 0.9 * most);
  }
});

test('a Peacock rush leaves the last voices for loud reports', async () => {
  const { reports, played } = ears();
  await reports.ready;
  reports.step(Array.from({ length: 40 }, () => ({ kind: 'snap', x: 0, power: 0.4 })), [], x => x);
  const full = played();
  assert.ok(full > 0 && full < 40);
  reports.step([{ kind: 'rush', x: 0, power: 1 }], [], x => x);
  assert.equal(played(), full);
  reports.step([{ kind: 'bang', x: 0, power: 1 }], [], x => x);
  assert.equal(played(), full + 1);
});

test('a steady sound that speeds up never runs out of its clip', async () => {
  for (const kind of ['spin', 'fountain'] as const) {
    const { reports, pass, dry, played } = ears();
    await reports.ready;
    // Every turn winds up from a standstill, as a spinner does, to faster than any piece asks for.
    for (let turn = 0; turn < 60; turn++) {
      for (let i = 0; i < 120; i++) {
        reports.step([], [{ id: turn, kind, x: 0, level: 1, pitch: 0.2 + i / 40 }], x => x);
        pass(1 / 60);
      }
    }
    assert.ok(played() > 60);
    assert.equal(dry(), 0, `${kind}: silent for ${dry()} s`);
  }
});

test('a mute, a pause or a new fire ends the fireworks at once', async () => {
  const { reports, live, pass } = ears();
  await reports.ready;
  reports.step([{ kind: 'bang', x: 0, power: 1 }], [{ id: 1, kind: 'fountain', x: 0, level: 1 }], x => x);
  assert.equal(live.size, 2);
  reports.stop();
  pass(0.1);
  assert.equal(live.size, 0);
  // The fountain takes up again if it still burns after the pause.
  reports.step([], [{ id: 1, kind: 'fountain', x: 0, level: 1 }], x => x);
  assert.equal(live.size, 1);
});
