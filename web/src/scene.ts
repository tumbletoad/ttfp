// The hearth and the stack of wood packed for scene.wgsl.
//
// x runs from the middle to the right, y up from the bottom of the picture, and z toward
// the viewer from the middle of the fire's depth, all in meters. The viewer looks a
// little down, so a point `z` toward them shows `SLANT * z` lower in the picture.

import { BED_DEPTH, BED_TOP, FLOOR, SLANT, SPAN_Z, VIEW_HEIGHT } from './camera';
import { airborne, body, type Body, type Grip, type Load, type Strike, simulate, snapshot, still, wake } from './motion';
import { BENT, bound, crook, extreme, kilograms, type Piece, pose, rim, sectionArea, shape, timber, touch, WEDGE } from './solid';
export { timber } from './solid';
export type { Load, Strike } from './motion';
import { type Key, Rng, fade, lattice, placeSeed } from './rng';

export const MARGIN = 0.15;
const COMPACT_BED = 0.45;
const LAST_STEP = 0.1;
const BED_SLOPE = 0.1;
/** The bed's front edge, meters toward the viewer, how far it wanders, and its back; how far each falls off. */
const BED_FRONT = 0.095;
const FRONT_JAG = 0.035;
const LUMP = 0.11;
const BED_BACK = 0.13;
const FRONT_RAMP = 0.04;
const BACK_RAMP = 0.05;
const LOG_SLOT = 0.3;
const SINK = 0.36;
const BALANCE = 0.0005;
const TILT = Math.sin(1.3);
// The r8uint visibility tile reserves zero for the hearth. The back row reaches slot MAX_LOGS + 1.
export const MAX_LOGS = 255;
const ADD_LIMIT = 64;
export const FIRST_FRESH = 4 * (MAX_LOGS + 2);

const LOGS_AT = 16;
const LOG_LEN = 16;

export const smooth = (x: number): number => {
  const t = Math.min(Math.max(x, 0), 1);
  return t * t * (3 - 2 * t);
};

/** How a log shows its side: bark and char, or a split face. */
const ROUND = 0;
const BARK_ON = 1;
const SPLIT = 2;
const BROKEN_A = 4;
const BROKEN_B = 8;

export type V3 = [number, number, number];

export type Opening = 'stack' | 'embers' | 'cabin';
export type WoodKind = 'log' | 'split' | 'twig';
// For a fire of twigs alone, pick longer, thicker ones. They still taper and keep their bark.
export type Stock = WoodKind | 'branch' | 'long';

const STOCK: Record<Stock, { span: [number, number]; depth: number; radius: [number, number] }> = {
  log:   { span: [0.23, 0.36], depth: 0.15, radius: [0.035, 0.05] },
  split: { span: [0.21, 0.32], depth: 0.12, radius: [0.026, 0.035] },
  twig:  { span: [0.14, 0.23], depth: 0.09, radius: [0.01, 0.015] },
  branch: { span: [0.25, 0.34], depth: 0.09, radius: [0.022, 0.026] },
  long: { span: [0.34, 0.46], depth: 0.14, radius: [0.042, 0.054] },
};

// The hand gets a fine, bent twig. The tender needs the extra fuel, and its branches snap along a straight axis.
const HAND_TWIG: typeof STOCK.twig = { span: [0.14, 0.21], depth: 0.07, radius: [0.0085, 0.012] };

export interface Log {
  /** The centers of the two cut ends, and the radius at each. */
  a: V3;
  b: V3;
  ra: number;
  rb: number;
  girth: [number, number, number, number];
  /** Opening logs have no stock label. Any log may already have a cut face. */
  kind?: WoodKind;
  /** Bark, split plane and broken ends, packed as the shader's numeric kind. */
  cuts: number;
  /** Permanent within a fire. The opening uses signed slot numbers, including zero. */
  grain: number;
  /** Fragments keep the cuts and roll of their parent. */
  source?: number;
  /** Metres into the original grain at the start of this fragment. */
  grainOffset?: number;
  core: boolean;
  /** Extra turn of the bark about its grain, radians from the seeded face. */
  roll?: number;
  /** Remaining kilograms, supplied with the worn shape. */
  mass?: number;
  /** Relative masses of the three tapered sections once the burn is uneven. */
  thirds?: readonly number[];
}

export function half(l: Log, right: boolean, grain: number, cut: number): Log {
  const at = (i: number) => l.a[i] + cut * (l.b[i] - l.a[i]);
  const mid: V3 = [at(0), at(1), at(2)];
  const r = l.ra + cut * (l.rb - l.ra);
  const cuts = (l.cuts & ~BENT) | (right ? BROKEN_A : BROKEN_B);
  const girth = l.girth.map((_, i) => {
    const t = right ? 3 * cut + i * (1 - cut) : i * cut;
    const j = Math.min(2, Math.floor(t));
    return l.girth[j] + (t - j) * (l.girth[j + 1] - l.girth[j]);
  }) as Log['girth'];
  const wood = { ...l, grain, source: l.source ?? l.grain, cuts, girth, thirds: undefined };
  return right
    ? { ...wood, a: mid, ra: r,
      grainOffset: (l.grainOffset ?? 0) + Math.hypot(mid[0] - l.a[0], mid[1] - l.a[1], mid[2] - l.a[2]) }
    : { ...wood, b: mid, rb: r };
}

function wood(rng: Rng, grain: number, core: boolean, x: number, z: number, span: number, depth: number, radius: number,
  kind?: WoodKind): Log {
  const twig = kind === 'twig';
  const small = radius * (twig ? rng.uniform(0.52, 0.72) : rng.uniform(0.7, 1));
  const flip = rng.uniform(-1, 1) < 0;
  return {
    a: [x - span / 2, 0, z - depth / 2], b: [x + span / 2, 0, z + depth / 2],
    ra: flip ? small : radius, rb: flip ? radius : small,
    // Keep the middle rings convex even at full taper.
    girth: twig ? [0.98, 1.04, 1.04, 0.98] :
      [rng.uniform(0.86, 0.96), rng.uniform(1.06, 1.13), rng.uniform(1.06, 1.13), rng.uniform(0.86, 0.96)],
    cuts: kind ? (kind === 'split' ? SPLIT : BARK_ON) : (rng.uniform(0, 1) < 0.25 ? SPLIT : ROUND),
    kind, grain, core,
  };
}

// A long beam can be wider than the hearth is deep. Reflect its heading at
// each lip without shortening the beam or stopping the wheel turn.
export function swingYaw(heading: number, turn: number, length: number) {
  if (length <= SPAN_Z) return heading + turn;
  const across = Math.round(heading / Math.PI) * Math.PI;
  const room = Math.asin(SPAN_Z / length);
  return across + room * 2 / Math.PI * Math.asin(Math.sin((heading + turn - across) * Math.PI / (2 * room)));
}

