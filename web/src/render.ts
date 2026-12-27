// Project the volume once per step. At display time, blend its last two
// projections and light the hearth at the canvas's own resolution.

import type { EmberBed } from './bed';
import { BED_TOP, FLOOR, SLANT, SPAN_Z, VIEW_HEIGHT, WALL } from './camera';
import { type Crumb, type Crumble, landed, MAX_CRUMBS, pose, stands } from './crumble';
import type { Volume } from './volume';
import { SURFACE_TAU } from './material';
import { DEPTH_CELLS, DT, type Grid, type Particles, SPARKS, SPRAY, STEP, STREAMS } from './grid';
import { noise } from './rng';
import { bedHalf, type Log, type Scene, smooth, type V3 } from './scene';
import { bind, compile, type Resource, shader } from './pipelines';
import { footprint, SURFACE_FORMATS, type Timber } from './timber';
import type { Fireworks } from './fireworks';
import type { Poses } from './poses';
import { flameFront, sootTable, tint } from './spectrum';
import { cpu } from './profile';
import { Show } from './show';
import type { Passes } from './timing';

const NEAR = 0.03;
const FAR = [0.14, 0.35, 0.8];
const GLOW_NEAR = 0.01;
const GLOW_WIDE = 0.045;
/** Of the eye's glow around bright light: the shares of the near and the wide glow. */
const GLOW_SHARE: [number, number] = [0.1, 0.03];
export const BRIGHTNESS = ['dim', 'normal', 'bright'] as const;
export type Brightness = (typeof BRIGHTNESS)[number];
const EXPOSURE: Record<Brightness, number> = { dim: 1.05, normal: 3.5, bright: 7 };
const INSET = 0.08;
/** The width the surface's heat takes the air and gas around it over, meters. */
const SURFACE_REACH = 0.01;
const VIEW_FLOATS = 32;
/**
 * At most this many pieces fade at once. The oldest also make room until all fit in a quarter of the canvas,
 * but the newest always stays, so one large piece alone can take more.
 */
const FADES = 6;

const HDR: GPUTextureFormat = 'rgba16float';
export const PACKED_HDR = 'rg11b10ufloat-renderable';

// The final light is nonnegative RGB. Grid textures still need signed values and alpha.
const lightFormat = (device: GPUDevice): GPUTextureFormat => device.features.has(PACKED_HDR) ? 'rg11b10ufloat' : HDR;

/** A piece leaving the scene: its pixels from the surface cache, where they were, and its wood as it left. */
interface Fade {
  grain: number;
  slot: number;
  state: Float32Array;
  supports: Log[];
  perch?: Log;
  saved?: Log[];
  rect: [number, number, number, number];
  textures: GPUTexture[];
  uniform: GPUBuffer;
  group: GPUBindGroup;
  start: number;
  steps: number;
  /** The blocks a spent piece falls apart into, and the tick it began. */
  crumble?: Crumble;
  born: number;
  /** Fades as a whole. A spent piece does so only once the pile below it is disturbed. */
  whole: boolean;
}

/** Floats of a Remnant ahead of its blocks. */
const CRUMBS_AT = 24;

// A support can break more than once. Follow only the pieces cut from its span of grain.
function partOf(log: Log, base: Log): boolean {
  if (log.grain === base.grain) return true;
  if (log.source === undefined || log.source !== (base.source ?? base.grain)) return false;
  const length = ({ a, b }: Log) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const mid = (log.grainOffset ?? 0) + length(log) / 2 - (base.grainOffset ?? 0);
  return mid > 0 && mid < length(base);
}

interface Blur {
  level: number;
  sigma: number;
  out: GPUTexture;
  groups: [GPUBindGroup, GPUBindGroup];
  size: [number, number];
}

const tex = (device: GPUDevice, w: number, h: number, format: GPUTextureFormat, usage: number): GPUTexture =>
  device.createTexture({ size: [Math.max(w, 1), Math.max(h, 1)], format, usage });

const lightImage = (device: GPUDevice, w: number, h: number): GPUTexture =>
  tex(device, w, h, HDR, GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING);

