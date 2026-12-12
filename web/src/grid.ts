// A simulation grid on the GPU: one storage buffer that holds every field of a batch of
// equal grids, the uniforms that say where each field lies, and the kernels that step
// it. The front view is a batch of one, the side views a batch of slices.

import { cameraWgsl } from './camera';
import noiseWgsl from './gpu/noise.wgsl';
import gridWgsl from './gpu/grid.wgsl';
import solverWgsl from './gpu/solver.wgsl';
import sceneWgsl from './gpu/scene.wgsl';
import fireWgsl from './gpu/fire.wgsl';
import sparksWgsl from './gpu/sparks.wgsl';
import type { Passes } from './timing';

export const DT = 1 / 60;
const DIFFUSIVITY = 2e-4;
/** Explicit diffusion is stable below a quarter per pass. */
const DIFFUSE_MOST = 0.2;
const CYCLES = 2;
export const DRAFT_CYCLES = 10;
const COARSE_SWEEPS = 100;
const COARSE_MOST = 1600;
const ENTRAINMENT = 1.5;
const EXPANSION = 0.5;
export const DEPTH = 0.25;
const EDDY_REACH = 0.5;
export const STAT_LEN = 80;
export const SCALARS = 256;

const GRID_FIELDS = [
  'nx', 'ny', 'batch', 'flags', 'h', 'leak', 'entrainment', 'expansion', 'cells', 'uf', 'vf', 'pf',
  'heat', 'fuel', 'soot', 'thin', 'burn', 'rel', 'emb', 'air', 'puff', 'swell', 's0', 's1',
  's2', 's3', 'u', 'v', 'mu', 'mv', 'su', 'sv', 'open_u', 'open_v', 'du0', 'dv0',
  'du1', 'dv1', 'psi', 'scalars', 'diff_rate', 'eddy_top', 'src_gas', 'src_heat',
  'was_gas', 'was_heat', 'solid', 'laying', 'colsum', 'stats', 'band', 'visc_rate',
  'dt', 'gust', 'g0', 'g1',
] as const;
type GridField = (typeof GRID_FIELDS)[number];
const FLOAT_FIELDS = new Set<GridField>(['h', 'leak', 'entrainment', 'expansion', 'diff_rate', 'visc_rate', 'dt']);

const LEVEL_FIELDS = [
  'nx', 'ny', 'stride', 'pc', 'w', 'e', 's', 'n', 'diag', 'inv', 'q', 'b', 'scr', 'r', 'leak', 'coarse',
  'cnx', 'cny', 'cstride', 'cpc', 'cq', 'cb', 'cw', 'ce', 'cs', 'cn', 'u', 'v', 'swell', 'open_u', 'open_v', 'sweeps',
] as const;

/** The Step uniform, as grid.wgsl declares it. */
export const STEP_FLOATS = 52;
export const STEP = {
  wind0: 0, wind1: 1, draftF: 2, eddyAmp: 3, eddyLeft: 4, eddyStep: 5, eddyTi: 6, eddyTf: 7,
  eddyReach: 8, release: 9, flaming: 10, reach: 11, handover: 12, drift: 13, vents: 14, quench: 15,
  patchTi: 16, patchTf: 17, ventTi: 18, ventTf: 19, puffTi: 20, puffTf: 21, sparks: 22, step: 23,
  slices: 24, first: 25, frameHalf: 26, seed: 27, gust0i: 28, gust0f: 29, gust1i: 30, gust1f: 31,
  gust2i: 32, gust2f: 33, wander: 34, gustAmp: 35, keys: 36,
} as const;

interface LevelLayout {
  nx: number;
  ny: number;
  stride: number;
  pc: number;
  w: number;
  e: number;
  s: number;
  n: number;
  diag: number;
  inv: number;
}

export class Kernels {
  readonly layout: GPUPipelineLayout;
  readonly groups: GPUBindGroupLayout[];
  private readonly pipes = new Map<string, GPUComputePipeline>();
  readonly dummyUniform: GPUBuffer;
  readonly dummyStorage: GPUBuffer;
  /** With `profile`: the timestamp writes for a pass of a change's work, by its name. */
  timeEvent: ((name: string) => GPUComputePassTimestampWrites | undefined) | undefined;

