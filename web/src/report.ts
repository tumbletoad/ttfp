// The sound of the fireworks. Each clip is worked out in code from the physics of a small blast in a
// brick opening, in several versions, so the page stays one small file and no two shots sound alike.

import type { Cue, Hum } from './fireworks';

export type Clip = Float32Array<ArrayBuffer>;
type Random = () => number;

const TAU = 2 * Math.PI;
const { exp, sin, min, max, tanh, round, abs, sqrt } = Math;

/** Even noise from -1 to 1 with a seed of its own. */
function noise(seed: number): Random {
  let s = (Math.imul(seed, 0x9e3779b1) ^ 0x5bf03635) | 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 0x80000000 - 1;
  };
}

/** A two-pole filter whose cutoff can move with every sample. */
class Filter {
  low = 0;
  band = 0;
  high = 0;
  private g = 0;
  private d = 0;
  private k = 1;
  private x1 = 0;
  private x2 = 0;

  constructor(private readonly rate: number, cutoff: number, q = 0.7) { this.set(cutoff, q); }

  set(cutoff: number, q = 0.7): this {
    this.g = Math.tan(Math.PI * min(cutoff, 0.45 * this.rate) / this.rate);
    this.k = 1 / q;
    this.d = 1 / (1 + this.g * (this.g + this.k));
    return this;
  }

  step(x: number): this {
    const v3 = x - this.x2, v1 = this.d * (this.x1 + this.g * v3), v2 = this.x2 + this.g * v1;
    this.x1 = 2 * v1 - this.x1;
    this.x2 = 2 * v2 - this.x2;
    this.low = v2;
    this.band = v1;
    this.high = x - this.k * v1 - v2;
    return this;
  }
}

/** Brings the peak to `peak`, gives the end a fade and leaves the attack alone. */
function finish(out: Clip, rate: number, peak: number, fade = 0.02): Clip {
  let most = 1e-9;
  for (const v of out) most = max(most, abs(v));
  const n = round(fade * rate), k = peak / most;
  for (let i = 0; i < out.length; i++) out[i] *= k * min(1, (out.length - i) / n);
  return out;
}

/** What the brick around the fire sends back in the first milliseconds. */
function echo(out: Clip, rate: number, rand: Random, strength: number): void {
  const dry = out.slice();
  for (const [ms, gain] of [[1.6, -0.42], [2.9, 0.34], [4.7, -0.3], [7.8, 0.24], [11.9, -0.18], [18.5, 0.12]]) {
    const at = round(ms * (1 + 0.14 * rand()) * rate / 1000), soft = new Filter(rate, 5200 - 170 * ms);
    for (let i = at; i < out.length; i++) out[i] += strength * gain * soft.step(dry[i - at]).low;
  }
}

/** A blast: the pressure wave, the tear of the paper, the body of air and a low thump under it. `size` 1 is a firecracker. */
function bang(rate: number, seed: number, size: number, length: number, bright: number): Clip {
  const out = new Float32Array(round(length * rate)), rand = noise(seed);
  const sharp = new Filter(rate, 1700), body = new Filter(rate, 900, 0.8), box = new Filter(rate, 245 / size ** 0.4, 2.6), tail = new Filter(rate, 2600);
  const wave = 0.0007 * size ** 0.5, low = 62 / size ** 0.35;
  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / rate, n = rand();
    phase += TAU * (low + 105 * exp(-t / (0.022 * size))) / rate;
    const press = (1 - t / wave) * exp(-1.1 * t / wave);
    const crack = sharp.step(n).high * exp(-t / (0.0052 * size)) * bright;
    body.set(480 + 1900 * exp(-t / 0.02), 0.8);
    const air = body.step(rand()).band * (1 - exp(-t / 0.0004)) * exp(-t / (0.034 * size));
    const boxy = box.step(n * exp(-t / 0.016)).band;
    const thump = sin(phase) * (1 - exp(-t / 0.0012)) * exp(-t / (0.034 * size));
    if (!(i & 15)) tail.set(420 + 2900 * exp(-t / 0.08));
    const rumble = tail.step(rand()).low * (1 - exp(-t / 0.006)) * exp(-t / (0.13 * size));
    out[i] = 2.2 * press + 1.5 * crack + 3.4 * air + 2.6 * boxy + 0.55 * thump + 0.75 * rumble;
  }
  echo(out, rate, rand, 0.8);
  const warm = new Filter(rate, 9500 * min(1.1, 0.75 + 0.25 * bright), 0.6);
  for (let i = 0; i < out.length; i++) out[i] = warm.step(tanh(0.85 * out[i])).low;
  return finish(out, rate, 0.95, 0.08);
}