async function renderPipelines(device: GPUDevice, format: GPUTextureFormat) {
  const lightTarget = lightFormat(device);
  const light = shader(device, 'emit');
  const pyramid = shader(device, 'pyramid');
  const frame = shader(device, 'frame');
  const composite = shader(device, 'composite');
  const stream = shader(device, 'stream');
  const tone = shader(device, 'tone');
  const compute = (m: GPUShaderModule, entryPoint: string): GPUComputePipelineDescriptor =>
    ({ layout: 'auto', compute: { module: m, entryPoint } });
  // Only ash, drops, vapour and spent wood attenuate the light behind them.
  const streak: GPUBlendComponent = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' };
  const pipes = await compile(device, {
    emit: compute(light, 'emit'),
    stops: compute(light, 'lay_stops'),
    reveal: compute(light, 'reveal'),
    luminance: compute(pyramid, 'luminance'),
    halve: compute(pyramid, 'halve'),
    blur: compute(pyramid, 'blur'),
    blend: compute(frame, 'blend'),
    doubleFlame: compute(composite, 'double_flame'),
    bedLight: compute(composite, 'bed_light'),
    thermal: compute(light, 'thermal'),
    carry: compute(light, 'carry_heat'),
    composite: {
      layout: 'auto',
      vertex: { module: composite, entryPoint: 'full' },
      fragment: { module: composite, entryPoint: 'composite', targets: [{ format: lightTarget }] },
    },
    remnant: {
      layout: 'auto',
      vertex: { module: composite, entryPoint: 'remnant_vs' },
      fragment: { module: composite, entryPoint: 'remnant', targets: [{ format: lightTarget, blend: { color: streak, alpha: streak } }] },
      primitive: { topology: 'triangle-strip' },
    },
    streak: {
      layout: 'auto',
      vertex: { module: composite, entryPoint: 'streak_vs' },
      fragment: { module: composite, entryPoint: 'streak_fs', targets: [{ format: lightTarget, blend: { color: streak, alpha: streak } }] },
      primitive: { topology: 'triangle-strip' },
    },
    stream: {
      layout: 'auto',
      vertex: { module: stream, entryPoint: 'stream_vs' },
      fragment: { module: stream, entryPoint: 'stream_fs', targets: [{ format: lightTarget, blend: { color: streak, alpha: streak } }] },
      primitive: { topology: 'triangle-strip' },
    },
    tone: {
      layout: 'auto',
      vertex: { module: tone, entryPoint: 'full' },
      fragment: { module: tone, entryPoint: 'tone', targets: [{ format }] },
    },
  });
  const heatMap = () => device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: composite, entryPoint: 'full' },
    fragment: { module: composite, entryPoint: 'heat_map', targets: [{ format }] },
  });
  return { ...pipes, heatMap };
}

export class Renderer {
  private readonly view = new Float32Array(VIEW_FLOATS);
  private readonly viewU = new Uint32Array(this.view.buffer);
  private readonly viewBuf: GPUBuffer;
  private readonly toneBuf: GPUBuffer;
  private readonly soot: GPUBuffer;
  private readonly linear: GPUSampler;
  private timber!: Timber;
  private pipes!: Awaited<ReturnType<typeof renderPipelines>>;
  private mapPipe?: GPURenderPipeline;
  private mapGroup?: GPUBindGroup;
  // At the simulation's resolution.
  private grid!: Grid;
  private near: GPUTexture[] = [];
  private stops!: GPUTexture;
  private flames: GPUTexture[] = [];
  private flameMix!: GPUTexture;
  private air?: GPUTexture;
  private airGroup?: GPUBindGroup;
  private emitGroups: GPUBindGroup[] = [];
  private stopsGroup!: GPUBindGroup;
  private revealGroups: GPUBindGroup[] = [];
  private moved = true;
  private projections = 0;
  private blendGroups: GPUBindGroup[] = [];
  private pyramid: GPUTexture[] = [];
  private pyramidGroups: GPUBindGroup[] = [];
  private lights: Blur[] = [];
  private cur = 0;
  // At the canvas's resolution.
  w = 0;
  h = 0;
  private hdr!: GPUTexture;
  private hdrView!: GPUTextureView;
  private surfaces!: GPUTexture[];
  private bloom: GPUTexture[] = [];
  private bloomGroups: GPUBindGroup[] = [];
  private glows: Blur[] = [];
  private bedLight!: GPUBuffer;
  private bedGroup!: GPUBindGroup;
  private compositeGroup?: GPUBindGroup;
  private remnantGroup!: GPUBindGroup;
  /** Made for the first firework, or a little before it. */
  show?: Show;
  private making?: Promise<boolean>;
  private hearth: Record<number, Resource> = {};
  private fades: Fade[] = [];
  /** Solver steps projected, and how far the display stands toward the next. */
  private ticks = 0;
  private spraying = false;
  /** Whether any wood holds water or fuel or glows from a torch. */
  film = false;
  private alpha = 1;
  private streakGroup!: GPUBindGroup;
  private streamGroup!: GPUBindGroup;
  private toneGroup!: GPUBindGroup;
  /** Timestamp writes for a motion or layout pass. */
  timeEvent: ((name: string) => GPUComputePassTimestampWrites | undefined) | undefined;
  private aux!: GPUTexture;
  private auxLevels: GPUTexture[] = [];
  private auxGroups: GPUBindGroup[] = [];
  private auxBlur!: Blur;
  private therm!: GPUBuffer;
  private poses!: Poses;
  private thermalGroup!: GPUBindGroup;
  /** What is made for the grid shown and for the canvas's size, let go when either changes. */
  private perGrid: (GPUTexture | GPUBuffer)[] = [];
  private perSize: (GPUTexture | GPUBuffer)[] = [];
  private readonly perGlow: (GPUTexture | GPUBuffer)[] = [];

  static async create(device: GPUDevice, format: GPUTextureFormat, wood: Promise<Timber>, brightness: Brightness): Promise<Renderer> {
    const [timber, pipes, renderer] = await Promise.all([
      wood,
      renderPipelines(device, format),
      Promise.resolve().then(() => new Renderer(device, brightness)),
    ]);
    renderer.timber = timber;
    renderer.pipes = pipes;
    return renderer;
  }

