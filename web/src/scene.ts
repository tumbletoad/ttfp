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
/** The rows behind and before the middle one: how far from it, meters, how much higher the
 * bed lies behind as seen from the front, how much smaller logs look there, and how many
 * places hold a log. */
const BACK_DEPTH = 0.08;
const BACK_RISE = 0.022;
const BACK_SCALE = 0.9;
const BACK_SHARE = 0.75;
const FRONT_DEPTH = 0.07;
const FRONT_SCALE = 1.05;
const FRONT_SHARE = 0.45;

const LOGS_AT = 16;
const LOG_LEN = 16;

export const smooth = (x: number): number => {
  const t = Math.min(Math.max(x, 0), 1);
  return t * t * (3 - 2 * t);
};

/** How a log shows itself: its round side with bark, its cut end pointing at the viewer, or a split face. */
const ROUND = 0;
const END_ON_LOG = 1;
const SPLIT = 2;

interface Log {
  a: [number, number];
  axis: [number, number];
  length: number;
  radius: number;
  /** Radius at the far end, as a share of `radius` at `a`. */
  taper: number;
  girth: [number, number, number, number];
  kind: number;
  grain: number;
  /** How much of a cut end shows, as the sine of the angle the log turns toward the viewer: at the far end when above 0, at `a` when below. */
  cap: number;
  /** Meters toward the viewer from the middle of the fire's depth. */
  depth: number;
  /** Whether the flow meets the log as a wall across the fire's depth, and whether it hides the flames behind it. */
  solid: boolean;
  occludes: boolean;
}

interface Shape {
  taper?: number;
  kind?: number;
  cap?: number;
  depth?: number;
  solid?: boolean;
  occludes?: boolean;
}

function log(a: [number, number], b: [number, number], radius: number, grain: number, rng: Rng, shape: Shape = {}): Log {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length = Math.max(Math.hypot(dx, dy), 1e-6);
  const girth: [number, number, number, number] = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) girth[i] = 1 + rng.uniform(-GIRTH, GIRTH);
  return {
    a, axis: [dx / length, dy / length], length, radius, girth, grain,
    taper: shape.taper ?? 1, kind: shape.kind ?? ROUND, cap: shape.cap ?? 0, depth: shape.depth ?? 0,
    solid: shape.solid ?? true, occludes: shape.occludes ?? true,
  };
}

function endOn(a: [number, number], radius: number, grain: number): Log {
  return {
    a, axis: [1, 0], length: 1e-6, radius, girth: [1, 1, 1, 1], grain,
    taper: 1, kind: END_ON_LOG, cap: 0, depth: 0, solid: true, occludes: true,
  };
}

