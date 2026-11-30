// The 3D solver: a grid of cubic cells over the firebox, stepped in place of the front
// view's solver when the page asks for `solver=3d`. It keeps its velocity and gas in
// half-float 3D textures, so every trace and sample is the GPU's trilinear filter, and
// solves the pressure by multigrid in a storage buffer. The front view stays for the
// wood's gas totals, the eddies and gusts it computes, and for the sparks and the
// wood's heat, which read the 3D fields averaged back along the viewer's rays.

import noiseWgsl from './gpu/noise.wgsl';
import gridWgsl from './gpu/grid.wgsl';
import sceneWgsl from './gpu/scene.wgsl';
import lightWgsl from './gpu/light.wgsl';
import volWgsl from './gpu/vol.wgsl';
import volumeWgsl from './gpu/volume.wgsl';
import voxelWgsl from './gpu/voxel.wgsl';
import marchWgsl from './gpu/march.wgsl';
import { DT, type Grid, type Kernels } from './grid';
import { VIEW_HEIGHT } from './scene';
import type { Label } from './timing';

export interface VolumeOptions {
  /** Cells up the picture's height. The depth takes half as many, the width what the front view spans. */
  rows: number;
  /** MacCormack transport, else plain semi-Lagrangian. */
  mac: boolean;
  /** V-cycles per step. */
  cycles: number;
  /** Strength of vorticity confinement. */
  conf: number;
  /** How strongly soot hides what lies behind, per meter at a soot of 1. */
  absorb: number;
  /** The march's step, in cells. */
  march: number;
  /** Diffusion of heat, fuel and soot, m²/s. */
  diffusivity: number;
  /** Room air the gas mixes in below the cells' scale, per second per m/s of its speed. */
  entrain: number;
  /** The thinnest layer of air over the wood its gas comes out into, meters. */
  layer: number;
  /** The gas wood gives off where it looks straight out into the room, as a share. */
  exposed: number;
  /** Each stage of the step in a pass of its own, for timing. */
  profile: boolean;
}

export const VOLUME_DEFAULTS: VolumeOptions = {
  rows: 128,
  mac: true,
  cycles: 2,
  conf: 6,
  absorb: 160,
  march: 0.5,
  diffusivity: 2e-4,
  entrain: 0.75,
  layer: 0.03,
  exposed: 0.1,
  profile: false,
};

/** The 3D solver the page's query asks for, if any: `solver=3d`, with `vox`, `advect`, `cycles`, `conf`, `absorb`, `march`, `diffusivity` and `entrain`. */
export function volumeOptions(query: URLSearchParams): VolumeOptions | undefined {
  if (query.get('solver') !== '3d') return undefined;
  const num = (k: string, fallback: number): number => (query.has(k) ? Number(query.get(k)) : fallback);
  const d = VOLUME_DEFAULTS;
  return {
    rows: num('vox', d.rows),
    mac: query.has('advect') ? query.get('advect') !== 'sl' : d.mac,
    cycles: num('cycles', d.cycles),
    conf: num('conf', d.conf),
    absorb: num('absorb', d.absorb),
    march: num('march', d.march),
    diffusivity: num('diffusivity', d.diffusivity),
    entrain: num('entrain', d.entrain),
    layer: num('layer', d.layer),
    exposed: num('exposed', d.exposed),
    profile: query.has('profile'),
  };
}

/** The volume's back wall, meters toward the viewer from the middle of the fire's depth. */
const BACK = -0.2;
/** Levels of the multigrid; each dimension is a multiple of 2^(LEVELS - 1). */
const LEVELS = 5;
const STEP = 2 ** (LEVELS - 1);
const COARSE_SWEEPS = 40;
const VOL_WORDS = 44;
const VOL_FIELDS = [
  'nx', 'ny', 'nz', 'cells', 'h', 'x0', 'z0', 'dt', 'h2', 'nx2', 'ny2', 'rate', 'throat0', 'throat1', 'inflow', 'layer',
  'conf', 'swell', 'parts', 'sums', 'groups', 'scale', 'flags', 'stop', 'level', 'lnx', 'lny', 'lnz', 'q', 'b', 'w',
  'sweeps', 'cnx', 'cny', 'cnz', 'cq', 'cb', 'cw', 'absorb', 'march', 'entrain', 'exposed',
] as const;
const VOL_FLOATS = new Set(['h', 'x0', 'z0', 'dt', 'h2', 'rate', 'inflow', 'layer', 'conf', 'absorb', 'march', 'entrain', 'exposed']);

