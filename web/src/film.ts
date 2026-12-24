import { SLANT } from './camera';
import { DT } from './grid';
import { axes } from './poses';
import { type Key, lattice } from './rng';
import { type Hit, type Log, smooth, type V3 } from './scene';

export type Liquid = 'water' | 'fuel';
/** What falls from a piece, or steams or burns on it: where, and how much, in cells of a full film. */
export interface Spot { x: number; y: number; z: number; amount: number }
export interface Bead extends Spot { liquid: Liquid }

/** Cells along the grain and around it, as in composite.wgsl. */
export const ALONG = 32;
export const AROUND = 16;
const CELLS = ALONG * AROUND;
/** The most a cell carries before the rest splashes off. Bark holds back a share of a full film, and the rest runs. */
const DEEPEST = 1.7;
const HOLD = { water: 0.30, fuel: 0.42 };
/** How fast a trickle runs down a sheer face, m/s. */
const RUN = { water: 0.22, fuel: 0.11 };
/** A bead lets go of the underside at this size. */
const BEAD = 1.2;
/** A film of this depth wets or feeds the wood fully. */
const COVERS = 0.25;
/** A third counts as covered once this share of its round is. The rest of it faces away from the fire. */
const ROUND = 0.62;
/** Shares of a full film that go in a second: on cold wood, and as much more on hot wood. */
const DRIES = { water: 0.016, fuel: 0.012, hot: 0.20 };
const BURNS = 0.13;
const TRACE = 0.004;
/** Seconds a torched spot takes to cool. */
const COOLS = 1.3;

const third = (i: number) => Math.floor(3 * (i + 0.5) / ALONG);
const THIRD = Array.from({ length: ALONG }, (_, i) => third(i));
const ROWS = [0, 1, 2].map(t => THIRD.filter(x => x === t).length);
const change = new Float32Array(CELLS);

/**
 * The liquid on one piece, on its own surface, so it stays in place as the piece turns or moves.
 * It sinks to the underside and along a slope, leaves a wet trail in the bark, and drips.
 */
export class Film {
  readonly water = new Float32Array(CELLS);
  readonly fuel = new Float32Array(CELLS);
  /** How well the fuel burns here, and how hot a torch left the face, both from 0 to 1. */
  readonly fire = new Float32Array(CELLS);
  readonly torched = new Float32Array(CELLS);
  /** For each third: how wet it is, how much fuel coats it and how hard that burns. */
  readonly damp = [0, 0, 0];
  readonly coat = [0, 0, 0];
  readonly flash = [0, 0, 0];
  readonly flares: Spot[] = [0, 1, 2].map(() => ({ x: 0, y: 0, z: 0, amount: 0 }));
  readonly steam: Spot = { x: 0, y: 0, z: 0, amount: 0 };
  readonly beads: Bead[] = [];
  /** Steps since the piece left the pile, for the picture that fades. */
  gone = 0;
  private readonly hanging = { water: new Float32Array(ALONG), fuel: new Float32Array(ALONG) };
  /** Every furrow in the bark leads some of the liquid. */
  private readonly rough = new Float32Array(CELLS);
  private readonly lead = new Float32Array(ALONG);
  private log?: Log;
  readonly basis = new Float64Array(9);
  private length = 1;
  private readonly rise = new Float64Array(AROUND);
  private readonly facing = new Float64Array(AROUND);

  /** Its place on the GPU, and a number that no other film there has. */
  index = 0;
  serial = 0;

  constructor(private readonly key: Key, grain: number) {
    for (let i = 0; i < ALONG; i++) {
      const r = 0.5 + 0.5 * lattice(key, grain, i);
      this.lead[i] = 0.2 + 1.5 * r * r;
      for (let j = 0; j < AROUND; j++) this.rough[i * AROUND + j] = 1 + 0.5 * lattice(key, grain + 7919 * (j + 1), i);
    }
  }

  get empty(): boolean {
    return !this.any;
  }
  private any = false;

