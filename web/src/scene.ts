// The hearth and the stack of wood packed for scene.wgsl.
//
// x runs from the middle to the right, y up from the bottom of the picture, and z toward
// the viewer from the middle of the fire's depth, all in meters. The viewer looks a
// little down, so a point `z` toward them shows `SLANT * z` lower in the picture.

import { BED_DEPTH, FLOOR, VIEW_HEIGHT } from './camera';
import { type Key, Rng, lattice, noise, placeSeed } from './rng';

export const MARGIN = 0.15;
const COMPACT_BED = 0.45;
const LAST_STEP = 0.1;
const BED_SLOPE = 0.1;
const FIRE_EDGE = 0.08;
/** The bed's front edge, meters toward the viewer, how far it wanders, and its back; how far each falls off. */
const BED_FRONT = 0.095;
const FRONT_JAG = 0.035;
const LUMP = 0.11;
const BED_BACK = 0.13;
const FRONT_RAMP = 0.04;
const BACK_RAMP = 0.05;
// The visibility tile uses r8uint with zero reserved for the room.
const MAX_LOGS = 255;
const LOG_SLOT = 0.3;
const SINK = 0.36;

const LOGS_AT = 16;
const LOG_LEN = 16;

export const smooth = (x: number): number => {
  const t = Math.min(Math.max(x, 0), 1);
  return t * t * (3 - 2 * t);
};

/** How a log shows its side: bark and char, or a split face. */
const ROUND = 0;
const SPLIT = 2;

type V3 = [number, number, number];

interface Log {
  /** The centers of the two cut ends, and the radius at each. */
  a: V3;
  b: V3;
  ra: number;
  rb: number;
  girth: [number, number, number, number];
  kind: number;
  grain: number;
  core: boolean;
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

const polar = (angle: number) => ({ x: Math.cos(angle), y: Math.sin(angle) });

/** Seed and orient the cuts as in timber in scene.wgsl. */
export function timber(l: Log, blocksKey: number) {
  const state = (Math.imul(l.grain ^ blocksKey, 747796405) + 2891336453) >>> 0;
  const w = Math.imul((state >>> ((state >>> 28) + 4)) ^ state, 277803737);
  const seed = (w >>> 22) ^ w;
  const roll = 2.4 * ((seed & 1023) / 1024 - 0.42);
  const split = (l.kind === SPLIT ? 0.28 : 0.8) + 0.17 * (seed >>> 22) / 1024;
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
  const length = Math.hypot(x, z), dx = x / length, dz = z / length;
  const radii = log.girth.map((g, i) => g * (log.ra + (log.rb - log.ra) * i / 3));
  let mass = 0, moment = 0;
  for (let i = 0; i < 3; i++) {
    const a = radii[i], b = radii[i + 1], volume = a * a + a * b + b * b;
    mass += volume;
    moment += i * volume + (a * a + 2 * a * b + 3 * b * b) / 4;
  }
  const start = -length * moment / (3 * mass), end = start + length;
  const cx = log.a[0] - start * dx, cz = log.a[2] - start * dz;
  return { log, rim, radii, start, end, length, dx, dz, cx, cz, cy: 0, sin: 0, cos: 1, width: Math.max(...radii) };
}

type Piece = ReturnType<typeof shape>;

function extreme(p: Piece, x: number, y: number, z: number) {
  const forward = p.dx * x + p.dz * z, side = p.dx * z - p.dz * x;
  const along = p.cos * forward + p.sin * y, up = p.cos * y - p.sin * forward;
  const rim = p.rim(side, up);
  const radial = rim.side * side + rim.up * up;
  let i = 0, best = -Infinity;
  for (let j = 0; j < 4; j++) {
    const d = j * p.length / 3 * along + p.radii[j] * radial;
    if (d > best) { i = j; best = d; }
  }
  const r = p.radii[i], s = p.start + i * p.length / 3;
  const h = p.cos * s - p.sin * r * rim.up, w = r * rim.side;
  return { x: p.cx + p.dx * h - p.dz * w, z: p.cz + p.dz * h + p.dx * w,
    y: p.cy + p.sin * s + p.cos * r * rim.up, s, h, w };
}

type Point = { x: number; z: number };
const cross = (a: Point, b: Point) => a.x * b.z - a.z * b.x;

// The top of the difference of the two solids over (0,0) is their first vertical contact.
// Enclose that axis in a triangle, then lift its face to the surface.
function contact(base: Piece, p: Piece) {
  const support = (x: number, y: number, z: number) => {
    const lo = extreme(base, x, y, z), hi = extreme(p, -x, -y, -z);
    return { x: lo.x - hi.x, y: lo.y - hi.y, z: lo.z - hi.z, s: lo.s, t: hi.s, h: hi.h, w: hi.w };
  };
  let a = support(0, 1, 0), b = support(-a.x, 0, -a.z);
  if (a.x * b.x + a.z * b.z > 0) return;
  if (cross(a, b) < 0) [a, b] = [b, a];
  let c = support(a.z - b.z, 0, b.x - a.x);
  for (let step = 0; step < 24; step++) {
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
      return { y, h: (a.h * u + b.h * v + c.h * w) / area, w: (a.w * u + b.w * v + c.w * w) / area, firm };
    }
    if (cross(b, q) >= 0 && cross(q, a) >= 0) c = q;
    else if (cross(c, q) >= 0 && cross(q, b) >= 0) a = q;
    else b = q;
  }
  return { y: Infinity, h: 0, w: 0, firm: false };
}

