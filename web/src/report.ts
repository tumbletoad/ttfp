// The sound of the fireworks. Each clip is worked out in code from the physics of a small blast in a
// brick opening, in several versions, so the page stays one small file and no two shots sound alike.

import type { Cue, Hum } from './fireworks';

export type Clip = Float32Array<ArrayBuffer>;
type Random = () => number;
/** Work that can rest at every `yield`, so a slow phone still draws in between. */
type Slices<T> = Generator<undefined, T, undefined>;

const TAU = 2 * Math.PI;
const { exp, sin, min, max, tanh, round, abs, sqrt } = Math;
/** Samples between two chances to rest, less one. */
const REST = 1023;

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

/** Rough brick returns a sound many times at uneven moments, so no two of them line up into a ring. */
function* scatter(out: Clip, rate: number, rand: Random, strength: number, first = 1.8, last = 42, taps = 20): Slices<void> {
  const dry = out.slice(0, round(0.05 * rate));
  for (let k = 0; k < taps; k++) {
    const ms = first * (last / first) ** ((k + 0.5 + 0.5 * rand()) / taps), fall = (first / ms) ** 0.55;
    const at = round(ms * rate / 1000), soft = new Filter(rate, 900 + 7000 * fall, 0.5), gain = 0.42 * strength * fall * (rand() < 0 ? -1 : 1);
    for (let i = 0, n = min(dry.length, out.length - at); i < n; i++) out[at + i] += gain * soft.step(dry[i]).low;
    yield;
  }
}

interface Blast {
  /** 1 is a firecracker. */
  size: number;
  length: number;
  /** The share of the tearing paper, of the air that rushes in behind it and of the deep push. */
  rip: number;
  air: number;
  deep: number;
  /** How far the top is dulled by distance, hertz, and how long the start takes, seconds. */
  top: number;
  attack: number;
  /** From a crisp crack at 0 to one at 1 that carries most of its weight low. */
  warm: number;
  /** How open the space around it sounds, and for how many seconds it goes on. */
  open: number;
  tail: number;
}

/** A blast: a pressure edge, paper that tears in a few uneven rips, a broad rush of air, and the hearth and the room throwing
 *  it back in soft waves that open out behind it. All of it is noise. Nothing in it rings. */
function* bang(rate: number, seed: number, { size, length, rip, air, deep, top, attack, warm, open, tail }: Blast): Slices<Clip> {
  const out = new Float32Array(round(length * rate)), rand = noise(seed), any = () => abs(rand());
  const rips = Array.from({ length: 5 + Math.floor(4 * any()) }, (_, k) => ({
    at: k && 0.016 * size ** 0.6 * any() ** 1.3, loud: k ? 0.2 + 0.65 * any() : 1, fades: (0.0009 + 0.0024 * any()) * size ** 0.4,
  }));
  // Each wall and corner answers a little later and softer. They overlap, so no single echo stands out.
  const waves = Array.from({ length: 7 }, (_, k) => {
    const at = (0.011 + 0.0125 * k * (1 + 0.05 * k)) * (1 + 0.3 * rand()) * size ** 0.3;
    return { at, loud: open * (0.55 + 0.45 * any()) * 0.86 ** k, rises: 0.0025 + 0.05 * at, fades: 0.016 + 0.32 * at };
  });
  const wave = 0.00026 * size ** 0.6 * (1 + 0.25 * rand()), slow = size ** 0.5 * (1 + 0.2 * rand());
  const edge = new Filter(rate, 1500, 0.5), rush = new Filter(rate, 9000, 0.5), low = new Filter(rate, 190, 0.5), back = new Filter(rate, 7000, 0.5), sway = new Filter(rate, 18);
  const heavy = new Filter(rate, 420, 0.5), middle = new Filter(rate, 1500, 0.5), rest = 1 - 0.58 * warm;
  let blow = 0, push = 0, answer = 0, murmur = 0;
  for (let i = 0; i < out.length; i++) {
    if (!(i & REST)) yield;
    const t = i / rate, swell = sway.step(rand()).low;
    if (!(i & 7)) {
      rush.set(1500 + 9500 * exp(-t / (0.045 * slow)), 0.5);
      back.set(900 + 6800 * exp(-t / (1.1 * tail)), 0.5);
      blow = 1.7 * air * (0.62 * exp(-t / (0.011 * slow)) + 0.38 * exp(-t / (0.05 * slow)));
      push = deep * exp(-t / (0.06 * slow));
      murmur = 0.34 * open * (1 - exp(-t / 0.03)) * exp(-t / tail);
      answer = 0;
      for (const w of waves) if (t > w.at) answer += w.loud * (1 - exp((w.at - t) / w.rises)) * exp((w.at - t) / w.fades);
    }
    const start = t < 12 * attack ? 1 - exp(-t / attack) : 1;
    const all = start * blow * rush.step(rand()).low + (answer + murmur * max(0.3, 1 + 8 * swell)) * back.step(rand()).low;
    let v = rest * all + start * push * low.step(rand()).low;
    if (warm) v += warm * (1.5 * heavy.step(all).low + 0.9 * middle.step(all).low);
    if (t < 0.06) {
      let tear = 0;
      for (const r of rips) if (t >= r.at) tear += r.loud * exp((r.at - t) / r.fades);
      const paper = edge.step(rand());
      v += rip * tear * (paper.high + 0.5 * paper.band);
      if (t < 6 * wave) v += 1.5 * rip * (1 - t / wave) * exp(-1.2 * t / wave);
    }
    out[i] = v;
  }
  const dull = new Filter(rate, top, 0.55);
  for (let i = 0; i < out.length; i++) {
    if (!(i & REST)) yield;
    out[i] = dull.step(tanh(1.5 * out[i])).low;
  }
  return finish(out, rate, 0.95, 0.2);
}

