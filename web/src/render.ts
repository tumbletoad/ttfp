// Project the volume once per step. At display time, blend its last two
// projections and light the hearth at the canvas's own resolution.

import { BED_TOP, cameraWgsl, FLOOR, VIEW_HEIGHT } from './camera';
import type { Volume } from './volume';
import noiseWgsl from './gpu/noise.wgsl';
import sceneWgsl from './gpu/scene.wgsl';
import lightWgsl from './gpu/light.wgsl';
import emitWgsl from './gpu/emit.wgsl';
import pyramidWgsl from './gpu/pyramid.wgsl';
import frameWgsl from './gpu/frame.wgsl';
import compositeWgsl from './gpu/composite.wgsl';
import surfacesWgsl from './gpu/surfaces.wgsl';
import toneWgsl from './gpu/tone.wgsl';
import { DT, type Grid } from './grid';
import { noise } from './rng';
import { type Scene, smooth } from './scene';
import { flameFront, sootTable, tint } from './spectrum';
import { cpu } from './profile';
import type { Passes } from './timing';

const NEAR = 0.03;
const FAR = [0.14, 0.35, 0.8];
const GLOW_NEAR = 0.01;
const GLOW_WIDE = 0.045;
/** Of the eye's glow around bright light: the shares of the near and the wide glow. */
const GLOW_SHARE: [number, number] = [0.1, 0.03];
const EXPOSURE = 2.5;
/** The eye adapts to a darker picture over this many seconds. */
const ADAPT_TAU = 2;
const INSET = 0.08;
/** The width the surface's heat takes the air and gas around it over, meters, and how fast it follows them. */
const SURFACE_REACH = 0.01;
const SURFACE_TAU = 2;
const SPARK_LIGHT = 4;
const SPARK_PITCH = 0.01;
const AFTERGLOW = 0.006;
const TRAIL = 2;
const VIEW_FLOATS = 32;

const HDR: GPUTextureFormat = 'rgba16float';
const SURFACE_FORMATS: GPUTextureFormat[] = ['rgba8unorm-srgb', 'rgba8unorm', 'rgba16float'];

interface Blur {
  level: number;
  sigma: number;
  out: GPUTexture;
  groups: [GPUBindGroup, GPUBindGroup];
  size: [number, number];
}

const tex = (device: GPUDevice, w: number, h: number, format: GPUTextureFormat, usage: number): GPUTexture =>
  device.createTexture({ size: [Math.max(w, 1), Math.max(h, 1)], format, usage });

export class Renderer {
  private readonly view = new Float32Array(VIEW_FLOATS);
  private readonly viewU = new Uint32Array(this.view.buffer);
  private readonly viewBuf: GPUBuffer;
  private readonly toneBuf: GPUBuffer;
  private readonly soot: GPUBuffer;
  private readonly linear: GPUSampler;
  /** The eye's adaptation to the picture's brightness, a factor on the exposure. */
  private readonly adaptBuf: GPUBuffer;
  private adaptGroup!: GPUBindGroup;
  private readonly pipes: {
    emit: GPUComputePipeline;
    stops: GPUComputePipeline;
    luminance: GPUComputePipeline;
    halve: GPUComputePipeline;
    downsample: GPUComputePipeline;
    blur: GPUComputePipeline;
    glow: GPUComputePipeline;
    adapt: GPUComputePipeline;
    blend: GPUComputePipeline;
    bedLight: GPUComputePipeline;
    thermal: GPUComputePipeline;
    carry: GPUComputePipeline;
    surfaces: GPURenderPipeline;
    composite: GPURenderPipeline;
    streak: GPURenderPipeline;
    tone: GPURenderPipeline;
  };
  // At the simulation's resolution.
  private grid!: Grid;
  private near: GPUTexture[] = [];
  private nearMix!: GPUTexture;
  private stops!: GPUTexture;
  private flames: GPUTexture[] = [];
  private flameMix!: GPUTexture;
  private emitGroups: GPUBindGroup[] = [];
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
  private surfaces: GPUTexture[] = [];
  private old: GPUTexture[] | undefined;
  private bloom: GPUTexture[] = [];
  private bloomGroups: GPUBindGroup[] = [];
  private glows: Blur[] = [];
  private bedLight!: GPUBuffer;
  private bedGroup!: GPUBindGroup;
  private compositeGroup!: GPUBindGroup;
  private streakGroup!: GPUBindGroup;
  private toneGroup!: GPUBindGroup;
  /** With `profile`: the timestamp writes for a pass of a change's work, by its name. */
  timeEvent: ((name: string) => GPUComputePassTimestampWrites | undefined) | undefined;
  private aux!: GPUTexture;
  private auxLevels: GPUTexture[] = [];
  private auxGroups: GPUBindGroup[] = [];
  private auxBlur!: Blur;
  private therm!: GPUBuffer;
  private thermalGroup!: GPUBindGroup;
  /** What is made for the grid shown and for the canvas's size, let go when either changes. */
  private perGrid: (GPUTexture | GPUBuffer)[] = [];
  private perSize: (GPUTexture | GPUBuffer)[] = [];

