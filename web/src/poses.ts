import type { Log, Scene } from './scene';
import type { Wood } from './wood';

// IDs in the visibility tile are r8uint. Zero is the room.
const MAX_LOGS = 255;

type Slot = { rest: Log; now: Log; index: number; basis: Float64Array };

export const bound = (l: Log) => 1.09 * Math.max(l.ra, l.rb) * Math.max(...l.girth);

function axes(f: Float64Array, l: Log): void {
  const x = l.b[0] - l.a[0], y = l.b[1] - l.a[1], z = l.b[2] - l.a[2];
  const span = Math.hypot(x, z), length = Math.hypot(span, y);
  const c = span ? x / span : 1, s = span ? z / span : 0;
  f[0] = x / length; f[1] = y / length; f[2] = z / length;
  f[3] = -s; f[4] = 0; f[5] = c;
  f[6] = -c * f[1]; f[7] = span / length; f[8] = -s * f[1];
}

function length(l: Log): number {
  return Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1], l.b[2] - l.a[2]);
}

function sameShape(a: Log, b: Log): boolean {
  return a.kind === b.kind && a.source === b.source && a.grainOffset === b.grainOffset && a.ra === b.ra && a.rb === b.rb &&
    a.girth.every((r, i) => r === b.girth[i]) && Math.abs(length(a) - length(b)) < 1e-6;
}

// Splitting can reorder a pile. Only close gaps in the mesh slots
// when the inventory shrinks. Fuel owners are independent.
export class Poses {
  scene!: GPUBuffer;
  private bedRadius = 0;
  readonly wood: GPUBuffer;
  readonly transforms: GPUBuffer;
  readonly sweep: GPUBuffer;
  readonly bounds = new Float32Array(4 + 16 * MAX_LOGS);
  private readonly data = new Float32Array(16 * MAX_LOGS);
  private readonly basis = new Float64Array(9);
  private readonly slots = new Map<number, Slot>();
  readonly logs: Log[] = [];
  refit = 0;

  constructor(private readonly d: GPUDevice, private readonly fuel: Wood) {
    const buffer = (size: number) => d.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    // A fracture allocates both children before releasing the parent.
    this.wood = buffer(16 * (1 + 3 * (MAX_LOGS + 1)));
    this.transforms = buffer(this.data.byteLength);
    this.sweep = buffer(this.bounds.byteLength);
  }

  destroy(): void {
    this.scene.destroy();
    this.wood.destroy();
    this.transforms.destroy();
    this.sweep.destroy();
  }

  update(scene: Scene, layout = false): boolean {
    const logs = scene.logs;
    this.bounds[1] = 0;
    this.refit = 0;
    const inventory = logs.length !== this.slots.size || logs.some(l => !this.slots.has(l.grain));
    let free: number[] | undefined;
    if (inventory) {
      const live = new Set(logs.map(l => l.grain));
      for (const l of this.logs) if (!live.has(l.grain)) {
        this.capsule(l);
        this.slots.delete(l.grain);
      }
      free = [];
      for (let i = logs.length - 1; i >= 0; i--) {
        if (i >= this.logs.length || !live.has(this.logs[i].grain)) free.push(i);
      }
      this.logs.length = logs.length;
    }
    for (const l of logs) {
      let slot = this.slots.get(l.grain);
      if (slot?.now !== l) {
        if (slot) this.capsule(slot.now);
        this.capsule(l);
      } else if (slot.index < logs.length) continue;

      const same = slot && sameShape(slot.rest, l);
      if (!slot || slot.index >= logs.length || !same) {
        const index = slot && slot.index < logs.length ? slot.index : free!.pop()!;
        const rest = slot && same ? slot.rest : l;
        slot = { rest, now: l, index, basis: new Float64Array(9) };
        axes(slot.basis, rest);
        this.slots.set(l.grain, slot);
        this.fit(index);
      }
      slot.now = this.logs[slot.index] = l;
      this.transform(slot);
    }
    if (layout || inventory || this.refit) {
      // The seeded table follows the last possible slot and survives every refit.
      const bed = 16 * (MAX_LOGS + 1);
      if (scene.bedRadius > this.bedRadius) {
        this.bedRadius = scene.bedRadius;
        this.scene?.destroy();
        this.scene = this.d.createBuffer({
          size: 4 * (bed + 6 * (2 * this.bedRadius + 1)),
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, mappedAtCreation: true,
        });
        scene.writeBed(new Float32Array(this.scene.getMappedRange(), 4 * bed), this.bedRadius);
        this.scene.unmap();
      }
      const packed = scene.pack(this.logs.map(l => this.slots.get(l.grain)!.rest));
      packed[12] = bed + this.bedRadius;
      packed[13] = 2 * this.bedRadius + 1;
      for (const [grain, slot] of this.slots) packed[16 + 16 * slot.index + 14] = this.fuel.slot(grain);
      this.d.queue.writeBuffer(this.scene, 0, packed);
    }
    if (layout) this.bounds[1] = 0;
    this.bounds[0] = this.bounds[1];
    if (!layout && !this.bounds[1]) return false;
    if (logs.length) this.d.queue.writeBuffer(this.transforms, 0, this.data, 0, 16 * logs.length);
    this.d.queue.writeBuffer(this.sweep, 0, this.bounds, 0, 4 + 8 * Math.max(this.bounds[1], this.refit));
    return true;
  }

  // The spare word after each capsule's second endpoint holds the fit list.
  private fit(index: number): void {
    this.bounds[11 + 8 * this.refit++] = index;
  }

  private capsule(l: Log): void {
    const b = this.bounds;
    const i = 4 + 8 * b[1]++;
    b.set(l.a, i);
    b[i + 3] = bound(l);
    b.set(l.b, i + 4);
  }

  private transform(slot: Slot): void {
    const now = slot.now;
    const { rest, index, basis: a } = slot;
    const m = this.data, i = 16 * index;
    m.fill(0, i, i + 16);
    if (rest === now) return;
    const b = this.basis;
    axes(b, now);
    // The roll about the grain is identical in both frames and cancels.
    for (let k = 0; k < 3; k++) {
      let shift = now.a[k];
      for (let j = 0; j < 3; j++) {
        const r = b[k] * a[j] + b[3 + k] * a[3 + j] + b[6 + k] * a[6 + j];
        m[i + 4 * j + k] = r;
        shift -= r * rest.a[j];
      }
      m[i + 12 + k] = shift;
    }
    m[i + 15] = 1;
  }
}
