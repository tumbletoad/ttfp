// The layout of the hearth: where the bed lies and how the logs are stacked on it. The
// middle row keeps the places of src/fire/scene.rs. Each log is a tapered cylinder in
// three dimensions, dropped onto the bed and the logs already laid, so the pile rests on
// itself and no log passes through another. The GPU draws each pixel of it and lays it
// into the grid from the buffer this packs, see scene.wgsl.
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
const LOG_RADIUS: [number, number] = [0.038, 0.055];
/** How far a log settles into the coals, as a share of its radius. */
const SINK = 0.42;
const GIRTH = 0.14;
const END_ON = 0.35;
/** Where the rows behind and before the middle one lie, meters toward the viewer, and how many places hold a log. */
const BACK_ROW = -0.125;
const BACK_SHARE = 0.75;
const FRONT_LOW = 0.16;
const FRONT_HIGH = 0.015;
const FRONT_SHARE = 0.45;
/** Points along a log where its support is found, and the gap left between logs that touch, meters. */
const SUPPORTS = 48;
/** The steepest a log behind or before the middle row may lie, as its rise per meter. */
const STEEPEST = 0.45;
const CONTACT = 0.001;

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

/**
 * How far point `p` lies outside log `l`, meters: a tapered cylinder with flat cut ends,
 * swollen to its widest girth.
 */
