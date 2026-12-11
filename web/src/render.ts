// The light, as src/fire/render.rs, at the canvas's own pixels: the flames' light and
// cover at the simulation's resolution after each step, the fire light that reaches
// the hearth, and each frame the hearth, the flames, the sparks, the eye's glow and the
// tone curve.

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
import type { Scene } from './scene';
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
const VIEW_FLOATS = 36;

const HDR: GPUTextureFormat = 'rgba16float';
const SURFACE_FORMATS: GPUTextureFormat[] = ['rgba8unorm-srgb', 'rgba8unorm', 'rgba16float', 'rg16float'];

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
    luminance: GPUComputePipeline;
    halve: GPUComputePipeline;
    blur: GPUComputePipeline;
    adapt: GPUComputePipeline;
    blend: GPUComputePipeline;
    thermal: GPUComputePipeline;
    surfaces: GPURenderPipeline;
    composite: GPURenderPipeline;
    streak: GPURenderPipeline;
    tone: GPURenderPipeline;
  };
  // At the simulation's resolution.
  private grid!: Grid;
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
  private compositeGroup!: GPUBindGroup;
  private streakGroup!: GPUBindGroup;
  private toneGroup!: GPUBindGroup;
  private sceneBuf!: GPUBuffer;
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
  /**
   * The 3D solver's part in the light, when it runs: it marches its flames into the step's
   * light in place of the front view's, and gives the light only as far as the nearest
   * surface each cell's rays meet, and those depths, so the flames' edges at the logs follow
   * the hearth's pixels.
   */
  volume?: {
    march(pass: GPUComputePassEncoder, flame: GPUTexture, view: GPUBuffer, soot: GPUBuffer): void;
    near(): GPUTexture;
    stops(): GPUTexture;
    /** Finds where each cell's rays meet the hearth, from the depth the surfaces drew. */
    layStops(pass: GPUComputePassEncoder, depth: GPUTexture, view: GPUBuffer): void;
  };
  /** Whether the depths where the march stops must be found again before the next step. */
  private stopsStale = true;

  /** The volume was built anew: its textures change. */
  volumeChanged(): void {
    this.stopsStale = true;
    this.bindFrame();
  }
  private readonly blank: GPUTexture;

  constructor(private readonly device: GPUDevice, format: GPUTextureFormat, private readonly sceneBuffer: (s: Scene) => GPUBuffer) {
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
    this.blank = tex(device, 1, 1, 'rgba16float', GPUTextureUsage.TEXTURE_BINDING);
    this.linear = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });

    const module = (code: string): GPUShaderModule => device.createShaderModule({ code });
    const light = module(noiseWgsl + lightWgsl + emitWgsl);
    const pyramid = module(pyramidWgsl);
    const frame = module(noiseWgsl + lightWgsl + frameWgsl);
    const composite = module(lightWgsl + compositeWgsl);
    const surfaces = module(noiseWgsl + sceneWgsl + surfacesWgsl);
    const tone = module(toneWgsl);
    const compute = (m: GPUShaderModule, entryPoint: string): GPUComputePipeline =>
      device.createComputePipeline({ layout: 'auto', compute: { module: m, entryPoint } });
    const add: GPUBlendState = { color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' }, alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' } };
    this.pipes = {
      emit: compute(light, 'emit'),
      luminance: compute(pyramid, 'luminance'),
      halve: compute(pyramid, 'halve'),
      blur: compute(pyramid, 'blur'),
      adapt: compute(pyramid, 'adapt'),
      blend: compute(frame, 'blend'),
      thermal: compute(light, 'thermal'),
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

  private blur(src: GPUTexture, level: number, sigma: number, w: number, h: number, owned: (GPUTexture | GPUBuffer)[]): Blur {
    const d = this.device;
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
        layout: this.pipes.blur.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: u } },
          { binding: 1, resource: a.createView() },
          { binding: 2, resource: b.createView() },
        ],
      });
    return { level, sigma, out, groups: [group(uniform(1), src, tmp), group(uniform(0), tmp, out)], size: [w, h] };
  }

  /** A pyramid of halvings from `base`: the first by `first`, the rest by `halve`. */
  private halvings(
    base: GPUTexture,
    w: number,
    h: number,
    levels: number,
    first: GPUComputePipeline,
    owned: (GPUTexture | GPUBuffer)[],
  ): [GPUTexture[], GPUBindGroup[], GPUBuffer[]] {
    const d = this.device;
    const textures: GPUTexture[] = [];
    const groups: GPUBindGroup[] = [];
    const uniforms: GPUBuffer[] = [];
    let src = base;
    for (let l = 1; l <= levels; l++) {
      const lw = Math.max(Math.floor(w / 2 ** l), 1);
      const lh = Math.max(Math.floor(h / 2 ** l), 1);
      const t = tex(d, lw, lh, 'rgba16float', GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING);
      const u = d.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      d.queue.writeBuffer(u, 0, new Uint32Array([0, 0, lw, lh]));
      uniforms.push(u);
      owned.push(t, u);
      const pipe = l === 1 ? first : this.pipes.halve;
      groups.push(
        d.createBindGroup({
          layout: pipe.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: u } },
            { binding: 1, resource: src.createView() },
            { binding: 2, resource: t.createView() },
          ],
        }),
      );
      textures.push(t);
      src = t;
    }
    return [textures, groups, uniforms];
  }

  /** The textures at the simulation's resolution, for a front view of this grid. */
  setGrid(grid: Grid): void {
    this.stopsStale = true;
    const d = this.device;
    for (const r of this.perGrid) r.destroy();
    const owned: (GPUTexture | GPUBuffer)[] = [];
    this.perGrid = owned;
    this.grid = grid;
    const { nx, ny, h } = grid;
    const usage = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING;
    const read = usage | GPUTextureUsage.COPY_SRC;
    this.flames = [tex(d, nx, ny, 'rgba16float', read), tex(d, nx, ny, 'rgba16float', read)];
    this.flameMix = tex(d, nx, ny, 'rgba16float', usage);
    this.aux = tex(d, nx, ny, 'rgba16float', usage);
    // The wood starts cold and warms as the fire opens.
    this.therm = d.createBuffer({ size: 4 * nx * ny, usage: GPUBufferUsage.STORAGE, mappedAtCreation: true });
    new Float32Array(this.therm.getMappedRange()).fill(700);
    this.therm.unmap();
    owned.push(...this.flames, this.flameMix, this.aux, this.therm);
    [this.auxLevels, this.auxGroups] = this.halvings(this.aux, nx, ny, 1, this.pipes.halve, owned);
    this.auxBlur = this.blur(this.auxLevels[0], 1, SURFACE_REACH / (2 * h), nx >> 1, ny >> 1, owned);
    this.emitGroups = this.flames.map((t) =>
      d.createBindGroup({
        layout: this.pipes.emit.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.viewBuf } },
          { binding: 1, resource: { buffer: grid.buffer } },
          { binding: 2, resource: { buffer: this.soot } },
          { binding: 3, resource: t.createView() },
          { binding: 4, resource: this.aux.createView() },
          { binding: 5, resource: { buffer: this.therm } },
        ],
      }),
    );
    let levels = 0;
    while (levels < 6 && (nx >> (levels + 1)) << (levels + 1) === nx && (ny >> (levels + 1)) << (levels + 1) === ny) levels++;
    // Each light's Gaussian runs where it spans at least two and a half texels.
    const levelFor = (sigma: number): number => Math.min(Math.max(Math.floor(Math.log2(sigma / (h * 2.5))), 1), levels);
    const wanted = [NEAR, ...FAR].map(levelFor);
    // The first level's groups come from `pyramidFirst`, one for each of the last two steps.
    const [pyramid, groups, uniforms] = this.halvings(this.flames[0], nx, ny, Math.max(...wanted), this.pipes.halve, owned);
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
      return this.blur(pyramid[l - 1], l, sigma / (h * 2 ** l), nx >> l, ny >> l, owned);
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
    this.write();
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
    owned.push(this.hdr);
    this.hdrView = this.hdr.createView();
    const pitch = 0.8 / h;
    const levelFor = (sigma: number): number => Math.min(Math.max(Math.floor(Math.log2(sigma / pitch / 2.5)), 1), 8);
    const wanted = [GLOW_NEAR, GLOW_WIDE].map(levelFor);
    const [bloom, groups] = this.halvings(this.hdr, w, h, Math.max(...wanted), this.pipes.halve, owned);
    this.bloom = bloom;
    this.bloomGroups = groups;
    this.glows = [GLOW_NEAR, GLOW_WIDE].map((sigma, i) => {
      const l = wanted[i];
      return this.blur(bloom[l - 1], l, sigma / pitch / 2 ** l, Math.max(Math.floor(w / 2 ** l), 1), Math.max(Math.floor(h / 2 ** l), 1), owned);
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
  setScene(scene: Scene, fade: boolean): void {
    cpu?.open('surfaces');
    const d = this.device;
    if (this.old) for (const t of this.old) t.destroy();
    this.old = fade && this.surfaces.length ? this.surfaces : undefined;
    if (!fade) for (const t of this.surfaces) t.destroy();
    this.sceneBuf = this.sceneBuffer(scene);
    this.surfaces = SURFACE_FORMATS.map((f) => tex(d, this.w, this.h, f, GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING));
    const encoder = d.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: this.surfaces.map((t) => ({ view: t.createView(), loadOp: 'clear' as const, storeOp: 'store' as const })),
      ...(this.timeEvent ? { timestampWrites: this.timeEvent('surfaces') } : {}),
    });
    pass.setPipeline(this.pipes.surfaces);
    pass.setBindGroup(0, d.createBindGroup({ layout: this.pipes.surfaces.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: this.sceneBuf } }] }));
    pass.draw(3);
    pass.end();
    d.queue.submit([encoder.finish()]);
    this.stopsStale = true;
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
    const [a, b, c, depth] = views(this.surfaces);
    const [oa, ob, oc] = views(old);
    this.blendGroups = [0, 1].map((cur) =>
      d.createBindGroup({
        layout: this.pipes.blend.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.viewBuf } },
          { binding: 1, resource: this.flames[1 - cur].createView() },
          { binding: 2, resource: this.flames[cur].createView() },
          { binding: 3, resource: this.flameMix.createView() },
        ],
      }),
    );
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
        { binding: 16, resource: (this.volume?.near() ?? this.blank).createView() },
        { binding: 17, resource: (this.volume?.stops() ?? this.blank).createView() },
        { binding: 18, resource: depth },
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

  /** The light and cover of the newest step, for the tools. */
  get flame(): GPUTexture {
    return this.flames[this.cur];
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
    const pitch = 0.8 / this.h;
    u[0] = this.w;
    u[1] = this.h;
    u[2] = g.nx;
    u[3] = g.ny;
    v[4] = pitch;
    v[5] = g.h;
    v[6] = alpha;
    v[7] = fading ?? 1;
    u[8] = g.at.mu;
    v[9] = reach;
    u[10] = g.at.mv;
    u[12] = g.at.gust;
    v[11] = 1 - Math.exp(-DT / SURFACE_TAU);
    u[13] = g.at.heat;
    u[14] = g.at.soot;
    u[15] = g.at.rel;
    u[16] = g.at.burn;
    u[17] = g.at.air;
    u[18] = g.at.scalars;
    const near = this.lights[0];
    v[19] = g.h * 2 ** near.level;
    v[20] = 1 / near.size[0];
    v[21] = 1 / near.size[1];
    const part = DT / 2;
    const exposure = TRAIL * part;
    const meanFade = (AFTERGLOW / exposure) * (1 - Math.exp(-exposure / AFTERGLOW));
    v[22] = (SPARK_LIGHT * SPARK_PITCH) / pitch / (TRAIL * meanFade);
    v[23] = Math.max(0.01 / pitch, 0.7);
    u[32] = this.volume ? 1 : 0;
    this.write();
  }

  private write(): void {
    this.device.queue.writeBuffer(this.viewBuf, 0, this.view);
  }

  /** After each step: the light the flames give off and the fire light on the hearth. */
  step(encoder: GPUCommandEncoder, passes: Passes, reach: number): void {
    const g = this.grid;
    // The wood's heat follows the fire's reach step by step, also between frames.
    this.view[9] = reach;
    this.write();
    this.cur = 1 - this.cur;
    let pass = passes.compute(encoder, 'light');
    pass = passes.stage(pass, 'light/emit');
    pass.setPipeline(this.pipes.emit);
    pass.setBindGroup(0, this.emitGroups[this.cur]);
    pass.dispatchWorkgroups(Math.ceil(g.nx / 8), Math.ceil(g.ny / 8));
    if (this.volume) {
      pass.end();
      let marching = passes.compute(encoder, 'march');
      if (this.stopsStale && this.surfaces.length) {
        marching = passes.stage(marching, 'march/stops');
        const u = this.viewU;
        u[0] = this.w;
        u[1] = this.h;
        u[2] = g.nx;
        u[3] = g.ny;
        this.view[4] = 0.8 / this.h;
        this.view[5] = g.h;
        this.write();
        this.volume.layStops(marching, this.surfaces[3], this.viewBuf);
        this.stopsStale = false;
      }
      marching = passes.stage(marching, 'march/rays');
      this.volume.march(marching, this.flames[this.cur], this.viewBuf, this.soot);
      marching.end();
      pass = passes.compute(encoder, 'light');
    }
    pass = passes.stage(pass, 'light/aux');
    pass = this.runPyramid(pass, this.auxGroups, this.auxLevels, [this.auxBlur]);
    pass = passes.stage(pass, 'light/thermal');
    pass.setPipeline(this.pipes.thermal);
    pass.setBindGroup(0, this.thermalGroup);
    pass.dispatchWorkgroups(Math.ceil(g.nx / 8), Math.ceil(g.ny / 8));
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
  frame(encoder: GPUCommandEncoder, target: GPUTextureView, passes: Passes): void {
    const g = this.grid;
    let pass = passes.compute(encoder, 'frame');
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