/** Many tiny snaps, thick at first and thinning out, as when a whole flower of stars goes off. */
function crackle(rate: number, seed: number): Clip {
  const out = new Float32Array(round(1.35 * rate)), rand = noise(seed);
  for (let k = 0; k < 62; k++) {
    const u = 0.5 + 0.5 * rand(), at = 0.02 + 1.2 * u ** 1.25, loud = 0.25 + 0.75 * abs(rand()) ** 2.2;
    const decay = 0.0011 + 0.0022 * abs(rand()), tone = new Filter(rate, 2300 + 2600 * abs(rand()), 1.1);
    const first = round(at * rate), n = min(out.length - first, round(0.022 * rate));
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      const v = tone.step(rand() * exp(-t / decay));
      out[first + i] += loud * (v.band + 0.35 * v.low + (i < 3 ? 0.5 - 0.3 * i : 0));
    }
  }
  echo(out, rate, rand, 0.5);
  return finish(out, rate, 0.8, 0.05);
}

/** A dull puff as a shot leaves its tube. */
function launch(rate: number, seed: number): Clip {
  const out = new Float32Array(round(0.42 * rate)), rand = noise(seed), puff = new Filter(rate, 700, 1.1), hiss = new Filter(rate, 2300);
  const pitch = 1 + 0.12 * rand();
  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / rate, n = rand();
    phase += TAU * pitch * (62 + 150 * exp(-t / 0.024)) / rate;
    puff.set(320 + 900 * exp(-t / 0.03), 1.1);
    out[i] = 1.1 * sin(phase) * (1 - exp(-t / 0.0016)) * exp(-t / 0.05) + 1.5 * puff.step(n).band * (1 - exp(-t / 0.002)) * exp(-t / 0.04)
      + 0.16 * hiss.step(rand()).high * (1 - exp(-t / 0.004)) * exp(-t / 0.09);
  }
  echo(out, rate, rand, 0.6);
  return finish(out, rate, 0.85, 0.05);
}

/** A rocket tears away. Its rush climbs in pitch as it gathers speed. */
function rise(rate: number, seed: number): Clip {
  const out = new Float32Array(round(0.95 * rate)), rand = noise(seed), rush = new Filter(rate, 800, 1.2), low = new Filter(rate, 420), top = new Filter(rate, 3200);
  let spit = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / rate, n = rand();
    if (!(i & 7)) rush.set(620 + 2100 * min(1, t / 0.62) ** 1.4, 1.2);
    if (rand() > 1 - 220 / rate) spit = max(spit, 0.4 + 0.6 * abs(rand()));
    spit *= exp(-1 / (0.0045 * rate));
    const amp = (1 - exp(-t / 0.035)) * (1 - 0.55 * min(1, t / 0.85));
    out[i] = amp * (rush.step(n).band * (0.75 + 0.6 * spit) + 0.7 * low.step(rand()).low * exp(-t / 0.2) + 0.22 * top.step(rand()).high * (0.4 + spit));
  }
  return finish(out, rate, 0.8, 0.22);
}

/** The steady sounds hold no pattern a loop could give away. Each is played in random stretches. */
function hiss(rate: number, seed: number, kind: Hum['kind']): Clip {
  const out = new Float32Array(round(2.6 * rate)), rand = noise(seed);
  const [middle, q, pops, decay, floor, top] = kind === 'fuse' ? [3300, 0.8, 150, 0.0034, 0.34, 0.3] : kind === 'fountain' ? [1300, 0.6, 95, 0.005, 0.72, 0.1] : [1250, 0.9, 40, 0.005, 0.5, 0.12];
  const band = new Filter(rate, middle, q), high = new Filter(rate, 3600), slow = new Filter(rate, 6), deep = new Filter(rate, 240);
  let spit = 0, phase = 0;
  for (let i = 0; i < out.length; i++) {
    const n = rand(), t = i / rate, sway = 1 + 14 * slow.step(rand()).low;
    // Grains catch one by one, so the hiss is really a dense rattle.
    if (0.5 + 0.5 * rand() < pops / rate) spit += 0.25 + 1.6 * abs(rand()) ** 3;
    spit *= exp(-1 / (decay * rate));
    let v = (band.step(n).band + top * high.step(n).high) * max(0.2, sway) * (floor + spit);
    if (kind === 'fountain') v += 1.3 * deep.step(rand()).low * max(0.2, sway);
    if (kind === 'spin') {
      // Two jets pass fifteen times a second. The hum under them wavers with the wobble.
      const pass = 0.35 + 0.65 * sin(Math.PI * 15 * t) ** 2;
      phase += TAU * 205 * (1 + 0.05 * sin(TAU * 7.5 * t) + 0.02 * sway) / rate;
      v = pass * (1.5 * v + 0.3 * (sin(phase) + 0.55 * sin(2 * phase + 0.4) + 0.4 * sin(3 * phase) + 0.2 * sin(5 * phase)));
    }
    out[i] = v;
  }
  return finish(out, rate, 0.8, 0.02);
}