/** Lift the point u along the grain. An explicit pitch in radians can pass through vertical. */
export function grip(l: Log, u: number, hand: V3, turn = 0, pitch?: number): Log {
  const x = l.b[0] - l.a[0], y = l.b[1] - l.a[1], z = l.b[2] - l.a[2];
  const length = Math.hypot(x, y, z), heading = Math.atan2(z, x);
  const lift = hand[1] - (l.a[1] + u * y);
  const limit = Math.max(TILT * length, Math.abs(y));
  const dy = pitch === undefined ? Math.max(-limit, Math.min(limit, y + (2 * u - 1) * lift)) : length * Math.sin(pitch);
  let span = pitch === undefined ? Math.sqrt(Math.max(0, length * length - dy * dy)) : length * Math.cos(pitch);
  // Keep the heading in the endpoints even at the pole, as in pose().
  if (Math.abs(span) < length * 1e-9) span = length * 1e-9;
  const yaw = pitch === undefined ? heading + turn : swingYaw(heading, turn, length);
  const end = (t: number): V3 => [hand[0] + t * span * Math.cos(yaw), hand[1] + t * dy, hand[2] + t * span * Math.sin(yaw)];
  const moved = { ...l, a: end(-u), b: end(1 - u) };
  if (span < 0) moved.roll = (l.roll ?? 0) + Math.PI;
  return moved;
}

type Placement = 'hand' | 'tender' | 'add' | { slide: boolean; depth: boolean };
export type Hit = { log: Log; u: number; point: V3 };
/** Sparks thrown at one point of the picture, meters. */
export type Knock = { x: number; y: number; sparks: number };
export type Landing = {
  grain: number; x: number; z: number; mass: number; speed: number; energy: number; on: 'wood' | 'coals' | 'stone';
};

/** The share of the log's axis inside the picture's four edges. */
export function inFrame({ a, b }: Pick<Log, 'a' | 'b'>, halfWidth: number): number {
  let lo = 0, hi = 1;
  const clip = (p: number, q: number, min: number, max: number) => {
    if (p === q) {
      if (p < min || p > max) hi = 0;
      return;
    }
    const l = (min - p) / (q - p), r = (max - p) / (q - p);
    lo = Math.max(lo, Math.min(l, r));
    hi = Math.min(hi, Math.max(l, r));
  };
  clip(a[0], b[0], -halfWidth, halfWidth);
  clip(a[1] - SLANT * a[2], b[1] - SLANT * b[2], 0, VIEW_HEIGHT);
  return Math.max(0, hi - lo);
}

/** Less than half the piece shows now, and either half or more did before or it went further out. */
export function leaves(was: number, now: number, start = 0): boolean {
  return now < 0.5 - 1e-9 && (was >= 0.5 - 1e-9 || now < start - 1e-9);
}

type Point = { x: number; z: number };
const cross = (a: Point, b: Point) => a.x * b.z - a.z * b.x;

function difference(lo: ReturnType<typeof extreme>, hi: ReturnType<typeof extreme>) {
  return { x: lo.x - hi.x, y: lo.y - hi.y, z: lo.z - hi.z, s: lo.s, t: hi.s, h: hi.h, w: hi.w };
}

// The top of the difference of the two solids over (0,0) is their first vertical contact.
// Enclose that axis in a triangle, then lift its face to the surface.
function contact(base: Piece, p: Piece, cut = false,
  top = extreme(base, 0, 1, 0, cut), bottom = extreme(p, -0, -1, -0, cut)) {
  const support = (x: number, y: number, z: number) =>
    difference(extreme(base, x, y, z, cut), extreme(p, -x, -y, -z, cut));
  let a = difference(top, bottom), b = support(-a.x, 0, -a.z);
  if (a.x * b.x + a.z * b.z > 0) return;
  if (cross(a, b) < 0) [a, b] = [b, a];
  let c = support(a.z - b.z, 0, b.x - a.x);
  // A glancing contact at a bevel can take over 30 refinements.
  for (let step = 0; step < 64; step++) {
    const u = cross(b, c), v = cross(c, a), w = cross(a, b);
    if (u < 0 || v < 0) {
      if (u + v < 0) return;
      if (u < 0) a = c;
      else b = c;
      c = support(a.z - b.z, 0, b.x - a.x);
      continue;
    }
    const area = u + v + w;
    const x = ((c.y - a.y) * (b.z - a.z) - (b.y - a.y) * (c.z - a.z)) / area;
    const z = ((b.y - a.y) * (c.x - a.x) - (c.y - a.y) * (b.x - a.x)) / area;
    const q = support(x, 1, z);
    const y = q.x * x + q.y + q.z * z;
    if (y - (a.y * u + b.y * v + c.y * w) / area < 0.0001) {
      const s = (a.s * u + b.s * v + c.s * w) / area;
      const t = (a.t * u + b.t * v + c.t * w) / area;
      const firm = x * x + z * z < 1.2 && Math.min(s - base.start, base.end - s, t - p.start, p.end - t) > 0.023;
      return { y, h: (a.h * u + b.h * v + c.h * w) / area, w: (a.w * u + b.w * v + c.w * w) / area, firm, s };
    }
    if (cross(b, q) >= 0 && cross(q, a) >= 0) c = q;
    else if (cross(c, q) >= 0 && cross(q, b) >= 0) a = q;
    else b = q;
  }
  return { y: Infinity, h: 0, w: 0, firm: false, s: 0 };
}

/** Half the width of the bed at `spread`, in a frame `width` meters wide. */
export function bedHalf(width: number, spread: number): number {
  const s = Math.min(Math.max(spread, 0), 1);
  const compact = 0.5 * Math.min(COMPACT_BED, width);
  const within = compact + Math.max(0.5 * width - compact, 0) * s;
  return within + (MARGIN + BED_SLOPE) * smooth((s - 1) / LAST_STEP + 1);
}

const slots = (r: number) => Math.min(MAX_LOGS, Math.floor((r + 0.045) / LOG_SLOT));

/** Whether Wide leaves room for more wood than Center on a fresh hearth. */
export function canWidenPile(width: number, height: number): boolean {
  const view = width * (VIEW_HEIGHT / height);
  return slots(bedHalf(view, 0.9)) > slots(bedHalf(view, 0));
}

/** Where along the grain a point lies, from 0 to 1. */
function along(p: Piece, { a }: Log, x: number, y: number, z: number): number {
  return Math.max(0, Math.min(1, (((x - a[0]) * p.dx + (z - a[2]) * p.dz) * p.cos + (y - a[1]) * p.sin) / p.length));
}

