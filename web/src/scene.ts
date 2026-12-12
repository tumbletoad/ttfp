// The hearth and the stack of wood packed for scene.wgsl.
//
// x runs from the middle to the right, y up from the bottom of the picture, and z toward
// the viewer from the middle of the fire's depth, all in meters. The viewer looks a
// little down, so a point `z` toward them shows `SLANT * z` lower in the picture.

import { type Key, Rng, noise, placeSeed } from './rng';

export const VIEW_HEIGHT = 0.8;
export const FLOOR = 0.06;
export const BED_DEPTH = 0.035;
export const BED_TOP = FLOOR + BED_DEPTH;
export const MARGIN = 0.15;
export const SLANT = 0.25;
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
const LOG_SLOT = 0.3;
const SINK = 0.36;
const GIRTH = 0.14;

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
  /** Whether the flow meets the log as a wall: it lies across the middle of the fire's depth. */
  solid: boolean;
}

const polar = (angle: number) => ({ x: Math.cos(angle), y: Math.sin(angle) });
const circle = Array.from({ length: 64 }, (_, i) => polar(i * Math.PI / 32));

/** Seed and orient the cuts as in timber in scene.wgsl. */
export function timber(l: Log, blocksKey: number) {
  const state = (Math.imul(l.grain ^ blocksKey, 747796405) + 2891336453) >>> 0;
  const w = Math.imul((state >>> ((state >>> 28) + 4)) ^ state, 277803737);
  const seed = (w >>> 22) ^ w;
  const roll = 2.4 * ((seed & 1023) / 1024 - 0.42);
  const split = (l.kind === SPLIT ? 0.28 : 0.8) + 0.17 * (seed >>> 22) / 1024;
  return { roll, split };
}

function section(l: Log, key: number) {
  const { roll, split } = timber(l, key);
  const c = Math.cos(roll), s = Math.sin(roll);
  const bevel = 0.45 + 0.4 * split;
  const planes = [{ x: c, y: s, d: split }, { x: -0.32 * c - 0.95 * s, y: 0.95 * c - 0.32 * s, d: bevel }];
  const edge = Math.sqrt(1 - split * split);
  const angle = Math.atan2(0.95, -0.32), arc = Math.acos(bevel / Math.hypot(0.95, 0.32));
  const corners = [{ x: split, y: edge }, { x: split, y: -edge }, polar(angle - arc), polar(angle + arc)];
  const rim = circle.concat(corners).map(p => {
    const x = Math.min(p.x, split), y = Math.min(p.y, (bevel + 0.32 * x) / 0.95);
    const up = s * x + c * y;
    const normal = y < p.y ? planes[1].y : x < p.x ? s : up;
    return { side: c * x - s * y, up, normal };
  });
  const foot = rim.reduce((a, b) => a.up < b.up ? a : b);
  const inset = 0.16 + 0.55 * Math.max(0, Math.hypot(foot.side, foot.up) - 0.78);
  const sides = rim.map(p => p.side);
  const center = (Math.min(...sides) + Math.max(...sides)) / 2;
  return { planes, rim, foot, inset, center };
}

/** Axial distances from the center of mass of the three joined frusta. */
function profile(l: Log) {
  const x = l.b[0] - l.a[0], y = l.b[1] - l.a[1], z = l.b[2] - l.a[2];
  const span = Math.hypot(x, z);
  const length = Math.hypot(span, y);
  const radii = l.girth.map((g, i) => g * (l.ra + (l.rb - l.ra) * i / 3));
  let mass = 0, moment = 0;
  for (let i = 0; i < 3; i++) {
    // Integrate radius squared and its first moment over each third.
    const a = radii[i], b = radii[i + 1];
    const volume = a * a + a * b + b * b;
    mass += volume;
    moment += i * volume + (a * a + 2 * a * b + 3 * b * b) / 4;
  }
  const rings = radii.map((r, i) => ({ r, s: (i - moment / mass) * length / 3 }));
  return { rings, length, dx: x / span, dz: z / span, sin: y / length, cos: span / length };
}

type Placed = ReturnType<typeof profile> & { log: Log; rim: ReturnType<typeof section>['rim'] };
type Support = { along: number; across: number; y: number; log?: Log };
const CUT = 0.023; // A broken rim can block a fall but cannot carry the weight.
const SAMPLE = 0.005;
const CLEARANCE = 0.00025; // Between samples the curved surface rises a fraction of a millimeter.

