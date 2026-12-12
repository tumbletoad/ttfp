import { cameraWgsl } from './camera';
import { DEPTH_CELLS, Grid } from './grid';
import noise from './gpu/noise.wgsl';
import grid from './gpu/grid.wgsl';
import fire from './gpu/fire.wgsl';
import sparks from './gpu/sparks.wgsl';
import scene from './gpu/scene.wgsl';
import voxel from './gpu/voxel.wgsl';
import plume from './gpu/plume.wgsl';
import { compile } from './pipelines';
import type { Passes } from './timing';

type Resource = GPUTexture | GPUBuffer | GPUSampler;
type Dispatch = (pass: GPUComputePassEncoder) => void;

function solverPipelines(device: GPUDevice) {
  const shader = (code: string) => {
    const module = device.createShaderModule({ code });
    return (entryPoint: string): GPUComputePipelineDescriptor => ({ layout: 'auto', compute: { module, entryPoint } });
  };
  const room = shader(noise + grid + fire);
  const gas = shader(cameraWgsl + noise + grid + plume);
  return compile(device, {
    feed: gas('feed'),
    voxelize: shader(cameraWgsl + noise + scene + voxel)('voxelize'),
    sparks: shader(noise + grid + sparks)('sparks'),
    eddies: room('eddies'), gusts: room('gusts'), sources: room('sources'), totals: room('totals'),
    supply: gas('supply'), predict: gas('predict'), burn: gas('burn'),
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

  bind(pipe: GPUComputePipeline, resources: Record<number, Resource>, x = 1, y = 1, z = 1): Dispatch {
    const entries = Object.entries(resources).map(([id, v]) => ({
      binding: Number(id), resource: v instanceof GPUBuffer ? { buffer: v } : v instanceof GPUTexture ? v.createView() : v,
    }));
    const group = this.device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries });
    return (pass) => {
      pass.setPipeline(pipe);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(x, y, z);
    };
  }
}

export class Volume {
  readonly grid: Grid;
  readonly velocity: GPUTexture;
  private readonly gas: GPUTexture[];
  private readonly geometry: GPUTexture;
  private readonly owned: (GPUTexture | GPUBuffer)[] = [];
  private readonly advance: ((encoder: GPUCommandEncoder, passes: Passes) => void)[];
  readonly sparks: (encoder: GPUCommandEncoder, passes: Passes) => void;
  current = 0;
  bytes: number;

  constructor(private readonly k: Kernels, width: number, height: number, sparkBuffer: GPUBuffer) {
    this.grid = new Grid(k.device, width, height);
    this.bytes = this.grid.bytes;
    const nx = width / 2, ny = height / 2, nz = DEPTH_CELLS;
    const texture = (scale: number): GPUTexture => {
      const t = k.device.createTexture({
        size: [nx / scale, ny / scale, nz], dimension: '3d', format: 'rgba16float',
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
      });
      this.owned.push(t);
      this.bytes += 8 * t.width * t.height * t.depthOrArrayLayers;
      return t;
    };
    const storage = (n: number): GPUBuffer => {
      const b = k.device.createBuffer({ size: n * 4, usage: GPUBufferUsage.STORAGE });
      this.owned.push(b);
      this.bytes += b.size;
      return b;
    };
    this.gas = [texture(1), texture(1)];
    this.geometry = texture(1);
    this.velocity = texture(2);
    const predicted = texture(1), advected = texture(2), curl = texture(2);
    const n = nx * ny * nz;
    const source = storage(n), sums = storage(n / 128 + 1);
    const p = storage(n / 4), q = storage(n / 4), rhs = storage(n / 4);

    const { gridUniform: g, buffer: f, stepUniform: s } = this.grid;
    const { pipes, linear } = k;
    const eddies = k.bind(pipes.eddies, { 0: g, 1: f, 2: s }, width / 8 + 1, height / 16);
    const gusts = k.bind(pipes.gusts, { 0: g, 1: f, 2: s }, width / 64);
    const feed = k.bind(pipes.feed, { 0: g, 2: s, 5: this.geometry, 10: source, 11: sums }, nx / 16, ny / 8, nz);
    const supply = k.bind(pipes.supply, { 2: s, 11: sums });
    const flow = (pipe: GPUComputePipeline, fields: Record<number, Resource>) => k.bind(pipe, fields, nx / 16, ny / 16, nz);
    const divergence = flow(pipes.divergence, { 0: g, 3: advected, 7: curl, 14: rhs });
    const relax = (a: GPUBuffer, b: GPUBuffer) => flow(pipes.relax, { 0: g, 2: s, 12: a, 13: b, 14: rhs });
    const ping = relax(p, q), pong = relax(q, p);
    const project = flow(pipes.project, { 0: g, 3: advected, 5: this.geometry, 7: this.velocity, 9: linear, 12: p });

    this.advance = this.gas.map((a, i) => {
      const b = this.gas[1 - i];
      const input = { 0: g, 2: s, 3: this.velocity, 4: a, 9: linear };
      const predict = k.bind(pipes.predict, { ...input, 7: predicted }, nx / 8, ny / 8, nz);
      const burn = k.bind(pipes.burn, { ...input, 5: this.geometry, 6: predicted, 7: b, 10: source, 11: sums }, nx / 8, ny / 8, nz);
      const transport = flow(pipes.transport, { ...input, 1: f, 4: b, 5: this.geometry, 6: curl, 7: advected });
      return (encoder, passes) => {
        let pass = passes.compute(encoder, 'sources');
        pass = passes.stage(pass, 'sources/eddies');
        eddies(pass);
        pass = passes.stage(pass, 'sources/gusts');
        gusts(pass);
        pass.end();
        pass = passes.compute(encoder, 'front');
        pass = passes.stage(pass, 'front/feed');
        feed(pass);
        supply(pass);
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

    const sources = k.bind(pipes.sources, { 0: g, 1: f }, width);
    const totals = k.bind(pipes.totals, { 0: g, 1: f, 2: s });
    const fly = k.bind(pipes.sparks, { 0: g, 1: f, 2: s, 3: sparkBuffer });
    this.sparks = (encoder, passes) => {
      let pass = passes.compute(encoder, 'sparks');
      pass = passes.stage(pass, 'sparks/sources');
      sources(pass);
      totals(pass);
      pass = passes.stage(pass, 'sparks/fly');
      fly(pass);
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

  get heat(): GPUTexture { return this.gas[this.current]; }

  layout(pass: GPUComputePassEncoder, scene: GPUBuffer): void {
    const t = this.geometry;
    this.k.bind(this.k.pipes.voxelize, { 0: scene, 1: t }, t.width / 8, t.height / 8, t.depthOrArrayLayers)(pass);
  }

  adopt(pass: GPUComputePassEncoder, prev: Volume): void {
    for (const [t, src] of [[this.heat, prev.heat], [this.velocity, prev.velocity]]) {
      this.k.bind(this.k.pipes.adopt, { 4: src, 5: this.geometry, 7: t, 9: this.k.linear }, t.width / 8, t.height / 8, t.depthOrArrayLayers)(pass);
    }
  }

  step(encoder: GPUCommandEncoder, passes: Passes): void {
    this.k.device.queue.writeBuffer(this.grid.stepUniform, 0, this.grid.step);
    this.advance[this.current](encoder, passes);
    this.current = 1 - this.current;
  }

  destroy(): void {
    this.grid.destroy();
    for (const resource of this.owned) resource.destroy();
  }
}
