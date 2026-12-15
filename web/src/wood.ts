import { BED_DEPTH, FLOOR } from './camera';
import { DT } from './grid';
import { gasPerMeter, PATCH_LIFE, STEADY } from './life';
import { STRIKE_SPEED } from './motion';
import { type Key, noise, placeSeed, Rng } from './rng';
import { FIRST_FRESH, grip, half, type Load, type Log, type Scene, smooth, type Strike } from './scene';
import { kilograms } from './solid';

// Air-exposed area per metre of bed. A 45 mm radius log holds eight minutes'
// gas at its initial flux. As the surface recedes, the remainder lasts longer.
const AREA = 0.5;
const STOCK = 0.001 * gasPerMeter(STEADY) * 480 / (AREA * 0.045 / 2);
// Drying a fresh face takes as much heat as raising the wood by this many kelvin.
const DRYING = 260;
const WARM = -Math.expm1(-DT / 3);
const COOL = -Math.expm1(-DT / 16);
// Gas flux at half response (m³/s per m²). A small flame can expose a hot face
// to its neighbours well before it brings the wood itself to full heat.
const FLAME_FLUX = 0.07;
const COVER_FLUX = 0.002;
const MIN_FEED_GAP = 38;
// Spread the trial drops over several steps to keep a collapsing pile from stalling a frame.
const DROPS = 4;
// Spent charcoal keeps three quarters of its radius. A ring is redrawn once it has lost STEP metres.
const KEEP = 0.5625;
const STEP = 0.002;
const IMPACT_TIME = 0.008;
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

function remainingMass(scene: Scene, fuel: Fuel): number {
  const [a, b, c] = fuel.parts;
  const full = a.capacity + b.capacity + c.capacity;
  const fill = (a.left + b.left + c.left) / full;
  // A whole log has its original taper. After a cut, only the fuel ledger preserves its volume.
  return scene.mass(fuel.dry, fill, fuel.dry.source === undefined ? undefined : full / STOCK);
}

function radius(l: Log, i: number): number {
  return l.girth[i] * (l.ra + (l.rb - l.ra) * i / 3);
}

function heating(base: number, flame: number): number {
  return base + flame * (760 - 0.67 * base);
}

class Section {
  readonly area: number;
  capacity: number;
  initial: number;
  left: number;
  kelvin: number;
  // Heat still needed to dry this section, in kg·K on the same round basis as capacity.
  moisture: number;
  x = 0;
  y = 0;
  z = 0;
  bed = 0;
  radius: number;
  volume = 0;
  exposure = 0;
  air = 1;
  share = 0;
  flame = 0;
  warm = 0;
  radiant = 0;
  base = 0;
  heat = 0;

  // The opening pile has already burned some of its dry capacity.
  get spent(): number {
    return 1 - this.left / this.capacity;
  }

  constructor(log: Log, readonly owner: number, i: number, stock: number, kelvin: number) {
    const a = radius(log, i), b = radius(log, i + 1);
    const length = Math.hypot(log.b[0] - log.a[0], log.b[1] - log.a[1], log.b[2] - log.a[2]) / 3;
    this.radius = 0.5 * (a + b);
    this.area = Math.PI * (a + b) * Math.hypot(length, a - b);
    this.capacity = STOCK * Math.PI * length * (a * a + a * b + b * b) / 3;
    this.left = this.initial = stock * this.capacity;
    this.kelvin = kelvin;
    this.moisture = stock === 1 ? DRYING * sectionMass(this) : 0;
  }
}

function sectionMass(s: Section): number {
  return kilograms(s.capacity / STOCK, s.left / s.capacity);
}

// Each third carries its share of the weight uniformly. At a boundary only the change
// in weight per unit length contributes a new bending moment about the cut.
function overhang(u: number, a: number, b: number, c: number): number {
  return 1.5 * (a * u * u + (b - a) * Math.max(0, u - 1 / 3) ** 2 + (c - b) * Math.max(0, u - 2 / 3) ** 2);
}

