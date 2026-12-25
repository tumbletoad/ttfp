import { BED_DEPTH, BED_TOP, FLOOR } from './camera';
import { type AutoKind, choose, gap, type Goal, goal, MIN_FEED_GAP, type Size, wants } from './feed';
import { DT } from './grid';
import { Films, type Liquid } from './film';
import { gasPerMeter, PATCH_LIFE, STEADY } from './life';
import { STRIKE_SPEED } from './motion';
import { type Key, lattice, noise, placeSeed, Rng } from './rng';
import { FIRST_FRESH, grip, half, type Hit, type Load, type Log, type Scene, smooth, type Stock, type Strike } from './scene';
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
// After the visitor takes wood out, the tender fills back up to its goal over this many seconds.
const RECOVER = 900;
// With automatic tidying, a piece this far burned goes to the coals once it stops glowing, crowds the bed
// or lies more than FRONT metres forward of the middle, where it hides the coals.
const SPENT = 0.12;
const FRONT = 0.05;
// Beyond this much wood, only a dying fire can take a piece directly on the coals.
const OVERSTOCK = 1.5;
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
// Relative speed of the two faces as the axe comes through, m/s.
const CHOP_SPEED = 0.65;
const SAMPLES = 24;
// A fragment beds in for this many seconds before it can snap again, so a log does not fall apart at once.
const SETTLE = 15;
/** How much faster freshly broken wood gives off its gas, and how that dies down in a step. */
const FLARE = 10;
const CALM = Math.exp(-DT / 3);
export type Fuel = { dry: Log; parts: Section[]; settled: number };
export type Tool = Liquid | 'torch';
/** What a stream lays on the wood in a step, in cells of a full film, and how far from its center, meters. */
const STREAM = { water: { amount: 6, reach: 0.085 }, fuel: { amount: 3.4, reach: 0.068 } };

function reserves(fuel: Fuel) {
  const [a, b, c] = fuel.parts;
  return { left: a.left + b.left + c.left, capacity: a.capacity + b.capacity + c.capacity };
}

function remainingMass(scene: Scene, fuel: Fuel): number {
  const { left, capacity } = reserves(fuel);
  // A whole log has its original taper. After a cut, only the fuel ledger preserves its volume.
  return scene.mass(fuel.dry, left / capacity, fuel.dry.source === undefined ? undefined : capacity / STOCK);
}

function radius(l: Log, i: number): number {
  return l.girth[i] * (l.ra + (l.rb - l.ra) * i / 3);
}

/** Cubic metres of sound wood in a piece, as its three sections hold it. */
function volume(log: Log): number {
  const length = Math.hypot(log.b[0] - log.a[0], log.b[1] - log.a[1], log.b[2] - log.a[2]) / 3;
  let sum = 0;
  for (let i = 0; i < 3; i++) {
    const a = radius(log, i), b = radius(log, i + 1);
    sum += Math.PI * length * (a * a + a * b + b * b) / 3;
  }
  return sum;
}

const hot = (s: Section) => smooth((s.kelvin - 520) / 260);