/** A cardboard tube lands on wood or coals. */
function tick(rate: number, seed: number): Clip {
  const out = new Float32Array(round(0.09 * rate)), rand = noise(seed), dull = new Filter(rate, 1900);
  const tones = [310, 760, 1420].map(f => f * (1 + 0.16 * rand()));
  for (let i = 0; i < out.length; i++) {
    const t = i / rate;
    out[i] = dull.step(rand() * exp(-t / 0.003)).low * 1.3 + tones.reduce((sum, f, k) => sum + sin(TAU * f * t) * exp(-t / (0.016 / (1 + 0.7 * k))) / (1.4 + k), 0);
  }
  return finish(out, rate, 0.7, 0.02);
}

/** A fuse catches, or water ends it. */
function spit(rate: number, seed: number, wet: boolean): Clip {
  const out = new Float32Array(round((wet ? 0.5 : 0.3) * rate)), rand = noise(seed), band = new Filter(rate, 3000, 0.8);
  for (let i = 0; i < out.length; i++) {
    const t = i / rate;
    band.set(wet ? 1400 + 3600 * exp(-t / 0.1) : 2200 + 2600 * min(1, t / 0.1), 0.8);
    out[i] = band.step(rand()).band * (1 - exp(-t / (wet ? 0.004 : 0.018))) * exp(-t / (wet ? 0.12 : 0.075));
  }
  return finish(out, rate, 0.7, 0.05);
}

/** How a small room answers, for each ear. */
function room(rate: number): [Clip, Clip] {
  return [11, 12].map((seed): Clip => {
    const out = new Float32Array(round(0.62 * rate)), rand = noise(seed), soft = new Filter(rate, 4000);
    for (const [ms, gain] of [[13, 0.6], [21, -0.45], [29, 0.4], [38, -0.3], [52, 0.22]]) out[round(ms * (1 + 0.2 * rand()) * rate / 1000)] = gain;
    for (let i = 0; i < out.length; i++) {
      const t = i / rate;
      if (!(i & 31)) soft.set(700 + 3800 * exp(-t / 0.09));
      out[i] = soft.step(out[i] + 0.16 * rand() * (1 - exp(-t / 0.012)) * exp(-t / 0.115)).low;
    }
    return finish(out, rate, 1, 0.1);
  }) as [Clip, Clip];
}

const MAKERS = {
  bang: [4, (r: number, s: number) => bang(r, 100 + s, 1 + 0.07 * s, 0.75, 1)],
  snap: [6, (r: number, s: number) => bang(r, 200 + s, 0.3 + 0.045 * s, 0.24, 1.15)],
  burst: [4, (r: number, s: number) => bang(r, 300 + s, 1.35 + 0.12 * s, 0.95, 0.42)],
  crackle: [3, (r: number, s: number) => crackle(r, 400 + s)],
  launch: [3, (r: number, s: number) => launch(r, 500 + s)],
  rise: [2, (r: number, s: number) => rise(r, 600 + s)],
  land: [3, (r: number, s: number) => tick(r, 700 + s)],
  light: [2, (r: number, s: number) => spit(r, 800 + s, false)],
  out: [2, (r: number, s: number) => spit(r, 850 + s, true)],
  fuse: [1, (r: number, s: number) => hiss(r, 900 + s, 'fuse')],
  fountain: [1, (r: number, s: number) => hiss(r, 910 + s, 'fountain')],
  spin: [1, (r: number, s: number) => hiss(r, 920 + s, 'spin')],
} as const satisfies Record<Cue['kind'] | Hum['kind'], readonly [number, (rate: number, version: number) => Clip]>;
export type Sound = keyof typeof MAKERS;
export const SOUNDS = Object.keys(MAKERS) as Sound[];

