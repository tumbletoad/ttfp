// Fireworks laid in the hearth. Each piece is a light body that falls among the wood and waits.
// Its fuse warms with whatever touches it and catches only from real heat. From there each kind
// has its own timing. All of it follows the fire's fixed steps and draws from a seed of its own,
// so an ordinary fire never notices, and the same throws give the same show.
//
// This file knows no GPU and no sound. Each step leaves `emits` for the particles, `lamps` for the
// light on the hearth, `gusts` for the gas, `cues` and `hums` for the ear, and blasts for the wood.

import { FLOOR, SLANT, VIEW_HEIGHT } from './camera';
import { DT } from './grid';
import { type Key, placeSeed, Rng } from './rng';
import type { V3 } from './scene';

export const FIREWORKS = ['cracker', 'bigcracker', 'string', 'spinner', 'fountain', 'rocket', 'cake', 'candle', 'peacock'] as const;
export type Firework = (typeof FIREWORKS)[number];

/** At most this many pieces lie in the hearth, and this many shots fly at once. */
export const MAX_PIECES = 20;
const MAX_SHELLS = 40;
/** So many lanterns of each finale open undisturbed. */
const LEAST = 3;
/** What one step hands to the particles, the light and the gas. */
export const MAX_EMITS = 64;
export const MAX_LAMPS = 8;
export const MAX_GUSTS = 4;

/** Kinds of particles, as show.wgsl names them. */
export const SPARK = 1, STAR = 2, SMOKE = 3, GLINT = 4, FLASH = 5, PAPER = 6, COMET = 7;

/** A fuse this hot catches, kelvin. Its thin end follows the heat around it within this many seconds. */
const CATCHES = 560;
const WARMS = 1.5;
const ROOM = 300;

interface Shape {
  /** Between the centers of its two round ends, and their radii, meters. */
  length: number;
  foot: number;
  head: number;
  /** How heavy it is next to a small cracker. */
  weight: number;
  /** How hard a low center of gravity rights it, in shares of gravity. Zero lies as it falls. */
  stands: number;
  /** Seconds from a lit fuse to the first shot. */
  fuse: number;
  /** Where the fuse leaves the body, from foot to head, and how long it is. */
  root: number;
  tail: number;
}

export const SHAPES: Record<Firework, Shape> = {
  cracker: { length: 0.049, foot: 0.0088, head: 0.0088, weight: 1, stands: 0, fuse: 1.7, root: 1.19, tail: 0.024 },
  bigcracker: { length: 0.053, foot: 0.0175, head: 0.0175, weight: 3.6, stands: 0, fuse: 2.1, root: 1.32, tail: 0.032 },
  string: { length: 0.064, foot: 0.0165, head: 0.0165, weight: 2.5, stands: 0, fuse: 1.3, root: 1.22, tail: 0.026 },
  spinner: { length: 0.024, foot: 0.0135, head: 0.0135, weight: 1.2, stands: 0, fuse: 1.1, root: 0.5, tail: 0.022 },
  fountain: { length: 0.066, foot: 0.021, head: 0.0085, weight: 4, stands: 0.85, fuse: 1.4, root: 1.1, tail: 0.022 },
  rocket: { length: 0.128, foot: 0.004, head: 0.0125, weight: 2, stands: 0.7, fuse: 1.3, root: 0.52, tail: 0.022 },
  cake: { length: 0.018, foot: 0.03, head: 0.028, weight: 9, stands: 0.95, fuse: 1.8, root: 0.35, tail: 0.03 },
  candle: { length: 0.102, foot: 0.0105, head: 0.0105, weight: 2.2, stands: 0.7, fuse: 1.5, root: 1.1, tail: 0.032 },
  peacock: { length: 0.03, foot: 0.022, head: 0.026, weight: 6, stands: 0.95, fuse: 1.6, root: 0.1, tail: 0.03 },
};

export type State = 'ready' | 'lit' | 'firing' | 'spent';

export interface Piece {
  readonly id: number;
  readonly kind: Firework;
  state: State;
  /** Foot and head, now and a step ago. */
  a: V3;
  b: V3;
  was: { a: V3; b: V3 };
  va: V3;
  vb: V3;
  /** What the end of the fuse holds: its heat, and seconds of water still to dry. */
  kelvin: number;
  wet: number;
  /** Seconds of fuse left. Then seconds it has waited, since the first shot, or since the last. */
  left: number;
  age: number;
  shots: number;
  next: number;
  /** The turn of a spinning piece, radians. */
  spin: number;
  /** The sparks its fuse spits. */
  spit: Track;
  /** In a hand. It follows the pointer and falls once let go. */
  held: boolean;
  touched: boolean;
  /** Whether it rests on the hearth or on wood, not just on other pieces. */
  stood: boolean;
  /** Set while it is squeezed from two sides: where it had the most room, how much it overlapped there, and for how many passes it found no better place. */
  pin?: { a: V3; b: V3; least: number; tries: number; free: number };
  readonly rng: Rng;
  hue: number;
}

export interface Emit {
  kind: number;
  count: number;
  at: V3;
  /** The speed every particle shares, then a cone around `dir` with this cosine of its half angle. Past 1 it is a ring, flat at 2. */
  drift: V3;
  dir: V3;
  cone: number;
  speed: [number, number];
  life: [number, number];
  color: V3;
  /** What the tail cools to. */
  tint: V3;
  size: number;
  drag: number;
  /** A share of gravity. The stars of a miniature burst would drop at once with all of it. */
  weight: number;
  /** Seconds of flight that show behind it. */
  tail: number;
  spread: number;
  /** Seconds it stands for, and the way back to where its source was then. */
  span: number;
  back: V3;
  track?: Track;
  /** Keeps its place until it has burned out. A jet can spare its last sparks. A flower cannot, and a glint lights up only at its end. */
  keep?: boolean;
}

/** What throws a little every step. In a crowd it may wait a few, and then covers the whole way since. */
interface Track { from?: V3; steps: number }

/** `spread` is how far apart the lights are that this one stands for. `reach` keeps a bright one to its own corner of the hearth, meters. */
export interface Lamp { at: V3; color: V3; power: number; spread?: number; reach?: number }
export interface Gust { at: V3; power: number; big?: boolean }
/** `shut` is how much wood stands around it, from 0 in the open to 1. */
export type Cue = { kind: 'light' | 'land' | 'bang' | 'boom' | 'snap' | 'launch' | 'loft' | 'rush' | 'rise' | 'burst' | 'crackle' | 'out'; x: number; power: number; size?: number; shut?: number };
export interface Hum { id: number; kind: 'fuse' | 'fountain' | 'spin'; x: number; level: number; pitch?: number }

/** What the pieces meet: the stone and coals, the wood, and how hot it is at a point. */
export interface Hearth {
  half: number;
  floor(x: number, z: number): number;
  press(p: V3, r: number): { depth: number; out: V3 } | undefined;
  heat(p: V3): number;
  blast(at: V3, power: number, big?: boolean): void;
  /** Something comes down hard on the coals, 1 for a cake from a hand's height. */
  thud(at: V3, power: number): void;
}

const GRAVITY = 9.81;
/** How the comets of a peacock fly: their pull down, in shares of gravity, and how the air slows them. */
const PLUME = { weight: 0.075, drag: 2.4 };
const SUBSTEPS = 3;
const FRONT = 0.17, BACK = -0.165;
const FRICTION = 0.62, BOUNCE = 0.32;
/** Rough coals give way under a piece and hold it. */
const COALS = { friction: 1.6, bounce: 0.08, grip: 0.12 };
/** How far paper and feet stick out beyond the round body a piece falls with, how far one pass slides it out of another, and how little holds it there. */
const GIRTH = 1.2, SLIDES = 0.0005, SLICK = 0.15;
/** How far a gap that is too narrow may still push a piece in one go while it holds it, in meters. */
const WEDGED = 0.008;
/** A squeezed piece that finds no more room in this many passes stays where it had the most. */
const TRIES = 20 * SUBSTEPS;
/** One that gets farther than this from there, in meters, is on its way somewhere. */
const ROAMS = 0.045;
/** Two pieces that meet faster than this trade speed. Below it one only settles against the other. */
const CALM = 1.2;
/** How fast a blast right beside a firecracker throws it, the most any number of them can, and how far they reach, as for the wood. */
const SHAKE = { throw: 1.4, most: 2.4, least: 0.12, near: 0.07, far: 0.3 };
/** Seconds a spinner turns before it lifts off. */
const LIFTS = 0.45;
/** Spent casings char, then crumble within this many seconds. */
export const CRUMBLES = 9;

const add = (a: V3, b: V3, k = 1): V3 => [a[0] + k * b[0], a[1] + k * b[1], a[2] + k * b[2]];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const size = (v: V3): number => Math.sqrt(dot(v, v));
const norm = (v: V3): V3 => { const s = size(v) || 1; return [v[0] / s, v[1] / s, v[2] / s]; };
const mix = (a: V3, b: V3, t: number): V3 => [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])];
const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
/** The ways out of the pile: toward the viewer, up, and to the sides. */
const WAYS: V3[] = ([[0, SLANT, 1], [0, 1, 0.3], [-0.8, 0.4, 0.6], [0.8, 0.4, 0.6], [-1, 0.2, 0], [1, 0.2, 0]] as V3[]).map(norm);
/** How much wood stands around a point. What hides it from the viewer counts for half. */
const shut = (at: V3, world: Hearth): number => {
  const [front, ...rest] = WAYS.map(way => [0.02, 0.045, 0.07, 0.1, 0.14].some(d => world.press(add(at, way, d), 0.002)));
  return (front ? 0.5 : 0) + 0.5 * rest.filter(Boolean).length / rest.length;
};
const UP: V3 = [0, 1, 0];
const NONE: V3 = [0, 0, 0];
const SIDE: V3 = [0.55, 0.35, 0.76];

// Colors in linear light. Deep on their own, they turn pale where they crowd.
const GOLD: V3 = [1.0, 0.41, 0.07], GRAIN: V3 = [0.36, 0.042, 0.002], ORANGE: V3 = [1.0, 0.27, 0.03], EMBER: V3 = [0.62, 0.11, 0.008];
const SILVER: V3 = [0.86, 0.86, 1.0], CRIMSON: V3 = [1.0, 0.035, 0.05], GREEN: V3 = [0.08, 1.0, 0.16];
const BLUE: V3 = [0.07, 0.19, 1.0], VIOLET: V3 = [0.52, 0.1, 1.0], AQUA: V3 = [0.04, 0.8, 0.86], PINK: V3 = [1.0, 0.1, 0.46];
const RICH = [CRIMSON, GREEN, BLUE, VIOLET, AQUA, PINK];

interface Shell {
  at: V3;
  v: V3;
  /** Its own pull down and seconds until it opens. */
  weight: number;
  left: number;
  burst?: Burst;
  trail: V3;
  thick: number;
  /** The light of its trail comes up as it leaves the tube. */
  glow: number;
  /** A star of a Roman candle burns down over this many seconds while the air slows it. */
  burns?: number;
  /** A comet of a peacock draws a golden feather and glitters where it ends. */
  feather?: boolean;
  /** What becomes of the last one sinks like a leaf, swaying from here, radians. Two of them sizzle, under numbers of their own. */
  sways?: number;
  id?: number;
  /** In a full sky it makes way, every second one at once and the others after their opening. */
  spare?: boolean;
  brush: Track;
  dust: Track;
}

interface Burst {
  shape: 'peony' | 'willow' | 'ring' | 'crackle' | 'weep' | 'eye';
  color: V3;
  second?: V3;
  power: number;
}

interface Shot { at: number; lean: number; speed: number; burst?: Burst; trail: V3; thick?: number }