  constructor(readonly device: GPUDevice) {
    const uniform = (binding: number): GPUBindGroupLayoutEntry => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } });
    const storage = (binding: number): GPUBindGroupLayoutEntry => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } });
    this.groups = [
      device.createBindGroupLayout({ entries: [uniform(0), storage(1), uniform(2)] }),
      device.createBindGroupLayout({ entries: [uniform(0)] }),
      device.createBindGroupLayout({ entries: [uniform(0), storage(1), storage(2)] }),
    ];
    this.layout = device.createPipelineLayout({ bindGroupLayouts: this.groups });
    const modules = {
      solver: device.createShaderModule({ code: noiseWgsl + gridWgsl + solverWgsl }),
      fire: device.createShaderModule({ code: cameraWgsl + noiseWgsl + gridWgsl + sceneWgsl + fireWgsl }),
      sparks: device.createShaderModule({ code: noiseWgsl + gridWgsl + sparksWgsl }),
    };
    const make = (name: string, module: GPUShaderModule, entryPoint: string, constants?: Record<string, number>): void => {
      this.pipes.set(name, device.createComputePipeline({ layout: this.layout, compute: { module, entryPoint, constants } }));
    };
    for (const e of [
      'moving', 'rim', 'advect_u', 'advect_v', 'advect_c', 'react', 'lift', 'curl', 'finish_u', 'finish_v',
      'divergence', 'restrict_q', 'prolong', 'coarse_solve', 'gradient_u', 'gradient_v', 'neck',
      'weights0', 'coarsen', 'finish_weights', 'zero_q',
    ]) {
      make(e, modules.solver, e);
    }
    make('diffuse0', modules.solver, 'diffuse', { PASS: 0 });
    make('diffuse1', modules.solver, 'diffuse', { PASS: 1 });
    make('diffuse2', modules.solver, 'diffuse', { PASS: 2 });
    make('viscous0', modules.solver, 'viscous', { PASS: 0 });
    make('viscous1', modules.solver, 'viscous', { PASS: 1 });
    make('smooth_ping', modules.solver, 'smooth_q', { PING: 1 });
    make('smooth_pong', modules.solver, 'smooth_q', { PING: 0 });
    for (const e of [
      'eddies', 'sources', 'totals', 'feed_sides', 'side_stats', 'puffing', 'ground', 'seal_init',
      'mark_laying', 'quench', 'snapshot_fuel', 'apply_solid', 'close_walls', 'inflow_sum', 'draft_setup',
      'draft_snapshot', 'resample', 'open_top', 'gusts',
    ]) {
      make(e, modules.fire, e);
    }
    make('seal_ping', modules.fire, 'seal_spread', { PING: 1 });
    make('seal_pong', modules.fire, 'seal_spread', { PING: 0 });
    make('sparks', modules.sparks, 'sparks');
    this.dummyUniform = device.createBuffer({ size: 256, usage: GPUBufferUsage.UNIFORM });
    this.dummyStorage = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE });
  }

  pipe(name: string): GPUComputePipeline {
    const p = this.pipes.get(name);
    if (!p) throw new Error(`no kernel ${name}`);
    return p;
  }

  group2(grid2: GPUBuffer, f2: GPUBuffer, x: GPUBuffer): GPUBindGroup {
    return this.device.createBindGroup({
      layout: this.groups[2],
      entries: [
        { binding: 0, resource: { buffer: grid2 } },
        { binding: 1, resource: { buffer: f2 } },
        { binding: 2, resource: { buffer: x } },
      ],
    });
  }
}

const ceil8 = (n: number): number => Math.ceil(n / 8);

export interface GridOptions {
  nx: number;
  ny: number;
  batch: number;
  h: number;
  front: boolean;
  /** Solver steps per step of the fire. */
  substeps?: number;
}

/** One batch of grids on the GPU. */
/** The most bytes a storage buffer of this device can have and be bound whole. */
export function bindable(device: GPUDevice): number {
  return Math.min(device.limits.maxStorageBufferBindingSize, device.limits.maxBufferSize);
}

/**
 * Where each field of a grid lies in its buffer, in floats: the cells' fields, the
 * faces', and the multigrid's levels. The draft is solved once per layout on weights of
 * its own, and shares the pressure, the right-hand side and the scratch.
 */
