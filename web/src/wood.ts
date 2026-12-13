import { BED_DEPTH, FLOOR } from './camera';
import { DT } from './grid';
import { gasPerMeter, PATCH_LIFE } from './life';
import { type Key, noise, placeSeed, Rng } from './rng';
import { FIRST_FRESH, grip, half, type Log, type Scene, search, smooth } from './scene';

// Reference area per metre of bed. A 45 mm radius split holds 40 minutes'
// gas at its initial flux. As the surface recedes, the remainder lasts longer.
const AREA = 0.56;
const STOCK = 0.001 * gasPerMeter(0.6) * 2400 / (AREA * 0.045 / 2);
const WARM = -Math.expm1(-DT / 3);
const COOL = -Math.expm1(-DT / 16);
const MIN_FEED_GAP = 38;
// Spread the trial drops over several steps to keep a collapsing pile from stalling a frame.
const DROPS = 4;
// Spent charcoal keeps three quarters of its radius. A ring is redrawn once it has lost STEP metres.
const KEEP = 0.5625;
const STEP = 0.002;
// Weight: dry wood at 500 kg/m³; the char left by spent stock weighs 30% of it.
const WEIGHT = 500 * 9.81 * Math.PI;
const CHAR = 0.3;
// Effective bending strength in pascals of sound wood and of fissured charcoal. The sound
// core shrinks and checks as it burns, so its share falls with the cube of the stock left.
const SOUND = 134e3;
const BRITTLE = 300;
// The bed under a piece lying on it takes most of the weight between its two highest points.
const BED = 0.35;
// Neither fragment may be shorter than this, nor than this many of its radii.
const CHUNK = 0.07;
const CHUNK_RADII = 2.5;
const SAMPLES = 24;
// A fragment beds in for this many seconds before it can snap again, so a log does not fall apart at once.
const SETTLE = 15;
export type Fuel = { dry: Log; parts: Section[]; share: number; settled: number };

function radius(l: Log, i: number): number {
  return l.girth[i] * (l.ra + (l.rb - l.ra) * i / 3);
}

class Section {
  readonly area: number;
  capacity: number;
  initial: number;
  left: number;
  kelvin: number;
  x = 0;
  y = 0;
  z = 0;
  bed = 0;
  radius: number;
  readonly near: { other: Section; weight: number }[] = [];

  // The first percent of stock lost blackens roughly half the skin.
  // Capacity includes what the opening pile has already burned.
  get dose(): number {
    const spent = this.capacity - this.left;
    return spent / (spent + 0.01 * this.capacity);
  }

  constructor(log: Log, readonly owner: number, i: number, stock: number, kelvin: number) {
    const a = radius(log, i), b = radius(log, i + 1);
    const length = Math.hypot(log.b[0] - log.a[0], log.b[1] - log.a[1], log.b[2] - log.a[2]) / 3;
    this.radius = 0.5 * (a + b);
    this.area = Math.PI * (a + b) * Math.hypot(length, a - b);
    this.capacity = STOCK * Math.PI * length * (a * a + a * b + b * b) / 3;
    this.left = this.initial = stock * this.capacity;
    this.kelvin = kelvin;
  }
}

export class Wood {
  private readonly logs = new Map<number, Fuel>();
  private readonly active: Section[] = [];
  private preview?: number;
  private wanted = 0;
  private nextFeed = 0;
  private pending?: { scene: Scene; work: Generator<void, Scene> };
  /** Gas-equivalent stock locked in the coals, no longer volatile. */
  coals = 0;
  // Kelvin, m³/s, a fresh zero for the GPU's vent weights, and cumulative scorch.
  data = new Float32Array(4);

  constructor(private readonly patches: Key) {}

