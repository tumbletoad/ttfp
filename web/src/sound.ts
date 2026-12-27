import type { EmberBed } from './bed';
import { Bursts } from './bursts';
import type { Cue, Hum } from './fireworks';
import type { Spurt } from './flight';
import { STEP } from './grid';
import { Reports } from './report';
import type { Landing, Scene } from './scene';
import type { Fuel, Tool, Wood } from './wood';

declare const __SOUND__: string;

/** One mono MP3, decoded once the device runs. All times here are seconds in that recording. */
export function decode(context: AudioContext): Promise<AudioBuffer> {
  const data = atob(__SOUND__);
  const bytes = new Uint8Array(data.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = data.charCodeAt(i);
  return context.decodeAudioData(bytes.buffer);
}

const beds = {
  embers: [0, 4.6], hearth: [4.6, 4.6], fire: [10.8, 6.8], flames: [17.6, 5.4], wind: [23, 2.6],
  stoked: [0, 9.2], flare: [17.6, 5.4],
  water: [25.6, 2.56], fuel: [28.16, 2.32], torch: [30.48, 2.45], hiss: [33.15, 1.65],
};
type Bed = keyof typeof beds;
type Section = Fuel['parts'][number];
// Tiny dry wood sounds occupy their own strip after the two sides of the fire.
const ticks = Array.from({ length: 16 }, (_, i) => [9.2 + i * 0.1, 0.1]);
const steam = [32.93, 2.38];
const brushes = [[35.31, 0.61], [35.92, 0.61], [36.53, 0.81]];
const chops = [[37.34, 0.51], [37.85, 0.45]];
const knocks = [[38.3, 0.31], [38.61, 0.25], [38.86, 0.31], [39.17, 0.29], [39.46, 0.32]];
const snaps = [
  [39.78, 0.166], [39.946, 0.16], [40.106, 0.16], [40.266, 0.152], [40.418, 0.184],
  [42.306, 0.152], [42.458, 0.163], [42.621, 0.17],
];
const scatter = [40.602, 0.394], pop = [40.996, 0.21];
const lighter = [41.206, 0.224], glug = [41.43, 0.54], splash = [41.97, 0.336];

const random = (lo: number, hi: number) => lo + Math.random() * (hi - lo);
// Adjacent impacts can come just a few milliseconds apart, especially when two logs roll in.
function pick(clips: number[][], last?: number[], first = 0, end = clips.length): number[] {
  const skip = last ? clips.indexOf(last, first) : -1;
  const avoid = skip >= first && skip < end;
  const index = Math.floor(random(first, avoid ? end - 1 : end));
  return clips[avoid && index >= skip ? index + 1 : index];
}
// An exponential wait gives independent gaps. Faster burning uses up the wait sooner.
const tickWait = () => -Math.log1p(-Math.random());
const unit = (value: number) => Math.min(1, Math.max(0, value));
const rise = [0, 0.383, 0.707, 0.924, 1];
const fall = rise.slice().reverse();

// Differences between adjacent samples pick out fine, bright sounds over the low rush.
// A restarted pile can reuse the same recording and its envelope.
const binsPerSecond = 160;
const textures = new WeakMap<AudioBuffer, Float32Array<ArrayBuffer>>();

function texture(buffer: AudioBuffer): Float32Array<ArrayBuffer> {
  const cached = textures.get(buffer);
  if (cached) return cached;
  const samples = buffer.getChannelData(0);
  const bins = new Float32Array(Math.round((beds.hearth[0] + beds.hearth[1]) * binsPerSecond));
  const size = buffer.sampleRate / binsPerSecond;
  for (const [start, duration] of [beds.embers, beds.hearth]) {
    const first = Math.round(start * binsPerSecond);
    const stop = Math.round((start + duration) * binsPerSecond);
    let at = Math.round(start * buffer.sampleRate), last = samples[at], mean = 0, tail = 0;
    for (let i = first; i < stop; i++) {
      const end = Math.round((i + 1) * size);
      let sum = 0;
      for (; at < end; at++) {
        const sample = samples[at];
        sum += (sample - last) ** 2;
        last = sample;
      }
      const energy = sum / size;
      if (i === first) mean = energy;
      mean += (energy - mean) / (0.08 * binsPerSecond);
      const lift = unit((energy / (mean + 1e-12) - 1.34) / 0.53);
      bins[i] = tail = Math.max(lift * lift, 0.66 * tail);
    }
  }
  textures.set(buffer, bins);
  return bins;
}

interface Layer {
  detail?: { high: BiquadFilterNode; level: GainNode };
  level: GainNode;
  place: StereoPannerNode;
  next: number;
  overlap: number;
  volume: number;
  pan: number;
}

/** One live pile. Continuous sounds follow the fixed steps. The audio clock spaces individual impacts. */
export class Mix {
  private readonly master: GainNode;
  private readonly bus: DynamicsCompressorNode;
  private readonly background: BiquadFilterNode;
  private readonly texture: Float32Array<ArrayBuffer>;
  private readonly layers: Partial<Record<Bed, Layer>> = {};
  private readonly playing = new Set<AudioBufferSourceNode>();
  private half = 1;
  readonly bursts = new Bursts((x, group, pop) => {
    if (pop) this.crack(x, unit(0.2 + pop * 0.08));
    else if (group >= 2) {
      // Let the first burst after a lull stand out without sounding every group in a shower.
      const size = Math.min(5, group);
      if (this.context.currentTime > this.nextSnap + 1.8 || Math.random() < 0.06 + 0.04 * size) {
        this.crack(x, random(0.05, 0.11) * size);
      }
    }
  });
  private lastBrush = -1;
  private lastHit = -1;
  private lastKnock?: number[];
  private lastChop?: number[];
  private lastSnap?: number[];
  private readonly landings = new Map<number, { time: number; energy: number; bounced: boolean }>();
  private nextSnap = 0;
  private readonly chips = ticks.slice();
  private availableChips = ticks.length;
  private cracking?: Section;
  private untilTick = tickWait();
  private lastTickAt = -1;
  private fullFollowerAt = 0;
  private readonly lastSpray = { water: -1, fuel: -1 };
  private lastSteam = -1;
  private lastLight = -1;
  private lastStep = -1;
  private meanWind = 0;
  private burningNow = 0;
  private burningMean = 0;
  private burningMoment = 0;
  private swish = 0;
  private stoked = 0;
  private reports?: Reports;

  constructor(private readonly context: AudioContext, private readonly buffer: AudioBuffer, volume: number) {
    this.texture = texture(buffer);
    this.master = context.createGain();
    this.master.gain.value = 0;
    this.master.connect(context.destination);
    this.bus = context.createDynamicsCompressor();
    this.bus.threshold.value = -10;
    this.bus.knee.value = 6;
    this.bus.ratio.value = 8;
    this.bus.attack.value = 0.002;
    this.bus.release.value = 0.16;
    this.bus.connect(this.master);
    // Soften the steady rush without dulling small fractures, spark bursts or tools.
    this.background = context.createBiquadFilter();
    this.background.type = 'highshelf';
    this.background.frequency.value = 350;
    this.background.gain.value = -7.5;
    this.background.connect(this.bus);
    this.volume(volume);
  }

  volume(percent: number): void {
    this.master.gain.setTargetAtTime(0.9 * (percent / 100) ** 1.5, this.context.currentTime, 0.022);
  }

  stop(): void {
    this.bursts.stop();
    const now = this.context.currentTime;
    this.master.gain.setTargetAtTime(0, now, 0.006);
    for (const voice of this.playing) voice.stop(now + 0.045);
    this.reports?.stop();
  }

  /** Get the sounds of the fireworks ready. Settles once all of them are. */
  rehearse(): Promise<void> {
    return (this.reports ??= new Reports(this.context, this.master)).ready;
  }

  /** What the fireworks did in this step. */
  celebrate(cues: readonly Cue[], hums: readonly Hum[], half: number): void {
    this.half = half;
    this.reports ??= new Reports(this.context, this.master);
    this.reports.step(cues, hums, x => this.pan(x));
  }

  private pan(x: number): number {
    return Math.max(-0.74, Math.min(0.74, 0.74 * x / this.half));
  }

  private play(to: AudioNode, at: number, start: number, length: number, rate: number,
    attack: number, release: number, detail?: BiquadFilterNode): void {
    const clip = this.context.createBufferSource();
    clip.buffer = this.buffer;
    clip.playbackRate.value = rate;
    const gain = this.context.createGain();
    gain.gain.setValueCurveAtTime(rise, at, attack);
    gain.gain.setValueCurveAtTime(fall, at + length - release, release);
    clip.connect(gain).connect(to);
    let accent: GainNode | undefined;
    if (detail) {
      // The unbroken sound and the short bright details share one fade and stereo position.
      const first = Math.floor(start * binsPerSecond);
      const curve = this.texture.subarray(first, Math.ceil((start + length) * binsPerSecond));
      accent = this.context.createGain();
      accent.gain.setValueCurveAtTime(curve, at, length);
      gain.connect(accent).connect(detail);
    }
    this.playing.add(clip);
    clip.onended = () => {
      this.playing.delete(clip);
      clip.disconnect();
      gain.disconnect();
      accent?.disconnect();
    };
    clip.start(at, start);
    clip.stop(at + length);
  }

  private hit([start, duration]: number[], x: number, volume: number, rate = random(0.91, 1.1)): boolean {
    if (volume < 0.004 || this.playing.size >= 24) return false;
    const gain = this.context.createGain();
    gain.gain.value = volume;
    const place = this.context.createStereoPanner();
    place.pan.value = this.pan(x);
    gain.connect(place).connect(this.bus);
    this.play(gain, this.context.currentTime, start, (duration - 0.018) / rate, rate, 0.003, 0.02);
    return true;
  }

  /** Fade between different stretches of the source. Never loop a whole sequence of cracks. */
  private layer(name: Bed, volume: number, x: number, ease: number, detail?: number): void {
    const now = this.context.currentTime;
    let layer = this.layers[name];
    if (!layer) {
      if (volume < 0.002) return;
      const level = this.context.createGain(), place = this.context.createStereoPanner();
      level.gain.value = 0;
      place.pan.value = this.pan(x);
      if (name === 'stoked' || name === 'flare') {
        const filter = this.context.createBiquadFilter();
        filter.type = 'highpass';
        filter.frequency.value = name === 'stoked' ? 440 : 155;
        level.connect(filter).connect(place);
      } else level.connect(place);
      const steady = name === 'embers' || name === 'hearth' || name === 'fire' || name === 'flames';
      place.connect(steady ? this.background : this.bus);
      layer = this.layers[name] = { level, place, next: 0, overlap: 0, volume: 0, pan: place.pan.value };
      if (detail !== undefined) {
        const high = this.context.createBiquadFilter();
        high.type = 'highpass';
        high.frequency.value = 2000;
        const extra = this.context.createGain();
        extra.gain.value = detail;
        high.connect(extra).connect(level);
        layer.detail = { high, level: extra };
      }
    }
    const { level, place, next, overlap } = layer;
    if (layer.detail) layer.detail.level.gain.setTargetAtTime(detail ?? 0, now, 0.09);
    if (volume < 0.002) volume = 0;
    if (volume !== layer.volume) {
      level.gain.setTargetAtTime(volume, now, ease);
      layer.volume = volume;
    }
    if (!volume) return;
    const pan = this.pan(x);
    if (layer.pan !== pan) {
      place.pan.setTargetAtTime(pan, now, ease);
      layer.pan = pan;
    }
    if (next > now + 0.18) return;
    const [start, duration] = beds[name];
    // The steady fire keeps its pitch through a crossfade. Draft changes its weight and position.
    const long = duration > 4;
    const rate = name === 'flare' ? random(1.22, 1.52) : long ? 1
      : name === 'torch' ? random(0.97, 1.03) : random(0.86, 1.12);
    const span = duration * (long ? random(0.4, 0.78) : random(0.55, 0.86));
    const from = start + random(0.025, duration - span - 0.025);
    const length = span / rate;
    const fade = Math.min(0.85, (long ? 0.12 : 0.17) * duration);
    const at = Math.max(now, next);
    this.play(level, at, from, length, rate, Math.max(0.01, next + overlap - at), fade, layer.detail?.high);
    layer.next = at + length - fade;
    layer.overlap = fade;
  }

  brush(x: number, power: number, settling = false): void {
    const now = this.context.currentTime;
    if (now - this.lastBrush < (settling ? 0.54 : 0.22) || power < 0.05) return;
    this.lastBrush = now;
    const level = settling ? 0.02 + 0.05 * unit(power) : 0.04 + 0.34 * unit(power);
    this.hit(power > 0.7 && !settling ? brushes[2] : brushes[Math.floor(Math.random() * 2)], x, level);
  }

  chop(x: number, mass: number): void {
    this.lastChop = pick(chops, this.lastChop);
    this.lastKnock = pick(knocks, this.lastKnock);
    this.hit(this.lastChop, x, 0.95, random(0.95, 1.12) - 0.19 * unit(mass));
    this.hit(this.lastKnock, x, 0.39, random(0.72, 0.89));
    this.lastHit = this.context.currentTime;
  }

  tap(x: number): void {
    this.lastKnock = pick(knocks, this.lastKnock, 0, 3);
    this.hit(this.lastKnock, x, random(0.18, 0.28), random(1.05, 1.3));
    this.lastHit = this.context.currentTime;
  }

  private crack(x: number, power: number): void {
    const now = this.context.currentTime;
    if (now < this.nextSnap && power < 0.66) return;
    this.nextSnap = now + random(0.18, 0.82);
    const level = (0.28 + 0.21 * power) * (now - this.lastHit < 0.12 ? 0.56 : 1);
    this.lastSnap = power > 0.88 ? pop : power > 0.64 ? scatter : pick(snaps, this.lastSnap);
    this.hit(this.lastSnap, x, level, random(0.78, 1.28));
  }

  private tick(part: Section, fire: number, age: number, tail: number): void {
    const heat = unit((part.kelvin - 570) / 490);
    const level = (0.75 * fire + 0.25 * part.flame) * (0.4 + 0.6 * heat);
    const now = this.context.currentTime;
    const fresh = this.untilTick < 0;
    let strength: number;
    if (fresh) {
      this.untilTick = tickWait();
      this.cracking = Math.random() < 0.27 + 0.57 * part.flame ? part : undefined;
      this.lastTickAt = now;
      strength = 0.18 + Math.min(0.94, 0.12 + 1.65 * age) * Math.random() ** 1.35;
    } else {
      strength = random(0.04, 0.32) * tail;
    }

    // Leave headroom for the short attack at full volume, even at the edge of a wide fire.
    let volume = Math.min(0.7, level * strength);
    // Even different pieces can rattle together. Soften close followers while
    // keeping each new attack and the quiet detail between them.
    if (!fresh) volume -= Math.max(0, volume - 0.015) * unit((this.fullFollowerAt - now) / 0.08);

    // Move each audible chip to the back. Keep the most recent half out of the draw.
    const i = Math.floor(Math.random() * this.availableChips);
    const chip = this.chips[i];
    if (this.hit(chip, part.x, volume, 1)) {
      this.fullFollowerAt = Math.min(now + 0.12, Math.max(now, this.fullFollowerAt) + 0.06);
      this.chips.copyWithin(i, i + 1);
      this.chips[this.chips.length - 1] = chip;
      this.availableChips = Math.max(ticks.length / 2, this.availableChips - 1);
    }
  }

  strike({ grain, x, z, energy, mass, speed, on }: Landing): void {
    const now = this.context.currentTime;
    // Let the first hit ring out over that log's little rebounds. Another piece can land immediately.
    for (const [id, hit] of this.landings) if (now - hit.time > 0.72) this.landings.delete(id);
    const last = this.landings.get(grain);
    const rebound = last && energy < Math.max(0.03, last.energy);
    if (rebound) {
      const gap = now - last.time;
      last.time = now;
      if (last.bounced || gap < 0.09 || speed < 0.24 || energy < 0.03 * last.energy) return;
      last.bounced = true;
    } else this.landings.set(grain, { time: now, energy, bounced: false });
    const gap = now - this.lastHit;
    this.lastHit = now;
    const weight = Math.sqrt(unit(mass));
    const distance = 0.85 + unit(0.5 + 2.5 * z) * 0.3;
    const strike = Math.min(0.9, 0.05 + 0.94 * energy ** 0.3) * (0.23 + 0.77 * unit(speed / 0.8));
    const level = strike * distance * (rebound ? 0.12 : 0.24 + 0.38 * unit(gap / 0.2));
    this.lastKnock = pick(knocks, this.lastKnock, weight > 0.65 ? 2 : 0, weight > 0.45 ? 5 : 3);
    this.hit(this.lastKnock, x, level * (on === 'coals' ? 0.78 : 1), random(1.11, 1.22) - weight * 0.24);
    if (on === 'coals' && !rebound) this.brush(x, 0.4 * level, true);
  }

  land(tool: Tool, x: number, contact: number, heat: number): void {
    if (!contact || tool === 'torch') return;
    const now = this.context.currentTime;
    if (now - this.lastSpray[tool] > 0.22) {
      if (tool === 'fuel') this.hit(glug, x, contact * 0.12);
      else this.hit(splash, x, contact * 0.25);
    }
    this.lastSpray[tool] = now;
    if (tool === 'water' && heat > 0.08 && now - this.lastSteam > 0.82) {
      this.lastSteam = now;
      this.hit(steam, x, 0.43 * Math.sqrt(heat));
    }
  }

  private flare(s: Float32Array, count: number, elapsed: number): void {
    if (!count && !this.layers.flare) return;
    let total = 0, moment = 0, left = Infinity, right = -Infinity;
    for (let i = 0; i < count; i++) {
      const at = STEP.flares + 4 * i;
      const x = s[at], amount = s[at + 3];
      total += amount;
      moment += amount * x;
      left = Math.min(left, x);
      right = Math.max(right, x);
    }
    // Turning sound on over burning fuel should not play a new ignition.
    if (this.lastStep < 0) {
      this.burningNow = this.burningMean = total;
      this.burningMoment = moment;
    }
    // The short average leads the longer one as fuel catches, then settles during a pour.
    const ease = -Math.expm1(-elapsed / 0.2);
    this.burningNow += (total - this.burningNow) * -Math.expm1(-elapsed / 0.04);
    this.burningMean += (total - this.burningMean) * ease;
    this.burningMoment += (moment - this.burningMoment) * ease;
    const rise = unit(1.7 * (this.burningNow - this.burningMean - 0.18));
    let x = total ? moment / total : 0;
    // Aim the surge at newly burning fuel. Patch order can change as the old flames die.
    if (rise && total > this.burningMean) {
      const source = (moment - this.burningMoment) / (total - this.burningMean);
      x += rise * (Math.max(left, Math.min(right, source)) - x);
    }
    this.layer('flare', total ? 0.31 * s[STEP.flares + 3] + 0.75 * rise ** 2 : 0, x, 0.06);
  }

  step(s: Float32Array, scene: Scene, wood: Wood, bed: EmberBed, sending: Spurt | undefined,
    contact: number, burning: number, dark: number): void {
    this.half = s[STEP.half];
    const now = this.context.currentTime;
    if (sending?.sent === 1 && sending.tool === 'torch' && now - this.lastLight > 0.17) {
      this.lastLight = now;
      this.hit(lighter, sending.x, 0.34);
    }
    this.swish = Math.max(this.swish * 0.82, unit(9 * Math.hypot(s[STEP.stroke + 2], s[STEP.stroke + 3])));
    const blow = s[STEP.breath + 1], at = s[STEP.breath];
    this.stoked *= 0.986;
    if (blow) this.stoked = Math.max(this.stoked, blow * unit((bed.at(at, 0) - 0.06) / 0.7));
    if (now - this.lastStep < 0.03 && sending?.sent !== 1) return;
    const elapsed = this.lastStep < 0 ? 0 : Math.min(0.1, now - this.lastStep);

    // At a given setting a narrow hearth releases less gas. Follow the flux across the picture.
    const flux = s[STEP.flow] / this.half;
    const burn = 1.15 * flux / (1 + flux);
    const fire = Math.sqrt(burn);
    this.untilTick -= elapsed * 3.7 * fire;
    const age = now - this.lastTickAt;
    const tail = Math.max(0, 1 - age / 0.32);
    const fresh = this.untilTick < 0;
    const follow = !fresh && tail > 0 && this.cracking && tickWait() < 20 * elapsed * tail;
    let source: Section | undefined;

    // Pick a new crack by gas flow. Its smaller fractures stay on that same third
    // only while it is still in the pile and burning.
    let total = 0, moment = 0, square = 0, lit = 0;
    for (const { grain } of scene.logs) {
      for (const part of wood.material(grain).parts) {
        const flow = wood.data[4 * part.owner + 1];
        total += flow;
        if (flow && (fresh ? Math.random() * total < flow : follow && part === this.cracking)) source = part;
        moment += flow * part.x;
        square += flow * part.x * part.x;
        lit += flow * part.flame;
      }
    }
    const x = total > 0 ? moment / total : 0;
    const reach = 0.6 * s[STEP.reach];
    const spread = total ? Math.sqrt(Math.max(0, square / total - x * x)) : 0.65 * reach;
    const glow = (bed.at(-reach, 0) + bed.at(0, 0) + bed.at(reach, 0)) / 3 * Math.exp(-dark / 9);
    const wind = s[STEP.wind0] + s[STEP.wind1];
    const draft = s[STEP.gustAmp] * s[STEP.eddyAmp];
    const speed = Math.abs(wind);
    const gust = Math.tanh(1.25 * speed + 2.4 * draft);
    const air = Math.tanh(4.5 * speed + draft);
    const crackle = 0.075 * glow + fire * (0.26 + 0.49 * air);

    // Ease the broad rush most on a small flame. Bare coals keep their sound.
    const quiet = fire / (0.03 + fire) / (1 + 6 * burn);
    this.background.gain.setTargetAtTime(-7.5 - 9 * quiet, now, 0.13);
    // Moving air lifts fine detail as a gust builds or fades, then settles under steady wind.
    const local = total ? lit / total : 0;
    if (this.lastStep < 0) this.meanWind = speed;
    this.meanWind += (1 - Math.exp(-elapsed / 0.45)) * (speed - this.meanWind);
    const change = Math.tanh(14 * (speed - this.meanWind));
    const detail = quiet * (2.1 + 5 * local + 2 * change ** 2);
    if (source) this.tick(source, fire, age, tail);
    this.layer('embers', crackle, x - 1.45 * spread, 0.13, detail);
    this.layer('hearth', crackle, x + 1.45 * spread, 0.13, detail);
    this.layer('fire', burn * (0.05 + 0.4 * gust), x + 0.25 * spread, 0.14);
    this.layer('flames', fire * (0.035 + 0.4 * gust + 0.055 * s[STEP.chimney]), x + 0.35 * wind, 0.09);
    this.flare(s, burning, elapsed);
    this.layer('wind', 0.24 * blow + 0.14 * this.swish, blow ? at : s[STEP.stroke], 0.065);
    this.layer('stoked', 0.42 * this.stoked, at, 0.12);
    const target = sending?.x ?? 0;
    this.layer('water', sending?.tool === 'water' ? 0.16 + 0.12 * contact : 0, target, 0.032);
    this.layer('fuel', sending?.tool === 'fuel' ? 0.11 + 0.09 * contact : 0, target, 0.055);
    this.layer('torch', sending?.tool === 'torch' ? 0.32 + 0.08 * contact : 0, target, 0.024);
    // Dry timber also raises a plume. Only liquid hitting heat should give a sharp hiss.
    const runoff = s[STEP.hiss + 2];
    this.layer('hiss', 0.30 * runoff + 0.045 * s[STEP.steam], runoff ? s[STEP.hiss] : s[STEP.aim], 0.085);
    this.lastStep = now;
  }
}