  pose(log: Log): void {
    if (log === this.log) return;
    this.log = log;
    const f = this.basis;
    axes(f, log);
    this.length = Math.hypot(log.b[0] - log.a[0], log.b[1] - log.a[1], log.b[2] - log.a[2]);
    for (let j = 0; j < AROUND; j++) {
      const t = 2 * Math.PI * (j + 0.5) / AROUND, c = Math.cos(t), s = Math.sin(t);
      this.rise[j] = c * f[4] + s * f[7];
      // Toward the viewer the picture's rays climb by the slant.
      this.facing[j] = this.rise[j] * SLANT + c * f[5] + s * f[8];
    }
  }

  private radius(u: number): number {
    const { ra, rb, girth } = this.log!, k = Math.min(2, Math.floor(3 * u));
    return (ra + u * (rb - ra)) * (girth[k] + (3 * u - k) * (girth[k + 1] - girth[k]));
  }

  private at(i: number, j: number, out: { x: number; y: number; z: number }): void {
    const { a, b } = this.log!, f = this.basis, u = (i + 0.5) / ALONG, r = this.radius(u);
    const t = 2 * Math.PI * (j + 0.5) / AROUND, c = r * Math.cos(t), s = r * Math.sin(t);
    out.x = a[0] + u * (b[0] - a[0]) + c * f[3] + s * f[6];
    out.y = a[1] + u * (b[1] - a[1]) + c * f[4] + s * f[7];
    out.z = a[2] + u * (b[2] - a[2]) + c * f[5] + s * f[8];
  }

  private angle([x, y, z]: V3): number {
    const { a } = this.log!, f = this.basis;
    const dx = x - a[0], dy = y - a[1], dz = z - a[2];
    return Math.atan2(dx * f[6] + dy * f[7] + dz * f[8], dx * f[3] + dy * f[4] + dz * f[5]);
  }

  /** Visit the cells around a point of the face, strongest at its center, out to about `reach` meters. */
  private around({ log, u, point }: Hit, reach: number, visit: (cell: number, weight: number) => void): void {
    this.pose(log);
    const at = this.angle(point) / (2 * Math.PI) * AROUND - 0.5, arc = 2 * Math.PI * this.radius(u) / AROUND;
    const step = this.length / ALONG, mid = u * ALONG - 0.5;
    const from = Math.max(0, Math.ceil(mid - reach / step)), to = Math.min(ALONG - 1, Math.floor(mid + reach / step));
    for (let i = from; i <= to; i++) {
      const dx = (i - mid) * step;
      for (let j = 0; j < AROUND; j++) {
        const turn = Math.abs(j - at) % AROUND, dy = Math.min(turn, AROUND - turn) * arc;
        const d = (dx * dx + dy * dy) / (reach * reach);
        if (d < 1) visit(i * AROUND + j, (1 - d) * (1 - d));
      }
    }
  }

  /** Spread `amount` over the face around a hit, in cells of a full film. */
  pour(liquid: Liquid, hit: Hit, amount: number, reach: number): void {
    let sum = 0;
    this.around(hit, reach, (_, w) => { sum += w; });
    // A drop smaller than a cell still wets the one it hits.
    if (!sum) return;
    const { water, fuel, fire, torched } = this, film = this[liquid];
    this.any = true;
    this.around(hit, reach, (c, w) => {
      const share = amount * w / sum;
      film[c] = Math.min(DEEPEST, film[c] + share);
      torched[c] *= Math.max(0, 1 - 2 * share);
      if (liquid === 'water') {
        // Fuel washes off and goes out.
        fuel[c] *= Math.max(0, 1 - 0.9 * share);
        fire[c] *= Math.max(0, 1 - 6 * share);
      } else water[c] *= Math.max(0, 1 - 0.25 * share);
    });
    this.sum();
  }