/** How far a point lies outside a piece as the picture draws it. Negative inside. */
function outside(log: Log, p: Piece, x: number, y: number, z: number): number {
  const { a } = log;
  const flat = (x - a[0]) * p.dx + (z - a[2]) * p.dz;
  const s = flat * p.cos + (y - a[1]) * p.sin;
  const side = (z - a[2]) * p.dx - (x - a[0]) * p.dz, up = (y - a[1]) * p.cos - flat * p.sin;
  const u = Math.max(0, Math.min(1, s / p.length)), k = Math.min(2, Math.floor(3 * u));
  const r = (log.ra + u * (log.rb - log.ra)) * (log.girth[k] + (3 * u - k) * (log.girth[k + 1] - log.girth[k]));
  let v = p.c * side + p.s * up, w = p.c * up - p.s * side;
  if (p.bow) {
    v -= crook(u, p.bow.k) * p.bow.x;
    w -= crook(u, p.bow.k) * p.bow.y;
  }
  const radius = Math.hypot(v, w);
  const cut = Math.min(r, 0.35 * p.length) * (0.16 + 0.55 * Math.max(0, radius / r - 0.78));
  return Math.max(cut - Math.min(s, p.length - s), radius - 0.995 * r,
    v - p.cut * r, 0.95 * w - 0.32 * v - (0.45 + 0.4 * p.cut) * r);
}

/** How fast a blast right beside it throws a piece of wood, meters per second, and the most any number of them can. */
const BLAST = { throw: 0.86, most: 1.25, turn: 4, near: 0.05, far: 0.3 };

/** The hearth for a canvas of `width` by `height` pixels with a bed as wide as `spread` asks. */
export class Scene {
  readonly width: number;
  readonly height: number;
  readonly spread: number;
  readonly pitch: number;
  readonly bedHalf: number;
  readonly bedRadius: number;
  readonly bed: Float32Array;
  private readonly bedSlope: number;
  private readonly keys: Key[];
  private readonly pile: Body[];
  private hand?: Grip;
  private tenderY = 0;
  private nextGrain: number;
  /** A wider view adds no wood to a pile that ran out, to a view cleared by hand or to a hand-built opening. */
  private cleared: boolean;
  readonly strikes: Strike[];
  crack?: { grain: number; ratio: number; cut: number };
  readonly logs: Log[];
  /** Bursts this scene threw since the fire last took them. A copy starts with none. */
  readonly knocks: Knock[] = [];
  /** Strongest new contact, including kindling too light to throw sparks. */
  impact?: Landing;
  /** Only the strongest slip on coals can brush ash in a step. */
  scrape?: { x: number; z: number; power: number };

  /** A bed of a given `half` width keeps it and gets no wood of its own. */
  constructor(readonly key: Key, width: number, height: number, spread: number, start?: Opening | Scene, half?: number) {
    const previous = start instanceof Scene ? start : undefined;
    const rng = new Rng(key);
    this.width = width;
    this.height = height;
    this.spread = spread;
    this.pitch = VIEW_HEIGHT / Math.max(height, 1);
    // Narrow views crop the same hearth. Only newly exposed slots add wood.
    const old = half ?? previous?.bedHalf ?? 0;
    this.bedHalf = half ?? Math.max(old, bedHalf(width * this.pitch, spread));
    this.bedSlope = Math.min(BED_SLOPE, 0.5 * this.bedHalf);
    // lumps, pieces, blocks, bricks
    this.keys = [rng.next(), rng.next(), rng.next(), rng.next()];
    const r = Math.ceil((Math.max(this.halfWidth, this.bedHalf) + MARGIN + VIEW_HEIGHT / 4) / 0.03) + 1;
    if (previous && r <= previous.bedRadius) {
      this.bed = previous.bed;
      this.bedRadius = previous.bedRadius;
    } else {
      this.bed = new Float32Array(6 * (2 * r + 1));
      this.bedRadius = r;
      let i = 0;
      for (let y = 0; y < 6; y++) for (let x = -r; x <= r; x++) this.bed[i++] = lattice(this.keys[0], x, y);
    }
    this.nextGrain = previous?.nextGrain ?? FIRST_FRESH;
    this.hand = previous?.hand;
    this.strikes = previous?.strikes.slice() ?? [];
    this.crack = previous?.crack;
    this.pile = previous?.pile.map(snapshot) ?? [];
    const first = this.pile.length;
    // Neither hand-built opening should grow a second stack in a wider window.
    this.cleared = previous?.cleared ?? (start === 'embers' || start === 'cabin');
    if (start === 'cabin') this.cabin();
    // Retry an empty opening, but never restack a cleared bed.
    if (!this.cleared && this.bedHalf > old) this.stack(this.pile.length ? old : 0);
    this.weigh(first);
    this.logs = this.pile.map(p => p.log);
  }

  /** The hearth in another view. Its bed can grow and take new wood, but not while a hand has `held` a piece from it. */
  fit(width: number, height: number, spread = this.spread, held = false): Scene {
    return new Scene(this.key, width, height, spread, this, held ? this.bedHalf : undefined);
  }

  copy(): Scene {
    return new Scene(this.key, this.width, this.height, this.spread, this, this.bedHalf);
  }

  /** The pile as plain data. A piece on its way in counts as laid where it was going. */
  save() {
    const { width, height, spread, bedHalf, nextGrain, cleared } = this;
    return { width, height, spread, bedHalf, nextGrain, cleared,
      logs: this.pile.map(p => p.bringing?.target ?? p.log),
      rests: this.pile.map(p => p.awake ? null : p.contacts) };
  }

  /** Lays a saved pile again on a bed as wide as it had. What was moving has to find its own rest. */
  static restore(key: Key, saved: ReturnType<Scene['save']>): Scene {
    const scene = new Scene(key, saved.width, saved.height, saved.spread, undefined, saved.bedHalf);
    scene.nextGrain = saved.nextGrain;
    scene.cleared = saved.cleared;
    scene.logs.splice(0, Infinity, ...saved.logs);
    scene.pile.splice(0, Infinity, ...saved.logs.map(l => scene.make(shape(l, scene.keys[2][0]))));
    scene.pile.forEach((p, i) => {
      const rest = saved.rests[i];
      if (rest) p.contacts = rest;
      else wake(p);
    });
    return scene;
  }

  landing(grain: number): Log | undefined {
    return this.pile.find(p => p.log.grain === grain && !p.awake)?.log;
  }

  touching(grain: number): boolean {
    return this.pile.some(p => p.log.grain === grain && p.contacts.length);
  }

  still(grain: number): boolean {
    return this.pile.some(p => p.log.grain === grain && still(p));
  }

  tenderHeight(): number {
    return this.tenderY;
  }

  /** Nearest smooth wood on the camera ray, in picture metres. Ignore individual bark chips. */
  pick(x: number, y: number, shown?: ReadonlyMap<number, Log>): Hit | undefined {
    return this.pickFrom(x, y, this.pile, shown);
  }

