import type { Poses } from './poses';
import { type Log, MAX_LOGS } from './scene';
import { DT } from './grid';
import type { Fuel } from './wood';

type Visit = { tick: number; home: Log; weight: number; bank: number };

// The ledger identifies a piece even when settling changes its mesh slot.
// The GPU stores one point per fitted vertex in a fixed bank per remembered piece.
export const BANKS = 8;
const HEADER = 4 + BANKS;
const WORDS = 8;
const POINT = 24;
export const SURFACE_TAU = 2;
const TAU = SURFACE_TAU / DT;
export const SPAN = 8 * TAU;

export class Material {
  private readonly data = new Uint32Array(HEADER + WORDS * (MAX_LOGS + 1));
  private readonly values = new Float32Array(this.data.buffer);
  readonly table: GPUBuffer;
  private points?: GPUBuffer;
  private field!: GPUBuffer;
  private key: GPUBuffer[] = [];
  private readonly visits = new Map<Fuel, Visit>();
  private painted = false;
  private group!: GPUBindGroup;

  constructor(private readonly d: GPUDevice, private readonly pipe: GPUComputePipeline, private readonly count: number) {
    this.table = d.createBuffer({ size: this.data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  }

  grid(field: GPUBuffer, nx: number, ny: number, fresh: boolean): void {
    this.field = field;
    this.data.set([nx, ny, MAX_LOGS, SPAN]);
    if (fresh) {
      this.visits.clear();
      this.points?.destroy();
      this.points = undefined;
    }
    if (this.painted) this.d.queue.writeBuffer(this.table, 0, this.data, 0, 2);
  }

  /** What is left at `tick` of the heat a piece's pixels carry, as composite.wgsl decays it. */
  left(owner: number, tick: number): number {
    const elapsed = (tick - this.data[HEADER + WORDS * owner]) >>> 0;
    return elapsed < SPAN ? Math.exp(-elapsed / TAU) : 0;
  }

  /** New bindings for both passes when the grid, mesh or heat storage changes. */
  bind(poses: Poses, vertices: GPUBuffer): GPUBindGroupEntry[] | undefined {
    // Until the first pickup all visits have mode zero. The surface pass
    // needs a read-only binding for points, but never reads it.
    if (poses.picked !== undefined) {
      this.points ??= this.d.createBuffer({ size: BANKS * POINT * this.count, usage: GPUBufferUsage.STORAGE });
    }
    const points = this.points ?? this.table;
    const key = [poses.scene, this.field, vertices, points];
    if (key.every((b, k) => b === this.key[k])) return;
    this.key = key;
    const bind = (binding: number, buffer: GPUBuffer) => ({ binding, resource: { buffer } });
    const common = [bind(0, poses.scene), bind(6, this.field), bind(9, poses.transforms), bind(12, vertices), bind(21, this.table)];
    if (this.points) {
      this.group = this.d.createBindGroup({
        layout: this.pipe.getBindGroupLayout(0), entries: [...common, bind(11, this.points)],
      });
    }
    return [...common, bind(5, points)];
  }

  prepare(encoder: GPUCommandEncoder, poses: Poses, time?: (name: string) => GPUComputePassTimestampWrites | undefined): void {
    const { logs, tick, shown } = poses;
    if (!this.painted && poses.picked === undefined) return;
    const u = this.data, v = this.values;
    u.fill(0, HEADER);
    const used = new Set<number>();
    for (const [id, visit] of this.visits) {
      if (tick - visit.tick >= SPAN || poses.material(id.dry)?.id !== id) this.visits.delete(id);
      else used.add(visit.bank);
    }
    let free = 0;
    let changes = 0, showing = false;
    for (let i = 0; i < logs.length; i++) {
      const l = logs[i], { id, owner, before } = poses.material(l);
      const old = shown ? l : before;
      const j = HEADER + WORDS * owner;
      let visit = this.visits.get(id);
      const w = visit ? Math.exp((visit.tick - tick) / TAU) : 0;
      while (used.has(free)) free++;
      // Before the first fixed move, a zero fade uses the old pose without reading a bank.
      if (shown?.has(l.grain) && (visit || (poses.picked === l.grain && free < BANKS))) {
        showing = true;
        u[j] = tick;
        u[j + 1] = 2;
      } else if (old !== l && (visit || poses.picked === l.grain)) {
        const bank = visit?.bank ?? free;
        if (bank < BANKS) {
          // Keep the most influential rest sharp at the pixel. Fold the other at the vertices.
          const kept = visit && visit.weight * w >= 1 - w ? visit : undefined;
          visit = { tick, home: kept ? kept.home : old, weight: kept ? kept.weight * w : 1 - w, bank };
          this.visits.set(id, visit);
          used.add(bank);
          u[j + 1] = kept ? 1 : 3;
          u[4 + changes++] = i;
        }
      } else if (visit) u[j + 1] = 1;
      if (u[j + 1] !== 2) u[j] = visit?.tick ?? 0;
      v[j + 2] = w;
      u[j + 3] = visit?.bank ?? 0;
      poses.remember(old, visit?.home, v.subarray(j + 4, j + 8));
    }
    this.painted = showing || this.visits.size > 0;
    if (showing || changes) poses.uploadPrior();
    this.d.queue.writeBuffer(this.table, 0, u);
    if (!changes) return;
    const pass = encoder.beginComputePass({ timestampWrites: time?.('carry-wood') });
    pass.setPipeline(this.pipe);
    pass.setBindGroup(0, this.group);
    pass.dispatchWorkgroups(Math.ceil(this.count / 64), changes);
    pass.end();
  }
}
