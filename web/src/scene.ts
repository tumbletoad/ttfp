// The layout of the hearth, as src/fire/scene.rs: where the bed lies and how the logs
// are stacked on it. The GPU draws each pixel of it and lays it into the grid from
// the buffer this packs, see scene.wgsl.

import { type Key, Rng, noise, placeSeed } from './rng';

export const VIEW_HEIGHT = 0.8;
export const FLOOR = 0.06;
export const BED_DEPTH = 0.035;
export const BED_TOP = FLOOR + BED_DEPTH;
export const MARGIN = 0.15;
const COMPACT_BED = 0.45;
const LAST_STEP = 0.1;
const BED_SLOPE = 0.1;
const FIRE_EDGE = 0.08;
const CHUNK = 0.03;
const LOG_SLOT = 0.3;
const LOG_RADIUS: [number, number] = [0.038, 0.055];
const SINK = 0.3;
const TOP_SINK = 0.1;
const CORNER = 0.7;
const GIRTH = 0.12;
const END_ON = 0.35;

const LOGS_AT = 16;
const LOG_LEN = 16;

export const smooth = (x: number): number => {
  const t = Math.min(Math.max(x, 0), 1);
  return t * t * (3 - 2 * t);
};

interface Log {
  a: [number, number];
  axis: [number, number];
  length: number;
  radius: number;
  girth: [number, number, number, number];
  endOn: boolean;
  grain: number;
}

function log(a: [number, number], b: [number, number], radius: number, grain: number, rng: Rng): Log {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length = Math.max(Math.hypot(dx, dy), 1e-6);
  const girth: [number, number, number, number] = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) girth[i] = 1 + rng.uniform(-GIRTH, GIRTH);
  return { a, axis: [dx / length, dy / length], length, radius, girth, endOn: false, grain };
}

function endOn(a: [number, number], radius: number, grain: number): Log {
  return { a, axis: [1, 0], length: 1e-6, radius, girth: [1, 1, 1, 1], endOn: true, grain };
}

function girthAt(l: Log, along: number): number {
  const t = 3 * Math.min(Math.max(along / l.length, 0), 1);
  const i = Math.min(Math.floor(t), 2);
  const f = smooth(t - i);
  return l.radius * (l.girth[i] + (l.girth[i + 1] - l.girth[i]) * f);
}

/** Height of the upper surface of a log lying in the picture at `x`, if it spans `x`. */
function top(l: Log, x: number): number | undefined {
  const b = l.a[0] + l.axis[0] * l.length;
  if (x < Math.min(l.a[0], b) || x > Math.max(l.a[0], b)) return undefined;
  const t = Math.min(Math.max((x - l.a[0]) / (l.axis[0] * l.length), 0), 1);
  const along = t * l.length;
  const center = l.a[1] + t * l.axis[1] * l.length;
  const r = girthAt(l, along);
  const c = CORNER * r;
  const into = Math.max(c - Math.min(along, l.length - along), 0);
  return center + r - c + Math.sqrt(c * c - into * into);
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

  private fullTop(x: number): number {
    const lumps = 0.75 + 0.25 * noise(this.keys[0], x / (1.5 * CHUNK), 0.5);
    return FLOOR + BED_DEPTH * lumps;
  }

  /** The highest any wood or bed reaches, meters, for the flood that seals pockets. */
  get highest(): number {
    let y = BED_TOP;
    for (const l of this.logs) {
      const b = l.a[1] + l.axis[1] * l.length;
      y = Math.max(y, l.a[1] + 1.3 * l.radius, b + 1.3 * l.radius);
    }
    return y;
  }

  private place(m: number, row: number): [Rng, number] {
    return [new Rng(placeSeed(this.key, m, row)), 4 * m + row];
  }

  /**
   * A row of logs along the bed with gaps where the flames rise, a thin log pointing at
   * the viewer in each gap beside the middle one, and a shorter log leaning from the outer
   * end of each other log into the next gap. See `Scene::stack` in scene.rs.
   */
  private stack(): Log[] {
    const rest = (x: number, lift: number, radius: number): number => this.fullTop(x) + (1 - SINK + lift) * radius;
    const halfF = Math.floor(this.bedHalf / LOG_SLOT - 0.47);
    if (halfF < 0) {
      const [rng, grain] = this.place(0, 3);
      const radius = Math.min(LOG_RADIUS[0], 0.4 * this.bedHalf);
      const x1 = (0.6 * this.bedHalf - radius) * rng.uniform(0.8, 1.0);
      const lift = rng.uniform(0, 0.3);
      return [log([-x1, rest(-x1, 0.3 - lift, radius)], [x1, rest(x1, lift, radius)], radius, grain, rng)];
    }
    const half = halfF;
    const logs: Log[] = [];
    for (let m = -half; m <= half; m++) {
      const [rng, grain] = this.place(m, 0);
      const radius = rng.uniform(LOG_RADIUS[0], LOG_RADIUS[1]);
      const length = LOG_SLOT * rng.uniform(0.72, 0.84) - radius;
      const mid = (m + rng.uniform(-0.05, 0.05)) * LOG_SLOT;
      const x0 = mid - 0.5 * length;
      const x1 = mid + 0.5 * length;
      const l0 = rng.uniform(0, 0.4);
      const l1 = rng.uniform(0, 0.4);
      logs.push(log([x0, rest(x0, l0, radius)], [x1, rest(x1, l1, radius)], radius, grain, rng));
    }
    const bottom = logs.slice();
    const support = (x: number, j: number): number => {
      let y = this.fullTop(x);
      for (const l of bottom.slice(half - j, half + j + 1)) {
        const t = top(l, x);
        if (t !== undefined) y = Math.max(y, t);
      }
      return y;
    };
    const lay = ([rng, grain]: [Rng, number], at: number, j: number): Log => {
      const radius = rng.uniform(LOG_RADIUS[0], LOG_RADIUS[1]);
      const length = LOG_SLOT * rng.uniform(0.49, 0.61) - radius;
      const mid = at + rng.uniform(-0.04, 0.04) * LOG_SLOT;
      const x0 = mid - 0.5 * length;
      const x1 = mid + 0.5 * length;
      const lift = (1 - TOP_SINK) * radius;
      const leaning = log([x0, support(x0, j) + lift], [x1, support(x1, j) + lift], radius, grain, rng);
      return rng.uniform(0, 1) < END_ON ? endOn([mid, rest(mid, 0, radius)], radius, grain) : leaning;
    };
    const room = (j: number): boolean => (j + 0.74) * LOG_SLOT <= this.bedHalf;
    for (let j = 0; j <= half && room(j); j++) {
      for (const side of [-1, 1]) {
        const place = this.place(side * (j + 1), 2);
        if (j === 0) {
          const at = side * 0.5 * LOG_SLOT;
          logs.push(endOn([at, rest(at, 0, LOG_RADIUS[0])], LOG_RADIUS[0], place[1]));
        } else {
          logs.push(lay(place, side * (j + 0.4) * LOG_SLOT, j));
        }
      }
    }
    if (half === 0 && !room(0)) {
      const [rng, grain] = this.place(0, 1);
      const side = rng.uniform(-1, 1) < 0 ? -1 : 1;
      logs.push(lay([rng, grain], 0.22 * side * LOG_SLOT, 0));
    }
    return logs;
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
      const b = LOGS_AT + n * LOG_LEN;
      out.set([l.a[0], l.a[1], l.axis[0], l.axis[1], l.length, l.radius, ...l.girth, l.endOn ? 1 : 0, l.grain], b);
    });
    return out;
  }
}
