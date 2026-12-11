// The fire, as src/fire/mod.rs: it lays the hearth into the grid, opens like the first
// shot of a film, and steps the side views, the front view and the sparks at a fixed
// 60 Hz. All of it runs on the GPU. This side keeps the clock, the slow weather, and
// the changes of layout.

import { bindable, DT, DEPTH, Grid, Kernels, STEP } from './grid';
import { EDDY_RISE, EDDY_SIZE, Life, PATCH_LIFE, PUFF_LIFE, type Params, STIR, VENTS, VENT_LIFE, type Weather } from './life';
import { type Key, Rng, fbm } from './rng';
import { MARGIN, Scene, VIEW_HEIGHT, burningLength } from './scene';
import { cpu } from './profile';
import type { Passes } from './timing';
import { Volume, type VolumeOptions } from './volume';

const SPREAD_RATE = 0.15;
const LAYING = 1;
const LAYING_QUENCH = 12;
const FIRST_REACH = 0.15;
const KNEE_SHARE = 0.7;
const KNEE = 1.5;
const CAUGHT = 4;
const KINDLING = 3;
const KINDLED = 8;
const NARROWEST = 0.1;
/**
 * Mean speed at which the chimney draws the gas up out of the picture, m/s: the
 * terminal's 0.5 through a throat as wide as the hearth, and harder through a narrow
 * one, which then gathers the flames toward the middle.
 */
const DRAW_WIDE = 0.5;
const DRAW_NARROW = 1.0;
const DRAFT_EASE = 60;
const EDDY_REACH = 0.5;
const STRETCH = DEPTH;
/** Side view slices: cells across and up, and their size. */
const SIDE: [number, number, number] = [40, 36, 0.0125];
/**
 * Solver steps of the front view per 1/60 s step of the fire. At one, gas rising out of
 * a gap moves several centimeters a step, and some flame columns carry a chain of
 * beads that many centimeters apart. The side views keep the step they were tuned at.
 */
const SUBSTEPS = Number(new URLSearchParams(globalThis.location?.search ?? '').get('substeps') ?? 2);
/** Grid sizes are multiples of this, so the multigrid can halve them six times. */
export const GRID_STEP = 64;
const SPARK_SLOTS = 256;
/** How far the patterns of the wood's gas slide along the bed, meters, and over how long. */
const WANDER = 0.3;
const WANDER_LIFE = 60;
/** Gusts blow even in still air, at this share of a restless room's, and their strength wanders over this long, seconds. */
const GUST_STILL = 0.4;
const GUST_STRENGTH_LIFE = 10;
const SPARK_FLOATS = 16 + SPARK_SLOTS * 48;

export const OPENING = KINDLED;

/** How far the flames have caught across the bed `age` seconds into the opening. */
export function caught(age: number): number {
  const slope = (2 * (1 - KNEE_SHARE)) / (CAUGHT - KNEE);
  if (age < KNEE) {
    const s = Math.max(age, 0) / KNEE;
    return KNEE_SHARE * s * s * (3 - 2 * s) + slope * KNEE * s * s * (s - 1);
  }
  const left = 1 - Math.min((age - KNEE) / (CAUGHT - KNEE), 1);
  return 1 - (1 - KNEE_SHARE) * left * left;
}

/** The share of its intensity the fire burns at `age` seconds into the opening. */
export function kindled(age: number): number {
  const top = 1 / (KINDLED - KINDLING);
  const t = Math.min(Math.max(age, 0), KINDLED);
  if (t < KINDLING) return (0.5 * top * t * t) / KINDLING;
  if (t < KINDLED - KINDLING) return top * (t - 0.5 * KINDLING);
  return 1 - (0.5 * top * (KINDLED - t) ** 2) / KINDLING;
}

/** The columns of a chimney's throat as wide as `chimney` asks, over the middle. */
function throat(nx: number, chimney: number): [number, number] {
  const half = 0.5 * nx * (NARROWEST + (1 - NARROWEST) * chimney);
  const first = Math.min(Math.max(Math.ceil(0.5 * nx - half - 0.5), 0), Math.max(Math.floor(nx / 2) - 1, 0));
  return [first, nx - first];
}