  private add(dry: Log, share = 1, stock = 1, kelvin = 300): Fuel {
    let first = 1;
    const used = new Set<number>();
    for (const l of this.logs.values()) used.add(l.parts[0].owner);
    while (used.has(first)) first += 3;
    const parts = [0, 1, 2].map(i => new Section(dry, first + i, i, stock, kelvin));
    const fuel = { dry, parts, share, settled: 0 };
    this.logs.set(dry.grain, fuel);
    return fuel;
  }

  // Burn-back replaces the dry span. The fuel survives until a split or removal.
  material(grain: number): Fuel {
    return this.logs.get(grain)!;
  }

  slot(grain: number): number {
    return (this.logs.get(grain)!.parts[0].owner - 1) / 3;
  }

  /** A piece's fuel slot and its three sections' rows of `data`, while it is still in the ledger. */
  remnant(grain: number): { slot: number; state: Float32Array } | undefined {
    const fuel = this.logs.get(grain);
    if (!fuel) return;
    const at = 4 * fuel.parts[0].owner;
    return { slot: this.slot(grain), state: this.data.slice(at, at + 12) };
  }

  /** A cancelled addition can reuse the same grain before another step runs. */
  release(scene: Scene): void {
    if (this.preview === undefined) return;
    if (scene.logs.some(l => l.grain === this.preview)) this.wanted++;
    else this.logs.delete(this.preview);
    this.preview = undefined;
  }

  layout(scene: Scene, holding = false, seconds = 0): void {
    this.active.length = 0;
    // Natural entries and retirements already changed the ledger in tend.
    const live = new Set(scene.logs.map(l => l.grain));
    for (const [grain, fuel] of this.logs) if (!holding && !live.has(grain)) {
      this.logs.delete(grain);
      this.wanted = live.size ? Math.max(1, this.wanted - fuel.share) : 0;
      // Give a deliberate removal the same breathing room as a fresh split.
      this.nextFeed = Math.max(this.nextFeed, seconds + MIN_FEED_GAP);
    }
    for (const log of scene.logs) {
      let fuel = this.logs.get(log.grain);
      const opening = !fuel && seconds === 0 && log.grain < FIRST_FRESH;
      if (!fuel) {
        // Widening reveals more of the original pile, already partly spent.
        fuel = log.grain < FIRST_FRESH
          ? this.add(log, 1, new Rng(placeSeed(scene.key, log.grain, 7)).uniform(0.32, 0.92), 730)
          : this.add(log);
        if (holding && scene.isFresh(log)) this.preview = log.grain;
        else this.wanted++;
      }
      const { parts } = fuel;
      parts.forEach((s, i) => {
        s.radius = (radius(log, i) + radius(log, i + 1)) / 2;
        const u = (i + 0.5) / 3;
        s.x = log.a[0] + u * (log.b[0] - log.a[0]);
        s.y = log.a[1] + u * (log.b[1] - log.a[1]);
        s.z = log.a[2] + u * (log.b[2] - log.a[2]);
        const bed = scene.bedBase(s.x, s.z);
        s.bed = smooth((bed - FLOOR) / (0.5 * BED_DEPTH)) * Math.exp(-Math.max(0, s.y - s.radius - bed) / 0.055);
        if (opening) s.kelvin += 270 * s.bed;
        this.active.push(s);
      });
    }
    const size = 4 * (1 + Math.max(0, ...this.active.map(s => s.owner)));
    if (this.data.length < size) this.data = new Float32Array(size);
    else this.data.fill(0);
    // Only the nearby pile can heat a section, even in a panoramic view.
    const sorted = this.active.slice().sort((a, b) => a.x - b.x);
    const reach = Math.max(0.14 + 2 * Math.max(0, ...sorted.map(s => s.radius)),
      ...scene.logs.map(l => Math.abs(l.a[0] - l.b[0]) / 3 + 1e-6));
    let start = 0;
    for (const s of sorted) {
      this.data[4 * s.owner] = s.kelvin;
      this.data[4 * s.owner + 3] = s.dose;
      s.near.length = 0;
      while (sorted[start].x < s.x - reach) start++;
      for (let i = start; i < sorted.length && sorted[i].x <= s.x + reach; i++) {
        const other = sorted[i];
        if (s === other) continue;
        const gap = Math.hypot(s.x - other.x, s.y - other.y, s.z - other.z) - s.radius - other.radius;
        const along = Math.floor((s.owner - 1) / 3) === Math.floor((other.owner - 1) / 3) && Math.abs(s.owner - other.owner) === 1;
        if (gap < 0.14 || along) {
          const scale = s.y > other.y + 0.04 ? 0.095 : 0.045;
          s.near.push({ other, weight: Math.max(along ? 0.78 : 0, Math.exp(-Math.max(0, gap) / scale)) });
        }
      }
    }
  }

