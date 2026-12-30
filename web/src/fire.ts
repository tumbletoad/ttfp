import { EmberBed } from './bed';
import { BED_DEPTH, BED_TOP, FLOOR, FUEL_DEPTH, SLANT, VIEW_HEIGHT } from './camera';
import { DEPTH_CELLS, DT, type Particles, SPARK_FLOATS, SPRAY_FLOATS, STEP } from './grid';
import { EDDY_RISE, EDDY_SIZE, gasPerMeter, Life, PATCH_LIFE, PUFF_LIFE, type Params, STEADY, STIR, VENTS, VENT_LIFE, type Weather } from './life';
import { Clock } from './pace';
import type { Renderer } from './render';
import { type Key, Rng, fbm, noise, placeSeed } from './rng';
import { crumble, lasts } from './crumble';
import { type Hit, type Knock, type Log, MARGIN, type Opening, Scene, smooth, type V3 } from './scene';
import { type Tool, Wood } from './wood';
import { type Dab, Flight } from './flight';
import { type Firework, FIREWORKS, Fireworks, type Hearth, MAX_GUSTS, spot } from './fireworks';
import { type Liquid } from './film';
import { douse, Runoff, shown } from './runoff';
import { Poses } from './poses';
import type { Mix } from './sound';
import { cpu } from './profile';
import type { Passes } from './timing';
import { Kernels, Volume } from './volume';
export type { Tool } from './wood';

const SPREAD_RATE = 0.15;
const FIRST_REACH = 0.15;
const KNEE_SHARE = 0.7;
const KNEE = 1.5;
const CAUGHT = 4;
const KINDLED = 8;
const LEAVE_FADE = 1.2;
const EDDY_REACH = 0.5;
const GRID_STEP = 64;
const TOOL = { water: 1, fuel: 2, torch: 3 };
/** A stream spatters over whatever faces it, this far, meters, with so many drops a step of so much each. */
const SPATTER = { reach: 0.15, drops: 4, water: 0.5, fuel: 0.3 };
/** How far the patterns of the wood's gas slide along the bed, meters, and over how long. */
const WANDER = 0.3;
const WANDER_LIFE = 60;
/** Gusts blow even in still air, at this share of a restless room's, and their strength wanders over this long, seconds. */
const GUST_STILL = 0.4;
const GUST_STRENGTH_LIFE = 10;
/** The spark header's slots for bursts: x, y and a count each, from float 4. */
const KNOCK_SLOTS = 4;
const TAP_SPARKS = 6;
/** How strongly a burning third of a log warms what is near it, square meters. One meter squared away, its flames alone would hold a fuse at 620 K. */
const RADIANT = 0.0015;
/** Steps of a rehearsal. By then every kind has gone off. */
const REHEARSAL = 150;
/** Seconds a breath takes to build and to die away, and how fast it wakes the coals, per second. */
const BREATH_BUILDS = 0.25;
const WAKE = 2;

/** How far the flames have caught across the bed `age` seconds into the opening. */
function caught(age: number): number {
  const slope = (2 * (1 - KNEE_SHARE)) / (CAUGHT - KNEE);
  if (age < KNEE) {
    const s = Math.max(age, 0) / KNEE;
    return KNEE_SHARE * s * s * (3 - 2 * s) + slope * KNEE * s * s * (s - 1);
  }
  const left = 1 - Math.min((age - KNEE) / (CAUGHT - KNEE), 1);
  return 1 - (1 - KNEE_SHARE) * left * left;
}

/** The first vents catch quickly, then the rest of the pile warms more gradually. */
function kindled(age: number): number {
  const t = Math.min(Math.max(age / KINDLED, 0), 1);
  return Math.sqrt(t * (2 - t));
}

/** The simulation grid for a canvas of `w` by `h` pixels with `rows` rows of cells. */
export function gridFor(w: number, h: number, rows: number): [number, number] {
  const ny = Math.max(GRID_STEP * 2, Math.round(rows / GRID_STEP) * GRID_STEP);
  const span = w / h + (2 * MARGIN) / VIEW_HEIGHT;
  const nx = Math.ceil((span * ny) / GRID_STEP) * GRID_STEP;
  return [nx, ny];
}

/** The grid for a canvas of `w` by `h` with up to `rows` rows that fit the storage buffers and 3D textures. */
export function gridWithin(w: number, h: number, rows: number, limit: number, max3D = 2048): [number, number] | undefined {
  for (let r = gridFor(w, h, Math.min(rows, 2 * max3D))[1]; r >= 2 * GRID_STEP; r -= GRID_STEP) {
    const [nx, ny] = gridFor(w, h, r);
    // The largest buffer is `source` in volume.ts, with four bytes for each cell of gas.
    if (Math.max(nx / 2, ny / 2, DEPTH_CELLS) <= max3D && nx * ny * DEPTH_CELLS <= limit) return [nx, ny];
  }
  return undefined;
}

function split(x: number, out: Float32Array, int: Int32Array, i: number, f: number): void {
  const n = Math.floor(x);
  int[i] = n;
  out[f] = x - n;
}

/** Less gas than one smouldering twig gives. Charred wood can leak a trace of it all night. */
const FAINT = 6e-4;
/** Seconds for the last gas to clear once the wood is gone. */
const CLEARS = 10;
/** Over bare coals the air shows only in how their glow drifts, so it can move this many times slower. */
const LULL = 4;

