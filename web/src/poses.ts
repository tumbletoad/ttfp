import { type Log, MAX_LOGS, type Scene } from './scene';
import { FILM_WORDS } from './film';
import { bound } from './solid';
import type { Fuel, Wood } from './wood';

type Slot = { id: Fuel; owner: number; before: Log; rest: Log; now: Log; index: number; basis: Float64Array };

const was = new Float64Array(9), is = new Float64Array(9);

export function axes(f: Float64Array, l: Log): void {
  const x = l.b[0] - l.a[0], y = l.b[1] - l.a[1], z = l.b[2] - l.a[2];
  const span = Math.hypot(x, z), length = Math.hypot(span, y);
  const c = span ? x / span : 1, s = span ? z / span : 0;
  f[0] = x / length; f[1] = y / length; f[2] = z / length;
  const u = Math.cos(l.roll ?? 0), v = Math.sin(l.roll ?? 0);
  f[3] = -u * s - v * c * f[1]; f[4] = v * span / length; f[5] = u * c - v * s * f[1];
  f[6] = v * s - u * c * f[1]; f[7] = u * span / length; f[8] = -v * c - u * s * f[1];
}

function length(l: Log): number {
  return Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1], l.b[2] - l.a[2]);
}

function unrolled(l: Log): Log {
  // A cut can be refitted while standing on end. Encode its span from zero so
  // packing the mesh in f32 cannot erase the heading used by timber().
  const span = Math.hypot(l.b[0] - l.a[0], l.b[2] - l.a[2]);
  if (span < 0.001) return { ...l, roll: 0, a: [0, 0, 0], b: [span || 1e-9, l.b[1] - l.a[1], 0] };
  return l.roll ? { ...l, roll: 0 } : l;
}

/** At least as far as any point of a piece moves between two poses of the same shape. */
export function drift(from: Log, to: Log): number {
  axes(was, from);
  axes(is, to);
  const gap = (a: ArrayLike<number>, b: ArrayLike<number>, i = 0) => Math.hypot(a[i] - b[i], a[i + 1] - b[i + 1], a[i + 2] - b[i + 2]);
  return Math.max(gap(from.a, to.a), gap(from.b, to.b)) + bound(to) * (gap(was, is, 3) + gap(was, is, 6));
}

function sameShape(a: Log, b: Log): boolean {
  return a.cuts === b.cuts && a.source === b.source && a.grainOffset === b.grainOffset && a.ra === b.ra && a.rb === b.rb &&
    a.girth.every((r, i) => r === b.girth[i]) && Math.abs(length(a) - length(b)) < 1e-6;
}

// Support order can change on release. Only close gaps in the mesh slots
// when the inventory shrinks. Fuel owners are independent.
export class Poses {
  scene!: GPUBuffer;
  private bedRadius = 0;
  readonly wood: GPUBuffer;
  /** The liquid on the pieces, as Films packs it. */
  readonly films: GPUBuffer;
  readonly transforms: GPUBuffer;
  readonly sweep: GPUBuffer;
  readonly bounds = new Float32Array(4 + 3 * 8 * MAX_LOGS);
  private readonly data = new Float32Array(16 * MAX_LOGS);
  private readonly basis = new Float64Array(9);
  private readonly slots = new Map<number, Slot>();
  readonly logs: Log[] = [];
  shown?: ReadonlyMap<number, Log>;
  picked?: number;
  tick = 0;
  /** The picture still shows poses from an earlier tick. */
  behind = false;
  private readonly handled = new WeakSet<Fuel>();
  private readonly prior = new Float32Array(16 * MAX_LOGS);
  refit = 0;

  constructor(private readonly d: GPUDevice, private readonly fuel: Wood) {
    const buffer = (size: number) => d.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    // A fracture allocates both children before releasing the parent.
    this.wood = buffer(16 * (1 + 3 * (MAX_LOGS + 1)));
    this.films = buffer(4 * FILM_WORDS);
    this.transforms = buffer(this.data.byteLength + this.prior.byteLength);
    this.sweep = buffer(this.bounds.byteLength);
  }

  destroy(): void {
    this.scene.destroy();
    this.wood.destroy();
    this.films.destroy();
    this.transforms.destroy();
    this.sweep.destroy();
  }

  pick(grain: number): void {
    this.picked = grain;
    // Keep this piece exact through refits and after release. Carried heat expires
    // on a draw, so its lifetime cannot decide which poses the gas sees each tick.
    const id = this.fuel.material(grain);
    if (id) this.handled.add(id);
  }

  /** Draw between ticks. The physical poses and obstacle sweep stay on the fixed clock. */
  preview(shown: ReadonlyMap<number, Log>): boolean {
    if (!shown.size && !this.shown?.size) return false;
    this.refit = 0;
    this.bounds[0] = this.bounds[1] = 0;
    let first = this.logs.length, end = 0;
    const draw = (slot: Slot, log: Log) => {
      this.capsule(this.shown?.get(log.grain) ?? slot.now);
      this.capsule(log);
      this.transform(slot, log);
      first = Math.min(first, slot.index);
      end = Math.max(end, slot.index + 1);
    };
    let slotted: Map<number, Log> | undefined;
    for (const [grain, log] of shown) {
      const slot = this.slots.get(grain);
      if (slot) draw(slot, log);
      else (slotted ??= new Map(shown)).delete(grain);
    }
    if (this.shown) for (const grain of this.shown.keys()) {
      const slot = this.slots.get(grain)!;
      if (!shown.has(grain)) draw(slot, slot.now);
    }
    if (!end) return false;
    this.shown = slotted ?? shown;
    this.d.queue.writeBuffer(this.transforms, 64 * first, this.data, 16 * first, 16 * (end - first));
    this.d.queue.writeBuffer(this.sweep, 0, this.bounds, 0, 4 + 8 * this.bounds[1]);
    return true;
  }