/** The cake's show: single flowers across the hearth, crossing pairs that crackle, a breath, then the crown. */
function program(rng: Rng): Shot[] {
  const first = Math.floor(rng.uniform(0, RICH.length));
  const rich = (i: number): V3 => RICH[(first + i) % RICH.length];
  const shots: Shot[] = [];
  const side = rng.uniform(0, 1) < 0.5 ? -1 : 1;
  for (let i = 0; i < 5; i++) {
    shots.push({ at: 0.46 * i + rng.uniform(-0.03, 0.03), lean: side * (0.34 - 0.17 * i), speed: rng.uniform(0.94, 1.03),
      burst: { shape: i === 2 ? 'ring' : 'peony', color: rich(i), power: 0.8 }, trail: SILVER });
  }
  for (let i = 0; i < 3; i++) for (const s of [-1, 1]) {
    shots.push({ at: 2.85 + 0.55 * i + (s > 0 ? 0.05 : 0), lean: s * (0.18 + 0.1 * i), speed: 0.88 + 0.07 * i,
      burst: { shape: 'crackle', color: i % 2 ? SILVER : GOLD, second: rich(i + 1), power: 0.7 }, trail: rich(i + 1) });
  }
  const crown = 5.35;
  for (let i = 0; i < 5; i++) {
    shots.push({ at: crown + 0.11 * i, lean: side * (-0.36 + 0.18 * i), speed: 0.9 + 0.05 * (i % 2),
      burst: { shape: 'peony', color: rich(i + 2), second: SILVER, power: 0.75 }, trail: GOLD });
  }
  for (const lean of [-0.2, 0.2, 0]) {
    shots.push({ at: crown + 1.05 + (lean ? 0 : 0.34), lean, speed: lean ? 1 : 1.12,
      burst: { shape: 'willow', color: GOLD, second: lean ? undefined : rich(4), power: lean ? 0.95 : 1.25 }, trail: GOLD, thick: 1.5 });
  }
  return shots.sort((a, b) => a.at - b.at);
}

/** The Roman candle's show: one star after another, never two of a color in a row, at the uneven pace of a fuse that burns
 *  through packed layers. One of them comes hard on the heels of another. After a longer breath the last one opens. */
function stars(rng: Rng): Shot[] {
  const first = Math.floor(rng.uniform(0, RICH.length)), twin = 2 + Math.floor(rng.uniform(0, 3)), shots: Shot[] = [];
  let at = 0.35;
  for (let i = 0; i < 7; i++) {
    shots.push({ at, lean: rng.uniform(-0.05, 0.05), speed: rng.uniform(0.93, 1.07), trail: RICH[(first + i) % RICH.length] });
    at += i + 1 === twin ? rng.uniform(0.3, 0.4) : rng.uniform(0.95, 1.45);
  }
  shots.push({ at: at + 0.55, lean: 0, speed: 1, trail: RICH[(first + 7) % RICH.length], thick: 1.3, burst: { shape: 'weep', color: RICH[(first + 7) % RICH.length], power: 0.6 } });
  return shots;
}

/** The peacock's show: a fan drawn from one side to the other and back, a pair at a time from the edges in, a breath, then the
 *  whole tail at once with an eye on every feather. `lean` is the place in the fan, from -1 to 1. */
function feathers(rng: Rng): Shot[] {
  const first = Math.floor(rng.uniform(0, RICH.length)), side = rng.uniform(0, 1) < 0.5 ? -1 : 1, shots: Shot[] = [];
  const rich = (i: number): V3 => RICH[(first + i) % RICH.length];
  for (let i = 0; i < 7; i++) shots.push({ at: 0.3 + 0.17 * i + rng.uniform(-0.02, 0.02), lean: side * (i / 3 - 1), speed: rng.uniform(0.8, 0.86), trail: rich(0) });
  for (let i = 0; i < 7; i++) shots.push({ at: 2.35 + 0.14 * i + rng.uniform(-0.02, 0.02), lean: side * (1 - i / 3), speed: rng.uniform(0.9, 0.96), trail: rich(2) });
  for (let i = 0; i < 3; i++) for (const s of [-1, 1]) shots.push({ at: 4.2 + 0.3 * i + (s > 0 ? 0.04 : 0), lean: s * (0.9 - 0.32 * i), speed: 0.88 + 0.05 * i, trail: rich(s > 0 ? 3 : 4) });
  for (let i = 0; i < 9; i++) shots.push({ at: 6.5, lean: (i - 4) / 4, speed: 1, trail: rich(5), thick: 1.3, burst: { shape: 'eye', color: rich(5), second: rich(1), power: 0.5 } });
  return shots.sort((a, b) => a.at - b.at);
}

/** Where from foot to head a piece comes closest to a point, and how thick it is there. */
const along = (a: V3, b: V3, to: V3): number => {
  const d = sub(b, a);
  return clamp(dot(sub(to, a), d) / (dot(d, d) || 1), 0, 1);
};
const thick = ({ kind }: Piece, u: number): number => GIRTH * (SHAPES[kind].foot + u * (SHAPES[kind].head - SHAPES[kind].foot));
const pace = (p: Piece): number => Math.max(Math.hypot(p.va[0], p.va[1], p.va[2]), Math.hypot(p.vb[0], p.vb[1], p.vb[2]));
/** Knock a piece at a point from foot to head. Off the middle that turns it, a short one less. */
const nudge = (p: Piece, u: number, way: V3, speed: number): void => {
  const lever = (u - 0.5) * Math.min(1, SHAPES[p.kind].length / 0.1);
  p.va = add(p.va, way, speed * (1 - 2 * lever));
  p.vb = add(p.vb, way, speed * (1 + 2 * lever));
};
/** Whether it lies there for others to rest on. */
const solid = (p: Piece): boolean => !p.held && (p.state !== 'firing' || (p.kind !== 'rocket' && p.kind !== 'spinner'));

/** Above these levels the picture softens the light and thins the sparks. */
const ALONE = 0.14, MANY = 560;

export class Fireworks {
  readonly pieces: Piece[] = [];
  readonly shells: Shell[] = [];
  readonly emits: Emit[] = [];
  readonly gusts: Gust[] = [];
  readonly lamps: Lamp[] = [];
  readonly cues: Cue[] = [];
  /** What the hand made heard since the last step. The next one passes it on. */
  private readonly late: Cue[] = [];
  readonly hums: Hum[] = [];
  private readonly rng: Rng;
  private readonly flashes: { at: V3; color: V3; power: number; fades: number; swells: number; shown: number; fresh: boolean; reach?: number }[] = [];
  private readonly programs = new Map<number, Shot[]>();
  /** How much light lately flashed. */
  private dazzle = 0;
  /** What the flashes together gave on average lately. */
  private glare = 0;
  /** How many pieces go off or just did. */
  private busy = 0;
  /** The most orders one step lately asked for, before the cut. */
  private asked = 0;
  /** What the steady lights together gave on average lately. */
  private level = 0;
  /** Sparks and stars that lately flew off. */
  private spray = 0;
  /** How bright the ones in the air look. Many at once share a picture's worth of light. */
  exposure = 1;
  /** How far the picture leaves room beside one flower, from 0.5 on a phone held upright to 1. */
  private wide = 1;
  private made = 0;
  private leaves = 0;
  private torch?: { x: number; y: number };
  /** Steps for which particles can still be in the air. */
  private airborne = 0;

  constructor(private readonly key: Key) {
    this.rng = new Rng(placeSeed(key, 1, 23));
  }

  /** Whether anything lies, flies or glows, so a step has work. */
  get active(): boolean {
    return this.pieces.length > 0 || this.shells.length > 0 || this.airborne > 0 || this.late.length > 0;
  }

  /** Whether anything burns, so the air must keep moving. */
  get burning(): boolean {
    return this.shells.length > 0 || this.pieces.some(p => p.state === 'lit' || p.state === 'firing');
  }

  /** Whether particles are in the air. */
  get flying(): boolean {
    return this.airborne > 0;
  }

  /** Lay a new piece at a point, unlit. Undefined once the hearth holds enough. */
  add(kind: Firework, at: V3, v: V3 = NONE, held = false): Piece | undefined {
    if (this.pieces.length >= MAX_PIECES) {
      const spent = this.pieces.findIndex(p => p.state === 'spent');
      if (spent < 0) return undefined;
      this.pieces.splice(spent, 1);
    }
    const id = ++this.made, rng = new Rng(placeSeed(this.key, id, 29));
    const { length, stands } = SHAPES[kind];
    // A standing piece arrives nearly upright. The rest tumble.
    const lean = stands ? rng.uniform(-0.14, 0.14) : rng.uniform(-1.2, 1.2), turn = rng.uniform(-0.5, 0.5);
    const axis: V3 = [Math.sin(lean) * Math.cos(turn), Math.cos(lean), Math.sin(lean) * Math.sin(turn)];
    const a = add(at, axis, -length / 2), b = add(at, axis, length / 2);
    const roll = stands || held ? 0 : rng.uniform(-5, 5) * length;
    const piece: Piece = {
      id, kind, state: 'ready', a, b, was: { a, b }, va: add(v, [-roll, 0, 0]), vb: add(v, [roll, 0, 0]),
      kelvin: ROOM, wet: 0, left: SHAPES[kind].fuse * rng.uniform(0.88, 1.15), age: 0, shots: 0, next: 0, spin: rng.uniform(0, 6.28), spit: { steps: 0 },
      held, touched: false, stood: false, rng, hue: Math.floor(rng.uniform(0, RICH.length)),
    };
    // A fan shows its face.
    if (kind === 'peacock') piece.spin = 0.06 * (piece.spin - 3.14);
    this.pieces.push(piece);
    return piece;
  }

  /** Take every piece and shell away at once. */
  clear(): void {
    this.pieces.length = this.shells.length = this.airborne = 0;
    this.programs.clear();
  }

  remove(id: number): boolean {
    const i = this.pieces.findIndex(p => p.id === id);
    if (i < 0) return false;
    this.pieces.splice(i, 1);
    this.programs.delete(id);
    return true;
  }