function fracture({ dry, parts }: Fuel, load: Load | Strike) {
  const log = 'log' in load ? load.log : dry;
  const span = Math.hypot(log.b[0] - log.a[0], log.b[2] - log.a[2]);
  const length = Math.hypot(span, log.b[1] - log.a[1]);
  const min = Math.max(CHUNK, CHUNK_RADII * Math.max(...log.girth.map((_, j) => radius(log, j))));
  const edge = Math.ceil(SAMPLES * min / length);
  let ratio = 1, cut = 0;
  if (edge > SAMPLES / 2) return { ratio, cut };
  const fill = parts.map(s => s.left / (0.6 * s.initial + 0.4 * s.capacity));
  const contacts = 'contacts' in load ? load.contacts : load.supports ?? [];
  const supports = contacts.filter(c => c.force > 0);
  const supported = supports.reduce((n, c) => n + c.force, 0);
  const reaction = Math.max(supported, contacts.reduce((n, c) => n - Math.min(0, c.force), 0));
  const bed = supports.every(s => s.other === undefined) ? BED : 1;
  const [first, middle, last] = parts.map(sectionMass);
  const weight = 9.81 * load.mass / (first + middle + last);
  for (let k = edge; k <= SAMPLES - edge; k++) {
    const u = k / SAMPLES;
    const ring = Math.floor(3 * u), a = radius(dry, ring), b = radius(dry, ring + 1);
    const r = a + (b - a) * (3 * u - ring);
    const t = Math.min(2, Math.max(0, 3 * u - 0.5)), i = Math.min(1, Math.floor(t));
    const f = fill[i] + (t - i) * (fill[i + 1] - fill[i]);
    const strength = Math.PI * r ** 3 / 4 * (SOUND * f ** 3 + BRITTLE);
    let moment: number;
    if ('contacts' in load) {
      let left = -weight * overhang(u, first, middle, last);
      let right = -weight * overhang(1 - u, last, middle, first), bearing = 0;
      for (const { u: at, force } of load.contacts) {
        if (at < u) left += force * (u - at);
        else right += force * (at - u);
        if (force > 0) bearing += force * Math.min(1, Math.max(0, (u - at) * SAMPLES + 0.5));
      }
      // Only vertical forces are recorded. Share the missing torque between bearings by load.
      moment = bed * span * Math.abs(left + (right - left) * bearing / supported);
    } else {
      const bend = (at: number) => Math.max(0, u - at) - u * u * (0.5 + (at - 0.5) * (2 * u - 3));
      // A transmitted blow is spread over the rider's contacts.
      let m = load.u === undefined ? 0 : bend(load.u);
      for (const c of load.u === undefined ? contacts : supports) m -= bend(c.u) * c.force / reaction;
      const arm = Math.abs(m) * length;
      moment = arm * load.mass * load.speed / IMPACT_TIME * (1 - f);
    }
    if (moment > ratio * strength) { ratio = moment / strength; cut = u; }
  }
  return { ratio, cut };
}

