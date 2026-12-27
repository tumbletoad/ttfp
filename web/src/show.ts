// The fireworks on the GPU: their sparks, stars and smoke, the light they throw on the hearth and
// the pieces themselves. All of it is made for the first one and works only while something
// burns, flies or lies there.

import { CRUMBLES, type Emit, type Fireworks, FIREWORKS, MAX_EMITS, MAX_LAMPS, MAX_PIECES, SPARK, STAR } from './fireworks';
import { DT } from './grid';
import { bind, compile, type Resource, shader } from './pipelines';
import type { Passes } from './timing';
import type { Volume } from './volume';
import type { V3 } from './scene';

/** Particles in the air at once. */
export const MOTES = 8192;
const MOTE_BYTES = 80;
const LINKS = 7;
/** How many grains of its own grit a spark or star shows at once, by the rows of the grid. */
const GRAINS = [[384, 6], [320, 5], [256, 3], [192, 2]] as const;
const ORDER_FLOATS = 32, BODY_FLOATS = 20;

const between = (a: V3, b: V3, t: number): V3 => [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])];

async function pipelines(device: GPUDevice, target: GPUTextureFormat) {
  const shower = shader(device, 'shower'), show = shader(device, 'show');
  const over: GPUBlendComponent = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' };
  const draw = (vertex: string, fragment: string, strip = true): GPURenderPipelineDescriptor => ({
    layout: 'auto', vertex: { module: show, entryPoint: vertex },
    fragment: { module: show, entryPoint: fragment, targets: [{ format: target, blend: { color: over, alpha: over } }] },
    primitive: { topology: strip ? 'triangle-strip' : 'triangle-list' },
  });
  return compile(device, {
    fly: { layout: 'auto', compute: { module: shower, entryPoint: 'fly' } } as GPUComputePipelineDescriptor,
    lit: draw('full', 'lit', false), piece: draw('piece_vs', 'piece_fs'), motes: draw('motes_vs', 'motes_fs'), grains: draw('grains_vs', 'grains_fs', false),
  });
}

/** Hands out the places of the particles in turn, so the oldest make room. It passes over those that are kept. */
export class Slots {
  private next = 0;
  private readonly held = new Uint32Array(MOTES);
  /** The step at which the last particle of a place has burned out. */
  private readonly ends = new Uint32Array(MOTES);

  clear(): void {
    this.next = 0;
    this.held.fill(0);
    this.ends.fill(0);
  }

  /** The first of `count` places in a row, in use until step `end` and kept until step `until`. */
  take(count: number, now: number, until = now, end = until): number {
    let first = this.next;
    for (let i = 0, looked = 0; i < count; looked++) {
      if (looked > MOTES + count) {
        // No room anywhere. Then the oldest go after all.
        first = this.next;
        break;
      }
      if (this.held[(first + i) % MOTES] > now) {
        first += i + 1;
        i = 0;
      } else i++;
    }
    for (let i = 0; i < count; i++) {
      this.held[(first + i) % MOTES] = until;
      this.ends[(first + i) % MOTES] = end;
    }
    this.next = (first + count) % MOTES;
    return first % MOTES;
  }

  /** The place after which everything still in the air lies, and how many places that takes. They can run past the last place to the first. */
  span(now: number): [first: number, count: number] {
    let first = 0;
    while (first < MOTES && this.ends[(this.next + first) % MOTES] <= now) first++;
    return [(this.next + first) % MOTES, MOTES - first];
  }
}

export class Show {
  private readonly motes: GPUBuffer;
  private readonly orders: GPUBuffer;
  private readonly lamps: GPUBuffer;
  private readonly bodies: GPUBuffer;
  private readonly linear: GPUSampler;
  private readonly order = new Float32Array(4 + MAX_EMITS * ORDER_FLOATS);
  private readonly orderU = new Uint32Array(this.order.buffer);
  private readonly lamp = new Float32Array(4 + MAX_LAMPS * 8);
  private readonly lampU = new Uint32Array(this.lamp.buffer);
  private readonly body = new Float32Array(MAX_PIECES * BODY_FLOATS);
  private readonly slots = new Slots();
  private turn = 0;
  private flying = false;
  private lights = 0;
  private pieces = 0;
  private span: [first: number, count: number] = [0, 0];
  private grains = 0;
  private flight?: { volume: Volume; group: GPUBindGroup };
  private groups?: { lit: GPUBindGroup; piece: GPUBindGroup; motes: GPUBindGroup; grains: GPUBindGroup };

