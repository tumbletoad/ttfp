// The fireworks as heard: when each clip plays, how loud and from where.

import { calmly } from './calmly';
import { type Clip, type Sound, SOUNDS, versions, work } from './clips';
import type { Cue, Hum } from './fireworks';

declare const __CLIPS__: string;
const { min, max, tanh, abs, sqrt } = Math;

/** Loudness beside the fire, and how much of it the room returns. */
const LEVELS: Record<Sound, [level: number, room: number]> = {
  bang: [0.77, 0.7], boom: [1.25, 0.95], snap: [0.6, 0.5], burst: [0.72, 0.9], crackle: [0.36, 0.45], launch: [0.36, 0.35], loft: [0.42, 0.45], rush: [0.36, 0.45], rise: [0.24, 0.35],
  land: [0.17, 0.12], light: [0.24, 0.1], out: [0.16, 0.15], fuse: [0.3, 0.08], fountain: [0.33, 0.2], spin: [0.4, 0.25],
};
/** Voices at once: single sounds, then steady ones. A loud one can still go over the first by a few. Past that a new one replaces what faded and plays this much softer. */
const MOST = 18, LOUD = 26, HUMS = 6, SOFTER = 0.7;
/** Of the rushes on one side within this many seconds one leads and the others stay this far behind it. */
const LEADS = 0.09, BEHIND = 0.22;
/** The fastest a steady sound plays. Each stretch leaves enough of its clip for that. */
const FASTEST = 1.45;

interface Shot { gain: GainNode; volume: number; from: number; lasts: number }
interface Voice { level: GainNode; place: StereoPannerNode; sources: Set<AudioBufferSourceNode>; next: number; volume: number }

/**
 * Works clips out one after the other in a thread of its own. They take a slow phone seconds, just when a first firework
 * needs every frame. Where a page may not start a thread, the work happens in between the frames.
 */
class Workshop {
  private worker?: Worker;
  private url?: string;

  constructor() {
    try {
      this.url = URL.createObjectURL(new Blob([__CLIPS__], { type: 'text/javascript' }));
      this.worker = new Worker(this.url);
    } catch { /* No thread then. */ }
  }

  async make(...what: Parameters<typeof work>): Promise<Clip> {
    const { worker } = this;
    const made = worker && await new Promise<Clip | undefined>(done => {
      worker.onmessage = ({ data }) => done(data);
      worker.onerror = () => done(undefined);
      worker.postMessage(what);
    });
    if (made) return made;
    this.close();
    return calmly(work(...what));
  }

  close(): void {
    this.worker?.terminate();
    this.worker = undefined;
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = undefined;
  }
}

/** The clips and the echo of the room at one sample rate. They outlast a relight or a muted spell. */
class Kit {
  private readonly made: Partial<Record<Sound, AudioBuffer[]>> = {};
  private readonly shop = new Workshop();
  /** Settles once the room can answer and every version is there. */
  readonly room: Promise<AudioBuffer>;
  readonly ready: Promise<void>;

  constructor(private readonly context: BaseAudioContext) {
    this.room = this.answer();
    this.ready = this.room.then(() => this.fill()).finally(() => this.shop.close());
  }

  /** The versions there are by now. */
  get(name: Sound): readonly AudioBuffer[] {
    return this.made[name] ??= [];
  }

  private async answer(): Promise<AudioBuffer> {
    const { sampleRate } = this.context;
    return this.keep([await this.shop.make('room', 0, sampleRate), await this.shop.make('room', 1, sampleRate)], sampleRate);
  }

  /** One version of everything first, so a quick thrower hears each kind in time. */
  private async fill(): Promise<void> {
    for (let v = 0; v < Math.max(...SOUNDS.map(versions)); v++) for (const name of SOUNDS) if (v < versions(name)) {
      // A shell far up has no top to lose, so half the samples do.
      const rate = this.context.sampleRate / (name === 'burst' || name === 'launch' || name === 'loft' || name === 'rush' ? 2 : 1);
      (this.made[name] ??= []).push(this.keep([await this.shop.make(name, v, rate)], rate));
    }
  }

  private keep(sides: Clip[], rate: number): AudioBuffer {
    const buffer = this.context.createBuffer(sides.length, sides[0].length, rate);
    sides.forEach((side, i) => buffer.copyToChannel(side, i));
    return buffer;
  }
}
const kits = new Map<number, Kit>();

const random = (lo: number, hi: number) => lo + Math.random() * (hi - lo);