  /** The torch dries the third it rests on and leaves a glowing spot. */
  scorch(hit: Hit, dry: (third: number) => number): void {
    this.any = true;
    for (let i = 0; i < ALONG; i++) {
      const left = 1 - 0.98 * dry(THIRD[i]);
      if (left < 1) for (let j = 0; j < AROUND; j++) this.water[i * AROUND + j] *= left;
    }
    this.around(hit, 0.042, (c, w) => {
      this.torched[c] += 0.14 * w * (1 - this.torched[c]);
      if (this.fuel[c] > 0) this.fire[c] = Math.max(this.fire[c], w);
    });
    this.sum();
  }

  /** One step of running, drying and burning, on wood this hot in each third. The fire around it can light fuel first. */
  step(log: Log, kelvin: readonly number[], around: readonly number[] = kelvin): void {
    this.pose(log);
    this.beads.length = this.steam.amount = 0;
    this.run('water');
    this.run('fuel');
    this.burn(kelvin, around);
    this.sum();
  }

  private run(liquid: Liquid): void {
    const film = this[liquid], hanging = this.hanging[liquid], { rough, lead, rise, basis } = this;
    const step = this.length / ALONG, down = basis[1] > 0 ? -1 : 1, slope = Math.abs(basis[1]);
    change.fill(0);
    let moving = false, heaviest = -1;
    for (let i = 0; i < ALONG; i++) {
      const arc = 2 * Math.PI * this.radius((i + 0.5) / ALONG) / AROUND, speed = RUN[liquid] * DT * lead[i];
      for (let j = 0; j < AROUND; j++) {
        const c = i * AROUND + j, loose = film[c] - HOLD[liquid] * rough[c];
        if (loose <= 0) continue;
        moving = true;
        // Compare the neighbours' heights, so it settles on the lowest cell however the piece is turned.
        const k = (j + 1) % AROUND, l = (j + AROUND - 1) % AROUND, next = rise[k] < rise[l] ? k : l;
        const drop = rise[j] - rise[next];
        let out = 0;
        if (drop > 0) {
          const f = loose * Math.min(0.45, speed / arc * Math.min(1, 2.6 * drop));
          change[i * AROUND + next] += f;
          out += f;
        }
        if (slope > 0.02) {
          const f = loose * Math.min(0.3, speed / step * slope), to = i + down;
          if (to >= 0 && to < ALONG) change[to * AROUND + j] += f;
          else hanging[i] += f;
          out += f;
        }
        if (rise[j] < -0.8) {
          const f = loose * Math.min(0.3, 5 * DT);
          hanging[i] += f;
          out += f;
        }
        change[c] -= out;
      }
      if (hanging[i] >= BEAD && (heaviest < 0 || hanging[i] > hanging[heaviest])) heaviest = i;
    }
    if (moving) for (let c = 0; c < CELLS; c++) film[c] = Math.min(DEEPEST, film[c] + change[c]);
    if (heaviest < 0) return;
    let low = 0;
    for (let j = 1; j < AROUND; j++) if (rise[j] < rise[low]) low = j;
    const bead: Bead = { x: 0, y: 0, z: 0, amount: Math.min(hanging[heaviest], 3 * BEAD), liquid };
    this.at(heaviest, low, bead);
    hanging[heaviest] -= bead.amount;
    this.beads.push(bead);
  }

