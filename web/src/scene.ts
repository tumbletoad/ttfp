// The hearth and the stack of wood packed for scene.wgsl.
//
// x runs from the middle to the right, y up from the bottom of the picture, and z toward
// the viewer from the middle of the fire's depth, all in meters. The viewer looks a
// little down, so a point `z` toward them shows `SLANT * z` lower in the picture.

import { BED_DEPTH, BED_TOP, FLOOR, SLANT, VIEW_HEIGHT } from './camera';
import { DT } from './grid';
import { type Key, Rng, lattice, noise, placeSeed } from './rng';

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
/** The steepest pitch of a held or thrown piece, as a sine. */
const TILT = 0.7;
// The r8uint visibility tile reserves zero for the hearth. The back row reaches slot MAX_LOGS + 1.
export const MAX_LOGS = 255;
const ADD_LIMIT = 64;
export const FIRST_FRESH = 4 * (MAX_LOGS + 2);

/** Charring wood, kilograms per cubic meter. An impact knocks one spark loose per `KNOCK_ENERGY` joules, up to `KNOCK_MOST`. */
const WOOD_DENSITY = 400;
const KNOCK_ENERGY = 0.12;
const KNOCK_LEAST = 2;
const KNOCK_MOST = 10;
const BREAK_SPARKS = 6;
/** Below this a held piece only rests against the wood, m/s. */
const PRESS_REST = 0.1;

const LOGS_AT = 16;
const LOG_LEN = 16;

export const smooth = (x: number): number => {
  const t = Math.min(Math.max(x, 0), 1);
  return t * t * (3 - 2 * t);
};

/** How a log shows its side: bark and char, or a split face. */
const ROUND = 0;
const SPLIT = 2;
const BROKEN_A = 4;
const BROKEN_B = 8;

type V3 = [number, number, number];

export interface Log {
  /** The centers of the two cut ends, and the radius at each. */
  a: V3;
  b: V3;
  ra: number;
  rb: number;
  girth: [number, number, number, number];
  kind: number;
  /** Permanent within a fire. The opening uses signed slot numbers, including zero. */
  grain: number;
  /** Fragments keep the cuts and roll of their parent. */
  source?: number;
  /** Metres into the original grain at the start of this fragment. */
  grainOffset?: number;
  core: boolean;
}

export function half(l: Log, right: boolean, grain: number, cut: number): Log {
  const at = (i: number) => l.a[i] + cut * (l.b[i] - l.a[i]);
  const mid: V3 = [at(0), at(1), at(2)];
  const r = l.ra + cut * (l.rb - l.ra);
  const kind = l.kind | (right ? BROKEN_A : BROKEN_B);
  const girth = l.girth.map((_, i) => {
    const t = right ? 3 * cut + i * (1 - cut) : i * cut;
    const j = Math.min(2, Math.floor(t));
    return l.girth[j] + (t - j) * (l.girth[j + 1] - l.girth[j]);
  }) as Log['girth'];
  const wood = { ...l, grain, source: l.source ?? l.grain, kind, girth };
  return right
    ? { ...wood, a: mid, ra: r,
      grainOffset: (l.grainOffset ?? 0) + Math.hypot(mid[0] - l.a[0], mid[1] - l.a[1], mid[2] - l.a[2]) }
    : { ...wood, b: mid, rb: r };
}

function wood(rng: Rng, grain: number, core: boolean, x: number, z: number, span: number, depth: number, radius: number): Log {
  const small = radius * rng.uniform(0.7, 1);
  const flip = rng.uniform(-1, 1) < 0;
  return {
    a: [x - span / 2, 0, z - depth / 2], b: [x + span / 2, 0, z + depth / 2],
    ra: flip ? small : radius, rb: flip ? radius : small,
    // Keep the middle rings convex even at full taper.
    girth: [rng.uniform(0.86, 0.96), rng.uniform(1.06, 1.13), rng.uniform(1.06, 1.13), rng.uniform(0.86, 0.96)],
    kind: rng.uniform(0, 1) < 0.25 ? SPLIT : ROUND, grain, core,
  };
}

/** Lift the point u of the way along the grain to the hand, turning about it in plan. */
export function grip(l: Log, u: number, hand: V3, turn = 0, pitch?: number): Log {
  const x = l.b[0] - l.a[0], y = l.b[1] - l.a[1], z = l.b[2] - l.a[2];
  const length = Math.hypot(x, y, z), yaw = Math.atan2(z, x) + turn;
  const lift = hand[1] - (l.a[1] + u * y);
  const rise = pitch === undefined ? y + (2 * u - 1) * lift : pitch * length;
  const dy = Math.max(-TILT * length, Math.min(TILT * length, rise));
  const span = Math.sqrt(length * length - dy * dy);
  const end = (t: number): V3 => [hand[0] + t * span * Math.cos(yaw), hand[1] + t * dy, hand[2] + t * span * Math.sin(yaw)];
  return { ...l, a: end(-u), b: end(1 - u) };
}

const polar = (angle: number) => ({ x: Math.cos(angle), y: Math.sin(angle) });

/** Seed and orient the cuts as in timber in scene.wgsl. */
export function timber(l: Log, blocksKey: number) {
  const state = (Math.imul((l.source ?? l.grain) ^ blocksKey, 747796405) + 2891336453) >>> 0;
  const w = Math.imul((state >>> ((state >>> 28) + 4)) ^ state, 277803737);
  const seed = (w >>> 22) ^ w;
  const roll = 2.4 * ((seed & 1023) / 1024 - 0.42);
  const split = (l.kind & SPLIT ? 0.28 : 0.8) + 0.17 * (seed >>> 22) / 1024;
  return { roll, split };
}

function shape(log: Log, key: number) {
  const { roll, split: cut } = timber(log, key);
  const c = Math.cos(roll), s = Math.sin(roll), bark = 0.995;
  const split = cut / bark, bevel = (0.45 + 0.4 * cut) / bark;
  const edge = Math.sqrt(1 - split * split);
  const angle = Math.atan2(0.95, -0.32), arc = Math.acos(bevel / Math.hypot(0.95, 0.32));
  const corners = [{ x: split, y: edge }, { x: split, y: -edge }, polar(angle - arc), polar(angle + arc)];
  for (const p of corners) {
    p.x = Math.min(p.x, split);
    p.y = Math.min(p.y, (bevel + 0.32 * p.x) / 0.95);
  }

  // The furthest point in a direction lies on the round bark or at a corner of a split.
  const rim = (side: number, up: number) => {
    const u = c * side + s * up, v = c * up - s * side;
    const length = Math.sqrt(u * u + v * v);
    let x = u / length, y = v / length;
    if (!length || x > split || 0.95 * y - 0.32 * x > bevel) {
      let best = -Infinity;
      for (const p of corners) {
        const d = p.x * u + p.y * v;
        if (d > best) { best = d; x = p.x; y = p.y; }
      }
    }
    return { side: bark * (c * x - s * y), up: bark * (s * x + c * y) };
  };
  const x = log.b[0] - log.a[0], z = log.b[2] - log.a[2];
  const span = Math.hypot(x, z), dx = x / span, dz = z / span;
  const y = log.b[1] - log.a[1], length = y ? Math.hypot(span, y) : span;
  const sin = y / length, cos = span / length;
  const radii = log.girth.map((g, i) => g * (log.ra + (log.rb - log.ra) * i / 3));
  let mass = 0, moment = 0;
  for (let i = 0; i < 3; i++) {
    const a = radii[i], b = radii[i + 1], volume = a * a + a * b + b * b;
    mass += volume;
    moment += i * volume + (a * a + 2 * a * b + 3 * b * b) / 4;
  }
  const start = -length * moment / (3 * mass), end = start + length;
  const cx = log.a[0] - start * dx * cos, cz = log.a[2] - start * dz * cos;
  const bases: number[] = [];
  const holds: Hold[] = [];
  return { log, rim, radii, start, end, length, dx, dz, cx, cz, cy: log.a[1] - start * sin, sin, cos, c, s, cut,
    width: Math.max(...radii), bases, holds, precarious: false };
}

