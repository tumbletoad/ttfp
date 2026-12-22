// Project the volume once per step. At display time, blend its last two
// projections and light the hearth at the canvas's own resolution.

import type { EmberBed } from './bed';
import { BED_TOP, cameraWgsl, FLOOR, SLANT, SPAN_Z, VIEW_HEIGHT, WALL } from './camera';
import { type Crumb, type Crumble, landed, MAX_CRUMBS, pose } from './crumble';
import type { Volume } from './volume';
import noiseWgsl from './gpu/noise.wgsl';
import viewWgsl from './gpu/view.wgsl';
import lightWgsl from './gpu/light.wgsl';
import emitWgsl from './gpu/emit.wgsl';
import pyramidWgsl from './gpu/pyramid.wgsl';
import frameWgsl from './gpu/frame.wgsl';
import { SURFACE_TAU } from './material';
import compositeWgsl from './gpu/composite.wgsl';
import heatMapWgsl from './gpu/heat-map.wgsl';
import material from './gpu/material.wgsl';
import toneWgsl from './gpu/tone.wgsl';
import heldWgsl from './gpu/held.wgsl';
import letterWgsl from './gpu/letter.wgsl';
import chestnutsWgsl from './gpu/chestnuts.wgsl';
import roastWgsl from './gpu/roast.wgsl';
import { DEPTH_CELLS, DROPS, DT, type Grid, SPARKS, STEP, TOOL } from './grid';
import type { Look } from './look';
import { noise } from './rng';
import { bedHalf, type Log, type Scene, smooth, type V3 } from './scene';
import { compile } from './pipelines';
import { footprint, SURFACE_FORMATS, type Timber } from './timber';
import type { Poses } from './poses';
import { type Letter, Sheet } from './letter';
import { Chestnuts } from './chestnuts';
import { Roaster, type Treat } from './roast';
import { flameFront, sootTable, tint } from './spectrum';
import { cpu } from './profile';
import type { Passes } from './timing';

const NEAR = 0.03;
const FAR = [0.14, 0.35, 0.8];
const SPILL = 0.075;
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
const VIEW_FLOATS = 40;
const SALT_AT = 32;
/** Seconds until the last trace of copper has left the fire. */
const SALT_LASTS = 600;
/** SALT_CELLS in emit.wgsl. */
const SALT_CELLS = [1024, 192];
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

// Sweep and the thermometer follow a spent piece until the live surface takes over.
function spentAt(f: Fade, now: number, x: number, y: number): Log[] | undefined {
  const [left, top, w, h] = f.rect;
  if (now <= f.start + f.steps / 2 && x >= left && x < left + w && y >= top && y < top + h) return f.saved;
}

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

// Only ash, drops, vapour and what a hand holds up attenuate the light behind them.
const streak: GPUBlendComponent = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' };