export type SavedFire = ReturnType<Fire['save']>;
export type Tending = Pick<Wood, 'autoFeed' | 'target' | 'autoKind' | 'clearSpent' | 'hours'>;

/** Whether one window can round to both sizes at two resolutions. Each side is off by at most half a pixel. */
const sameShape = (w: number, h: number, w2: number, h2: number): boolean =>
  (2 * w - 1) * (2 * h2 - 1) <= (2 * w2 + 1) * (2 * h + 1) && (2 * w2 - 1) * (2 * h - 1) <= (2 * w + 1) * (2 * h2 + 1);

export class Fire {
  readonly opening: Opening | 'restored';
  private readonly life: Life;
  private readonly hearth: Key;
  /** Keys of the gusts and of the wandering of the wood's gas, from the life's own keys. */
  private readonly gustKey: Key;
  private readonly wanderKey: Key;
  scene: Scene;
  readonly bed = new EmberBed();
  private readonly poses: Poses;
  private readonly wood: Wood;
  private holding = false;
  private changed = false;
  private handMotion = false;
  private readonly exits: number[] = [];
  beforeStep?: (remaining: number) => void;
  sound?: Mix;
  volume: Volume;
  private readonly particles: Particles;
  private spread: number;
  age = 0;
  steps = 0;
  /** Seconds since the last flame. */
  dark = 0;
  /** Seconds since wood, a tool, a stroke or a breath last fed or moved the air. */
  private calm = 0;
  private readonly clock = new Clock();
  private stroke?: { x: number; y: number; toX: number; toY: number; once?: boolean };
  private hand?: Dab;
  private readonly flight = new Flight();
  private readonly runoff = new Runoff();
  /** Where a breath lands along the bed, and how hard it blows, from 0 to 1. */
  private readonly breath = { x: 0, force: 0 };
  private blowing = false;
  /** Bursts the wood threw since the last step. */
  private knocks: Knock[] = [];
  readonly fireworks: Fireworks;
  private readonly showSeed: number;
  /** Where the torch lands in this step. */
  private torch?: { x: number; y: number };
  private readonly world: Hearth = {
    half: 1,
    floor: (x, z) => this.scene.bedBase(x, z) + 0.004,
    press: (p, r) => this.scene.press(p, r),
    heat: p => this.heatAt(p),
    blast: (at, power, big) => this.blast(at, power, big),
    thud: (at, power) => this.thud(at, power),
  };
  private readonly weather: Weather = { release: 0, wind0: 0, wind1: 0, unrest: 0, drift: 0 };