function outside(l: Log, p: V3): number {
  const ab: V3 = [l.b[0] - l.a[0], l.b[1] - l.a[1], l.b[2] - l.a[2]];
  const len = Math.hypot(ab[0], ab[1], ab[2]);
  const ap: V3 = [p[0] - l.a[0], p[1] - l.a[1], p[2] - l.a[2]];
  const along = (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / len;
  const u = along / len;
  const r = clearance(l, Math.min(Math.max(u, 0), 1));
  const radial = Math.hypot(ap[0] - (ab[0] * along) / len, ap[1] - (ab[1] * along) / len, ap[2] - (ab[2] * along) / len);
  const beyond = along < 0 ? -along : along > len ? along - len : 0;
  if (beyond === 0) return radial - r;
  return Math.hypot(beyond, Math.max(radial - r, 0));
}

/** The radius a log keeps clear of others at `t` along it: its taper and its widest girth. */
function clearance(l: Log, t: number): number {
  return (l.ra + (l.rb - l.ra) * t) * (1 + GIRTH);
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
  private bedBase(x: number, z: number): number {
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

  private place(m: number, row: number): [Rng, number] {
    return [new Rng(placeSeed(this.key, m, row)), 4 * m + row];
  }

  /**
   * The height of a log's axis that rests at plan point `x`, `z` with radius `r`: on the
   * floor, settled into the coals, or on the logs in `laid`. A ball of radius `r` on the
   * axis must stay clear of each laid log: where the vertical line through the point
   * passes closest to that log's axis it is found to fit or not, and if not, halving
   * finds the lowest height above that where it does.
   */
  private support(x: number, z: number, r: number, laid: Log[]): number {
    let y = Math.max(FLOOR + r, this.bedBase(x, z) + (1 - SINK) * r);
    for (const l of laid) {
      const top = Math.max(l.a[1], l.b[1]) + Math.max(l.ra, l.rb) * (1 + GIRTH) + r + CONTACT;
      if (top <= y) continue;
      const ax = l.b[0] - l.a[0];
      const az = l.b[2] - l.a[2];
      const len2 = ax * ax + az * az;
      const s = len2 > 1e-12 ? Math.min(Math.max(((x - l.a[0]) * ax + (z - l.a[2]) * az) / len2, 0), 1) : 0;
      let hit = l.a[1] + s * (l.b[1] - l.a[1]);
      if (outside(l, [x, hit, z]) >= r + CONTACT) continue;
      let clear = top;
      for (let k = 0; k < 30; k++) {
        const m = 0.5 * (hit + clear);
        if (outside(l, [x, m, z]) >= r + CONTACT) clear = m;
        else hit = m;
      }
      y = Math.max(y, clear);
    }
    return y;
  }

  /**
   * Lays a log from plan point `p0` to `p1` as it comes to rest: the line along it that
   * lies on or above every point of support and puts its middle lowest, the edge of the
   * supports' upper hull above its middle.
   */
  private drop(p0: [number, number], p1: [number, number], ra: number, rb: number, laid: Log[], shape: Omit<Log, 'a' | 'b' | 'ra' | 'rb'>): Log {
    const pts: [number, number][] = [];
    for (let i = 0; i <= SUPPORTS; i++) {
      const t = i / SUPPORTS;
      const r = (ra + (rb - ra) * t) * (1 + GIRTH);
      pts.push([t, this.support(p0[0] + t * (p1[0] - p0[0]), p0[1] + t * (p1[1] - p0[1]), r, laid)]);
    }
    const hull: [number, number][] = [];
    for (const p of pts) {
      while (hull.length >= 2) {
        const [o, a] = [hull[hull.length - 2], hull[hull.length - 1]];
        if ((a[0] - o[0]) * (p[1] - o[1]) - (a[1] - o[1]) * (p[0] - o[0]) >= 0) hull.pop();
        else break;
      }
      hull.push(p);
    }
    let k = 0;
    while (k < hull.length - 2 && hull[k + 1][0] < 0.5) k++;
    const [h0, h1] = [hull[k], hull[Math.min(k + 1, hull.length - 1)]];
    const slope = h1[0] > h0[0] ? (h1[1] - h0[1]) / (h1[0] - h0[0]) : 0;
    const at = (t: number): number => h0[1] + slope * (t - h0[0]);
    return { ...shape, a: [p0[0], at(0), p0[1]], b: [p1[0], at(1), p1[1]], ra, rb };
  }

  /**
   * A pile in three rows of depth. The middle row lies along the bed with gaps where the
   * flames rise, as in the terminal's `Scene::stack`. Beside the middle log a log points
   * at the viewer in each gap, and shorter logs lie across the gaps farther out, resting
   * on the logs they cross. Behind, logs lie along the back of the bed, and the flames
   * burn in front of them. Before, now and then a log leans from the front of the bed up
   * onto the middle row and hides the roots of the flames behind it. Each is dropped onto
   * the bed and the logs laid before it. The flow meets only the middle row as walls: the
   * gas passes in front of and behind the others.
   */
  private stack(): Log[] {
    const laid: Log[] = [];
    const girth = (rng: Rng): [number, number, number, number] => [0, 1, 2, 3].map(() => 1 + rng.uniform(-GIRTH, GIRTH)) as [number, number, number, number];
    const shape = (rng: Rng, split: number, grain: number, solid: boolean): Omit<Log, 'a' | 'b' | 'ra' | 'rb'> => ({
      girth: girth(rng), kind: rng.uniform(0, 1) < split ? SPLIT : ROUND, grain, solid,
    });
    const halfF = Math.floor(this.bedHalf / LOG_SLOT - 0.47);
    if (halfF < 0) {
      const [rng, grain] = this.place(0, 3);
      const radius = Math.min(LOG_RADIUS[0], 0.4 * this.bedHalf);
      const x1 = (0.6 * this.bedHalf - radius) * rng.uniform(0.8, 1.0);
      const z = rng.uniform(-0.02, 0.02);
      laid.push(this.drop([-x1, z], [x1, -z], radius, radius * rng.uniform(0.8, 1), laid, shape(rng, 0.2, grain, true)));
      return laid;
    }
    const half = halfF;
    for (let m = -half; m <= half; m++) {
      const [rng, grain] = this.place(m, 0);
      const radius = rng.uniform(LOG_RADIUS[0], LOG_RADIUS[1]);
      const length = LOG_SLOT * rng.uniform(0.72, 0.84) - radius;
      const stretch = new Rng(placeSeed(this.key, m, 11)).uniform(0.85, 1.12);
      const mid = (m + rng.uniform(-0.05, 0.05)) * LOG_SLOT;
      // Its depth and look come from a generator of its own, so the places keep the terminal's.
      const own = new Rng(placeSeed(this.key, m, 7));
      const z = own.uniform(-0.025, 0.025);
      const yaw = own.uniform(-0.04, 0.04);
      const ends: [[number, number], [number, number]] = [[mid - 0.5 * stretch * length, z - yaw], [mid + 0.5 * stretch * length, z + yaw]];
      if (own.uniform(0, 1) < 0.5) ends.reverse();
      laid.push(this.drop(ends[0], ends[1], radius, radius * own.uniform(0.58, 0.92), laid, shape(own, 0.25, grain, true)));
    }
    // A log in a gap pointing at the viewer, its cut end toward them, lying on the bed.
    const pointing = (rng: Rng, at: number, grain: number, radius: number): Log => {
      const skew = rng.uniform(-0.02, 0.02);
      const back = rng.uniform(0.035, 0.06);
      const near = rng.uniform(0.07, 0.1);
      return this.drop([at + skew, -back], [at - skew, near], radius * rng.uniform(0.85, 1), radius, laid, shape(rng, 0.15, grain, true));
    };
    // The gaps the middle row leaves, from the middle out: a log points at the viewer in
    // each gap beside the middle log, and in the others where it fits and the draw says
    // so; elsewhere a shorter log lies across the gap on the logs either side.
    // How far a log reaches to the right (`side` 1) or left: its cut ends are discs
    // square to its axis, so a log turned in depth reaches past its end's center.
    const reach = (l: Log, side: number): number => {
      const ab = [l.b[0] - l.a[0], l.b[1] - l.a[1], l.b[2] - l.a[2]];
      const across = Math.sqrt(Math.max(1 - (ab[0] / Math.hypot(ab[0], ab[1], ab[2])) ** 2, 0)) * (1 + GIRTH);
      return side * Math.max(side * l.a[0] + l.ra * across, side * l.b[0] + l.rb * across);
    };
    const middle = laid.slice().sort((p, q) => Math.min(p.a[0], p.b[0]) - Math.min(q.a[0], q.b[0]));
    const gaps: { at: number; width: number; j: number; side: number; ends: [V3, V3] }[] = [];
    for (let i = 0; i + 1 < middle.length; i++) {
      const left = reach(middle[i], 1);
      const right = reach(middle[i + 1], -1);
      const at = 0.5 * (left + right);
      const side = at < 0 ? -1 : 1;
      const [l, r] = [middle[i], middle[i + 1]];
      const ends: [V3, V3] = [l.a[0] > l.b[0] ? l.a : l.b, r.a[0] < r.b[0] ? r.a : r.b];
      gaps.push({ at, width: right - left, j: Math.floor(Math.abs(at) / LOG_SLOT), side, ends });
    }
    gaps.sort((p, q) => Math.abs(p.at) - Math.abs(q.at));
    for (const g of gaps) {
      const [rng, grain] = this.place(g.side * (g.j + 1), 2);
      const fits = Math.min(LOG_RADIUS[0], (0.5 * g.width - 0.004) / (1 + GIRTH));
      if (fits > 0.026 && (g.j === 0 || rng.uniform(0, 1) < END_ON)) {
        // A log that would rest steeply on its neighbours' ends stands up in the picture.
        const log = pointing(rng, g.at, grain, fits);
        const rise = Math.abs(log.b[1] - log.a[1]) / Math.hypot(log.b[0] - log.a[0], log.b[2] - log.a[2]);
        if (rise <= STEEPEST) {
          laid.push(log);
          continue;
        }
      }
      // Across the gap, over the ends of the logs either side, so it rests on both.
      const radius = rng.uniform(0.85 * LOG_RADIUS[0], 1.1 * LOG_RADIUS[1]);
      const over = rng.uniform(0.05, 0.09);
      const [el, er] = g.ends;
      laid.push(this.drop([el[0] - over, el[2]], [er[0] + over, er[2]], radius, radius * rng.uniform(0.8, 1), laid, shape(rng, 0.3, grain, true)));
    }
    if (half === 0) {
      const [rng, grain] = this.place(0, 1);
      const side = rng.uniform(-1, 1) < 0 ? -1 : 1;
      const end = side > 0 ? Math.max(middle[0].a[0], middle[0].b[0]) : Math.min(middle[0].a[0], middle[0].b[0]);
      const r = LOG_RADIUS[0];
      if (Math.abs(end) + 2.2 * r < this.bedHalf) laid.push(pointing(rng, end + side * 1.15 * r, grain, r));
    }

    // A log behind or before the middle row that would come to rest steeper than this
    // lies on too little and is left out.
    const keep = (l: Log): void => {
      const rise = Math.abs(l.b[1] - l.a[1]) / Math.hypot(l.b[0] - l.a[0], l.b[2] - l.a[2]);
      if (rise <= STEEPEST) laid.push(l);
    };

    // Behind: logs along the back of the bed, some resting against the middle row.
    for (let m = -half; m <= half + 1; m++) {
      const [rng, grain] = this.place(m, 5);
      if (rng.uniform(0, 1) > BACK_SHARE) continue;
      const radius = rng.uniform(0.85 * LOG_RADIUS[0], 1.15 * LOG_RADIUS[1]);
      const length = LOG_SLOT * rng.uniform(0.8, 1.25);
      const mid = (m - 0.5 + rng.uniform(-0.12, 0.12)) * LOG_SLOT;
      if (Math.abs(mid) > this.bedHalf) continue;
      const z = BACK_ROW + rng.uniform(-0.01, 0.01);
      const yaw = rng.uniform(-0.03, 0.03);
      keep(this.drop([mid - 0.5 * length, z - yaw], [mid + 0.5 * length, z + yaw], radius, radius * rng.uniform(0.8, 1), laid, shape(rng, 0.15, grain + 1000, false)));
    }

    // Before: a log now and then leans from the front of the bed up onto the middle row.
    for (let m = -half; m < half; m++) {
      const [rng, grain] = this.place(m, 6);
      if (rng.uniform(0, 1) > FRONT_SHARE) continue;
      const radius = rng.uniform(LOG_RADIUS[0], 0.9 * LOG_RADIUS[1]);
      const length = LOG_SLOT * rng.uniform(0.7, 1.05);
      const down = rng.uniform(-1, 1) < 0 ? -1 : 1;
      // Its high end rests on a log of the middle row, a little off its middle.
      const on = middle[Math.min(Math.max(m + half + (down > 0 ? 1 : 0), 0), middle.length - 1)];
      const xHigh = 0.5 * (on.a[0] + on.b[0]) + rng.uniform(-0.25, 0.25) * Math.abs(on.b[0] - on.a[0]);
      const xLow = xHigh - down * length;
      if (Math.max(Math.abs(xLow), Math.abs(xHigh)) > this.bedHalf) continue;
      const low: [number, number] = [xLow, FRONT_LOW + rng.uniform(-0.02, 0.02)];
      const high: [number, number] = [xHigh, FRONT_HIGH + rng.uniform(-0.01, 0.02)];
      const leaning = this.drop(low, high, radius, radius * rng.uniform(0.8, 1), laid, shape(rng, 0.2, grain + 2000, false));
      // It leans only if its low end stands on the floor or the bed's front.
      if (leaning.a[1] <= BED_TOP + leaning.ra) keep(leaning);
    }
    return laid;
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