async function renderPipelines(device: GPUDevice, format: GPUTextureFormat) {
  const lightTarget = lightFormat(device);
  const module = (code: string): GPUShaderModule => device.createShaderModule({ code });
  const light = module(cameraWgsl + noiseWgsl + viewWgsl + lightWgsl + emitWgsl);
  const pyramid = module(pyramidWgsl);
  const frame = module(viewWgsl + frameWgsl);
  const composite = module(cameraWgsl + viewWgsl + lightWgsl + material + compositeWgsl + heatMapWgsl);
  const tone = module(toneWgsl);
  const compute = (m: GPUShaderModule, entryPoint: string): GPUComputePipelineDescriptor =>
    ({ layout: 'auto', compute: { module: m, entryPoint } });
  const pipes = await compile(device, {
    emit: compute(light, 'emit'),
    stops: compute(light, 'lay_stops'),
    reveal: compute(light, 'reveal'),
    season: compute(light, 'season'),
    luminance: compute(pyramid, 'luminance'),
    halve: compute(pyramid, 'halve'),
    downsample: compute(pyramid, 'downsample'),
    blur: compute(pyramid, 'blur'),
    glow: compute(pyramid, 'glow'),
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
  const air = () => device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: composite, entryPoint: 'air_at' },
    fragment: { module: composite, entryPoint: 'arrow', targets: [{ format, blend: { color: streak, alpha: streak } }] },
    primitive: { topology: 'triangle-strip' },
  });
  return { ...pipes, heatMap, air };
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
  // At the simulation's resolution.
  private grid!: Grid;
  private near: GPUTexture[] = [];
  private stops!: GPUTexture;
  private previousStops!: GPUTexture;
  private flames: GPUTexture[] = [];
  private flameMix!: GPUTexture;
  private air?: GPUTexture;
  private airGroup?: GPUBindGroup;
  private emitGroups: GPUBindGroup[] = [];
  private salt?: GPUBuffer;
  private saltGroup!: GPUBindGroup;
  private saltUntil = 0;
  private stopsGroup!: GPUBindGroup;
  private revealGroups: GPUBindGroup[] = [];
  private moved = true;
  private projections = 0;
  private blendGroups: GPUBindGroup[] = [];
  private pyramid: GPUTexture[] = [];
  private pyramidGroups: GPUBindGroup[] = [];
  private lights: Blur[] = [];
  private spill: GPUTexture[] = [];
  private spillGroups: GPUBindGroup[] = [];
  private spillBlur!: Blur;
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
  private compositeGroup!: GPUBindGroup;
  private remnantGroup!: GPUBindGroup;
  private fades: Fade[] = [];
  /** Solver steps projected, and how far the display stands toward the next. */
  private ticks = 0;
  private dropsUntil = 0;
  private alpha = 1;
  private streakGroup!: GPUBindGroup;
  private hearth: GPUBindGroupEntry[] = [];
  roaster?: Roaster;
  private readonly roasters: { nuts?: Roaster; sweet?: Roaster } = {};
  sheet?: Sheet;
  private toneGroup!: GPUBindGroup;
  private mapPipe?: GPURenderPipeline;
  private mapGroup?: GPUBindGroup;
  private airPipe?: GPURenderPipeline;
  private arrows?: GPUBindGroup;
  private arrowCount = 0;
  /** The pixels of the picture in sight, with room for the glow of what lies just outside. */
  private sight: [number, number, number, number] = [0, 0, 0, 0];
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

  static async create(device: GPUDevice, format: GPUTextureFormat, wood: Promise<Timber>): Promise<Renderer> {
    const [timber, pipes, renderer] = await Promise.all([
      wood,
      renderPipelines(device, format),
      Promise.resolve().then(() => new Renderer(device)),
    ]);
    renderer.timber = timber;
    renderer.pipes = pipes;
    return renderer;
  }

  private constructor(private readonly device: GPUDevice) {
    this.viewBuf = device.createBuffer({ size: 4 * VIEW_FLOATS, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.toneBuf = device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.setBrightness('normal');
    const table = sootTable();
    this.soot = device.createBuffer({ size: table.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.soot, 0, table);
    this.view.set([...flameFront(), SLANT * SPAN_Z / (DEPTH_CELLS * VIEW_HEIGHT)], 24);
    this.view.set([...tint(table), 1 / DEPTH_CELLS], 28);
    this.linear = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
  }

  private gripExposure = 1;

  get treat(): Treat | undefined {
    return this.roaster?.held;
  }

  /** The first of a kind compiles its shader, so a fire without it pays nothing. */
  set treat(held: Treat | undefined) {
    if (this.roaster) this.roaster.held = undefined;
    if (!held) return;
    const nuts = held instanceof Chestnuts;
    this.roaster = this.roasters[nuts ? 'nuts' : 'sweet'] ??= new Roaster(this.device, lightFormat(this.device), { color: streak, alpha: streak },
      cameraWgsl + viewWgsl + lightWgsl + heldWgsl + (nuts ? chestnutsWgsl : roastWgsl));
    this.roaster.held = held;
  }

  /** Puts a letter in the picture with what it says, or takes it away. */
  post(letter?: Letter, text = ''): void {
    if (letter) {
      this.sheet ??= new Sheet(this.device, lightFormat(this.device), { color: streak, alpha: streak }, cameraWgsl + viewWgsl + lightWgsl + heldWgsl + letterWgsl);
      this.sheet.write(text, VIEW_HEIGHT / this.h);
      this.sheet.letter = letter;
    } else this.sheet?.clear();
  }

  /** Shows the part of the picture from `left`, `top` that spans `span` of it, in a target of `w` by `h` pixels. */
  show({ left, top, span }: Pick<Look, 'left' | 'top' | 'span'>, w: number, h: number): void {
    let x = left * this.w, y = top * this.h, across = span * this.w, down = span * this.h;
    // With a texel for every pixel, put them on top of each other.
    if (Math.abs(across - w) <= 1 && Math.abs(down - h) <= 1) {
      [across, down] = [w, h];
      x = Math.min(Math.round(x), this.w - w);
      y = Math.min(Math.round(y), this.h - h);
    }
    const arrow = Math.max(20, Math.floor(h / 13));
    this.arrowCount = Math.max(1, Math.floor(w / arrow)) * Math.max(1, Math.floor(h / arrow));
    this.device.queue.writeBuffer(this.toneBuf, 16, new Float32Array([x / this.w, y / this.h, across / this.w / w, down / this.h / h, w, h, arrow]));
    const pad = 3 * GLOW_WIDE * this.h / VIEW_HEIGHT;
    const x0 = Math.floor(Math.max(0, x - pad)), y0 = Math.floor(Math.max(0, y - pad));
    this.sight = [x0, y0, Math.ceil(Math.min(this.w, x + across + pad)) - x0, Math.ceil(Math.min(this.h, y + down + pad)) - y0];
  }

  setBrightness(value: Brightness): void {
    // Let the cue follow the room halfway, so a held split neither disappears nor looks alight.
    this.gripExposure = Math.sqrt(EXPOSURE.normal / EXPOSURE[value]);
    this.device.queue.writeBuffer(this.toneBuf, 0, new Float32Array([...GLOW_SHARE, EXPOSURE[value], INSET]));
  }

  private blur(
    src: GPUTexture, level: number, sigma: number, owned: (GPUTexture | GPUBuffer)[], keep = false, pipe = this.pipes.blur,
  ): Blur {
    const d = this.device;
    const { width: w, height: h } = src;
    const usage = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING;
    const tmp = tex(d, w, h, 'rgba16float', usage);
    // The horizontal pass reads the level for the last time unless another blur still needs it.
    const out = keep ? tex(d, w, h, 'rgba16float', usage) : src;
    owned.push(tmp);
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
    const group = (u: GPUBuffer, a: GPUTexture, b: GPUTexture): GPUBindGroup =>
      d.createBindGroup({
        layout: pipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: u } },
          { binding: 1, resource: a.createView() },
          { binding: 2, resource: b.createView() },
          ...(pipe === this.pipes.glow ? [{ binding: 5, resource: this.linear }] : []),
        ],
      });
    return { level, sigma, out, groups: [group(uniform(1), src, tmp), group(uniform(0), tmp, out)], size: [w, h] };
  }

  private halvings(
    base: GPUTexture,
    levels: number,
    owned: (GPUTexture | GPUBuffer)[],
    pipe = this.pipes.halve,
    start = 1,
  ): [GPUTexture[], GPUBindGroup[], GPUBuffer[]] {
    const d = this.device;
    const textures: GPUTexture[] = [];
    const groups: GPUBindGroup[] = [];
    const uniforms: GPUBuffer[] = [];
    let src = base;
    for (let l = start; l <= levels; l++) {
      const lw = Math.max(Math.floor(base.width / 2 ** l), 1);
      const lh = Math.max(Math.floor(base.height / 2 ** l), 1);
      const t = tex(d, lw, lh, 'rgba16float', GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING);
      const u = d.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      d.queue.writeBuffer(u, 0, new Uint32Array([0, 0, lw, lh]));
      uniforms.push(u);
      owned.push(t, u);
      groups.push(
        d.createBindGroup({
          layout: pipe.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: u } },
            { binding: 1, resource: src.createView() },
            { binding: 2, resource: t.createView() },
            ...(pipe === this.pipes.downsample ? [{ binding: 5, resource: this.linear }] : []),
          ],
        }),
      );
      textures.push(t);
      src = t;
    }
    return [textures, groups, uniforms];
  }

  /** Seed the ash on opening. On resize only the newly visible bed needs embers. */
  setGrid(grid: Grid, scene: Scene, sparks: GPUBuffer, bed: EmberBed, spread?: number): void {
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
    this.previousStops = tex(d, nx, ny, HDR, GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST);
    owned.push(...this.near, this.stops, this.previousStops);
    this.flameMix = tex(d, nx, ny, 'rgba16float', usage);
    // The heat and light passes finish with this scratch image before the near-light blend.
    this.aux = tex(d, nx, ny, HDR, usage);
    const fresh = spread === undefined;
    if (fresh) {
      this.forget();
      this.dropsUntil = this.saltUntil = 0;
      this.salt?.destroy();
      this.salt = d.createBuffer({ size: 16 * SALT_CELLS[0] * SALT_CELLS[1], usage: GPUBufferUsage.STORAGE });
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
      pass.setBindGroup(0, d.createBindGroup({
        layout: this.pipes.carry.getBindGroupLayout(0),
        entries: [
          { binding: 5, resource: { buffer: this.therm } },
          { binding: 16, resource: { buffer: old.gridUniform } },
          { binding: 17, resource: { buffer: grid.gridUniform } },
          { binding: 18, resource: { buffer: heat } },
        ],
      }));
      pass.dispatchWorkgroups(nx / 8, ny / 8);
      pass.end();
      d.queue.submit([encoder.finish()]);
    }
    for (const r of previous) r.destroy();
    this.timber.heat.grid(this.therm, nx, ny, fresh);
    owned.push(...this.flames, this.flameMix, this.aux, this.therm);
    [this.auxLevels, this.auxGroups] = this.halvings(this.aux, 1, owned);
    this.auxBlur = this.blur(this.auxLevels[0], 1, SURFACE_REACH / (2 * h), owned);
    this.saltGroup = d.createBindGroup({
      layout: this.pipes.season.getBindGroupLayout(0),
      entries: [this.viewBuf, grid.buffer, this.salt!].map((buffer, i) => ({ binding: [0, 1, 20][i], resource: { buffer } })),
    });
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
    const [pyramid, groups, uniforms] = this.halvings(this.flames[0], Math.max(...wanted), owned);
    this.pyramid = pyramid;
    this.pyramidGroups = groups;
    this.pyramidFirst = this.flames.map((f) =>
      d.createBindGroup({
        layout: this.pipes.luminance.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniforms[0] } },
          { binding: 1, resource: f.createView() },
          { binding: 2, resource: pyramid[0].createView() },
          { binding: 3, resource: this.aux.createView() },
        ],
      }),
    );
    this.lights = [NEAR, ...FAR].map((sigma, i) => {
      const l = wanted[i];
      return this.blur(pyramid[l - 1], l, sigma / (h * 2 ** l), owned, l === wanted[i + 1]);
    });
    // Keep the color of the blended flames at a coarser scale than their shadows.
    const level = Math.max(2, levelFor(SPILL));
    [this.spill, this.spillGroups] = this.halvings(this.flameMix, level, owned, this.pipes.downsample, 2);
    this.spillBlur = this.blur(this.spill[level - 2], level, SPILL / (2 ** level * h), owned, false, this.pipes.glow);
    this.bindSparks(sparks);
    this.thermalGroup = d.createBindGroup({
      layout: this.pipes.thermal.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.viewBuf } },
        { binding: 1, resource: { buffer: this.grid.buffer } },
        { binding: 5, resource: { buffer: this.therm } },
        { binding: 6, resource: this.auxBlur.out.createView() },
        { binding: 7, resource: this.lights[0].out.createView() },
        { binding: 8, resource: this.linear },
        { binding: 14, resource: this.stops.createView() },
        { binding: 19, resource: { buffer: sparks } },
      ],
    });
    this.cur = 0;
  }

  get probe() {
    const [a, b, c] = this.surfaces;
    const spent = (x: number, y: number) => this.fades.filter(f => spentAt(f, this.ticks + this.alpha, x, y));
    return { therm: this.therm, a, b, c, spent };
  }

  /** The textures at the canvas's resolution. */
  resize(w: number, h: number): void {
    const d = this.device;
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
    const pitch = VIEW_HEIGHT / h;
    const levelFor = (sigma: number): number => Math.min(Math.max(Math.floor(Math.log2(sigma / pitch / 2.5)), 1), 8);
    const wanted = [GLOW_NEAR, GLOW_WIDE].map(levelFor);
    // Skip the half-size image when neither glow needs it.
    const start = Math.min(2, ...wanted);
    const [bloom, groups] = this.halvings(this.hdr, Math.max(...wanted), owned, this.pipes.downsample, start);
    this.bloom = bloom;
    this.bloomGroups = groups;
    this.glows = [GLOW_NEAR, GLOW_WIDE].map((sigma, i) => {
      const l = wanted[i];
      return this.blur(bloom[l - start], l, sigma / pitch / 2 ** l, owned, l === wanted[i + 1], this.pipes.glow);
    });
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
    const group = d.createBindGroup({
      layout: this.pipes.remnant.getBindGroupLayout(1),
      entries: [{ binding: 0, resource: { buffer: uniform } }, ...textures.map((t, i) => ({ binding: i + 1, resource: t.createView() }))],
    });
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

  /** Take the topmost spent piece under the press in the first half of its fade. */
  sweepSpent(scene: Scene, x: number, y: number): boolean {
    for (let i = this.fades.length - 1; i >= 0; i--) {
      const f = this.fades[i];
      const saved = spentAt(f, this.ticks + this.alpha, (x + scene.halfWidth) / scene.pitch, (VIEW_HEIGHT - y) / scene.pitch);
      if (!saved) continue;
      const old = scene.pickSaved(x, y, saved);
      if (!old || old.log.grain !== f.grain) continue;
      // Match the last drawn pile and the one-code depth tolerance in remnant().
      const live = scene.pickSaved(x, y, this.poses.logs.map(l => this.poses.shown?.get(l.grain) ?? l));
      const depth = (z: number) => Math.round(255 * Math.max(0, Math.min(1, (z - WALL) / SPAN_Z)));
      if (live && depth(live.point[2]) > depth(old.point[2]) + 1) continue;
      this.drop(f);
      this.fades.splice(i, 1);
      return true;
    }
    return false;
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
    encoder.copyTextureToTexture({ texture: this.stops }, { texture: this.previousStops }, [this.grid.nx, this.grid.ny]);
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
    encoder.copyTextureToTexture({ texture: this.stops, origin }, { texture: this.previousStops, origin }, [8 * w, 8 * h]);
    this.viewU[22] = x + 1;
    this.viewU[23] = y + 1;
    const pass = encoder.beginComputePass({ timestampWrites: this.timeEvent?.('preview') });
    this.layStops(pass, w, h);
    pass.setPipeline(this.pipes.emit);
    pass.setBindGroup(0, this.emitGroups[this.cur]);
    pass.dispatchWorkgroups(w, h);
    pass.end();
  }

  bindFrame(): void {
    const d = this.device;
    const [a, b, c] = this.surfaces.map(t => t.createView());
    // Keep the direct cubic below three canvas pixels per doubled-grid texel.
    const { nx, ny } = this.grid;
    const twice = this.w * this.h >= 12 * nx * ny;
    if (this.air && (!twice || this.air.width !== 2 * nx || this.air.height !== 2 * ny)) {
      this.air.destroy();
      this.air = undefined;
    }
    if (twice) this.air ??= tex(d, 2 * nx, 2 * ny, HDR, GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING);
    const flame = this.flameMix.createView();
    const air = this.air?.createView();
    this.airGroup = air && d.createBindGroup({
      layout: this.pipes.doubleFlame.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.viewBuf } },
        { binding: 3, resource: flame },
        { binding: 12, resource: air },
      ],
    });
    this.stopsGroup = d.createBindGroup({
      layout: this.pipes.stops.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.viewBuf } },
        { binding: 11, resource: a },
        { binding: 13, resource: this.stops.createView() },
        { binding: 15, resource: c },
        { binding: 16, resource: this.previousStops.createView() },
      ],
    });
    this.blendGroups = [0, 1].map((cur) =>
      d.createBindGroup({
        layout: this.pipes.blend.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.viewBuf } },
          { binding: 1, resource: this.flames[1 - cur].createView() },
          { binding: 2, resource: this.flames[cur].createView() },
          { binding: 3, resource: flame },
          { binding: 4, resource: this.near[1 - cur].createView() },
          { binding: 5, resource: this.near[cur].createView() },
          { binding: 6, resource: this.aux.createView() },
          { binding: 7, resource: this.linear },
          { binding: 8, resource: { buffer: this.grid.buffer } },
          { binding: 9, resource: this.stops.createView() },
        ],
      }),
    );
    this.bedGroup = d.createBindGroup({
      layout: this.pipes.bedLight.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.viewBuf } },
        { binding: 1, resource: { buffer: this.soot } },
        { binding: 2, resource: { buffer: this.therm } },
        { binding: 4, resource: this.lights[0].out.createView() },
        { binding: 8, resource: this.linear },
        { binding: 9, resource: a },
        { binding: 18, resource: { buffer: this.bedLight } },
      ],
    });
    const hearth: GPUBindGroupEntry[] = this.hearth = [
      { binding: 0, resource: { buffer: this.viewBuf } },
      { binding: 1, resource: { buffer: this.soot } },
      { binding: 2, resource: { buffer: this.therm } },
      { binding: 3, resource: flame },
      { binding: 4, resource: this.lights[0].out.createView() },
      { binding: 5, resource: this.lights[1].out.createView() },
      { binding: 6, resource: this.lights[2].out.createView() },
      { binding: 7, resource: this.lights[3].out.createView() },
      { binding: 8, resource: this.linear },
      { binding: 9, resource: a },
      { binding: 10, resource: b },
      { binding: 11, resource: c },
      { binding: 13, resource: air ?? flame },
      { binding: 16, resource: this.aux.createView() },
      { binding: 17, resource: this.stops.createView() },
      { binding: 19, resource: { buffer: this.bedLight } },
      { binding: 20, resource: { buffer: this.poses.wood } },
      { binding: 21, resource: { buffer: this.timber.heat.table } },
      { binding: 22, resource: this.spillBlur.out.createView() },
    ];
    for (const roaster of Object.values(this.roasters)) roaster.forget();
    this.mapGroup = undefined;
    this.arrows = undefined;
    this.sheet?.forget();
    this.compositeGroup = d.createBindGroup({ layout: this.pipes.composite.getBindGroupLayout(0), entries: hearth });
    // A remnant brings its own material and wood.
    this.remnantGroup = d.createBindGroup({
      layout: this.pipes.remnant.getBindGroupLayout(0),
      entries: hearth.filter(e => ![10, 11, 20, 21].includes(e.binding)),
    });
    this.toneGroup = d.createBindGroup({
      layout: this.pipes.tone.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.toneBuf } },
        { binding: 1, resource: this.hdrView },
        { binding: 2, resource: this.glows[0].out.createView() },
        { binding: 3, resource: this.glows[1].out.createView() },
        { binding: 4, resource: this.linear },
      ],
    });
  }

  private bindSparks(sparks: GPUBuffer): void {
    this.streakGroup = this.device.createBindGroup({
      layout: this.pipes.streak.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.viewBuf } },
        { binding: 1, resource: { buffer: this.soot } },
        { binding: 5, resource: this.lights[1].out.createView() },
        { binding: 8, resource: this.linear },
        { binding: 15, resource: { buffer: sparks } },
      ],
    });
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
    u[8] = g.at.mu;
    v[9] = reach;
    u[10] = g.at.mv;
    v[11] = 1 - Math.exp(-DT / SURFACE_TAU);
    u[12] = g.at.gust;
    u[13] = g.at.heat;
    v[14] = DT;
    u[15] = g.at.light;
    u[16] = g.at.burn;
    u[17] = g.at.air;
    u[18] = g.at.emb;
    const near = this.lights[0];
    v[19] = g.h * 2 ** near.level;
    v[20] = 1 / near.size[0];
    v[21] = 1 / near.size[1];
    v[37] = this.poses.gripLight(alpha) * this.gripExposure;
    v[38] = this.poses.pileLight(alpha) * this.gripExposure;
    u[36] = v[37] ? this.poses.gripSlot : 0;
    this.alpha = alpha;

    this.device.queue.writeBuffer(this.viewBuf, 0, this.view);
    u[22] = u[23] = 0;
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
    return this.device.createBindGroup({
      layout: (previous ? this.pipes.reveal : this.pipes.emit).getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.viewBuf } },
        { binding: 2, resource: { buffer: this.soot } },
        { binding: 3, resource: this.flames[cur].createView() },
        { binding: 8, resource: this.linear },
        { binding: 9, resource: volume.heat.createView() },
        { binding: 10, resource: volume.velocity.createView() },
        { binding: 12, resource: this.near[cur].createView() },
        { binding: 14, resource: this.stops.createView() },
        { binding: 20, resource: { buffer: this.salt! } },
        ...(previous ? [
          { binding: 16, resource: this.previousStops.createView() },
        ] : [
          { binding: 1, resource: { buffer: this.grid.buffer } },
          { binding: 4, resource: this.aux.createView() },
          { binding: 5, resource: { buffer: this.therm } },
        ]),
      ],
    });
  }

  /** Aims this step's salt and swaps its copies, until the last of it has burned away. */
  private season(): void {
    const { step, stepUint } = this.grid, v = this.view;
    const falls = stepUint[STEP.tool] === TOOL.copper;
    if (falls) this.saltUntil = this.ticks + SALT_LASTS / DT;
    v[SALT_AT] = step[STEP.aim];
    v[SALT_AT + 1] = step[STEP.aim + 1];
    v[SALT_AT + 2] = falls ? 2.5 * DT : 0;
    v[SALT_AT + 3] = this.ticks < this.saltUntil ? 2 - this.ticks % 2 : 0;
  }

  project(encoder: GPUCommandEncoder, passes: Passes, reach: number, volume: Volume, heat: boolean): void {
    const g = this.grid;
    if (heat) this.season();
    // The wood's heat follows the fire's reach step by step, also between frames.
    this.update(1, reach);
    this.cur = volume.current;
    if (heat) {
      this.ticks++;
      if (g.stepUint[STEP.tool] || g.step[STEP.steam] > 0) this.dropsUntil = this.ticks + Math.ceil(0.5 / DT);
    }
    if (this.moved && this.projections) this.saveStops(encoder);
    this.projections++;
    let pass = passes.compute(encoder, 'light');
    pass = passes.stage(pass, 'light/emit');
    if (heat && this.view[SALT_AT + 3]) {
      pass.setPipeline(this.pipes.season);
      pass.setBindGroup(0, this.saltGroup);
      pass.dispatchWorkgroups(SALT_CELLS[0] / 8, SALT_CELLS[1] / 8);
    }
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
      pass = passes.stage(pass, 'light/thermal');
      pass.setPipeline(this.pipes.thermal);
      pass.setBindGroup(0, this.thermalGroup);
      pass.dispatchWorkgroups(Math.ceil(g.nx / 8), Math.ceil(g.ny / 8));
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
    const glow = levels === this.bloom || levels === this.spill;
    const reduce = glow ? this.pipes.downsample : this.pipes.halve;
    groups.forEach((group, l) => {
      pass.setPipeline(l === 0 && levels === this.pyramid ? this.pipes.luminance : reduce);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(Math.ceil(levels[l].width / 8), Math.ceil(levels[l].height / 8));
    });
    if (passes && blurStage) pass = passes.stage(pass, blurStage);
    pass.setPipeline(glow ? this.pipes.glow : this.pipes.blur);
    for (const b of blurs) {
      for (const group of b.groups) {
        pass.setBindGroup(0, group);
        pass.dispatchWorkgroups(Math.ceil(b.size[0] / 8), Math.ceil(b.size[1] / 8));
      }
    }
    return pass;
  }

  private showAir(pass: GPURenderPassEncoder): void {
    this.airPipe ??= this.pipes.air();
    this.arrows ??= this.device.createBindGroup({
      layout: this.airPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.viewBuf } },
        { binding: 23, resource: { buffer: this.grid.buffer } },
        { binding: 24, resource: { buffer: this.toneBuf } },
      ],
    });
    pass.setPipeline(this.airPipe);
    pass.setBindGroup(0, this.arrows);
    pass.draw(4, this.arrowCount);
  }

  /** One displayed frame into `target`. */
  frame(encoder: GPUCommandEncoder, target: GPUTextureView, passes: Passes, mapped = false, flow = false): void {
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
      // The thermometer reads values before bloom or exposure. The same color
      // should mean the same heat on Dim and Bright.
      this.mapPipe ??= this.pipes.heatMap();
      this.mapGroup ??= this.device.createBindGroup({
        layout: this.mapPipe.getBindGroupLayout(0),
        entries: [
          ...this.hearth.filter(e => [0, 2, 9, 10, 11, 20].includes(e.binding)),
          { binding: 23, resource: { buffer: g.buffer } },
          { binding: 24, resource: { buffer: this.toneBuf } },
        ],
      });
      const map = passes.render(encoder, 'tone', target, 'clear');
      map.setPipeline(this.mapPipe);
      map.setBindGroup(0, this.mapGroup);
      map.draw(3);
      if (flow) this.showAir(map);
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
    pass = this.runPyramid(pass, this.spillGroups, this.spill, [this.spillBlur]);
    if (this.airGroup) {
      pass.setPipeline(this.pipes.doubleFlame);
      pass.setBindGroup(0, this.airGroup);
      pass.dispatchWorkgroups(g.nx / 8, g.ny / 8);
    }
    pass.end();
    let rp = passes.render(encoder, 'composite', this.hdrView, 'clear');
    rp = passes.stage(rp, 'composite/hearth');
    rp.setScissorRect(...this.sight);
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
    rp = passes.stage(rp, 'composite/sparks');
    rp.setPipeline(this.pipes.streak);
    rp.setBindGroup(0, this.streakGroup);
    rp.draw(4, SPARKS + (this.ticks < this.dropsUntil ? DROPS : 0));
    const held = () => this.hearth.filter(e => [0, 1, 3, 4, 5, 6, 8, 19].includes(e.binding));
    this.roaster?.draw(rp, held);
    this.sheet?.draw(rp, held);
    rp.end();
    pass = passes.compute(encoder, 'bloom');
    pass = passes.stage(pass, 'bloom/halve');
    pass = this.runPyramid(pass, this.bloomGroups, this.bloom, this.glows, passes, 'bloom/glow');
    pass.end();
    const tp = passes.render(encoder, 'tone', target, 'clear');
    tp.setPipeline(this.pipes.tone);
    tp.setBindGroup(0, this.toneGroup);
    tp.draw(3);
    if (flow) this.showAir(tp);
    tp.end();
  }
}
