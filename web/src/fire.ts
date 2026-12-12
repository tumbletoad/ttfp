import { VIEW_HEIGHT } from './camera';
import { DEPTH_CELLS, DT, Grid, STEP } from './grid';
import { EDDY_RISE, EDDY_SIZE, Life, PATCH_LIFE, PUFF_LIFE, type Params, STIR, VENTS, VENT_LIFE, type Weather } from './life';
import type { Renderer } from './render';
import { type Key, Rng, fbm } from './rng';
import { MARGIN, Scene, burningLength } from './scene';
import { cpu } from './profile';
import type { Passes } from './timing';
import { Kernels, Volume } from './volume';

const SPREAD_RATE = 0.15;
const LAYING = 1;
const FIRST_REACH = 0.15;
const KNEE_SHARE = 0.7;
const KNEE = 1.5;
const CAUGHT = 4;
const KINDLING = 3;
const KINDLED = 8;
const EDDY_REACH = 0.5;
const GRID_STEP = 64;
const SPARK_SLOTS = 256;
/** How far the patterns of the wood's gas slide along the bed, meters, and over how long. */
const WANDER = 0.3;
const WANDER_LIFE = 60;
/** Gusts blow even in still air, at this share of a restless room's, and their strength wanders over this long, seconds. */
const GUST_STILL = 0.4;
const GUST_STRENGTH_LIFE = 10;
const SPARK_FLOATS = 16 + SPARK_SLOTS * 48;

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