/** Sample the wood underneath in the falling piece's horizontal frame. */
function supports(laid: Placed[], cx: number, cz: number, dx: number, dz: number, reach: number, width: number) {
  const points: Support[] = [];
  for (const p of laid) {
    const { log, rim } = p;
    const x = log.a[0] - cx, z = log.a[2] - cz;
    const h = x * dx + z * dz, w = z * dx - x * dz;
    const forward = p.dx * dx + p.dz * dz, sideways = p.dz * dx - p.dx * dz;
    const ring = (s: number, r: number, cap: boolean) => {
      const along = h + forward * s * p.cos, across = w + sideways * s * p.cos;
      if (Math.abs(along) > reach + r || Math.abs(across) > width + r) return;
      for (const point of rim) {
        if (!cap && point.up < 0 && point.normal < 0) continue;
        const up = r * point.up, side = r * point.side;
        const u = along - forward * up * p.sin - sideways * side;
        const v = across - sideways * up * p.sin + forward * side;
        if (Math.abs(u) > reach || Math.abs(v) > width) continue;
        const firm = Math.min(s, p.length - s) > CUT && point.normal > 0.7;
        points.push({ along: u, across: v, y: log.a[1] + s * p.sin + up * p.cos, log: firm ? log : undefined });
      }
    };
    const steps = Math.ceil(p.length / (3 * SAMPLE));
    for (let k = 0; k < 3; k++) {
      const r = p.rings[k].r, dr = p.rings[k + 1].r - r;
      for (let j = k === 0 ? 1 : 0; j < steps; j++) {
        ring(p.length * (k + j / steps) / 3, r + dr * j / steps, false);
      }
    }
    for (const end of [p.rings[0], p.rings[3]]) {
      for (let r = end.r; r > 0; r -= SAMPLE) ring(end.s - p.rings[0].s, r, true);
    }
  }
  return points;
}

/** Half the width of the bed at `spread`, in a frame `width` meters wide. */
export function bedHalf(width: number, spread: number): number {
  const s = Math.min(Math.max(spread, 0), 1);
  const compact = 0.5 * Math.min(COMPACT_BED, width);
  const within = compact + Math.max(0.5 * width - compact, 0) * s;
  return within + (MARGIN + BED_SLOPE) * smooth((s - 1) / LAST_STEP + 1);
}

