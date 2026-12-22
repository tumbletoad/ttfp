import { EmberBed } from './bed';
import { BED_DEPTH, BED_TOP, FUEL_DEPTH, SLANT, VIEW_HEIGHT } from './camera';
import { DEPTH_CELLS, DT, Grid, PARTICLE_FLOATS, STEP, TOOL } from './grid';
import { EDDY_RISE, EDDY_SIZE, gasPerMeter, Life, PATCH_LIFE, PUFF_LIFE, type Params, STEADY, STIR, VENTS, VENT_LIFE, type Weather } from './life';
import { Clock } from './pace';
import type { Renderer } from './render';
import { Letter } from './letter';
import type { Marshmallow } from './roast';
import { type Key, Rng, fbm, placeSeed } from './rng';
import { crumble, lasts } from './crumble';
import { type Hit, type Knock, type Log, MARGIN, type Opening, Scene, smooth } from './scene';
import { type Tool, Wood } from './wood';
import { Poses } from './poses';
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
/** How far the patterns of the wood's gas slide along the bed, meters, and over how long. */
const WANDER = 0.3;
const WANDER_LIFE = 60;
/** Gusts blow even in still air, at this share of a restless room's, and their strength wanders over this long, seconds. */
const GUST_STILL = 0.4;
const GUST_STRENGTH_LIFE = 10;
/** The spark header's slots for bursts: x, y and a count each, from float 4. */
const KNOCK_SLOTS = 4;
const TAP_SPARKS = 6;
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

/** The grid for a canvas of `w` by `h` with up to `rows` rows that fit the storage buffer and 3D textures. */
export function gridWithin(w: number, h: number, rows: number, limit: number, max3D = 2048): [number, number] | undefined {
  for (let r = gridFor(w, h, Math.min(rows, 2 * max3D))[1]; r >= 2 * GRID_STEP; r -= GRID_STEP) {
    const [nx, ny] = gridFor(w, h, r);
    if (Math.max(nx / 2, ny / 2, DEPTH_CELLS) <= max3D && Grid.bytes(nx, ny) <= limit) return [nx, ny];
  }
  return undefined;
}

function split(x: number, out: Float32Array, int: Int32Array, i: number, f: number): void {
  const n = Math.floor(x);
  int[i] = n;
  out[f] = x - n;
}

export type SavedFire = ReturnType<Fire['save']>;
export type Tending = Pick<Wood, 'autoFeed' | 'target' | 'autoKind' | 'clearSpent'>;

export class Fire {
  opening: Opening;
  onKindle?: () => void;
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
  /** Which way hot gas rises in the picture, radians clockwise from its top. It eases there over a quarter second. */
  up = 0;
  private leaning = 0;
  volume: Volume;
  private readonly sparkBuffer: GPUBuffer;
  private spread: number;
  age = 0;
  steps = 0;
  private readonly clock = new Clock();
  private stroke?: { x: number; y: number; toX: number; toY: number; once?: boolean };
  private tip?: { tool: Tool; x: number; y: number; hit?: Hit; steam?: number };
  /** Where a breath lands along the bed, and how hard it blows, from 0 to 1. */
  private readonly breath = { x: 0, force: 0 };
  private blowing = false;
  /** Bursts the wood threw since the last step. */
  private knocks: Knock[] = [];
  private readonly weather: Weather = { release: 0, wind0: 0, wind1: 0, unrest: 0, drift: 0 };