/** Half the width of the bed at `spread`, in a frame `width` meters wide. */
export function bedHalf(width: number, spread: number): number {
  const s = Math.min(Math.max(spread, 0), 1);
  const compact = 0.5 * Math.min(COMPACT_BED, width);
  const within = compact + Math.max(0.5 * width - compact, 0) * s;
  return within + (MARGIN + BED_SLOPE) * smooth((s - 1) / LAST_STEP + 1);
}

/** Length of bed where the fire burns as far as `reach`, each point counted by how much it burns. */
export function burningLength(reach: number): number {
  const r = Math.max(reach / FIRE_EDGE, 0);
  if (r >= 1) return 2 * reach - FIRE_EDGE;
  return 2 * FIRE_EDGE * (r * r * r - 0.5 * r * r * r * r);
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
  readonly logs: Log[];
  private readonly pile: Piece[];

  constructor(readonly key: Key, width: number, height: number, spread: number, previous?: Scene) {
    const rng = new Rng(key);
    this.width = width;
    this.height = height;
    this.spread = spread;
    this.pitch = VIEW_HEIGHT / Math.max(height, 1);
    const old = previous?.bedHalf ?? 0;
    this.bedHalf = Math.max(old, bedHalf(width * this.pitch, spread));
    this.bedSlope = Math.min(BED_SLOPE, 0.5 * this.bedHalf);
    // lumps, pieces, blocks, bricks
    this.keys = [rng.next(), rng.next(), rng.next(), rng.next()];
    this.pile = previous?.pile.slice() ?? [];
    if (!previous || this.bedHalf > old) this.stack(this.pile.length ? old : 0);
    this.logs = this.pile.map(p => p.log);
  }

  fit(width: number, height: number, spread = this.spread): Scene {
    return new Scene(this.key, width, height, spread, this);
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

  private drop(l: Log, laid: Piece[]): Piece | undefined {
    const p = shape(l, this.keys[2][0]);
    const { dx, dz, cx, cz, start, end, width, length, radii } = p;
    const near = laid.filter(q => {
      const x = q.cx - cx, z = q.cz - cz, r = width + q.width;
      const span = Math.max(-q.start, q.end) * q.cos;
      return Math.abs(x * dz - z * dx) <= r + span * Math.abs(q.dx * dz - q.dz * dx) &&
        Math.abs(x * dx + z * dz) <= r + span + Math.max(-start, end);
    });
    const center = 0.5 * (p.rim(1, 0).side + p.rim(-1, 0).side);
    const foot = p.rim(0, -1);
    const inset = 0.16 + 0.55 * Math.max(0, Math.hypot(foot.side, foot.up) - 0.78);
    const ground = [];
    for (let i = 0; i <= 9; i++) {
      const s = Math.max(start + inset * radii[0], Math.min(end - inset * radii[3], start + length * i / 9));
      const t = 3 * (s - start) / length, k = Math.floor(t);
      const r = radii[k] + (t - k) * (radii[k + 1] - radii[k]);
      const w = r * foot.side;
      const bed = this.bedBase(cx + s * dx - w * dz, cz + s * dz + w * dx);
      const base = Math.max(FLOOR, bed - SINK * r);
      ground.push({ s, down: -r * foot.up, w: bed > FLOOR ? center * r : w, base, sink: Math.min(0.006, bed - base) });
    }

    for (let i = 0; i < 6; i++) {
      let height = -Infinity;
      const left = { h: 0, w: 0, y: -Infinity };
      const right = { ...left };
      const bear = (h: number, w: number, y: number, seat: number) => {
        height = Math.max(height, y);
        if (h > start * 0.28 && h < end * 0.28) return;
        const side = h < 0 ? left : right;
        if (seat > side.y) { side.h = h; side.w = w; side.y = seat; }
      };
      for (const g of ground) {
        const y = g.base + p.cos * g.down - p.sin * g.s;
        bear(g.s * p.cos + g.down * p.sin, g.w, y, y + g.sink);
      }
      for (const q of near) {
        const hit = contact(q, p);
        if (hit) bear(hit.h, hit.w, hit.y, hit.firm ? hit.y : -Infinity);
      }
      const span = right.h - left.h;
      if (height - Math.min(left.y, right.y) < 0.0005) {
        const offset = (left.w * right.h - right.w * left.h) / span;
        if (Math.abs(offset - center * width) > width * 0.28) return;
        const point = (s: number): V3 => [cx + s * dx * p.cos, height + s * p.sin, cz + s * dz * p.cos];
        p.cy = height;
        l.a = point(start);
        l.b = point(end);
        return p;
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
        const log = this.drop(l, laid);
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
  pack(): Float32Array {
    const out = new Float32Array(LOGS_AT + LOG_LEN * Math.max(this.logs.length, 1));
    const bits = new Uint32Array(out.buffer);
    out[0] = this.bedHalf;
    out[1] = this.bedSlope;
    out[2] = this.logs.length;
    out[3] = this.pitch;
    for (let k = 0; k < 4; k++) {
      bits[4 + 2 * k] = this.keys[k][0];
      bits[5 + 2 * k] = this.keys[k][1];
    }
    out[14] = this.width;
    out[15] = this.height;
    this.logs.forEach((l, n) => {
      out.set([...l.a, ...l.b, l.ra, l.rb, ...l.girth, l.kind, l.grain], LOGS_AT + n * LOG_LEN);
    });
    return out;
  }
}