/** Pieces whose middle is in the picture, including any still on their way in. */
const inView = (scene: Scene) => scene.logs.filter(l => Math.abs(l.a[0] + l.b[0]) < 2 * scene.halfWidth).length;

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
  /** From its film: how wet it is, how much fuel coats it and how hard that burns. */
  damp = 0;
  coat = 0;
  flash = 0;
  /** How fresh the break this wood came from still is, from 1 to 0. */
  fresh = 0;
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

  constructor(public log: Log, readonly owner: number, readonly third: number, stock: number, kelvin: number) {
    const a = radius(log, third), b = radius(log, third + 1);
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

function shortest(log: Log): number {
  return Math.max(CHUNK, CHUNK_RADII * Math.max(...log.girth.map((_, j) => radius(log, j))));
}

/** A blow near the end cuts as close as the shortest sound fragment allows. */
export function chopAt({ log, u }: Hit): number | undefined {
  const { a, b } = log;
  const edge = shortest(log) / Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  if (edge <= 0.5) return Math.max(edge, Math.min(1 - edge, u));
}

function fracture({ dry, parts }: Fuel, load: Load | Strike) {
  const log = 'log' in load ? load.log : dry;
  const span = Math.hypot(log.b[0] - log.a[0], log.b[2] - log.a[2]);
  const length = Math.hypot(span, log.b[1] - log.a[1]);
  const edge = Math.ceil(SAMPLES * shortest(log) / length);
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

function pairWeight(gap: number, along: boolean, up: boolean): number {
  return 0.82 * Math.max(along ? 0.78 : 0, Math.exp(-gap / (up ? 0.095 : 0.045)));
}

export class Wood {
  private automatic = true;
  target: Size = 'medium';
  autoKind: AutoKind = 'mixed';
  clearSpent = true;
  /** Gas the wood gives off against the usual fire. A fiercer one gets its next piece sooner. */
  pace = 1;
  /** How hot the coals are under a point of the bed, from 0 to 1. */
  bedHeat?: (x: number, z: number) => number;
  private readonly logs = new Map<number, Fuel>();
  private readonly active: Section[] = [];
  private readonly sorted: Section[] = [];
  private readonly liveGrains = new Set<number>();
  private readonly pairs: { a: Section; b: Section; path: number; toA: number; toB: number }[] = [];
  private pairCount = 0;
  private preview?: Log;
  private nextFeed = 0;
  /** The visitor emptied what they see of the hearth. Nothing comes until they add wood or switch automatic on again. */
  private cleared = false;
  /** Wood the tender may keep after the visitor took some out, in cubic metres. It relaxes back to the goal. */
  private ceiling = Infinity;
  private restart = false;
  private last = 0;
  private lasts = 0;
  private until = Infinity;
  private pending?: { scene: Scene; work: Generator<void, Scene> };
  /** Gas-equivalent stock locked in the coals, no longer volatile. */
  coals = 0;
  /** Heat spent drying fresh wood this step, kg·K, and one source in proportion to its share. */
  evaporated = 0;
  drying?: Section;
  // Kelvin, m³/s, a fresh zero for the GPU's vent weights, and fraction consumed.
  data = new Float32Array(4);
  /** The water and fuel on the pieces, and where a torch left them glowing. */
  readonly films: Films;

  constructor(private readonly patches: Key) {
    this.films = new Films(patches, grain => {
      const fuel = this.logs.get(grain);
      if (fuel) this.soak(fuel);
    });
  }

  get autoFeed(): boolean {
    return this.automatic;
  }

  set autoFeed(on: boolean) {
    // Both switches can land between two steps. Other settings repeat the current mode.
    if (on === this.automatic) return;
    this.automatic = on;
    if (!on) {
      this.pending = undefined;
      return;
    }
    this.ceiling = Infinity;
    this.wind();
    if (this.cleared) {
      this.cleared = false;
      this.nextFeed = 0;
      this.restart = true;
    }
  }

  /** How long the tender goes on, from this choice or from switching automatic on. 0 is for good. */
  get hours(): number {
    return this.lasts;
  }

  set hours(hours: number) {
    if (hours === this.lasts) return;
    this.lasts = hours;
    this.wind();
  }

  private wind(): void {
    this.until = this.lasts ? this.last + 3600 * this.lasts : Infinity;
  }

  get tending(): boolean {
    return this.autoFeed && !this.cleared && this.last < this.until;
  }

  /** Simulated seconds left on the wood timer, or Infinity for all evening. */
  get timeLeft(): number {
    return Math.max(0, this.until - this.last);
  }

  private add(dry: Log, stock = 1, kelvin = 300): Fuel {
    let first = 1;
    const used = new Set<number>();
    for (const l of this.logs.values()) used.add(l.parts[0].owner);
    while (used.has(first)) first += 3;
    const parts = [0, 1, 2].map(i => new Section(dry, first + i, i, stock, kelvin));
    const fuel = { dry, parts, settled: 0 };
    this.logs.set(dry.grain, fuel);
    return fuel;
  }

  /**
   * The fuel and the tender's plans, as plain data. A piece taken since the last layout stays in, so that
   * the next one still counts it as the visitor's. JSON has no Infinity.
   */
  save() {
    const { nextFeed, cleared, last, lasts, until, coals, ceiling } = this;
    const fuel = [...this.logs.values()].map(({ dry, settled, parts }) => ({ dry, settled, film: this.films.get(dry.grain)?.save(),
      parts: parts.map(({ capacity, initial, left, kelvin, moisture }) => ({ capacity, initial, left, kelvin, moisture })) }));
    return { nextFeed, cleared, last, lasts, until: lasts ? until : undefined, coals, ceiling: ceiling < Infinity ? ceiling : undefined, fuel };
  }

  /** Takes up a saved ledger. The next layout finds the wood it belongs to. */
  restore({ fuel, ceiling = Infinity, until = Infinity, ...plans }: ReturnType<Wood['save']>): void {
    Object.assign(this, plans, { ceiling, until });
    for (const { dry, settled, parts, film } of fuel) {
      const piece = this.add(dry);
      piece.settled = settled;
      piece.parts.forEach((s, i) => Object.assign(s, parts[i]));
      if (film) this.films.on(dry.grain).restore(film);
      this.soak(piece);
    }
  }

  // Burn-back replaces the dry span. The fuel survives until a split or removal.
  material(grain: number): Fuel {
    return this.logs.get(grain)!;
  }

  private soak({ dry, parts }: Fuel): void {
    const film = this.films.get(dry.grain);
    parts.forEach((s, i) => {
      s.damp = film?.damp[i] ?? 0;
      s.coat = film?.coat[i] ?? 0;
      s.flash = film?.flash[i] ?? 0;
    });
  }

  /** Liquid that lands beside the stream or drips from above. Returns how hotly the wood meets water, from 0 to 1. */
  pour(liquid: Liquid, hit: Hit, amount: number, reach: number): number {
    const fuel = this.material(hit.log.grain), s = fuel.parts[Math.min(2, Math.floor(3 * hit.u))];
    this.films.on(hit.log.grain).pour(liquid, hit, amount, reach);
    this.soak(fuel);
    if (liquid === 'fuel') return 0;
    const heat = s.kelvin - 300;
    s.kelvin -= Math.min(0.19, 0.04 * amount) * heat;
    return smooth((heat - 73) / 650);
  }

  /** Treat the face the hand can see, feathering across the boundaries of its thirds. */
  spray(tool: Tool, hit: Hit): number {
    const piece = this.material(hit.log.grain), { parts } = piece, film = this.films.on(hit.log.grain);
    const touches = (i: number) => smooth(2 * (1 - Math.abs(3 * hit.u - i - 0.5)));
    if (tool === 'torch') film.scorch(hit, touches);
    else film.pour(tool, hit, STREAM[tool].amount, STREAM[tool].reach);
    this.soak(piece);
    let heat = 0;
    for (let i = 0; i < parts.length; i++) {
      const s = parts[i];
      const touch = touches(i);
      if (!touch) continue;
      if (tool === 'water') {
        // A drop can wet two thirds. A graze on the hotter one transfers little heat.
        heat = Math.max(heat, touch * (s.kelvin - 300));
        s.kelvin -= 0.19 * touch * (s.kelvin - 300);
      } else if (tool === 'torch') {
        s.kelvin += 0.95 * touch * Math.max(0, 1150 - s.kelvin);
        // Lingering drives the gas out of the wood behind the face.
        s.fresh = Math.max(s.fresh, Math.min(0.5, s.fresh + 0.02 * touch));
      }
    }
    return smooth((heat - 73) / 650);
  }

  slot(grain: number): number {
    return (this.logs.get(grain)!.parts[0].owner - 1) / 3;
  }

  /** Snapshot these alongside data. By the time the probe returns, a slot may have a new owner. */
  conditions(): string[] {
    const states: string[] = [];
    for (const s of this.active) {
      if (s.damp > 0.04) states[s.owner] = 'wet';
      else if (s.moisture > 0) states[s.owner] = s.kelvin >= 373 ? 'drying' : 'moist';
      else states[s.owner] = s.flame > 0 ? 'burning' : 'dry';
    }
    return states;
  }

  /** A piece's fuel slot and its three sections' rows of `data`, while it is still in the ledger. The first has the place and the serial of its film after its heat. */
  remnant(grain: number): { slot: number; state: Float32Array } | undefined {
    const fuel = this.logs.get(grain);
    if (!fuel) return;
    const at = 4 * fuel.parts[0].owner;
    const state = this.data.slice(at, at + 12);
    const film = this.films.get(grain);
    for (const i of [1, 2, 5, 6, 9, 10]) state[i] = 0;
    if (film) {
      state[1] = film.index + 1;
      state[2] = film.serial;
    }
    return { slot: this.slot(grain), state };
  }

  /** A cancelled addition can reuse the same grain before another step runs. */
  release(scene: Scene, seconds: number): void {
    const log = this.preview;
    if (!log) return;
    if (scene.logs.some(l => l.grain === log.grain)) this.added(log, seconds);
    else this.logs.delete(log.grain);
    this.preview = undefined;
  }

  layout(scene: Scene, holding = false, seconds = 0): void {
    this.active.length = 0;
    // Natural entries and retirements already changed the ledger in tend.
    const live = this.liveGrains;
    live.clear();
    const sceneLogs = scene.logs;
    for (let i = 0; i < sceneLogs.length; i++) live.add(sceneLogs[i].grain);
    let taken = false, tookFuel = false;
    for (const grain of this.logs.keys()) if (!holding && !live.has(grain)) {
      const { left, capacity } = reserves(this.material(grain));
      if (left >= SPENT * capacity) tookFuel = true;
      this.logs.delete(grain);
      this.films.leave(grain);
      taken = true;
      // Give a deliberate removal the same breathing room as a fresh split.
      this.nextFeed = Math.max(this.nextFeed, seconds + MIN_FEED_GAP);
    }
    let maxOwner = 0, maxRadius = 0, maxSpan = 0;
    for (let li = 0; li < sceneLogs.length; li++) {
      const log = sceneLogs[li];
      const span = Math.abs(log.a[0] - log.b[0]) / 3 + 1e-6;
      if (span > maxSpan) maxSpan = span;
      let fuel = this.logs.get(log.grain);
      const opening = !fuel && seconds === 0 && log.grain < FIRST_FRESH;
      if (!fuel) {
        // Widening reveals more of the original pile, already partly spent.
        fuel = log.grain < FIRST_FRESH
          ? this.add(log, new Rng(placeSeed(scene.key, log.grain, 7)).uniform(0.32, 0.92), 730)
          : this.add(log);
        if (holding && scene.isFresh(log)) this.preview = log;
        else if (log.grain >= FIRST_FRESH) this.added(log, seconds);
      }
      const { parts } = fuel;
      // The ledger uses round volumes. All thirds lose the same fraction to the axe.
      if (!parts[0].volume) {
        const ratio = scene.mass(log, 1, 1) / kilograms(1, 1);
        for (let i = 0; i < 3; i++) {
          const s = parts[i];
          s.volume = ratio * s.capacity / STOCK;
          // A 40 mm radius round has a ten-second time constant. Thin and split faces warm faster.
          s.warm = -Math.expm1(-DT * 0.02 * s.area / (10 * s.volume));
        }
      }
      const dx = log.b[0] - log.a[0], dy = log.b[1] - log.a[1], dz = log.b[2] - log.a[2];
      for (let i = 0; i < 3; i++) {
        const s = parts[i];
        s.log = log;
        const r = (radius(log, i) + radius(log, i + 1)) / 2;
        s.radius = r;
        if (r > maxRadius) maxRadius = r;
        if (s.owner > maxOwner) maxOwner = s.owner;
        const u = (i + 0.5) / 3;
        s.x = log.a[0] + u * dx;
        s.y = log.a[1] + u * dy;
        s.z = log.a[2] + u * dz;
        const bed = scene.bedBase(s.x, s.z);
        s.bed = smooth((bed - FLOOR) / (0.5 * BED_DEPTH)) * Math.exp(-Math.max(0, s.y - r - bed) / 0.055);
        if (opening) s.kelvin += 270 * s.bed;
        this.active.push(s);
      }
    }
    if (taken && !scene.woodInView()) this.cleared = true;
    if (taken && live.size) {
      const { live: left } = this.stock(scene);
      const want = goal(this.target, scene.reach(scene.spread), this.autoKind);
      // If even a full-size delivery is due, sweeping spent wood costs only the usual pause.
      if (tookFuel || this.cleared || !wants(want.volume - left, want.volume)) this.ceiling = Math.min(this.ceiling, left);
    }
    const size = 4 * (1 + maxOwner);
    if (this.data.length < size) this.data = new Float32Array(size);
    else this.data.fill(0);
    // Only the nearby pile can heat a section, even in a panoramic view.
    const nActive = this.active.length;
    const sorted = this.sorted;
    sorted.length = nActive;
    for (let i = 0; i < nActive; i++) sorted[i] = this.active[i];
    sorted.sort((a, b) => a.x - b.x);
    const reach = Math.max(0.14 + 2 * maxRadius, maxSpan);
    for (let i = 0; i < nActive; i++) {
      const s = sorted[i];
      this.data[4 * s.owner] = s.kelvin;
      this.data[4 * s.owner + 3] = s.spent;
      s.exposure = 0;
      s.air = 1;
    }
    let count = 0;
    const pairs = this.pairs;
    for (let i = 0; i < nActive; i++) {
      const a = sorted[i];
      const limitX = a.x + reach;
      const aLog = ((a.owner - 1) / 3) | 0;
      for (let j = i + 1; j < nActive && sorted[j].x <= limitX; j++) {
        const b = sorted[j];
        const dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        const same = aLog === (((b.owner - 1) / 3) | 0);
        const along = same && Math.abs(a.owner - b.owner) === 1;
        const sumR = a.radius + b.radius;
        const cut = 0.140001 + sumR;
        if (!along && d2 >= cut * cut) continue;
        const gap = Math.max(0, Math.sqrt(d2) - sumR);
        if (gap >= 0.14 && !along) continue;
        // One symmetric path in both directions. Along the grain only adjacent thirds touch.
        const r = a.radius < b.radius ? a.radius : b.radius;
        const path = same && !along ? 0 : Math.min(1, r * r / d2);
        // A neighbour screens about r²/(4d²) of the air around a face.
        if (!same) {
          a.air *= 1 - path / 4;
          b.air *= 1 - path / 4;
        }
        a.exposure += path;
        b.exposure += path;
        const upA = a.y > b.y + 0.04, upB = b.y > a.y + 0.04;
        const toA = pairWeight(gap, along, upA);
        const toB = upA === upB ? toA : pairWeight(gap, along, upB);
        let entry = pairs[count];
        if (entry) {
          entry.a = a; entry.b = b; entry.path = path; entry.toA = toA; entry.toB = toB;
        } else {
          pairs.push({ a, b, path, toA, toB });
        }
        count++;
      }
      a.exposure = Math.max(1, a.exposure);
    }
    this.pairCount = count;
    // Clear unused tail slots only when the pile shrinks so stale sections aren't retained.
    if (pairs.length > count + 64) pairs.length = count;
  }

  /** Divide each tapered third by volume. Only a section crossing an old boundary mixes heat. */
  private split(parent: Fuel, left: Log, right: Log, cut: number, seconds: number): Fuel {
    const a = this.add(half(parent.dry, false, left.grain, cut));
    const b = this.add(half(parent.dry, true, right.grain, cut));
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
    for (const p of parts) {
      p.kelvin /= sectionMass(p);
      // The break lets out the gas that was held behind the char. The wood pays for it.
      p.fresh = 1;
    }
    left.thirds = a.parts.map(sectionMass);
    right.thirds = b.parts.map(sectionMass);
    this.logs.delete(parent.dry.grain);
    this.films.split(parent.dry.grain, left.grain, right.grain, cut);
    this.soak(a);
    this.soak(b);
    return a;
  }

  /** Once a simulated second, between gestures. Let each change settle before the next. `spent` hears of a piece burned out, before it goes. */
  tend(scene: Scene, seconds: number, spent?: (grain: number) => void): Scene {
    if (this.pending) return scene;
    const want = goal(this.target, scene.reach(scene.spread), this.autoKind);
    if (this.ceiling < Infinity) {
      this.ceiling += want.volume * Math.max(0, seconds - this.last) / RECOVER;
      if (this.ceiling >= want.volume) this.ceiling = Infinity;
    }
    this.last = seconds;
    const tidy = this.tending && this.clearSpent;
    const crowded = inView(scene) >= want.pieces;
    const glowing = (fuel: Fuel) => fuel.parts.some(s => s.kelvin > 650);
    let worn: { index: number; loss: number } | undefined;
    for (const [i, log] of scene.logs.entries()) {
      const fuel = this.logs.get(log.grain)!;
      const { left, capacity } = reserves(fuel);
      // Tidying never takes the last glowing piece.
      const done = tidy && left < SPENT * capacity &&
        (crowded || !glowing(fuel) || log.a[2] + log.b[2] > 2 * FRONT) &&
        scene.logs.some(l => l !== log && glowing(this.logs.get(l.grain)!));
      if (left < 0.04 * capacity || done) {
        const next = scene.remove(log.grain);
        spent?.(log.grain);
        this.coals += left;
        this.logs.delete(log.grain);
        this.films.leave(log.grain);
        return next;
      }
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
    this.schedule(scene, seconds, want);
    return this.pending ? this.proceed(scene, false, seconds) : scene;
  }

  /** The visitor laid a piece. Let it settle before the tender joins in, and lift an emptied hearth. */
  private added(log: Log, seconds: number): void {
    if (this.cleared) this.ceiling = 0;
    this.cleared = false;
    this.restart = false;
    this.ceiling += volume(log);
    this.nextFeed = Math.max(this.nextFeed, seconds + MIN_FEED_GAP);
  }

  /**
   * Sound wood left in the picture, cubic metres: `all` of it, what can burn (`live`: alight, on
   * the coals or exposed to heat, so a cold piece that rolled away does not count) and what burns hot.
   */
  private stock(scene: Scene): { all: number; live: number; hot: number } {
    let all = 0, live = 0, heat = 0;
    for (const s of this.active) {
      if (Math.abs(s.x) > scene.halfWidth) continue;
      const v = s.left / STOCK, h = hot(s);
      all += v;
      live += v * Math.max(h, s.bed * (this.bedHeat?.(s.x, s.z) ?? 1), smooth((s.base - 100) / 400));
      heat += v * h;
    }
    return { all, live, hot: heat };
  }

  /** How readily wood laid at `x` would catch, from 0 to 1. */
  private warmth(x: number): number {
    let w = this.bedHeat?.(x, 0) ?? 1;
    for (const s of this.active) w = Math.max(w, hot(s) * Math.exp(-Math.abs(s.x - x) / 0.15));
    return w;
  }

  private schedule(scene: Scene, seconds: number, want: Goal): void {
    const work = this.tending && seconds >= this.nextFeed && this.plan(scene, seconds, want);
    if (work) this.pending = { scene, work };
    else this.restart = false;
  }

  /** The next piece and where it goes, if the fire needs one and can catch it. */
  private plan(scene: Scene, seconds: number, want: Goal) {
    const first = scene.fresh('tender');
    if (!first) return;
    const { all, live, hot } = this.stock(scene);
    const reach = scene.reach(scene.spread);
    const overstocked = all > OVERSTOCK * want.volume;
    if (inView(scene) >= want.pieces || (overstocked && live >= 0.25 * want.volume)) return;
    const rng = new Rng(placeSeed(scene.key, first.grain, seconds));
    // Heat to catch from: hot wood, or coals.
    const heat = Math.max(hot / (0.3 * want.volume), ...[-0.5, 0, 0.5].map(u => this.bedHeat?.(u * reach, 0) ?? 1));
    // A dead hearth needs a light, not more wood.
    if (heat < 0.07) return;
    // Keep the kind and length rolls with the piece until it is laid.
    const mix = new Rng(placeSeed(scene.key, first.grain, 5));
    const roll = mix.uniform(0, 1);
    const long = mix.uniform(0, 1) < want.longShare;
    const round = long ? scene.fresh('tender', 'long')! : first;
    const fresh = (k: Stock) => k === 'log' ? round : scene.fresh('tender', k)!;
    const kind = choose(this.autoKind, heat, roll, want.volume, k => volume(fresh(k)));
    const log = fresh(kind);
    const allowed = Math.min(want.volume, this.ceiling);
    // Let a large log fit the recovering supply, but give hand-laid kindling time to catch.
    const limit = Math.max(allowed, 0.25 * goal('small', reach).volume);
    // Let the next piece dry while the last scraps are still burning.
    const early = !wants(allowed - live, Math.min(volume(log), limit)) && scene.woodInView();
    const fading = allowed < want.volume && this.active.every(s =>
      Math.abs(s.x) > scene.halfWidth || (s.left < SPENT * s.capacity && s.flame > 0));
    if (early && !fading) return;
    return this.feed(scene, seconds, log, rng, gap(kind, rng.uniform(0, 1), live, want) / Math.max(1, this.pace), overstocked, long, early);
  }

  chop(scene: Scene, hit: Hit, seconds: number): Scene | 'short' | 'full' {
    if (!scene.canSplit) return 'full';
    const cut = chopAt(hit);
    if (cut === undefined) return 'short';
    const i = scene.logs.findIndex(l => l.grain === hit.log.grain);
    return this.erode(scene, i, cut, seconds, CHOP_SPEED);
  }

  private erode(scene: Scene, i: number, cut: number, seconds: number, separation = 0): Scene {
    const log = scene.logs[i], fuel = this.logs.get(log.grain)!;
    return scene.erode({ ...log, mass: remainingMass(scene, fuel), girth: this.girth(log, fuel),
      thirds: fuel.parts.map(sectionMass) }, cut,
      (l, r) => remainingMass(scene, this.split(fuel, l, r, cut, seconds)), separation);
  }

  /** Drags are provisional. A cancelled gesture takes its strikes with it. */
  proceed(scene: Scene, moving: boolean, seconds = 0, holding = false, exits?: readonly number[]): Scene {
    // Tending is suspended during a drag. Start the visitor's pause at release, even after a long hold.
    if (holding && !this.restart) this.nextFeed = Math.max(this.nextFeed, seconds + DT + MIN_FEED_GAP);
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
    // A resize or a hand can interrupt the trial drops. Retry the handover on the first quiet step.
    if (this.restart && !this.pending && !moving && !holding && this.autoFeed) {
      this.schedule(scene, seconds, goal(this.target, scene.reach(scene.spread), this.autoKind));
    }
    if (!this.pending) return scene;
    for (let i = 0; i < DROPS; i++) {
      const next = this.pending.work.next();
      if (next.done) {
        this.pending = undefined;
        this.restart = false;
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

  private *feed(scene: Scene, seconds: number, log: Log, rng: Rng, wait: number, overstocked: boolean, long: boolean, early: boolean): Generator<void, Scene> {
    // The pile remembers the widest view after a resize. Aim at the bed that's lit now.
    const reach = scene.reach(scene.spread);
    const side = Math.max(0, reach - 0.14);
    // Sample across the lit bed, favouring gaps in the remaining fuel even over spent wood.
    const wide = long && this.active.some(s => Math.abs(s.x) < reach && s.kelvin > 570 && s.left >= 0.25 * s.capacity);
    const trials = 5;
    let lowest = Infinity, best: Scene | undefined;
    for (let i = 0; i < trials; i++) {
      const x = wide ? side * ((2 / trials) * (i + rng.uniform(0, 1)) - 1) : rng.uniform(-side, side);
      // Wood tends to roll forward, so lay it toward the back to keep the coals in sight.
      const z = rng.uniform(-0.085, 0.025);
      const held = grip(log, 0.5, [x, 0.18, z], rng.uniform(-0.4, 0.4));
      yield;
      const pile = scene.place(held, 'tender');
      if (!pile) continue;
      if (overstocked && pile.tenderHeight() > BED_TOP + 2 * Math.max(log.ra, log.rb)) continue;
      // The coals run farther back. Keep the front end away from the shallow edge as dying supports give way.
      const front = early ? Math.max(held.a[2], held.b[2]) : 0;
      // A litre close to the landing counts like another 28 mm of pile height.
      let near = 0;
      if (wide) for (const s of this.active) near += Math.max(0, 1 - Math.abs(s.x - x) / 0.28) * s.left / STOCK;
      // Leave kindling within reach when a similar landing is free.
      const covers = log.kind !== 'twig' && scene.logs.some(l => l.kind === 'twig' &&
        Math.abs(l.a[0] + l.b[0] - 2 * x) < held.b[0] - held.a[0] && l.a[2] + l.b[2] < 2 * z);
      const height = front + pile.tenderHeight() + 0.12 * (1 - this.warmth(x)) + 28 * near + (covers ? log.ra : 0);
      if (height < lowest) { lowest = height; best = pile; }
    }
    this.nextFeed = seconds + wait;
    if (!best) return scene;
    this.add(best.logs.at(-1)!);
    return best;
  }

  step(t: number, reach: number, supply: number, wander: number): number {
    let total = 0;
    // Reach controls the kindling bed. A hot end can keep burning beyond it.
    const caught = smooth(t / 5);
    for (const [grain, film] of this.films.live) {
      const piece = this.logs.get(grain);
      if (!piece) continue;
      film.step(piece.parts[0].log, piece.parts.map(s => s.kelvin), piece.parts.map(s => 300 + s.base));
      this.soak(piece);
    }
    this.films.tidy();
    for (const s of this.active) {
      // The coating can hasten a warm section's release. The wood still pays for it.
      let flow = 1;
      if (s.damp || s.coat) {
        s.kelvin += DT * (2 * s.flash * Math.max(0, 1090 - s.kelvin) - 1.4 * s.damp * (s.kelvin - 300));
        flow = (1 - s.damp) * (1 + 4 * s.flash);
      }
      if (s.fresh) {
        flow *= 1 + FLARE * s.fresh;
        s.fresh = s.fresh < 0.01 ? 0 : s.fresh * CALM;
      }
      const lit = smooth((reach - Math.abs(s.x)) / 0.08);
      const patch = noise(this.patches, (s.x + 0.55 * s.y + wander) / 0.16, t / PATCH_LIFE + s.z / 0.14);
      // Ease out of full flux into a charcoal tail proportional to the last volatile stock.
      const fuel = Math.min(1, s.left / (0.4 * s.capacity));
      const active = s.moisture ? 0 : smooth((s.kelvin - 570) / 260) * fuel * (2 - fuel);
      const area = s.area * Math.sqrt(0.1 + 0.9 * s.left / s.initial);
      const burning = Math.max(lit, smooth((s.kelvin - 600) / 170) * caught);
      const rate = supply * s.air * area / AREA * burning * active * Math.exp(0.85 * patch - 0.08);
      const debit = Math.min(s.left, rate * DT * flow);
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
    for (let i = 0; i < this.pairCount; i++) {
      const { a, b, path, toA, toB } = this.pairs[i];
      const heat = path * Math.min(a.share, b.share) * (b.kelvin - a.kelvin);
      a.heat += heat;
      b.heat -= heat;
      a.base = Math.max(a.base, toA * b.radiant);
      b.base = Math.max(b.base, toB * a.radiant);
    }
    this.evaporated = 0;
    this.drying = undefined;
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
        this.evaporated += used;
        const draw = 0.5 * (1 + lattice(this.patches, s.owner, Math.round(t / DT)));
        if (draw * this.evaporated < used) this.drying = s;
      }
      this.data[4 * s.owner] = next;
      s.kelvin = this.data[4 * s.owner];
    }
    return total;
  }
}