  private burn(kelvin: readonly number[], around: readonly number[]): void {
    const { water, fuel, fire, torched, flares, steam } = this;
    for (const f of flares) f.x = f.y = f.z = f.amount = 0;
    let most = 0, source = -1, boiled = 0;
    const cooled = Math.exp(-DT / COOLS);
    for (let i = 0; i < ALONG; i++) {
      const k = kelvin[THIRD[i]], hot = smooth((k - 400) / 260), catches = smooth((Math.max(k, around[THIRD[i]]) - 520) / 180);
      const flare = flares[THIRD[i]];
      for (let j = 0; j < AROUND; j++) {
        const c = i * AROUND + j;
        torched[c] = torched[c] < TRACE ? 0 : torched[c] * cooled;
        if (water[c] > 0) {
          const gone = Math.min(water[c], DT * (DRIES.water + DRIES.hot * hot + 3 * torched[c]));
          water[c] = water[c] - gone < TRACE ? 0 : water[c] - gone;
          boiled += gone * Math.max(hot, torched[c]);
          // Steam comes off the side in view. Vary the source with the bark so it does not sit in one place.
          const shows = this.facing[j] > 0 ? gone * hot * (1 + lattice(this.key, c, Math.round(20 * water[c]))) : 0;
          if (shows > most) { most = shows; source = c; }
        }
        if (!(fuel[c] > 0)) { fire[c] = 0; continue; }
        // Fire creeps over the fuel from cell to cell. Bare or wet bark stops it.
        const beside = Math.max(i ? fire[c - AROUND] : 0, i < ALONG - 1 ? fire[c + AROUND] : 0,
          fire[i * AROUND + (j + 1) % AROUND], fire[i * AROUND + (j + AROUND - 1) % AROUND]);
        const wet = smooth((water[c] - 0.04) / 0.16);
        fire[c] = Math.max(0, Math.min(1, fire[c] + DT * ((6 * catches + 26 * beside * beside + 8 * torched[c]) * (1 - fire[c]) * (1 - wet) - 20 * wet)));
        const burned = Math.min(fuel[c], DT * BURNS * fire[c] * (0.45 + fuel[c]));
        fuel[c] -= burned + DT * DRIES.fuel;
        if (fuel[c] < TRACE) fuel[c] = fire[c] = 0;
        if (burned > 0) {
          this.at(i, j, spot);
          flare.x += burned * spot.x;
          flare.y += burned * spot.y;
          flare.z += burned * spot.z;
          flare.amount += burned;
        }
      }
    }
    for (const f of flares) if (f.amount) { f.x /= f.amount; f.y /= f.amount; f.z /= f.amount; }
    if (source >= 0) {
      this.at(Math.floor(source / AROUND), source % AROUND, steam);
      steam.amount = boiled;
    }
  }

  private sum(): void {
    const { damp, coat, flash, water, fuel, fire, torched } = this;
    let any = 0;
    for (let t = 0; t < 3; t++) damp[t] = coat[t] = flash[t] = 0;
    for (let i = 0; i < ALONG; i++) {
      const t = THIRD[i];
      for (let c = i * AROUND; c < (i + 1) * AROUND; c++) {
        damp[t] += Math.min(1, water[c] / COVERS);
        const covered = Math.min(1, fuel[c] / COVERS);
        coat[t] += covered;
        flash[t] += covered * fire[c];
        any += water[c] + fuel[c] + torched[c];
      }
    }
    for (let t = 0; t < 3; t++) {
      const full = 1 / (ROUND * AROUND * ROWS[t]);
      damp[t] = Math.min(1, damp[t] * full);
      coat[t] = Math.min(1, coat[t] * full);
      flash[t] = Math.min(1, flash[t] * full);
    }
    this.any = any > 0;
  }

  /** The film on the part of the piece between two points of its grain. */
  part(from: number, to: number, grain: number): Film {
    const film = new Film(this.key, grain);
    for (let i = 0; i < ALONG; i++) {
      const source = Math.min(ALONG - 1, Math.floor((from + (i + 0.5) / ALONG * (to - from)) * ALONG));
      for (const name of ['water', 'fuel', 'fire', 'torched'] as const) {
        film[name].set(this[name].subarray(source * AROUND, (source + 1) * AROUND), i * AROUND);
      }
    }
    film.sum();
    return film;
  }

  save() {
    const digits = (film: Float32Array) => Array.from(film, x => Math.round(100 * x));
    return { water: digits(this.water), fuel: digits(this.fuel) };
  }

  restore({ water, fuel }: ReturnType<Film['save']>): void {
    this.water.set(water.map(x => x / 100));
    this.fuel.set(fuel.map(x => x / 100));
    this.sum();
  }

