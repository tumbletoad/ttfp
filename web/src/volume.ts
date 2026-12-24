import { DEPTH_CELLS, Grid, type Particles, SPRAY, SPRAY_LASTS, STEP } from './grid';
import type { Poses } from './poses';
import { bind, compile, type Resource, shader } from './pipelines';
import type { Shader } from './shaders';
import type { Passes } from './timing';

type Dispatch = (pass: GPUComputePassEncoder) => void;

function solverPipelines(device: GPUDevice) {
  const compute = (name: Shader) => {
    const module = shader(device, name);
    return (entryPoint: string): GPUComputePipelineDescriptor => ({ layout: 'auto', compute: { module, entryPoint } });
  };
  const room = compute('fire');
  const gas = compute('plume');
  const hearth = compute('voxel');
  const spray = compute('spray');
  return compile(device, {
    feed: gas('feed'),
    voxelize: hearth('voxelize'), refresh: hearth('refresh'), columns: hearth('columns'), affected: hearth('affected'),
    sparks: compute('sparks')('sparks'),
    lead: spray('lead'), fly: spray('fly'),
    eddies: room('eddies'), gusts: room('gusts'), sources: room('sources'), totals: room('totals'),
    predict: gas('predict'), burn: gas('burn'),
    transport: gas('transport'), divergence: gas('divergence'), relax: gas('relax'), project: gas('project'), adopt: gas('adopt'),
  });
}

export class Kernels {
  readonly linear: GPUSampler;
  timeEvent?: (name: string) => GPUComputePassTimestampWrites | undefined;

  static async create(device: GPUDevice): Promise<Kernels> {
    return new Kernels(device, await solverPipelines(device));
  }

  private constructor(readonly device: GPUDevice, readonly pipes: Awaited<ReturnType<typeof solverPipelines>>) {
    this.linear = device.createSampler({ minFilter: 'linear', magFilter: 'linear' });
  }

  bind(pipe: GPUComputePipeline, resources: Record<number, Resource>, x: number | GPUBuffer = 1, y = 1, z = 1): Dispatch {
    const group = bind(this.device, pipe, resources);
    return (pass) => {
      pass.setPipeline(pipe);
      pass.setBindGroup(0, group);
      if (typeof x === 'number') pass.dispatchWorkgroups(x, y, z);
      else pass.dispatchWorkgroupsIndirect(x, 0);
    };
  }
}

export class Volume {
  readonly grid: Grid;
  readonly velocity: GPUTexture;
  private readonly gas: GPUTexture[];
  private readonly geometry: GPUTexture;
  private readonly source: GPUBuffer;
  private readonly heights: GPUBuffer;
  private readonly halo: GPUBuffer;
  private readonly tiles: GPUBuffer;
  private readonly dispatch: GPUBuffer;
  private readonly counts = new Uint32Array([0, 1, 1]);
  private mark!: Dispatch;
  private refresh!: Dispatch[];
  private readonly owned: (GPUTexture | GPUBuffer)[] = [];
  private readonly advance: ((encoder: GPUCommandEncoder, passes: Passes, air: boolean) => void)[];
  readonly sparks: (encoder: GPUCommandEncoder, passes: Passes) => void;
  current = 0;
  /** Steps for which the tools' spray is still in the air. */
  private airborne = 0;
  bytes: number;