type Role = 'vel' | 'scal' | 'a' | 'b' | 'geo' | 'o_vel' | 'o_scal' | 'o_a';
const SLOTS: Role[] = ['vel', 'scal', 'a', 'b', 'geo', 'o_vel', 'o_scal', 'o_a'];

interface Level {
  nx: number;
  ny: number;
  nz: number;
  q: number;
  b: number;
  w: number;
}

export class Volume {
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly h: number;
  readonly x0: number;
  readonly cells: number;
  readonly bytes: number;
  private readonly levels: Level[] = [];
  private readonly buffer: GPUBuffer;
  private readonly uniforms: GPUBuffer[] = [];
  private readonly g1: GPUBindGroup[] = [];
  private readonly empty: GPUBindGroup;
  private readonly g3: Record<string, GPUBindGroup> = {};
  private readonly pipes = new Map<string, GPUComputePipeline>();
  private readonly textures: GPUTexture[] = [];
  private readonly geo: GPUTexture;
  private readonly scal: GPUTexture;
  private readonly vel: GPUTexture;
  private readonly sampler: GPUSampler;
  private readonly voxelPipe: GPUComputePipeline;
  private readonly stopsPipe: GPUComputePipeline;
  private readonly marchPipe: GPUComputePipeline;
  private readonly marchGroups = new Map<GPUTexture, GPUBindGroup[]>();
  private readonly groups3: [number, number, number];
  private readonly base: Record<string, number>;