  pickSaved(x: number, y: number, logs: readonly Log[]): Hit | undefined {
    return this.pickFrom(x, y, logs);
  }

  private pickFrom(x: number, y: number, pile: readonly (Piece | Log)[], shown?: ReadonlyMap<number, Log>): Hit | undefined {
    let hit: Hit | undefined;
    for (const item of pile) {
      const cached = 'log' in item;
      const log = cached ? shown?.get(item.log.grain) ?? item.log : item;
      // Reject rays outside the projected piece before rebuilding a saved or moving pose.
      const { a, b } = log, radius = bound(log);
      if (x < Math.min(a[0], b[0]) - radius || x > Math.max(a[0], b[0]) + radius) continue;
      const ay = a[1] - SLANT * a[2], by = b[1] - SLANT * b[2];
      const ry = radius * Math.sqrt(1 + SLANT * SLANT);
      if (y < Math.min(ay, by) - ry || y > Math.max(ay, by) + ry) continue;
      const p = cached && log === item.log ? item : shape(log, this.keys[2][0]);
      let z = Math.max(a[2], b[2]) + p.width;
      const back = Math.max(Math.min(a[2], b[2]) - p.width, hit?.point[2] ?? -Infinity);
      for (let i = 0; i < 64 && z > back; i++) {
        const h = y + SLANT * z;
        if (h < BED_TOP && h < this.bedBase(x, z)) break;
        const d = outside(log, p, x, h, z);
        if (d < 0.00005) {
          hit = { log, u: along(p, log, x, h, z), point: [x, h, z] };
          break;
        }
        z -= 0.65 * d;
      }
    }
    return hit;
  }

  private full(tender: boolean) {
    return this.logs.length >= MAX_LOGS || (!tender && this.logs.length >= ADD_LIMIT &&
      new Set(this.logs.map(l => l.source ?? l.grain)).size >= ADD_LIMIT);
  }

  // The axis can reach into the picture while the bevel leaves less than a pixel to pick.
  woodInView(): boolean {
    return this.pile.some(p => {
      if (this.isFresh(p.log)) return false;
      const inward = p.cx < 0 ? 1 : -1;
      return inFrame(p.log, this.halfWidth) && this.halfWidth + inward * extreme(p, inward, 0, 0, true).x >= this.pitch;
    });
  }

  /** A preview consumes no grain until the piece is laid. Integers must pack exactly in f32. */
  fresh(by: 'hand' | 'tender' = 'hand', stock: Stock = 'log'): Log | undefined {
    if (this.full(by === 'tender') || this.nextGrain > 2 ** 24) return;
    const rng = new Rng(placeSeed(this.key, this.nextGrain, 4));
    const side = 0.8 * Math.min(this.halfWidth, this.reach(this.spread));
    const hand = by === 'hand', fine = hand && stock === 'twig';
    const { span, depth, radius } = fine ? HAND_TWIG : STOCK[stock];
    const kind = stock === 'branch' ? 'twig' : stock === 'long' ? 'log' : stock;
    const l = wood(rng, this.nextGrain, false, rng.uniform(-side, side), rng.uniform(-0.075, 0.075),
      rng.uniform(...span), rng.uniform(-depth, depth), rng.uniform(...radius), kind);
    if (fine) l.cuts |= BENT;
    if (kind === 'split') {
      // Show both cleft faces in the hand. The tender offers the broad face of a fuller split.
      if (hand) l.cuts |= WEDGE;
      l.roll = (hand ? rng.uniform(-0.75, -0.4) : rng.uniform(0.05, 0.85)) - timber(l, this.keys[2][0]).roll;
    }
    l.a[1] = l.b[1] = 0.48;
    return l;
  }

  /** Keep cancellation snapshots independent, including in-flight pieces. */
  remove(grain: number, by?: 'hand'): Scene {
    const next = this.copy();
    const index = next.logs.findIndex(l => l.grain === grain);
    if (index >= 0) {
      next.disturb(grain);
      next.pile.splice(index, 1);
      next.logs.splice(index, 1);
      next.cleared ||= by === 'hand' ? !next.woodInView() : !next.pile.length;
      if (next.hand?.target.grain === grain) next.hand = undefined;
      if (next.crack?.grain === grain) next.crack = undefined;
    }
    return next;
  }

  private disturb(grain: number) {
    for (const p of this.pile) if (p.contacts.some(c => c.other === grain)) wake(p);
  }

  isFresh(log: Log): boolean {
    return log.grain === this.nextGrain;
  }

  private insert(log: Log, by: Placement = 'hand'): Body {
    const p = this.make(shape(log, this.keys[2][0]));
    const i = this.logs.findIndex(l => l.grain === log.grain);
    if (i !== -1) this.disturb(log.grain);
    const initial = p.cy;
    if (by === 'tender') p.cy = 0;
    for (const q of this.pile) {
      if (q.log.grain === log.grain) continue;
      const gap = contact(q, p, true)?.y ?? 0;
      if (gap > 0 && Number.isFinite(gap)) p.cy += gap;
    }
    const foot = extreme(p, 0, -1, 0, true);
    p.cy += Math.max(0, this.bedBase(foot.x, foot.z) - foot.y);
    if (by === 'add') p.cy += 0.04;
    if (by === 'tender') {
      this.tenderY = p.cy + p.width;
      p.cy += 0.018;
      const target = pose(p);
      let peak = p.cy + 0.055;
      for (const q of this.pile) if (Math.abs(q.cx - p.cx) < 0.65 * (p.length + q.length) + p.width + q.width) {
        peak = Math.max(peak, Math.max(q.log.a[1], q.log.b[1]) + p.width + q.width + 0.02);
      }
      p.bringing = { target, peak, age: 0 };
      p.cy = FLOOR + p.width; p.cz = 0.54; p.dx = p.cos = 1; p.dz = p.sin = 0;
    }
    if (initial !== p.cy) p.log = pose(p);
    const index = i === -1 ? this.pile.length : i;
    this.logs[index] = p.log;
    this.pile[index] = p;
    return p;
  }

  /** Hold a material point. Only the fixed-step solver moves the piece. */
  hold(target: Log, u: number): Scene {
    const next = this.copy();
    const p = next.pile.find(l => l.log.grain === target.grain) ?? next.insert(target);
    p.bringing = undefined;
    p.adjust = undefined;
    next.hand = { target, u };
    wake(p);
    return next;
  }

  /** A click on an empty hearth aims for the coals. Dragging picks its own spot. */
  add(log: Log, centre = false): Scene | undefined {
    const { a, b } = log;
    const scale = centre || !this.logs.length || this.halfWidth < VIEW_HEIGHT / 2 ? 0 : 0.5;
    return this.place(grip(log, 0.5, [(a[0] + b[0]) * scale, 0.15, (a[2] + b[2]) * scale]), 'add');
  }