  /** Divide each tapered third by volume. Only a section crossing an old boundary mixes heat. */
  private split(parent: Fuel, left: number, right: number, cut: number): void {
    const a = this.add(half(parent.dry, false, left, cut), parent.share * cut);
    const b = this.add(half(parent.dry, true, right, cut), parent.share - a.share);
    const parts = [...a.parts, ...b.parts];
    for (const p of parts) p.initial = p.capacity = p.left = p.kelvin = 0;
    parent.parts.forEach((s, i) => {
      const lo = radius(parent.dry, i), hi = radius(parent.dry, i + 1);
      let prior = 0;
      parts.forEach((p, j) => {
        const end = j < 3 ? (j + 1) * cut : 3 - (5 - j) * (1 - cut);
        const u = Math.max(0, Math.min(1, end - i));
        const r = lo + u * (hi - lo);
        const volume = u * (lo * lo + lo * r + r * r) / (lo * lo + lo * hi + hi * hi);
        const f = volume - prior;
        p.capacity += f * s.capacity;
        p.initial += f * s.initial;
        p.left += f * s.left;
        p.kelvin += f * s.capacity * s.kelvin;
        prior = volume;
      });
    });
    for (const p of parts) p.kelvin /= p.capacity;
    this.logs.delete(parent.dry.grain);
  }

  /** The settled piece most overloaded by its own weight and what rests on it, and where it snaps. Loads pass down the pile. */
  private weakest(scene: Scene, seconds: number): { index: number; ratio: number; cut: number } | undefined {
    const pile = scene.bearing();
    const index = new Map(pile.map((p, i) => [p.log.grain, i]));
    const loads: { h: number; f: number }[][] = pile.map(() => []);
    let weakest: { index: number; ratio: number; cut: number } | undefined;
    for (let i = pile.length - 1; i >= 0; i--) {
      const { log, start, end, cos, holds } = pile[i];
      if (holds.length < 2 || holds[1].h - holds[0].h < 0.01) continue;
      const fuel = this.logs.get(log.grain)!;
      const fill = fuel.parts.map(s => s.left / s.initial);
      // Stock is known per third, girth per ring at each third of the length.
      const lerp = (t: number, last: number, f: (j: number) => number) => {
        const j = Math.min(Math.floor(t), last - 1);
        return f(j) + (t - j) * (f(j + 1) - f(j));
      };
      const sound = (u: number) => lerp(Math.min(2, Math.max(0, 3 * u - 0.5)), 2, j => fill[j]);
      const r = (u: number) => lerp(3 * u, 3, j => radius(fuel.dry, j));
      const forces = loads[i];
      const length = end - start;
      for (let k = 0; k < SAMPLES; k++) {
        const u = (k + 0.5) / SAMPLES;
        forces.push({ h: (start + u * length) * cos, f: WEIGHT * r(u) ** 2 * (CHAR + (1 - CHAR) * sound(u)) * length / SAMPLES });
      }
      const [a, b] = holds;
      const total = forces.reduce((sum, x) => sum + x.f, 0);
      const moment = forces.reduce((sum, x) => sum + x.f * x.h, 0);
      // A bearing cannot pull: a load outside both rests on one.
      const right = Math.min(total, Math.max(0, (moment - total * a.h) / (b.h - a.h))), left = total - right;
      for (const [hold, f] of [[a, left], [b, right]] as const) {
        const j = hold.base === undefined ? undefined : index.get(hold.base);
        if (j !== undefined && j < i) loads[j].push({ h: hold.at! * pile[j].cos, f });
      }
      if (seconds < fuel.settled) continue;
      forces.push({ h: a.h, f: -left }, { h: b.h, f: -right });
      const bed = a.base === undefined && b.base === undefined ? BED : 1;
      const min = Math.max(CHUNK, CHUNK_RADII * Math.max(...fuel.dry.girth.map((_, j) => radius(fuel.dry, j))));
      const edge = Math.ceil(SAMPLES * min / length);
      let best = { ratio: 0, cut: 0 };
      for (let k = edge; k <= SAMPLES - edge; k++) {
        const u = k / SAMPLES;
        const h = (start + u * length) * cos;
        // On a single bearing each arm bends under the loads between the cut and its own free end.
        const fromRight = left === 0 && h >= b.h || right === 0 && h > a.h;
        let m = 0;
        for (const x of forces) if (fromRight ? x.h > h : x.h < h) m += x.f * (h - x.h);
        const f = sound(u);
        const strength = Math.PI * r(u) ** 3 / 4 * (SOUND * f ** 3 + BRITTLE);
        const ratio = bed * Math.abs(m) / strength;
        if (ratio > best.ratio) best = { ratio, cut: u };
      }
      // Going down the pile, ties go to the lower piece.
      if (best.ratio > 1 && best.ratio >= (weakest?.ratio ?? 0)) weakest = { index: i, ...best };
    }
    return weakest;
  }