/** One version of a sound at a sample rate. */
export const clip = (name: Sound, version: number, rate: number): Clip => MAKERS[name][1](rate, version);
export const versions = (name: Sound): number => MAKERS[name][0];

/** Loudness beside the fire, and how much of it the room returns. */
const LEVELS: Record<Sound, [level: number, room: number]> = {
  bang: [1.15, 0.5], snap: [0.68, 0.32], burst: [0.66, 0.6], crackle: [0.36, 0.45], launch: [0.4, 0.35], rise: [0.24, 0.35],
  land: [0.17, 0.12], light: [0.24, 0.1], out: [0.16, 0.15], fuse: [0.3, 0.08], fountain: [0.33, 0.2], spin: [0.22, 0.2],
};
/** Voices at once: single sounds, then steady ones. A loud one can still go over the first by a few. */
const MOST = 18, LOUD = 26, HUMS = 6;

interface Voice { level: GainNode; place: StereoPannerNode; sources: Set<AudioBufferSourceNode>; next: number; volume: number }

/** Clips outlast a relight or a muted spell. */
const kits = new Map<number, Partial<Record<Sound, AudioBuffer[]>>>();
let making = false;

const random = (lo: number, hi: number) => lo + Math.random() * (hi - lo);

/** The fireworks of one live pile, beside its own sounds. */
export class Reports {
  private readonly dry: GainNode;
  private readonly wet: GainNode;
  private readonly end: WaveShaperNode;
  private readonly playing = new Set<AudioBufferSourceNode>();
  private readonly voices = new Map<number, Voice>();
  private readonly last: Partial<Record<Sound, number>> = {};
  private readonly kit: Partial<Record<Sound, AudioBuffer[]>>;

  constructor(private readonly context: BaseAudioContext, out: AudioNode) {
    const rate = context.sampleRate;
    let kit = kits.get(rate);
    if (!kit) kits.set(rate, kit = {});
    this.kit = kit;
    this.dry = context.createGain();
    this.wet = context.createGain();
    // Stacked blasts press against a ceiling of their own instead of clipping or pushing the fire away.
    const press = context.createDynamicsCompressor();
    press.threshold.value = -9;
    press.knee.value = 8;
    press.ratio.value = 6;
    press.attack.value = 0.0015;
    press.release.value = 0.11;
    this.end = context.createWaveShaper();
    this.end.curve = Float32Array.from({ length: 1025 }, (_, i) => 0.72 * tanh(1.35 * (i / 512 - 1)) / tanh(1.35));
    const convolver = context.createConvolver(), answer = room(rate);
    const buffer = context.createBuffer(2, answer[0].length, rate);
    answer.forEach((side, i) => buffer.copyToChannel(side, i));
    convolver.buffer = buffer;
    this.wet.connect(convolver).connect(press);
    this.dry.connect(press).connect(this.end).connect(out);
    void this.prepare();
  }

  /** Works out the clips a few milliseconds at a time, before the first one is due. */
  private async prepare(): Promise<void> {
    if (making) return;
    making = true;
    for (const name of SOUNDS) for (let v = 0; v < versions(name); v++) {
      if (this.kit[name]?.[v]) continue;
      await new Promise(done => setTimeout(done));
      this.take(name, v);
    }
    making = false;
  }

  private take(name: Sound, version: number): AudioBuffer {
    const made = this.kit[name] ??= [];
    if (made[version]) return made[version];
    const samples = clip(name, version, this.context.sampleRate);
    const buffer = this.context.createBuffer(1, samples.length, this.context.sampleRate);
    buffer.copyToChannel(samples, 0);
    return made[version] = buffer;
  }

  private source(buffer: AudioBuffer, rate: number): AudioBufferSourceNode {
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = rate;
    this.playing.add(source);
    return source;
  }

  private shot(name: Sound, pan: number, power: number, rate = 1, wait = 0): void {
    const [level, share] = LEVELS[name], volume = level * power;
    if (volume < 0.004 || this.playing.size >= (volume > 0.3 ? LOUD : MOST)) return;
    // Never the same version twice in a row.
    const all = versions(name), before = this.last[name];
    let version = Math.floor(random(0, before === undefined || all < 2 ? all : all - 1));
    if (before !== undefined && all > 1 && version >= before) version++;
    this.last[name] = version;
    const source = this.source(this.take(name, version), rate * random(0.93, 1.08));
    const gain = this.context.createGain(), place = this.context.createStereoPanner(), send = this.context.createGain();
    gain.gain.value = volume;
    send.gain.value = share;
    place.pan.value = pan;
    source.connect(gain).connect(place).connect(this.dry);
    place.connect(send).connect(this.wet);
    source.onended = () => {
      this.playing.delete(source);
      for (const node of [source, gain, place, send]) node.disconnect();
    };
    source.start(this.context.currentTime + wait);
  }