  private release(log: Log, by: Placement, vx: number, vy: number, u: number): Scene | undefined {
    const tender = by === 'tender';
    const fresh = this.isFresh(log);
    const i = this.logs.findIndex(l => l.grain === log.grain);
    if (i < 0 && (!fresh || this.full(tender))) return;
    const held = this.hand?.target.grain === log.grain;
    if (held) log = this.logs[i];
    if (!tender && this.logs[i] !== log && !inFrame(log, this.halfWidth)) return;
    const next = this.copy();
    const p = i >= 0 && this.logs[i] === log ? next.pile[i] : next.insert(log, by);
    next.hand = undefined;
    if (this.hand && typeof by === 'object') p.adjust = { ...this.hand, ...by, age: 0 };
    if (fresh) next.nextGrain++;
    if (!held || ((vx || vy) && !p.contacts.length && !p.patches.length && Math.hypot(p.vx, p.vy, p.vz) < 0.05)) {
      p.vx = vx; p.vy = vy; p.vz = 0;
      const h = p.start + u * p.length;
      p.pitchRate = h * (vy * p.cos - vx * p.sin * p.dx) * 2 / (p.length * p.length);
      p.yawRate = p.rollRate = 0;
    }
    wake(p);
    return next;
  }

  place(held: Log, by: Placement = 'hand'): Scene | undefined {
    return this.release(held, by, 0, 0, 0.5);
  }

  toss(held: Log, vx: number, vy: number, u: number): Scene | undefined {
    return this.release(held, 'hand', vx, vy, u);
  }

  nudge(grain: number, u: number, shift: number): Scene {
    const next = this.copy();
    const p = next.pile.find(q => q.log.grain === grain);
    if (!p) return this;
    next.hand = undefined;
    p.vx += Math.sign(shift) * Math.sqrt(14 * Math.abs(shift)) * Math.min(1.5, 0.65 / p.mass);
    p.rollRate += 5 * Math.sign(shift);
    p.pitchRate += (0.5 - u) * 1.8;
    wake(p);
    return next;
  }

  /** The wood a ball of radius `r` at a point presses into: how deep, and the way out. */
  press([x, y, z]: V3, r: number): { depth: number; out: V3; log: Log } | undefined {
    let deepest: { depth: number; out: V3; log: Log } | undefined;
    for (const p of this.pile) {
      const { a, b } = p.log, room = r + p.width;
      if (x < Math.min(a[0], b[0]) - room || x > Math.max(a[0], b[0]) + room || y < Math.min(a[1], b[1]) - room ||
          y > Math.max(a[1], b[1]) + room || z < Math.min(a[2], b[2]) - room || z > Math.max(a[2], b[2]) + room) continue;
      const depth = r - outside(p.log, p, x, y, z);
      if (depth <= (deepest?.depth ?? 0)) continue;
      const e = 0.0015, way = (dx: number, dy: number, dz: number) =>
        outside(p.log, p, x + dx, y + dy, z + dz) - outside(p.log, p, x - dx, y - dy, z - dz);
      const out: V3 = [way(e, 0, 0), way(0, e, 0), way(0, 0, e)], size = Math.hypot(...out);
      deepest = { depth, log: p.log, out: size > 1e-9 ? [out[0] / size, out[1] / size, out[2] / size] : [0, 1, 0] };
    }
    return deepest;
  }

  /**
   * A blast at a point shoves the wood around it. Its pressure falls off within a few centimeters and ends at
   * `BLAST.far` (twice that for a big cracker). A light piece takes more of it, up to `BLAST.most`.
   */
  blast([x, y, z]: V3, power: number, big = false): Scene {
    const next = this.copy();
    let any = false;
    for (const p of next.pile) {
      if (p.bringing) continue;
      const dir: V3 = [p.dx * p.cos, p.sin, p.dz * p.cos];
      const t = Math.min(p.end, Math.max(p.start, (x - p.cx) * dir[0] + (y - p.cy) * dir[1] + (z - p.cz) * dir[2]));
      const away: V3 = [p.cx + t * dir[0] - x, p.cy + t * dir[1] - y, p.cz + t * dir[2] - z];
      const span = Math.hypot(...away), gap = Math.max(0, span - p.width) / (big ? 2 : 1);
      if (gap >= BLAST.far) continue;
      const pressure = power * (1 - smooth(gap / BLAST.far)) / (1 + (gap / BLAST.near) ** 2);
      // Pressure works on the face a piece turns to it, so the shove grows with its width and shrinks with its mass.
      const shove = BLAST.throw * pressure * Math.min(2.2, 18 * p.width / Math.sqrt(p.mass) * 0.55);
      if (shove < 0.012) continue;
      const k = span > 1e-4 ? 1 / span : 0;
      // The bed throws the blast back up. Limit the sideways kick to reduce the risk of losing logs in a narrow hearth.
      const sideways = Math.max(1, big ? power / 4 : power);
      const push: V3 = [away[0] * k * shove / sideways, (0.75 * away[1] * k + 0.4) * shove, 0.55 * away[2] * k * shove];
      const share = Math.min(1, Math.max(0, BLAST.most - Math.hypot(p.vx, p.vy, p.vz)) / Math.hypot(...push));
      p.vx += share * push[0]; p.vy += share * push[1]; p.vz += share * push[2];
      const lever = t * p.mass * p.invPitch * share, turn = (rate: number, more: number) =>
        Math.min(BLAST.turn, Math.max(-BLAST.turn, rate + more));
      p.pitchRate = turn(p.pitchRate, lever * (push[1] * p.cos - (push[0] * p.dx + push[2] * p.dz) * p.sin));
      p.yawRate = turn(p.yawRate, 0.6 * lever * (push[2] * p.dx - push[0] * p.dz));
      p.rollRate = turn(p.rollRate, 2.5 * share * (push[2] * p.dx - push[0] * p.dz));
      wake(p);
      any = true;
    }
    return any ? next : this;
  }

  /** Cancel a grip. Keep pieces that were already in flight moving unless the hand caught them. */
  resume(now: Scene, held: number): Scene {
    let next = new Scene(this.key, now.width, now.height, now.spread, this, this.bedHalf);
    const flights = new Map<number, Body>();
    for (const p of this.pile) {
      const grain = p.log.grain;
      const current = now.pile.find(q => q.log.grain === grain);
      if (!current) next = next.remove(grain, 'hand');
      else if (p.awake && grain !== held) flights.set(grain, current);
    }
    // Resolve throws together before testing the space they left behind.
    const blocked = [...flights].some(([grain, p]) =>
      p.contacts.some(c => c.other !== undefined && !flights.has(c.other)) ||
      next.pile.some(q => !flights.has(q.log.grain) && (q.contacts.some(c => c.other === grain) || touch(p, q))));
    if (!blocked) for (const [grain, p] of flights) {
      const i = next.logs.findIndex(l => l.grain === grain);
      next.logs[i] = p.log;
      next.pile[i] = snapshot(p);
    }
    // Only the live pile saw which wood was visible when the last piece left.
    next.cleared = now.cleared;
    return next;
  }