function girthAt(l: Log, along: number): number {
  const t = 3 * Math.min(Math.max(along / l.length, 0), 1);
  const i = Math.min(Math.floor(t), 2);
  const f = smooth(t - i);
  const taper = 1 + (l.taper - 1) * Math.min(Math.max(along / l.length, 0), 1);
  return l.radius * taper * (l.girth[i] + (l.girth[i + 1] - l.girth[i]) * f);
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
   * A pile in three rows of depth. The middle row lies along the bed with gaps where the
   * flames rise, as in the terminal's `Scene::stack`, with a thin log pointing at the
   * viewer in each gap beside the middle one and shorter logs leaning into the others.
   * Behind it, logs rest higher on the bed and look a little smaller, and the flames burn
   * in front of them. Before it, now and then a log leans across from the front of the
   * bed onto the middle row, turned toward the viewer so its cut end shows, and hides the
   * roots of the flames behind it. The flow meets only the middle row as walls: the gas
   * passes in front of and behind the others.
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
    const middle: Log[] = [];
    // Each log draws its own look after its place, so the layout keeps the terminal's.
    const look = (rng: Rng, split: number, turn: number): Shape => ({
      taper: rng.uniform(0.78, 1),
      kind: rng.uniform(0, 1) < split ? SPLIT : ROUND,
      cap: rng.uniform(0, 1) < turn ? (rng.uniform(-1, 1) < 0 ? -1 : 1) * rng.uniform(0.25, 0.55) : 0,
    });
    for (let m = -half; m <= half; m++) {
      const [rng, grain] = this.place(m, 0);
      const radius = rng.uniform(LOG_RADIUS[0], LOG_RADIUS[1]);
      const length = LOG_SLOT * rng.uniform(0.72, 0.84) - radius;
      const mid = (m + rng.uniform(-0.05, 0.05)) * LOG_SLOT;
      const x0 = mid - 0.5 * length;
      const x1 = mid + 0.5 * length;
      const l0 = rng.uniform(0, 0.4);
      const l1 = rng.uniform(0, 0.4);
      const shape = look(new Rng(placeSeed(this.key, m, 7)), 0.25, 0.4);
      middle.push(log([x0, rest(x0, l0, radius)], [x1, rest(x1, l1, radius)], radius, grain, rng, shape));
    }
    const bottom = middle.slice();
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
      const leaning = log([x0, support(x0, j) + lift], [x1, support(x1, j) + lift], radius, grain, rng,
        look(new Rng(placeSeed(this.key, Math.round(at * 100), 8)), 0.3, 0.5));
      return rng.uniform(0, 1) < END_ON ? endOn([mid, rest(mid, 0, radius)], radius, grain) : leaning;
    };
    const room = (j: number): boolean => (j + 0.74) * LOG_SLOT <= this.bedHalf;
    for (let j = 0; j <= half && room(j); j++) {
      for (const side of [-1, 1]) {
        const place = this.place(side * (j + 1), 2);
        if (j === 0) {
          const at = side * 0.5 * LOG_SLOT;
          middle.push(endOn([at, rest(at, 0, LOG_RADIUS[0])], LOG_RADIUS[0], place[1]));
        } else {
          middle.push(lay(place, side * (j + 0.4) * LOG_SLOT, j));
        }
      }
    }
    if (half === 0 && !room(0)) {
      const [rng, grain] = this.place(0, 1);
      const side = rng.uniform(-1, 1) < 0 ? -1 : 1;
      middle.push(lay([rng, grain], 0.22 * side * LOG_SLOT, 0));
    }

    // Behind: the bed rises away from the viewer, so these rest higher and look smaller.
    const back: Log[] = [];
    for (let m = -half; m <= half + 1; m++) {
      const [rng, grain] = this.place(m, 5);
      if (rng.uniform(0, 1) > BACK_SHARE) continue;
      const radius = BACK_SCALE * rng.uniform(LOG_RADIUS[0], LOG_RADIUS[1]);
      const length = BACK_SCALE * LOG_SLOT * rng.uniform(0.75, 1.0);
      const mid = (m - 0.5 + rng.uniform(-0.12, 0.12)) * LOG_SLOT;
      if (Math.abs(mid) > this.bedHalf) continue;
      const x0 = mid - 0.5 * length;
      const x1 = mid + 0.5 * length;
      const y = (x: number, lift: number): number => this.fullTop(x) + BACK_RISE + (1 - SINK + lift) * radius;
      back.push(log([x0, y(x0, rng.uniform(0, 0.5))], [x1, y(x1, rng.uniform(0, 0.5))], radius, grain + 1000, rng, {
        ...look(rng, 0.15, 0.3), depth: -BACK_DEPTH, solid: false, occludes: false,
      }));
    }

    // Before: a log now and then leans from the front of the bed onto the middle row.
    const front: Log[] = [];
    for (let m = -half; m < half; m++) {
      const [rng, grain] = this.place(m, 6);
      if (rng.uniform(0, 1) > FRONT_SHARE) continue;
      const radius = FRONT_SCALE * rng.uniform(LOG_RADIUS[0], 0.9 * LOG_RADIUS[1]);
      const length = LOG_SLOT * rng.uniform(0.55, 0.8);
      const mid = (m + 0.5 + rng.uniform(-0.15, 0.15)) * LOG_SLOT;
      if (Math.abs(mid) + 0.5 * length > this.bedHalf) continue;
      const down = rng.uniform(-1, 1) < 0 ? -1 : 1;
      const xLow = mid - 0.5 * down * length;
      const xHigh = mid + 0.5 * down * length;
      const low: [number, number] = [xLow, FLOOR + 0.4 * BED_DEPTH + 0.8 * radius];
      const high: [number, number] = [xHigh, support(xHigh, half) + 0.85 * radius];
      const turned = rng.uniform(0.3, 0.6);
      front.push(log(low, high, radius, grain + 2000, rng, {
        ...look(rng, 0.2, 0), cap: -turned, depth: FRONT_DEPTH, solid: false, occludes: true,
      }));
    }
    return [...back, ...middle, ...front];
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
      const flags = (l.solid ? 1 : 0) | (l.occludes ? 2 : 0);
      out.set([l.a[0], l.a[1], l.axis[0], l.axis[1], l.length, l.radius, ...l.girth, l.kind, l.grain, l.taper, l.cap, l.depth, flags], b);
    });
    return out;
  }
}