/** The fireworks of one live pile, beside its own sounds. */
export class Reports {
  private readonly dry: GainNode;
  private readonly wet: GainNode;
  private readonly end: WaveShaperNode;
  private readonly playing = new Set<AudioBufferSourceNode>();
  private readonly shots = new Map<AudioBufferSourceNode, Shot>();
  private readonly voices = new Map<number, Voice>();
  private readonly last: Partial<Record<Sound, number>> = {};
  private readonly kit: Kit;
  /** When a rush last led on the left and on the right. */
  private readonly led = [-1, -1];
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

  /** `first` and `last` are the share of its versions to choose from. */
  private shot(name: Sound, pan: number, power: number, rate = 1, wait = 0, first = 0, last = 1): void {
    const [level, share] = LEVELS[name], made = this.kit.get(name), all = made.length, before = this.last[name];
    let volume = level * power;
    // A slow phone may still be working on it. Silence is better there than a stutter.
    if (volume < 0.004 || !all) return;
    // Many landings at once leave room for what burns. The rest take the place of what faded, a little softer.
    const loud = volume > 0.3 && name !== 'rush';
    if (this.playing.size >= (loud ? LOUD : name === 'land' ? MOST / 2 : MOST)) {
      if (name === 'land' || !this.yield(volume)) return;
      volume *= SOFTER;
    }
    // Never the same version twice in a row.
    const start = min(all - 1, Math.round(first * all)), some = min(all - start, max(2, Math.round((last - first) * all)));
    const again = before !== undefined && some > 1 && before >= start && before < start + some;
    let version = start + Math.floor(random(0, again ? some - 1 : some));
    if (again && version >= before) version++;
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
      this.shots.delete(source);
      for (const node of [source, gain, place, send]) node.disconnect();
    };
    const from = this.context.currentTime + wait;
    source.start(from);
    this.shots.set(source, { gain, volume, from, lasts: made[version].duration });
  }

  /** Without this the long tails of a dense moment would keep the shots after it silent. Whether one faded enough to make way. One that just began may not. */
  private yield(volume: number): boolean {
    const now = this.context.currentTime;
    let least = 0.5 * volume, faded: AudioBufferSourceNode | undefined;
    for (const [source, s] of this.shots) if (now > s.from + 0.06) {
      const left = s.volume * (1 - min(1, (now - s.from) / s.lasts)) ** 3;
      if (left < least) [least, faded] = [left, source];
    }
    if (!faded) return false;
    this.shots.get(faded)!.gain.gain.setTargetAtTime(0, now, 0.012);
    faded.stop(now + 0.06);
    this.shots.delete(faded);
    this.playing.delete(faded);
    return true;
  }

  /** One step of the show. `pan` places a point of the hearth between the speakers. */
  step(cues: readonly Cue[], hums: readonly Hum[], pan: (x: number) => number): void {
    let same = 0;
    for (const { kind, x, power, size = 0, shut = 0 } of cues) {
      // Two shells that open in one step still arrive one after the other.
      const wait = (same++) * random(0.002, 0.011);
      if (kind === 'burst') this.shot(kind, pan(x), power * (0.8 + 0.3 * size), (1.3 - 0.52 * size) * random(0.92, 1.08), wait);
      // The string ends with a crack. Save the deepest thud for a cracker buried in wood.
      else if (kind === 'snap' && size) this.shot('bang', pan(x), 0.8, 1.12, wait, 0, 0.85);
      else if (kind === 'snap') this.shot(kind, pan(x), power, random(0.8, 1.3), wait);
      // In the open it cracks. Shut in by wood it is more of a thud. No two are packed alike.
      else if (kind === 'bang' || kind === 'boom') this.shot(kind, pan(x), power * random(0.86, 1), 1, wait, 0.55 * shut, 0.45 + 0.55 * shut);
      else if (kind === 'launch' || kind === 'loft') this.shot(kind, pan(x), power, random(0.8, 1.22), wait);
      // A fan runs up as it opens to the right and down on its way back.
      else if (kind === 'rush') {
        const side = x < 0 ? 0 : 1, at = this.context.currentTime + wait, leads = at > this.led[side] + LEADS;
        if (leads) this.led[side] = at;
        // Those behind sound darker too, so a crowd of fans flutters where it would melt into one hiss.
        this.shot(kind, pan(x), leads ? power : BEHIND * power, (0.74 + 0.6 * size) * (leads ? 1 : 0.8), wait);
      }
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