function layout(nx: number, ny: number, batch: number, front: boolean) {
  const cells = nx * ny;
  const uf = (nx + 1) * ny;
  const vf = nx * (ny + 1);
  const pf = (nx + 1) * (ny + 1);
  let top = 0;
  const alloc = (n: number): number => {
    const at = top;
    top += n;
    return at;
  };
  const fb = front ? 1 : 0;
  const at = {} as Record<GridField, number>;
  for (const f of ['heat', 'fuel', 'soot', 'thin', 'burn', 'rel', 'emb', 'air', 'puff', 'swell', 's0', 's1', 's2', 's3'] as const) {
    at[f] = alloc(cells * batch);
  }
  for (const f of ['src_gas', 'src_heat', 'was_gas', 'was_heat', 'solid', 'laying'] as const) at[f] = alloc(cells * fb);
  for (const f of ['u', 'mu', 'su', 'open_u'] as const) at[f] = alloc(uf * batch);
  for (const f of ['v', 'mv', 'sv', 'open_v'] as const) at[f] = alloc(vf * batch);
  for (const f of ['du0', 'du1'] as const) at[f] = alloc(uf * fb);
  for (const f of ['dv0', 'dv1'] as const) at[f] = alloc(vf * fb);
  at.psi = alloc(pf * fb);
  at.scalars = alloc(SCALARS);
  at.colsum = alloc(6 * nx * fb);
  at.gust = alloc(2 * nx * fb);
  at.stats = alloc(front ? 0 : STAT_LEN * batch);
  const levels: LevelLayout[] = [];
  const shared: { q: number; b: number; scr: number }[] = [];
  let lx = nx;
  let ly = ny;
  for (;;) {
    const stride = lx + 2;
    const pc = stride * (ly + 2);
    const lv = (): number => alloc(pc * batch);
    levels.push({ nx: lx, ny: ly, stride, pc, w: lv(), e: lv(), s: lv(), n: lv(), diag: lv(), inv: lv() });
    shared.push({ q: lv(), b: lv(), scr: lv() });
    if (lx % 2 !== 0 || ly % 2 !== 0 || lx <= 2 || ly <= 2) break;
    lx /= 2;
    ly /= 2;
  }
  const draftLevels: LevelLayout[] = front
    ? levels.map((l) => ({ ...l, w: alloc(l.pc), e: alloc(l.pc), s: alloc(l.pc), n: alloc(l.pc), diag: alloc(l.pc), inv: alloc(l.pc) }))
    : [];
  return { at, top, levels, shared, draftLevels };
}

export class Grid {
  readonly nx: number;
  readonly ny: number;
  readonly batch: number;
  readonly h: number;
  readonly front: boolean;
  readonly cells: number;
  readonly uf: number;
  readonly vf: number;
  readonly at: Record<GridField, number>;
  readonly buffer: GPUBuffer;
  readonly gridUniform: GPUBuffer;
  readonly stepUniform: GPUBuffer;
  readonly layUniform: GPUBuffer;
  readonly g0: GPUBindGroup;
  readonly gLay: GPUBindGroup;
  readonly levels: GPUBindGroup[] = [];
  readonly draft: GPUBindGroup[] = [];
  readonly dims: { nx: number; ny: number }[] = [];
  readonly step = new Float32Array(STEP_FLOATS);
  readonly stepInt = new Int32Array(this.step.buffer);
  readonly stepUint = new Uint32Array(this.step.buffer);
  readonly lay = new Uint32Array(8);
  private readonly layFloat = new Float32Array(this.lay.buffer);
  readonly diffusePasses: number;
  readonly viscousPasses: number;
  readonly substeps: number;
  readonly eddyTop: number;
  bytes = 0;
  /** The names `profile` times each substep's kernel groups under. */
  private readonly stages: Record<'moving' | 'rim' | 'advect' | 'diffuse' | 'forces' | 'pressure' | 'neck', string>[];