type Piece = ReturnType<typeof shape>;
/** A bearing: its horizontal arm from the centroid, and the base and the place on its axis, if not the bed. */
type Hold = { h: number; base?: number; at?: number };
/** A thrown piece: picture metres per second, and how fast its pitch turns. */
type Flight = { vx: number; vy: number; spin: number };
/** `speed`: of the last step, m/s. `quiet`: the impact that began it already threw its sparks. */
type Fall = { from: Piece; now: Piece; age: number; distance: number; lift: number; drop: number; speed: number;
  flight?: Flight; quiet?: boolean; arriving?: boolean };
export type Hit = { log: Log; u: number; point: V3 };
/** Sparks thrown at one point of the picture, meters. */
export type Knock = { x: number; y: number; sparks: number };

const minus = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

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

function pose(p: Piece): Log {
  const end = (s: number): V3 => [p.cx + s * p.dx * p.cos, p.cy + s * p.sin, p.cz + s * p.dz * p.cos];
  return { ...p.log, a: end(p.start), b: end(p.end) };
}

function between(from: Piece, to: Piece, f: number): Piece {
  const mix = (a: number, b: number) => a + f * (b - a);
  const dx = mix(from.dx, to.dx), dz = mix(from.dz, to.dz), span = Math.hypot(dx, dz);
  const sin = mix(from.sin, to.sin);
  return { ...to, cx: mix(from.cx, to.cx), cz: mix(from.cz, to.cz), cy: mix(from.cy, to.cy),
    dx: dx / span, dz: dz / span, sin, cos: Math.sqrt(1 - sin * sin) };
}