/** 1 where the fire burns at `x` with the fire reaching `reach` from the middle. */
export const burning = (x: number, reach: number): number => smooth((reach - Math.abs(x)) / FIRE_EDGE);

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

  constructor(readonly key: Key, width: number, height: number, spread: number) {
    const rng = new Rng(key);
    this.width = width;
    this.height = height;
    this.spread = spread;
    this.pitch = VIEW_HEIGHT / Math.max(height, 1);
    this.bedHalf = bedHalf(width * this.pitch, spread);
    this.bedSlope = Math.min(BED_SLOPE, 0.5 * this.bedHalf);
    // lumps, pieces, blocks, bricks, breath
    this.keys = [rng.next(), rng.next(), rng.next(), rng.next(), rng.next()];
    this.logs = this.stack();
  }

  get halfWidth(): number {
    return 0.5 * this.width * this.pitch;
  }

  get breathKey(): Key {
    return this.keys[4];
  }

  /** How far from the middle the fire burns when it has spread as far as `spread`. */
  reach(spread: number): number {
    return bedHalf(2 * this.halfWidth, spread);
  }

  /** The top of the bed of embers at `x`, `z`, before its coals: as `bed_base` in scene.wgsl. */
  bedBase(x: number, z: number): number {
    const lumps = 0.7 + 0.3 * noise(this.keys[0], x / LUMP, 0.5);
    const edge = smooth((this.bedHalf - Math.abs(x)) / Math.max(this.bedSlope, 1e-6));
    const front = BED_FRONT + FRONT_JAG * (0.7 * noise(this.keys[0], x / 0.09, 2.5) + 0.3 * noise(this.keys[0], x / 0.03, 3.5));
    const back = -BED_BACK + 0.02 * noise(this.keys[0], x / 0.09, 4.5);
    return FLOOR + BED_DEPTH * lumps * edge * smooth((front - z) / FRONT_RAMP) * smooth((z - back) / BACK_RAMP);
  }

  /** The highest any wood or bed reaches in the picture, meters, for the flood that seals pockets. */
  get highest(): number {
    let y = BED_TOP;
    for (const l of this.logs) {
      const r = 1.3 * Math.max(l.ra, l.rb);
      y = Math.max(y, l.a[1] - SLANT * l.a[2] + r, l.b[1] - SLANT * l.b[2] + r);
    }
    return y;
  }

  /** Tilt a piece about its center of mass until gravity loads both sides. */
  private drop(l: Log, laid: Placed[]): Placed | undefined {
    const shape = profile(l);
    const { rings, dx, dz, cos: initial } = shape;
    const a = rings[0].s, b = rings[3].s;
    const cx = l.a[0] - dx * a * initial, cz = l.a[2] - dz * a * initial;
    const width = Math.max(...rings.map(p => p.r));
    const { planes, rim, foot, inset, center } = section(l, this.keys[2][0]);
    const samples = supports(laid, cx, cz, dx, dz, Math.max(-a, b) + width, width);
    let low = -0.5, high = 0.5;
    for (let step = 0; step < 12; step++) {
      const sin = (low + high) / 2, cos = Math.sqrt(1 - sin * sin), tan = sin / cos;
      let height = -Infinity, pivot = 0;
      const left: Support = { along: 0, across: 0, y: -Infinity };
      const right: Support = { ...left };
      const bear = (h: number, y: number, support: number, across: number, log?: Log) => {
        if (y > height) { height = y; pivot = h; }
        if (h > a * 0.28 && h < b * 0.28) return;
        const seat = h < 0 ? left : right;
        if (support > seat.y) {
          seat.y = support;
          seat.along = h;
          seat.across = across;
          seat.log = log;
        }
      };
      for (let k = 0; k < 3; k++) {
        const { s, r } = rings[k], end = rings[k + 1];
        const slope = (end.r - r) / (end.s - s);
        // The chipped rim stops short of the nominal end on the floor.
        const from = k === 0 ? s + inset * r : s;
        const to = k === 2 ? end.s - inset * end.r : end.s;
        for (let j = 0; j <= 12; j++) {
          const u = from + (to - from) * j / 12;
          const radius = r + slope * (u - s);
          const h = u * cos - radius * foot.up * sin, side = radius * foot.side;
          const bed = this.bedBase(cx + h * dx - side * dz, cz + h * dz + side * dx);
          const base = Math.max(FLOOR, bed - SINK * radius);
          const y = base - radius * foot.up * cos - u * sin;
          bear(h, y, y + Math.min(0.004, bed - base), base > FLOOR ? center * radius : side);
        }
        // Intersect a vertical line through each support with this capped
        // cone. v runs down, perpendicular to the tilted axis. Along that
        // line the radius is R + m*v, so v² + across² = (R + m*v)².
        const m = -slope * tan, q = 1 - m * m;
        // Between samples a cut can catch even when both samples just miss it.
        const start = k === 0 ? s - SAMPLE / 2 : s;
        const finish = k === 2 ? end.s + SAMPLE / 2 : end.s;
        for (const p of samples) {
          const h = p.along;
          const u = h / cos;
          if (u < start - width * Math.abs(tan) || u > finish + width * Math.abs(tan)) continue;
          const R = r + slope * (u - s);
          const disc = R * R - q * p.across * p.across;
          if (disc < 0) continue;
          const root = Math.sqrt(disc);
          let v = (R * m + root) / q, top = (R * m - root) / q;
          let firm = v > 0.7 * R;
          // Keep the part of the ray inside each split face: x*across - y*v <= d*(R + m*v).
          for (const { x, y, d } of planes) {
            const rate = y + d * m;
            const cut = (x * p.across - d * R) / rate;
            if (rate >= 0) top = Math.max(top, cut);
            else if (cut < v) { v = cut; firm = y < -0.7; }
          }
          if (tan !== 0) v = Math.min(v, (u - (tan > 0 ? start : finish)) / tan);
          const along = u - tan * v;
          if (along < start - 1e-8 || along > finish + 1e-8 || v < top) continue;
          const y = p.y - tan * h + v / cos + CLEARANCE;
          const seat = p.log && firm && Math.min(along - a, b - along) > CUT;
          bear(h, y, seat ? y : -Infinity, p.across, p.log);
        }
      }
      if (height - Math.min(left.y, right.y) < 0.001) {
        // The line between the two patches of contact must pass under the center of mass.
        const offset = (left.across * right.along - right.across * left.along) / (right.along - left.along);
        if (Math.abs(offset - center * width) > width * 0.28 || (left.log && left.log === right.log)) return;
        const point = (s: number): V3 => [cx + s * dx * cos, height + s * sin, cz + s * dz * cos];
        return { ...shape, sin, cos, rim, log: { ...l, a: point(a), b: point(b) } };
      }
      if (pivot < 0) high = sin;
      else low = sin;
    }
  }

  private stack(): Log[] {
    const laid: Placed[] = [];
    const place = (i: number, row: number) => {
      const rng = new Rng(placeSeed(this.key, i, row));
      const lay = (x: number, z: number, span: number, depth: number, radius: number) => {
        const small = radius * rng.uniform(0.7, 1);
        const flip = rng.uniform(-1, 1) < 0;
        const log = this.drop({
          a: [x - span / 2, 0, z - depth / 2], b: [x + span / 2, 0, z + depth / 2],
          ra: flip ? small : radius, rb: flip ? radius : small,
          girth: [rng.uniform(1 - GIRTH, 1), rng.uniform(1, 1 + GIRTH), rng.uniform(1, 1 + GIRTH), rng.uniform(1 - GIRTH, 1)],
          kind: rng.uniform(0, 1) < 0.25 ? SPLIT : ROUND, grain: 4 * i + row, solid: row === 0,
        }, laid);
        if (log) laid.push(log);
        return log;
      };
      return { rng, lay };
    };

    const half = Math.floor((this.bedHalf + 0.045) / LOG_SLOT);
    const slot = Math.min(LOG_SLOT, this.bedHalf / (half + 0.48));
    // Short, oblique pieces in the coals leave air between the long ones.
    for (let i = -half; i <= half; i++) {
      const { rng, lay } = place(i, 0);
      const x = (i + rng.uniform(-0.06, 0.06)) * slot;
      const across = i !== 0 && rng.uniform(0, 1) < 0.3;
      const depth = across ? Math.sign(rng.uniform(-1, 1)) * rng.uniform(0.135, 0.2) : rng.uniform(-0.105, 0.105);
      lay(x, rng.uniform(-0.012, 0.025),
        slot * (across ? rng.uniform(0.19, 0.45) : rng.uniform(0.62, 0.86)), depth,
        Math.min(0.22 * slot, rng.uniform(0.036, 0.059)));
    }
    if (this.bedHalf < 0.16) return laid.map(p => p.log);

    // The flow has room in front of the back pieces and behind the leaning ones.
    for (let i = -half; i <= half + 1; i++) {
      const { rng, lay } = place(i, 1);
      const x = (i - 0.5 + rng.uniform(-0.14, 0.14)) * slot;
      if (Math.abs(x) > this.bedHalf) continue;
      for (let trial = 0; trial < 2; trial++) {
        if (lay(x, rng.uniform(-0.126, -0.102), rng.uniform(0.205, 0.32),
          rng.uniform(-0.028, 0.028), rng.uniform(0.032, 0.049))) break;
      }
    }

    for (let i = -half; i <= half; i++) {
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
    for (let i = -half; i < half; i++) {
      const { rng, lay } = place(i, 2);
      for (let trial = 0; trial < 4; trial++) {
        const x = (i + rng.uniform(0.27, 0.73)) * slot;
        if (lay(x, rng.uniform(-0.025, 0.051),
          slot + rng.uniform(0.105, 0.21), rng.uniform(-0.155, 0.155), rng.uniform(0.037, 0.055))) break;
      }
    }
    return laid.map(p => p.log);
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
      out.set([...l.a, ...l.b, l.ra, l.rb, ...l.girth, l.kind, l.grain, l.solid ? 1 : 0], LOGS_AT + n * LOG_LEN);
    });
    return out;
  }
}