/** The simulation grid for a canvas of `w` by `h` pixels with `rows` rows of cells. */
export function gridFor(w: number, h: number, rows: number): [number, number] {
  const ny = Math.max(GRID_STEP * 2, Math.round(rows / GRID_STEP) * GRID_STEP);
  const span = w / h + (2 * MARGIN) / VIEW_HEIGHT;
  const nx = Math.ceil((span * ny) / GRID_STEP) * GRID_STEP;
  return [nx, ny];
}

/** The grid for a canvas of `w` by `h` with up to `rows` rows whose buffer holds within `limit` bytes, fewer rows if it must. */
export function gridWithin(w: number, h: number, rows: number, limit: number): [number, number] | undefined {
  for (let r = gridFor(w, h, rows)[1]; r >= 2 * GRID_STEP; r -= GRID_STEP) {
    const [nx, ny] = gridFor(w, h, r);
    if (Grid.bytes(nx, ny, 1, true) <= limit) return [nx, ny];
  }
  return undefined;
}

function split(x: number, out: Float32Array, int: Int32Array, i: number, f: number): void {
  const n = Math.floor(x);
  int[i] = n;
  out[f] = x - n;
}

export class Fire {
  readonly life: Life;
  readonly hearth: Key;
  readonly sparksSeed: number;
  /** Keys of the gusts and of the wandering of the wood's gas, from the life's own keys. */
  private readonly gustKey: Key;
  private readonly wanderKey: Key;
  scene: Scene;
  private fuelScene: Scene;
  front: Grid;
  sides: Grid;
  /** The 3D solver, when the page asks for it: it steps in place of the front view's solver and the side views. */
  volume?: Volume;
  readonly sparkBuffer: GPUBuffer;
  private readonly sceneBuffers = new Map<Scene, GPUBuffer>();
  private g2: {
    none: GPUBindGroup;
    sides: GPUBindGroup;
    front: GPUBindGroup;
    sparks: GPUBindGroup;
  };
  private readonly dummy2: GPUBuffer;
  spread: number;
  aim: number;
  private fed: number;
  age = 0;
  steps = 0;
  private pending = 0;
  private handover = 1;
  private chimney: number;
  private opened: number;
  private easing = 0;
  private draftF = 1;
  /** Seconds the picture has faded from the hearth shown before the layout changed, or none. */
  fading: number | undefined;
  private laidFor = -1;
  private unlaid = false;
  unrest = 0;
  readonly weather: Weather = { release: 0, flaming: 0, wind0: 0, wind1: 0, unrest: 0, drift: 0 };
  private readonly opening: Params;
  /** Called whenever the hearth's picture changes, with whether it should fade in. */
  onScene: (scene: Scene, fade: boolean) => void = () => {};
  /** Called when the 3D solver moves to a volume of another size, with `performance.now()` at the move's start. */
  onVolume: (since: number) => void = () => {};
  /** Called when the front view moves to a grid of another size. */
  onGrid: (grid: Grid) => void = () => {};
  /** Called after each step, to draw its light. */
  onStep: (encoder: GPUCommandEncoder) => void = () => {};