  static async create(device: GPUDevice, target: GPUTextureFormat): Promise<Show> {
    return new Show(device, await pipelines(device, target));
  }

  private constructor(private readonly device: GPUDevice, private readonly pipes: Awaited<ReturnType<typeof pipelines>>) {
    const { STORAGE, UNIFORM, COPY_DST } = GPUBufferUsage;
    this.motes = device.createBuffer({ size: MOTES * MOTE_BYTES, usage: STORAGE | COPY_DST });
    this.orders = device.createBuffer({ size: this.order.byteLength, usage: STORAGE | COPY_DST });
    this.lamps = device.createBuffer({ size: this.lamp.byteLength, usage: UNIFORM | COPY_DST });
    this.bodies = device.createBuffer({ size: this.body.byteLength, usage: UNIFORM | COPY_DST });
    this.linear = device.createSampler({ minFilter: 'linear', magFilter: 'linear' });
  }

  /** A new fire starts with clear air. */
  clear(): void {
    this.device.queue.writeBuffer(this.motes, 0, new Uint8Array(MOTES * MOTE_BYTES));
    this.slots.clear();
    this.span = [0, 0];
    this.flying = false;
    this.lights = this.pieces = 0;
  }

  /** What the renderer draws with changes with the canvas and the grid. */
  bind(hearth: Record<number, Resource>): void {
    const d = this.device, { lit, piece, motes, grains } = this.pipes;
    const only = (...ids: number[]) => Object.fromEntries(ids.map(id => [id, hearth[id]]));
    this.groups = {
      lit: bind(d, lit, { ...only(0, 1, 2, 3, 8, 9, 10, 11, 20, 21, 22), 30: this.lamps }),
      piece: bind(d, piece, { ...only(0, 3, 4, 5, 6, 8, 9, 11, 19), 30: this.lamps, 32: this.bodies }),
      motes: bind(d, motes, { ...only(0, 5, 8, 9, 11), 30: this.lamps, 31: this.motes }),
      grains: bind(d, grains, { ...only(0, 9, 11), 30: this.lamps, 31: this.motes }),
    };
  }

  /** Smaller stars and sparks between the large ones of a burst, while half of all places stay free for what comes next. */
  private fill(emits: readonly Emit[]): readonly Emit[] {
    if (this.grains < 5) return emits;
    const all = [...emits];
    let room = MOTES / 2 - this.span[1] - emits.reduce((n, e) => n + e.count, 0);
    for (const e of emits) {
      const count = Math.round(0.9 * e.count);
      if (e.count < 30 || (e.kind !== STAR && e.kind !== SPARK) || count > room || all.length === MAX_EMITS) continue;
      room -= count;
      all.push({ ...e, count, keep: false, size: 0.6 * e.size, speed: [0.3 * e.speed[0], 0.95 * e.speed[1]], life: [0.5 * e.life[0], 0.9 * e.life[1]], tail: 0.6 * e.tail });
    }
    return all;
  }