  /** Once a simulated second, between gestures. Let each change settle before the next. `spent` hears of a piece burned out, before it goes. */
  tend(scene: Scene, seconds: number, spent?: (grain: number) => void): Scene {
    if (this.pending) return scene;
    this.pending = { scene, work: this.tending(scene, seconds, spent) };
    return this.proceed(scene, false);
  }

  // Keep burning the old pile while its replacement settles. Commit only the stock left then.
  private *tending(scene: Scene, seconds: number, spent?: (grain: number) => void): Generator<void, Scene> {
    let live = 0;
    let worn: { index: number; loss: number } | undefined;
    for (const [i, log] of scene.logs.entries()) {
      const fuel = this.logs.get(log.grain)!;
      const { parts } = fuel;
      const left = parts.reduce((sum, s) => sum + s.left, 0);
      const capacity = parts.reduce((sum, s) => sum + s.capacity, 0);
      if (left < 0.04 * capacity) {
        const next = yield* scene.removing(log.grain);
        spent?.(log.grain);
        this.coals += parts.reduce((sum, s) => sum + s.left, 0);
        this.logs.delete(log.grain);
        return next;
      }
      live += fuel.share * Math.min(1, left / (0.25 * capacity));
      const loss = Math.max(...this.girth(log, fuel).map((g, j) => (log.girth[j] - g) * (log.ra + (log.rb - log.ra) * j / 3)));
      if (loss >= STEP && loss > (worn?.loss ?? 0)) worn = { index: i, loss };
    }
    // The worst overload snaps first. Otherwise redraw the most worn piece.
    const weakest = this.weakest(scene, seconds);
    const i = weakest?.index ?? worn?.index;
    if (i !== undefined) {
      const log = scene.logs[i], fuel = this.logs.get(log.grain)!, cut = weakest?.cut ?? 0;
      const next = yield* scene.erode({ ...log, girth: this.girth(log, fuel) }, cut);
      if (next.logs.length > scene.logs.length) {
        const [l, r] = next.logs.slice(i, i + 2);
        this.split(fuel, Math.min(l.grain, r.grain), Math.max(l.grain, r.grain), cut);
        this.logs.get(l.grain)!.settled = this.logs.get(r.grain)!.settled = seconds + SETTLE;
      }
      return next;
    }
    if (seconds < this.nextFeed || this.wanted - live < 0.65) return scene;
    return yield* this.feed(scene, seconds);
  }