  mass(log: Log, fill = 1, roundVolume?: number): number {
    const key = this.keys[2][0];
    const { split, wedge } = timber(log, key);
    const volume = roundVolume === undefined ? shape(log, key).volume : roundVolume * sectionArea(split, wedge) / Math.PI;
    return kilograms(volume, fill);
  }

  private make(p: Piece) {
    const fill = p.log.grain < FIRST_FRESH ? new Rng(placeSeed(this.key, p.log.grain, 7)).uniform(0.32, 0.92) : 1;
    return body(p, fill);
  }

  loads(): Load[] {
    return this.pile.map(({ log, mass, contacts }) => ({ log, mass, contacts }));
  }

  private weigh(first: number) {
    for (let i = this.pile.length - 1; i >= first; i--) {
      const p = this.pile[i], [a, b] = p.holds;
      if (!a || !b) continue;
      let total = 9.81 * p.mass, moment = 0;
      for (const c of p.contacts) {
        total -= c.force;
        moment -= (p.start + c.u * p.length) * p.cos * c.force;
      }
      const right = Math.min(total, Math.max(0, (moment - a.h * total) / (b.h - a.h)));
      for (const [hold, force] of [[a, total - right], [b, right]] as const) {
        p.contacts.push({ u: (hold.h / p.cos - p.start) / p.length, force, other: hold.base });
        if (hold.base === undefined) continue;
        const j = this.pile.findIndex(q => q.log.grain === hold.base);
        const base = this.pile[j];
        base.contacts = [...base.contacts, { u: (hold.at! - base.start) / base.length, force: -force, other: p.log.grain }];
        if (j < first) { wake(p); wake(base); }
      }
    }
  }

  get canSplit(): boolean {
    return this.pile.length < MAX_LOGS && this.nextGrain < 2 ** 24;
  }

  /** Lose material in place. For an accepted cut the fuel ledger supplies the left mass. */
  erode(log: Log, cut: number, divide?: (left: Log, right: Log) => number, separation = 0): Scene {
    const index = this.logs.findIndex(l => l.grain === log.grain);
    const p = this.pile[index];
    if (!p || (p.awake && !cut)) return this;
    const next = this.copy();
    const trim = (end: V3, d: number): V3 => [end[0] + d * p.dx * p.cos, end[1] + d * p.sin, end[2] + d * p.dz * p.cos];
    log = { ...log, a: trim(log.a, 0.16 * (p.radii[0] - log.ra * log.girth[0])),
      b: trim(log.b, -0.16 * (p.radii[3] - log.rb * log.girth[3])) };
    next.disturb(log.grain);
    let pieces = [log];
    if (cut && this.canSplit) {
      pieces = [half(log, false, next.nextGrain++, cut), half(log, true, next.nextGrain++, cut)];
      const [left, right] = pieces;
      if (p.bow) {
        // Approximate the short fragments by chords meeting on the parent's curved grain.
        const bend = crook(cut, p.bow.k);
        const side = bend * (p.c * p.bow.x - p.s * p.bow.y);
        const up = bend * (p.s * p.bow.x + p.c * p.bow.y);
        const [x, y, z] = left.b;
        left.b = right.a = [x - p.dz * side - p.dx * p.sin * up, y + p.cos * up, z + p.dx * side - p.dz * p.sin * up];
        // When an upright twig breaks the new headings can differ by a half turn. Keep the bark facing the same way.
        for (const l of pieces) {
          const dx = l.b[0] - l.a[0], dz = l.b[2] - l.a[2];
          l.roll = p.roll + Math.atan2(p.sin * (p.dz * dx - p.dx * dz), p.dx * dx + p.dz * dz);
        }
      }
      const mass = log.mass ?? p.mass;
      if (divide) left.mass = divide(left, right);
      else { // A cut without a fuel ledger assumes uniform fill.
        const dry = this.mass(left);
        left.mass = mass * dry / (dry + this.mass(right));
      }
      right.mass = mass - left.mass;
      const [x, y, z] = pieces[1].a;
      next.knocks.push({ x, y: y + pieces[1].ra - SLANT * z, sparks: 6 });
    }
    next.logs.splice(index, 1, ...pieces);
    const bodies = pieces.map(l => this.make(shape(l, this.keys[2][0])));
    // The wedge pushes equally in opposite directions along the grain. The lighter end goes faster.
    const impulse = bodies.length < 2 ? 0 : separation / (1 / bodies[0].mass + 1 / bodies[1].mass);
    for (const b of bodies) {
      const x = b.cx - p.cx, y = b.cy - p.cy, z = b.cz - p.cz;
      const kick = (b === bodies[0] ? -impulse : impulse) / b.mass;
      b.vx = p.vx - p.pitchRate * p.dx * y - p.yawRate * z + kick * p.dx * p.cos;
      b.vy = p.vy + p.pitchRate * (p.dx * x + p.dz * z) + kick * p.sin;
      b.vz = p.vz - p.pitchRate * p.dz * y + p.yawRate * x + kick * p.dz * p.cos;
      b.pitchRate = p.pitchRate; b.yawRate = p.yawRate; b.rollRate = p.rollRate;
      wake(b);
    }
    next.pile.splice(index, 1, ...bodies);
    return next;
  }

  glide(dt: number, t: number): Map<number, Log> | undefined {
    const p = this.pile.find(q => q.awake);
    if (!p || t <= 0) return;
    const { a, b } = p.log;
    const shown = new Map<number, Log>();
    const show = (from: Body, to: Body) => {
      const drift = Math.abs(to.cx - from.cx) + Math.abs(to.cy - from.cy) + Math.abs(to.cz - from.cz);
      const turn = Math.abs(to.sin - from.sin) + Math.abs(to.cos - from.cos) +
        Math.abs(to.dx - from.dx) + Math.abs(to.dz - from.dz);
      if (drift + to.length * turn + to.width * Math.abs(to.roll - from.roll) > this.pitch / 16) {
        shown.set(to.log.grain, pose(to));
      }
    };
    const low = Math.min(a[1], b[1]) - p.width - 0.1;
    if (low > BED_TOP && this.pile.every(q => q === p || (!q.awake && Math.max(q.log.a[1], q.log.b[1]) + q.width < low))) {
      show(p, airborne(p, dt, t, this.hand));
      return shown;
    }
    const next = this.copy();
    simulate(next, next.pile, dt, this.hand, t);
    for (let i = 0; i < next.pile.length; i++) {
      const q = next.pile[i];
      if (q.awake || q.quiet) show(this.pile[i], q);
    }
    return shown;
  }