  constructor(private readonly k: Kernels, width: number, height: number, particles: Particles, wood: GPUBuffer) {
    this.grid = new Grid(k.device, width, height);
    this.bytes = this.grid.bytes;
    const nx = width / 2, ny = height / 2, nz = DEPTH_CELLS;
    const texture = (scale: number, format: GPUTextureFormat = 'rgba16float'): GPUTexture => {
      const t = k.device.createTexture({
        size: [nx / scale, ny / scale, nz], dimension: '3d', format,
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
      });
      this.owned.push(t);
      this.bytes += (format === 'rgba8unorm' ? 4 : 8) * t.width * t.height * t.depthOrArrayLayers;
      return t;
    };
    const storage = (n: number, extra = 0): GPUBuffer => {
      const b = k.device.createBuffer({ size: n * 4, usage: GPUBufferUsage.STORAGE | extra });
      this.owned.push(b);
      this.bytes += b.size;
      return b;
    };
    this.gas = [texture(1), texture(1)];
    this.geometry = texture(1, 'rgba8unorm');
    this.velocity = texture(2);
    // Nothing reads the predicted gas after the burn. The new flow uses a corner of it until the projection.
    const predicted = texture(1), advected = predicted, curl = texture(2);
    const n = nx * ny * nz;
    this.heights = storage(2 * nx * nz);
    this.halo = storage(n / 64);
    this.tiles = storage(n / 64);
    this.dispatch = storage(3, GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST);
    const source = this.source = storage(n);
    const { gridUniform: g, buffer: f, stepUniform: s } = this.grid;
    // Only p survives a step. Each temporary uses 12/16 of a projection field.
    // The full projection replaces both before sparks, drawing or readback.
    const cells = n / 4;
    const scratch = (at: number) => ({ buffer: f, offset: 4 * at, size: 4 * cells });
    const p = { buffer: storage(cells) }, q = scratch(this.grid.at.light), rhs = scratch(this.grid.at.emb);

    const { pipes, linear } = k;
    const eddies = k.bind(pipes.eddies, { 0: g, 1: f, 2: s }, width / 8 + 1, height / 32);
    const gusts = k.bind(pipes.gusts, { 0: g, 1: f, 2: s }, width / 64);
    const feed = k.bind(pipes.feed, { 0: g, 2: s, 5: this.geometry, 10: source, 11: wood }, nx / 16, ny / 8, nz);
    const flow = (pipe: GPUComputePipeline, fields: Record<number, Resource>) => k.bind(pipe, fields, nx / 16, ny / 16, nz);
    // A pass that samples a volume takes less GPU time in cubes of cells than in flat groups.
    const cubes = (pipe: GPUComputePipeline, fields: Record<number, Resource>, t: GPUTexture, size = t) =>
      k.bind(pipe, { ...fields, 7: t }, size.width / 4, size.height / 4, size.depthOrArrayLayers / 4);
    const divergence = flow(pipes.divergence, { 0: g, 3: advected, 7: curl, 14: rhs });
    const relax = (a: GPUBufferBinding, b: GPUBufferBinding) => flow(pipes.relax, { 0: g, 2: s, 12: a, 13: b, 14: rhs });
    const ping = relax(p, q), pong = relax(q, p);
    const project = cubes(pipes.project, { 0: g, 3: advected, 5: this.geometry, 9: linear, 12: p }, this.velocity);

    this.advance = this.gas.map((a, i) => {
      const b = this.gas[1 - i];
      const input = { 0: g, 2: s, 3: this.velocity, 4: a, 9: linear };
      const predict = cubes(pipes.predict, input, predicted);
      const burn = cubes(pipes.burn, { ...input, 1: f, 5: this.geometry, 6: predicted, 10: source, 15: wood }, b);
      const transport = cubes(pipes.transport, { ...input, 1: f, 4: b, 5: this.geometry, 6: curl }, advected, this.velocity);
      return (encoder, passes, air) => {
        let pass = passes.compute(encoder, 'sources');
        pass = passes.stage(pass, 'sources/eddies');
        eddies(pass);
        pass = passes.stage(pass, 'sources/gusts');
        gusts(pass);
        pass.end();
        if (!air) return;
        pass = passes.compute(encoder, 'front');
        pass = passes.stage(pass, 'front/feed');
        feed(pass);
        pass = passes.stage(pass, 'front/gas');
        predict(pass);
        burn(pass);
        pass = passes.stage(pass, 'front/flow');
        transport(pass);
        divergence(pass);
        pass = passes.stage(pass, 'front/pressure');
        for (let pair = 0; pair < 4; pair++) {
          ping(pass);
          pong(pass);
        }
        project(pass);
        pass.end();
      };
    });

    const sources = k.bind(pipes.sources, { 0: g, 1: f, 4: this.grid.gas }, width / 4);
    const totals = k.bind(pipes.totals, { 0: g, 1: f, 2: s });
    const sparks = k.bind(pipes.sparks, { 0: g, 1: f, 2: s, 3: particles.sparks, 4: this.grid.gas, 5: linear });
    const lead = k.bind(pipes.lead, { 2: s, 3: particles.spray });
    const fly = k.bind(pipes.fly, { 0: g, 2: s, 3: particles.spray, 4: this.grid.gas, 5: linear }, SPRAY / 64);
    this.sparks = (encoder, passes) => {
      let pass = passes.compute(encoder, 'sparks');
      pass = passes.stage(pass, 'sparks/sources');
      sources(pass);
      totals(pass);
      pass = passes.stage(pass, 'sparks/fly');
      sparks(pass);
      if (this.spraying) {
        lead(pass);
        fly(pass);
      }
      pass.end();
    };
  }

