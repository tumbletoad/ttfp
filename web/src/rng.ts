// The generator and noise of terminal/src/fire/noise.rs, on 64-bit integers kept as two 32-bit
// halves, so one seed lays out the same hearth here and in the terminal. The results
// land in `lo` and `hi`, so nothing allocates per call.

let lo = 0;
let hi = 0;

function mulhi(a: number, b: number): number {
  const a0 = a & 0xffff;
  const a1 = a >>> 16;
  const b0 = b & 0xffff;
  const b1 = b >>> 16;
  const t1 = a1 * b0 + ((a0 * b0) >>> 16);
  const t2 = a0 * b1 + (t1 & 0xffff);
  return (a1 * b1 + (t1 >>> 16) + (t2 >>> 16)) >>> 0;
}

function mul(al: number, ah: number, bl: number, bh: number): void {
  const l = Math.imul(al, bl) >>> 0;
  hi = (mulhi(al, bl) + Math.imul(al, bh) + Math.imul(ah, bl)) >>> 0;
  lo = l;
}

function xorShift(l: number, h: number, s: number): void {
  lo = (l ^ ((l >>> s) | (h << (32 - s)))) >>> 0;
  hi = (h ^ (h >>> s)) >>> 0;
}

/** SplitMix64's finalizer of (l, h), into `lo` and `hi`. */
function mix(l: number, h: number): void {
  xorShift(l, h, 30);
  mul(lo, hi, 0x1ce4e5b9, 0xbf58476d);
  xorShift(lo, hi, 27);
  mul(lo, hi, 0x133111eb, 0x94d049bb);
  xorShift(lo, hi, 31);
}

/** A 64-bit key as its two halves, low first. */
export type Key = readonly [number, number];

/** SplitMix64. Every key and random draw of the layout comes from one of these. */
export class Rng {
  private l: number;
  private h: number;

  constructor(seed: Key) {
    this.l = seed[0] >>> 0;
    this.h = seed[1] >>> 0;
  }

  next(): Key {
    const l = this.l + 0x7f4a7c15;
    this.h = (this.h + 0x9e3779b9 + (l > 0xffffffff ? 1 : 0)) >>> 0;
    this.l = l >>> 0;
    mix(this.l, this.h);
    return [lo, hi];
  }

  /** A number drawn evenly from `a` to `b`. */
  uniform(a: number, b: number): number {
    const [, h] = this.next();
    return a + ((b - a) * (h >>> 8)) / 16777216;
  }
}

/** The seed of the log at place `m` of row `row` of a hearth keyed `key`. */
export function placeSeed(key: Key, m: number, row: number): Key {
  mul(m >>> 0, m < 0 ? 0xffffffff : 0, 0x7f4a7c15, 0x9e3779b9);
  const ml = lo;
  const mh = hi;
  mul(row >>> 0, 0, 0xd192ed03, 0xd1b54a32);
  return [(key[0] ^ ml ^ lo) >>> 0, (key[1] ^ mh ^ hi) >>> 0];
}

export function lattice(key: Key, x: number, y: number): number {
  mix(y >>> 0, y < 0 ? 0xffffffff : 0);
  mix(((x >>> 0) ^ lo) >>> 0, ((x < 0 ? 0xffffffff : 0) ^ hi) >>> 0);
  mix((key[0] ^ lo) >>> 0, (key[1] ^ hi) >>> 0);
  return (hi >>> 8) * (2 / 16777216) - 1;
}

export function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

// Within a cell only the weights change. Wood shares a fixed number of cells
// across fires. Each weather octave follows one row, so keep its last cell
// with its key. Otherwise moving wood can evict it on every step.
const makeCell = () => ({
  x: NaN, y: NaN, lo: 0, hi: 0, a: 0, b: 0, c: 0, d: 0,
});
type Cell = ReturnType<typeof makeCell>;
const cells = Array.from({ length: 128 }, makeCell);
const weather = new WeakMap<Key, Cell[]>();

/** Smooth value noise in [-1, 1] with features about one unit apart. */
export function noise(key: Key, x: number, y: number): number {
  return sample(key, x, y);
}

function sample(key: Key, x: number, y: number, line?: Cell): number {
  const fx = Math.floor(x);
  const fy = Math.floor(y);
  const sx = fade(x - fx);
  const sy = fade(y - fy);
  // Offset adjacent rows so neighbouring sections rarely compete for a slot.
  const cell = line ?? cells[(key[0] + fx + 29 * fy) & (cells.length - 1)];
  if (cell.x !== fx || cell.y !== fy || cell.lo !== key[0] || cell.hi !== key[1]) {
    cell.x = fx;
    cell.y = fy;
    cell.lo = key[0];
    cell.hi = key[1];
    cell.a = lattice(key, fx, fy);
    cell.b = lattice(key, fx + 1, fy);
    cell.c = lattice(key, fx, fy + 1);
    cell.d = lattice(key, fx + 1, fy + 1);
  }
  const low = cell.a + (cell.b - cell.a) * sx;
  const high = cell.c + (cell.d - cell.c) * sx;
  return low + (high - low) * sy;
}

/** Octaves along one axis, each half the size and weight of the last. */
export function fbm(key: Key, x: number, octaves: number): number {
  let rows = weather.get(key);
  if (!rows) {
    rows = [];
    weather.set(key, rows);
  }
  let sum = 0;
  let weight = 1;
  let total = 0;
  let scale = 1;
  for (let o = 0; o < octaves; o++) {
    sum += weight * sample(key, x * scale, o * 31.7, rows[o] ??= makeCell());
    total += weight * weight;
    weight *= 0.5;
    scale *= 2;
  }
  return sum / Math.sqrt(total);
}

/** A seed from a number up to 2^53. */
export function seedOf(n: number): Key {
  return [n % 4294967296 >>> 0, Math.floor(n / 4294967296) >>> 0];
}