/** Many tiny snaps, thick at first and thinning out, as when a whole flower of stars goes off. */
function* crackle(rate: number, seed: number): Slices<Clip> {
  const out = new Float32Array(round(1.35 * rate)), rand = noise(seed);
  for (let k = 0; k < 62; k++) {
    if (!(k & 3)) yield;
    const u = 0.5 + 0.5 * rand(), at = 0.02 + 1.2 * u ** 1.25, loud = 0.25 + 0.75 * abs(rand()) ** 2.2;
    const decay = 0.0011 + 0.0022 * abs(rand()), tone = new Filter(rate, 2300 + 2600 * abs(rand()), 1.1);
    const first = round(at * rate), n = min(out.length - first, round(0.022 * rate));
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      const v = tone.step(rand() * exp(-t / decay));
      out[first + i] += loud * (v.band + 0.35 * v.low + (i < 3 ? 0.5 - 0.3 * i : 0));
    }
  }
  yield* scatter(out, rate, rand, 0.4);
  return finish(out, rate, 0.8, 0.05);
}

/** A breath of gas throws a shot out of its tube, and it hisses off. */
function* launch(rate: number, seed: number): Slices<Clip> {
  const out = new Float32Array(round(0.4 * rate)), rand = noise(seed), puff = new Filter(rate, 700, 0.5), low = new Filter(rate, 210, 0.5), off = new Filter(rate, 2300, 0.6);
  const slow = 1 + 0.35 * rand(), wide = 1 + 0.3 * rand(), away = 0.6 + 0.5 * abs(rand());
  for (let i = 0; i < out.length; i++) {
    if (!(i & REST)) yield;
    const t = i / rate;
    if (!(i & 7)) {
      puff.set(wide * (260 + 2600 * exp(-t / (0.013 * slow))), 0.5);
      off.set(1700 + 2600 * min(1, t / 0.16), 0.6);
    }
    out[i] = 1.7 * puff.step(rand()).low * (1 - exp(-t / 0.0014)) * exp(-t / (0.03 * slow)) + 1.5 * low.step(rand()).low * (1 - exp(-t / 0.004)) * exp(-t / (0.045 * slow))
      + 0.24 * away * off.step(rand()).band * (1 - exp(-t / 0.02)) * exp(-t / 0.1);
  }
  yield* scatter(out, rate, rand, 0.5);
  return finish(out, rate, 0.85, 0.06);
}