  private constructor(private readonly device: GPUDevice, brightness: Brightness) {
    this.viewBuf = device.createBuffer({ size: 4 * VIEW_FLOATS, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.toneBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.setBrightness(brightness);
    const table = sootTable();
    this.soot = device.createBuffer({ size: table.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.soot, 0, table);
    this.view.set([...flameFront(), SLANT * SPAN_Z / (DEPTH_CELLS * VIEW_HEIGHT)], 20);
    this.view.set([...tint(table), 1 / DEPTH_CELLS], 24);
    this.linear = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
  }

  setBrightness(value: Brightness): void {
    this.device.queue.writeBuffer(this.toneBuf, 0, new Float32Array([...GLOW_SHARE, EXPOSURE[value], INSET]));
  }

  private blur(
    src: GPUTexture, level: number, sigma: number, owned: (GPUTexture | GPUBuffer)[], keep: boolean, tmp: GPUTexture,
  ): Blur {
    const d = this.device;
    const { width: w, height: h } = src;
    // The horizontal pass reads the level for the last time unless another blur still needs it.
    const out = keep ? lightImage(d, w, h) : src;
    if (keep) owned.push(out);
    const uniform = (horizontal: number): GPUBuffer => {
      const b = d.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      owned.push(b);
      const data = new ArrayBuffer(16);
      new Float32Array(data)[0] = sigma;
      new Uint32Array(data).set([horizontal, w, h], 1);
      d.queue.writeBuffer(b, 0, data);
      return b;
    };
    const group = (u: GPUBuffer, a: GPUTexture, b: GPUTexture) => bind(d, this.pipes.blur, { 0: u, 1: a, 2: b, 5: this.linear });
    return { level, sigma, out, groups: [group(uniform(1), src, tmp), group(uniform(0), tmp, out)], size: [w, h] };
  }

  private halvings(
    base: GPUTexture,
    levels: number[],
    owned: (GPUTexture | GPUBuffer)[],
  ): [GPUTexture[], GPUBindGroup[]] {
    const d = this.device;
    const textures: GPUTexture[] = [];
    const groups: GPUBindGroup[] = [];
    let src = base;
    for (const l of levels) {
      const lw = Math.max(Math.floor(base.width / 2 ** l), 1);
      const lh = Math.max(Math.floor(base.height / 2 ** l), 1);
      const t = lightImage(d, lw, lh);
      owned.push(t);
      groups.push(bind(d, this.pipes.halve, { 1: src, 2: t, 5: this.linear }));
      textures.push(t);
      src = t;
    }
    return [textures, groups];
  }

  /** Seed the ash on opening. On resize only the newly visible bed needs embers. */
  setGrid(grid: Grid, scene: Scene, particles: Particles, bed: EmberBed, spread?: number): void {
    this.clearGlow();
    const d = this.device;
    const previous = this.perGrid;
    const old = this.grid;
    const heat = this.therm;
    const owned: (GPUTexture | GPUBuffer)[] = [];
    this.perGrid = owned;
    this.grid = grid;
    const { nx, ny, h } = grid;
    grid.updateBank(d, bed);
    const usage = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING;
    this.flames = [tex(d, nx, ny, 'rgba16float', usage), tex(d, nx, ny, 'rgba16float', usage)];
    this.near = [tex(d, nx, ny, HDR, usage), tex(d, nx, ny, HDR, usage)];
    this.stops = tex(d, nx, ny, HDR, usage | GPUTextureUsage.COPY_SRC);
    owned.push(...this.near, this.stops);
    // Both full steps and previews finish reading the old stops before the frame blends the flames.
    this.flameMix = tex(d, nx, ny, HDR, usage | GPUTextureUsage.COPY_DST);
    // The heat and light passes finish with this scratch image before the near-light blend.
    this.aux = tex(d, nx, ny, HDR, usage);
    const fresh = spread === undefined;
    if (fresh) {
      this.forget();
      this.spraying = false;
    }
    const reach = fresh ? scene.bedHalf : bedHalf(this.w * VIEW_HEIGHT / this.h, spread);
    const seed = fresh || (this.w * scene.height > this.h * scene.width && reach > scene.halfWidth);
    // Two quarter-height layers after the temperatures hold bare patches and the kick from impacts.
    this.therm = d.createBuffer({ size: 4 * nx * (ny + ny / 2), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC, mappedAtCreation: seed });
    if (seed) {
      const temp = new Float32Array(this.therm.getMappedRange());
      const hot = new Float64Array(nx);
      for (let i = 0; i < nx; i++) {
        const x = (i + 0.5 - 0.5 * nx) * h;
        // The old grid extends beyond the picture. Meet its edge gradually.
        const outer = fresh ? 1 : smooth((Math.abs(x) - scene.halfWidth) / 0.09);
        hot[i] = outer
          ? outer * smooth((reach - Math.abs(x)) / 0.09) * (650 + 115 * noise(scene.key, x / 0.07, 0.5))
          : -1;
      }
      let at = 0;
      for (let j = 0; (j + 0.5) * h < BED_TOP + 0.18; j++) {
        const y = (j + 0.5) * h;
        const top = smooth(1 - (y - BED_TOP) / 0.18);
        const bottom = smooth(1 + (y - FLOOR) / 0.05);
        // Keep the overlap at zero for carry_heat, including columns colder than the seed.
        for (let i = 0; i < nx; i++) {
          if (hot[i] >= 0) temp[at + i] = 300 + (400 + hot[i] * top * bottom) * grid.bank[i];
        }
        at += nx;
      }
      if (fresh) temp.fill(700, at, nx * ny);
      this.therm.unmap();
    }
    if (!fresh) {
      const encoder = d.createCommandEncoder();
      const pass = encoder.beginComputePass({ timestampWrites: this.timeEvent?.('carry-heat') });
      pass.setPipeline(this.pipes.carry);
      pass.setBindGroup(0, bind(d, this.pipes.carry, { 5: this.therm, 16: old.gridUniform, 17: grid.gridUniform, 20: heat }));
      pass.dispatchWorkgroups(nx / 8, ny / 8);
      pass.end();
      d.queue.submit([encoder.finish()]);
    }
    for (const r of previous) r.destroy();
    this.timber.heat.grid(this.therm, nx, ny, fresh);
    owned.push(...this.flames, this.flameMix, this.aux, this.therm);
    [this.auxLevels, this.auxGroups] = this.halvings(this.aux, [1], owned);
    // The blurs of the grid finish before the frame fills flameMix.
    this.auxBlur = this.blur(this.auxLevels[0], 1, SURFACE_REACH / (2 * h), owned, false, this.flameMix);
    this.emitGroups = [];
    this.revealGroups = [];
    this.projections = 0;
    this.moved = true;
    let levels = 0;
    while (levels < 6 && (nx >> (levels + 1)) << (levels + 1) === nx && (ny >> (levels + 1)) << (levels + 1) === ny) levels++;
    // Each light's Gaussian runs where it spans at least two and a half texels.
    const levelFor = (sigma: number): number => Math.min(Math.max(Math.floor(Math.log2(sigma / (h * 2.5))), 1), levels);
    const wanted = [NEAR, ...FAR].map(levelFor);
    // The first level's groups come from `pyramidFirst`, one for each of the last two steps.
    const sizes = Array.from({ length: Math.max(...wanted) }, (_, i) => i + 1);
    const [pyramid, groups] = this.halvings(this.flames[0], sizes, owned);
    this.pyramid = pyramid;
    this.pyramidGroups = groups;
    this.pyramidFirst = this.flames.map((f) =>
      bind(d, this.pipes.luminance, { 1: f, 2: pyramid[0], 3: this.aux }),
    );
    this.lights = [NEAR, ...FAR].map((sigma, i) => {
      const l = wanted[i];
      return this.blur(pyramid[l - 1], l, sigma / (h * 2 ** l), owned, l === wanted[i + 1], this.flameMix);
    });
    this.bindSparks(particles);
    this.thermalGroup = bind(d, this.pipes.thermal, {
      0: this.viewBuf, 1: this.grid.buffer, 5: this.therm, 6: this.auxBlur.out, 7: this.lights[0].out,
      8: this.linear, 14: this.stops, 19: particles.sparks,
    });
    this.cur = 0;
  }

  get probe() {
    const [a, b, c] = this.surfaces;
    const spent = (x: number, y: number) => this.fades.filter(f => this.spentAt(f, x, y));
    return { therm: this.therm, a, b, c, spent };
  }

  /** Get the fireworks ready while the fire burns on. False when this device cannot draw them; the next call tries again. */
  prepareShow(): Promise<boolean> {
    return this.making ??= Show.create(this.device, lightFormat(this.device)).then(show => {
      // The first frame binds the rest of the picture, and this with it.
      if (this.compositeGroup) show.bind(this.hearth);
      this.show = show;
      return true;
    }).catch(error => {
      console.error(error);
      this.making = undefined;
      return false;
    });
  }

  /** The textures at the canvas's resolution. */
  resize(w: number, h: number): void {
    const d = this.device;
    this.clearGlow();
    for (const r of this.perSize) r.destroy();
    this.forget();
    const owned: (GPUTexture | GPUBuffer)[] = [];
    this.perSize = owned;
    this.w = w;
    this.h = h;
    this.hdr = tex(d, w, h, lightFormat(d), GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING);
    this.bedLight = d.createBuffer({ size: w * 32, usage: GPUBufferUsage.STORAGE });
    this.surfaces = SURFACE_FORMATS.map(f => tex(d, w, h, f, GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC));
    owned.push(this.hdr, this.bedLight, ...this.surfaces);
    this.hdrView = this.hdr.createView();
  }

  // The glow reads the canvas and borrows space from the grid. Either can change on its own.
  private clearGlow(): void {
    for (const r of this.perGlow.splice(0)) r.destroy();
  }

  private bindGlow(): void {
    const { device: d, w, h, perGlow: owned } = this;
    if (owned.length) return;
    const pitch = VIEW_HEIGHT / h;
    const levelFor = (sigma: number): number => Math.min(Math.max(Math.floor(Math.log2(sigma / pitch / 2.5)), 1), 8);
    const wanted = [GLOW_NEAR, GLOW_WIDE].map(levelFor);
    // A single 4x4 box can skip an image neither glow needs.
    const levels: number[] = [];
    for (let l = 1; l <= wanted[1]; l++) {
      if (!wanted.includes(l) && Math.min(w, h) >= 2 ** (l + 1)) l++;
      levels.push(l);
    }
    const [bloom, groups] = this.halvings(this.hdr, levels, owned);
    this.bloom = bloom;
    this.bloomGroups = groups;
    // The composite has finished reading flameMix, and the next frame fills it again.
    const sources = wanted.map(l => bloom[levels.indexOf(l)]);
    const { width, height } = sources[0];
    let tmp = this.flameMix;
    if (tmp.width < width || tmp.height < height) {
      tmp = lightImage(d, width, height);
      owned.push(tmp);
    }
    this.glows = [GLOW_NEAR, GLOW_WIDE].map((sigma, i) => {
      const l = wanted[i];
      return this.blur(sources[i], l, sigma / pitch / 2 ** l, owned, l === wanted[i + 1], tmp);
    });
    this.toneGroup = bind(d, this.pipes.tone, { 0: this.toneBuf, 1: this.hdrView, 2: this.glows[0].out, 3: this.glows[1].out, 4: this.linear });
  }

  setScene(scene: Scene, poses: Poses): void {
    this.poses = poses;
    cpu?.open('surfaces');
    this.projections = 0;
    this.moved = true;
    this.timber.layout(scene, poses, this.surfaces, this.timeEvent);
    this.bindFrame();
    cpu?.close();
  }

  /**
   * Take a piece from the picture over `seconds` of the fire's time, from its pixels as the surfaces hold them now.
   * It fades, or falls apart as `crumble` says. Call before the surfaces are drawn without it, outside a frame's
   * encoder. `state` holds its sections' rows of the wood buffer.
   */
  fade(scene: Scene, log: Log, slot: number, state: Float32Array, seconds: number, supports?: Log[], onBed = false, crumble?: Crumble): void {
    const rect = footprint(scene, log);
    if (!rect) return;
    const [x, y, w, h] = rect;
    const area = (f: Fade): number => f.rect[2] * f.rect[3];
    while (this.fades.length >= FADES || (this.fades.length && this.fades.reduce((n, f) => n + area(f), w * h) > this.w * this.h / 4)) {
      this.drop(this.fades.shift()!);
    }
    const d = this.device;
    const usage = GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING | (supports ? GPUTextureUsage.COPY_SRC : 0);
    const textures = this.surfaces.map(t => tex(d, w, h, t.format, usage));
    const encoder = d.createCommandEncoder();
    textures.forEach((t, i) => encoder.copyTextureToTexture({ texture: this.surfaces[i], origin: [x, y] }, { texture: t }, [w, h]));
    d.queue.submit([encoder.finish()]);
    const data = new Float32Array(CRUMBS_AT + 4 * MAX_CRUMBS);
    new Int32Array(data.buffer).set([x, y, slot]);
    data[3] = this.timber.heat.left(slot, this.poses.tick);
    data.set(state, 4);
    const { a, b } = crumble ?? log;
    const pixel = ([px, py, pz]: V3) => [this.w / 2 + px / scene.pitch, this.h - (py - SLANT * pz) / scene.pitch];
    data.set([...pixel(a), ...pixel(b), (crumble?.radius ?? log.ra) / scene.pitch, crumble?.cols ?? 1, crumble?.rows ?? 1], 16);
    const uniform = d.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    d.queue.writeBuffer(uniform, 0, data);
    const group = bind(d, this.pipes.remnant, { 0: uniform, 1: textures[0], 2: textures[1], 3: textures[2] }, 1);
    // The copy has holes where other wood stood in front, even after that wood moves.
    const saved = supports ? this.poses.logs.map(l => this.poses.shown?.get(l.grain) ?? l).filter(l => {
      const box = footprint(scene, l);
      return box && box[0] < x + w && x < box[0] + box[2] && box[1] < y + h && y < box[1] + box[3];
    }) : undefined;
    const perch = !onBed && supports?.length === 1 ? supports[0] : undefined;
    this.fades.push({
      grain: log.grain, slot, state, supports: supports ?? [], perch, saved, rect, textures, uniform, group, start: this.ticks, steps: seconds / DT,
      crumble, born: this.ticks, whole: !crumble,
    });
  }

  /** Sweep and the thermometer find a spent piece where its blocks still stand, until the live surface takes over from a fade. */
  private spentAt(f: Fade, x: number, y: number): Log[] | undefined {
    const [left, top, w, h] = f.rect, now = this.ticks + this.alpha, pitch = VIEW_HEIGHT / this.h;
    if (x < left || x >= left + w || y < top || y >= top + h || (f.whole && now > f.start + f.steps / 2)) return;
    if (!f.crumble || stands(f.crumble, f.slot, (Math.floor(x) + 0.5 - this.w / 2) * pitch, (this.h - Math.floor(y) - 0.5) * pitch, (now - f.born) * DT)) return f.saved;
  }

  /** The topmost spent piece under a press, as the call that takes it. Once it has faded by itself that takes nothing. */
  spent(scene: Scene, x: number, y: number, front = -Infinity): (() => boolean) | undefined {
    for (let i = this.fades.length - 1; i >= 0; i--) {
      const f = this.fades[i];
      const saved = this.spentAt(f, (x + scene.halfWidth) / scene.pitch, (VIEW_HEIGHT - y) / scene.pitch);
      if (!saved) continue;
      const old = scene.pickSaved(x, y, saved);
      if (!old || old.log.grain !== f.grain || old.point[2] < front) continue;
      // Match the last drawn pile and the one-code depth tolerance in remnant().
      const live = scene.pickSaved(x, y, this.poses.logs.map(l => this.poses.shown?.get(l.grain) ?? l));
      const depth = (z: number) => Math.round(255 * Math.max(0, Math.min(1, (z - WALL) / SPAN_Z)));
      if (live && depth(live.point[2]) > depth(old.point[2]) + 1) continue;
      return () => {
        const at = this.fades.indexOf(f);
        if (at < 0) return false;
        this.drop(f);
        this.fades.splice(at, 1);
        return true;
      };
    }
  }

  /** Finish a spent piece in place when the hand takes its support or the pile drops beneath it. */
  disturb(change: Log | 'hand' | 'fire'): void {
    const steps = 0.4 / DT;
    for (const f of this.fades) {
      if (f.steps <= steps) continue;
      if (typeof change !== 'string') {
        if (!f.supports.some(base => partOf(change, base))) continue;
      } else {
        // Wait for both ends to fall clear of ordinary settling and pivoting.
        const base = f.perch;
        if (!base) continue;
        const now = this.poses.material(base)?.now;
        if (change === 'fire') {
          f.perch = now;
          continue;
        }
        if (!now || base.a[1] - now.a[1] < 0.02 || base.b[1] - now.b[1] < 0.02) continue;
      }
      f.start = this.ticks;
      f.steps = steps;
      f.whole = true;
    }
  }

  /** The blocks of spent wood that reach the coals in this step. */
  landed(): Crumb[] {
    return this.fades.flatMap(f => f.crumble ? landed(f.crumble, (this.ticks - f.born - 1) * DT, (this.ticks - f.born) * DT) : []);
  }

  private drop(f: Fade): void {
    for (const t of f.textures) t.destroy();
    f.uniform.destroy();
  }

  private forget(): void {
    for (const f of this.fades.splice(0)) this.drop(f);
  }

  move(encoder: GPUCommandEncoder, scene: Scene, poses: Poses): void {
    this.timber.draw(encoder, scene, poses, this.timeEvent);
    this.moved = true;
  }

  private saveStops(encoder: GPUCommandEncoder): void {
    encoder.copyTextureToTexture({ texture: this.stops }, { texture: this.flameMix }, [this.grid.nx, this.grid.ny]);
  }

  /** Refresh only the rays crossing the old and new silhouettes. */
  preview(encoder: GPUCommandEncoder, scene: Scene, poses: Poses): void {
    const box = this.timber.draw(encoder, scene, poses, this.timeEvent);
    if (!box) return;
    this.moved = true;
    const { nx, ny } = this.grid;
    const scale = ny / scene.height;
    const margin = (nx - scale * scene.width) / 2;
    const pad = 1 + scale;
    const x = Math.max(0, Math.floor((box.left * scale + margin - pad) / 8));
    const y = Math.max(0, Math.floor((ny - box.bottom * scale - pad) / 8));
    const w = Math.min(nx / 8, Math.ceil((box.right * scale + margin + pad) / 8)) - x;
    const h = Math.min(ny / 8, Math.ceil((ny - box.top * scale + pad) / 8)) - y;
    const origin = { x: 8 * x, y: 8 * y };
    encoder.copyTextureToTexture({ texture: this.stops, origin }, { texture: this.flameMix, origin }, [8 * w, 8 * h]);
    this.viewU[18] = x + 1;
    this.viewU[19] = y + 1;
    const pass = encoder.beginComputePass({ timestampWrites: this.timeEvent?.('preview') });
    this.layStops(pass, w, h);
    pass.setPipeline(this.pipes.emit);
    pass.setBindGroup(0, this.emitGroups[this.cur]);
    pass.dispatchWorkgroups(w, h);
    pass.end();
  }

  bindFrame(): void {
    this.mapGroup = undefined;
    const d = this.device;
    const [a, b, c] = this.surfaces;
    // Keep the direct cubic below three canvas pixels per doubled-grid texel.
    const { nx, ny } = this.grid;
    const twice = this.w * this.h >= 12 * nx * ny;
    if (this.air && (!twice || this.air.width !== 2 * nx || this.air.height !== 2 * ny)) {
      this.air.destroy();
      this.air = undefined;
    }
    if (twice) this.air ??= tex(d, 2 * nx, 2 * ny, HDR, GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING);
    const { flameMix: flame, air } = this;
    this.airGroup = air && bind(d, this.pipes.doubleFlame, { 0: this.viewBuf, 3: flame, 12: air });
    this.stopsGroup = bind(d, this.pipes.stops, { 0: this.viewBuf, 11: a, 13: this.stops, 15: c, 16: flame });
    this.blendGroups = [0, 1].map((cur) =>
      bind(d, this.pipes.blend, {
        0: this.viewBuf, 1: this.flames[1 - cur], 2: this.flames[cur], 3: flame, 4: this.near[1 - cur],
        5: this.near[cur], 6: this.aux, 7: this.linear, 8: this.grid.gas, 9: this.stops,
      }),
    );
    this.bedGroup = bind(d, this.pipes.bedLight, {
      0: this.viewBuf, 1: this.soot, 2: this.therm, 4: this.lights[0].out, 8: this.linear, 9: a, 18: this.bedLight,
    });
    const hearth: Record<number, Resource> = {
      0: this.viewBuf, 1: this.soot, 2: this.therm, 3: flame, 8: this.linear, 9: a,
      4: this.lights[0].out, 5: this.lights[1].out, 6: this.lights[2].out, 7: this.lights[3].out, 22: this.poses.films,
      13: air ?? flame, 16: this.aux, 17: this.stops, 19: this.bedLight,
    };
    this.hearth = { ...hearth, 10: b, 11: c, 20: this.poses.wood, 21: this.timber.heat.table };
    this.compositeGroup = bind(d, this.pipes.composite, this.hearth);
    this.show?.bind(this.hearth);
    // A remnant brings its own material and wood.
    this.remnantGroup = bind(d, this.pipes.remnant, hearth);
    this.bindGlow();
  }

  private bindSparks({ sparks, spray }: Particles): void {
    const shared = { 0: this.viewBuf, 1: this.soot, 5: this.lights[1].out, 8: this.linear };
    this.streakGroup = bind(this.device, this.pipes.streak, { ...shared, 15: sparks });
    this.streamGroup = bind(this.device, this.pipes.stream, { ...shared, 15: spray });
  }

  /** Fills the view uniform for the state of the fire now. */
  update(alpha: number, reach: number): void {
    const v = this.view;
    const u = this.viewU;
    const g = this.grid;
    const pitch = VIEW_HEIGHT / this.h;
    u[0] = this.w;
    u[1] = this.h;
    u[2] = g.nx;
    u[3] = g.ny;
    v[4] = pitch;
    v[5] = g.h;
    v[6] = this.projections >= 2 ? alpha : 1;
    u[7] = this.poses.tick;
    v[8] = reach;
    v[9] = 1 - Math.exp(-DT / SURFACE_TAU);
    u[10] = g.at.gust;
    v[11] = DT;
    u[12] = g.at.light;
    u[13] = g.at.emb;
    const near = this.lights[0];
    v[14] = g.h * 2 ** near.level;
    v[15] = 1 / near.size[0];
    v[16] = 1 / near.size[1];
    this.alpha = alpha;
    v[28] = g.step[STEP.aim];
    v[29] = g.step[STEP.aim + 1];
    v[30] = Number(g.step[STEP.contact] > 0 && g.stepUint[STEP.tool] === 3);
    u[31] = Number(this.film);

    this.device.queue.writeBuffer(this.viewBuf, 0, this.view);
    u[18] = u[19] = 0;
  }

  private layStops(pass: GPUComputePassEncoder, w: number, h: number): void {
    pass.setPipeline(this.pipes.stops);
    pass.setBindGroup(0, this.stopsGroup);
    pass.dispatchWorkgroups(w, h);
    if (this.projections < 2) return;
    pass.setPipeline(this.pipes.reveal);
    pass.setBindGroup(0, this.revealGroups[1 - this.cur]);
    pass.dispatchWorkgroups(w, h);
  }

  private rays(volume: Volume, previous: boolean): GPUBindGroup {
    const cur = this.cur;
    const both = {
      0: this.viewBuf, 2: this.soot, 3: this.flames[cur], 8: this.linear, 9: volume.heat, 10: volume.velocity,
      12: this.near[cur], 14: this.stops,
    };
    return previous ? bind(this.device, this.pipes.reveal, { ...both, 16: this.flameMix })
      : bind(this.device, this.pipes.emit, { ...both, 1: this.grid.buffer, 4: this.aux, 5: this.therm, 18: this.grid.gas });
  }

  /** The newest gas as light, and a step of the heat it leaves. Without new `air` only that heat moves on. */
  project(encoder: GPUCommandEncoder, passes: Passes, reach: number, volume: Volume, heat: boolean, air = true): void {
    const g = this.grid;
    // The wood's heat follows the fire's reach step by step, also between frames.
    this.update(1, reach);
    this.cur = volume.current;
    if (heat) {
      this.ticks++;
      this.spraying = volume.spraying;
    }
    if (this.moved && this.projections) this.saveStops(encoder);
    this.projections++;
    let pass = passes.compute(encoder, 'light');
    const warm = (): void => {
      pass = passes.stage(pass, 'light/thermal');
      pass.setPipeline(this.pipes.thermal);
      pass.setBindGroup(0, this.thermalGroup);
      pass.dispatchWorkgroups(Math.ceil(g.nx / 8), Math.ceil(g.ny / 8));
    };
    if (!air && !this.moved) {
      warm();
      pass.end();
      return;
    }
    pass = passes.stage(pass, 'light/emit');
    this.revealGroups[this.cur] ??= this.rays(volume, true);
    if (this.moved) {
      this.moved = false;
      this.layStops(pass, g.nx / 8, g.ny / 8);
    }
    pass.setPipeline(this.pipes.emit);
    this.emitGroups[this.cur] ??= this.rays(volume, false);
    pass.setBindGroup(0, this.emitGroups[this.cur]);
    pass.dispatchWorkgroups(Math.ceil(g.nx / 8), Math.ceil(g.ny / 8));
    if (heat) {
      pass = passes.stage(pass, 'light/aux');
      pass = this.runPyramid(pass, this.auxGroups, this.auxLevels, [this.auxBlur]);
      warm();
    }
    // The pyramid starts from the newest light.
    this.pyramidGroups[0] = this.pyramidFirst[this.cur];
    pass = passes.stage(pass, 'light/pyramid');
    pass = this.runPyramid(pass, this.pyramidGroups, this.pyramid, this.lights);
    pass.end();
  }

  private pyramidFirst: GPUBindGroup[] = [];

  /** The halvings, then the blurs, with `blurStage` a stage of their own. Returns the pass it ended in. */
  private runPyramid(
    pass: GPUComputePassEncoder,
    groups: GPUBindGroup[],
    levels: GPUTexture[],
    blurs: Blur[],
    passes?: Passes,
    blurStage?: string,
  ): GPUComputePassEncoder {
    groups.forEach((group, l) => {
      pass.setPipeline(l === 0 && levels === this.pyramid ? this.pipes.luminance : this.pipes.halve);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(Math.ceil(levels[l].width / 8), Math.ceil(levels[l].height / 8));
    });
    if (passes && blurStage) pass = passes.stage(pass, blurStage);
    pass.setPipeline(this.pipes.blur);
    for (const b of blurs) {
      for (const group of b.groups) {
        pass.setBindGroup(0, group);
        pass.dispatchWorkgroups(Math.ceil(b.size[0] / 8), Math.ceil(b.size[1] / 8));
      }
    }
    return pass;
  }

  /** One displayed frame into `target`. */
  frame(encoder: GPUCommandEncoder, target: GPUTextureView, passes: Passes, mapped = false, fireworks?: Fireworks): void {
    const g = this.grid;
    const now = this.ticks + this.alpha;
    for (let i = this.fades.length - 1; i >= 0; i--) {
      const f = this.fades[i];
      if (now - f.start >= f.steps) {
        this.drop(f);
        this.fades.splice(i, 1);
      }
    }
    if (mapped) {
      // Draw straight to the display so bloom and exposure cannot change the scale.
      this.mapPipe ??= this.pipes.heatMap();
      const [a, b, c] = this.surfaces;
      this.mapGroup ??= bind(this.device, this.mapPipe, {
        0: this.viewBuf, 2: this.therm, 9: a, 10: b, 11: c, 20: this.poses.wood, 23: g.gas,
      });
      const map = passes.render(encoder, 'map', target);
      map.setPipeline(this.mapPipe);
      map.setBindGroup(0, this.mapGroup);
      map.draw(3);
      map.end();
      return;
    }
    let pass = passes.compute(encoder, 'frame');
    pass.setPipeline(this.pipes.bedLight);
    pass.setBindGroup(0, this.bedGroup);
    pass.dispatchWorkgroups(Math.ceil(this.w / 64));
    pass.setPipeline(this.pipes.blend);
    pass.setBindGroup(0, this.blendGroups[this.cur]);
    pass.dispatchWorkgroups(g.nx / 8, Math.ceil(g.ny / 28));
    if (this.airGroup) {
      pass.setPipeline(this.pipes.doubleFlame);
      pass.setBindGroup(0, this.airGroup);
      pass.dispatchWorkgroups(g.nx / 8, g.ny / 8);
    }
    pass.end();
    let rp = passes.render(encoder, 'composite', this.hdrView);
    rp = passes.stage(rp, 'composite/hearth');
    rp.setPipeline(this.pipes.composite);
    rp.setBindGroup(0, this.compositeGroup);
    rp.draw(3);
    if (this.fades.length) {
      rp.setPipeline(this.pipes.remnant);
      rp.setBindGroup(0, this.remnantGroup);
      for (const f of this.fades) {
        const t = (now - f.start) / f.steps;
        const shown = f.whole ? 1 - smooth(t) : 1;
        const blocks = f.crumble ? f.crumble.crumbs.map(c => pose(c, (now - f.born) * DT)) : [[0, 0, 0, 1]];
        this.device.queue.writeBuffer(f.uniform, 4 * (CRUMBS_AT - 1), new Float32Array(
          [shown, ...blocks.flatMap(([drop, turn, glow, left]) => [drop * this.h / VIEW_HEIGHT, turn, glow, left])]));
        rp.setBindGroup(1, f.group);
        rp.draw(4, blocks.length);
      }
    }
    const show = fireworks && this.show;
    if (show) {
      rp = passes.stage(rp, 'composite/fireworks');
      show.pose(fireworks, this.alpha);
      show.light(rp);
      show.draw(rp);
    }
    rp = passes.stage(rp, 'composite/sparks');
    rp.setPipeline(this.pipes.streak);
    rp.setBindGroup(0, this.streakGroup);
    rp.draw(4, SPARKS);
    if (this.spraying) {
      rp.setPipeline(this.pipes.stream);
      rp.setBindGroup(0, this.streamGroup);
      rp.draw(4, SPRAY + STREAMS);
    }
    rp.end();
    pass = passes.compute(encoder, 'bloom');
    pass = passes.stage(pass, 'bloom/halve');
    pass = this.runPyramid(pass, this.bloomGroups, this.bloom, this.glows, passes, 'bloom/glow');
    pass.end();
    const tp = passes.render(encoder, 'tone', target);
    tp.setPipeline(this.pipes.tone);
    tp.setBindGroup(0, this.toneGroup);
    tp.draw(3);
    tp.end();
  }
}