  constructor(readonly k: Kernels, o: GridOptions) {
    const { nx, ny, batch, h, front } = o;
    this.substeps = o.substeps ?? 1;
    const dt = DT / this.substeps;
    this.nx = nx;
    this.ny = ny;
    this.batch = batch;
    this.h = h;
    this.front = front;
    const cells = nx * ny;
    const uf = (nx + 1) * ny;
    const vf = nx * (ny + 1);
    const pf = (nx + 1) * (ny + 1);
    this.cells = cells;
    this.uf = uf;
    this.vf = vf;
    const { at, top, levels, shared, draftLevels } = layout(nx, ny, batch, front);
    const last = levels[levels.length - 1];
    if (last.pc > COARSE_MOST) throw new Error(`coarsest level ${last.nx}x${last.ny} is too large`);
    for (const l of levels) this.dims.push({ nx: l.nx, ny: l.ny });

    this.at = at;
    this.bytes = 4 * top;
    const device = k.device;
    if (this.bytes > bindable(device)) throw new Error(`a grid of ${nx}x${ny} needs ${this.bytes} bytes, more than this device binds`);
    this.buffer = this.own(device.createBuffer({ size: 4 * top, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC }));

    const rate = (DIFFUSIVITY * dt) / (h * h);
    let passes = Math.max(1, Math.ceil(rate / DIFFUSE_MOST));
    if (passes % 2 === 0) passes++;
    this.diffusePasses = passes;
    // Transport on a grid of cells h wide diffuses by about h² / (12 dt) on its own:
    // the damping the terminal's fire was tuned with. Finer grids add the rest.
    const visc = (Math.max(DIFFUSIVITY - (h * h) / (12 * dt), 0) * dt) / (h * h);
    let viscPasses = Math.max(1, Math.ceil(visc / DIFFUSE_MOST));
    if (viscPasses % 2 === 0) viscPasses++;
    this.viscousPasses = viscPasses;
    this.eddyTop = front ? Math.min(Math.ceil(EDDY_REACH * ny), ny + 1) : 0;
    this.stages = Array.from({ length: this.substeps }, (_, s) => {
      const at = front ? `front/${s + 1}/` : 'sides/';
      return { moving: `${at}moving`, rim: `${at}rim`, advect: `${at}advect`, diffuse: `${at}diffuse`, forces: `${at}forces`, pressure: `${at}pressure`, neck: `${at}neck` };
    });
    const leak = front ? (Math.PI * h / DEPTH) ** 2 : 0;
    const values: Partial<Record<GridField, number>> = {
      nx, ny, batch, flags: front ? 3 : 0, h, leak, entrainment: front ? ENTRAINMENT : 0, expansion: front ? EXPANSION : 1,
      cells, uf, vf, pf, diff_rate: rate / passes, eddy_top: this.eddyTop, band: ny, visc_rate: visc / viscPasses, dt,
    };
    const grid = new ArrayBuffer(4 * 64);
    const gu = new Uint32Array(grid);
    const gf = new Float32Array(grid);
    GRID_FIELDS.forEach((f, i) => {
      const v = values[f] ?? at[f] ?? 0;
      if (FLOAT_FIELDS.has(f)) gf[i] = v;
      else gu[i] = v;
    });
    this.gridUniform = this.own(device.createBuffer({ size: grid.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
    device.queue.writeBuffer(this.gridUniform, 0, grid);
    this.stepUniform = this.own(device.createBuffer({ size: 4 * STEP_FLOATS, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
    this.layUniform = this.own(device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));

    this.g0 = device.createBindGroup({
      layout: k.groups[0],
      entries: [
        { binding: 0, resource: { buffer: this.gridUniform } },
        { binding: 1, resource: { buffer: this.buffer } },
        { binding: 2, resource: { buffer: this.stepUniform } },
      ],
    });
    this.gLay = device.createBindGroup({ layout: k.groups[1], entries: [{ binding: 0, resource: { buffer: this.layUniform } }] });
    const levelGroup = (set: LevelLayout[], i: number, draft: boolean): GPUBindGroup => {
      const l = set[i];
      const c = set[i + 1];
      const sh = shared[i];
      const csh = shared[i + 1];
      const data = new ArrayBuffer(4 * 32);
      const u = new Uint32Array(data);
      const f = new Float32Array(data);
      const v: Record<string, number> = {
        nx: l.nx, ny: l.ny, stride: l.stride, pc: l.pc, w: l.w, e: l.e, s: l.s, n: l.n, diag: l.diag, inv: l.inv,
        q: sh.q, b: sh.b, scr: sh.scr, r: 0, coarse: (c ? 1 : 0) | (draft ? 2 : 0),
        cnx: c?.nx ?? 0, cny: c?.ny ?? 0, cstride: c?.stride ?? 0, cpc: c?.pc ?? 0, cq: csh?.q ?? 0, cb: csh?.b ?? 0,
        cw: c?.w ?? 0, ce: c?.e ?? 0, cs: c?.s ?? 0, cn: c?.n ?? 0,
        u: draft ? at.du1 : at.u, v: draft ? at.dv1 : at.v, swell: draft ? at.s0 : at.swell,
        open_u: at.open_u, open_v: at.open_v, sweeps: c ? 0 : COARSE_SWEEPS,
      };
      LEVEL_FIELDS.forEach((name, j) => {
        if (name === 'leak') f[j] = draft ? 0 : leak * 4 ** i;
        else u[j] = v[name];
      });
      const buf = this.own(device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
      device.queue.writeBuffer(buf, 0, data);
      return device.createBindGroup({ layout: k.groups[1], entries: [{ binding: 0, resource: { buffer: buf } }] });
    };
    levels.forEach((_, i) => this.levels.push(levelGroup(levels, i, false)));
    draftLevels.forEach((_, i) => this.draft.push(levelGroup(draftLevels, i, true)));

    // A fresh buffer is all zeros: still air everywhere. Set what is not zero.
    if (!front) {
      device.queue.writeBuffer(this.buffer, 4 * at.scalars, new Float32Array([1]));
      const open = new Float32Array(uf * batch).fill(1);
      device.queue.writeBuffer(this.buffer, 4 * at.open_u, open);
      const ov = new Float32Array(vf * batch).fill(1);
      for (let z = 0; z < batch; z++) ov.fill(0, z * vf, z * vf + nx);
      device.queue.writeBuffer(this.buffer, 4 * at.open_v, ov);
      device.queue.writeBuffer(this.buffer, 4 * at.air, new Float32Array(cells * batch).fill(1));
      const stats = new Float32Array(STAT_LEN * batch);
      for (let z = 0; z < batch; z++) stats[z * STAT_LEN + 2 * 36 + 2] = 1;
      device.queue.writeBuffer(this.buffer, 4 * at.stats, stats);
      device.queue.writeBuffer(this.stepUniform, 0, this.step);
    }
  }

  private readonly owned: GPUBuffer[] = [];

  private own(b: GPUBuffer): GPUBuffer {
    this.owned.push(b);
    return b;
  }

  /** Lets go of every buffer of the grid once the GPU is done with them. */
  destroy(): void {
    const owned = this.owned.splice(0);
    this.k.device.queue.onSubmittedWorkDone().then(() => {
      for (const b of owned) b.destroy();
    });
  }

  /** The bytes a grid of `nx` by `ny` cells needs, for `batch` slices, without making it. */
  static bytes(nx: number, ny: number, batch: number, front: boolean): number {
    return 4 * layout(nx, ny, batch, front).top;
  }

  writeStep(): void {
    this.k.device.queue.writeBuffer(this.stepUniform, 0, this.step);
  }

  writeLay(throat: [number, number], sealFrom: number, mode: number, drawTop: number, draw: number): void {
    this.lay[0] = throat[0];
    this.lay[1] = throat[1];
    this.lay[2] = sealFrom;
    this.lay[3] = mode;
    this.layFloat[4] = drawTop;
    this.layFloat[7] = draw;
    this.k.device.queue.writeBuffer(this.layUniform, 0, this.lay);
  }

  private run(pass: GPUComputePassEncoder, name: string, g1: GPUBindGroup, g2: GPUBindGroup, x: number, y = 1, z = 1): void {
    pass.setPipeline(this.k.pipe(name));
    pass.setBindGroup(0, this.g0);
    pass.setBindGroup(1, g1);
    pass.setBindGroup(2, g2);
    pass.dispatchWorkgroups(x, y, z);
  }

  /** Runs a kernel of fire.wgsl or sparks.wgsl on this grid. */
  fire(pass: GPUComputePassEncoder, name: string, g2: GPUBindGroup, x: number, y = 1, z = 1): void {
    this.run(pass, name, this.gLay, g2, x, y, z);
  }

  private cellsDispatch(pass: GPUComputePassEncoder, name: string, g2: GPUBindGroup, extraX = 0, extraY = 0): void {
    this.run(pass, name, this.levels[0], g2, ceil8(this.nx + extraX), ceil8(this.ny + extraY), this.batch);
  }

  private vcycle(pass: GPUComputePassEncoder, set: GPUBindGroup[], i: number, g2: GPUBindGroup, z: number): void {
    const d = this.dims[i];
    const w = ceil8(d.nx);
    const hh = ceil8(d.ny);
    if (i === set.length - 1) {
      this.run(pass, 'coarse_solve', set[i], g2, 1, 1, z);
      return;
    }
    const c = this.dims[i + 1];
    this.run(pass, 'smooth_ping', set[i], g2, w, hh, z);
    this.run(pass, 'smooth_pong', set[i], g2, w, hh, z);
    this.run(pass, 'restrict_q', set[i], g2, ceil8(c.nx), ceil8(c.ny), z);
    this.vcycle(pass, set, i + 1, g2, z);
    this.run(pass, 'prolong', set[i], g2, w, hh, z);
    this.run(pass, 'smooth_ping', set[i], g2, w, hh, z);
    this.run(pass, 'smooth_pong', set[i], g2, w, hh, z);
  }

  /** Makes the flow out of every cell match the volume its gas gains. */
  project(pass: GPUComputePassEncoder, g2: GPUBindGroup, draft = false): void {
    const set = draft ? this.draft : this.levels;
    const z = draft ? 1 : this.batch;
    const d = this.dims[0];
    this.run(pass, 'divergence', set[0], g2, ceil8(d.nx), ceil8(d.ny), z);
    for (let c = 0; c < (draft ? DRAFT_CYCLES : CYCLES); c++) this.vcycle(pass, set, 0, g2, z);
    this.run(pass, 'gradient_u', set[0], g2, ceil8(d.nx + 1), ceil8(d.ny), z);
    this.run(pass, 'gradient_v', set[0], g2, ceil8(d.nx), ceil8(d.ny + 1), z);
  }

  /** Builds the face weights of every level, and starts the pressure from nothing. */
  weights(pass: GPUComputePassEncoder, g2: GPUBindGroup, draft = false): void {
    const set = draft ? this.draft : this.levels;
    const z = draft ? 1 : this.batch;
    this.run(pass, 'weights0', set[0], g2, ceil8(this.nx), ceil8(this.ny), z);
    for (let i = 0; i < set.length; i++) {
      const d = this.dims[i];
      if (i + 1 < set.length) {
        const c = this.dims[i + 1];
        this.run(pass, 'coarsen', set[i], g2, ceil8(c.nx), ceil8(c.ny), z);
      }
      this.run(pass, 'finish_weights', set[i], g2, ceil8(d.nx), ceil8(d.ny), z);
    }
    this.run(pass, 'zero_q', set[0], g2, Math.ceil((this.dims[0].nx + 2) * (this.dims[0].ny + 2) / 256), z);
  }

  /** One step of the fire: `substeps` steps of the solver, each as `Sim::step`. Returns the pass it ended in. */
  advance(pass: GPUComputePassEncoder, g2: GPUBindGroup, passes: Passes): GPUComputePassEncoder {
    for (let s = 0; s < this.substeps; s++) pass = this.substep(pass, g2, passes, this.stages[s]);
    return pass;
  }

  private substep(pass: GPUComputePassEncoder, g2: GPUBindGroup, passes: Passes, stages: Grid['stages'][number]): GPUComputePassEncoder {
    const { nx, ny, batch } = this;
    const lv0 = this.levels[0];
    pass = passes.stage(pass, stages.moving);
    this.run(pass, 'moving', lv0, g2, Math.ceil(Math.max(this.uf, this.vf) / 256), batch);
    if (this.front) {
      pass = passes.stage(pass, stages.rim);
      this.cellsDispatch(pass, 'rim', g2);
    }
    pass = passes.stage(pass, stages.advect);
    this.cellsDispatch(pass, 'advect_u', g2, 1, 0);
    this.cellsDispatch(pass, 'advect_v', g2, 0, 1);
    this.cellsDispatch(pass, 'advect_c', g2);
    pass = passes.stage(pass, stages.diffuse);
    for (let p = 0; p < this.viscousPasses; p++) {
      this.cellsDispatch(pass, p % 2 === 0 ? 'viscous0' : 'viscous1', g2, 1, 1);
    }
    for (let p = 0; p < this.diffusePasses; p++) {
      this.cellsDispatch(pass, p === 0 ? 'diffuse0' : p % 2 === 1 ? 'diffuse1' : 'diffuse2', g2);
    }
    pass = passes.stage(pass, stages.forces);
    this.cellsDispatch(pass, 'react', g2);
    this.cellsDispatch(pass, 'lift', g2, 0, 1);
    this.cellsDispatch(pass, 'curl', g2);
    this.run(pass, 'finish_u', lv0, g2, ny, batch);
    this.cellsDispatch(pass, 'finish_v', g2, 0, 1);
    pass = passes.stage(pass, stages.pressure);
    this.project(pass, g2);
    if (this.front) {
      pass = passes.stage(pass, stages.neck);
      this.run(pass, 'neck', lv0, g2, ceil8(nx), ceil8(ny));
    }
    return pass;
  }
}