  constructor(
    private readonly k: Kernels, private readonly renderer: Renderer, private readonly passes: Passes,
    seed: Key, private rows: number, params: Params, start: Opening | SavedFire = 'stack',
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
    this.wood = new Wood(this.life.patches);
    this.wood.bedHeat = (x, z) => this.bed.at(x, z);
    // A hit belongs to the face the hand saw. Divide its dose with the wood.
    this.wood.beforeSplit = grain => {
      const tip = this.tip;
      if (tip?.hit?.log.grain === grain) tip.steam = this.wood.spray(tip.tool, tip.hit);
    };
    if (typeof start === 'string') {
      this.opening = start;
      this.scene = new Scene(this.hearth, w, h, this.spread, start);
    } else {
      this.opening = start.opening;
      this.steps = start.steps;
      this.wood.restore(start.wood);
      this.bed.restore(start.bed);
      this.scene = Scene.restore(this.hearth, start.scene).fit(w, h, this.spread);
    }
    if (this.opening === 'unlit') this.wood.autoFeed = false;
    // A saved fire that fails to come back stops above, before it holds any graphics memory.
    const device = k.device;
    this.sparkBuffer = device.createBuffer({ size: 4 * PARTICLE_FLOATS, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.sparkBuffer, 0, new Uint32Array([sparksSeed || 1]));
    this.poses = new Poses(device, this.wood);
    if (this.opening === 'unlit') this.poses.kindledAt = Infinity;
    this.volume = new Volume(k, nx, ny, this.sparkBuffer, this.poses.wood);
    this.layout();
    this.submit('ground', pass => this.volume.layout(pass, this.poses));
    renderer.setGrid(this.volume.grid, this.scene, this.sparkBuffer, this.bed);
    renderer.setScene(this.scene, this.poses);
  }

  /** The wood and coals as plain data, to burn on in another page. The gas starts over. */
  save() {
    const scene = this.scene.save();
    return { opening: this.opening, steps: this.steps, scene, wood: this.wood.save(scene.logs), bed: this.bed.save() };
  }

  destroy(): void {
    this.volume.destroy();
    this.sparkBuffer.destroy();
    this.poses.destroy();
  }

  private gridFits(w: number, h: number, rows: number): [number, number] {
    const limits = this.k.device.limits;
    const bytes = Math.min(limits.maxStorageBufferBindingSize, limits.maxBufferSize);
    const fits = gridWithin(w, h, rows, bytes, limits.maxTextureDimension3D);
    if (!fits) throw new Error('This graphics device cannot hold even the smallest grid of the fire.');
    return fits;
  }

  /** Whether any wood still gives off gas. */
  get burning(): boolean {
    return this.volume.grid.step[STEP.flow] > 0;
  }

  get tending(): Tending {
    const { autoFeed, target, autoKind, clearSpent } = this.wood;
    return { autoFeed, target, autoKind, clearSpent };
  }

  set tending(options: Tending) {
    if (options.autoFeed) this.kindle();
    Object.assign(this.wood, options);
  }

  /** Begin heating the pile in place, even if a piece is still settling. */
  kindle(): void {
    if (this.opening !== 'unlit') return;
    this.opening = 'embers';
    this.poses.kindledAt = this.steps;
    this.tap(0, BED_TOP);
    this.onKindle?.();
  }

  /** Accept the last proposal before the next fixed step. */
  tend(scene: Scene, holding = false, picked?: number): void {
    if (picked !== undefined) this.poses.picked = picked;
    if (!holding) this.handMotion = true;
    if (scene.logs.length < this.scene.logs.length) {
      const live = new Set(scene.logs.map(l => l.grain));
      for (const log of this.scene.logs) if (!live.has(log.grain)) this.renderer.disturb(log);
    }
    this.knocks.push(...scene.knocks.splice(0));
    if (this.holding && !holding) this.wood.release(scene, this.steps * DT);
    this.holding = holding;
    const { width, height, spread } = this.scene;
    this.scene = scene.width === width && scene.height === height && scene.spread === spread
      ? scene : scene.fit(width, height, spread);
    this.changed = true;
  }

  /** The hand carried a piece out of the picture. It goes once the next step has drawn it there. */
  depart(scene: Scene, grain: number): void {
    this.tend(scene);
    this.exits.push(grain);
  }

  /** Take a piece from the picture in the pose last drawn, before it leaves the scene. A spent one falls apart into the coals. */
  private fade(grain: number, spent?: { supports: Log[]; onBed: boolean; holds: number[]; pressed: boolean }): void {
    const log = this.shown?.get(grain) ?? this.poses.logs.find(l => l.grain === grain);
    const left = this.wood.remnant(grain);
    if (!log || !left) return;
    const crumbs = spent && crumble(log, (x, z) => this.scene.bedBase(x, z), spent.holds, spent.pressed);
    this.renderer.fade(this.scene, log, left.slot, left.state, crumbs ? lasts(crumbs) : LEAVE_FADE, spent?.supports, spent?.onBed, crumbs);
  }

  sweepSpent(x: number, y: number): boolean {
    return this.renderer.sweepSpent(this.scene, x, y);
  }

  chop(hit: Hit): 'short' | 'full' | undefined {
    const seconds = this.steps * DT;
    // Add and chop can arrive between two ticks. The new piece needs its own fuel before division.
    if (this.changed) this.wood.layout(this.scene, false, seconds);
    const next = this.wood.chop(this.scene, hit, seconds);
    if (typeof next === 'string') return next;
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
    this.k.device.queue.writeBuffer(this.poses.wood, 0, this.wood.data);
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
        this.volume = new Volume(this.k, nx, ny, this.sparkBuffer, this.poses.wood);
      }
    }
    cpu?.open('scene');
    const before = this.scene;
    if (resized || before.spread !== spread) this.scene = before.fit(w, h, spread);
    // Narrowing the fire leaves the bed and its wood in place.
    const redraw = resized || this.scene.bedHalf > before.bedHalf || (old !== this.volume && !!this.poses.shown);
    if (redraw) {
      this.layout();
      this.changed = false;
    }
    cpu?.close();
    if (old !== this.volume) this.renderer.setGrid(this.volume.grid, before, this.sparkBuffer, this.bed, this.spread);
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
    this.tip = undefined;
    if (this.fit(w, h, rows) && this.age) this.project();
  }

  /** Undo changes the pile under a live fire. Keep the flames and the moving air above it. */
  keepFlames(from: Fire): void {
    if (!from.age) return;
    this.age = from.age;
    this.poses.kindledAt = from.poses.kindledAt;
    this.leaning = from.leaning;
    this.submit('resample', pass => this.volume.adopt(pass, from.volume));
    this.project();
  }

  private project(): void {
    const encoder = this.k.device.createCommandEncoder();
    this.renderer.project(encoder, this.passes, this.reach(), this.volume, false);
    this.k.device.queue.submit([encoder.finish()]);
  }

  stopStirring(): void {
    this.stroke = undefined;
  }

  /** One dab in picture metres for the next fixed step. Sample again while held. */
  spray(tool: Tool, x: number, y: number): void {
    // Pick before the next physics step can uncover a different piece.
    let hit = this.scene.pick(x, y, this.shown);
    // Grains fall through the flames onto what lies below.
    if (tool === 'copper') while (!hit && y > BED_TOP) hit = this.scene.pick(x, y -= 0.01, this.shown);
    this.tip = Math.abs(x) <= this.scene.halfWidth && y >= 0 && y <= VIEW_HEIGHT ? { tool, x, y, hit } : undefined;
    if (this.tip && (tool === 'torch' || tool === 'fuel')) this.kindle();
  }

  /** What the hand holds up to the heat, if anything. */
  get marshmallow(): Marshmallow | undefined {
    return this.renderer.marshmallow;
  }

  set marshmallow(held: Marshmallow | undefined) {
    this.renderer.marshmallow = held;
  }

  get letter(): Letter | undefined {
    return this.renderer.sheet?.letter;
  }

  /** Puts a letter in the hand, or takes it back. */
  post(text?: string, at = { x: 0, y: 0 }): void {
    this.renderer.post(text === undefined ? undefined : new Letter(at, [this.steps, text.length]), text);
  }

  tap(x: number, y: number, surface: 'wood' | 'ash' = 'wood'): void {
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
    this.k.device.queue.writeBuffer(this.sparkBuffer, 16, slots);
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
    this.leaning += (this.up - this.leaning) * -Math.expm1(-4 * DT);
    s[STEP.up] = Math.sin(this.leaning);
    s[STEP.up + 1] = Math.cos(this.leaning);
    split(t / 0.3, s, si, STEP.gust0i, STEP.gust0f);
    split(t / 1.0, s, si, STEP.gust1i, STEP.gust1f);
    split(t / 3.0, s, si, STEP.gust2i, STEP.gust2f);
    s[STEP.wander] = WANDER * fbm(this.wanderKey, t / WANDER_LIFE, 2);
    const tip = this.tip;
    this.tip = undefined;
    su[STEP.tool] = tip ? TOOL[tip.tool] : 0;
    s[STEP.steam] = tip?.steam ?? 0;
    if (tip) {
      s[STEP.aim] = tip.x;
      s[STEP.aim + 1] = tip.y;
      const { hit } = tip;
      if (hit) {
        if (this.scene.logs.some(l => l.grain === hit.log.grain)) s[STEP.steam] = this.wood.spray(tip.tool, hit);
      } else if (tip.tool !== 'fuel' && tip.tool !== 'copper' && Math.abs(tip.x) < this.scene.bedHalf) {
        const offset = BED_TOP - tip.y;
        const z = Math.max(-0.1, Math.min(0.1, offset / SLANT));
        const contact = 1 - smooth(Math.abs(offset - SLANT * z) / BED_DEPTH);
        // Negative asks the projection to check for exposed, glowing coals.
        if (contact && tip.tool === 'water') s[STEP.steam] = -smooth((contact * this.bed.at(tip.x, z) - 0.1) / 0.9);
        if (contact) this.bed.disturb(tip.x, z, (tip.tool === 'water' ? -1.6 : 2) * DT * contact);
      }
    }
    this.breathe(s);
    const held = this.marshmallow;
    held?.step(this.bed.at(held.x, 0), DT);
    s.set(held?.burning ? [held.x, held.y, 0.036, 1] : [0, 0, 0, 0], STEP.flare);
    const { letter } = this;
    if (letter) {
      letter.step({
        coals: (x, z) => this.bed.at(x, z),
        ground: (x, z) => {
          const { y, log, u } = this.scene.top(x, z);
          return { y, kelvin: log && this.wood.material(log.grain).parts[Math.min(2, Math.floor(3 * u))].kelvin };
        },
      }, DT);
      const { blaze: { x, y, reach, power }, dust } = letter;
      if (power > 0) s.set([x, y, reach, power], STEP.flare);
      if (dust) this.knocks.push({ ...dust, sparks: 1 });
      if (letter.gone) this.post();
    }
    // While laying the fire, keep gravity and contact but put off heat from the bed.
    const waiting = this.opening === 'unlit';
    const supply = waiting ? 0 : w.release * VENTS * FUEL_DEPTH;
    s[STEP.flow] = this.wood.step(t, waiting ? 0 : reach, supply, s[STEP.wander]) / FUEL_DEPTH;
    // Let boiling wood borrow one mist slot when the spray is idle.
    const { drying, evaporated } = this.wood;
    if (drying && !tip) {
      const { x, y, z, radius } = drying;
      const at = y - SLANT * z;
      const face = this.scene.pick(x, at);
      if (face && this.wood.material(face.log.grain).parts.includes(drying)) {
        s[STEP.aim] = x;
        s[STEP.aim + 1] = at + 0.5 * radius;
        s[STEP.steam] = 0.75 * evaporated / (evaporated + 0.4);
      }
    }
    if (this.bed.step(this.scene, this.wood, waiting)) f.updateBank(this.k.device, this.bed);
    this.k.device.queue.writeBuffer(this.poses.wood, 0, this.wood.data);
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
  }

  /** Advances the fire by `dt` seconds of the viewer's clock, at most `most` steps. */
  advance(dt: number, params: Params, most: number, regular = 1): number {
    const aim = Math.min(Math.max(params.spread, 0), 1);
    if (this.steps === 0) this.spread = aim;
    const steps = this.clock.take(dt, most, regular);
    for (let remaining = steps; remaining > 0; remaining--) {
      this.beforeStep?.(remaining);
      // Keep the widest layout for cancellation while the flame reach still follows aim.
      if (this.scene.spread !== aim && (!this.holding || aim > this.scene.spread)) {
        cpu?.open('fit');
        this.fit(this.scene.width, this.scene.height, this.rows, aim);
        cpu?.close();
      }
      this.stepOnce(params, aim);
    }
    return steps;
  }

  /** How far the display has come from the last step toward the next, 0 to 1. */
  get alpha(): number {
    return this.clock.alpha;
  }

  private stepOnce(params: Params, aim: number): void {
    // A grip can be previewed and cancelled without ever moving the support.
    if (this.changed && this.poses.picked !== undefined && (this.holding || this.exits.includes(this.poses.picked))) {
      const lifted = this.scene.logs.find(l => l.grain === this.poses.picked);
      if (lifted) {
        this.handMotion = true;
        this.renderer.disturb(lifted);
      }
    }
    let moving = this.scene.advance(DT, this.exits) || this.changed;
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
    this.life.weather(t, kindled(this.age), params, this.weather);
    this.writeStep(params);
    cpu?.close();

    cpu?.open('encode');
    const encoder = this.k.device.createCommandEncoder();
    if (moving && this.poses.update(this.scene)) {
      this.renderer.disturb(this.handMotion ? 'hand' : 'fire');
      if (this.poses.bounds[0]) this.volume.move(encoder);
      this.renderer.move(encoder, this.scene, this.poses);
    }
    if (!this.holding) this.poses.picked = undefined;
    this.poses.tick = this.steps + 1;
    this.throwKnocks();
    this.volume.step(encoder, this.passes);
    this.renderer.project(encoder, this.passes, this.reach(), this.volume, true);
    this.volume.sparks(encoder, this.passes);
    this.renderer.roaster?.feel(encoder, this.volume.grid);
    this.renderer.sheet?.feel(encoder, this.volume.grid);
    this.k.device.queue.submit([encoder.finish()]);
    this.renderer.roaster?.felt();
    this.renderer.sheet?.felt();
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
    this.changed = true;
  }
}