function extreme(p: Piece, x: number, y: number, z: number, cut: boolean) {
  const forward = p.dx * x + p.dz * z, side = p.dx * z - p.dz * x;
  const along = p.cos * forward + p.sin * y, up = p.cos * y - p.sin * forward;
  const rim = p.rim(side, up);
  const radial = rim.side * side + rim.up * up;
  let i = 0, best = -Infinity;
  for (let j = 0; j < 4; j++) {
    const d = j * p.length / 3 * along + p.radii[j] * radial;
    if (d > best) { i = j; best = d; }
  }
  let r = p.radii[i], s = p.start + i * p.length / 3;
  // The opening rejects end contacts. An existing piece can land on the bevel itself.
  if (cut && (i === 0 || i === 3)) {
    const dir = i === 0 ? 1 : -1;
    const across = Math.hypot(side, up);
    const reach = across ? radial / across : 0;
    const inset = (0.16 + 0.55 * Math.max(0, reach - 0.78)) * r;
    const slope = 3 * (p.radii[i + dir] - r) / p.length;
    const tip = 0.16 * r;
    if (reach > 0.78 && -0.55 * along * dir > across + 0.55 * slope * radial) {
      s += dir * tip;
      r = (r + tip * slope) * 0.78 / reach;
    } else {
      s += dir * inset;
      r += inset * slope;
    }
  }
  const h = p.cos * s - p.sin * r * rim.up, w = r * rim.side;
  return { x: p.cx + p.dx * h - p.dz * w, z: p.cz + p.dz * h + p.dx * w,
    y: p.cy + p.sin * s + p.cos * r * rim.up, s, h, w };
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

/** Runs a search that pauses before each trial drop, to its end or for `limit` resumes. Undefined while unfinished. */
export function search<T>(work: Generator<void, T>, limit = Infinity): T | undefined {
  for (let i = 0; i < limit; i++) {
    const r = work.next();
    if (r.done) return r.value;
  }
}

/** The hearth for a canvas of `width` by `height` pixels with a bed as wide as `spread` asks. */
export class Scene {
  readonly width: number;
  readonly height: number;
  readonly spread: number;
  readonly pitch: number;
  readonly bedHalf: number;
  private readonly bedSlope: number;
  private readonly keys: Key[];
  private readonly pile: Piece[];
  private readonly falling: Map<number, Fall>;
  private nextGrain: number;
  private emptied: boolean;
  /** The visitor took the last piece. Wider views reveal no more wood until a fresh fire. */
  private cleared: boolean;
  /** How fast the held piece was pressed against the wood at the carry that made this scene, m/s. */
  private pressing = 0;
  /** Where the hand asked for the held piece at that carry. */
  private hand?: Log;
  readonly logs: Log[];
  /** Bursts this scene threw since the fire last took them. A copy starts with none. */
  readonly knocks: Knock[] = [];

  constructor(readonly key: Key, width: number, height: number, spread: number, previous?: Scene) {
    const rng = new Rng(key);
    this.width = width;
    this.height = height;
    this.spread = spread;
    this.pitch = VIEW_HEIGHT / Math.max(height, 1);
    // Narrow views crop the same hearth. Only newly exposed slots add wood.
    const old = previous?.bedHalf ?? 0;
    this.bedHalf = Math.max(old, bedHalf(width * this.pitch, spread));
    this.bedSlope = Math.min(BED_SLOPE, 0.5 * this.bedHalf);
    // lumps, pieces, blocks, bricks
    this.keys = [rng.next(), rng.next(), rng.next(), rng.next()];
    this.nextGrain = previous?.nextGrain ?? FIRST_FRESH;
    this.falling = new Map(previous?.falling);
    this.pile = previous?.pile.slice() ?? [];
    this.emptied = previous?.emptied ?? false;
    this.cleared = previous?.cleared ?? false;
    // Retry an empty opening, but never restack a cleared bed. Wood handles a natural vacancy.
    if (!previous || (!this.emptied && !this.cleared && this.bedHalf > old)) this.stack(this.pile.length ? old : 0);
    this.logs = this.pile.map(p => this.falling.get(p.log.grain)?.now.log ?? p.log);
  }

  fit(width: number, height: number, spread = this.spread): Scene {
    return new Scene(this.key, width, height, spread, this);
  }

  landing(grain: number): Log | undefined {
    if (this.falling.get(grain)?.flight) return;
    return this.pile.find(p => p.log.grain === grain)?.log;
  }

  /** The tender prefers a broad seat over a slightly lower perch. */
  tenderHeight(): number {
    const p = this.pile.at(-1)!;
    return Math.max(p.log.a[1], p.log.b[1]) + (p.precarious ? p.width : 0);
  }

  /** Nearest smooth wood on the camera ray, in picture metres. Ignore individual bark chips. */
  pick(x: number, y: number, shown?: Log): Hit | undefined {
    let hit: Hit | undefined;
    for (const rest of this.pile) {
      const p = shown?.grain === rest.log.grain ? shape(shown, this.keys[2][0]) : this.now(rest);
      const { log, width } = p, { a, b } = log;
      if (x < Math.min(a[0], b[0]) - width || x > Math.max(a[0], b[0]) + width) continue;
      let z = Math.max(a[2], b[2]) + width;
      const back = Math.max(Math.min(a[2], b[2]) - width, hit?.point[2] ?? -Infinity);
      for (let i = 0; i < 64 && z > back; i++) {
        const h = y + SLANT * z;
        if (h < this.bedBase(x, z)) break;
        const along = (x - a[0]) * p.dx + (z - a[2]) * p.dz;
        const s = along * p.cos + (h - a[1]) * p.sin;
        const side = (z - a[2]) * p.dx - (x - a[0]) * p.dz, up = (h - a[1]) * p.cos - along * p.sin;
        const u = Math.max(0, Math.min(1, s / p.length)), k = Math.min(2, Math.floor(3 * u));
        const r = p.radii[k] + (3 * u - k) * (p.radii[k + 1] - p.radii[k]);
        const v = p.c * side + p.s * up, w = p.c * up - p.s * side, radius = Math.hypot(v, w);
        const cut = 0.16 * r + 0.55 * Math.max(0, radius - 0.78 * r);
        const d = Math.max(cut - Math.min(s, p.length - s), radius - 0.995 * r,
          v - p.cut * r, 0.95 * w - 0.32 * v - (0.45 + 0.4 * p.cut) * r);
        if (d < 0.00005) {
          hit = { log, u, point: [x, h, z] };
          break;
        }
        z -= 0.65 * d;
      }
    }
    return hit;
  }

  /** A preview consumes no grain until the piece is laid. Integers must pack exactly in f32. */
  fresh(by: 'hand' | 'tender' = 'hand'): Log | undefined {
    if (this.pile.length >= (by === 'hand' ? ADD_LIMIT : MAX_LOGS) || this.nextGrain > 2 ** 24) return;
    const rng = new Rng(placeSeed(this.key, this.nextGrain, 4));
    const side = 0.8 * Math.min(this.halfWidth, this.reach(this.spread));
    const l = wood(rng, this.nextGrain, false, rng.uniform(-side, side), rng.uniform(-0.075, 0.075), rng.uniform(0.23, 0.36),
      rng.uniform(-0.15, 0.15), rng.uniform(0.035, 0.05));
    let height = 0.48;
    for (const q of this.logs) height = Math.max(height, q.a[1] + 0.12, q.b[1] + 0.12);
    l.a[1] = l.b[1] = height;
    return l;
  }

  /** Keep the original scene through a gesture. Discarding the proposal cancels it. */
  remove(grain: number, by?: 'hand'): Scene {
    return search(this.removing(grain, by))!;
  }

  *removing(grain: number, by?: 'hand'): Generator<void, Scene> {
    const next = this.fit(this.width, this.height);
    const index = next.pile.findIndex(p => p.log.grain === grain);
    if (index >= 0) {
      next.pile.splice(index, 1);
      next.emptied = !next.pile.length;
      next.cleared ||= by === 'hand' && next.emptied;
      next.logs.splice(index, 1);
      next.falling.delete(grain);
      yield* next.settle(index, new Set([grain]));
    }
    return next;
  }

  private now(p: Piece) {
    return this.falling.get(p.log.grain)?.now ?? p;
  }

  /** A piece in flight bears on nothing and holds nothing up. */
  private flying(p: Piece): boolean {
    return !!this.falling.get(p.log.grain)?.flight;
  }

  private above(index: number) {
    return this.pile.slice(index + 1).filter(l => !this.flying(l)).map(l => this.now(l));
  }

  /** Pull toward the viewer unless the load catches the front face. */
  draw(log: Log): number {
    const i = this.logs.findIndex(l => l.grain === log.grain), p = this.now(this.pile[i]);
    const q = this.above(i).find(l => (contact(l, p, true)?.y ?? 0) > 0.0001);
    if (!q) return 0;
    const hit = contact(p, q, true);
    return hit && q.cz + q.dz * hit.h + q.dx * hit.w > p.cz + p.width * 0.6 ? -1 : 1;
  }

  /** Draw a trapped piece toward the viewer. Keep the weight on it while the contact lasts. */
  carry(held: Log, stride: number, origin: Scene = this, shove = 0, manualDepth = false): Scene {
    const i = this.logs.findIndex(l => l.grain === held.grain);
    let p = shape(held, this.keys[2][0]);
    let aim = held;
    if (i >= 0 && !this.isFresh(held)) {
      const current = stride === 0 && held !== this.logs[i] ? p : this.now(this.pile[i]);
      const above = this.above(i);
      const covered = (q: Piece) => above.some(o => (contact(o, q, true)?.y ?? 0) > 0.0001);
      const first = origin.pile.find(q => q.log.grain === held.grain) ?? current;
      const under = above.length > 0 && (covered(first) || covered(current));
      // On the way back into the pile, let depth yield before losing the picked point.
      if (!manualDepth && !above.length && current.cz > p.cz && current.cz > first.cz) {
        for (const dz of [0, 0.02, 0.04, 0.06, 0.08]) {
          const y = p.cy + SLANT * dz;
          const q = { ...p, cy: y, cz: p.cz + dz };
          this.clear(q, i);
          if (q.cy <= y + BALANCE) { p = q; break; }
        }
      }
      const travel = Math.hypot(p.cx - current.cx, under ? 0 : p.cy - current.cy, p.cz - current.cz,
        0.5 * p.length * (p.dz - current.dz), 0.5 * p.length * (p.sin - current.sin));
      const fit = (q: Piece) => {
        q.cy = Math.min(q.cy, current.cy + stride);
        let ceiling = Infinity;
        if (covered(q)) for (const other of above) {
          let hit = contact(q, other, true);
          if (hit && !Number.isFinite(hit.y)) hit = contact(q, other);
          if (hit && Number.isFinite(hit.y)) {
            const start = origin.pile.find(l => l.log.grain === other.log.grain);
            const give = start?.bases.includes(held.grain) ? Math.min(0.003, Math.max(0, start.cy + 0.016 - other.cy)) : 0;
            ceiling = Math.min(ceiling, q.cy - hit.y + give);
          }
        }
        q.cy = Math.min(q.cy, ceiling);
        this.clear(q, i);
        if (!above.length && this.falling.size) this.clear(q, i, 1);
        return q.cy <= ceiling + 0.0001 && Math.abs(q.cy - current.cy) < stride + 0.001;
      };
      const limit = travel > stride ? stride / travel : 1;
      aim = pose(between(current, p, limit));
      for (let f = limit;; f /= 2) {
        const q = between(current, p, f);
        if (fit(q)) { p = q; break; }
        if (f === limit && p.cy > current.cy + 0.005 && !covered(current)) {
          const lift = { ...current, cy: current.cy + Math.min(stride, p.cy - current.cy) };
          if (fit(lift)) { p = lift; break; }
        }
        // A blocked end can still slide along its load as it comes out.
        if (under && p.cz > current.cz + 0.002 && p.cy - first.cy > SLANT * (p.cz - first.cz)) {
          const step = Math.min(f * travel, 0.012, p.cz - current.cz);
          const dx = (Math.sign(shove) || 1) * step;
          const slide = { ...current, cx: current.cx + dx, cz: current.cz + step / 2 };
          if (fit(slide)) { p = slide; break; }
          slide.cx = current.cx - step;
          slide.cy = current.cy;
          if (!shove && fit(slide)) { p = slide; break; }
        }
        // Keep deliberate small movements. Stop backtracking when only creep is possible.
        if (f * travel * 0.5 < 0.002) {
          const slide = { ...current, cx: current.cx + Math.max(-stride, Math.min(stride, shove)) };
          p = shove && fit(slide) ? slide : { ...current };
          break;
        }
      }
      if (covered(p) || (under && above.some(q => q.cy + q.width + p.width > p.cy))) {
        const next = this.fit(this.width, this.height);
        next.logs[i] = p.log = pose(p);
        next.pile[i] = p;
        next.falling.delete(held.grain);
        search(next.settle(i + 1, new Set([held.grain]), true));
        return this.press(next, p, aim, held);
      }
    }
    const next = this.remove(held.grain);
    const y = p.cy;
    next.clear(p, next.pile.length);
    // A free piece rises over wood that falls into it no faster than the hand could lift it.
    if (i >= 0 && i === this.pile.length - 1 && !this.isFresh(held)) p.cy = Math.min(p.cy, y + stride);
    p.log = pose(p);
    next.pile.push(p);
    next.logs.push(p.log);
    return this.press(next, p, aim, held);
  }

  /**
   * A held piece knocks once, at the step the wood first blocks it, with the speed the hand
   * moved it along the blocked way, whatever share of the step was left at contact. The
   * hand's own motion leaves out any gap between hand and wood, so a graze comes in at none.
   */
  private press(next: Scene, p: Piece, aim: Log, hand: Log): Scene {
    const da = minus(aim.a, p.log.a), db = minus(aim.b, p.log.b);
    next.pressing = Math.max(Math.hypot(...da), Math.hypot(...db)) / DT;
    next.hand = hand;
    const last = this.hand?.grain === hand.grain ? this.hand : undefined;
    if (!last || this.pressing >= PRESS_REST || next.pressing < PRESS_REST) return next;
    const into = (blocked: V3, from: V3, to: V3) => {
      const n = Math.hypot(...blocked);
      return n > 1e-6 ? Math.max(0, minus(to, from).reduce((sum, v, j) => sum + v * blocked[j], 0) / n) / DT : 0;
    };
    next.knock(p, p.log, da, db, Math.max(into(da, last.a, hand.a), into(db, last.b, hand.b)));
    return next;
  }

  /** Stopping `speed` m/s of a piece's motion knocks sparks loose where it leads. */
  private knock(p: Piece, at: Log, da: V3, db: V3, speed: number): void {
    let volume = 0;
    for (let i = 0; i < 3; i++) volume += p.radii[i] ** 2 + p.radii[i] * p.radii[i + 1] + p.radii[i + 1] ** 2;
    volume *= Math.PI * p.length / 9;
    const sparks = Math.min(KNOCK_MOST, Math.floor(0.5 * WOOD_DENSITY * volume * speed * speed / KNOCK_ENERGY));
    if (sparks < KNOCK_LEAST) return;
    // The end that moved more leads, on the side its motion faces.
    const la = Math.hypot(...da), lb = Math.hypot(...db), u = (lb + 1e-9) / (la + lb + 2e-9);
    const d = da.map((v, j) => v + u * (db[j] - v)), n = Math.hypot(...d);
    const r = at.ra + u * (at.rb - at.ra);
    const lead = n > 1e-9 ? d.map(v => r * v / n) : [0, -r, 0];
    const point = at.a.map((v, j) => v + u * (at.b[j] - v) + lead[j]);
    this.knocks.push({ x: point[0], y: point[1] - SLANT * point[2], sparks });
  }

  isFresh(log: Log): boolean {
    return log.grain === this.nextGrain;
  }

  /** A click on an empty hearth aims for the coals. Dragging picks its own spot. */
  add(log: Log): Scene | undefined {
    if (!this.logs.length) {
      const { a, b } = log;
      log = grip(log, 0.5, [(a[0] + b[0]) / 4, a[1], (a[2] + b[2]) / 4]);
    }
    return this.place(log);
  }

  place(held: Log, by: 'hand' | 'tender' = 'hand'): Scene | undefined {
    return search(this.placing(held, by));
  }

  /** As place, pausing before each trial drop. */
  *placing(held: Log, by: 'hand' | 'tender' = 'hand'): Generator<void, Scene | undefined> {
    const fresh = this.isFresh(held);
    const limit = by === 'hand' ? ADD_LIMIT : MAX_LOGS;
    if (fresh ? this.pile.length >= limit : !this.logs.some(l => l.grain === held.grain)) return;
    const index = this.logs.indexOf(held);
    const heldHere = !fresh && index >= 0;
    if (heldHere && index < this.logs.length - 1) {
      const from = this.pile[index], above = this.above(index);
      const under = above.some(q => (contact(q, from, true)?.y ?? 0) > 0.0001);
      if (under || !above.some(q => (contact(from, q, true)?.y ?? 0) > 0)) {
        const target = search(this.rest(from, index, this.halfWidth, true));
        if (target && Math.max(target.log.a[2], target.log.b[2]) <= 0.1901) {
          const next = this.fit(this.width, this.height);
          const distance = next.move(index, from, target);
          search(next.settle(index + 1, new Set([held.grain, ...next.falling.keys()]), false, distance));
          return next;
        }
      }
    }
    const next = this.remove(held.grain);
    const from = shape(held, this.keys[2][0]);
    const rest = yield* next.rest(from, next.pile.length, by === 'hand' ? this.halfWidth : this.bedHalf, heldHere);
    if (!rest) return;
    next.emptied = false;
    if (fresh) next.nextGrain++;
    let lift = 0;
    if (by === 'tender') {
      // Bring wood over the front lip, initially below the picture and outside the gas.
      from.cx = rest.cx;
      from.cz = 0.54;
      from.cy = FLOOR + from.width;
      from.dx = from.cos = 1;
      from.dz = from.sin = 0;
      lift = rest.cy + 0.08;
      const span = Math.max(rest.end, -rest.start) + rest.width;
      for (const q of next.pile) {
        const { a, b } = q.log;
        if (Math.min(a[0], b[0]) > rest.cx + span + q.width ||
            Math.max(a[0], b[0]) < rest.cx - span - q.width) continue;
        lift = Math.max(lift, Math.max(a[1], b[1]) + q.width + rest.width + 0.03);
      }
    } else if (heldHere) {
      // The grip was already visible. A new landing must be reachable without lifting it.
      const check = { ...from };
      next.clear(check, next.pile.length);
      if (check.cy > from.cy + 0.001) return;
    } else {
      from.cy = Math.max(from.cy, rest.cy);
      next.clear(from, next.pile.length);
    }
    from.log = pose(from);
    next.move(next.pile.length, from, rest, lift, fresh && index < 0);
    return next;
  }

  /** Go back to this pile, but let throws other than `held` go on as they have in `now`. */
  resume(now: Scene, held: number): Scene {
    let next = this.fit(this.width, this.height);
    // Wood that left the picture meanwhile stays gone.
    for (const p of this.pile) if (!now.logs.some(l => l.grain === p.log.grain)) next = next.remove(p.log.grain, 'hand');
    for (const [grain, fall] of this.falling) {
      const i = next.pile.findIndex(p => p.log.grain === grain), j = now.pile.findIndex(p => p.log.grain === grain);
      if (!fall.flight || grain === held || j < 0) continue;
      next.pile[i] = now.pile[j];
      next.logs[i] = now.logs[j];
      const moving = now.falling.get(grain);
      if (moving) next.falling.set(grain, moving);
      else next.falling.delete(grain);
    }
    return next;
  }

  /** Let a free piece fly from the hand, held `u` of the way along its grain. */
  toss(held: Log, vx: number, vy: number, u: number): Scene | undefined {
    const fresh = this.isFresh(held);
    if (fresh ? this.pile.length >= ADD_LIMIT : !this.logs.some(l => l.grain === held.grain)) return;
    const next = this.remove(held.grain);
    const p = shape(held, this.keys[2][0]);
    next.clear(p, next.pile.length);
    p.log = pose(p);
    next.emptied = false;
    if (fresh) next.nextGrain++;
    next.pile.push(p);
    next.logs.push(p.log);
    const flight = { vx, vy, spin: (u - 0.5) * vy / p.length };
    next.falling.set(held.grain, { from: p, now: p, age: 0, distance: 0, lift: 0, drop: 0, speed: 0, flight });
    return next;
  }

  /** Where a thrown piece flies `age` seconds after release. */
  private flown({ from, flight }: Fall, age: number): Piece {
    const { vx, vy, spin } = flight!;
    // The pitch turns at the spin and eases off before the piece stands on end.
    const sin = TILT * Math.tanh(Math.atanh(Math.max(-0.99, Math.min(0.99, from.sin / TILT))) + spin * age / TILT);
    const p = { ...from, cx: from.cx + vx * age, cy: from.cy + vy * age - 4.905 * age * age,
      sin, cos: Math.sqrt(1 - sin * sin) };
    p.log = pose(p);
    return p;
  }

  /** Whether a piece at `p` cuts into the hearth or another piece as they stand now. */
  private struck(p: Piece, index: number): boolean {
    const low = extreme(p, 0, -1, 0, true);
    if (low.y < this.bedBase(low.x, low.z)) return true;
    const box = (l: Log, r: number) => [0, 1, 2].map(k => [Math.min(l.a[k], l.b[k]) - r, Math.max(l.a[k], l.b[k]) + r]);
    const mine = box(p.log, p.width);
    const into = (a: Piece, b: Piece) => {
      let hit = contact(a, b, true);
      if (hit && !Number.isFinite(hit.y)) hit = contact(a, b);
      return !!hit && Number.isFinite(hit.y) && hit.y > 0.0001;
    };
    return this.pile.some((rest, j) => {
      if (j === index) return false;
      const q = this.now(rest);
      if (box(q.log, q.width).some(([lo, hi], k) => lo > mine[k][1] || hi < mine[k][0])) return false;
      // Earlier wood lies below in the support order. Held, flying and later wood only touches.
      return j < index && !this.flying(rest) ? into(q, p) : into(q, p) && into(p, q);
    });
  }

  /** Move a thrown piece along its arc. Report whether it met something on the way. */
  private fly(i: number, fall: Fall, dt: number): boolean {
    const grain = fall.from.log.grain;
    const end = this.flown(fall, fall.age + dt);
    const travel = Math.hypot(end.cx - fall.now.cx, end.cy - fall.now.cy) + 0.5 * end.length * Math.abs(end.sin - fall.now.sin);
    const steps = Math.max(1, Math.ceil(travel / 0.01));
    let now = fall.now, hit = false;
    for (let k = 1; k <= steps && !hit; k++) {
      const age = fall.age + dt * k / steps;
      const next = k === steps ? end : this.flown(fall, age);
      if (!this.struck(next, i)) {
        now = next;
        continue;
      }
      hit = true;
      // Strike once, at the arc's speed at contact, leading the way the substep went.
      const { vx, vy } = fall.flight!;
      this.knock(now, now.log, minus(next.log.a, now.log.a), minus(next.log.b, now.log.b), Math.hypot(vx, vy - 9.81 * age));
    }
    this.pile[i] = now;
    this.logs[i] = now.log;
    this.falling.set(grain, { ...fall, now, age: fall.age + dt });
    return hit;
  }

  /** Come down from the last clear point of a flight on the supports there. */
  private land(i: number): void {
    const from = this.pile[i];
    const rest = search(this.rest({ ...from, bases: [] }, i, this.halfWidth, true)) ??
      this.drop({ ...from, bases: [] }, this.pile.slice(0, i), 'stop')!;
    this.move(i, from, rest);
    this.falling.set(from.log.grain, { ...this.falling.get(from.log.grain)!, quiet: true });
    search(this.settle(i + 1, new Set([from.log.grain])));
  }

  nudge(grain: number, u: number, distance: number): Scene {
    const i = this.logs.findIndex(l => l.grain === grain);
    const p = this.pile[i];
    if (!p) return this;
    const below = this.pile.slice(0, i);
    for (const shift of [distance, distance / 2, distance / 4]) {
      const turn = (2 * u - 1) * shift / p.length;
      const moved = grip(p.log, -p.start / p.length, [p.cx + shift, p.cy, p.cz], turn);
      const rest = this.drop(shape(moved, this.keys[2][0]), below, 'rest');
      if (!rest || rest.cy > p.cy + 0.01 || this.blocked(rest, i)) continue;
      const next = this.fit(this.width, this.height);
      next.move(i, shape(this.logs[i], this.keys[2][0]), rest);
      search(next.settle(i + 1, new Set([grain])));
      return next;
    }
    return this;
  }

  /** Each piece at rest with its bearings, bottom first, for the wood's statics. */
  bearing(): readonly Readonly<Pick<Piece, 'log' | 'start' | 'end' | 'cos' | 'holds'>>[] {
    return this.pile;
  }

  /** Lose material in place. A snap at `cut` is the wood's decision. */
  *erode(log: Log, cut: number): Generator<void, Scene> {
    const index = this.logs.findIndex(l => l.grain === log.grain);
    const p = this.pile[index];
    if (!p || this.falling.size) return this;
    const next = this.fit(this.width, this.height);
    // The bevel starts 0.16 radii in. A thinning end must not grow into its neighbour.
    const trim = (end: V3, d: number): V3 => [end[0] + d * p.dx * p.cos, end[1] + d * p.sin, end[2] + d * p.dz * p.cos];
    log = { ...log, a: trim(log.a, 0.16 * (p.radii[0] - log.ra * log.girth[0])),
      b: trim(log.b, -0.16 * (p.radii[3] - log.rb * log.girth[3])) };
    const changed = new Set([log.grain]);
    let pieces = [log];
    if (cut && this.pile.length < MAX_LOGS && this.nextGrain < 2 ** 24) {
      pieces = [half(log, false, next.nextGrain++, cut), half(log, true, next.nextGrain++, cut)];
      const [x, y, z] = pieces[1].a;
      next.knocks.push({ x, y: y + pieces[1].ra - SLANT * z, sparks: BREAK_SPARKS });
      if (p.sin < 0) pieces.reverse();
      for (const piece of pieces) changed.add(piece.grain);
    }
    next.logs.splice(index, 1, ...pieces);
    next.pile.splice(index, 1, ...pieces.map(l => shape(l, this.keys[2][0])));
    yield* next.settle(index, changed);
    return next;
  }

  private blocked(p: Piece, index: number): boolean {
    for (let j = index + 1; j < this.pile.length; j++) {
      const upper = this.pile[j];
      if (this.flying(upper)) continue;
      const give = upper.bases.includes(p.log.grain) ? 0.002 : 0.0004;
      if ((contact(p, upper, true)?.y ?? 0) > give) return true;
    }
    return false;
  }

  /** Try the old footprint first, then let an unbalanced piece slip a little. */
  private *rest(p: Piece, index: number, within = this.halfWidth, held = false): Generator<void, Piece | undefined> {
    const laid = this.pile.slice(0, index);
    const release = index === this.pile.length;
    const steps = release || held ? [0, 0.02, 0.04, 0.07, 0.1, 0.13, 0.16, 0.2, 0.25]
      : [0, 0.012, 0.03, 0.055, 0.085, 0.12];
    // Let depth absorb a missed contact before sliding away from the hand.
    const lateral = p.log.grain === this.nextGrain ? 1 : 0.5;
    const bearing = Math.atan2(p.dz, p.dx);
    for (const step of steps) {
      for (let i = 0; i < (step ? 8 : 1); i++) {
        const a = i * Math.PI / 4;
        const cx = p.cx + step * (release ? lateral * Math.sin(a) : Math.cos(a));
        const yaw = release ? bearing + 4 * step * (Math.sin(2 * a) - p.dz) : bearing;
        const dz = Math.sin(yaw);
        let cz = p.cz + step * (release ? Math.cos(a) : Math.sin(a));
        if (held && !release) cz = Math.min(cz, 0.19 - Math.max(p.start * dz, p.end * dz));
        if (release && step) {
          const left = dz * p.start, right = dz * p.end;
          cz = Math.max(-0.18 - Math.min(left, right), Math.min(0.19 - Math.max(left, right), cz));
        }
        const direct = held && !step;
        yield;
        const q = this.drop(direct ? { ...p, cz, bases: [] } :
          { ...p, cx, cz, dx: Math.cos(yaw), dz, sin: 0, cos: 1, bases: [] }, laid, 'rest');
        if (!q) continue;
        if (release) {
          if (Math.min(q.log.a[0], q.log.b[0]) > within || Math.max(q.log.a[0], q.log.b[0]) < -within) continue;
          if (Math.min(q.log.a[2], q.log.b[2]) < -0.18 || Math.max(q.log.a[2], q.log.b[2]) > 0.19) continue;
          if (Math.max(q.log.a[1], q.log.b[1]) > VIEW_HEIGHT - 0.12) continue;
          // A freed piece must be able to tip onto both bearings from the hand.
          if (!held) return q;
        }
        // Ash gives under the hand. It cannot lift a piece already resting evenly on it.
        if (direct && cz === p.cz && !q.bases.length && q.sin === p.sin && q.cy > p.cy) return { ...p, bases: [], holds: q.holds };
        if (q.cy > p.cy + (direct ? BALANCE : 0.0001) || this.blocked(q, index)) continue;
        if ([0.25, 0.5, 0.75].every(f => {
          const mid = between(p, q, f);
          this.clear(mid, index, f);
          return mid.cy <= p.cy + 0.001 && !this.blocked(mid, index);
        })) return q;
      }
    }
    // A trapped piece cannot slip. Let it come down on the first obstruction.
    if (!release && (!held || this.above(index).some(q => (contact(q, p, true)?.y ?? 0) > 0.0001))) {
      return this.drop({ ...p, bases: [] }, laid, 'stop');
    }
  }

  private *settle(start: number, changed: Set<number>, straight = false, distance = 0): Generator<void, void> {
    for (let i = start; i < this.pile.length; i++) {
      const p = this.pile[i];
      if (!changed.has(p.log.grain) && !p.bases.some(g => changed.has(g))) continue;
      const rest = straight ? this.drop({ ...p, bases: [] }, this.pile.slice(0, i), 'stop') : yield* this.rest(p, i);
      if (!rest) continue;
      if (straight) {
        const prior = this.now(p);
        if (rest.cy > prior.cy + 0.0031) {
          this.falling.delete(p.log.grain);
          this.pile[i] = prior;
          continue;
        }
        rest.bases = p.bases;
        rest.holds = p.holds;
      }
      distance = Math.max(distance, this.move(i, shape(this.logs[i], this.keys[2][0]), rest));
      changed.add(p.log.grain);
    }
    // Let an upper piece ride a tipping support instead of overtaking it.
    for (const grain of changed) {
      const fall = this.falling.get(grain);
      if (fall && distance > fall.distance) this.falling.set(grain, { ...fall, distance });
    }
  }

  private move(i: number, from: Piece, to: Piece, lift = 0, arriving = false): number {
    const slip = Math.hypot(from.cx - to.cx, from.cz - to.cz);
    const distance = Math.max(0.012, from.cy - to.cy, slip, to.length * Math.abs(from.sin - to.sin) / 2);
    this.pile[i] = to;
    this.logs[i] = from.log;
    const speed = this.falling.get(to.log.grain)?.speed ?? 0;
    this.falling.set(to.log.grain, { from, now: from, age: 0, distance, lift, drop: 0, speed, arriving });
    return distance;
  }

  private clear(now: Piece, index: number, fraction = 0): void {
    now.cy += Math.max(0, FLOOR - extreme(now, 0, -1, 0, true).y);
    for (let j = 0; j < index; j++) {
      const q = this.pile[j];
      const moving = this.falling.get(q.log.grain);
      if (moving?.flight) continue;
      const base = moving ? (fraction ? between(moving.now, q, fraction) : moving.now) : q;
      let hit = contact(base, now, true);
      if (hit && !Number.isFinite(hit.y)) hit = contact(base, now);
      if (hit && Number.isFinite(hit.y)) now.cy += Math.max(0, hit.y);
    }
  }

  glide(dt: number, t: number): Log | undefined {
    if (this.falling.size !== 1) return;
    const fall = this.falling.values().next().value!;
    const i = this.logs.indexOf(fall.now.log);
    const next = this.fit(this.width, this.height);
    next.advance(dt, undefined, true);
    const then = next.now(next.pile[i]);
    if (then.log !== fall.now.log) return pose(between(fall.now, then, t));
  }

  /** Advance the moving poses in place. Support order stays fixed. `exits` hears of each piece that moved out of the picture. */
  advance(dt: number, exits?: number[], preview = false): boolean {
    if (!this.falling.size) return false;
    const landed: number[] = [];
    // Going wholly out of sight leaves too, however little showed before.
    const out = (i: number, was: number, now = inFrame(this.logs[i], this.halfWidth)) =>
      exits && (leaves(was, now) || (was > 0 && now <= 0)) && exits.push(this.pile[i].log.grain);
    for (const [i, to] of this.pile.entries()) {
      const grain = to.log.grain;
      const fall = this.falling.get(grain);
      if (!fall) continue;
      const was = exits ? inFrame(this.logs[i], this.halfWidth) : 0;
      if (fall.flight) {
        if (this.fly(i, fall, dt)) landed.push(i);
        out(i, was);
        continue;
      }
      const { from, distance, lift } = fall;
      const age = fall.age + dt;
      const f = lift ? Math.min(1, age / 1.22) : Math.min(1, 4.905 * age * age / distance);
      const turn = lift ? smooth(age / 0.94) : f;
      const now = between(from, to, turn);
      if (lift) {
        // Lead with the inner end, completing the turn before the short drop.
        const u = f * f * (2.5 - 1.5 * f);
        const arc = 4 * u * (1 - u);
        now.cy = from.cy + (to.cy - from.cy) * u + (lift - (from.cy + to.cy) / 2) * arc;
        const swing = (to.cx < 0 ? 1 : -1) * smooth(age / 0.24) * (1 - smooth((age - 0.24) / 0.8));
        now.cx -= 0.4 * to.length * swing;
        now.sin += 0.2 * swing;
        now.cos = Math.sqrt(1 - now.sin * now.sin);
      }
      this.clear(now, i);
      // A support can hold a log up while it turns. When it slips out, only
      // the previous step's actual drop carries over.
      const limit = fall.now.cy - fall.drop - 9.81 * dt * dt;
      if (!lift) now.cy = Math.max(now.cy, limit);
      const rested = f === 1 && (lift || limit <= to.cy) &&
        (!to.bases.some(g => this.falling.has(g)) || now.cy < to.cy + 0.0001);
      if (!rested) now.log = pose(now);
      const log = rested ? to.log : now.log;
      const da = minus(log.a, fall.now.log.a), db = minus(log.b, fall.now.log.b);
      const speed = Math.max(Math.hypot(...da), Math.hypot(...db)) / dt;
      this.logs[i] = log;
      if (rested) {
        this.falling.delete(grain);
        if (!fall.quiet) this.knock(to, log, da, db, Math.max(speed, fall.speed));
      } else {
        // Wood that stops a falling piece takes the speed it lost. Steady sliding loses none.
        if (!fall.quiet && fall.speed > speed) this.knock(now, log, da, db, fall.speed - speed);
        const drop = Math.max(0, fall.now.cy - now.cy);
        this.falling.set(grain, { ...fall, now, age, drop, speed });
      }
      // Let new logs arrive on narrow screens.
      if (!fall.arriving) out(i, was);
    }
    if (!preview) for (const i of landed) this.land(i);
    return true;
  }

  get halfWidth(): number {
    return 0.5 * this.width * this.pitch;
  }

  /** How far from the middle the fire burns when it has spread as far as `spread`. */
  reach(spread: number): number {
    return bedHalf(2 * this.halfWidth, spread);
  }

  /** The top of the bed of embers at `x`, `z`, before its coals: as `bed_base` in scene.wgsl. */
  bedBase(x: number, z: number): number {
    if (Math.abs(x) >= this.bedHalf || z >= BED_FRONT + FRONT_JAG || z <= -BED_BACK - 0.02) return FLOOR;
    const lumps = 0.7 + 0.3 * noise(this.keys[0], x / LUMP, 0.5);
    const edge = smooth((this.bedHalf - Math.abs(x)) / Math.max(this.bedSlope, 1e-6));
    let depth = BED_DEPTH * lumps * edge;
    if (z > BED_FRONT - FRONT_JAG - FRONT_RAMP) {
      const front = BED_FRONT + FRONT_JAG * (0.7 * noise(this.keys[0], x / 0.09, 2.5) + 0.3 * noise(this.keys[0], x / 0.03, 3.5));
      depth *= smooth((front - z) / FRONT_RAMP);
    } else if (z < -BED_BACK + 0.02 + BACK_RAMP) {
      const back = -BED_BACK + 0.02 * noise(this.keys[0], x / 0.09, 4.5);
      depth *= smooth((z - back) / BACK_RAMP);
    }
    return FLOOR + depth;
  }

  private drop(p: Piece, laid: Piece[], mode: 'stack' | 'rest' | 'stop' = 'stack'): Piece | undefined {
    const settle = mode !== 'stack';
    p.cy = 0;
    const { dx, dz, cx, cz, start, end, width, length, radii } = p;
    const near = [];
    let ceiling = BED_TOP;
    const reach = Math.max(-start, end);
    for (const q of laid) {
      if (this.flying(q)) continue;
      // Project both logs on the two side normals and along the falling log.
      const x = q.cx - cx, z = q.cz - cz, r = width + q.width;
      const span = Math.max(-q.start, q.end) * q.cos, cross = Math.abs(q.dx * dz - q.dz * dx);
      if (Math.abs(x * dz - z * dx) > r + span * cross ||
          Math.abs(x * q.dz - z * q.dx) > r + reach * cross) continue;
      const along = x * dx + z * dz, dot = (q.dx * dx + q.dz * dz) * q.cos;
      const a = along + dot * q.start, b = along + dot * q.end;
      const low = Math.min(a, b) - q.width, high = Math.max(a, b) + q.width;
      if (low > end + width || high < start - width) continue;
      ceiling = Math.max(ceiling, Math.max(q.log.a[1], q.log.b[1]) + q.width);
      near.push({ q, top: ceiling, low, high, peak: extreme(q, 0, 1, 0, settle) });
    }
    const center = 0.5 * (p.rim(1, 0).side + p.rim(-1, 0).side);
    const foot = p.rim(0, -1);
    const inset = 0.16 + 0.55 * Math.max(0, Math.hypot(foot.side, foot.up) - 0.78);
    const ground = [];
    for (let i = 0; i <= 9; i++) {
      const s = Math.max(start + inset * radii[0], Math.min(end - inset * radii[3], start + length * i / 9));
      const t = 3 * (s - start) / length, k = Math.floor(t);
      const r = radii[k] + (t - k) * (radii[k + 1] - radii[k]);
      const w = r * foot.side;
      const bed = settle ? undefined : this.bedBase(cx + s * dx - w * dz, cz + s * dz + w * dx);
      ground.push({ s, down: -r * foot.up, w, r, bed });
    }

    let lo = -0.75, hi = 0.75;
    for (let i = 0; i < (settle ? 13 : 6); i++) {
      let height = -Infinity;
      const left: { h: number; w: number; y: number; base?: number; at?: number } = { h: 0, w: 0, y: -Infinity };
      const right = { ...left };
      const bear = (h: number, w: number, y: number, seat: number, base?: number, at?: number) => {
        height = Math.max(height, y);
        if (!settle && h > start * 0.28 && h < end * 0.28) return;
        const side = h < 0 ? left : right;
        if (seat >= side.y && seat !== -Infinity) { side.h = h; side.w = w; side.y = seat; side.base = base; side.at = at; }
      };
      // Test the top of the pile first, preserving the first support on ties.
      const bottom = near.length ? extreme(p, -0, -1, -0, settle) : undefined;
      const rim = width * Math.abs(p.sin);
      const down = width * p.cos - Math.min(start * p.sin, end * p.sin);
      for (let j = near.length - 1; j >= 0; j--) {
        const { q, top, low, high, peak } = near[j];
        // Leave room for contact error. A failed search returns infinity on the right,
        // so we can only skip lower pieces when the right already decides the tilt.
        if (mode === 'rest' && right.y - left.y >= BALANCE && right.y > top + down + 2 * BALANCE) break;
        if (low > end * p.cos + rim || high < start * p.cos - rim) continue;
        const hit = contact(q, p, settle, peak, bottom);
        if (hit) {
          const firm = settle || hit.firm;
          bear(hit.h, hit.w, hit.y, firm ? hit.y : -Infinity, q.log.grain, hit.s);
        }
      }
      // Even with the seat allowance a ground probe reaches at most the bed surface.
      if (mode !== 'rest' || height <= BED_TOP + down + BALANCE) {
        for (let j = ground.length - 1; j >= 0; j--) {
          const g = ground[j];
          const h = g.s * p.cos + g.down * p.sin;
          const bed = g.bed ?? this.bedBase(cx + h * dx - g.w * dz, cz + h * dz + g.w * dx);
          const base = Math.max(FLOOR, bed - SINK * g.r);
          const y = base + p.cos * g.down - p.sin * g.s;
          bear(h, bed > FLOOR ? center * g.r : g.w, y, y + Math.min(0.006, bed - base));
        }
      }
      const span = right.h - left.h;
      if (mode === 'stop' || height - Math.min(left.y, right.y) < BALANCE) {
        if (!Number.isFinite(height)) return;
        const offset = (left.w * right.h - right.w * left.h) / span;
        if (!settle && Math.abs(offset - center * width) > width * 0.28) return;
        if (left.base !== undefined) p.bases.push(left.base);
        if (right.base !== undefined) p.bases.push(right.base);
        p.holds = [left, right].filter(e => e.y > -Infinity);
        // A short lever invites tipping, a sideways offset invites rolling.
        p.precarious = p.bases.length === 2 &&
          (Math.abs(offset - center * width) > width * 0.4 || Math.min(-left.h, right.h) < width * 0.35);
        p.cy = settle ? Math.max(height, FLOOR - extreme(p, 0, -1, 0, true).y) : height;
        p.log = pose(p);
        return p;
      }
      if (settle) {
        // As the wood tips it can pick up a different support. Bracket the balance point.
        if (right.y > left.y) lo = p.sin;
        else hi = p.sin;
        p.sin = (lo + hi) / 2;
        p.cos = Math.sqrt(1 - p.sin * p.sin);
        continue;
      }
      const next = Math.max(-0.5, Math.min(0.5, p.sin + p.cos * (right.y - left.y) / span));
      if (Math.abs(next - p.sin) < 0.001) return;
      p.sin = next;
      p.cos = Math.sqrt(1 - p.sin * p.sin);
    }
  }

  private stack(old: number): void {
    const laid = this.pile;
    const slots = (r: number) => Math.min(MAX_LOGS, Math.floor((r + 0.045) / LOG_SLOT));
    const before = slots(old);
    const place = (i: number, row: number) => {
      const rng = new Rng(placeSeed(this.key, i, row));
      const lay = (x: number, z: number, span: number, depth: number, radius: number) => {
        if (laid.length >= MAX_LOGS) return;
        const l = wood(rng, 4 * i + row, row === 0, x, z, span, depth, radius);
        const log = this.drop(shape(l, this.keys[2][0]), laid);
        if (log) laid.push(log);
        return log;
      };
      return { rng, lay };
    };

    const half = slots(this.bedHalf);
    const slot = Math.min(LOG_SLOT, this.bedHalf / (half + 0.48));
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
      const x = (i - 0.5 + rng.uniform(-0.14, 0.14)) * slot;
      if (Math.abs(x) > this.bedHalf) continue;
      for (let trial = 0; trial < 2; trial++) {
        if (lay(x, rng.uniform(-0.126, -0.102), rng.uniform(0.205, 0.32),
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

  // The grid adds a margin and rounds up by at most 32 cells per side at 128 rows.
  get bedRadius(): number {
    return Math.ceil((this.halfWidth + MARGIN + VIEW_HEIGHT / 4) / 0.03) + 1;
  }

  writeBed(out: Float32Array, radius: number): void {
    let i = 0;
    for (let y = 0; y < 6; y++) {
      for (let x = -radius; x <= radius; x++) out[i++] = lattice(this.keys[0], x, y);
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
      out.set([...l.a, ...l.b, l.ra, l.rb, ...l.girth, l.kind, l.source ?? l.grain, 0, l.grainOffset ?? 0], LOGS_AT + n * LOG_LEN);
    });
    return out;
  }
}