/** The share of its intensity the fire burns at `age` seconds into the opening. */
function kindled(age: number): number {
  const top = 1 / (KINDLED - KINDLING);
  const t = Math.min(Math.max(age, 0), KINDLED);
  // Gas release grows exponentially with the knob. Catch early while the coals warm.
  if (t < KINDLING) return t * Math.sqrt((0.5 * top) / KINDLING);
  if (t < KINDLED - KINDLING) return Math.sqrt(top * (t - 0.5 * KINDLING));
  return Math.sqrt(1 - (0.5 * top * (KINDLED - t) ** 2) / KINDLING);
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

export class Fire {
  private readonly life: Life;
  private readonly hearth: Key;
  /** Keys of the gusts and of the wandering of the wood's gas, from the life's own keys. */
  private readonly gustKey: Key;
  private readonly wanderKey: Key;
  scene: Scene;
  private sceneBuffer: GPUBuffer;
  private bedRadius = 0;
  private bed!: Float32Array;
  volume: Volume;
  private readonly sparkBuffer: GPUBuffer;
  private spread: number;
  private aim: number;
  age = 0;
  steps = 0;
  private pending = 0;
  private stroke?: { x: number; y: number; toX: number; toY: number };
  /** Seconds the picture has faded from the hearth shown before the layout changed, or none. */
  fading: number | undefined;
  private readonly weather: Weather = { release: 0, wind0: 0, wind1: 0, unrest: 0, drift: 0 };

  constructor(
    private readonly k: Kernels, private readonly renderer: Renderer, private readonly passes: Passes,
    seed: Key, private rows: number, params: Params,
  ) {
    const { w, h } = renderer;
    const rng = new Rng(seed);
    this.life = new Life(rng);
    this.hearth = rng.next();
    const sparksSeed = rng.next()[0];
    this.gustKey = [(this.life.eddies[0] ^ 0x85ebca6b) >>> 0, (this.life.eddies[1] ^ 0xc2b2ae35) >>> 0];
    this.wanderKey = [(this.life.patches[0] ^ 0x27d4eb2f) >>> 0, (this.life.patches[1] ^ 0x165667b1) >>> 0];
    this.spread = this.aim = Math.min(Math.max(params.spread, 0), 1);
    const [nx, ny] = this.gridFits(w, h, rows);
    const device = k.device;
    this.sparkBuffer = device.createBuffer({ size: 4 * SPARK_FLOATS, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.sparkBuffer, 0, new Uint32Array([sparksSeed || 1]));
    this.volume = new Volume(k, nx, ny, this.sparkBuffer);
    this.scene = new Scene(this.hearth, w, h, this.spread);
    this.sceneBuffer = this.packScene();
    this.submit('ground', pass => this.volume.layout(pass, this.sceneBuffer));
    renderer.setGrid(this.volume.grid, this.scene);
    renderer.setScene(this.scene, this.sceneBuffer, false);
    renderer.bindSparks(this.sparkBuffer);
  }

  destroy(): void {
    this.volume.destroy();
    this.sparkBuffer.destroy();
    this.sceneBuffer.destroy();
  }

  private gridFits(w: number, h: number, rows: number): [number, number] {
    const limits = this.k.device.limits;
    const bytes = Math.min(limits.maxStorageBufferBindingSize, limits.maxBufferSize);
    const fits = gridWithin(w, h, rows, bytes, limits.maxTextureDimension3D);
    if (!fits) throw new Error('This graphics device cannot hold even the smallest grid of the fire.');
    return fits;
  }

  private packScene(): GPUBuffer {
    // The hearth seed survives spread changes and resizes. Only a wider grid needs more samples.
    if (this.scene.bedRadius > this.bedRadius) {
      this.bedRadius = this.scene.bedRadius;
      this.bed = new Float32Array(6 * (2 * this.bedRadius + 1));
      this.scene.writeBed(this.bed, this.bedRadius);
    }
    const data = this.scene.pack();
    data[12] = data.length + this.bedRadius;
    data[13] = 2 * this.bedRadius + 1;
    const buf = this.k.device.createBuffer({ size: data.byteLength + this.bed.byteLength, usage: GPUBufferUsage.STORAGE, mappedAtCreation: true });
    const out = new Float32Array(buf.getMappedRange());
    out.set(data);
    out.set(this.bed, data.length);
    buf.unmap();
    return buf;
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

  private fit(w: number, h: number, rows: number): boolean {
    const resized = this.scene.width !== w || this.scene.height !== h;
    const spread = this.spread > this.aim + 1e-3 ? Math.max(this.scene.spread, this.aim) : this.aim;
    const changed = resized || this.scene.spread !== spread;
    const old = this.volume;
    if (resized || rows !== this.rows) {
      const [nx, ny] = this.gridFits(w, h, rows);
      this.rows = rows;
      if (nx !== old.grid.nx || ny !== old.grid.ny) {
        this.volume = new Volume(this.k, nx, ny, this.sparkBuffer);
        this.renderer.setGrid(this.volume.grid);
      }
    }
    if (changed) {
      const fade = !resized && this.steps > 0;
      cpu?.open('scene');
      this.scene = new Scene(this.hearth, w, h, spread);
      this.sceneBuffer.destroy();
      this.sceneBuffer = this.packScene();
      cpu?.close();
      this.fading = fade ? 0 : undefined;
      this.renderer.setScene(this.scene, this.sceneBuffer, fade);
    }
    if (!changed && old === this.volume) return false;
    this.submit('ground', pass => this.volume.layout(pass, this.sceneBuffer));
    if (old !== this.volume) {
      this.submit('resample', pass => this.volume.adopt(pass, old));
      old.destroy();
    }
    return true;
  }

  /** A resize can land between solver steps. Light the new grid before its first draw. */
  resize(w: number, h: number, rows: number): void {
    this.stopStirring();
    if (this.fit(w, h, rows) && this.steps) {
      const encoder = this.k.device.createCommandEncoder();
      this.renderer.project(encoder, this.passes, this.reach(), this.volume, false);
      this.k.device.queue.submit([encoder.finish()]);
    }
  }

  stopStirring(): void {
    this.stroke = undefined;
  }

  /** One swept segment in picture meters per solver step, regardless of mouse polling rate. */
  stir(x: number, y: number): void {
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
    const half = 0.5 * f.nx * f.h;
    const length = burningLength(reach) - burningLength(reach - half);
    s[STEP.vents] = (VENTS * length) / (f.h * f.h);
    split(t / PATCH_LIFE, s, si, STEP.patchTi, STEP.patchTf);
    split(t / VENT_LIFE, s, si, STEP.ventTi, STEP.ventTf);
    split(t / PUFF_LIFE, s, si, STEP.puffTi, STEP.puffTf);
    s[STEP.sparks] = params.sparks;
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
    const p = this.stroke;
    if (p && (p.x !== p.toX || p.y !== p.toY)) {
      s.set([p.x, p.y, p.toX - p.x, p.toY - p.y], STEP.stroke);
      p.x = p.toX;
      p.y = p.toY;
    } else {
      s[STEP.stroke + 2] = s[STEP.stroke + 3] = 0;
    }
  }

  /** Advances the fire by `dt` seconds of the viewer's clock, at most `most` steps. */
  advance(dt: number, params: Params, most: number): number {
    const aim = Math.min(Math.max(params.spread, 0), 1);
    if (this.steps === 0) this.spread = aim;
    this.aim = aim;
    this.pending = Math.min(this.pending + Math.max(dt, 0), most * DT);
    let ran = 0;
    while (this.pending >= DT) {
      this.pending -= DT;
      // The hearth's layout follows the spread step by step, so that where it narrows
      // does not depend on how many steps a display's frame asks for.
      cpu?.open('fit');
      this.fit(this.scene.width, this.scene.height, this.rows);
      cpu?.close();
      this.stepOnce(params);
      ran++;
    }
    return ran;
  }

  /** How far the display has come from the last step toward the next, 0 to 1. */
  get alpha(): number {
    return Math.min(this.pending / DT, 1);
  }

  private stepOnce(params: Params): void {
    // The opening's clock runs with the steps, so the same steps give the same fire
    // however many a display's frame asks for at once.
    cpu?.open('weather');
    this.age += DT;
    const t = this.steps * DT;
    this.spread += Math.min(Math.max(this.aim - this.spread, -SPREAD_RATE * DT), SPREAD_RATE * DT);
    this.life.weather(t, params.intensity * kindled(this.age), params.draft, this.weather);
    this.writeStep(params);
    cpu?.close();

    cpu?.open('encode');
    const encoder = this.k.device.createCommandEncoder();
    this.volume.step(encoder, this.passes);
    this.renderer.project(encoder, this.passes, this.reach(), this.volume, true);
    this.volume.sparks(encoder, this.passes);
    this.k.device.queue.submit([encoder.finish()]);
    cpu?.close();

    if (this.fading !== undefined) {
      this.fading += DT / LAYING;
      if (this.fading >= 1) this.fading = undefined;
    }
    this.steps++;
  }
}