  constructor(private readonly device: GPUDevice, k: Kernels, private front: Grid, private readonly o: VolumeOptions) {
    const rows = Math.max(2 * STEP, Math.round(o.rows / (2 * STEP)) * 2 * STEP);
    this.ny = rows;
    this.nz = rows / 2;
    this.h = VIEW_HEIGHT / rows;
    this.nx = Math.ceil((front.nx * front.h) / this.h / STEP) * STEP;
    this.x0 = -0.5 * this.nx * this.h;
    this.cells = this.nx * this.ny * this.nz;

    let top = 0;
    const alloc = (n: number): number => {
      const at = top;
      top += n;
      return at;
    };
    const swell = alloc(this.cells);
    this.groups3 = [Math.ceil(this.nx / 8), Math.ceil(this.ny / 8), Math.ceil(this.nz / 4)];
    const groups = this.groups3[0] * this.groups3[1] * this.groups3[2];
    const sums = alloc(2 * groups);
    const scale = alloc(4);
    const flags = alloc(this.cells);
    const stop = alloc(3 * front.nx * front.ny);
    for (let l = 0; l < LEVELS; l++) {
      const nx = this.nx >> l;
      const ny = this.ny >> l;
      const nz = this.nz >> l;
      const n = nx * ny * nz;
      this.levels.push({ nx, ny, nz, q: alloc(n), b: alloc(n), w: l === 0 ? 0 : alloc(7 * n) });
    }
    const last = this.levels[LEVELS - 1];
    if (last.nx * last.ny * last.nz > 4096) throw new Error(`coarsest level ${last.nx}x${last.ny}x${last.nz} is too large`);
    this.buffer = device.createBuffer({ size: 4 * top, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });

    this.base = {
      nx: this.nx, ny: this.ny, nz: this.nz, cells: this.cells, h: this.h, x0: this.x0, z0: BACK, dt: DT,
      h2: front.h, nx2: front.nx, ny2: front.ny, rate: (o.diffusivity * DT) / (this.h * this.h),
      conf: o.conf, swell, sums, groups, scale, flags, stop, sweeps: COARSE_SWEEPS,
      absorb: o.absorb, march: o.march, entrain: o.entrain, layer: o.layer, exposed: o.exposed,
    };
    for (let i = 0; i < LEVELS; i++) {
      this.uniforms.push(device.createBuffer({ size: 4 * VOL_WORDS, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
    }
    this.writeUniforms();

    // Textures: velocity and gas three times each for the MacCormack steps, the curl, the
    // departure points, and the hearth.
    const size = [this.nx, this.ny, this.nz];
    const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC;
    const tex3 = (s = size): GPUTexture => {
      const t = device.createTexture({ size: s, dimension: '3d', format: 'rgba16float', usage });
      this.textures.push(t);
      return t;
    };
    const faces = [this.nx + 1, this.ny + 1, this.nz + 1];
    const [v0, v1, v2] = [tex3(faces), tex3(faces), tex3(faces)];
    const [s0, s1, s2, curl, departed, geo] = Array.from({ length: 6 }, () => tex3());
    this.geo = geo;
    this.scal = s0;
    this.vel = v0;
    const dummy = tex3([1, 1, 1]);
    const outs = [tex3([1, 1, 1]), tex3([1, 1, 1]), tex3([1, 1, 1])];
    this.bytes = 4 * top + 9 * 8 * this.cells;
    this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', addressModeW: 'clamp-to-edge' });

    const g1Layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });
    const g3Layout = device.createBindGroupLayout({
      entries: [
        ...[0, 1, 2, 3, 4].map((binding) => ({ binding, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float' as const, viewDimension: '3d' as const } })),
        ...[5, 6, 7].map((binding) => ({
          binding, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: 'write-only' as const, format: 'rgba16float' as const, viewDimension: '3d' as const },
        })),
        { binding: 8, visibility: GPUShaderStage.COMPUTE, sampler: { type: 'filtering' } },
      ],
    });
    const emptyLayout = device.createBindGroupLayout({ entries: [] });
    this.empty = device.createBindGroup({ layout: emptyLayout, entries: [] });
    for (const u of this.uniforms) {
      this.g1.push(device.createBindGroup({ layout: g1Layout, entries: [{ binding: 0, resource: { buffer: u } }, { binding: 1, resource: { buffer: this.buffer } }] }));
    }
    const role = (name: string, map: Partial<Record<Role, GPUTexture>>): void => {
      this.g3[name] = device.createBindGroup({
        layout: g3Layout,
        entries: [
          ...SLOTS.map((r, binding) => ({ binding, resource: (map[r] ?? (binding < 5 ? dummy : outs[binding - 5])).createView() })),
          { binding: 8, resource: this.sampler },
        ],
      });
    };
    role('none', {});
    role('depart', { vel: v0, scal: s0, o_scal: o.mac ? s2 : s1, o_a: departed });
    role('mac_fix', { vel: v0, scal: s0, b: s2, geo: departed, o_scal: s1 });
    role('advect_vel', { vel: v0, geo: departed, o_vel: v1 });
    role('react', { vel: v1, scal: s1, geo, o_scal: s0 });
    role('curl', { vel: v1, o_a: curl });
    role('force', { vel: v1, scal: s0, a: curl, o_vel: v2 });
    role('flags', { geo });
    role('divergence', { vel: v2 });
    role('project', { vel: v2, o_vel: v0 });
    role('to_front', { vel: v0, scal: s0 });

    const layout = device.createPipelineLayout({ bindGroupLayouts: [k.groups[0], g1Layout, emptyLayout, g3Layout] });
    const solver = device.createShaderModule({ code: noiseWgsl + gridWgsl + volWgsl + volumeWgsl });
    const make = (name: string, entryPoint = name, constants?: Record<string, number>): void => {
      this.pipes.set(name, device.createComputePipeline({ layout, compute: { module: solver, entryPoint, constants } }));
    };
    for (const e of ['depart', 'advect_vel', 'mac_fix', 'react', 'totals', 'curl', 'force', 'flags', 'divergence', 'restrict_q', 'prolong', 'coarsen', 'coarse_solve', 'project', 'to_front']) make(e);
    make('red', 'relax', { COLOR: 0 });
    make('black', 'relax', { COLOR: 1 });

    const voxel = device.createShaderModule({ code: noiseWgsl + sceneWgsl + volWgsl + voxelWgsl });
    this.voxelPipe = device.createComputePipeline({ layout: 'auto', compute: { module: voxel, entryPoint: 'voxelize' } });
    this.stopsPipe = device.createComputePipeline({ layout: 'auto', compute: { module: voxel, entryPoint: 'stops' } });
    const march = device.createShaderModule({ code: lightWgsl + volWgsl + marchWgsl });
    this.marchPipe = device.createComputePipeline({ layout: 'auto', compute: { module: march, entryPoint: 'march' } });
  }

  /** The uniforms of every level, with the chimney's throat where the front view has it now. */
  private writeUniforms(): void {
    const f = this.front;
    const xAt = (i: number): number => -0.5 * f.nx * f.h + i * f.h;
    const throat0 = Math.max(Math.floor((xAt(f.lay[0]) - this.x0) / this.h), 0);
    const throat1 = Math.min(Math.ceil((xAt(f.lay[1]) - this.x0) / this.h), this.nx);
    // The room air the chimney draws comes in through the open front, as much as leaves
    // through the throat at the draw's speed.
    const draw = new Float32Array(f.lay.buffer)[7];
    const inflow = (draw * (throat1 - throat0) * this.nz) / (this.nx * this.ny);
    this.levels.forEach((l, i) => {
      const c = this.levels[i + 1];
      const v: Record<string, number> = {
        ...this.base, throat0, throat1, inflow, level: i, lnx: l.nx, lny: l.ny, lnz: l.nz, q: l.q, b: l.b, w: l.w,
        cnx: c?.nx ?? 0, cny: c?.ny ?? 0, cnz: c?.nz ?? 0, cq: c?.q ?? 0, cb: c?.b ?? 0, cw: c?.w ?? 0,
      };
      const words = new ArrayBuffer(4 * VOL_WORDS);
      const u = new Uint32Array(words);
      const fl = new Float32Array(words);
      VOL_FIELDS.forEach((name, j) => {
        if (VOL_FLOATS.has(name)) fl[j] = v[name] ?? 0;
        else u[j] = v[name] ?? 0;
      });
      this.device.queue.writeBuffer(this.uniforms[i], 0, words);
    });
  }

  /** For the tools: heat, soot and the flow toward the viewer over height and depth, averaged along the bed's middle half. */
  async side(): Promise<{ ny: number; nz: number; heat: number[]; soot: number[]; w: number[] }> {
    const d = this.device;
    const read = async (t: GPUTexture, w: number, hgt: number, depth: number, c: number[]): Promise<number[][]> => {
      const bpr = Math.ceil((8 * w) / 256) * 256;
      const buf = d.createBuffer({ size: bpr * hgt * depth, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const e = d.createCommandEncoder();
      e.copyTextureToBuffer({ texture: t }, { buffer: buf, bytesPerRow: bpr, rowsPerImage: hgt }, [w, hgt, depth]);
      d.queue.submit([e.finish()]);
      await buf.mapAsync(GPUMapMode.READ);
      const a = new Uint16Array(buf.getMappedRange());
      const half = (x: number): number => {
        const ex = (x >> 10) & 0x1f;
        const m = x & 0x3ff;
        const v = ex === 0 ? m * 2 ** -24 : 2 ** (ex - 15) * (1 + m / 1024);
        return x & 0x8000 ? -v : v;
      };
      const out = c.map(() => new Array(this.ny * this.nz).fill(0));
      const x0 = Math.floor(this.nx / 4);
      const x1 = Math.floor((3 * this.nx) / 4);
      for (let z = 0; z < this.nz; z++) {
        for (let y = 0; y < this.ny; y++) {
          const row = (z * hgt + y) * (bpr / 2);
          for (let x = x0; x < x1; x++) c.forEach((ch, n) => { out[n][y * this.nz + z] += half(a[row + 4 * x + ch]) / (x1 - x0); });
        }
      }
      buf.unmap();
      buf.destroy();
      return out;
    };
    const [heat, soot] = await read(this.scal, this.nx, this.ny, this.nz, [0, 2]);
    const [w] = await read(this.vel, this.nx + 1, this.ny + 1, this.nz + 1, [2]);
    return { ny: this.ny, nz: this.nz, heat, soot, w };
  }

  /** For the tools: the gas scale, and per channel the most and the mean of the gas and the velocity. */
  async probe(): Promise<unknown> {
    const d = this.device;
    const bpr = Math.ceil((8 * this.nx) / 256) * 256;
    const bytes = bpr * this.ny * this.nz;
    const read = (t: GPUTexture): GPUBuffer => {
      const buf = d.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const e = d.createCommandEncoder();
      e.copyTextureToBuffer({ texture: t }, { buffer: buf, bytesPerRow: bpr, rowsPerImage: this.ny }, [this.nx, this.ny, this.nz]);
      d.queue.submit([e.finish()]);
      return buf;
    };
    const sc = d.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const e = d.createCommandEncoder();
    e.copyBufferToBuffer(this.buffer, 4 * (this.base.scale as number), sc, 0, 16);
    d.queue.submit([e.finish()]);
    const half = (h: number): number => {
      const s = h & 0x8000 ? -1 : 1;
      const ex = (h >> 10) & 0x1f;
      const m = h & 0x3ff;
      if (ex === 0) return s * 2 ** -14 * (m / 1024);
      if (ex === 31) return m ? NaN : s * Infinity;
      return s * 2 ** (ex - 15) * (1 + m / 1024);
    };
    const stats = async (buf: GPUBuffer): Promise<{ max: number[]; mean: number[]; nan: number }> => {
      await buf.mapAsync(GPUMapMode.READ);
      const u16 = new Uint16Array(buf.getMappedRange());
      const max = [-Infinity, -Infinity, -Infinity, -Infinity];
      const sum = [0, 0, 0, 0];
      let nan = 0;
      for (let z = 0; z < this.nz; z++) {
        for (let y = 0; y < this.ny; y++) {
          const row = (z * this.ny + y) * (bpr / 2);
          for (let x = 0; x < this.nx; x++) {
            for (let c = 0; c < 4; c++) {
              const v = half(u16[row + 4 * x + c]);
              if (Number.isNaN(v) || !Number.isFinite(v)) { nan++; continue; }
              if (Math.abs(v) > max[c]) max[c] = Math.abs(v);
              sum[c] += v;
            }
          }
        }
      }
      buf.unmap();
      buf.destroy();
      return { max, mean: sum.map((s) => s / this.cells), nan };
    };
    // How much each field alternates from cell to cell along x, against how much it
    // changes: near 0 for a smooth field, near 2 for a checkerboard.
    const ripple = async (buf: GPUBuffer, c: number, mask: GPUBuffer): Promise<number> => {
      await Promise.all([buf.mapAsync(GPUMapMode.READ), mask.mapAsync(GPUMapMode.READ)]);
      const a = new Uint16Array(buf.getMappedRange());
      const m = new Uint16Array(mask.getMappedRange());
      let first = 0;
      let second = 0;
      for (let z = 1; z < this.nz - 1; z++) {
        for (let y = 1; y < this.ny - 1; y++) {
          const row = (z * this.ny + y) * (bpr / 2);
          for (let x = 1; x < this.nx - 1; x++) {
            if (half(m[row + 4 * x]) < 300) continue;
            const l = half(a[row + 4 * (x - 1) + c]);
            const o = half(a[row + 4 * x + c]);
            const r = half(a[row + 4 * (x + 1) + c]);
            first += Math.abs(r - l) / 2;
            second += Math.abs(l - 2 * o + r);
          }
        }
      }
      buf.unmap();
      mask.unmap();
      buf.destroy();
      mask.destroy();
      return second / Math.max(first, 1e-9);
    };
    const checker = {
      v: await ripple(read(this.vel), 1, read(this.scal)),
      u: await ripple(read(this.vel), 0, read(this.scal)),
      heat: await ripple(read(this.scal), 0, read(this.scal)),
    };
    const [gas, vel] = [read(this.scal), read(this.vel)];
    await sc.mapAsync(GPUMapMode.READ);
    const scale = new Float32Array(sc.getMappedRange().slice(0))[0];
    sc.unmap();
    sc.destroy();
    return { scale, checker, gas: await stats(gas), vel: await stats(vel) };
  }

  destroy(): void {
    const all = [this.buffer, ...this.uniforms];
    const textures = this.textures;
    this.device.queue.onSubmittedWorkDone().then(() => {
      for (const b of all) b.destroy();
      for (const t of textures) t.destroy();
    });
  }

  private run(pass: GPUComputePassEncoder, pipe: string, role: string, x: number, y: number, z: number, level = 0): void {
    pass.setPipeline(this.pipes.get(pipe) as GPUComputePipeline);
    pass.setBindGroup(0, this.front.g0);
    pass.setBindGroup(1, this.g1[level]);
    pass.setBindGroup(2, this.empty);
    pass.setBindGroup(3, this.g3[role]);
    pass.dispatchWorkgroups(x, y, z);
  }

  private grid3(pass: GPUComputePassEncoder, pipe: string, role: string, l = 0, coarse = false): void {
    const d = this.levels[coarse ? l + 1 : l];
    this.run(pass, pipe, role, Math.ceil(d.nx / 8), Math.ceil(d.ny / 8), Math.ceil(d.nz / 4), l);
  }

  /** A kernel over the velocity's faces, a texel more than the cells each way. */
  private faces3(pass: GPUComputePassEncoder, pipe: string, role: string): void {
    this.run(pass, pipe, role, Math.ceil((this.nx + 1) / 8), Math.ceil((this.ny + 1) / 8), Math.ceil((this.nz + 1) / 4));
  }

  /** Lays the hearth of the scene in `sceneBuffer` into the volume, and builds the multigrid's faces. */
  layout(sceneBuffer: GPUBuffer): void {
    const d = this.device;
    this.writeUniforms();
    const encoder = d.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.voxelPipe);
    pass.setBindGroup(0, d.createBindGroup({ layout: this.voxelPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: sceneBuffer } }] }));
    pass.setBindGroup(1, d.createBindGroup({ layout: this.voxelPipe.getBindGroupLayout(1), entries: [{ binding: 0, resource: { buffer: this.uniforms[0] } }] }));
    pass.setBindGroup(2, d.createBindGroup({ layout: this.voxelPipe.getBindGroupLayout(2), entries: [] }));
    pass.setBindGroup(3, d.createBindGroup({ layout: this.voxelPipe.getBindGroupLayout(3), entries: [{ binding: 0, resource: this.geo.createView() }] }));
    pass.dispatchWorkgroups(...this.groups3);
    pass.setPipeline(this.stopsPipe);
    pass.setBindGroup(0, d.createBindGroup({ layout: this.stopsPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: sceneBuffer } }] }));
    pass.setBindGroup(1, d.createBindGroup({ layout: this.stopsPipe.getBindGroupLayout(1), entries: [{ binding: 0, resource: { buffer: this.uniforms[0] } }, { binding: 1, resource: { buffer: this.buffer } }] }));
    pass.dispatchWorkgroups(Math.ceil(this.front.nx / 8), Math.ceil(this.front.ny / 8));
    this.grid3(pass, 'flags', 'flags');
    for (let l = 0; l + 1 < LEVELS; l++) this.grid3(pass, 'coarsen', 'none', l, true);
    pass.end();
    const l0 = this.levels[0];
    encoder.clearBuffer(this.buffer, 4 * l0.q, 4 * this.cells);
    d.queue.submit([encoder.finish()]);
  }

  private vcycle(pass: GPUComputePassEncoder, l: number): void {
    if (l === LEVELS - 1) {
      this.run(pass, 'coarse_solve', 'none', 1, 1, 1, l);
      return;
    }
    for (let s = 0; s < 2; s++) {
      this.grid3(pass, 'red', 'none', l);
      this.grid3(pass, 'black', 'none', l);
    }
    this.grid3(pass, 'restrict_q', 'none', l, true);
    this.vcycle(pass, l + 1);
    this.grid3(pass, 'prolong', 'none', l);
    for (let s = 0; s < 2; s++) {
      this.grid3(pass, 'red', 'none', l);
      this.grid3(pass, 'black', 'none', l);
    }
  }

  /**
   * One step of the fire, after the front view's sources: transport, burning, forces,
   * pressure. `begin` opens the pass a stage runs in: one pass for all of them, or with
   * `profile` one each, so the tools can time them.
   */
  step(begin: (label: Label) => GPUComputePassEncoder): void {
    let pass = begin(this.o.profile ? 'transport' : 'front');
    const stage = (label: Label): void => {
      if (!this.o.profile) return;
      pass.end();
      pass = begin(label);
    };
    this.grid3(pass, 'depart', 'depart');
    if (this.o.mac) this.grid3(pass, 'mac_fix', 'mac_fix');
    this.faces3(pass, 'advect_vel', 'advect_vel');
    stage('gas');
    this.grid3(pass, 'react', 'react');
    this.run(pass, 'totals', 'none', 1, 1, 1);
    stage('forces');
    this.grid3(pass, 'curl', 'curl');
    this.faces3(pass, 'force', 'force');
    stage('pressure');
    this.grid3(pass, 'divergence', 'divergence');
    for (let c = 0; c < this.o.cycles; c++) this.vcycle(pass, 0);
    stage('project');
    this.faces3(pass, 'project', 'project');
    this.run(pass, 'to_front', 'to_front', Math.ceil((this.front.nx + 1) / 8), Math.ceil((this.front.ny + 1) / 8), 1);
    pass.end();
  }

  /** Marches the flames into `flame`, a texture at the front view's cells. */
  march(pass: GPUComputePassEncoder, flame: GPUTexture, view: GPUBuffer, soot: GPUBuffer): void {
    let groups = this.marchGroups.get(flame);
    if (!groups) {
      const d = this.device;
      const p = this.marchPipe;
      groups = [
        d.createBindGroup({
          layout: p.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: view } },
            { binding: 1, resource: { buffer: soot } },
            { binding: 2, resource: flame.createView() },
          ],
        }),
        d.createBindGroup({ layout: p.getBindGroupLayout(1), entries: [{ binding: 0, resource: { buffer: this.uniforms[0] } }, { binding: 1, resource: { buffer: this.buffer } }] }),
        d.createBindGroup({ layout: p.getBindGroupLayout(2), entries: [] }),
        d.createBindGroup({ layout: p.getBindGroupLayout(3), entries: [{ binding: 0, resource: this.scal.createView() }, { binding: 1, resource: this.sampler }] }),
      ];
      this.marchGroups.set(flame, groups);
    }
    pass.setPipeline(this.marchPipe);
    pass.setBindGroup(0, groups[0]);
    pass.setBindGroup(1, groups[1]);
    pass.setBindGroup(2, groups[2]);
    pass.setBindGroup(3, groups[3]);
    pass.dispatchWorkgroups(Math.ceil(this.front.nx / 8), Math.ceil(this.front.ny / 8));
  }
}