  /** For composite.wgsl: whose place this is, where the piece lies and its cells, a byte each for water, fuel, torch and fire. */
  pack(floats: Float32Array, bytes: Uint8Array, at: number): void {
    if (this.log) {
      floats.set(this.log.a, at);
      for (let k = 0; k < 6; k++) floats[at + 4 + k] = this.basis[3 + k];
    }
    floats[at + 3] = this.serial;
    for (let c = 0, b = 4 * (at + HEAD); c < CELLS; c++, b += 4) {
      bytes[b] = 127.5 * this.water[c];
      bytes[b + 1] = 127.5 * this.fuel[c];
      bytes[b + 2] = 255 * this.torched[c];
      bytes[b + 3] = 255 * this.fire[c];
    }
  }
}

const spot = { x: 0, y: 0, z: 0 };
const HEAD = 16;
/** A word for each fuel slot of the wood, then the films. */
const SLOTS = 256;
const WORDS = HEAD + CELLS;
/** The most pieces that hold liquid at once. The one that holds the least dries first. */
export const FILMS = 32;
export const FILM_WORDS = SLOTS + FILMS * WORDS;

/** Every film in the pile, and those of pieces that are fading from the picture. */
export class Films {
  readonly live = new Map<number, Film>();
  private readonly leaving: Film[] = [];
  readonly words = new Uint32Array(FILM_WORDS);
  private readonly floats = new Float32Array(this.words.buffer);
  private readonly bytes = new Uint8Array(this.words.buffer);

  private serial = 0;

  /** `lost` hears of a piece whose film gave its place to another. */
  constructor(private readonly key: Key, private readonly lost: (grain: number) => void) {}

  get(grain: number): Film | undefined { return this.live.get(grain); }

  private free(): number {
    const used = new Set([...this.live.values(), ...this.leaving].map(f => f.index));
    for (let i = 0; i < FILMS; i++) if (!used.has(i)) return i;
    if (this.leaving.length) return this.leaving.shift()!.index;
    const wet = (f: Film) => f.damp[0] + f.damp[1] + f.damp[2] + f.coat[0] + f.coat[1] + f.coat[2];
    const [grain, film] = [...this.live].reduce((a, b) => wet(b[1]) < wet(a[1]) ? b : a);
    this.live.delete(grain);
    this.lost(grain);
    return film.index;
  }

  on(grain: number): Film {
    let film = this.live.get(grain);
    if (!film) this.place(grain, film = new Film(this.key, grain));
    return film;
  }

  private place(grain: number, film: Film): void {
    film.index = this.free();
    film.serial = ++this.serial;
    this.live.set(grain, film);
  }

  split(parent: number, left: number, right: number, cut: number): void {
    const film = this.live.get(parent);
    if (!film) return;
    this.live.delete(parent);
    for (const [grain, from, to] of [[left, 0, cut], [right, cut, 1]]) {
      const part = film.part(from, to, grain);
      if (!part.empty) this.place(grain, part);
    }
  }

  /** Keep the film for the picture of a piece that fades, until another needs its place. */
  leave(grain: number): void {
    const film = this.live.get(grain);
    if (!film) return;
    this.live.delete(grain);
    this.leaving.push(film);
  }

  /** Once a step: let go of what dried and of pieces that have faded. */
  tidy(): void {
    for (const [grain, film] of this.live) if (film.empty) this.live.delete(grain);
    for (const film of this.leaving) film.gone++;
    while (this.leaving.length && this.leaving[0].gone > 60 * 12) this.leaving.shift();
  }

  get any(): boolean { return this.live.size + this.leaving.length > 0; }

  /** Pack for the GPU. Returns the words in use. */
  pack(slot: (grain: number) => number): number {
    const { words, floats, bytes } = this;
    words.fill(0, 0, SLOTS);
    let end = 0;
    const put = (film: Film) => {
      film.pack(floats, bytes, SLOTS + film.index * WORDS);
      end = Math.max(end, film.index + 1);
    };
    for (const [grain, film] of this.live) {
      words[slot(grain)] = film.index + 1;
      put(film);
    }
    for (const film of this.leaving) end = Math.max(end, film.index + 1);
    return SLOTS + end * WORDS;
  }
}