  get size() {
    const dims = (t: GPUTexture): [number, number, number] => [t.width, t.height, t.depthOrArrayLayers];
    return {
      solver: '3d' as const, grid: [this.grid.nx, this.grid.ny] as [number, number],
      slices: this.heat.depthOrArrayLayers, volume: dims(this.heat), flow: dims(this.velocity),
    };
  }

  get spraying(): boolean { return this.airborne > 0; }

  get heat(): GPUTexture { return this.gas[this.current]; }

  layout(pass: GPUComputePassEncoder, poses: Poses): void {
    const t = this.geometry;
    const k = this.k;
    const bed = { 0: poses.scene, 1: t, 8: this.heights };
    const base = { ...bed, 2: this.source, 3: this.halo, 9: poses.transforms };
    k.bind(k.pipes.columns, bed, Math.ceil(t.width * t.depthOrArrayLayers / 64))(pass);
    // Use the move's indirect dispatch at layout, so the first grab doesn't pay its setup cost.
    k.device.queue.writeBuffer(this.dispatch, 0, new Uint32Array([t.width / 8, t.height / 8, t.depthOrArrayLayers]));
    k.bind(k.pipes.voxelize, { ...base, 4: this.heat }, this.dispatch)(pass);
    this.mark = k.bind(k.pipes.affected, { 1: t, 3: this.halo, 5: this.tiles, 6: this.dispatch, 7: poses.sweep }, Math.ceil(this.halo.size / 256));
    this.refresh = this.gas.map(gas => k.bind(k.pipes.refresh, { ...base, 4: gas, 5: this.tiles }, this.dispatch));
  }

  move(encoder: GPUCommandEncoder): void {
    this.k.device.queue.writeBuffer(this.dispatch, 0, this.counts);
    const pass = encoder.beginComputePass({ timestampWrites: this.k.timeEvent?.('obstacles') });
    this.mark(pass);
    this.refresh[this.current](pass);
    pass.end();
  }

  adopt(pass: GPUComputePassEncoder, prev: Volume): void {
    this.airborne = prev.airborne;
    for (const [t, src] of [[this.heat, prev.heat], [this.velocity, prev.velocity]]) {
      this.k.bind(this.k.pipes.adopt, { 4: src, 5: this.geometry, 7: t, 9: this.k.linear }, t.width / 8, t.height / 8, t.depthOrArrayLayers)(pass);
    }
  }

  /** One step of the gusts, and of the gas and its flow unless `air` is false. */
  step(encoder: GPUCommandEncoder, passes: Passes, air = true): void {
    const { step, stepUint, stepUniform } = this.grid;
    this.k.device.queue.writeBuffer(stepUniform, 0, step);
    if (stepUint[STEP.sent] || stepUint[STEP.tool] || step[STEP.steam] || step[STEP.hiss + 2] || step[STEP.drip + 3]) this.airborne = SPRAY_LASTS;
    else if (this.airborne) this.airborne--;
    this.advance[this.current](encoder, passes, air);
    if (air) this.current = 1 - this.current;
  }

  destroy(): void {
    this.grid.destroy();
    for (const resource of this.owned) resource.destroy();
  }
}