  /** One step of the show. `pan` places a point of the hearth between the speakers. */
  step(cues: readonly Cue[], hums: readonly Hum[], pan: (x: number) => number): void {
    let same = 0;
    for (const { kind, x, power, size = 0 } of cues) {
      // Two shells that open in one step still arrive one after the other.
      const wait = (same++) * random(0.002, 0.011);
      if (kind === 'burst') this.shot(kind, pan(x), power, 1.12 - 0.3 * size, wait);
      else if (kind === 'snap') this.shot(size ? 'bang' : kind, pan(x), size ? 0.8 : power, size ? 1.12 : random(0.86, 1.2), wait);
      else this.shot(kind, pan(x), power, 1, wait);
    }
    const now = this.context.currentTime;
    const loud = [...hums].sort((a, b) => b.level - a.level).slice(0, HUMS);
    // Past the limit the ones that sound stand in for the rest.
    const all = hums.reduce((sum, h) => sum + h.level ** 2, 0), heard = loud.reduce((sum, h) => sum + h.level ** 2, 0);
    const crowd = heard ? sqrt(all / heard) / (1 + 0.16 * (loud.length - 1)) : 1;
    for (const [id, { level, sources }] of this.voices) if (!loud.some(h => h.id === id)) {
      level.gain.setTargetAtTime(0, now, 0.018);
      for (const s of sources) s.stop(now + 0.12);
      this.voices.delete(id);
    }
    for (const hum of loud) this.hum(hum, pan(hum.x), crowd, now);
  }

  /** Overlapping random stretches of a steady sound that follow a piece. */
  private hum({ id, kind, level, pitch }: Hum, pan: number, crowd: number, now: number): void {
    const [loudness, share] = LEVELS[kind], volume = loudness * level * crowd;
    let voice = this.voices.get(id);
    if (!voice) {
      if (volume < 0.002) return;
      const gain = this.context.createGain(), place = this.context.createStereoPanner(), send = this.context.createGain();
      gain.gain.value = 0;
      send.gain.value = share;
      place.pan.value = pan;
      gain.connect(place).connect(this.dry);
      place.connect(send).connect(this.wet);
      this.voices.set(id, voice = { level: gain, place, sources: new Set(), next: now, volume: 0 });
    }
    if (abs(volume - voice.volume) > 0.004) {
      voice.level.gain.setTargetAtTime(volume, now, 0.03);
      voice.volume = volume;
    }
    voice.place.pan.setTargetAtTime(pan, now, 0.05);
    // A spinner winds up from a low growl, and its hum follows the turns in the picture.
    const tone = pitch === undefined ? undefined : min(1.4, 0.35 + 0.75 * pitch);
    if (tone) for (const s of voice.sources) s.playbackRate.setTargetAtTime(tone, now, 0.04);
    if (voice.next > now + 0.1) return;
    const buffer = this.take(kind, 0), fade = 0.09, span = random(0.7, 1.5);
    const rate = tone ?? random(0.9, 1.12);
    const at = max(now, voice.next), source = this.source(buffer, rate), shape = this.context.createGain();
    shape.gain.setValueAtTime(0, at);
    shape.gain.linearRampToValueAtTime(1, at + fade);
    shape.gain.setValueAtTime(1, at + span - fade);
    shape.gain.linearRampToValueAtTime(0, at + span);
    const { sources, level: out } = voice;
    sources.add(source);
    source.connect(shape).connect(out);
    source.onended = () => {
      this.playing.delete(source);
      sources.delete(source);
      source.disconnect();
      shape.disconnect();
    };
    source.start(at, random(0, buffer.duration - span * rate - 0.05));
    source.stop(at + span);
    voice.next = at + span - fade;
  }

  /** Everything ends with the pile, a mute or a pause. */
  stop(): void {
    const at = this.context.currentTime + 0.045;
    for (const source of this.playing) source.stop(at);
    this.voices.clear();
  }
}