  /** One fixed step: hand over what left in it and fly the rest. */
  step(encoder: GPUCommandEncoder, passes: Passes, volume: Volume, show: Fireworks, seed: number): void {
    const { order, orderU, lamp, lampU, device: { queue } } = this;
    this.flying = show.flying;
    // Fine grit is the first thing a smaller machine can spare.
    this.grains = GRAINS.find(([rows]) => volume.grid.ny >= rows)?.[1] ?? 0;
    this.lights = show.lamps.length;
    show.lamps.forEach(({ at, color, power, spread = 0, reach = 1.1 }, i) => {
      lamp.set([...at, Math.min(reach, 0.22 + 2.6 * Math.sqrt(power)), color[0] * power, color[1] * power, color[2] * power, 0.0016 + spread * spread], 4 + 8 * i);
    });
    lampU[0] = this.lights;
    lamp[1] = show.exposure;
    queue.writeBuffer(this.lamps, 0, lamp);
    if (!this.flying) return;
    const emits = this.fill(show.emits);
    orderU[0] = emits.length;
    orderU[1] = (seed ^ Math.imul(++this.turn, 0x9e3779b9)) >>> 0;
    emits.forEach((e, i) => {
      const k = 4 + ORDER_FLOATS * i;
      order.set([...e.at, 0, ...e.drift, 0, ...e.dir, e.cone, ...e.speed, ...e.life, ...e.color, e.size, ...e.tint, e.kind, e.drag, e.weight, e.tail, e.spread, ...e.back, e.span], k);
      const end = this.turn + Math.ceil(e.life[1] / DT);
      orderU[k + 3] = this.slots.take(e.count, this.turn, e.keep ? end : undefined, end);
      orderU[k + 7] = e.count;
    });
    queue.writeBuffer(this.orders, 0, order, 0, 4 + ORDER_FLOATS * emits.length);
    this.span = this.slots.span(this.turn);
    if (this.flight?.volume !== volume) {
      this.flight = { volume, group: bind(this.device, this.pipes.fly, {
        0: volume.grid.gridUniform, 3: this.motes, 4: volume.velocity, 5: volume.geometry, 6: this.linear, 7: this.orders,
      }) };
    }
    const pass = passes.compute(encoder, 'fireworks');
    pass.setPipeline(this.pipes.fly);
    pass.setBindGroup(0, this.flight.group);
    pass.dispatchWorkgroups(MOTES / 64);
    pass.end();
  }

  /** Place the pieces for this moment between two steps, the farthest first. */
  pose(show: Fireworks, alpha: number): void {
    const list = [...show.pieces].sort((p, q) => p.a[2] - q.a[2]);
    this.pieces = list.length;
    if (!list.length) return;
    list.forEach((p, i) => {
      const a = between(p.was.a, p.a, alpha), b = between(p.was.b, p.b, alpha);
      const moved = a.map((v, k) => 0.5 * (v - p.a[k] + b[k] - p.b[k]));
      const shift = (q: readonly number[]) => q.map((v, k) => v + moved[k]);
      const last = p.kind === 'cake' ? 8 : p.kind === 'fountain' ? 8.2 : p.kind === 'candle' ? 9 : p.kind === 'peacock' ? 7 : 4;
      this.body.set([
        ...a, FIREWORKS.indexOf(p.kind), ...b, Number(p.state === 'lit'), ...shift(show.root(p)), show.fuse(p),
        ...shift(show.tip(p)), p.spin - (1 - alpha) * (p.kind === 'spinner' && p.state === 'firing' ? 47 * DT : 0),
        p.state === 'spent' ? 1 : p.state === 'firing' ? 0.75 * Math.min(1, p.age / last) : 0,
        p.state === 'spent' ? Math.max(0, (p.age - 0.45 * CRUMBLES) / (0.55 * CRUMBLES)) : 0,
        p.id * 0.618 % 1, p.kind === 'peacock' ? 0 : p.state === 'firing' && p.kind !== 'spinner' ? p.kind === 'candle' ? 0.5 : 1.6 : p.state === 'spent' ? Math.max(0, 0.8 - p.age) : 0,
      ], BODY_FLOATS * i);
    });
    this.device.queue.writeBuffer(this.bodies, 0, this.body);
  }

  /** The light on the hearth, over the composite and under everything loose. */
  light(pass: GPURenderPassEncoder): void {
    if (!this.lights || !this.groups) return;
    pass.setPipeline(this.pipes.lit);
    pass.setBindGroup(0, this.groups.lit);
    pass.draw(3);
  }

  draw(pass: GPURenderPassEncoder): void {
    if (!this.groups) return;
    if (this.pieces) {
      pass.setPipeline(this.pipes.piece);
      pass.setBindGroup(0, this.groups.piece);
      pass.draw(4, this.pieces);
    }
    if (!this.flying) return;
    const [first, count] = this.span, over = Math.max(0, first + count - MOTES);
    for (const [name, vertices] of [['motes', 2 * LINKS], ['grains', 3 * this.grains]] as const) {
      if (!vertices) continue;
      pass.setPipeline(this.pipes[name]);
      pass.setBindGroup(0, this.groups[name]);
      if (over < count) pass.draw(vertices, count - over, 0, first);
      if (over) pass.draw(vertices, over);
    }
  }
}