  /** One fixed physics tick. Sleeping bodies retain both their object identity and their last bearing forces. */
  advance(dt: number, exits?: number[]): boolean {
    this.impact = undefined;
    this.scrape = undefined;
    if (!this.pile.some(p => p.awake)) return false;
    simulate(this, this.pile, dt, this.hand);
    for (let i = 0; i < this.pile.length; i++) {
      const p = this.pile[i];
      if (!p.awake && !p.quiet) continue;
      const old = p.log;
      this.logs[i] = p.log = pose(p);
      if (!p.awake) p.quiet = 0;
      if (exits && !p.bringing && this.hand?.target.grain !== p.log.grain) {
        const was = inFrame(old, this.halfWidth), now = inFrame(p.log, this.halfWidth);
        // A landed log can slip past halfway. Keep a third in reach, even if it bounces.
        if ((was > 0 && now <= 0) || (was >= 1 / 3 && now < 1 / 3) ||
            (leaves(was, now) && !p.contacts.some(c => c.other === undefined))) {
          exits.push(p.log.grain);
        }
      }
    }
    return true;
  }

  get halfWidth(): number {
    return 0.5 * this.width * this.pitch;
  }

  /** How far from the middle the fire burns when it has spread as far as `spread`. */
  reach(spread: number): number {
    return bedHalf(2 * this.halfWidth, spread);
  }

  private bump(x: number, row: number): number {
    const at = Math.floor(x), t = fade(x - at);
    const stride = 2 * this.bedRadius + 1, i = row * stride + this.bedRadius + at, j = i + stride;
    const a = this.bed[i] + (this.bed[i + 1] - this.bed[i]) * t;
    const b = this.bed[j] + (this.bed[j + 1] - this.bed[j]) * t;
    return a + (b - a) * 0.5;
  }

  /** The top of the bed of embers at `x`, `z`, before its coals: as `bed_base` in scene.wgsl. */
  bedBase(x: number, z: number): number {
    if (Math.abs(x) >= this.bedHalf || z >= BED_FRONT + FRONT_JAG || z <= -BED_BACK - 0.02) return FLOOR;
    const lumps = 0.7 + 0.3 * this.bump(x / LUMP, 0);
    const edge = smooth((this.bedHalf - Math.abs(x)) / Math.max(this.bedSlope, 1e-6));
    let depth = BED_DEPTH * lumps * edge;
    if (z > BED_FRONT - FRONT_JAG - FRONT_RAMP) {
      const front = BED_FRONT + FRONT_JAG * (0.7 * this.bump(x / 0.09, 2) + 0.3 * this.bump(x / 0.03, 3));
      depth *= smooth((front - z) / FRONT_RAMP);
    } else if (z < -BED_BACK + 0.02 + BACK_RAMP) {
      const back = -BED_BACK + 0.02 * this.bump(x / 0.09, 4);
      depth *= smooth((z - back) / BACK_RAMP);
    }
    return FLOOR + depth;
  }

  private drop(p: Piece, laid: Piece[]): Piece | undefined {
    p.cy = 0;
    const { dx, dz, cx, cz, start, end, width, length, radii } = p;
    const near = [];
    const reach = Math.max(-start, end);
    for (const q of laid) {
      // Project both logs on the two side normals and along the falling log.
      const x = q.cx - cx, z = q.cz - cz, r = width + q.width;
      const span = Math.max(-q.start, q.end) * q.cos, cross = Math.abs(q.dx * dz - q.dz * dx);
      if (Math.abs(x * dz - z * dx) > r + span * cross ||
          Math.abs(x * q.dz - z * q.dx) > r + reach * cross) continue;
      const along = x * dx + z * dz, dot = (q.dx * dx + q.dz * dz) * q.cos;
      const a = along + dot * q.start, b = along + dot * q.end;
      const low = Math.min(a, b) - q.width, high = Math.max(a, b) + q.width;
      if (low > end + width || high < start - width) continue;
      near.push({ q, low, high, peak: extreme(q, 0, 1, 0) });
    }
    const center = 0.5 * (rim(p, 1, 0).side + rim(p, -1, 0).side);
    const foot = rim(p, 0, -1);
    const inset = 0.16 + 0.55 * Math.max(0, Math.hypot(foot.side, foot.up) - 0.78);
    const ground = [];
    for (let i = 0; i <= 9; i++) {
      const s = Math.max(start + inset * radii[0], Math.min(end - inset * radii[3], start + length * i / 9));
      const t = 3 * (s - start) / length, k = Math.floor(t);
      const r = radii[k] + (t - k) * (radii[k + 1] - radii[k]);
      const w = r * foot.side;
      const bed = this.bedBase(cx + s * dx - w * dz, cz + s * dz + w * dx);
      ground.push({ s, down: -r * foot.up, w, r, bed });
    }

    for (let i = 0; i < 6; i++) {
      let height = -Infinity;
      const left: { h: number; w: number; y: number; base?: number; at?: number } = { h: 0, w: 0, y: -Infinity };
      const right = { ...left };
      const bear = (h: number, w: number, y: number, seat: number, base?: number, at?: number) => {
        height = Math.max(height, y);
        if (h > start * 0.28 && h < end * 0.28) return;
        const side = h < 0 ? left : right;
        if (seat >= side.y && seat !== -Infinity) { side.h = h; side.w = w; side.y = seat; side.base = base; side.at = at; }
      };
      // Test the top of the pile first, preserving the first support on ties.
      const bottom = near.length ? extreme(p, -0, -1, -0) : undefined;
      const radius = width * Math.abs(p.sin);
      for (let j = near.length - 1; j >= 0; j--) {
        const { q, low, high, peak } = near[j];
        if (low > end * p.cos + radius || high < start * p.cos - radius) continue;
        const hit = contact(q, p, false, peak, bottom);
        if (hit) {
          bear(hit.h, hit.w, hit.y, hit.firm ? hit.y : -Infinity, q.log.grain, hit.s);
        }
      }
      for (let j = ground.length - 1; j >= 0; j--) {
        const g = ground[j];
        const h = g.s * p.cos + g.down * p.sin;
        const base = Math.max(FLOOR, g.bed - SINK * g.r);
        const y = base + p.cos * g.down - p.sin * g.s;
        bear(h, g.bed > FLOOR ? center * g.r : g.w, y, y + Math.min(0.006, g.bed - base));
      }
      const span = right.h - left.h;
      if (height - Math.min(left.y, right.y) < BALANCE) {
        if (!Number.isFinite(height)) return;
        const offset = (left.w * right.h - right.w * left.h) / span;
        if (Math.abs(offset - center * width) > width * 0.28) return;
        p.holds = [left, right];
        p.cy = height;
        p.log = pose(p);
        return p;
      }
      const next = Math.max(-0.5, Math.min(0.5, p.sin + p.cos * (right.y - left.y) / span));
      if (Math.abs(next - p.sin) < 0.001) return;
      p.sin = next;
      p.cos = Math.sqrt(1 - p.sin * p.sin);
    }
  }