  /** How near the viewer a piece shows at a point of the picture, with some slack around it. */
  face(p: Piece, x: number, y: number, slack = 0.008): number | undefined {
    const { foot, head } = SHAPES[p.kind];
    const ax = p.a[0], ay = p.a[1] - SLANT * p.a[2], dx = p.b[0] - ax, dy = p.b[1] - SLANT * p.b[2] - ay;
    const u = clamp(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1), 0, 1), r = foot + u * (head - foot);
    const across = x - ax - u * dx, up = y - ay - u * dy, lean = 1 + SLANT * SLANT;
    if (Math.hypot(across, up) >= r + slack) return undefined;
    // Where the line of sight meets the round body.
    const round = Math.sqrt(Math.max(0, lean * (r * r - across * across) - up * up));
    return p.a[2] + u * (p.b[2] - p.a[2]) + (round - SLANT * up) / lean;
  }

  /** The piece shown at a point of the picture, the nearest to the viewer first. What stands at depth `wood` hides those behind it. */
  pick(x: number, y: number, slack?: number, wood = -Infinity): Piece | undefined {
    let found: Piece | undefined, front = wood;
    for (const p of this.pieces) {
      const z = this.face(p, x, y, slack);
      if (z !== undefined && z > front) {
        front = z;
        found = p;
      }
    }
    return found;
  }

  /** Carry a held piece to a point. */
  carry(id: number, to: V3): boolean {
    const p = this.pieces.find(q => q.id === id && q.held);
    if (!p) return false;
    const mid = mix(p.a, p.b, 0.5), step = sub(to, mid);
    // The hand leads. The body follows within a few steps and swings behind it.
    const v: V3 = [step[0] * 24, step[1] * 24, step[2] * 24], fast = size(v), k = fast > 6 ? 6 / fast : 1;
    p.va = p.vb = [v[0] * k, v[1] * k, v[2] * k];
    return true;
  }

  release(id: number, v: V3): boolean {
    const p = this.pieces.find(q => q.id === id && q.held);
    if (!p) return false;
    p.held = false;
    this.pieces.push(...this.pieces.splice(this.pieces.indexOf(p), 1));
    const roll = SHAPES[p.kind].stands ? 0 : 0.09 * size(v);
    p.va = add(v, [-roll, 0, 0]);
    p.vb = add(v, [roll, 0, 0]);
    return true;
  }

  /** Water around a point of the picture puts out a fuse and leaves it damp. A burning charge ignores it. */
  douse(x: number, y: number, reach: number): void {
    for (const p of this.pieces) {
      const tip = this.tip(p);
      if (Math.hypot(tip[0] - x, tip[1] - SLANT * tip[2] - y) > reach) continue;
      p.kelvin = ROOM;
      p.wet = Math.min(5, p.wet + 0.25);
      if (p.state === 'lit') {
        p.state = 'ready';
        this.late.push({ kind: 'out', x: tip[0], power: 0.6 });
      }
    }
  }

  axis(p: Piece): V3 {
    return norm(sub(p.b, p.a));
  }

  /** Where the fuse leaves the body: at the end, or from a side turned to the viewer. */
  root(p: Piece): V3 {
    const { root, length, foot } = SHAPES[p.kind], from = add(p.a, this.axis(p), root * length);
    return root > 0.99 && p.kind !== 'candle' ? from : add(from, SIDE, p.kind === 'rocket' ? 0.009 : 0.85 * foot);
  }

  /** Where the fuse burns now. */
  tip(p: Piece): V3 {
    const { root, tail } = SHAPES[p.kind];
    // The cord of a Roman candle hangs over the rim, down to where the flames are.
    const way = p.kind === 'candle' ? norm(add(SIDE, this.axis(p), -2)) : root > 0.99 ? this.axis(p) : SIDE;
    return add(this.root(p), way, tail * this.fuse(p));
  }

  /** The share of its fuse that is left. One that went out keeps what it had. */
  fuse(p: Piece): number {
    return clamp(p.left / SHAPES[p.kind].fuse, 0, 1);
  }

  /** Whether flame reaches a piece at a point of the picture, as from the torch: the fuse, or any part of so small a body. */
  touches(p: Piece, x: number, y: number, reach: number): boolean {
    const tip = this.tip(p);
    const near = (q: V3) => Math.hypot(q[0] - x, q[1] - SLANT * q[2] - y) < reach;
    return near(tip) || near(p.a) || near(p.b) || near(mix(p.a, p.b, 0.5));
  }

  /** Heat that other fireworks throw at a point. */
  private sparked(q: V3, but: Piece): number {
    let hot = 0;
    for (const p of this.pieces) {
      if (p === but) continue;
      if (p.state === 'lit') {
        hot = Math.max(hot, 1100 * (1 - size(sub(this.tip(p), q)) / 0.022));
      } else if (p.state === 'firing') {
        // Its sparks rain on whatever lies close around it.
        const u = along(p.a, p.b, q), away = Math.max(0, size(sub(q, mix(p.a, p.b, u))) - thick(p, u));
        hot = Math.max(hot, 1500 * (1 - away / 0.1));
        if (p.kind !== 'fountain') continue;
        const d = sub(q, p.b), up = dot(d, this.axis(p)), off = Math.sqrt(Math.max(0, size(d) ** 2 - up * up));
        if (up > 0 && up < 0.22) hot = Math.max(hot, 1500 * (1 - off / (0.025 + 0.22 * up)));
      }
    }
    return hot;
  }

  /** From 0 while one goes off to 1 for three or more. */
  private get crowd(): number { return clamp((this.busy - 1) / 2, 0, 1); }

  /** One fixed step. The torch lights what it plays on. */
  step(world: Hearth, torch?: { x: number; y: number }): void {
    this.torch = torch;
    this.emits.length = this.gusts.length = this.cues.length = this.hums.length = this.lamps.length = 0;
    this.cues.push(...this.late.splice(0));
    if (this.airborne) this.airborne--;
    this.dazzle *= Math.exp(-DT / 0.55);
    this.wide = clamp(world.half / 0.42, 0.5, 1);
    for (const p of [...this.pieces]) this.live(p, world);
    this.fly(world);
    this.busy = Math.max(this.busy * Math.exp(-DT / 0.5), this.pieces.filter(p => p.state === 'firing').length);
    this.shine();
    if (this.emits.length) this.airborne = Math.ceil(4.2 / DT);
    this.asked = Math.max(this.asked * Math.exp(-DT / 0.5), this.emits.length);
    if (this.emits.length > MAX_EMITS) {
      const rank = (e: Emit) => {
        if (e.kind === FLASH || e.kind === COMET) return 1e6;
        if (e.kind === SMOKE) return 0;
        // A flower or an eye leaves with all its colors.
        if (e.keep && e.count > 2) return 1e5 + e.count;
        if (!e.track) return 1e3 + e.count;
        // After three missed steps, put a trail ahead of steady jets but behind the larger bursts.
        return e.track.steps >= 4 ? 1e3 + 12 : e.track.steps + e.count / 100;
      };
      this.emits.sort((a, b) => rank(b) - rank(a)).length = MAX_EMITS;
    }
    for (const { track } of this.emits) if (track) {
      track.from = undefined;
      track.steps = 0;
    }
    this.expose();
    if (this.gusts.length > MAX_GUSTS) this.gusts.length = MAX_GUSTS;
    // Many blasts that all shove the flames would make the whole fire heave.
    for (const g of this.gusts) g.power *= 1 - 0.75 * this.crowd;
  }

  /** A blast shoves the wood and the pieces around it. A light one flies farther. */
  private blast(world: Hearth, at: V3, power: number, wood = power, big = false): void {
    // Push a little below the big cracker so logs hop instead of sliding off the bed.
    world.blast(big ? add(at, UP, -0.02) : at, wood, big);
    for (const q of this.pieces) {
      if (!solid(q)) continue;
      const u = along(q.a, q.b, at), away = sub(mix(q.a, q.b, u), at), span = size(away) || 1;
      const gap = Math.max(0, span - thick(q, u)) / (big ? 2 : 1);
      if (gap >= SHAKE.far) continue;
      const far = gap / SHAKE.far, pressure = power * (1 - far * far * (3 - 2 * far)) / (1 + (gap / SHAKE.near) ** 2);
      const speed = SHAKE.throw * pressure / Math.sqrt(SHAPES[q.kind].weight);
      // Too weak to lift it off its place.
      if (speed < SHAKE.least) continue;
      // The hearth throws it up and out toward the viewer. Behind the logs it would push them off the bed.
      const push: V3 = [0.7 * away[0] / span, 0.75 * away[1] / span + 0.75, 0.35 * away[2] / span + 0.3];
      nudge(q, u, push, Math.min(speed, Math.max(0, SHAKE.most - size(mix(q.va, q.vb, 0.5))) / size(push)));
    }
  }

  private live(p: Piece, world: Hearth): void {
    p.was = { a: p.a, b: p.b };
    if (p.kind === 'rocket' && p.state === 'firing') return this.soar(p, world);
    this.move(p, world);
    if (p.state === 'ready') {
      p.age = p.held ? 0 : p.age + DT;
      this.warm(p, world);
    }
    else if (p.state === 'lit') this.fizz(p, world);
    else if (p.state === 'firing') this.fire(p, world);
    else if ((p.age += DT) > CRUMBLES) this.remove(p.id);
  }

  /** The two ends fall, stay their distance apart and rest on whatever they meet. */
  private move(p: Piece, world: Hearth): void {
    const { length, foot, head, weight, stands } = SHAPES[p.kind], dt = DT / SUBSTEPS;
    // The last to arrive gives way. Those that lie there only make room for one that stays stuck between them.
    const rank = this.pieces.indexOf(p), by: { q: Piece; a: V3; d: V3; long: number; foot: number; flare: number; older: boolean; still: boolean }[] = [];
    if (solid(p)) this.pieces.forEach((q, i) => {
      if (i === rank || (i > rank && q.age < 0.7) || !solid(q)) return;
      const { length: far, foot, head } = SHAPES[q.kind], d = sub(q.b, q.a);
      if (size(sub(p.a, q.a)) < length + far + 0.08 + DT * size(p.va)) by.push({ q, a: q.a, d, long: dot(d, d) || 1, foot: GIRTH * foot, flare: GIRTH * (head - foot), older: i < rank, still: pace(q) < 0.1 });
    });
    const turn = 2.4 * p.id;
    // The rim of a wheel in flight runs faster than it slides. Friction works along the turn then and hardly holds it back.
    const flies = p.kind === 'spinner' && p.state === 'firing' && p.age > LIFTS, rim = flies ? 0.6 : 0;
    let hit = this.knock(p, by), deep = 0;
    for (let n = 0; n < SUBSTEPS; n++) {
      const from: [V3, V3] = [p.a, p.b];
      if (!p.held) {
        p.va = add(p.va, UP, -GRAVITY * dt);
        // Ballast in the foot pulls the head upright. It works on the ground, not in flight. A thin one cannot stand on another piece.
        p.vb = add(p.vb, UP, (stands && (foot < 0.012 ? p.stood : p.touched) ? stands : -1) * GRAVITY * dt);
        const drag = Math.exp(-(p.touched ? 2.5 : 0.5) * dt);
        p.va = [p.va[0] * drag, p.va[1] * drag, p.va[2] * drag];
        p.vb = [p.vb[0] * drag, p.vb[1] * drag, p.vb[2] * drag];
      }
      const ends: [V3, V3] = [add(p.a, p.va, dt), add(p.b, p.vb, dt)];
      const speeds: [V3, V3] = [p.va, p.vb], marks: { end: number; out: V3; soft?: boolean; slick?: boolean; rides?: number }[] = [];
      const heavy = stands ? 0.25 : 0.5;
      let loose = p.held;
      // What still pushes in the last pass, the least and the most along each axis.
      const low: V3 = [0, 0, 0], high: V3 = [0, 0, 0];
      let buried = 0, tight = 0;
      p.touched = p.stood = false;
      for (let i = 0; i < 4; i++) {
        const d = sub(ends[1], ends[0]), s = size(d) || 1e-6, k = (s - length) / s;
        ends[0] = add(ends[0], d, heavy * k);
        ends[1] = add(ends[1], d, -(1 - heavy) * k);
        const shove = (u: number, out: V3, depth: number, how: { soft?: boolean; slick?: boolean; rides?: number } = {}): void => {
          const w = u * u + (1 - u) * (1 - u), by = how.slick ? Math.min(depth, SLIDES) : depth;
          ends[0] = add(ends[0], out, by * (1 - u) / w);
          ends[1] = add(ends[1], out, by * u / w);
          p.touched = true;
          p.stood ||= !how.slick;
          if (i === 3) for (let k = 0; k < 3; k++) [low[k], high[k]] = [Math.min(low[k], out[k]), Math.max(high[k], out[k])];
          if (i) return;
          tight += depth;
          if (u < 0.6) marks.push({ end: 0, out, ...how });
          if (u > 0.4) marks.push({ end: 1, out, ...how });
        };
        // The middle rests on wood and on other pieces too. What pushes it moves both ends. A rocket is so long that a log fits between points that lie farther apart.
        for (const u of length > 0.1 ? [0, 1, 0.25, 0.5, 0.75] : [0, 1, 0.5]) {
          const at = mix(ends[0], ends[1], u), r = foot + u * (head - foot);
          const wood = world.press(at, r);
          if (wood) {
            if (i === 3) buried = Math.max(buried, wood.depth);
            shove(u, wood.out, Math.min(wood.depth, 0.02));
          }
          // Most are out of reach, so this counts in plain numbers until two touch.
          for (const { q, a, d, long, foot, flare, older, still } of by) {
            const x = at[0] - a[0], y = at[1] - a[1], z = at[2] - a[2], v = clamp((x * d[0] + y * d[1] + z * d[2]) / long, 0, 1);
            const gx = x - v * d[0], gy = y - v * d[1], gz = z - v * d[2], room = (GIRTH * r + foot + v * flare) * (older ? 1 : 0.85);
            if (gx * gx + gy * gy + gz * gz >= room * room) continue;
            const gap: V3 = [gx, gy, gz], depth = room - size(gap);
            loose ||= depth > SLIDES;
            // One right on top of another slips off, each to a side of its own.
            const above = 1 - Math.hypot(gx, gz) / (size(gap) || 1);
            const out = norm(add(norm(gap), [Math.cos(turn), 0, 0.6 * Math.sin(turn)], 0.35 * above)), rides = still ? 0 : dot(mix(q.va, q.vb, v), out);
            shove(u, out, depth, { slick: true, rides });
          }
          const ground = world.floor(at[0], at[2]), sunk = ground + r - at[1];
          if (sunk > 0) shove(u, UP, sunk, { soft: ground > FLOOR + 0.008 });
          const wall = Math.max(0.03, world.half - 0.012 - r);
          if (Math.abs(at[0]) > wall) shove(u, [-Math.sign(at[0]), 0, 0], Math.abs(at[0]) - wall);
          if (at[2] > FRONT) shove(u, [0, 0, -1], at[2] - FRONT);
          else if (at[2] < BACK) shove(u, [0, 0, 1], BACK - at[2]);
        }
      }
      // Stop a wedged piece from rattling, but let the solver keep pushing it out of deep contact with wood. A wheel in flight works itself free.
      // Wood answers with one log at a time, so three logs around a piece rarely all push within one step. Being that deep after every correction tells as much.
      const slow = pace(p) < 0.3, squeezed = buried >= 0.004 || high.some((v, k) => v > 0.5 && low[k] < -0.5);
      if (!flies && !loose && buried < 0.004 && slow && squeezed && ends.every((e, k) => size(sub(e, from[k])) < WEDGED)) {
        p.va = p.vb = [0, 0, 0];
        if (p.pin) [p.pin.a, p.pin.b] = [p.a, p.b];
        continue;
      }
      // One squeezed harder than that jumps from side to side for as long as the wood stays. It tries for a moment and then keeps its best place. It starts over if that is tighter once it lies still, or when something moves onto it, knocks it away or makes room. Speed while it tries comes from the jumping itself.
      const free = squeezed ? 0 : (p.pin?.free ?? Infinity) + 1;
      if (p.held || flies || (!slow && p.a === p.pin?.a) || free > 8 || (p.pin && size(sub(p.a, p.pin.a)) > ROAMS)) p.pin = undefined;
      else if (!p.pin || tight < 0.95 * p.pin.least) p.pin = { a: from[0], b: from[1], least: tight, tries: 0, free };
      else {
        const { a, b, least, tries } = p.pin;
        p.pin.free = free;
        p.pin.tries++;
        if (tries >= TRIES && p.a === a && tight > 1.1 * least + SLIDES) p.pin = undefined;
        else if (tries >= TRIES) {
          [p.a, p.b] = [a, b];
          p.va = p.vb = [0, 0, 0];
          continue;
        }
      }
      const next = ends.map((e, i): V3 => {
        const v = sub(e, from[i]);
        return [v[0] / dt, v[1] / dt, v[2] / dt];
      }) as [V3, V3];
      let most = Math.max(0.15, size(p.va), size(p.vb));
      for (const { end, out, soft, slick, rides = 0 } of marks) {
        const v = next[end], before = speeds[end];
        const into = before[0] * out[0] + before[1] * out[1] + before[2] * out[2] - rides;
        const off = v[0] * out[0] + v[1] * out[1] + v[2] * out[2] - rides;
        const slip = add(v, out, -off - rides), s = size(slip);
        // Friction holds up to its share of the push, and a small constant share so a round body stops rolling.
        const hold = soft ? COALS.friction * Math.max(0, off - into) + COALS.grip : (slick ? SLICK : FRICTION) * Math.max(0, off - into) + 0.02;
        const grip = s > 0 ? Math.max(0, 1 - hold / Math.hypot(s, rim)) : 0;
        // What holds takes back the slide of this step too, or a piece would creep down every slope. One that still lies in another lets go.
        if (!grip && !loose) ends[end] = add(ends[end], slip, -dt);
        next[end] = add([slip[0] * grip, slip[1] * grip, slip[2] * grip], out, rides + (into < -0.25 ? -(soft ? COALS.bounce : BOUNCE) * into : Math.min(off, Math.max(0.15, into))));
        most = Math.max(most, Math.abs(rides));
        hit = Math.max(hit, -into);
        if (soft) deep = Math.max(deep, -into);
      }
      // Wood and stone only stop a piece. Being pushed out of them, however deep it lay, must not turn into a throw.
      most = Math.min(5, most);
      for (const v of next) {
        const s = size(v);
        if (s > most) for (let i = 0; i < 3; i++) v[i] *= most / s;
      }
      [p.a, p.b] = ends;
      [p.va, p.vb] = p.held ? [p.va, p.vb] : next;
    }
    if (p.held) return;
    if (deep > 0.6) world.thud(mix(p.a, p.b, 0.5), deep * weight / 18);
    // Over its own cracks nobody hears a string land.
    if (hit > 0.45 && p.state !== 'firing') this.cues.push({ kind: 'land', x: p.a[0], power: clamp(0.3 * hit, 0, 1), size: Math.sqrt(weight / 9) });
  }

  /** A piece that flies at another passes on speed, more to a lighter one. Returns how hard they met. */
  private knock(p: Piece, by: { q: Piece; a: V3; d: V3; long: number; foot: number; flare: number }[]): number {
    const { foot, head, weight } = SHAPES[p.kind];
    const speed = pace(p);
    let hard = 0;
    for (const { q, a, d, long, foot: base, flare } of by) {
      if (speed + pace(q) < CALM) continue;
      let near = Infinity, u = 0, v = 0, gap: V3 = UP;
      for (const at of [0, 0.5, 1]) {
        const to = sub(mix(p.a, p.b, at), a), s = clamp(dot(to, d) / long, 0, 1), g = add(to, d, -s), room = size(g) - GIRTH * (foot + at * (head - foot)) - base - s * flare;
        if (room < near) [near, u, v, gap] = [room, at, s, g];
      }
      const out = norm(gap), meet = dot(sub(mix(q.va, q.vb, v), mix(p.va, p.vb, u)), out);
      if (meet < CALM || near > meet * DT) continue;
      const push = (1 + BOUNCE) * (meet - CALM), share = weight / (weight + SHAPES[q.kind].weight);
      nudge(p, u, out, push * (1 - share));
      nudge(q, v, out, -push * share);
      hard = Math.max(hard, meet);
    }
    return hard;
  }

  private warm(p: Piece, world: Hearth): void {
    const tip = this.tip(p), { torch } = this;
    const heat = torch && this.touches(p, torch.x, torch.y, 0.045) ? 1900 : Math.max(ROOM, world.heat(tip), this.sparked(tip, p));
    if (p.wet > 0) {
      p.wet = Math.max(0, p.wet - DT * (heat - ROOM) / 500);
      return;
    }
    p.kelvin += (heat - p.kelvin) * -Math.expm1(-DT / (heat > p.kelvin ? WARMS : 1.5));
    if (p.kelvin < CATCHES) return;
    p.state = 'lit';
    p.spit = { steps: 0 };
    this.cues.push({ kind: 'light', x: tip[0], power: 0.7 });
    this.emit({ kind: SPARK, count: 14, at: tip, speed: [0.15, 0.7], life: [0.15, 0.4], color: GOLD, size: 0.0011, tail: 0.03 });
  }

  private fizz(p: Piece, world: Hearth): void {
    p.left -= DT;
    const tip = this.tip(p);
    this.hums.push({ id: p.id, kind: 'fuse', x: tip[0], level: 1 });
    this.emit({ kind: SPARK, count: 2 + Math.floor(p.rng.uniform(0, 2.4)), at: tip, dir: UP, cone: -0.2, speed: [0.12, 0.62], life: [0.12, 0.34],
      color: GOLD, size: 0.001, tail: 0.028, track: p.spit });
    if (p.rng.uniform(0, 1) < 0.16) this.smoke(tip, 1, 0.009, [0.05, 0.2], 0.4);
    this.lamps.push({ at: add(tip, [0, 0.004, 0.012]), color: [1, 0.55, 0.2], power: 0.0035 * p.rng.uniform(0.65, 1.2) });
    if (p.left > 0) return;
    p.held = false;
    p.state = 'firing';
    p.spit = { steps: 0 };
    p.age = p.next = 0;
    p.touched = false;
    if (p.kind === 'cracker') this.bang(p, world);
    if (p.kind === 'bigcracker') this.boom(p, world);
    if (p.kind === 'cake' || p.kind === 'candle' || p.kind === 'peacock') this.programs.set(p.id, (p.kind === 'cake' ? program : p.kind === 'candle' ? stars : feathers)(p.rng));
    if (p.kind === 'rocket') this.cues.push({ kind: 'rise', x: p.b[0], power: 1 });
  }

  /** The way the paper of a small cracker gives: out of a side or an end, never into the ground and into the open if it can. */
  private seam({ rng }: Piece, at: V3, world: Hearth): V3 {
    let way = UP;
    for (let i = 0; i < 6; i++) {
      const turn = rng.uniform(0.35, 1.5) * (rng.uniform(0, 1) < 0.5 ? -1 : 1), out = rng.uniform(-0.1, 0.4);
      way = norm([Math.sin(turn), Math.cos(turn) + SLANT * out, out]);
      if (!world.press(add(at, way, 0.05), 0.006)) break;
    }
    return way;
  }

  /** A small cracker. Coarse black grains burn orange, and the paper gives way on one side. Most of them leave there, in a ragged
   *  spray with a jet or two beside it, a different one every time. Its push is always the same. */
  private bang(p: Piece, world: Hearth): void {
    // Dim the orange light but keep the original damping of the next blast's push on the wood.
    const { rng } = p, at = mix(p.a, p.b, 0.5), share = this.flash(at, [1, 0.3, 0.05], 0.13, 0.06, 0.09 / 0.13), some = 0.45 + 0.55 * share;
    const way = this.seam(p, at, world), hard = rng.uniform(0.7, 1.25), tight = rng.uniform(0.8, 0.97);
    const spray = (count: number, dir: V3, cone: number, slow: number, fast: number, life: [number, number], more: Partial<Emit> = {}) => this.emit({
      kind: SPARK, count: Math.round(count * some), at, dir, cone, speed: [slow * hard, fast * hard], life, color: GRAIN, tint: EMBER, size: 0.0019, drag: 2, tail: 0.04, spread: 0.005, ...more });
    this.emit({ kind: FLASH, count: 3, at, dir: way, cone: 0.85, speed: [0.1, 1.3], life: [0.03, 0.055], color: [0.55 * share, 0.18 * share, 0.025 * share], size: 0.04 * (0.3 + 0.7 * share), spread: 0.004 });
    spray(rng.uniform(70, 115), way, tight, 1.1, 4.6, [0.2, 0.75]);
    spray(rng.uniform(25, 60), way, tight - rng.uniform(0.15, 0.5), 0.4, 2.6, [0.35, 1.2]);
    // Where the paper tears on, a few leave another way.
    for (let i = 0, n = Math.floor(rng.uniform(0.4, 2.9)); i < n; i++) {
      const [x, y, z] = this.seam(p, at, world);
      spray(rng.uniform(9, 32), [x, y, z], rng.uniform(0.9, 0.99), 1.4, rng.uniform(2.4, 5.4), [0.18, 0.8], { drag: 1.6 });
    }
    // Unburned grains drop out slowly, bounce and glow the longest.
    spray(rng.uniform(24, 55), way, 0.1, 0.25, 1.7, [1, 2.8], { size: 0.003, drag: 0.9, tail: 0.03 });
    for (const [count, wide] of [[16, 0.0027], [5, 0.0052]]) this.emit({ kind: PAPER, count, at, dir: way, cone: -0.6, speed: [0.4, 1.9], life: [1.4, 3], color: [0.36, 0.028, 0.022], size: wide, drag: 3.6, spread: 0.007 });
    this.emit({ kind: SMOKE, count: 9, at, dir: way, cone: 0.2, speed: [0.1, 0.8], life: [0.9, 2.2], color: [0.95, 0.95, 0.95], size: 0.022, drag: 5, weight: 0, spread: 0.009 });
    this.cues.push({ kind: 'bang', x: at[0], power: 1, shut: shut(at, world) });
    this.end(p, world, at, 1, 0.1, 0.5 + 0.5 * share);
  }

  /** A big cracker. It is over in an instant: a short pale flash close around it, hot shreds, heavy paper, a ball of smoke and a kick
   *  that lifts the logs beside it and the coals below. */
  private boom(p: Piece, world: Hearth): void {
    const at = mix(p.a, p.b, 0.5), share = this.flash(at, [1, 0.88, 0.7], 0.17, 0.045, 1, 0.62), some = 0.45 + 0.55 * share, size = 0.72 + 0.28 * this.wide;
    // This one lights the whole hearth, so in a quick run the later ones light it far less.
    this.flashes[this.flashes.length - 1].power *= share;
    this.emit({ kind: FLASH, count: 5, at, cone: -0.4, speed: [0.2, 1.6], life: [0.045, 0.085], color: [share, 0.9 * share, 0.76 * share], size: 0.085 * size * share, spread: 0.016 * size * share });
    this.emit({ kind: SPARK, count: Math.round(120 * some), at, drift: [0, 0.4, 0.3], cone: -0.7, speed: [2.5, 8.5], life: [0.07, 0.3], color: [1, 0.88, 0.7], tint: GOLD, size: 0.0022, drag: 4.5, tail: 0.03, spread: 0.012 });
    // The rest of the tube glows as it scatters.
    this.emit({ kind: SPARK, count: Math.round(70 * some), at, drift: [0, 0.7, 0.35], cone: -0.35, speed: [0.5, 3.6], life: [0.4, 1.5], color: GOLD, tint: EMBER, size: 0.0024, drag: 1.7, tail: 0.04, spread: 0.012 });
    for (const [count, wide] of [[30, 0.0038], [14, 0.0076]]) this.emit({ kind: PAPER, count, at, dir: UP, cone: -0.2, speed: [0.8, 3.4], life: [1.6, 3.6], color: [0.3, 0.18, 0.08], size: wide, drag: 3.1, spread: 0.012 });
    // Loose puffs of two sizes, or the flash would light one smooth ball.
    for (const [count, wide, fast] of [[7, 0.038, 1.3], [12, 0.018, 2.6]]) this.emit({ kind: SMOKE, count, at, dir: UP, cone: -0.5, speed: [0.2, fast], life: [0.9, 2.8], color: [0.7, 0.7, 0.7], size: wide, drag: 5, weight: 0, spread: 0.024 });
    this.cues.push({ kind: 'boom', x: at[0], power: 1, shut: shut(at, world) });
    this.end(p, world, at, 2.1, 0.15, 0.42 + 2.8 * share);
  }

  /** The shove of a cracker. Its sparks light fuses up to `lights` meters away. */
  private end(p: Piece, world: Hearth, at: V3, power: number, lights: number, wood: number): void {
    // The pressure wave reaches farther than the hot gases that light nearby fuses.
    const big = p.kind === 'bigcracker', force = big ? 4 : 1;
    this.gusts.push({ at, power, big });
    for (const q of this.pieces) if (!q.wet) q.kelvin += Math.max(0, 1300 * (1 - size(sub(this.tip(q), at)) / lights));
    this.remove(p.id);
    this.busy++;
    // Bangs that come right after each other push the wood less, or together they would drive a log out at the side.
    this.blast(world, at, power * force, wood * force, big);
  }

  private fire(p: Piece, world: Hearth): void {
    p.age += DT;
    if (p.kind === 'string') this.rattle(p, world);
    else if (p.kind === 'spinner') this.whirl(p, world);
    else if (p.kind === 'fountain') this.pour(p);
    else if (p.kind === 'cake') this.volley(p, world);
    else if (p.kind === 'candle') this.loft(p, world);
    else if (p.kind === 'peacock') this.fan(p, world);
  }

  private spend(p: Piece): void {
    p.state = 'spent';
    p.age = 0;
    this.programs.delete(p.id);
  }

  /** A row of small crackers. They go in uneven bunches, and each kick makes the rest jump. */
  private rattle(p: Piece, world: Hearth): void {
    const all = 40;
    while (p.age >= p.next && p.shots < all) {
      p.shots++;
      const last = p.shots === all, at = mix(p.a, p.b, p.rng.uniform(0, 1));
      const loud = last ? 1 : 0.22 + 0.5 * p.rng.uniform(0, 1) ** 1.6;
      const share = this.flash(at, [1, 0.52, 0.2], last ? 0.09 : 0.05 * loud, 0.05, last ? 1 : this.wide), spot = this.wide * (0.5 + 0.5 * share);
      this.emit({ kind: FLASH, count: 1, at, speed: [0, 0], life: [0.06, 0.06], color: [spot, 0.66 * spot, 0.3 * spot], size: last ? 0.07 : 0.03 + 0.03 * loud });
      this.emit({ kind: SPARK, count: last ? 120 : Math.round(40 * spot), at, drift: [0, 0.45, 0.25], cone: -0.6, speed: [0.6, last ? 3.1 : 2.7], life: [0.25, last ? 1.2 : 0.9], color: GOLD, tint: ORANGE, size: 0.0024, drag: 1.8, tail: 0.045 });
      this.emit({ kind: PAPER, count: last ? 14 : 3, at, dir: UP, cone: 0, speed: [0.5, 1.8], life: [1.2, 2.6], color: [0.42, 0.03, 0.025], size: 0.0034, drag: 3.5 });
      if (last || p.rng.uniform(0, 1) < 0.35) this.smoke(at, 1, 0.015, [0.1, 0.4], 0.7);
      this.cues.push({ kind: 'snap', x: at[0], power: loud, size: last ? 1 : 0 });
      this.gusts.push({ at, power: 0.22 * loud });
      this.blast(world, at, last ? 0.4 : 0.09);
      const kick = (): V3 => [p.rng.uniform(-0.9, 0.9), p.rng.uniform(0.4, 1.35), p.rng.uniform(-0.45, 0.45)];
      // In the air there is nothing to kick against.
      const push = p.touched ? 0.85 : 0.15;
      p.va = add(p.va, kick(), push);
      p.vb = add(p.vb, kick(), push);
      // Several can go almost together. Then the braid has to burn on, sometimes for a good while.
      const luck = p.rng.uniform(0, 1);
      p.next += luck < 0.62 ? p.rng.uniform(0.009, 0.036) : luck < 0.92 ? p.rng.uniform(0.05, 0.13) : p.rng.uniform(0.18, 0.3);
    }
    if (p.shots >= all) this.remove(p.id);
  }

  /** A spinner winds up where it lies, lifts out of the wood and loops over the flames while it turns through its colors. */
  private whirl(p: Piece, world: Hearth): void {
    const lasts = 5, t = p.age / lasts;
    const up = clamp(p.age / 0.6, 0, 1), lift = clamp((p.age - LIFTS) / 0.35, 0, 1);
    // It turns faster and faster until it bursts.
    const pace = up * (0.8 + 0.42 * t + 0.05 * Math.sin(2.7 * p.age + p.hue));
    p.spin += 47 * pace * DT;
    const at = mix(p.a, p.b, 0.5), phase = t < 0.36 ? 0 : t < 0.7 ? 1 : 2;
    const color = RICH[(p.hue + 2 * phase) % RICH.length];
    if (lift) {
      // It steers for a wandering spot above the pile.
      const wide = Math.min(1, world.half / 0.42), shown = at[1] - SLANT * at[2];
      const aim: V3 = [0.95 * wide * Math.cos(2.7 * p.age + p.hue) - 1.3 * at[0], clamp(3 * (0.5 + 0.09 * Math.sin(4.1 * p.age + p.hue) - shown), -0.7, 0.75), 0.35 * Math.sin(3.3 * p.age) - 2 * at[2]];
      // Wheels that would hide each other in the picture steer apart.
      for (const q of this.pieces) if (q !== p && q.kind === 'spinner' && q.state === 'firing') {
        const away = sub(at, mix(q.a, q.b, 0.5)), rise = away[1] - SLANT * away[2], apart = Math.hypot(away[0], rise) + 1e-3;
        const push = 0.35 * Math.max(0, 1 - apart / 0.12) / apart;
        aim[0] += push * away[0];
        aim[1] += push * rise;
      }
      // Wood overhead turns it aside, round to the open edge.
      const wood = world.press(at, 0.02);
      if (wood && wood.out[1] < 0) {
        aim[0] += wood.out[0];
        aim[2] += wood.out[2];
      }
      for (const v of [p.va, p.vb]) for (let i = 0; i < 3; i++) v[i] += (7 * lift * (aim[i] - v[i]) + (i === 1 ? GRAVITY * lift : 0)) * DT;
    }
    const jet = (count: number, from: V3, dir: V3, cone: number) => this.emit({ kind: STAR, count, at: from, drift: [0.7 * p.va[0], 0.7 * p.va[1], 0.5 * p.va[2]], dir, cone, speed: [0.62 * up, 1.02 * up], life: [0.18, 0.46],
      color, tint: color, size: 0.0021, drag: 3.4, weight: 0.25, tail: 0.04 });
    // Two jets on opposite sides draw a wheel, tipped toward the viewer. When more wants to leave than fits, one ring draws the same wheel, so none goes dark.
    if (this.asked > MAX_EMITS) jet(12, at, [0, -0.78, 0.62], 2.15);
    else for (let i = 0; i < 2; i++) for (let k = 0; k < 2; k++) {
      const turn = p.spin + Math.PI * i - 0.39 * k, c = Math.cos(turn), s = Math.sin(turn), dir: V3 = [c, 0.62 * s, 0.78 * s];
      jet(3, add(at, dir, 0.013), dir, 0.985);
    }
    if (p.rng.uniform(0, 1) < 0.5) this.emit({ kind: SPARK, count: 2, at, dir: [0, -1, 0], cone: 0.5, speed: [0.3, 0.9], life: [0.2, 0.6], color: GOLD, tint: ORANGE, size: 0.0014, drag: 1.8, tail: 0.04 });
    if (t < 1) this.lamps.push({ at: add(at, [0, 0, 0.012]), color, power: 0.036 * up });
    else this.linger(at, color, 0.036);
    // It sounds louder and brighter as it sweeps past the viewer.
    const near = clamp(0.5 + 5 * at[2] + 0.5 * p.va[2], 0, 1);
    this.hums.push({ id: p.id, kind: 'spin', x: at[0], level: up * (0.3 + 0.7 * near), pitch: pace * (0.8 + 0.4 * near) });
    if (p.rng.uniform(0, 1) < 0.2) this.smoke(at, 1, 0.012, [0.05, 0.3], 0.5);
    if (t < 1) return;
    this.burst(at, [0.2 * p.va[0], 0.2 * p.va[1], 0], { shape: 'crackle', color: GOLD, second: color, power: 0.6 }, world);
    this.remove(p.id);
  }

  /** The fountain climbs, holds and changes color twice, then goes out in a crackle. */
  private pour(p: Piece): void {
    const lasts = 8.2, t = p.age, up = clamp(t / 0.7, 0, 1) * clamp((lasts - t) / 0.7, 0, 1), dir = this.axis(p);
    const mouth = add(p.b, dir, SHAPES.fountain.head);
    const act = t < 2.7 ? 0 : t < 5.4 ? 1 : 2;
    const color = act === 0 ? RICH[p.hue] : act === 1 ? RICH[(p.hue + 3) % RICH.length] : GOLD;
    const breath = 1 + 0.09 * Math.sin(9.1 * t) + 0.05 * Math.sin(23.7 * t);
    const v = (2.25 + 0.3 * (act === 2 ? 1 : 0)) * Math.sqrt(up) * breath;
    if (up > 0.02) {
      // Gold rises through the middle. The color opens around it.
      this.emit({ kind: SPARK, count: act === 2 ? 8 : 4, at: mouth, dir, cone: 0.988, speed: [0.76 * v, 1.2 * v], life: [0.4, 1.05], color: GOLD, tint: ORANGE, size: 0.0016, drag: 1.0, weight: 0.62, tail: 0.055 });
      this.emit({ kind: STAR, count: act === 2 ? 3 : 7, at: mouth, dir, cone: 0.962, speed: [0.62 * v, 1.06 * v], life: [0.5, 1.05], color, tint: color, size: 0.0026, drag: 1.1, weight: 0.6, tail: 0.06 });
      if (act === 2 && p.rng.uniform(0, 1) < 0.5) this.emit({ kind: GLINT, count: 2, at: mouth, dir, cone: 0.95, keep: true, speed: [0.8 * v, 1.2 * v], life: [0.5, 1.1], color: SILVER, size: 0.0028, drag: 1.0, weight: 0.6 });
      if (p.rng.uniform(0, 1) < 0.2) this.smoke(mouth, 1, 0.016, [0.3, 0.7], 0.5);
      this.lamps.push({ at: add(mouth, dir, 0.09), color: mix(color, GOLD, 0.35), power: 0.05 * up * breath });
      this.lamps.push({ at: add(mouth, [0, 0.004, 0.012]), color: GOLD, power: 0.01 * up });
    }
    // Each color burns with a rush of its own, the gold one in gusts.
    const gust = act === 2 ? 0.86 + 0.24 * Math.sin(5.3 * t + p.hue) * Math.sin(2.1 * t) : 1;
    this.hums.push({ id: p.id, kind: 'fountain', x: mouth[0], level: up * breath * gust, pitch: act === 0 ? 0.9 : act === 1 ? 1.12 : 1.02 });
    if (act === 2 && p.rng.uniform(0, 1) < 1.8 * DT) this.cues.push({ kind: 'crackle', x: mouth[0], power: p.rng.uniform(0.12, 0.36), size: 0.4 });
    if (t >= lasts) this.spend(p);
  }

  private volley(p: Piece, world: Hearth): void {
    const shots = this.programs.get(p.id) ?? [], dir = this.axis(p);
    while (p.shots < shots.length && p.age >= shots[p.shots].at && this.room()) {
      const s = shots[p.shots], row = p.shots++ % 5;
      const mouth = add(add(p.b, [0.012 * (row - 2), 0, 0]), dir, SHAPES.cake.head);
      // A hearth in a narrow window gets a narrower fan. A tilted box still aims up and into the picture.
      const wide = Math.min(1, world.half / 0.42), lean = clamp(s.lean * wide + 0.6 * dir[0] - 0.5 * mouth[0] / world.half * wide, -0.55, 0.55);
      const rise = 1.72 * s.speed;
      // It opens just after the top of its climb.
      this.send({ at: mouth, v: [rise * Math.sin(lean), rise * Math.cos(lean), 0.3 * dir[2]], weight: 0.34, left: 0.47 + this.rng.uniform(-0.03, 0.03), burst: s.burst, trail: s.trail, thick: s.thick ?? 1, glow: 0 });
      this.cues.push({ kind: 'launch', x: mouth[0], power: (s.thick ? 1 : 0.7) * p.rng.uniform(0.7, 1) });
      this.flash(mouth, [1, 0.6, 0.28], 0.03, 0.06, this.wide);
      this.emit({ kind: SPARK, count: 16, at: mouth, dir: UP, cone: 0.86, speed: [0.5, 1.6], life: [0.12, 0.42], color: GOLD, tint: ORANGE, size: 0.0014, drag: 2.4, tail: 0.04 });
      this.smoke(mouth, 2, 0.015, [0.15, 0.5], 0.7);
      this.gusts.push({ at: mouth, power: 0.16 });
      // Each shot kicks the box down a little.
      p.va = add(p.va, [p.rng.uniform(-0.05, 0.05), 0.12, 0]);
    }
    // The fuse inside runs from tube to tube.
    const more = p.shots < shots.length;
    if (more && p.rng.uniform(0, 1) < 0.5) {
      this.emit({ kind: SPARK, count: 1, at: add(p.b, UP, SHAPES.cake.head), dir: UP, cone: 0.7, speed: [0.2, 0.7], life: [0.12, 0.3], color: GOLD, size: 0.001, tail: 0.03 });
    }
    if (more) this.hums.push({ id: p.id, kind: 'fuse', x: p.b[0], level: 0.6 });
    else this.spend(p);
  }

  /** A Roman candle lofts one glowing star after another out of a small spray of gold. */
  private loft(p: Piece, world: Hearth): void {
    const shots = this.programs.get(p.id) ?? [], dir = this.axis(p), mouth = add(p.b, dir, SHAPES.candle.head), next = shots[p.shots];
    // In a full sky it waits for room, so a star, its sound and its flash always leave together.
    if (next && p.age >= next.at && this.room(next.burst ? LEAST : 1)) {
      p.shots++;
      p.next = p.age;
      // It goes where the tube points, though never down, and tops out inside the picture.
      const up = Math.max(0.45, dir[1]), room = clamp(0.74 - (mouth[1] - SLANT * mouth[2]), 0.2, 0.44), rise = 1.25 * next.speed * (room / 0.44) ** 0.75;
      const side = dir[0] + next.lean - 0.25 * mouth[0] / world.half;
      const burns = next.burst ? 1.05 : p.rng.uniform(1.1, 1.35);
      this.send({ at: mouth, v: [rise * side, rise * up, 0.6 * rise * dir[2]], weight: 0.05, left: burns, burns, burst: next.burst, trail: next.trail, thick: next.thick ?? 1, glow: 0 });
      this.cues.push({ kind: 'loft', x: mouth[0], power: next.burst ? 1 : p.rng.uniform(0.75, 0.95) });
      this.flash(mouth, mix(next.trail, GOLD, 0.5), 0.009, 0.09, this.wide);
      this.emit({ kind: SPARK, count: 22, at: mouth, dir, cone: 0.93, speed: [0.5, 1.7], life: [0.15, 0.5], color: GOLD, tint: ORANGE, size: 0.0014, drag: 2.2, tail: 0.04 });
      this.smoke(mouth, 3, 0.014, [0.2, 0.55], 0.7);
      this.gusts.push({ at: mouth, power: 0.12 });
      // The kick rocks the tube, so the next star leaves on a line of its own.
      p.vb = add(p.vb, [p.rng.uniform(-0.22, 0.22), 0, p.rng.uniform(-0.1, 0.1)]);
    }
    if (p.shots >= shots.length) return this.spend(p);
    // Between the shots the fuse inside spits a low spray. It sinks after each star and gathers before the next.
    const since = p.age - p.next, soon = clamp(1 - (shots[p.shots].at - p.age) / 0.5, 0, 1), level = 0.3 + 0.5 * Math.exp(-since / 0.2) + 0.45 * soon;
    this.emit({ kind: SPARK, count: Math.floor(1 + 3 * level + p.rng.uniform(0, 1)), at: mouth, dir, cone: 0.95, speed: [0.35 * level + 0.2, 0.7 + 0.8 * level], life: [0.15, 0.5], color: GOLD, tint: ORANGE, size: 0.0013, drag: 1.6, weight: 0.8, tail: 0.04, track: p.spit });
    if (p.rng.uniform(0, 1) < 0.12) this.smoke(mouth, 1, 0.012, [0.2, 0.4], 0.5);
    this.lamps.push({ at: add(mouth, [0, 0.006, 0.012]), color: [1, 0.55, 0.2], power: 0.006 * level * p.rng.uniform(0.75, 1.15) });
    this.hums.push({ id: p.id, kind: 'fuse', x: mouth[0], level: 0.75 * level });
  }

  /** The peacock throws its feathers one after another, as a hand opens a fan. */
  private fan(p: Piece, world: Hearth): void {
    const shots = this.programs.get(p.id) ?? [], dir = this.axis(p), side = norm([dir[1], -dir[0], 0]), hub = add(p.a, dir, -0.012);
    // The tail waits for room for every feather, so it always opens whole.
    while (p.shots < shots.length && p.age >= shots[p.shots].at && this.room(shots[p.shots].burst ? shots.length - p.shots : 1)) {
      const s = shots[p.shots++], turn = 0.31 * Math.round(2 * s.lean), way = add(mix(NONE, dir, Math.cos(turn)), side, Math.sin(turn)), mouth = add(hub, way, 0.047);
      // Every feather is thrown to its own place in the fan, so it fills the picture it has.
      const reach = Math.min(0.42, world.half - 0.045), most = Math.max(0, world.half - 0.04 - reach), shown = mouth[1] - SLANT * mouth[2];
      const to = clamp(mouth[0] + 0.3 * dir[0], -most, most) + reach * Math.sin(1.2 * s.lean) / Math.sin(1.2);
      const high = Math.max(0.18, 0.76 - shown) * s.speed * Math.cos(1.2 * s.lean) ** 0.7;
      const lasts = s.burst ? 0.92 + 0.12 * Math.abs(s.lean) : 0.85, pull = PLUME.weight * GRAVITY / PLUME.drag, gain = PLUME.drag / (1 - Math.exp(-PLUME.drag * lasts));
      this.send({ at: mouth, v: [(to - mouth[0]) * gain, (high + pull * lasts) * gain - pull, 0], weight: PLUME.weight, left: lasts, burns: lasts, feather: true, burst: s.burst, trail: s.trail, thick: s.thick ?? 1, glow: 0 });
      this.cues.push({ kind: 'rush', x: to, power: s.burst ? 1 : p.rng.uniform(0.75, 1), size: 0.5 + 0.5 * s.lean });
      // One deep breath carries the whole tail.
      if (s.burst && !s.lean) this.cues.push({ kind: 'loft', x: mouth[0], power: 1 });
      this.emit({ kind: SPARK, count: 7, at: mouth, dir: way, cone: 0.95, speed: [0.4, 1.3], life: [0.12, 0.4], color: GOLD, tint: ORANGE, size: 0.0013, drag: 2.4, tail: 0.04 });
      if (p.shots % 2) this.smoke(mouth, 1, 0.012, [0.1, 0.4], 0.6);
      this.gusts.push({ at: mouth, power: 0.07 });
      // It nods away from each one.
      p.vb = add(p.vb, side, -0.3 * Math.sin(turn));
    }
    const more = p.shots < shots.length;
    if (more && p.rng.uniform(0, 1) < 0.5) this.emit({ kind: SPARK, count: 1, at: add(hub, dir, 0.047), dir: UP, cone: 0.7, speed: [0.2, 0.7], life: [0.12, 0.3], color: GOLD, size: 0.001, tail: 0.03 });
    if (more) this.hums.push({ id: p.id, kind: 'fuse', x: p.b[0], level: 0.5 });
    else this.spend(p);
  }

  /** One comet of a peacock. Gold trickles from it and hangs in the air long after. */
  private feather(s: Shell): void {
    const old = clamp(1 - s.left / s.burns!, 0, 1), glow = Math.min(1, 10 * old + 0.2) * (1 - 0.5 * old * old);
    const big = 0.0115 * s.thick * glow * (1 + 0.06 * Math.sin(41 * s.left)), some = Math.min(1, 14 / this.shells.length);
    // Its light, its ribbon and its gold take turns, each for all the steps since. So a sky full of feathers leaves room for the others.
    const turn = Math.round(s.left / DT) % 4, rest = (t: Track) => {
      t.from ??= s.at;
      t.steps++;
    };
    if (turn % 2) this.emit({ kind: COMET, count: 1, at: add(s.at, s.v, 0.5 * DT), span: 0, drift: s.v, speed: [0, 0], life: [0.051, 0.051], color: add(NONE, mix(s.trail, [1, 1, 1], 0.12), 1.35 * glow), tint: add(NONE, s.trail, 4.5 * glow), size: big, drag: PLUME.drag, weight: PLUME.weight });
    if (turn) rest(s.brush);
    else this.emit({ kind: STAR, count: Math.ceil(4 * some), at: s.at, drift: add(NONE, s.v, 0.94), cone: -1, speed: [0, 0.03], life: [0.2, 0.42], color: GOLD, tint: ORANGE, size: 0.0028 * s.thick, drag: PLUME.drag, weight: PLUME.weight, tail: 0.6, track: s.brush });
    // It hardly follows the draft over the flames, so the feather keeps its line and droops where the air is still. In a full sky each one trickles less, or the newest would cut the others short.
    if (turn !== 2) rest(s.dust);
    else this.emit({ kind: SPARK, count: Math.ceil(4 * (1 + 4 * this.wide) * some * some), at: s.at, drift: add(NONE, s.v, 0.06), cone: -1, speed: [0, 0.04], life: [0.6 + 0.5 * some, 1.3 + 1.3 * some], color: GOLD, tint: EMBER, size: 0.0019 * s.thick, drag: 0.7, weight: 0.045, tail: 0.07, spread: 0.0018, track: s.dust });
    if (old > 0.45 && this.rng.uniform(0, 1) < 0.35) this.emit({ kind: GLINT, count: 1, at: s.at, drift: add(NONE, s.v, 0.1), cone: -1, keep: true, speed: [0.02, 0.12], life: [s.left + 0.15, s.left + 1.1], color: [1, 0.86, 0.6], size: 0.0026, drag: 2.5, weight: 0.05 });
    s.glow += (0.0045 * (0.4 + 0.6 * this.wide) * glow - s.glow) * (1 - Math.exp(-DT / 0.07));
  }

  /** One star of a Roman candle climbs, hangs and burns down. It glances off wood and stone. */
  private float(s: Shell, world: Hearth): boolean {
    const r = 0.006, leaf = s.sways !== undefined, k = Math.exp(-(s.feather ? PLUME.drag : leaf ? 2.4 : 1.5) * DT), old = clamp(1 - s.left / s.burns!, 0, 1), glow = Math.min(1, 6 * (1 - old)) * (1 - 0.45 * old);
    s.v = add([s.v[0] * k, s.v[1] * k, s.v[2] * k], UP, -s.weight * GRAVITY * DT);
    if (leaf) s.v[0] += 1.3 * Math.sin(s.sways! += 4.4 * DT) * DT;
    let at = add(s.at, s.v, DT);
    const wood = world.press(at, r), sunk = world.floor(at[0], at[2]) + r - at[1], hit = wood ?? (sunk > 0 ? { depth: sunk, out: UP } : undefined);
    if (hit) {
      at = add(at, hit.out, hit.depth);
      const into = dot(s.v, hit.out);
      if (into < 0) {
        s.v = add(s.v, hit.out, -1.5 * into);
        if (into < -0.3) this.emit({ kind: SPARK, count: 14, at, dir: hit.out, cone: 0, speed: [0.2, 0.9], life: [0.2, 0.6], color: mix(s.trail, GOLD, 0.5), tint: EMBER, size: 0.0015, drag: 2, tail: 0.035 });
      }
    }
    if (Math.abs(at[0]) > world.half - 0.02) s.v[0] *= -0.3;
    at[0] = clamp(at[0], 0.02 - world.half, world.half - 0.02);
    at[2] = clamp(at[2], BACK, FRONT);
    if (s.feather) {
      this.feather(s);
      s.at = at;
      if (s.left <= 0) return false;
      this.lamps.push({ at, color: mix(s.trail, GOLD, 0.25), power: s.glow });
      return true;
    }
    // Burning grains flicker, so its size does too. A hot heart in a deep halo.
    const big = 0.0165 * s.thick * (0.4 + 0.6 * glow) * (1 + 0.05 * Math.sin(41 * s.left) + 0.04 * Math.sin(67 * s.left));
    this.emit({ kind: COMET, count: 1, at, drift: s.v, speed: [0, 0], life: [0.034, 0.034], color: add(NONE, mix(s.trail, [1, 1, 1], 0.12), 0.8 * glow), tint: add(NONE, s.trail, 3.2 * glow), size: big });
    // A soft brush right behind it, and dust that hangs in the air and thins out.
    if (!leaf) this.emit({ kind: STAR, count: 4, at: s.at, drift: add(NONE, s.v, 0.6), cone: -1, speed: [0.01, 0.1], life: [0.16, 0.5], color: s.trail, tint: s.trail, size: 0.0042 * glow, drag: 4.5, weight: 0.05, tail: 0.09, spread: 0.0022, track: s.brush });
    this.emit({ kind: STAR, count: leaf ? 2 : 1 + Math.round(2.5 * Math.min(1, size(s.v) / 0.9)), at: s.at, drift: add(NONE, s.v, 0.15), cone: -1, speed: [0.01, 0.08], life: [0.5, 1.5], color: s.trail, tint: s.trail, size: 0.0019, drag: 2.2, weight: 0.04, tail: 0.05, spread: 0.003, track: s.dust });
    s.glow += ((leaf ? 0.01 : 0.034 * s.thick) * (0.3 + 0.7 * this.wide) * glow - s.glow) * (1 - Math.exp(-DT / 0.07));
    s.at = at;
    if (s.left > 0) {
      this.lamps.push({ at, color: s.trail, power: s.glow });
      if (s.id) this.hums.push({ id: s.id, kind: 'fuse', x: at[0], level: 0.35 * glow });
      return true;
    }
    return false;
  }

  /** Whether so many shots can leave. The last star of a candle keeps places for its lanterns, so it needs a few. */
  private room(needs = 1): boolean {
    let taken = needs;
    for (const s of this.shells) if (!s.spare) taken += s.burst?.shape === 'weep' ? LEAST : 1;
    return taken <= MAX_SHELLS;
  }

  /** In a full sky it takes the place of the spare lantern closest to its end. */
  private send(s: Omit<Shell, 'brush' | 'dust'>): void {
    let at = this.shells.length;
    if (at >= MAX_SHELLS) {
      const left = this.shells.map(s => s.spare ? s.left : Infinity);
      this.wane(this.shells[at = left.indexOf(Math.min(...left))]);
    }
    this.shells[at] = { ...s, brush: { steps: 0 }, dust: { steps: 0 } };
  }

  /** A star or lantern goes out in a last puff of its color. */
  private wane({ at, v, trail, glow }: Shell): void {
    this.linger(at, trail, glow);
    this.emit({ kind: STAR, count: 7, at, drift: add(NONE, v, 0.4), cone: -1, speed: [0.03, 0.16], life: [0.3, 0.8], color: trail, tint: trail, size: 0.0018, drag: 2, weight: 0.09, tail: 0.06 });
  }

  /** The rocket gathers speed, trails sparks and opens near the top of the picture. */
  private soar(p: Piece, world: Hearth): void {
    p.age += DT;
    const { length, head } = SHAPES.rocket;
    let u = this.axis(p);
    const shown = p.b[1] - SLANT * p.b[2];
    if (p.age <= DT * 1.5) p.va = [0, 0.15, 0];
    // The stick steadies it, a small wobble keeps it alive, and it leans back into a narrow picture.
    const wobble = 0.09 * Math.sin(17 * p.age + p.hue) - 0.8 * Math.max(0, Math.abs(p.b[0]) - 0.45 * world.half) * Math.sign(p.b[0]);
    u = norm(add(add(u, UP, 0.09), [wobble * 0.35, 0, -0.25 * p.b[2]], 0.6));
    let v = add(p.va, u, (3.4 + GRAVITY * 0.16) * DT);
    v = add(v, UP, -GRAVITY * 0.16 * DT);
    const wood = world.press(p.b, head);
    if (wood) {
      p.b = add(p.b, wood.out, wood.depth);
      const into = v[0] * wood.out[0] + v[1] * wood.out[1] + v[2] * wood.out[2];
      if (into < 0) v = add(v, wood.out, -1.2 * into);
      u = norm(add(u, wood.out, 0.12));
    }
    p.va = p.vb = v;
    p.b = add(p.b, v, DT);
    p.b[2] = clamp(p.b[2], BACK, FRONT);
    p.a = add(p.b, u, -length);
    const jet = add(p.a, u, 0.42 * length);
    this.emit({ kind: SPARK, count: 7, at: jet, drift: [0.35 * v[0], 0.35 * v[1], 0.35 * v[2]], dir: [-u[0], -u[1], -u[2]], cone: 0.93, speed: [0.25, 1.1], life: [0.2, 0.62], color: GOLD, tint: EMBER, size: 0.0014, drag: 2.6, weight: 0.45, tail: 0.045 });
    this.emit({ kind: COMET, count: 1, at: jet, drift: v, speed: [0, 0], life: [0.034, 0.034], color: [1, 0.72, 0.36], size: 0.0085 });
    if (p.rng.uniform(0, 1) < 0.5) this.smoke(jet, 1, 0.012, [0.02, 0.15], 0.6);
    const glow = 0.03 * clamp(p.age / 0.2, 0, 1);
    // The flower is about a quarter of the picture high on each side, so it opens this far under the top.
    if (shown < 0.6 && p.age < 1.25 && (v[1] > 0.05 || p.age < 0.3)) {
      this.lamps.push({ at: jet, color: [1, 0.62, 0.28], power: glow });
      return;
    }
    this.linger(jet, [1, 0.62, 0.28], glow);
    const rich = RICH[p.hue];
    this.burst(p.b, [0.12 * v[0], 0.1 * v[1], 0], { shape: 'peony', color: rich, second: RICH[(p.hue + 2) % RICH.length], power: 1.1 }, world);
    this.crackle(p.b, 0.9, 40, 0.42);
    this.remove(p.id);
  }

  private fly(world: Hearth): void {
    for (let i = this.shells.length - 1; i >= 0; i--) {
      const s = this.shells[i];
      s.left -= DT;
      if (s.burns) {
        // Once a lantern has opened it makes way too. Those that may burn down faster while the sky fills up.
        if (s.sways !== undefined && s.burns - s.left > 0.6) s.spare = true;
        if (s.spare) s.left -= 10 * DT * Math.max(0, this.shells.length / MAX_SHELLS - 0.8);
        if (this.float(s, world)) continue;
        this.shells.splice(i, 1);
        if (!s.burst) {
          this.wane(s);
          if (s.feather) this.cues.push({ kind: 'crackle', x: s.at[0], power: this.rng.uniform(0.25, 0.4) });
        }
        else {
          this.linger(s.at, s.trail, s.glow);
          this.burst(s.at, add(NONE, s.v, 0.3), s.burst, world);
        }
        continue;
      }
      s.v = add(s.v, UP, -s.weight * GRAVITY * DT);
      const at = add(s.at, s.v, DT);
      if (Math.abs(at[0]) > world.half - 0.05) s.v[0] *= 0.7;
      const wood = world.press(at, 0.005);
      this.emit({ kind: COMET, count: 1, at, drift: s.v, speed: [0, 0], life: [0.034, 0.034], color: mix(s.trail, [1, 1, 1], 0.35), size: 0.0062 * s.thick });
      this.emit({ kind: SPARK, count: Math.round(3 * s.thick), at: s.at, drift: [0.12 * s.v[0], 0.12 * s.v[1], 0], cone: -1, speed: [0.02, 0.16], life: [0.22, 0.6],
        color: s.trail, tint: s.trail === GOLD ? EMBER : s.trail, size: 0.0014, drag: 3, weight: 0.12, tail: 0.03, spread: 0.003, track: s.dust });
      s.glow += (0.009 * s.thick - s.glow) * (1 - Math.exp(-DT / 0.1));
      s.at = at;
      if (s.left > 0 && !wood) {
        this.lamps.push({ at, color: s.trail, power: s.glow });
        continue;
      }
      this.linger(at, s.trail, s.glow);
      this.shells.splice(i, 1);
      this.burst(at, [0.2 * s.v[0], 0.2 * s.v[1], 0], s.burst!, world);
    }
  }

  private burst(at: V3, drift: V3, { shape, color, second, power }: Burst, world: Hearth): void {
    if (shape === 'weep') return this.weep(at, drift, color);
    if (shape === 'eye') return this.eye(at, drift, color, second ?? color);
    // Keep a flower inside a narrow picture.
    const fit = Math.min(1, (world.half - Math.min(Math.abs(at[0]), world.half - 0.06)) / 0.2 + 0.25);
    const n = Math.sqrt(power), v = n * Math.max(0.62, fit);
    // In a narrow picture one flower fills most of the width, so its light is softer there.
    const share = this.wide * this.flash(at, mix(color, [1, 0.85, 0.7], 0.25), 0.1 * power, 0.32, this.wide), core = mix(color, [1, 1, 1], 0.45);
    const some = (count: number) => Math.round(count * power * (0.45 + 0.55 * share));
    const flower = { kind: STAR, at, drift, cone: -1, keep: true };
    if (shape === 'willow') {
      this.emit({ ...flower, count: some(66), speed: [0.62 * v, 1.08 * v], life: [1.3, 2.1], color: GOLD, tint: EMBER, size: 0.0021, drag: 2.7, weight: 0.075, tail: 0.5 });
      if (second) this.emit({ ...flower, count: 40, speed: [0.4 * v, 0.5 * v], life: [0.7, 1.05], color: second, tint: second, size: 0.0028, drag: 3.6, weight: 0.05, tail: 0.1 });
    } else if (shape === 'crackle') {
      this.emit({ ...flower, count: some(46), speed: [0.75 * v, 1.0 * v], life: [0.6, 0.95], color: second ?? color, tint: second ?? color, size: 0.0025, drag: 4, weight: 0.06, tail: 0.14 });
      this.crackle(at, power, some(46), 0.62 * v);
    } else {
      const ring = shape === 'ring';
      this.emit({ ...flower, count: some(ring ? 34 : 74), cone: ring ? 2 : -1, dir: [0.2, 0.55, 0.8], speed: ring ? [1.02 * v, 1.06 * v] : [0.86 * v, 1.08 * v],
        life: [0.75, 1.2], color, tint: color, size: 0.0028, drag: 4, weight: 0.055, tail: 0.17 });
      if (second || ring) this.emit({ ...flower, count: some(34), speed: [0.38 * v, 0.52 * v], life: [0.6, 1], color: second ?? SILVER, tint: second ?? SILVER, size: 0.0024, drag: 4, weight: 0.055, tail: 0.12 });
    }
    this.emit({ kind: FLASH, count: 1, at, drift, speed: [0, 0], life: [0.09, 0.09], color: [core[0] * share, core[1] * share, core[2] * share], size: 0.05 * n * (0.6 + 0.4 * share) });
    this.smoke(at, 4, 0.03, [0.05, 0.3], 0.55);
    this.gusts.push({ at, power: 0.3 * power });
    this.cues.push({ kind: 'burst', x: at[0], power: clamp(0.62 * power, 0, 1), size: shape === 'willow' ? 1 : shape === 'peony' ? 0.55 : shape === 'ring' ? 0.3 : 0.1 });
    if (shape === 'willow') this.cues.push({ kind: 'crackle', x: at[0], power: 0.3, size: 1 });
    // High above the pile it hardly reaches the wood.
    this.blast(world, at, 0.3 * power);
  }

  /** The last star comes apart without a bang. Its pieces part slowly and sink back to the fire, each on a long thread. */
  private weep(at: V3, drift: V3, color: V3): void {
    const fit = Math.sqrt(this.wide);
    for (let i = 0, from = this.rng.uniform(0, 6.28); i < 6; i++) {
      const spare = i % 2 > 0;
      if (spare && this.shells.length > MAX_SHELLS - LEAST) continue;
      const turn = from + (i + this.rng.uniform(-0.2, 0.2)) * Math.PI / 3, out = fit * this.rng.uniform(0.55, 0.85), burns = this.rng.uniform(1.6, 2.9);
      this.send({ at, v: add(drift, [out * Math.cos(turn), 0.12 + 0.2 * Math.sin(turn), 0.35 * out * Math.sin(turn)]), weight: 0.08, left: burns, burns, trail: RICH[(RICH.indexOf(color) + i) % RICH.length], thick: 0.62, glow: 0.01, sways: this.rng.uniform(0, 6.28), id: i % 3 ? undefined : -++this.leaves, spare });
    }
    this.flash(at, mix(color, SILVER, 0.4), 0.04, 0.7, this.wide);
    this.smoke(at, 3, 0.02, [0.03, 0.15], 0.45);
    this.cues.push({ kind: 'burst', x: at[0], power: 0.3, size: 0.2 });
    this.crackle(at, 0.22, 20, 0.5);
  }

  /** The eye at the end of a feather: a rim in one color around a heart in another. */
  private eye(at: V3, drift: V3, color: V3, heart: V3): void {
    const fit = 0.55 + 0.45 * this.wide, star = { kind: STAR, at, drift, cone: 2, dir: [0, SLANT, 1] as V3, keep: true, drag: 2.6, weight: 0.055 };
    this.emit({ ...star, count: 20, speed: [0.23 * fit, 0.25 * fit], life: [0.7, 1.15], color, tint: color, size: 0.0037, tail: 0.12 });
    this.emit({ ...star, count: 8, cone: -1, speed: [0.03 * fit, 0.11 * fit], life: [0.7, 1.15], color: heart, tint: heart, size: 0.004, tail: 0.08 });
    this.crackle(at, 0.6, 5, 0.3);
  }

  /** Stars that end in tiny snaps of light. */
  private crackle(at: V3, power: number, count: number, speed = 0.7): void {
    this.emit({ kind: GLINT, count, at, cone: -1, keep: true, speed: [0.3 * speed, 1.5 * speed], life: [0.35, 1.15], color: [1, 0.86, 0.6], size: 0.003, drag: 3.4, weight: 0.1 });
    this.cues.push({ kind: 'crackle', x: at[0], power, size: 0.6 });
  }

  private smoke(at: V3, count: number, radius: number, speed: [number, number], thick: number): void {
    this.emit({ kind: SMOKE, count, at, dir: UP, cone: -0.4, speed, life: [0.9, 2.1], color: [thick, thick, thick], size: radius, drag: 5, weight: 0, spread: 0.4 * radius });
  }

  private emit(e: Partial<Emit> & Pick<Emit, 'kind' | 'count' | 'at' | 'speed' | 'life' | 'color' | 'size'>): void {
    if (e.count <= 0) return;
    const o: Emit = { drift: NONE, dir: UP, cone: -1, tint: e.color, drag: 2, weight: 1, tail: 0, spread: 0, span: DT, back: NONE, ...e };
    if (o.track) {
      o.back = sub(o.track.from ??= o.at, o.at);
      o.span = ++o.track.steps * DT;
    }
    this.emits.push(o);
  }

  /** A light that jumps up and fades. In a crowd each one is dimmer and slower, so a quick run glows instead of blinking. Returns its share. */
  private flash(at: V3, color: V3, power: number, fades: number, soft = 1, reach?: number): number {
    const crowd = clamp(this.dazzle / 0.2, 0, 1), share = 1 - (0.95 - 0.2 * this.wide) * crowd;
    // The same flash fills more of a narrow picture.
    this.dazzle = Math.min(0.5, this.dazzle + power / this.wide);
    this.flashes.push({ at, color, power: power * share * soft, fades: fades + 0.8 * crowd * Math.max(0, 0.5 - fades), swells: 0.1 * crowd, shown: 0, fresh: share > 0.5, reach });
    return share;
  }

  /** A light that moved with its piece dies down where the piece went. */
  private linger(at: V3, color: V3, power: number): void {
    this.flashes.push({ at, color, power, fades: 0.15, swells: 0, shown: power, fresh: false });
  }

  /** Sparks look dimmer while many of them fly, and come back slowly. */
  private expose(): void {
    this.spray *= Math.exp(-DT / 0.8);
    for (const e of this.emits) this.spray += e.kind === SPARK || e.kind === STAR ? e.count : e.kind === FLASH ? 60 : 0;
    const wanted = Math.min(1, (this.wide * MANY / Math.max(1, this.spray)) ** 0.6);
    this.exposure += (wanted - this.exposure) * (1 - Math.exp(-DT / 0.15));
  }

  /** The strongest lights of this step. */
  private shine(): void {
    const full = ALONE * this.wide;
    const steady = [...this.lamps];
    let glare = 0;
    for (let i = this.flashes.length - 1; i >= 0; i--) {
      const f = this.flashes[i];
      f.shown += (f.power - f.shown) * (f.swells ? 1 - Math.exp(-DT / f.swells) : 1);
      const lamp: Lamp = { at: f.at, color: f.color, power: f.shown, reach: f.reach };
      this.lamps.push(lamp);
      if (!f.fresh) steady.push(lamp);
      glare += f.shown;
      f.power *= Math.exp(-DT / f.fades);
      if (Math.max(f.power, f.shown) < 4e-4) this.flashes.splice(i, 1);
    }
    if (this.flashes.length) this.airborne = Math.max(this.airborne, 1);
    // In a crowd the steady lights swell and sink slowly together, or two rockets would light the whole hearth and
    // leave it dark again. A fresh report still jumps out.
    const sum = steady.reduce((sum, l) => sum + l.power, 0);
    this.level += (sum - this.level) * (1 - Math.exp(-DT / 0.8));
    if (sum > 0) for (const l of steady) l.power *= Math.min(2, 1 + this.crowd * (this.level / sum - 1));
    this.lamps.sort((a, b) => b.power - a.power);
    this.gather();
    // The eye gets used to a long bright run. The wall stays dark behind the colors then.
    this.glare += (glare - this.glare) * (1 - Math.exp(-DT / 0.4));
    // And all light together never passes twice that of one cracker.
    const all = this.lamps.reduce((sum, l) => sum + l.power, 0), over = Math.max(1, all / full);
    const gain = (2 - 1 / over) / over / (1 + (1.5 * this.glare / full) ** 2);
    for (const l of this.lamps) l.power *= gain;
  }

  /**
   * With more lights than the picture takes, each gives as much as the least of the brightest few to one wide light
   * in the middle of them all. So nothing is lost, and no light jumps when another one comes or goes.
   */
  private gather(): void {
    const least = this.lamps[MAX_LAMPS - 1]?.power;
    if (!least) return;
    let power = 0, at = NONE, color = NONE, far = 0;
    for (const l of this.lamps) {
      const part = Math.min(l.power, least);
      power += part;
      at = add(at, l.at, part);
      color = add(color, l.color, part);
      far += part * dot(l.at, l.at);
      l.power -= part;
    }
    at = add(NONE, at, 1 / power);
    this.lamps.length = MAX_LAMPS - 1;
    // Many colors add up to gray. Less of the gray keeps the wall as deep as beside a single flower.
    const gray = 0.7 * Math.min(...color);
    color = [color[0] - gray, color[1] - gray, color[2] - gray];
    this.lamps.push({ at, color: add(NONE, color, 1 / power), power, spread: Math.sqrt(Math.max(0, far / power - dot(at, at))) });
  }

  /** The pieces that wait, as plain data. What burned when the page closed is gone. */
  save() {
    return this.pieces.filter(p => p.state === 'ready' && !p.held).map(({ kind, a, b, wet, left }) => ({ kind, a, b, wet, left }));
  }

  restore(saved: ReturnType<Fireworks['save']>): void {
    for (const { kind, a: foot, b: head, wet, left } of saved) {
      const mid = mix(foot, head, 0.5), p = this.add(kind, mid), way = sub(head, foot), { length } = SHAPES[kind];
      if (!p) break;
      // The version that saved it may have made this kind longer or shorter.
      const same = Math.abs(size(way) - length) < 0.0005, half = add(NONE, norm(way), length / 2);
      const a = same ? foot : sub(mid, half), b = same ? head : add(mid, half);
      Object.assign(p, { a, b, was: { a, b }, va: NONE, vb: NONE, wet, left });
    }
  }
}

/** Where a piece let go at a point of the picture starts, given the wood shown there. */
export function spot(x: number, y: number, { half, floor, press }: Pick<Hearth, 'half' | 'floor' | 'press'>, wood?: V3): V3 {
  const edge = Math.max(0.03, half - 0.03), at = clamp(x, -edge, edge);
  if (wood) {
    // On top of the wood under the pointer and a little behind its face, so it settles into the pile.
    const z = clamp(wood[2] - 0.035, BACK + 0.03, FRONT - 0.05);
    for (let up = wood[1]; up < wood[1] + 0.16; up += 0.01) if (!press([at, up, z], 0.03)) return [at, up + 0.02, z];
    const front = clamp(wood[2] + 0.02, BACK, FRONT - 0.02);
    return [at, y + SLANT * front + 0.004, front];
  }
  let z = 0.01;
  if (y < FLOOR + 0.13) {
    // On bare coals or stone the pointer names the depth.
    z = clamp((FLOOR + 0.045 - y) / SLANT, BACK + 0.03, FRONT - 0.03);
    return [at, Math.max(floor(at, z) + 0.05, y + SLANT * z), z];
  }
  return [at, Math.min(y, VIEW_HEIGHT) + SLANT * z, z];
}