  constructor(
    private readonly k: Kernels, private readonly renderer: Renderer, private readonly passes: Passes,
    seed: Key, private rows: number, params: Params, start: SavedFire | Opening = 'stack',
  ) {
    const { w, h } = renderer;
    const rng = new Rng(seed);
    this.life = new Life(rng);
    this.hearth = rng.next();
    const sparksSeed = rng.next()[0];
    this.gustKey = [(this.life.eddies[0] ^ 0x85ebca6b) >>> 0, (this.life.eddies[1] ^ 0xc2b2ae35) >>> 0];
    this.wanderKey = [(this.life.patches[0] ^ 0x27d4eb2f) >>> 0, (this.life.patches[1] ^ 0x165667b1) >>> 0];
    this.spread = Math.min(Math.max(params.spread, 0), 1);
    const [nx, ny] = this.gridFits(w, h, rows);
    const device = k.device;
    const particles = (floats: number) => {
      const buffer = device.createBuffer({ size: 4 * floats, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
      device.queue.writeBuffer(buffer, 0, new Uint32Array([sparksSeed || 1]));
      return buffer;
    };
    const show = placeSeed(this.hearth, 0, 31);
    this.showSeed = show[0];
    this.fireworks = new Fireworks(show);
    if (typeof start === 'object' && start.fireworks) this.fireworks.restore(start.fireworks);
    this.particles = { sparks: particles(SPARK_FLOATS), spray: particles(SPRAY_FLOATS) };
    this.wood = new Wood(this.life.patches);
    this.wood.bedHeat = (x, z) => this.bed.at(x, z);
    this.poses = new Poses(device, this.wood);
    this.volume = new Volume(k, nx, ny, this.particles, this.poses.wood);
    if (typeof start === 'string') {
      this.opening = start;
      this.scene = new Scene(this.hearth, w, h, this.spread, start);
    } else {
      this.opening = 'restored';
      this.steps = start.steps;
      this.dark = start.dark;
      this.wood.restore(start.wood);
      this.bed.restore(start.bed);
      this.scene = Scene.restore(this.hearth, start.scene).fit(w, h, this.spread);
    }
    this.layout();
    this.submit('ground', pass => this.volume.layout(pass, this.poses));
    renderer.setGrid(this.volume.grid, this.scene, this.particles, this.bed);
    renderer.setScene(this.scene, this.poses);
    renderer.show?.clear();
  }

  /** The wood and coals as plain data, to burn on in another page. The gas starts over. */
  save() {
    // A piece carried out of the picture only waits to be drawn there.
    const scene = this.exits.reduce((left, grain) => left.remove(grain, 'hand'), this.scene);
    const waiting = this.fireworks.save();
    return { steps: this.steps, dark: this.dark, scene: scene.save(), wood: this.wood.save(), bed: this.bed.save(), ...(waiting.length > 0 && { fireworks: waiting }) };
  }

  destroy(): void {
    this.volume.destroy();
    this.particles.sparks.destroy();
    this.particles.spray.destroy();
    this.poses.destroy();
  }

  private gridFits(w: number, h: number, rows: number): [number, number] {
    const limits = this.k.device.limits;
    const bytes = Math.min(limits.maxStorageBufferBindingSize, limits.maxBufferSize);
    const fits = gridWithin(w, h, rows, bytes, limits.maxTextureDimension3D);
    if (!fits) throw new Error('This graphics device cannot hold even the smallest grid of the fire.');
    return fits;
  }

  /** Whether new wood still comes by itself. */
  get tended(): boolean {
    return this.wood.tending;
  }

  /** Whether only coals are left, so a step costs less than it does with wood. */
  get resting(): boolean {
    return this.calm > CLEARS;
  }

  get supplyMinutes(): number {
    return Math.ceil(this.wood.timeLeft / 60);
  }

  get tending(): Tending {
    const { autoFeed, target, autoKind, clearSpent, hours } = this.wood;
    return { autoFeed, target, autoKind, clearSpent, hours };
  }

  set tending(options: Tending) {
    Object.assign(this.wood, options);
  }

  /** Accept the last proposal before the next fixed step. */
  tend(scene: Scene, holding = false, picked?: number): void {
    if (this.sound && picked !== undefined && picked !== this.poses.picked) {
      const log = scene.logs.find(l => l.grain === picked);
      if (log) this.sound.brush((log.a[0] + log.b[0]) / 2, 0.3);
    }
    if (picked !== undefined) this.poses.pick(picked);
    if (!holding) this.handMotion = true;
    if (scene.logs.length < this.scene.logs.length) {
      const live = new Set(scene.logs.map(l => l.grain));
      for (const log of this.scene.logs) if (!live.has(log.grain)) {
        this.renderer.disturb(log);
        this.sound?.brush((log.a[0] + log.b[0]) / 2, 0.6);
      }
    }
    this.knocks.push(...scene.knocks.splice(0));
    if (this.holding && !holding) this.wood.release(scene, this.steps * DT);
    this.holding = holding;
    this.scene = scene;
    this.changed = true;
    // Whether a hand cleared the picture shows now. A resize or a slide can come before the next step.
    if (!holding) this.wood.layout(this.scene, false, this.steps * DT);
  }

  /** The hand carried a piece out of the picture. It goes once the next step has drawn it there. */
  depart(scene: Scene, grain: number): void {
    this.tend(scene);
    this.exits.push(grain);
  }

  /** Move only the wood by one step, so a hand can let go before the next one. */
  settle(): boolean {
    const moving = this.scene.advance(DT, this.exits);
    if (this.scene.impact) this.sound?.strike(this.scene.impact);
    if (this.scene.scrape) this.sound?.brush(this.scene.scrape.x, 0.1 * this.scene.scrape.power, true);
    return moving;
  }

  /** Take a piece from the picture in the pose last drawn, before it leaves the scene. A spent one falls apart into the coals. */
  private fade(grain: number, spent?: { supports: Log[]; onBed: boolean; holds: number[]; pressed: boolean }): void {
    const log = this.poses.drawn(grain);
    const left = this.wood.remnant(grain);
    if (!log || !left) return;
    const crumbs = spent && crumble(log, (x, z) => this.scene.bedBase(x, z), spent.holds, spent.pressed);
    this.renderer.fade(this.scene, log, left.slot, left.state, crumbs ? lasts(crumbs) : LEAVE_FADE, spent?.supports, spent?.onBed, crumbs);
  }

  /** A spent piece under a press, as the call that sweeps it away. A firework in front of it goes first. */
  spent(x: number, y: number): (() => boolean) | undefined {
    const firework = this.fireworks.active ? this.fireworks.pick(x, y, 0) : undefined;
    const take = this.renderer.spent(this.scene, x, y, firework && this.fireworks.face(firework, x, y, 0));
    return take && (() => {
      const swept = take();
      if (swept) this.sound?.brush(x, 0.4);
      return swept;
    });
  }

  sweepSpent(x: number, y: number): boolean {
    return this.spent(x, y)?.() ?? false;
  }

  chop(hit: Hit): 'short' | 'full' | undefined {
    const seconds = this.steps * DT;
    const next = this.wood.chop(this.scene, hit, seconds);
    if (typeof next === 'string') return next;
    this.sound?.chop(hit.point[0], this.scene.mass(hit.log));
    this.tend(next);
  }

  get shown(): ReadonlyMap<number, Log> | undefined {
    return this.poses.shown;
  }

  glide(encoder: GPUCommandEncoder, period: number): void {
    // A fire from an earlier page has steps behind it before this one projects its first.
    if (!this.age) return;
    // The tick has already drawn the wood. Space the intervening frames evenly up to the next tick.
    const stride = period / (1000 * DT);
    const before = Math.max(1, Math.floor((this.alpha + 0.001) / stride));
    const after = Math.max(0, Math.floor((1 - this.alpha - 0.001) / stride));
    const shown = this.scene.glide(DT, before / (1 + before + after));
    if (shown && this.poses.preview(shown)) this.renderer.preview(encoder, this.scene, this.poses);
  }

  private layout(): void {
    this.bed.fit(this.scene.bedHalf);
    this.wood.layout(this.scene, this.holding, this.steps * DT);
    this.poses.update(this.scene, true);
    this.writeWood();
  }

  private writeWood(): void {
    const { queue } = this.k.device;
    const { wood, renderer, poses } = this;
    queue.writeBuffer(poses.wood, 0, wood.data);
    renderer.film = wood.films.any;
    if (wood.films.any) queue.writeBuffer(poses.films, 0, wood.films.words, 0, wood.films.pack(grain => wood.slot(grain)));
  }

  probe() {
    return { ...this.renderer.probe, grid: this.volume.grid, wood: this.wood.data, conditions: this.wood.conditions() };
  }

  /** The full bed smoulders before the flames have caught across it. */
  reach(): number {
    return this.scene.reach(this.spread);
  }

  /** A change's work, in a pass of its own: `name` names it to the profile. */
  private submit(name: string, work: (pass: GPUComputePassEncoder) => void): void {
    const encoder = this.k.device.createCommandEncoder();
    const pass = encoder.beginComputePass(this.k.timeEvent ? { label: name, timestampWrites: this.k.timeEvent(name) } : undefined);
    work(pass);
    pass.end();
    this.k.device.queue.submit([encoder.finish()]);
  }

  private fit(w: number, h: number, rows: number, spread = this.scene.spread): boolean {
    const resized = this.scene.width !== w || this.scene.height !== h;
    const old = this.volume;
    if (resized || rows !== this.rows) {
      const [nx, ny] = this.gridFits(w, h, rows);
      this.rows = rows;
      if (nx !== old.grid.nx || ny !== old.grid.ny) {
        this.volume = new Volume(this.k, nx, ny, this.particles, this.poses.wood);
      }
    }
    cpu?.open('scene');
    const before = this.scene;
    this.scene = before.fit(w, h, spread, this.holding);
    // Narrowing the fire leaves the bed and its wood in place.
    const redraw = resized || this.scene.bedHalf > before.bedHalf || (old !== this.volume && !!this.poses.shown);
    if (redraw) {
      this.layout();
      this.changed = false;
    }
    cpu?.close();
    if (old !== this.volume) this.renderer.setGrid(this.volume.grid, before, this.particles, this.bed, this.spread);
    if (redraw) this.renderer.setScene(this.scene, this.poses);
    else if (old !== this.volume) this.renderer.bindFrame();
    else return false;
    this.submit('ground', pass => this.volume.layout(pass, this.poses));
    if (old !== this.volume) {
      this.submit('resample', pass => this.volume.adopt(pass, old));
      old.destroy();
    }
    return true;
  }

  /** A resize can land between solver steps. Light the new grid before its first draw. */
  resize(w: number, h: number, rows: number): void {
    this.stopStirring();
    // Another shape of window moves the picture under the hand. A new grid or resolution only rounds its shape.
    // Either way, what is in the air lands where it shows.
    if (!sameShape(w, h, this.scene.width, this.scene.height)) this.cease();
    if (this.fit(w, h, rows) && this.age) {
      const encoder = this.k.device.createCommandEncoder();
      this.renderer.project(encoder, this.passes, this.reach(), this.volume, false);
      this.k.device.queue.submit([encoder.finish()]);
    }
  }

  stopStirring(): void {
    this.stroke = undefined;
  }

  /** One dab in picture metres for the next fixed step. Sample again while held. `fresh` starts another press. */
  spray(tool: Tool, x: number, y: number, fresh = false): void {
    this.hand = Math.abs(x) <= this.scene.halfWidth && y >= 0 && y <= VIEW_HEIGHT ? { tool, x, y, fresh } : undefined;
  }

  /** The hand is gone. Send nothing more, not even the rest of a short press. */
  cease(): void {
    this.hand = undefined;
    this.flight.stop();
  }

  /** A stream lands on what faces it now. Returns how squarely it meets fuel, and the steam that raises. */
  private land(tool: Tool, x: number, y: number, reach: number): { contact: number; steam: number } {
    const hit = this.scene.pick(x, y);
    let contact = 0, steam = 0;
    if (hit) {
      contact = 1;
      steam = this.wood.spray(tool, hit);
    } else if (Math.abs(x) < this.scene.bedHalf) {
      const at = this.coals(x, y);
      contact = at.contact;
      if (contact && tool !== 'torch') {
        steam = contact * douse(this.bed, tool, x, at.z, contact, 0.12) * Number(Math.abs(x) < reach);
      }
      // Fuel feeds the flames over the coals, not the coals.
      if (contact && tool !== 'fuel') this.bed.disturb(x, at.z, (tool === 'water' ? -0.9 : 2) * DT * contact);
    }
    if (contact && tool !== 'torch') this.spatter(tool, x, y);
    return { contact, steam };
  }

  /** The hottest thing that touches a point of the hearth, kelvin: coals, burning wood or fuel. */
  private heatAt([x, y, z]: V3): number {
    let hot = 300, glow = 0;
    const base = this.scene.bedBase(x, z), over = Math.max(0, y - base - 0.01);
    // Only the lit part of the bed glows, and its stone border stays cool.
    const lit = smooth((this.volume.grid.step[STEP.reach] - Math.abs(x)) / 0.08) * smooth((base - FLOOR) / 0.012);
    if (lit) {
      const coals = lit * this.bed.at(x, z);
      hot += 850 * coals * Math.exp(-((over / 0.035) ** 2));
      glow += 1.15 * coals * Math.exp(-over / 0.12);
    }
    for (const { grain, a, b } of this.scene.logs) {
      const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
      const u = Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy + (z - a[2]) * dz) / (dx * dx + dy * dy + dz * dz)));
      const parts = this.wood.material(grain)?.parts, part = parts?.[Math.min(2, Math.floor(3 * u))];
      if (!parts || !part) continue;
      // Each third of a burning piece also shines on whatever is near.
      parts.forEach((p, i) => {
        const k = (i + 0.5) / 3, far = (x - a[0] - k * dx) ** 2 + (y - a[1] - k * dy - 0.03) ** 2 + (z - a[2] - k * dz) ** 2;
        glow += p.flame * RADIANT / (far + 0.003);
      });
      const side = Math.hypot(x - a[0] - u * dx, z - a[2] - u * dz), up = y - a[1] - u * dy;
      const gap = Math.max(0, Math.hypot(side, up) - part.radius);
      hot = Math.max(hot, 300 + (part.kelvin - 300) * (1 - smooth(gap / 0.02)));
      // Flames cling to a burning piece and stand above it.
      const tall = 0.05 + 0.16 * part.flame;
      if (part.flame > 0.02 && up > -part.radius && up < tall + part.radius) {
        const height = Math.max(0, (up - part.radius) / tall);
        hot = Math.max(hot, 300 + 1050 * Math.sqrt(part.flame) * (1 - 0.6 * height) * (1 - smooth((side - 0.6 * part.radius) / (0.035 + 0.4 * part.radius))));
      }
    }
    for (const f of this.runoff.flares) {
      hot = Math.max(hot, 300 + 1000 * Math.min(1, 2 * f.amount) * (1 - smooth(Math.hypot(x - f.x, 0.6 * (y - f.y - 0.03), z - f.z) / 0.09)));
    }
    return Math.max(hot, (300 ** 4 + glow * 620 ** 4) ** 0.25);
  }

  /** A blast shoves the wood, and one low over the bed kicks sparks out of the coals. */
  private blast(at: V3, power: number, big = false): void {
    const next = this.scene.blast(at, power, big);
    if (next !== this.scene) {
      this.scene = next;
      this.changed = true;
    }
    const [x, y, z] = at, base = this.scene.bedBase(x, z);
    const low = power * this.glow(x, z) * Math.exp(-Math.max(0, y - base - 0.02) / 0.06);
    if (low > 0.03) this.knocks.push({ x, y: base - SLANT * z, sparks: Math.ceil(22 * low) });
  }

  /** A firework that comes down hard knocks a few sparks out of the coals. */
  private thud([x, , z]: V3, power: number): void {
    const sparks = Math.round(8 * power * this.glow(x, z));
    if (sparks) this.knocks.push({ x, y: this.scene.bedBase(x, z) - SLANT * z, sparks });
  }

  /** How hot the coals under a place are, none on bare stone. */
  private glow(x: number, z: number): number {
    return Math.abs(x) < this.volume.grid.step[STEP.reach] && this.scene.bedBase(x, z) > FLOOR + 0.01 ? this.bed.at(x, z) : 0;
  }

  /** Hold a new firework at a point of the picture. Undefined while the hearth has enough of them. */
  offer(kind: Firework, x: number, y: number): number | undefined {
    return this.fireworks.add(kind, this.spot(x, y), undefined, true)?.id;
  }

  /** Take a waiting firework shown at a point of the picture, unless wood stands before it. */
  grab(x: number, y: number): number | undefined {
    const piece = this.fireworks.active ? this.fireworks.pick(x, y, undefined, this.scene.pick(x, y, this.shown)?.point[2]) : undefined;
    if (!piece || (piece.state !== 'ready' && piece.state !== 'lit')) return undefined;
    piece.held = true;
    return piece.id;
  }

  carry(id: number, x: number, y: number): void {
    this.fireworks.carry(id, this.spot(x, y));
  }

  /** Lay a firework in the pile, somewhere the bed burns. */
  tossIn(kind: Firework): boolean {
    const x = 1.2 * (Math.random() - 0.5) * Math.min(this.scene.bedHalf, this.volume.grid.step[STEP.reach]);
    const id = this.offer(kind, x, BED_TOP + 0.2);
    return id !== undefined && this.fireworks.release(id, [0, 0, 0]);
  }

  private spot(x: number, y: number): V3 {
    this.world.half = this.scene.halfWidth;
    return spot(x, y, this.world, this.scene.pick(x, y)?.point);
  }

  /**
   * Two of every kind burn out of sight, on a copy of the pile, one step at a time. A browser runs code many times slower
   * until it has seen enough of it, and the first real ones would stutter.
   */
  *rehearse(): Generator<undefined, void> {
    let pile = this.scene.copy();
    const { floor, heat } = this.world, half = this.scene.halfWidth, stage = new Fireworks(this.gustKey);
    const world: Hearth = { half, floor, heat, thud: () => {}, press: (p, r) => pile.press(p, r), blast: (at, power, big) => { pile = pile.blast(at, power, big); } };
    for (let i = 0; i < REHEARSAL; i++) {
      if (i < 8 * FIREWORKS.length && i % 4 === 0) stage.add(FIREWORKS[i / 4 % FIREWORKS.length], [0.5 * half * Math.sin(i), BED_TOP + 0.2, 0]);
      for (const p of stage.pieces) {
        if (p.state === 'ready' && p.age > 0.2) p.kelvin = 900;
        else if (p.state === 'lit') p.left = Math.min(p.left, 0.2);
      }
      stage.step(world);
      pile.advance(DT);
      yield;
    }
  }

  /** The fireworks move and burn before the wood takes this step, so it feels their blasts at once. */
  private celebrate(): void {
    this.world.half = this.scene.halfWidth;
    this.fireworks.step(this.world, this.torch);
    this.sound?.celebrate(this.fireworks.cues, this.fireworks.hums, this.world.half);
    this.torch = undefined;
  }

  private coals(x: number, y: number): { z: number; contact: number } {
    const offset = BED_TOP - y, z = Math.max(-0.1, Math.min(0.1, offset / SLANT));
    return { z, contact: Math.abs(x) < this.scene.bedHalf ? 1 - smooth(Math.abs(offset - SLANT * z) / BED_DEPTH) : 0 };
  }

  private spatter(liquid: Liquid, x: number, y: number): void {
    // A narrow picture shows less of the hearth, so a splash takes the same share of it.
    const reach = SPATTER.reach * Math.min(1, this.scene.halfWidth / 0.4);
    for (let i = 0; i < SPATTER.drops; i++) {
      // Golden steps fill the round evenly, closest in the middle.
      const n = SPATTER.drops * this.steps + i, far = reach * (0.25 + 0.75 * (n * 0.618034 % 1)), turn = n * 2.399963;
      const px = x + far * Math.cos(turn), py = y + 0.8 * far * Math.sin(turn);
      const hit = this.scene.pick(px, py);
      if (hit) this.wood.pour(liquid, hit, SPATTER[liquid], 0.024);
      else {
        const { z, contact } = this.coals(px, py);
        if (contact) this.bed.pour(liquid, px, z, 0.5 * SPATTER[liquid] * contact, 0.06);
      }
    }
  }

  tap(x: number, y: number, surface: 'wood' | 'ash' = 'wood'): void {
    if (surface === 'wood') this.sound?.tap(x);
    else this.sound?.brush(x, 0.45);
    // A negative count scuffs the powder without throwing sparks, even in hot gas.
    this.knocks.push({ x, y, sparks: surface === 'ash' ? -18 : TAP_SPARKS });
  }

  /** Blows on the coals at `x` for the next fixed step. Call again while the breath lasts. */
  blow(x: number): void {
    this.breath.x = x;
    this.blowing = true;
  }

  private breathe(step: Float32Array): void {
    const { breath } = this;
    breath.force += (Number(this.blowing) - breath.force) * DT / BREATH_BUILDS;
    this.blowing = false;
    if (breath.force < 0.01) breath.force = 0;
    const { x, force } = breath;
    step[STEP.breath] = x;
    step[STEP.breath + 1] = force;
    if (!force) return;
    this.bed.blow(x, WAKE * DT * force);
    if (this.steps % 8) return;
    const rng = new Rng(placeSeed(this.hearth, this.steps, 11));
    const at = x + rng.uniform(-0.1, 0.1);
    const sparks = Math.round(3 * force * this.bed.at(at, 0) * rng.uniform(0, 1));
    if (sparks) this.knocks.push({ x: at, y: BED_TOP, sparks });
  }

  /** The step's largest knocks scuff the ash before the sparks clear their slots. */
  private throwKnocks(): void {
    this.knocks.push(...this.scene.knocks.splice(0));
    // A block of char that drops any way kicks a spark or two out of the coals.
    for (const { at: [x, , z], height } of this.renderer.landed()) {
      if (height > 0.02) this.knocks.push({ x, y: this.scene.bedBase(x, z) - SLANT * z, sparks: height > 0.05 ? 2 : 1 });
    }
    const rub = this.scene.scrape;
    if (rub && !this.knocks.length) {
      // Show the scrape at the surface, above the sunken contact.
      const { x, z, power } = rub;
      this.knocks.push({ x, y: this.scene.bedBase(x, z) - SLANT * z, sparks: -Math.min(1.8, 0.32 * power) });
    }
    if (!this.knocks.length) return;
    const slots = new Float32Array(3 * KNOCK_SLOTS);
    this.knocks.sort((a, b) => b.sparks - a.sparks).slice(0, KNOCK_SLOTS)
      .forEach((k, i) => slots.set([k.x, k.y, k.sparks], 3 * i));
    this.knocks = [];
    this.k.device.queue.writeBuffer(this.particles.sparks, 16, slots);
  }

  /** A contact supplies both ends. A hovering mouse continues from the last step. */
  stir(x: number, y: number, from?: { x: number; y: number }): void {
    if (from) {
      this.stroke = { ...from, toX: x, toY: y, once: true };
      return;
    }
    const p = this.stroke;
    if (!p || Math.hypot(x - p.x, y - p.y) > 0.18) {
      this.stroke = { x, y, toX: x, toY: y };
    } else {
      p.toX = x;
      p.toY = y;
    }
  }

  private writeStep(params: Params): void {
    const f = this.volume.grid;
    const s = f.step;
    const si = f.stepInt;
    const su = f.stepUint;
    const t = this.steps * DT;
    const w = this.weather;
    s[STEP.wind0] = w.wind0;
    s[STEP.wind1] = w.wind1;
    s[STEP.chimney] = Math.min(Math.max(params.chimney, 0), 1);
    s[STEP.eddyAmp] = STIR * w.unrest * EDDY_SIZE;
    s[STEP.eddyLeft] = (-0.5 * f.nx * f.h) / EDDY_SIZE;
    s[STEP.eddyStep] = f.h / EDDY_SIZE;
    split((t * EDDY_RISE) / EDDY_SIZE, s, si, STEP.eddyTi, STEP.eddyTf);
    s[STEP.eddyReach] = EDDY_REACH * f.ny;
    s[STEP.release] = w.release;
    const full = this.reach();
    const first = Math.min(FIRST_REACH, full);
    const reach = first + (full - first) * caught(this.age);
    s[STEP.reach] = reach;
    s[STEP.drift] = w.drift;
    split(t / PATCH_LIFE, s, si, STEP.patchTi, STEP.patchTf);
    split(t / VENT_LIFE, s, si, STEP.ventTi, STEP.ventTf);
    split(t / PUFF_LIFE, s, si, STEP.puffTi, STEP.puffTf);
    s[STEP.sparks] = params.sparks;
    split(t / 0.3, s, si, STEP.gust0i, STEP.gust0f);
    split(t / 1.0, s, si, STEP.gust1i, STEP.gust1f);
    split(t / 3.0, s, si, STEP.gust2i, STEP.gust2f);
    s[STEP.wander] = WANDER * fbm(this.wanderKey, t / WANDER_LIFE, 2);
    const landing = this.flight.step(this.hand), { sending } = this.flight;
    this.hand = undefined;
    su[STEP.sent] = sending ? TOOL[sending.tool] : 0;
    if (sending) {
      s[STEP.hand] = sending.x;
      s[STEP.hand + 1] = sending.y;
      su[STEP.spurt] = sending.id;
    }
    su[STEP.tool] = s[STEP.steam] = s[STEP.contact] = 0;
    s[STEP.half] = this.scene.halfWidth;
    // Two tools can land at once just after a change. The wood takes both, and the air follows the new one.
    let sprayContact = 0;
    for (const stream of landing) {
      const { tool, x, y } = stream;
      const { contact, steam } = this.land(tool, x, y, reach);
      // A previous press can still be landing while the nozzle sends the next stream.
      if (stream === sending) sprayContact = contact;
      this.sound?.land(tool, x, contact, steam);
      if (this.fireworks.active) {
        if (tool === 'torch') this.torch = { x, y };
        else if (tool === 'water') this.fireworks.douse(x, y, 0.075);
      }
      su[STEP.tool] = TOOL[tool];
      s[STEP.aim] = x;
      s[STEP.aim + 1] = y;
      s[STEP.contact] = contact;
      s[STEP.steam] = steam;
    }
    this.breathe(s);
    s[STEP.flow] = this.wood.step(t, reach, w.release * VENTS * FUEL_DEPTH, s[STEP.wander]) / FUEL_DEPTH;
    // Steam shares the spray's mist, but only where the drying face is visible.
    const { drying, evaporated } = this.wood;
    if (drying && !landing.length) {
      const { log, third, owner, radius } = drying;
      const { a, b } = log;
      // Three fixed sources would leave a row of evenly spaced plumes.
      const u = (third + 0.5 + 0.42 * noise(this.wanderKey, t * 3, owner)) / 3;
      const x = a[0] + u * (b[0] - a[0]);
      const z = a[2] + u * (b[2] - a[2]);
      const at = a[1] + u * (b[1] - a[1]) - SLANT * z + 0.5 * radius;
      const face = this.scene.pick(x, at);
      if (face?.log === log && Math.min(2, Math.floor(3 * face.u)) === third) {
        s[STEP.aim] = x;
        s[STEP.aim + 1] = at;
        s[STEP.steam] = 0.75 * evaporated / (evaporated + 0.4);
      }
    }
    this.dark = s[STEP.flow] > FAINT ? 0 : this.dark + DT;
    this.runoff.step(this.scene, this.wood, this.bed, reach);
    if (this.bed.step(this.scene, this.wood)) f.updateBank(this.k.device, this.bed);
    this.writeWood();
    const { hiss, drip, flares } = this.runoff;
    s.set(hiss ? [hiss.x, shown(hiss), hiss.amount] : [0, 0, 0], STEP.hiss);
    const seen = drip && this.sees(drip);
    s.set(seen ? [drip.x, shown(drip), drip.left, TOOL[drip.liquid]] : [0, 0, 0, 0], STEP.drip);
    su[STEP.burning] = flares.length;
    flares.forEach(({ x, y, z, amount }, i) => s.set([x, y, z, amount], STEP.flares + 4 * i));
    const gusts = this.fireworks.active ? this.fireworks.gusts : [];
    su[STEP.bigGusts] = 0;
    for (let i = 0; i < MAX_GUSTS; i++) {
      const gust = gusts[i];
      if (gust?.big) su[STEP.bigGusts] |= 1 << i;
      s.set(gust ? [...gust.at, gust.power] : [0, 0, 0, 0], STEP.gusts + 4 * i);
    }
    s[STEP.gustAmp] = (GUST_STILL + w.unrest) * (0.7 + 0.3 * fbm(this.gustKey, t / GUST_STRENGTH_LIFE, 2));
    const keys = [this.life.patches, this.life.vents, this.life.puffs, this.life.eddies, this.gustKey, this.wanderKey];
    for (let i = 0; i < keys.length; i++) {
      su[STEP.keys + 2 * i] = keys[i][0];
      su[STEP.keys + 2 * i + 1] = keys[i][1];
    }
    const p = this.stroke;
    if (p && (p.x !== p.toX || p.y !== p.toY)) {
      s.set([p.x, p.y, p.toX - p.x, p.toY - p.y], STEP.stroke);
      p.x = p.toX;
      p.y = p.toY;
    } else {
      s[STEP.stroke + 2] = s[STEP.stroke + 3] = 0;
    }
    if (p?.once) this.stroke = undefined;
    this.sound?.step(s, this.scene, this.wood, this.bed, sending, sprayContact, su[STEP.burning], this.dark);
    const stirred = this.scene.logs.length || landing.length || sending || this.runoff.active || this.breath.force || this.fireworks.burning || s[STEP.stroke + 2] || s[STEP.stroke + 3];
    this.calm = stirred ? 0 : this.calm + DT;
    su[STEP.listen] = this.sound?.bursts.listen(this.resting ? 0 : params.sparks) ?? 0;
  }

  /** Whether no wood stands in front of a point. */
  private sees(at: { x: number; y: number; z: number }): boolean {
    const front = this.scene.pick(at.x, shown(at));
    return !front || front.point[2] < at.z + 0.01;
  }

  /** Advances the fire by `dt` seconds of the viewer's clock, at most `most` steps. */
  advance(dt: number, params: Params, most: number, regular = 1): number {
    const aim = Math.min(Math.max(params.spread, 0), 1);
    if (this.steps === 0) this.spread = aim;
    const steps = this.clock.take(dt, most, regular);
    for (let remaining = steps; remaining > 0; remaining--) {
      this.beforeStep?.(remaining);
      // A bed that could not widen under a hand does so now.
      const { width, height, spread, bedHalf } = this.scene;
      if (!this.holding && (spread !== aim || this.scene.reach(aim) > bedHalf)) this.fit(width, height, this.rows, aim);
      this.stepOnce(params, aim, remaining === 1);
    }
    return steps;
  }

  /** How far the display has come from the last step toward the next, 0 to 1. */
  get alpha(): number {
    return this.clock.alpha;
  }

  /** The `last` step a display's frame asks for is the one it shows. */
  private stepOnce(params: Params, aim: number, last: boolean): void {
    // They hold still until they can be seen.
    if (this.fireworks.active && this.renderer.show) this.celebrate();
    // A grip can be previewed and cancelled without ever moving the support.
    if (this.changed && this.poses.picked !== undefined && (this.holding || this.exits.includes(this.poses.picked))) {
      const lifted = this.scene.logs.find(l => l.grain === this.poses.picked);
      if (lifted) {
        this.handMotion = true;
        this.renderer.disturb(lifted);
      }
    }
    let moving = this.settle() || this.changed;
    // Once the pile rests, a later collapse belongs to the fire.
    if (!moving) this.handMotion = false;
    this.wood.pace = gasPerMeter(params.burn) / gasPerMeter(STEADY);
    let next = this.wood.proceed(this.scene, moving, this.steps * DT, this.holding, this.exits);
    if (next === this.scene && !moving && !this.holding && this.steps && this.steps % 60 === 0) {
      next = this.wood.tend(this.scene, this.steps * DT, grain => {
        const { contacts } = this.scene.loads().find(l => l.log.grain === grain)!;
        const holds = contacts.filter(c => c.force > 0);
        this.fade(grain, {
          supports: this.scene.logs.filter(l => holds.some(c => c.other === l.grain)),
          onBed: holds.some(c => c.other === undefined),
          holds: holds.map(c => c.u),
          pressed: contacts.some(c => c.force < 0),
        });
      });
    }
    moving ||= next !== this.scene;
    this.scene = next;
    if (moving) this.wood.layout(this.scene, this.holding, this.steps * DT);
    this.changed = false;
    // The opening's clock runs with the steps, so the same steps give the same fire
    // however many a display's frame asks for at once.
    cpu?.open('weather');
    this.age += DT;
    const t = this.steps * DT;
    this.spread += Math.min(Math.max(aim - this.spread, -SPREAD_RATE * DT), SPREAD_RATE * DT);
    this.life.weather(t, kindled(this.age), params.burn, params.draft, this.weather);
    this.writeStep(params);
    cpu?.close();

    cpu?.open('encode');
    const encoder = this.k.device.createCommandEncoder();
    // Drawing the wood costs the most of a step, so a slow frame that catches up draws it once.
    // A piece about to leave fades from the pixels drawn here.
    if ((moving || this.poses.behind) && this.poses.update(this.scene, false, last || !!this.exits.length)) {
      this.renderer.disturb(this.handMotion ? 'hand' : 'fire');
      if (this.poses.bounds[0]) this.volume.move(encoder);
      if (!this.poses.behind) this.renderer.move(encoder, this.scene, this.poses);
    }
    if (!this.holding && !this.poses.behind) this.poses.picked = undefined;
    this.poses.tick = this.steps + 1;
    this.throwKnocks();
    const air = !this.resting || this.steps % LULL === 0;
    this.volume.step(encoder, this.passes, air);
    this.renderer.project(encoder, this.passes, this.reach(), this.volume, true, air);
    this.volume.sparks(encoder, this.passes);
    if (this.fireworks.active) this.renderer.show?.step(encoder, this.passes, this.volume, this.fireworks, this.showSeed);
    const reading = this.sound?.bursts.copy(this.k.device, encoder, this.particles.sparks);
    this.k.device.queue.submit([encoder.finish()]);
    reading?.submitted();
    cpu?.close();
    if (this.exits.length) this.leave();

    this.steps++;
  }

  /** What shows of a piece that left fades. One wholly out of sight just goes. */
  private leave(): void {
    for (const grain of this.exits) {
      const log = this.scene.logs.find(l => l.grain === grain);
      if (!log) continue;
      this.fade(grain);
      this.scene = this.scene.remove(grain, 'hand');
    }
    this.exits.length = 0;
    this.tend(this.scene, this.holding);
  }
}