  /** Cross two splits over the pair below, leaving an open flue through the middle. */
  private cabin(): void {
    const blocks = this.keys[2][0];
    for (let course = 0; course < 4; course++) {
      const across = course % 2 === 1;
      const pair = [];
      for (const side of [-1, 1]) {
        const grain = 2 * course + Number(side > 0);
        const rng = new Rng(placeSeed(this.key, grain, 5));
        for (let trial = 0; trial < 24; trial++) {
          const skew = rng.uniform(-0.023, 0.023);
          const split = wood(rng, grain, course === 0,
            across ? rng.uniform(-0.01, 0.01) : side * rng.uniform(0.096, 0.108),
            -0.014 + (across ? side * rng.uniform(0.069, 0.078) : rng.uniform(-0.008, 0.008)),
            across ? rng.uniform(0.34, 0.37) : skew, across ? skew : rng.uniform(0.26, 0.29),
            rng.uniform(0.031, 0.038), 'split');
          // A split on its rounded back can bear on both rails.
          split.roll = rng.uniform(-0.45, 0.45) - timber(split, blocks).turn;
          const log = this.drop(shape(split, blocks), this.pile);
          if (log) { pair.push(this.make(log)); break; }
        }
      }
      if (pair.length < 2) return;
      this.pile.push(...pair);
    }
  }

  private stack(old: number): void {
    const laid = this.pile;
    const before = slots(old);
    const place = (i: number, row: number) => {
      const rng = new Rng(placeSeed(this.key, i, row));
      const lay = (x: number, z: number, span: number, depth: number, radius: number) => {
        if (laid.length >= MAX_LOGS) return;
        // Frame a new portrait pile without moving existing wood on rotation.
        if (this.halfWidth < VIEW_HEIGHT / 2) {
          const edge = 0.94 * this.halfWidth;
          span = Math.min(span, 2 * edge);
          const room = edge - span / 2;
          x = Math.max(-room, Math.min(room, x));
        }
        const l = wood(rng, 4 * i + row, row === 0, x, z, span, depth, radius);
        const log = this.drop(shape(l, this.keys[2][0]), laid);
        if (log) laid.push(this.make(log));
        return log;
      };
      return { rng, lay };
    };

    const half = slots(this.bedHalf);
    const slot = Math.min(LOG_SLOT, this.bedHalf / (half + 0.48));
    // On a phone the two back logs can each be almost as wide as the picture.
    // Cut them to share the bed instead of stacking them on top of each other.
    const narrow = !half && this.halfWidth < LOG_SLOT;
    // Short, oblique pieces in the coals leave air between the long ones.
    const core = (i: number) => {
      const { rng, lay } = place(i, 0);
      const x = (i + rng.uniform(-0.06, 0.06)) * slot;
      const across = i !== 0 && rng.uniform(0, 1) < 0.3;
      const depth = across ? Math.sign(rng.uniform(-1, 1)) * rng.uniform(0.135, 0.2) : rng.uniform(-0.105, 0.105);
      lay(x, rng.uniform(-0.012, 0.025),
        slot * (across ? rng.uniform(0.19, 0.45) : rng.uniform(0.62, 0.86)), depth,
        Math.min(0.22 * slot, rng.uniform(0.036, 0.059)));
    };
    if (!old) core(0);
    for (let i = before + 1; i <= half && laid.length < MAX_LOGS; i++) { core(-i); core(i); }
    if (this.bedHalf < 0.16) return;

    // The flow has room in front of the back pieces and behind the leaning ones.
    for (let i = -half; i <= half + 1 && laid.length < MAX_LOGS; i++) {
      if (old >= 0.16 && i >= -before && i <= before + 1) continue;
      const { rng, lay } = place(i, 1);
      const x = (i - 0.5 + rng.uniform(-0.14, 0.14)) * (narrow ? this.bedHalf : slot);
      if (Math.abs(x) > this.bedHalf) continue;
      for (let trial = 0; trial < 2; trial++) {
        if (lay(x, rng.uniform(-0.126, -0.102), narrow ? this.bedHalf * rng.uniform(0.66, 0.84) : rng.uniform(0.205, 0.32),
          rng.uniform(-0.028, 0.028), rng.uniform(0.032, 0.049))) break;
      }
    }

    for (let i = -half; i <= half && laid.length < MAX_LOGS; i++) {
      if (old >= 0.16 && Math.abs(i) <= before) continue;
      const { rng, lay } = place(i, 3);
      if (i !== 0 && rng.uniform(0, 1) < 0.24) continue;
      for (let trial = 0; trial < 7; trial++) {
        const dir = rng.uniform(-1, 1) > 0 ? 1 : -1;
        const span = rng.uniform(0.13, 0.39);
        const x = (i + rng.uniform(-0.31, 0.31)) * slot + 0.3 * span * dir;
        if (Math.abs(x) > this.bedHalf - 0.06) continue;
        if (lay(x, rng.uniform(0.049, 0.09),
          span, dir * rng.uniform(0.145, 0.235), rng.uniform(0.033, 0.053))) break;
      }
    }

    // Long pieces cross the gaps last so they can rest on the inclined wood.
    for (let i = -half; i < half && laid.length < MAX_LOGS; i++) {
      if (i >= -before && i < before) continue;
      const { rng, lay } = place(i, 2);
      for (let trial = 0; trial < 4; trial++) {
        const x = (i + rng.uniform(0.27, 0.73)) * slot;
        if (lay(x, rng.uniform(-0.025, 0.051),
          slot + rng.uniform(0.105, 0.21), rng.uniform(-0.155, 0.155), rng.uniform(0.037, 0.055))) break;
      }
    }
  }

  /** The scene as scene.wgsl reads it. */
  pack(logs = this.logs): Float32Array {
    const out = new Float32Array(LOGS_AT + LOG_LEN * Math.max(logs.length, 1));
    const bits = new Uint32Array(out.buffer);
    out[0] = this.bedHalf;
    out[1] = this.bedSlope;
    out[2] = logs.length;
    out[3] = this.pitch;
    for (let k = 0; k < 4; k++) {
      bits[4 + 2 * k] = this.keys[k][0];
      bits[5 + 2 * k] = this.keys[k][1];
    }
    out[14] = this.width;
    out[15] = this.height;
    logs.forEach((l, n) => {
      out.set([...l.a, ...l.b, l.ra, l.rb, ...l.girth, l.cuts, l.source ?? l.grain, 0, l.grainOffset ?? 0], LOGS_AT + n * LOG_LEN);
    });
    return out;
  }
}