  /** Each step, a few more trials of the pending change. A pile that changed, moved or is held calls it off. */
  proceed(scene: Scene, touched: boolean): Scene {
    if (!this.pending) return scene;
    const next = touched || this.pending.scene !== scene ? scene : search(this.pending.work, DROPS);
    if (next) this.pending = undefined;
    return next ?? scene;
  }

  private girth(log: Log, { dry, parts }: Fuel): Log['girth'] {
    const [a, b, c] = parts.map(s => s.left / s.initial);
    const fill = [a, (a + b) / 2, (b + c) / 2, c];
    return log.girth.map((g, j) => Math.min(g, dry.girth[j] * Math.sqrt(KEEP + (1 - KEEP) * fill[j]))) as Log['girth'];
  }

  private *feed(scene: Scene, seconds: number): Generator<void, Scene> {
    const log = scene.fresh('tender');
    if (!log) return scene;
    const rng = new Rng(placeSeed(scene.key, log.grain, seconds));
    // Keep the whole pile spread out, but replace a dying fire over the live coals.
    const reach = scene.reach(scene.spread);
    const stocked = this.active.some(s => Math.abs(s.x) < reach && s.kelvin > 570 && s.left >= 0.25 * s.capacity);
    const side = Math.max(0, (stocked ? scene.bedHalf : reach) - 0.14);
    let lowest = Infinity, best: Scene | undefined;
    for (let i = 0; i < 5; i++) {
      const held = grip(log, 0.5, [rng.uniform(-side, side), 0.18, rng.uniform(-0.055, 0.055)], rng.uniform(-0.4, 0.4));
      const pile = yield* scene.placing(held, 'tender');
      if (!pile) continue;
      const height = pile.tenderHeight();
      if (height < lowest) { lowest = height; best = pile; }
    }
    this.nextFeed = seconds + rng.uniform(MIN_FEED_GAP, 105);
    if (!best) return scene;
    this.add(best.logs.at(-1)!);
    return best;
  }

  step(t: number, reach: number, supply: number, wander: number): number {
    let total = 0;
    // Reach controls the kindling bed. A hot end can keep burning beyond it.
    const caught = smooth(t / 5);
    for (const s of this.active) {
      const lit = smooth((reach - Math.abs(s.x)) / 0.08);
      const patch = noise(this.patches, (s.x + 0.55 * s.y + wander) / 0.16, t / PATCH_LIFE + s.z / 0.14);
      const active = smooth((s.kelvin - 570) / 260) * (0.15 + 0.85 * smooth(s.left / (0.15 * s.capacity)));
      const area = s.area * Math.sqrt(0.1 + 0.9 * s.left / s.initial);
      const burning = Math.max(lit, smooth((s.kelvin - 600) / 170) * caught);
      const rate = supply * area / AREA * burning * active * Math.exp(0.85 * patch - 0.08);
      const debit = Math.min(s.left, rate * DT);
      s.left -= debit;
      total += debit / DT;
      let nearby = 0;
      for (const { other, weight } of s.near) nearby = Math.max(nearby, weight * (other.kelvin - 300));
      const base = Math.max(850 * lit * s.bed, 0.82 * nearby);
      const flame = debit / (debit + DT * 0.07 * area);
      const target = 300 + base + flame * (760 - 0.67 * base);
      this.data[4 * s.owner] = s.kelvin + (target - s.kelvin) * (target > s.kelvin ? WARM : COOL);
      this.data[4 * s.owner + 1] = debit / DT;
      this.data[4 * s.owner + 3] = s.dose;
    }
    // Every neighbour saw the same instant, including when scene order changed.
    for (const s of this.active) s.kelvin = this.data[4 * s.owner];
    return total;
  }
}
