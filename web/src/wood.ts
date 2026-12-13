import { BED_DEPTH, FLOOR } from './camera';
import { DT } from './grid';
import { gasPerMeter, PATCH_LIFE } from './life';
import { type Key, noise, placeSeed, Rng } from './rng';
import { FIRST_FRESH, grip, half, type Log, type Scene, smooth, span } from './scene';

// Reference area per metre of bed. A 45 mm radius split holds 40 minutes'
// gas at its initial flux. As the surface recedes, the remainder lasts longer.
const AREA = 0.56;
const STOCK = 0.001 * gasPerMeter(0.6) * 2400 / (AREA * 0.045 / 2);
const WARM = -Math.expm1(-DT / 3);
const COOL = -Math.expm1(-DT / 16);
const MIN_FEED_GAP = 38;
type Fuel = { dry: Log; parts: Section[]; share: number };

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
    const fuel = { dry, parts, share };
    this.logs.set(dry.grain, fuel);
    return fuel;
  }

  slot(grain: number): number {
    return (this.logs.get(grain)!.parts[0].owner - 1) / 3;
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
        if (scene.isFresh(log)) this.preview = log.grain;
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

  /** Let each change settle before the next. */
  tend(scene: Scene, seconds: number): Scene {
    let live = 0, most = 1;
    let wear: (() => Scene) | undefined;
    for (const [i, log] of scene.logs.entries()) {
      const fuel = this.logs.get(log.grain)!;
      const { dry, parts } = fuel;
      const left = parts.reduce((sum, s) => sum + s.left, 0);
      const capacity = parts.reduce((sum, s) => sum + s.capacity, 0);
      if (left < 0.04 * capacity) {
        this.coals += left;
        this.logs.delete(log.grain);
        return scene.remove(log.grain);
      }
      live += fuel.share * Math.min(1, left / (0.25 * capacity));
      const [a, b, c] = parts.map(s => s.left / s.initial);
      const fill = [a, (a + b) / 2, (b + c) / 2, c];
      // The last of the stock burns back from the ends and leaves a coal, not a wire.
      const ebb = (left / capacity - 0.04) / 0.025;
      const crust = 0.55 + 0.45 * smooth(ebb);
      const girth = log.girth.map((g, j) => Math.min(g, dry.girth[j] * crust * Math.sqrt(0.1 + 0.9 * fill[j]))) as Log['girth'];
      const size = (j: number) => log.ra + (log.rb - log.ra) * j / 3;
      const length = Math.hypot(log.b[0] - log.a[0], log.b[1] - log.a[1], log.b[2] - log.a[2]);
      const spare = length - 2 * Math.max(...girth.map((g, j) => g * size(j))) * (1.4 + 4 * ebb);
      // Refit only when a ring has lost at least 3.5 mm or the length 12 mm.
      // The piece that is furthest behind goes first.
      const due = Math.max(spare / 0.012, ...girth.map((g, j) => (log.girth[j] - g) * size(j) / 0.0035));
      if (due < most) continue;
      most = due;
      wear = () => {
        // Bending stiffness varies with the fourth power of the sound radius.
        const stiffness = (j: number) => (fill[j] * radius(dry, j) ** 2) ** 2;
        // The weaker end burns back faster. Two spent ends share it.
        const burnt = spare < 0.012 ? 0 : Math.min(spare, 0.025) / length;
        const head = stiffness(0), tail = stiffness(3);
        const from = head + tail ? burnt * tail / (head + tail) : burnt / 2, to = 1 - burnt + from;
        // Bias the break toward the weaker ring, clear of either bevel.
        const first = stiffness(1), last = stiffness(2);
        const edge = 0.095 / (length * (to - from));
        const cut = edge <= 0.5 && fill[first < last ? 1 : 2] < 0.22
          ? Math.max(edge, Math.min(1 - edge, (1 + first / (first + last)) / 3)) : 0;
        const next = scene.erode({ ...log, girth }, cut, from, to);
        if (burnt && next !== scene) fuel.dry = span(dry, from, to);
        if (next.logs.length > scene.logs.length) {
          const [l, r] = next.logs.slice(i, i + 2);
          this.split(fuel, Math.min(l.grain, r.grain), Math.max(l.grain, r.grain), cut);
        }
        return next;
      };
    }
    // Fresh wood does not wait for worn wood to change.
    const fed = seconds >= this.nextFeed && this.wanted - live >= 0.65 ? this.feed(scene, seconds) : scene;
    return fed === scene && wear ? wear() : fed;
  }

  private feed(scene: Scene, seconds: number): Scene {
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