/** A rocket tears away. Its rush climbs in pitch as it gathers speed. */
function* rise(rate: number, seed: number): Slices<Clip> {
  const out = new Float32Array(round(0.95 * rate)), rand = noise(seed), rush = new Filter(rate, 800, 1.2), low = new Filter(rate, 420), top = new Filter(rate, 3200);
  let spit = 0;
  for (let i = 0; i < out.length; i++) {
    if (!(i & REST)) yield;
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
function* hiss(rate: number, seed: number, kind: Hum['kind'], coarse = false): Slices<Clip> {
  const out = new Float32Array(round(2.6 * rate)), rand = noise(seed);
  const [middle, q, pops, decay, floor, top] = kind === 'fuse' ? [3300, 0.8, 150, 0.0034, 0.34, 0.3]
    : kind === 'spin' ? [1700, 0.55, 70, 0.004, 0.75, 0.25] : coarse ? [1900, 0.6, 210, 0.0028, 0.3, 0.3] : [1300, 0.6, 60, 0.006, 0.8, 0.1];
  const band = new Filter(rate, middle, q), high = new Filter(rate, 3600), slow = new Filter(rate, 6), drift = new Filter(rate, 1.6), deep = new Filter(rate, 240);
  let spit = 0, turn = 0;
  for (let i = 0; i < out.length; i++) {
    if (!(i & REST)) yield;
    const n = rand(), sway = 1 + 14 * slow.step(rand()).low, wander = max(-1, min(1, 55 * drift.step(rand()).low));
    if (!(i & 63) && kind !== 'fuse') band.set(middle * 2 ** (0.75 * wander), q);
    // Grains catch one by one, so the hiss is really a dense rattle. They come in flurries.
    if (0.5 + 0.5 * rand() < pops * (1 + 0.8 * wander) / rate) spit += 0.25 + 1.6 * abs(rand()) ** 3;
    spit *= exp(-1 / (decay * rate));
    let v = (band.step(n).band + top * high.step(n).high) * max(0.2, sway) * (floor + spit);
    if (kind === 'fountain') v += (coarse ? 0.6 : 1.3) * deep.step(rand()).low * max(0.2, sway);
    if (kind === 'spin') {
      // The two jets sweep past now fast, now slow. They swell and fade and never settle into a tone.
      turn += (9 + 5 * wander + 2.5 * (sway - 1)) / rate;
      v *= 0.72 + 0.28 * sin(TAU * turn);
    }
    out[i] = v;
  }
  return finish(out, rate, 0.8, 0.02);
}

/** A cardboard tube lands on wood or coals: a dull pat and a scrape. */
function* pat(rate: number, seed: number): Slices<Clip> {
  const out = new Float32Array(round(0.11 * rate)), rand = noise(seed), dull = new Filter(rate, 800 + 250 * rand(), 0.5), scrape = new Filter(rate, 2100, 0.6);
  const again = 0.014 + 0.012 * abs(rand());
  for (let i = 0; i < out.length; i++) {
    const t = i / rate, hit = exp(-t / 0.0055) + (t > again ? 0.45 * exp((again - t) / 0.004) : 0);
    out[i] = dull.step(rand()).low * hit * 1.6 + 0.16 * scrape.step(rand()).band * (1 - exp(-t / 0.006)) * exp(-t / 0.022);
  }
  return finish(out, rate, 0.7, 0.02);
}

/** A fuse catches, or water ends it. */
function* spit(rate: number, seed: number, wet: boolean): Slices<Clip> {
  const out = new Float32Array(round((wet ? 0.5 : 0.3) * rate)), rand = noise(seed), band = new Filter(rate, 3000, 0.8);
  for (let i = 0; i < out.length; i++) {
    if (!(i & REST)) yield;
    const t = i / rate;
    band.set(wet ? 1400 + 3600 * exp(-t / 0.1) : 2200 + 2600 * min(1, t / 0.1), 0.8);
    out[i] = band.step(rand()).band * (1 - exp(-t / (wet ? 0.004 : 0.018))) * exp(-t / (wet ? 0.12 : 0.075));
  }
  return finish(out, rate, 0.7, 0.05);
}

/** How the space around the hearth answers, for each ear: soft, dense, airy and without a distinct echo. */
function* room(rate: number, seed: number): Slices<Clip> {
  const out = new Float32Array(round(1.1 * rate)), rand = noise(seed), soft = new Filter(rate, 6000, 0.5), first = round((0.007 + 0.002 * rand()) * rate);
  for (let i = first; i < out.length; i++) {
    if (!(i & REST)) yield;
    const t = i / rate;
    if (!(i & 31)) soft.set(900 + 6200 * exp(-t / 0.2), 0.5);
    out[i] = soft.step(rand()).low * (1 - exp(-t / 0.02)) * (exp(-t / 0.07) + 0.5 * exp(-t / 0.24));
  }
  return finish(out, rate, 1, 0.2);
}

/** In the order a first firework needs them. */
const MAKERS = {
  land: [4, (r: number, s: number) => pat(r, 700 + s)],
  light: [2, (r: number, s: number) => spit(r, 800 + s, false)],
  fuse: [1, (r: number, s: number) => hiss(r, 900 + s, 'fuse')],
  bang: [5, (r: number, s: number) => bang(r, 100 + s, { size: 1 + 0.08 * s, length: 0.95, rip: 1, air: 1, deep: 1.2, top: 15000, attack: 0.0003, warm: 0.55, open: 0.62, tail: 0.2 })],
  // Small ones differ more: some spit close by, some thud under the rest.
  snap: [10, (r: number, s: number) => bang(r, 200 + s, { size: 0.2 + 0.05 * (s * 7 % 10), length: 0.34, rip: 1.2 - 0.07 * (s * 3 % 10), air: 0.5 + 0.09 * (s * 3 % 10), deep: 0.3,
    top: 16000 - 1000 * (s * 3 % 10), attack: 0.0002, warm: 0.05 + 0.05 * (s * 7 % 10), open: 0.34 + 0.04 * (s * 7 % 10), tail: 0.07 })],
  // Up in the air they open slower and roll on, each a different size.
  burst: [6, (r: number, s: number) => bang(r, 300 + s, { size: 1.8 + 0.7 * s, length: 1.5, rip: 0.34 - 0.05 * s, air: 1, deep: 1.6 + 0.5 * s, top: 8500 - 700 * s, attack: 0.002 + 0.0016 * s,
    warm: 1, open: 0.62 + 0.05 * s, tail: 0.27 + 0.045 * s })],
  crackle: [3, (r: number, s: number) => crackle(r, 400 + s)],
  launch: [5, (r: number, s: number) => launch(r, 500 + s)],
  rise: [2, (r: number, s: number) => rise(r, 600 + s)],
  out: [2, (r: number, s: number) => spit(r, 850 + s, true)],
  fountain: [2, (r: number, s: number) => hiss(r, 910 + s, 'fountain', s > 0)],
  spin: [1, (r: number, s: number) => hiss(r, 920 + s, 'spin')],
} as const satisfies Record<Cue['kind'] | Hum['kind'], readonly [number, (rate: number, version: number) => Slices<Clip>]>;
export type Sound = keyof typeof MAKERS;
export const SOUNDS = Object.keys(MAKERS) as Sound[];

/** One version of a sound at a sample rate, worked out in one go. */
export function clip(name: Sound, version: number, rate: number): Clip {
  const work = MAKERS[name][1](rate, version);
  for (;;) {
    const { done, value } = work.next();
    if (done) return value;
  }
}
export const versions = (name: Sound): number => MAKERS[name][0];

/** Loudness beside the fire, and how much of it the room returns. */
const LEVELS: Record<Sound, [level: number, room: number]> = {
  bang: [0.9, 0.7], snap: [0.6, 0.5], burst: [0.72, 0.9], crackle: [0.36, 0.45], launch: [0.36, 0.35], rise: [0.24, 0.35],
  land: [0.17, 0.12], light: [0.24, 0.1], out: [0.16, 0.15], fuse: [0.3, 0.08], fountain: [0.33, 0.2], spin: [0.4, 0.25],
};
/** Voices at once: single sounds, then steady ones. A loud one can still go over the first by a few. */
const MOST = 18, LOUD = 26, HUMS = 6;
/** The fastest a steady sound plays. Each stretch leaves enough of its clip for that. */
const FASTEST = 1.45;

interface Voice { level: GainNode; place: StereoPannerNode; sources: Set<AudioBufferSourceNode>; next: number; volume: number }

/** The clips and the echo of the room at one sample rate. They outlast a relight or a muted spell. */
class Kit {
  private readonly made: Partial<Record<Sound, AudioBuffer[]>> = {};
  /** Settles once the room can answer and every version is there. */
  readonly room: Promise<AudioBuffer>;
  readonly ready: Promise<void>;

  constructor(private readonly context: BaseAudioContext) {
    this.room = this.answer();
    this.ready = this.room.then(() => this.fill());
  }

  /** The versions there are by now. */
  get(name: Sound): readonly AudioBuffer[] {
    return this.made[name] ??= [];
  }

  private async answer(): Promise<AudioBuffer> {
    const { sampleRate } = this.context;
    return this.keep([await calmly(room(sampleRate, 11)), await calmly(room(sampleRate, 12))], sampleRate);
  }

  /** One version of everything first, so a quick thrower hears each kind in time. */
  private async fill(): Promise<void> {
    for (let v = 0; v < Math.max(...SOUNDS.map(versions)); v++) for (const name of SOUNDS) if (v < versions(name)) {
      // A shell far up has no top to lose, so half the samples do.
      const rate = this.context.sampleRate / (name === 'burst' || name === 'launch' ? 2 : 1);
      (this.made[name] ??= []).push(this.keep([await calmly(MAKERS[name][1](rate, v))], rate));
    }
  }

  private keep(sides: Clip[], rate: number): AudioBuffer {
    const buffer = this.context.createBuffer(sides.length, sides[0].length, rate);
    sides.forEach((side, i) => buffer.copyToChannel(side, i));
    return buffer;
  }
}
const kits = new Map<number, Kit>();

/** When the clips have to rest again, so many short ones do not run on as one long one. */
let rest = 0;

/** Works through the slices a few milliseconds at a time. */
async function calmly<T>(work: Slices<T>): Promise<T> {
  for (;;) {
    if (performance.now() > rest) {
      await new Promise(next => setTimeout(next));
      rest = performance.now() + 3;
    }
    const { done, value } = work.next();
    if (done) return value;
  }
}

const random = (lo: number, hi: number) => lo + Math.random() * (hi - lo);

/** The fireworks of one live pile, beside its own sounds. */
export class Reports {
  private readonly dry: GainNode;
  private readonly wet: GainNode;
  private readonly end: WaveShaperNode;
  private readonly playing = new Set<AudioBufferSourceNode>();
  private readonly voices = new Map<number, Voice>();
  private readonly last: Partial<Record<Sound, number>> = {};
  private readonly kit: Kit;
  /** Settles once every sound is worked out. */
  readonly ready: Promise<void>;

  constructor(private readonly context: BaseAudioContext, out: AudioNode) {
    let kit = kits.get(context.sampleRate);
    if (!kit) kits.set(context.sampleRate, kit = new Kit(context));
    this.kit = kit;
    this.dry = context.createGain();
    this.wet = context.createGain();
    // Stacked blasts press against a ceiling of their own instead of clipping or pushing the fire away.
    const press = context.createDynamicsCompressor();
    // It lets go at once, so the space behind a blast still opens.
    press.threshold.value = -5;
    press.knee.value = 6;
    press.ratio.value = 5;
    press.attack.value = 0.001;
    press.release.value = 0.035;
    this.end = context.createWaveShaper();
    this.end.curve = Float32Array.from({ length: 1025 }, (_, i) => 0.72 * tanh(1.35 * (i / 512 - 1)) / tanh(1.35));
    const convolver = context.createConvolver();
    this.ready = kit.room.then(answer => { convolver.buffer = answer; }).then(() => kit.ready);
    this.wet.connect(convolver).connect(press);
    this.dry.connect(press).connect(this.end).connect(out);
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
    // Many landings at once leave room for what burns.
    if (volume < 0.004 || this.playing.size >= (volume > 0.3 ? LOUD : name === 'land' ? MOST / 2 : MOST)) return;
    // Never the same version twice in a row.
    const made = this.kit.get(name), all = made.length, before = this.last[name];
    // A slow phone may still be working on it. Silence is better there than a stutter.
    if (!all) return;
    let version = Math.floor(random(0, before === undefined || all < 2 ? all : all - 1));
    if (before !== undefined && all > 1 && version >= before) version++;
    this.last[name] = version;
    const source = this.source(made[version], rate * random(0.93, 1.08));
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
      if (kind === 'burst') this.shot(kind, pan(x), power * (0.8 + 0.3 * size), (1.3 - 0.52 * size) * random(0.92, 1.08), wait);
      else if (kind === 'snap') this.shot(size ? 'bang' : kind, pan(x), size ? 0.8 : power, size ? 1.12 : random(0.8, 1.3), wait);
      else if (kind === 'launch') this.shot(kind, pan(x), power, random(0.8, 1.22), wait);
      // A light one ticks, a heavy one thumps.
      else if (kind === 'land') this.shot(kind, pan(x), power * (0.6 + 0.4 * size), 1.35 - 0.65 * size, wait);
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
    // A spinner winds up from a low rush and follows the turns in the picture.
    const tone = pitch === undefined ? undefined : min(FASTEST, kind === 'spin' ? 0.4 + 0.72 * pitch : pitch);
    if (tone) for (const s of voice.sources) s.playbackRate.setTargetAtTime(tone, now, kind === 'spin' ? 0.04 : 0.25);
    const made = this.kit.get(kind);
    if (!made.length || voice.next > now + 0.1) return;
    const buffer = made[Math.floor(random(0, made.length))], fade = 0.09, span = random(0.7, 1.5);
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
    source.start(at, random(0, buffer.duration - span * (tone ? FASTEST : rate) - 0.05));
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
