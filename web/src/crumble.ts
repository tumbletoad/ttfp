// A burned-out piece is charcoal, cracked across and along the grain. Block by block it loses its hold and drops
// into the coals. A block shows only above the bed at its own depth, so the bed swallows it as it sinks.

import { SLANT } from './camera';
import { Rng } from './rng';
import { type Log, smooth, type V3 } from './scene';

const BLOCK = 0.028;
const COLS = 12;
const ROWS = 3;
/** The room for them in composite.wgsl. */
export const MAX_CRUMBS = COLS * ROWS;
const GRAVITY = 9.81;
/** Seconds a fallen block glows on before the coals have it. */
const SINKS = 1.5;

export interface Crumb {
  /** Its centre in the hearth, meters. */
  at: V3;
  /** Seconds until it loses its hold, and the way down from there, meters. */
  loose: number;
  height: number;
  turn: number;
}

/** Blocks row by row from the top, each row from the left end `a` to `b`. */
export interface Crumble { a: V3; b: V3; radius: number; cols: number; rows: number; crumbs: Crumb[] }

const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));

/** How long the drop takes, seconds. */
const falls = (c: Crumb): number => Math.sqrt(2 * c.height / GRAVITY);

/**
 * Break a spent piece into blocks above the `bed`. What lies farthest from its `holds`, the points along the grain
 * where it rests, goes first and from below, so nothing is left hanging. `pressed`, with other wood still resting on it,
 * it is crushed at once.
 */
export function crumble(log: Log, bed: (x: number, z: number) => number, holds: number[], pressed: boolean): Crumble {
  const flip = log.a[0] > log.b[0], [a, b] = flip ? [log.b, log.a] : [log.a, log.b];
  const radius = (log.ra + log.rb) / 2 * log.girth.reduce((s, g) => s + g, 0) / log.girth.length;
  const seen = Math.hypot(b[0] - a[0], b[1] - a[1] - SLANT * (b[2] - a[2]));
  const cols = clamp(Math.round(seen / BLOCK), 1, COLS), rows = clamp(Math.round(2 * radius / BLOCK), 2, ROWS);
  const rng = new Rng([log.grain >>> 0, 0x6372756d]);
  const crumbs: Crumb[] = [];
  const away = Array.from({ length: cols }, (_, i) => Math.min(...holds.map(h => Math.abs((i + 0.5) / cols - (flip ? 1 - h : h)))));
  const starts: number[] = [];
  away.map((_, i) => i).sort((p, q) => away[q] - away[p])
    .forEach((col, i) => { starts[col] = pressed ? rng.uniform(0, 0.4) : 1.5 + 6 * (i + rng.uniform(0, 0.9)) / cols; });
  for (let row = rows - 1; row >= 0; row--) for (let col = 0; col < cols; col++) {
    const u = (col + 0.5) / cols, up = (0.5 - (row + 0.5) / rows) * 1.6 * radius;
    const at: V3 = [a[0] + u * (b[0] - a[0]), a[1] + u * (b[1] - a[1]) + up, a[2] + u * (b[2] - a[2])];
    crumbs[row * cols + col] = {
      at, loose: starts[col], height: Math.max(0, at[1] - bed(at[0], at[2])), turn: rng.uniform(-0.5, 0.5),
    };
    starts[col] += rng.uniform(0.12, pressed ? 0.15 : 0.35);
  }
  return { a, b, radius, cols, rows, crumbs };
}

/** Seconds until the coals have the last block. */
export const lasts = (c: Crumble): number => Math.max(...c.crumbs.map(k => k.loose + falls(k))) + SINKS;

/** A block at `age` seconds: how far it has dropped in meters, its turn, how brightly its cracks glow, and how much of it has not burned away. */
export function pose(c: Crumb, age: number): [drop: number, turn: number, glow: number, left: number] {
  const t = age - c.loose;
  if (t <= 0) return [0, 0, smooth(1 + t / 1.2), 1];
  const down = Math.min(c.height, GRAVITY / 2 * t * t), rest = Math.max(0, t - falls(c)) / SINKS;
  return [down + 0.7 * BLOCK * smooth(rest), c.turn * (c.height ? down / c.height : 1), 1 - 0.5 * smooth(rest), 1 - smooth((rest - 0.2) / 0.8)];
}

/**
 * Whether the block at a point of the picture, meters, still stands after `age` seconds. It follows the uneven cracks
 * that block_at in composite.wgsl draws for the piece's `slot`, so keep the two the same.
 */
export function stands({ a, b, radius, cols, rows, crumbs }: Crumble, slot: number, x: number, y: number, age: number): boolean {
  const dx = b[0] - a[0], dy = b[1] - a[1] - SLANT * (b[2] - a[2]), long = Math.max(Math.hypot(dx, dy), 1e-3);
  const px = x - a[0], py = y - a[1] + SLANT * a[2];
  const u = (px * dx + py * dy) / long ** 2 * cols, v = (0.5 - (py * dx - px * dy) / long / radius / 2) * rows;
  const row = clamp(Math.floor(v + 0.15 * Math.sin(5.1 * u + 1.7 * slot) + 0.07 * Math.sin(11.3 * u)), 0, rows - 1);
  const shift = 0.5 * (0.618 * (row + slot) % 1) - 0.25 + 0.13 * Math.sin(6.1 * v + slot) + 0.06 * Math.sin(17 * v);
  return age < crumbs[row * cols + clamp(Math.floor(u + shift), 0, cols - 1)].loose;
}

/** The blocks that reach the coals after `from` and by `to` seconds. */
export const landed = (c: Crumble, from: number, to: number): Crumb[] =>
  c.crumbs.filter(k => { const t = k.loose + falls(k); return t > from && t <= to; });