export class Wood {
  autoFeed = true;
  bedHeat?: (x: number, z: number) => number;
  private readonly logs = new Map<number, Fuel>();
  private readonly active: Section[] = [];
  private readonly pairs: { a: Section; b: Section; path: number; toA: number; toB: number }[] = [];
  private preview?: number;
  private wanted = 0;
  private nextFeed = 0;
  private pending?: { scene: Scene; work: Generator<void, Scene> };
  /** Gas-equivalent stock locked in the coals, no longer volatile. */
  coals = 0;
  // Kelvin, m³/s, a fresh zero for the GPU's vent weights, and fraction consumed.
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
      // The ledger uses round volumes. All thirds lose the same fraction to the axe.
      if (!parts[0].volume) {
        const ratio = scene.mass(log, 1, 1) / kilograms(1, 1);
        for (const s of parts) {
          s.volume = ratio * s.capacity / STOCK;
          // A 40 mm radius round has a ten-second time constant. Thin and split faces warm faster.
          s.warm = -Math.expm1(-DT * 0.02 * s.area / (10 * s.volume));
        }
      }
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
    for (const s of sorted) {
      this.data[4 * s.owner] = s.kelvin;
      this.data[4 * s.owner + 3] = s.spent;
      s.exposure = 0;
      s.air = 1;
    }
    this.pairs.length = 0;
    const weight = (gap: number, along: boolean, up: boolean) =>
      0.82 * Math.max(along ? 0.78 : 0, Math.exp(-gap / (up ? 0.095 : 0.045)));
    for (let i = 0; i < sorted.length; i++) {
      const a = sorted[i];
      for (let j = i + 1; j < sorted.length && sorted[j].x <= a.x + reach; j++) {
        const b = sorted[j];
        const d = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
        const same = Math.floor((a.owner - 1) / 3) === Math.floor((b.owner - 1) / 3);
        const along = same && Math.abs(a.owner - b.owner) === 1;
        const gap = Math.max(0, d - (a.radius + b.radius));
        if (gap >= 0.14 && !along) continue;
        // One symmetric path in both directions. Along the grain only adjacent thirds touch.
        const r = Math.min(a.radius, b.radius);
        const path = same && !along ? 0 : Math.min(1, r * r / (d * d));
        // A neighbour screens about r²/(4d²) of the air around a face.
        if (!same) {
          a.air *= 1 - path / 4;
          b.air *= 1 - path / 4;
        }
        a.exposure += path;
        b.exposure += path;
        this.pairs.push({ a, b, path,
          toA: weight(gap, along, a.y > b.y + 0.04), toB: weight(gap, along, b.y > a.y + 0.04) });
      }
      a.exposure = Math.max(1, a.exposure);
    }
  }

  /** Divide each tapered third by volume. Only a section crossing an old boundary mixes heat. */
  private split(parent: Fuel, left: Log, right: Log, cut: number, seconds: number): Fuel {
    const a = this.add(half(parent.dry, false, left.grain, cut), parent.share * cut);
    const b = this.add(half(parent.dry, true, right.grain, cut), parent.share - a.share);
    a.settled = b.settled = seconds + SETTLE;
    const parts = [...a.parts, ...b.parts];
    for (const p of parts) p.initial = p.capacity = p.left = p.kelvin = p.moisture = 0;
    parent.parts.forEach((s, i) => {
      const lo = radius(parent.dry, i), hi = radius(parent.dry, i + 1);
      const heat = sectionMass(s) * s.kelvin;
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
        p.kelvin += f * heat;
        p.moisture += f * s.moisture;
        prior = volume;
      });
    });
    for (const p of parts) p.kelvin /= sectionMass(p);
    left.thirds = a.parts.map(sectionMass);
    right.thirds = b.parts.map(sectionMass);
    this.logs.delete(parent.dry.grain);
    return a;
  }

  /** Once a simulated second, between gestures. Let each change settle before the next. `spent` hears of a piece burned out, before it goes. */
  tend(scene: Scene, seconds: number, spent?: (grain: number) => void): Scene {
    if (this.pending) return scene;
    let live = 0;
    let worn: { index: number; loss: number } | undefined;
    for (const [i, log] of scene.logs.entries()) {
      const fuel = this.logs.get(log.grain)!;
      const { parts } = fuel;
      const left = parts.reduce((sum, s) => sum + s.left, 0);
      const capacity = parts.reduce((sum, s) => sum + s.capacity, 0);
      if (left < 0.04 * capacity) {
        const next = scene.remove(log.grain);
        spent?.(log.grain);
        this.coals += parts.reduce((sum, s) => sum + s.left, 0);
        // In a cleared view, let layout count this loss against the wood still wanted.
        if (!scene.clearedCrop) this.logs.delete(log.grain);
        return next;
      }
      live += fuel.share * Math.min(1, left / (0.25 * capacity));
      const loss = Math.max(...this.girth(log, fuel).map((g, j) => (log.girth[j] - g) * (log.ra + (log.rb - log.ra) * j / 3)));
      if (loss >= STEP && loss > (worn?.loss ?? 0)) worn = { index: i, loss };
    }
    // The worst overload snaps first. Otherwise redraw the most worn piece.
    let worst = 1, index = worn?.index, cut = 0;
    for (const [i, load] of scene.loads().entries()) {
      const fuel = this.logs.get(load.log.grain)!;
      if (seconds < fuel.settled || !load.contacts.some(c => c.force > 0)) continue;
      const fault = fracture(fuel, load);
      if (fault.ratio > worst) { worst = fault.ratio; index = i; cut = fault.cut; }
    }
    if (index !== undefined) return this.erode(scene, index, cut, seconds);
    if (!this.autoFeed || seconds < this.nextFeed || scene.clearedCrop || this.wanted - live < 0.65) return scene;
    this.pending = { scene, work: this.feed(scene, seconds) };
    return this.proceed(scene, false, seconds);
  }

  private erode(scene: Scene, i: number, cut: number, seconds: number): Scene {
    const log = scene.logs[i], fuel = this.logs.get(log.grain)!;
    return scene.erode({ ...log, mass: remainingMass(scene, fuel), girth: this.girth(log, fuel),
      thirds: fuel.parts.map(sectionMass) }, cut,
      (l, r) => remainingMass(scene, this.split(fuel, l, r, cut, seconds)));
  }

  /** Drags are provisional. A cancelled gesture takes its strikes with it. */
  proceed(scene: Scene, moving: boolean, seconds = 0, holding = false, exits?: readonly number[]): Scene {
    if (!this.autoFeed || moving || holding || this.pending?.scene !== scene) this.pending = undefined;
    if (scene.strikes.length) {
      for (const hit of scene.strikes) {
        const fuel = this.logs.get(hit.grain);
        if (!fuel || hit.speed < STRIKE_SPEED || seconds < fuel.settled) continue;
        const fault = fracture(fuel, hit);
        if (fault.ratio > (scene.crack?.ratio ?? 1)) scene.crack = { grain: hit.grain, ...fault };
      }
      scene.strikes.length = 0;
    }
    if (!holding && scene.crack) {
      const { grain, cut } = scene.crack;
      scene.crack = undefined;
      const i = scene.logs.findIndex(l => l.grain === grain);
      if (i >= 0 && !exits?.includes(grain)) return this.erode(scene, i, cut, seconds);
    }
    if (!this.pending) return scene;
    for (let i = 0; i < DROPS; i++) {
      const next = this.pending.work.next();
      if (next.done) {
        this.pending = undefined;
        return next.value;
      }
    }
    return scene;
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
      yield;
      const pile = scene.place(held, 'tender');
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
      // Ease out of full flux into a charcoal tail proportional to the last volatile stock.
      const fuel = Math.min(1, s.left / (0.4 * s.capacity));
      const active = s.moisture ? 0 : smooth((s.kelvin - 570) / 260) * fuel * (2 - fuel);
      const area = s.area * Math.sqrt(0.1 + 0.9 * s.left / s.initial);
      const burning = Math.max(lit, smooth((s.kelvin - 600) / 170) * caught);
      const rate = supply * s.air * area / AREA * burning * active * Math.exp(0.85 * patch - 0.08);
      const debit = Math.min(s.left, rate * DT);
      s.left -= debit;
      total += debit / DT;
      this.data[4 * s.owner + 1] = debit / DT;
      this.data[4 * s.owner + 3] = s.spent;
      const bed = this.bedHeat?.(s.x, s.z) ?? 1;
      s.base = 850 * lit * s.bed * bed * (1 - 0.6 * (1 - bed) * smooth((2 * s.volume / s.area - 0.015) / 0.012));
      s.flame = debit / (debit + DT * FLAME_FLUX * area);
      // Only local sources sustain radiation. A receding fire covers less of the original face.
      const cover = debit / (debit + DT * COVER_FLUX * s.area);
      s.radiant = Math.min(s.kelvin - 300, heating(s.base, cover));
      s.heat = 0;
      // All exchanges combined can use at most one cooling step of this section.
      s.share = kilograms(s.volume, s.left / s.capacity) / s.exposure;
    }
    // Exchange stored heat once per pair. Flames and externally heated faces also supply heat.
    for (const { a, b, path, toA, toB } of this.pairs) {
      const heat = path * Math.min(a.share, b.share) * (b.kelvin - a.kelvin);
      a.heat += heat;
      b.heat -= heat;
      a.base = Math.max(a.base, toA * b.radiant);
      b.base = Math.max(b.base, toB * a.radiant);
    }
    for (const s of this.active) {
      const target = 300 + heating(s.base, s.flame);
      const warm = Math.max(s.warm, WARM * s.flame);
      const rate = target > s.kelvin ? warm : COOL;
      let next = s.kelvin + (target - s.kelvin) * rate + COOL * s.heat / (s.share * s.exposure);
      // Only heat above boiling can drive off moisture. Cooling cannot put it back.
      if (s.moisture > 0 && next > 373) {
        const mass = sectionMass(s);
        const used = Math.min(s.moisture, (next - 373) * mass);
        s.moisture -= used;
        next -= used / mass;
      }
      this.data[4 * s.owner] = next;
      s.kelvin = this.data[4 * s.owner];
    }
    return total;
  }
}