  /**
   * Moves the pieces to `scene`, and returns whether the gas or the picture has to follow.
   * Without `draw` the picture may fall `behind` by the pieces that only moved, until a later tick draws them.
   */
  update(scene: Scene, layout = false, draw = true): boolean {
    const logs = scene.logs;
    // Poses only the picture has to clear or fill.
    const visible: Log[] = [];
    this.bounds[1] = 0;
    this.refit = 0;
    const inventory = logs.length !== this.slots.size || logs.some(l => !this.slots.has(l.grain));
    let free: number[] | undefined;
    if (inventory) {
      const live = new Set(logs.map(l => l.grain));
      for (const l of this.logs) if (!live.has(l.grain)) {
        this.capsule(l);
        if (this.behind) visible.push(this.material(l).before);
        this.slots.delete(l.grain);
      }
      free = [];
      for (let i = logs.length - 1; i >= 0; i--) {
        if (i >= this.logs.length || !live.has(this.logs[i].grain)) free.push(i);
      }
      this.logs.length = logs.length;
    }
    // The previews leave out the same distance. A new layout takes every pose as it is.
    const slack = layout ? 0 : scene.pitch / 16;
    for (const next of logs) {
      let slot = this.slots.get(next.grain);
      // Settling wood creeps by less than anyone can see. Treat a piece as asleep until it has moved far enough
      // from the pose on the GPU, so that slow steps still add up.
      const l = slack && slot && slot.now !== next && this.stays(slot, next, slack) ? slot.now : next;
      if (slot && !this.behind) slot.before = slot.now;
      if (slot && slot.before !== slot.now) {
        visible.push(slot.before);
        if (slot.now === l) visible.push(l);
      }
      if (slot?.now !== l) {
        if (slot) this.capsule(slot.now);
        this.capsule(l);
      } else if (this.shown?.has(l.grain)) {
        visible.push(l);
      } else if (slot.index < logs.length) continue;

      const id = this.fuel.material(l.grain);
      const same = slot && id === slot.id && sameShape(slot.rest, l);
      if (!slot || slot.index >= logs.length || !same) {
        const index = slot && slot.index < logs.length ? slot.index : free!.pop()!;
        const rest = slot && same ? slot.rest : unrolled(l);
        const before = slot?.id === id ? slot.before : l;
        slot = { id, owner: this.fuel.slot(l.grain), before, rest, now: l, index, basis: new Float64Array(9) };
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
        new Float32Array(this.scene.getMappedRange(), 4 * bed).set(scene.bed);
        this.scene.unmap();
      }
      const packed = scene.pack(this.logs.map(l => this.slots.get(l.grain)!.rest));
      packed[12] = bed + this.bedRadius;
      packed[13] = 2 * this.bedRadius + 1;
      for (const slot of this.slots.values()) packed[16 + 16 * slot.index + 14] = slot.owner;
      this.d.queue.writeBuffer(this.scene, 0, packed);
    }
    // The gas visits only physical footprints. The picture also clears the last preview.
    if (layout) this.bounds[1] = 0;
    this.bounds[0] = this.bounds[1];
    if (!draw && !layout && !inventory && !this.refit && !this.shown) this.behind ||= this.bounds[1] > 0;
    else {
      this.behind = false;
      if (!layout) {
        if (this.shown) for (const l of this.shown.values()) this.capsule(l);
        for (const l of visible) this.capsule(l);
      }
      this.shown = undefined;
    }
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

  /** Whether every point of `l` is within `slack` of the pose already on the GPU. */
  private stays(slot: Slot, l: Log, slack: number): boolean {
    if (this.handled.has(slot.id)) return false;
    return this.fuel.material(l.grain) === slot.id && sameShape(slot.rest, l) && drift(slot.now, l) <= slack;
  }

  /** A piece in the pose the picture shows. */
  drawn(grain: number): Log | undefined {
    const slot = this.slots.get(grain);
    return this.shown?.get(grain) ?? (this.behind ? slot?.before : slot?.now);
  }

  material(l: Log) {
    return this.slots.get(l.grain)!;
  }

  remember(log: Log, home?: Log, row?: Float32Array): void {
    const slot = this.slots.get(log.grain)!;
    const j = 16 * slot.index;
    if (home && row) {
      this.transform(slot, home, this.prior);
      if (slot.rest === home) row.set([0, 1, 0, 0]);
      else for (let k = 0; k < 4; k++) row[k] = this.prior[j + 4 * k + 1];
    }
    this.transform(slot, log, this.prior);
  }

  uploadPrior(): void {
    this.d.queue.writeBuffer(this.transforms, this.data.byteLength, this.prior, 0, 16 * this.logs.length);
  }

  private transform(slot: Slot, now = slot.now, m = this.data): void {
    const { rest, index, basis: a } = slot;
    const i = 16 * index;
    m.fill(0, i, i + 16);
    if (rest === now) return;
    const b = this.basis;
    axes(b, now);
    // At an older pose the surviving grain began farther along the log.
    const trim = (rest.grainOffset ?? 0) - (now.grainOffset ?? 0);

    for (let k = 0; k < 3; k++) {
      let shift = now.a[k] + trim * b[k];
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