  constructor(private readonly k: Kernels, seed: Key, private w: number, private h: number, private rows: number, params: Params, private readonly volumeOptions?: VolumeOptions) {
    const rng = new Rng(seed);
    this.life = new Life(rng);
    this.hearth = rng.next();
    this.sparksSeed = rng.next()[0];
    this.gustKey = [(this.life.eddies[0] ^ 0x85ebca6b) >>> 0, (this.life.eddies[1] ^ 0xc2b2ae35) >>> 0];
    this.wanderKey = [(this.life.patches[0] ^ 0x27d4eb2f) >>> 0, (this.life.patches[1] ^ 0x165667b1) >>> 0];
    this.spread = this.aim = this.fed = Math.min(Math.max(params.spread, 0), 1);
    this.chimney = this.opened = Math.min(Math.max(params.chimney, 0), 1);
    this.opening = { ...params };
    this.scene = new Scene(this.hearth, w, h, this.spread);
    this.fuelScene = this.scene;
    const [nx, ny] = this.gridFits(w, h, rows);
    this.front = new Grid(k, { nx, ny, batch: 1, h: VIEW_HEIGHT / ny, front: true, substeps: SUBSTEPS });
    this.sides = this.makeSides();
    const device = k.device;
    this.sparkBuffer = device.createBuffer({ size: 4 * SPARK_FLOATS, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.sparkBuffer, 0, new Uint32Array([this.sparksSeed || 1]));
    this.dummy2 = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE });
    this.g2 = this.groups();
    this.weighSides();
    this.settle(false);
    if (volumeOptions) {
      this.volume = this.newVolume(volumeOptions);
      this.volume.layout(this.sceneBuffer(this.scene));
    }
  }

  /** The side views' pressure weights, built once: their faces never change. */
  private weighSides(): void {
    this.submit('side-weights', (pass) => this.sides.weights(pass, this.g2.none));
  }

  /** Lets go of the fire's buffers once the GPU is done with them. */
  destroy(): void {
    this.volume?.destroy();
    this.front.destroy();
    this.sides.destroy();
    const bufs = [this.sparkBuffer, this.dummy2, ...this.sceneBuffers.values()];
    this.sceneBuffers.clear();
    this.k.device.queue.onSubmittedWorkDone().then(() => {
      for (const b of bufs) b.destroy();
    });
  }

  /** Lets go of the buffers of layouts no longer shown or laid into the grid. */
  private prune(): void {
    const gone: GPUBuffer[] = [];
    for (const [scene, buf] of this.sceneBuffers) {
      if (scene !== this.scene && scene !== this.fuelScene) {
        gone.push(buf);
        this.sceneBuffers.delete(scene);
      }
    }
    if (gone.length) this.k.device.queue.onSubmittedWorkDone().then(() => gone.forEach((b) => b.destroy()));
  }

  private gridFits(w: number, h: number, rows: number): [number, number] {
    const fits = gridWithin(w, h, rows, bindable(this.k.device));
    if (!fits) throw new Error('This graphics device cannot hold even the smallest grid of the fire.');
    return fits;
  }

  private makeSides(): Grid {
    const seen = 0.5 * this.w * (VIEW_HEIGHT / this.h);
    const reach = Math.max(Math.ceil(seen / STRETCH + 0.5) - 1, 1);
    const [across, up, cell] = SIDE;
    return new Grid(this.k, { nx: across, ny: up, batch: 2 * reach + 1, h: cell, front: false });
  }

  get slices(): number {
    return this.sides.batch;
  }

  private groups(): Fire['g2'] {
    const k = this.k;
    return {
      none: k.group2(k.dummyUniform, k.dummyStorage, this.dummy2),
      sides: k.group2(this.sides.gridUniform, this.sides.buffer, this.dummy2),
      front: k.group2(this.front.gridUniform, this.front.buffer, this.dummy2),
      sparks: k.group2(k.dummyUniform, k.dummyStorage, this.sparkBuffer),
    };
  }

  private sceneGroup(scene: Scene): GPUBindGroup {
    let buf = this.sceneBuffers.get(scene);
    if (!buf) {
      const data = scene.pack();
      buf = this.k.device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      this.k.device.queue.writeBuffer(buf, 0, data);
      this.sceneBuffers.set(scene, buf);
    }
    return this.k.group2(this.k.dummyUniform, this.k.dummyStorage, buf);
  }

  sceneBuffer(scene: Scene): GPUBuffer {
    this.sceneGroup(scene);
    return this.sceneBuffers.get(scene) as GPUBuffer;
  }

  /** How far from the middle the fire burns now, meters. */
  reach(): number {
    const full = this.scene.reach(this.spread);
    const first = Math.min(FIRST_REACH, full);
    return first + (full - first) * caught(this.age);
  }

  /** A change's work, in a pass of its own: `name` names it to the profile. */
  private submit(name: string, work: (pass: GPUComputePassEncoder) => void): void {
    const encoder = this.k.device.createCommandEncoder();
    const pass = encoder.beginComputePass(this.k.timeEvent ? { label: name, timestampWrites: this.k.timeEvent(name) } : undefined);
    work(pass);
    pass.end();
    this.k.device.queue.submit([encoder.finish()]);
  }

  private lay(mode: number, chimney = this.chimney): void {
    const f = this.front;
    const sealFrom = Math.min(Math.ceil(this.scene.highest / f.h) + 2, f.ny);
    const draw = DRAW_WIDE + (DRAW_NARROW - DRAW_WIDE) * (1 - chimney);
    const [first, last] = throat(f.nx, chimney);
    f.writeLay([first, last], sealFrom, mode, (draw * f.nx) / (last - first), draw);
  }

  /** Lays `scene` into the grid: its solid cells with mode 1, the sources of its wood with mode 2. */
  private ground(scene: Scene, mode: number): void {
    this.lay(mode);
    const f = this.front;
    const g = this.sceneGroup(scene);
    const sealFrom = f.lay[2];
    this.submit('ground', (pass) => {
      f.fire(pass, 'ground', g, Math.ceil(f.nx / 8), Math.ceil(f.ny / 8));
      if (mode & 1) {
        f.fire(pass, 'seal_init', this.g2.none, Math.ceil(f.nx / 8), Math.ceil(f.ny / 8));
        // In pairs, so the flood ends in the mask it began in.
        for (let i = 0; i < sealFrom + 8; i++) {
          f.fire(pass, 'seal_ping', this.g2.none, Math.ceil(f.nx / 8), Math.ceil(sealFrom / 8));
          f.fire(pass, 'seal_pong', this.g2.none, Math.ceil(f.nx / 8), Math.ceil(sealFrom / 8));
        }
      }
    });
  }

  /** Makes the sealed cells solid, and lets the chimney draw through its throat at once. */
  private setSolid(): void {
    const f = this.front;
    this.lay(0);
    this.submit('solid', (pass) => {
      f.fire(pass, 'apply_solid', this.g2.none, Math.ceil((f.nx + 1) / 8), Math.ceil((f.ny + 1) / 8));
      f.fire(pass, 'close_walls', this.g2.none, Math.ceil((f.nx + 1) / 8), Math.ceil((f.ny + 1) / 8));
    });
    this.setChimney(this.chimney, true);
    this.volume?.layout(this.sceneBuffer(this.scene));
  }

  /** The draft of the chimney's throat, solved from nothing into the draft's target. */
  private draw(chimney: number): void {
    const f = this.front;
    this.lay(0, chimney);
    this.submit('draft-solve', (pass) => {
      f.fire(pass, 'inflow_sum', this.g2.none, 1);
      f.fire(pass, 'draft_setup', this.g2.none, Math.ceil((f.nx + 1) / 8), Math.ceil((f.ny + 1) / 8));
      f.weights(pass, this.g2.none, true);
      f.project(pass, this.g2.none, true);
    });
  }

  private openTop(chimney: number): void {
    const f = this.front;
    this.lay(0, chimney);
    this.submit('open-top', (pass) => {
      f.fire(pass, 'open_top', this.g2.none, Math.ceil(f.nx / 64));
      f.weights(pass, this.g2.none);
    });
    this.opened = chimney;
  }

  setChimney(chimney: number, atOnce: boolean): void {
    if (chimney === this.chimney && !atOnce) return;
    cpu?.open('draft');
    this.chimney = chimney;
    if (!atOnce) {
      this.writeStep(0);
      this.submit('draft-snapshot', (pass) => this.front.fire(pass, 'draft_snapshot', this.g2.none, Math.ceil(Math.max(this.front.uf, this.front.vf) / 256)));
    }
    this.draw(chimney);
    if (atOnce) {
      this.draftF = 1;
      this.easing = 0;
      this.openTop(chimney);
    } else {
      this.draftF = 0;
      this.easing = DRAFT_EASE;
      this.openTop(Math.max(chimney, this.opened));
      this.volume?.layout(this.sceneBuffer(this.scene));
    }
    cpu?.close();
  }

  /** Puts the hearth into the grid. Gently, the wood that would fill cells of air waits. */
  private settle(gently: boolean): void {
    cpu?.open('layout');
    const f = this.front;
    if (gently) {
      this.writeStep(0);
      this.submit('fuel-snapshot', (pass) => f.fire(pass, 'snapshot_fuel', this.g2.none, Math.ceil(f.nx / 8), Math.ceil(f.ny / 8)));
    }
    this.handover = gently ? 0 : 1;
    this.ground(this.scene, 1);
    if (gently) {
      this.submit('mark-laying', (pass) => f.fire(pass, 'mark_laying', this.g2.none, Math.ceil(f.nx / 8), Math.ceil(f.ny / 8)));
      this.laidFor = 0;
      this.unlaid = true;
    } else {
      this.laidFor = -1;
      this.unlaid = false;
      this.setSolid();
    }
    if (this.aim !== this.scene.spread) {
      cpu?.open('scene');
      this.fuelScene = new Scene(this.hearth, this.w, this.h, this.aim);
      cpu?.close();
    } else {
      this.fuelScene = this.scene;
    }
    this.ground(this.fuelScene, 2);
    this.prune();
    cpu?.close();
  }

  /** Lays out the hearth for the canvas and the spread asked for, as `Fire::fit`. */
  private fit(w: number, h: number, rows: number, vox?: number): void {
    const drawingBack = this.spread > this.aim + 1e-3;
    const spread = drawingBack ? Math.max(this.scene.spread, this.aim) : this.aim;
    let moved = this.fed !== this.aim;
    this.fed = this.aim;
    const resized = this.w !== w || this.h !== h;
    if (resized || this.scene.spread !== spread) {
      const fade = !resized && this.steps > 0;
      this.w = w;
      this.h = h;
      cpu?.open('scene');
      this.scene = new Scene(this.hearth, w, h, spread);
      cpu?.close();
      this.fading = fade ? 0 : undefined;
      this.onScene(this.scene, fade);
      moved = true;
    }
    if (resized || rows !== this.rows) {
      const [nx, ny] = this.gridFits(w, h, rows);
      this.rows = rows;
      if (nx !== this.front.nx || ny !== this.front.ny) {
        cpu?.open('resample');
        this.resample(nx, ny);
        cpu?.close();
        moved = true;
      }
    }
    if (this.volume && vox !== undefined && vox !== this.volume.asked) {
      this.rebuildVolume(vox);
      moved = true;
    }
    if (resized && this.makeSidesCount() !== this.sides.batch) {
      const old = this.sides;
      this.sides = this.makeSides();
      this.g2 = this.groups();
      this.weighSides();
      old.destroy();
    }
    if (moved) this.settle(!resized && this.steps > 0);
  }

  private makeSidesCount(): number {
    const seen = 0.5 * this.w * (VIEW_HEIGHT / this.h);
    return 2 * Math.max(Math.ceil(seen / STRETCH + 0.5) - 1, 1) + 1;
  }

  private resample(nx: number, ny: number): void {
    const old = this.front;
    const next = new Grid(this.k, { nx, ny, batch: 1, h: VIEW_HEIGHT / ny, front: true, substeps: SUBSTEPS });
    const g2 = this.k.group2(old.gridUniform, old.buffer, this.dummy2);
    this.submit('resample', (pass) => next.fire(pass, 'resample', g2, Math.ceil((nx + 1) / 8), Math.ceil((ny + 1) / 8)));
    this.front = next;
    this.g2 = this.groups();
    if (this.volume) this.rebuildVolume(this.volume.asked);
    this.onGrid(next);
    old.destroy();
  }

  private newVolume(o: VolumeOptions): Volume {
    cpu?.open('volume/build');
    try {
      return new Volume(this.k.device, this.k, this.front, o);
    } finally {
      cpu?.close();
    }
  }

  /** The 3D solver on a volume of `vox` rows for the front view as it is now, burning on from the one before. */
  private rebuildVolume(vox: number): void {
    const since = performance.now();
    cpu?.open('volume/rebuild');
    const old = this.volume as Volume;
    this.volume = this.newVolume({ ...(this.volumeOptions as VolumeOptions), rows: vox });
    this.volume.adopt(old);
    this.volume.layout(this.sceneBuffer(this.scene));
    old.destroy();
    cpu?.close();
    this.onVolume(since);
  }

  /** The canvas changed size, or the quality asks for another grid or volume. */
  resize(w: number, h: number, rows: number, vox?: number): void {
    this.fit(w, h, rows, vox);
  }

  private writeStep(quench: number): void {
    const f = this.front;
    const s = f.step;
    const si = f.stepInt;
    const su = f.stepUint;
    const t = this.steps * DT;
    const w = this.weather;
    s[STEP.wind0] = w.wind0;
    s[STEP.wind1] = w.wind1;
    s[STEP.draftF] = this.draftF;
    s[STEP.eddyAmp] = STIR * w.unrest * EDDY_SIZE;
    s[STEP.eddyLeft] = (-0.5 * f.nx * f.h) / EDDY_SIZE;
    s[STEP.eddyStep] = f.h / EDDY_SIZE;
    split((t * EDDY_RISE) / EDDY_SIZE, s, si, STEP.eddyTi, STEP.eddyTf);
    s[STEP.eddyReach] = EDDY_REACH * f.ny;
    s[STEP.release] = w.release;
    s[STEP.flaming] = w.flaming;
    const reach = this.reach();
    s[STEP.reach] = reach;
    s[STEP.handover] = this.handover;
    s[STEP.drift] = w.drift;
    const half = 0.5 * f.nx * f.h;
    const length = burningLength(reach) - burningLength(reach - half);
    s[STEP.vents] = (VENTS * length) / (f.h * f.h);
    s[STEP.quench] = quench;
    split(t / PATCH_LIFE, s, si, STEP.patchTi, STEP.patchTf);
    split(t / VENT_LIFE, s, si, STEP.ventTi, STEP.ventTf);
    split(t / PUFF_LIFE, s, si, STEP.puffTi, STEP.puffTf);
    s[STEP.sparks] = this.opening.sparks;
    su[STEP.step] = this.steps;
    su[STEP.slices] = this.sides.batch;
    si[STEP.first] = -((this.sides.batch - 1) / 2);
    s[STEP.frameHalf] = this.scene.halfWidth;
    su[STEP.seed] = this.sparksSeed;
    split(t / 0.3, s, si, STEP.gust0i, STEP.gust0f);
    split(t / 1.0, s, si, STEP.gust1i, STEP.gust1f);
    split(t / 3.0, s, si, STEP.gust2i, STEP.gust2f);
    s[STEP.wander] = WANDER * fbm(this.wanderKey, t / WANDER_LIFE, 2);
    s[STEP.gustAmp] = (GUST_STILL + w.unrest) * (0.7 + 0.3 * fbm(this.gustKey, t / GUST_STRENGTH_LIFE, 2));
    const keys = [this.life.patches, this.life.vents, this.life.puffs, this.life.eddies, this.gustKey, this.wanderKey];
    for (let i = 0; i < keys.length; i++) {
      su[STEP.keys + 2 * i] = keys[i][0];
      su[STEP.keys + 2 * i + 1] = keys[i][1];
    }
    f.writeStep();
  }

  /** Advances the fire by `dt` seconds of the viewer's clock, at most `most` steps. */
  advance(dt: number, params: Params, passes: Passes, most: number): number {
    const aim = Math.min(Math.max(params.spread, 0), 1);
    if (this.steps === 0) this.spread = aim;
    this.aim = aim;
    const chimney = Math.min(Math.max(params.chimney, 0), 1);
    if (chimney !== this.chimney) this.setChimney(chimney, this.steps === 0);
    this.pending = Math.min(this.pending + Math.max(dt, 0), most * DT);
    let ran = 0;
    while (this.pending >= DT) {
      this.pending -= DT;
      // The hearth's layout follows the spread step by step, so that where it narrows
      // does not depend on how many steps a display's frame asks for.
      cpu?.open('fit');
      this.fit(this.w, this.h, this.rows);
      cpu?.close();
      this.stepOnce(params, passes);
      ran++;
    }
    return ran;
  }

  /** How far the display has come from the last step toward the next, 0 to 1. */
  get alpha(): number {
    return Math.min(this.pending / DT, 1);
  }

  private stepOnce(params: Params, passes: Passes): void {
    // The opening's clock runs with the steps, so the same steps give the same fire
    // however many a display's frame asks for at once.
    cpu?.open('weather');
    this.age += DT;
    if (this.easing > 0) {
      this.easing--;
      this.draftF = (DRAFT_EASE - this.easing) / DRAFT_EASE;
      if (this.easing === 0 && this.opened !== this.chimney) this.openTop(this.chimney);
    }
    const t = this.steps * DT;
    this.spread += Math.min(Math.max(this.aim - this.spread, -SPREAD_RATE * DT), SPREAD_RATE * DT);
    const o = this.opening;
    o.intensity = params.intensity * kindled(this.age);
    o.spread = this.spread;
    o.draft = params.draft;
    o.chimney = params.chimney;
    o.sparks = params.sparks;
    this.life.weather(t, o, this.weather);
    this.unrest = this.weather.unrest;
    this.handover = Math.min(this.handover + DT / LAYING, 1);
    let quench = 1;
    if (this.laidFor >= 0) {
      this.laidFor += DT;
      if (this.laidFor >= LAYING) this.laidFor = -1;
      else quench = Math.exp(-((LAYING_QUENCH * this.laidFor) / LAYING) * DT);
    }
    this.writeStep(quench);
    cpu?.close();

    cpu?.open('encode');
    const f = this.front;
    const s = this.sides;
    const encoder = this.k.device.createCommandEncoder();
    let pass = passes.compute(encoder, 'sources');
    pass = passes.stage(pass, 'sources/eddies');
    f.fire(pass, 'eddies', this.g2.none, Math.ceil((f.nx + 1) / 8), Math.ceil(f.eddyTop / 8));
    pass = passes.stage(pass, 'sources/gusts');
    f.fire(pass, 'gusts', this.g2.none, Math.ceil(f.nx / 64));
    pass = passes.stage(pass, 'sources/release');
    f.fire(pass, 'sources', this.g2.none, f.nx);
    pass = passes.stage(pass, 'sources/totals');
    f.fire(pass, 'totals', this.g2.none, 1);
    pass.end();
    if (this.volume) {
      cpu?.open('encode/volume');
      this.volume.step(encoder, passes);
      cpu?.close();
    } else {
      pass = passes.compute(encoder, 'sides');
      pass = passes.stage(pass, 'sides/feed');
      s.fire(pass, 'feed_sides', this.g2.front, s.batch);
      pass = s.advance(pass, this.g2.none, passes);
      pass = passes.stage(pass, 'sides/stats');
      s.fire(pass, 'side_stats', this.g2.none, s.batch);
      pass = passes.stage(pass, 'sides/puffing');
      f.fire(pass, 'puffing', this.g2.sides, Math.ceil(f.nx / 8), Math.ceil(f.ny / 8));
      pass.end();
      pass = passes.compute(encoder, 'front');
      pass = f.advance(pass, this.g2.none, passes);
      if (quench < 1) {
        pass = passes.stage(pass, 'front/quench');
        f.fire(pass, 'quench', this.g2.none, Math.ceil(f.nx / 8), Math.ceil(f.ny / 8));
      }
      pass.end();
    }
    pass = passes.compute(encoder, 'sparks');
    f.fire(pass, 'sparks', this.g2.sparks, 1);
    pass.end();
    this.onStep(encoder);
    this.k.device.queue.submit([encoder.finish()]);
    cpu?.close();

    if (this.fading !== undefined) {
      this.fading += DT / LAYING;
      if (this.fading >= 1) this.fading = undefined;
    }
    if (this.unlaid && this.fading === undefined && this.laidFor < 0) {
      cpu?.open('layout');
      this.unlaid = false;
      this.ground(this.scene, 1);
      this.setSolid();
      cpu?.close();
    }
    this.steps++;
  }
}