  constructor(private readonly device: GPUDevice, format: GPUTextureFormat) {
    this.viewBuf = device.createBuffer({ size: 4 * VIEW_FLOATS, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.toneBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.toneBuf, 0, new Float32Array([GLOW_SHARE[0], GLOW_SHARE[1], EXPOSURE, INSET]));
    const table = sootTable();
    this.soot = device.createBuffer({ size: table.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.soot, 0, table);
    this.view.set([...flameFront(), 0], 24);
    this.view.set([...tint(table), 0], 28);
    this.adaptBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE, mappedAtCreation: true });
    new Float32Array(this.adaptBuf.getMappedRange()).fill(1);
    this.adaptBuf.unmap();
    this.linear = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });

    const module = (code: string): GPUShaderModule => device.createShaderModule({ code });
    const light = module(cameraWgsl + noiseWgsl + lightWgsl + emitWgsl);
    const pyramid = module(pyramidWgsl);
    const frame = module(lightWgsl + frameWgsl);
    const composite = module(cameraWgsl + lightWgsl + compositeWgsl);
    const surfaces = module(cameraWgsl + noiseWgsl + sceneWgsl + surfacesWgsl);
    const tone = module(toneWgsl);
    const compute = (m: GPUShaderModule, entryPoint: string): GPUComputePipeline =>
      device.createComputePipeline({ layout: 'auto', compute: { module: m, entryPoint } });
    const add: GPUBlendState = { color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' }, alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' } };
    this.pipes = {
      emit: compute(light, 'emit'),
      stops: compute(light, 'lay_stops'),
      luminance: compute(pyramid, 'luminance'),
      halve: compute(pyramid, 'halve'),
      downsample: compute(pyramid, 'downsample'),
      blur: compute(pyramid, 'blur'),
      glow: compute(pyramid, 'glow'),
      adapt: compute(pyramid, 'adapt'),
      blend: compute(frame, 'blend'),
      bedLight: compute(composite, 'bed_light'),
      thermal: compute(light, 'thermal'),
      carry: compute(light, 'carry_heat'),
      surfaces: device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: surfaces, entryPoint: 'full' },
        fragment: { module: surfaces, entryPoint: 'surfaces', targets: SURFACE_FORMATS.map((format) => ({ format })) },
      }),
      composite: device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: composite, entryPoint: 'full' },
        fragment: { module: composite, entryPoint: 'composite', targets: [{ format: HDR }] },
      }),
      streak: device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: composite, entryPoint: 'streak_vs' },
        fragment: { module: composite, entryPoint: 'streak_fs', targets: [{ format: HDR, blend: add }] },
        primitive: { topology: 'triangle-strip' },
      }),
      tone: device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: tone, entryPoint: 'full' },
        fragment: { module: tone, entryPoint: 'tone', targets: [{ format }] },
      }),
    };
  }

  private blur(src: GPUTexture, level: number, sigma: number, owned: (GPUTexture | GPUBuffer)[], pipe = this.pipes.blur): Blur {
    const d = this.device;
    const { width: w, height: h } = src;
    const usage = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING;
    const tmp = tex(d, w, h, 'rgba16float', usage);
    const out = tex(d, w, h, 'rgba16float', usage);
    owned.push(tmp, out);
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

  /** A fresh bed starts hot under the ash. A resize keeps the existing heat. */
  setGrid(grid: Grid, fresh?: Scene): void {
    const d = this.device;
    const previous = this.perGrid;
    const old = this.grid;
    const heat = this.therm;
    const owned: (GPUTexture | GPUBuffer)[] = [];
    this.perGrid = owned;
    this.grid = grid;
    const { nx, ny, h } = grid;
    const usage = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING;
    this.flames = [tex(d, nx, ny, 'rgba16float', usage), tex(d, nx, ny, 'rgba16float', usage)];
    this.near = [tex(d, nx, ny, HDR, usage), tex(d, nx, ny, HDR, usage)];
    this.nearMix = tex(d, nx, ny, HDR, usage);
    this.stops = tex(d, nx, ny, HDR, usage);
    owned.push(...this.near, this.nearMix, this.stops);
    this.flameMix = tex(d, nx, ny, 'rgba16float', usage);
    this.aux = tex(d, nx, ny, 'rgba16float', usage);
    this.therm = d.createBuffer({ size: 4 * nx * ny, usage: GPUBufferUsage.STORAGE, mappedAtCreation: fresh !== undefined });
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
    } else {
      const temp = new Float32Array(this.therm.getMappedRange()).fill(700);
      for (let i = 0; i < nx; i++) {
        const x = (i + 0.5 - 0.5 * nx) * h;
        const hot = smooth((fresh.bedHalf - Math.abs(x)) / 0.09) * (650 + 115 * noise(fresh.key, x / 0.07, 0.5));
        for (let j = 0; (j + 0.5) * h < BED_TOP + 0.18; j++) {
          const y = (j + 0.5) * h;
          temp[j * nx + i] += hot * smooth(1 - (y - BED_TOP) / 0.18) * smooth(1 + (y - FLOOR) / 0.05);
        }
      }
      this.therm.unmap();
    }
    for (const r of previous) r.destroy();
    owned.push(...this.flames, this.flameMix, this.aux, this.therm);
    [this.auxLevels, this.auxGroups] = this.halvings(this.aux, 1, owned);
    this.auxBlur = this.blur(this.auxLevels[0], 1, SURFACE_REACH / (2 * h), owned);
    this.emitGroups = [];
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
      return this.blur(pyramid[l - 1], l, sigma / (h * 2 ** l), owned);
    });
    this.thermalGroup = d.createBindGroup({
      layout: this.pipes.thermal.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.viewBuf } },
        { binding: 1, resource: { buffer: this.grid.buffer } },
        { binding: 5, resource: { buffer: this.therm } },
        { binding: 6, resource: this.auxBlur.out.createView() },
        { binding: 7, resource: this.lights[0].out.createView() },
        { binding: 8, resource: this.linear },
      ],
    });
    this.cur = 0;
    this.bindFrame();
  }

  /** The textures at the canvas's resolution. */
  resize(w: number, h: number): void {
    const d = this.device;
    for (const r of this.perSize) r.destroy();
    const owned: (GPUTexture | GPUBuffer)[] = [];
    this.perSize = owned;
    this.w = w;
    this.h = h;
    this.hdr = tex(d, w, h, HDR, GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING);
    this.bedLight = d.createBuffer({ size: w * 32, usage: GPUBufferUsage.STORAGE });
    owned.push(this.hdr, this.bedLight);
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
      return this.blur(bloom[l - start], l, sigma / pitch / 2 ** l, owned, this.pipes.glow);
    });
    const smallest = bloom[bloom.length - 1];
    const u = d.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    owned.push(u);
    const data = new ArrayBuffer(16);
    new Float32Array(data)[0] = 1 - Math.exp(-DT / ADAPT_TAU);
    new Uint32Array(data).set([0, smallest.width, smallest.height], 1);
    d.queue.writeBuffer(u, 0, data);
    this.adaptGroup = d.createBindGroup({
      layout: this.pipes.adapt.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: u } },
        { binding: 1, resource: smallest.createView() },
        { binding: 4, resource: { buffer: this.adaptBuf } },
      ],
    });
  }

  /** Draws the hearth of `scene` once, fading in from the one shown if `fade`. */
  setScene(scene: GPUBuffer, fade: boolean): void {
    cpu?.open('surfaces');
    const d = this.device;
    if (this.old) for (const t of this.old) t.destroy();
    this.old = fade && this.surfaces.length ? this.surfaces : undefined;
    if (!fade) for (const t of this.surfaces) t.destroy();
    this.emitGroups = [];
    this.surfaces = SURFACE_FORMATS.map((f) => tex(d, this.w, this.h, f, GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING));
    const encoder = d.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: this.surfaces.map((t) => ({ view: t.createView(), loadOp: 'clear' as const, storeOp: 'store' as const })),
      ...(this.timeEvent ? { timestampWrites: this.timeEvent('surfaces') } : {}),
    });
    pass.setPipeline(this.pipes.surfaces);
    pass.setBindGroup(0, d.createBindGroup({ layout: this.pipes.surfaces.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: scene } }] }));
    pass.draw(3);
    pass.end();
    d.queue.submit([encoder.finish()]);
    this.bindFrame();
    cpu?.close();
  }

  /** Lets go of the hearth the picture faded from. */
  faded(): void {
    if (!this.old) return;
    for (const t of this.old) t.destroy();
    this.old = undefined;
    this.bindFrame();
  }

  private bindFrame(): void {
    if (!this.grid || !this.hdr || !this.surfaces.length) return;
    const d = this.device;
    const old = this.old ?? this.surfaces;
    const views = (ts: GPUTexture[]): GPUTextureView[] => ts.map((t) => t.createView());
    const [a, b, c] = views(this.surfaces);
    const [oa, ob, oc] = views(old);
    this.blendGroups = [0, 1].map((cur) =>
      d.createBindGroup({
        layout: this.pipes.blend.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.viewBuf } },
          { binding: 1, resource: this.flames[1 - cur].createView() },
          { binding: 2, resource: this.flames[cur].createView() },
          { binding: 3, resource: this.flameMix.createView() },
          { binding: 4, resource: this.near[1 - cur].createView() },
          { binding: 5, resource: this.near[cur].createView() },
          { binding: 6, resource: this.nearMix.createView() },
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
        { binding: 18, resource: { buffer: this.bedLight } },
      ],
    });
    this.compositeGroup = d.createBindGroup({
      layout: this.pipes.composite.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.viewBuf } },
        { binding: 1, resource: { buffer: this.soot } },
        { binding: 2, resource: { buffer: this.therm } },
        { binding: 3, resource: this.flameMix.createView() },
        { binding: 4, resource: this.lights[0].out.createView() },
        { binding: 5, resource: this.lights[1].out.createView() },
        { binding: 6, resource: this.lights[2].out.createView() },
        { binding: 7, resource: this.lights[3].out.createView() },
        { binding: 8, resource: this.linear },
        { binding: 9, resource: a },
        { binding: 10, resource: b },
        { binding: 11, resource: c },
        { binding: 12, resource: oa },
        { binding: 13, resource: ob },
        { binding: 14, resource: oc },
        { binding: 16, resource: this.nearMix.createView() },
        { binding: 17, resource: this.stops.createView() },
        { binding: 19, resource: { buffer: this.bedLight } },
      ],
    });
    this.toneGroup = d.createBindGroup({
      layout: this.pipes.tone.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.toneBuf } },
        { binding: 1, resource: this.hdrView },
        { binding: 2, resource: this.glows[0].out.createView() },
        { binding: 3, resource: this.glows[1].out.createView() },
        { binding: 4, resource: this.linear },
        { binding: 5, resource: { buffer: this.adaptBuf } },
      ],
    });
  }

  bindSparks(sparks: GPUBuffer): void {
    this.streakGroup = this.device.createBindGroup({
      layout: this.pipes.streak.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.viewBuf } },
        { binding: 1, resource: { buffer: this.soot } },
        { binding: 15, resource: { buffer: sparks } },
      ],
    });
  }

  /** Fills the view uniform for the state of the fire now. */
  update(alpha: number, fading: number | undefined, reach: number): void {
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
    v[6] = this.emitGroups[0] && this.emitGroups[1] ? alpha : 1;
    v[7] = fading ?? 1;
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
    const part = DT / 2;
    const exposure = TRAIL * part;
    const meanFade = (AFTERGLOW / exposure) * (1 - Math.exp(-exposure / AFTERGLOW));
    v[22] = (SPARK_LIGHT * SPARK_PITCH) / pitch / (TRAIL * meanFade);
    v[23] = Math.max(0.01 / pitch, 0.7);

    this.device.queue.writeBuffer(this.viewBuf, 0, this.view);
  }

  project(encoder: GPUCommandEncoder, passes: Passes, reach: number, volume: Volume, heat: boolean): void {
    const g = this.grid;
    // The wood's heat follows the fire's reach step by step, also between frames.
    this.update(1, undefined, reach);
    this.cur = volume.current;
    let pass = passes.compute(encoder, 'light');
    pass = passes.stage(pass, 'light/emit');
    if (this.emitGroups.length === 0) {
      const pipe = this.pipes.stops;
      pass.setPipeline(pipe);
      pass.setBindGroup(0, this.device.createBindGroup({
        layout: pipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.viewBuf } },
          { binding: 11, resource: this.surfaces[0].createView() },
          { binding: 13, resource: this.stops.createView() },
          { binding: 15, resource: this.surfaces[2].createView() },
        ],
      }));
      pass.dispatchWorkgroups(g.nx / 8, g.ny / 8);
    }
    pass.setPipeline(this.pipes.emit);
    this.emitGroups[this.cur] ??= this.device.createBindGroup({
      layout: this.pipes.emit.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.viewBuf } },
        { binding: 1, resource: { buffer: g.buffer } },
        { binding: 2, resource: { buffer: this.soot } },
        { binding: 3, resource: this.flames[this.cur].createView() },
        { binding: 4, resource: this.aux.createView() },
        { binding: 5, resource: { buffer: this.therm } },
        { binding: 8, resource: this.linear },
        { binding: 9, resource: volume.heat.createView() },
        { binding: 10, resource: volume.velocity.createView() },
        { binding: 12, resource: this.near[this.cur].createView() },
        { binding: 14, resource: this.stops.createView() },
      ],
    });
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
    const bloom = levels === this.bloom;
    const reduce = bloom ? this.pipes.downsample : this.pipes.halve;
    groups.forEach((group, l) => {
      pass.setPipeline(l === 0 && levels === this.pyramid ? this.pipes.luminance : reduce);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(Math.ceil(levels[l].width / 8), Math.ceil(levels[l].height / 8));
    });
    if (passes && blurStage) pass = passes.stage(pass, blurStage);
    pass.setPipeline(bloom ? this.pipes.glow : this.pipes.blur);
    for (const b of blurs) {
      for (const group of b.groups) {
        pass.setBindGroup(0, group);
        pass.dispatchWorkgroups(Math.ceil(b.size[0] / 8), Math.ceil(b.size[1] / 8));
      }
    }
    return pass;
  }

  /** One displayed frame into `target`. */
  frame(encoder: GPUCommandEncoder, target: GPUTextureView, passes: Passes): void {
    const g = this.grid;
    let pass = passes.compute(encoder, 'frame');
    pass.setPipeline(this.pipes.bedLight);
    pass.setBindGroup(0, this.bedGroup);
    pass.dispatchWorkgroups(Math.ceil(this.w / 64));
    pass.setPipeline(this.pipes.blend);
    pass.setBindGroup(0, this.blendGroups[this.cur]);
    pass.dispatchWorkgroups(Math.ceil(g.nx / 8), Math.ceil(g.ny / 8));
    pass.end();
    let rp = passes.render(encoder, 'composite', this.hdrView, 'clear');
    rp = passes.stage(rp, 'composite/hearth');
    rp.setPipeline(this.pipes.composite);
    rp.setBindGroup(0, this.compositeGroup);
    rp.draw(3);
    rp = passes.stage(rp, 'composite/sparks');
    rp.setPipeline(this.pipes.streak);
    rp.setBindGroup(0, this.streakGroup);
    rp.draw(4, 256 * TRAIL);
    rp.end();
    pass = passes.compute(encoder, 'bloom');
    pass = passes.stage(pass, 'bloom/halve');
    pass = this.runPyramid(pass, this.bloomGroups, this.bloom, this.glows, passes, 'bloom/glow');
    pass = passes.stage(pass, 'bloom/adapt');
    pass.setPipeline(this.pipes.adapt);
    pass.setBindGroup(0, this.adaptGroup);
    pass.dispatchWorkgroups(1);
    pass.end();
    const tp = passes.render(encoder, 'tone', target, 'clear');
    tp.setPipeline(this.pipes.tone);
    tp.setBindGroup(0, this.toneGroup);
    tp.draw(3);
    tp.end();
  }
}
