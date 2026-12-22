// A marshmallow on a stick. It browns over the coals and catches fire in the flames.

import { BED_TOP, SLANT } from './camera';
import type { Grid } from './grid';
import { compile } from './pipelines';
import { smooth } from './scene';

/** Patches of skin around the stick, each with a heat and a color of its own. */
export const SIDES = 16;
const ROOM = 295;
const SIGMA = 5.67e-8;
/** Joules that warm a square meter of the thin skin by one degree. */
const SKIN = 1500;
/** Watts per square meter and degree from moving gas to the skin, and from the skin to the soft middle. */
const GAS = 60;
const MIDDLE = 25;
/** Gas glows between these, kelvin above the room, and at the upper one it heats like a flame of FLAME. */
const GLOWS = [550, 1150];
const FLAME = 1200;
/** A bed of coals under its first ash, kelvin. */
const COALS = 900;
/** Half the depth of the bed, and how far in front of its middle the marshmallow hangs, meters. */
const BED = 0.1;
const REACH = 0.17;
/** Sugar browns within `seconds` at this heat and chars at a higher one, both much faster when hotter still. */
const BROWN = { kelvin: 450, seconds: 9, rise: 4000 };
const CHAR = { kelvin: 590, seconds: 14, rise: 14_000 };
const CATCHES = 555;
/** The middle turns soft. */
const MELTS = 314;
/** How long the sugar burns, and the wind of a swing that puts it out, meters per second. */
const SUGAR = 9;
const SWING = 0.9;
/** One slow turn of the stick, seconds. */
const TURN = 7;

type Vec = [number, number, number];
// Below 350 K sugar only gets warm.
const rate = ({ kelvin, seconds, rise }: typeof BROWN, t: number): number => t < 350 ? 0 : Math.exp(rise * (1 / kelvin - 1 / t)) / seconds;

/** How hot the gas in a line of sight feels, kelvin above the room. Only what glows is a flame. */
export const touch = (heat: number): number => FLAME * smooth((heat - GLOWS[0]) / (GLOWS[1] - GLOWS[0]));

/** Something held over the coals to eat. */
export interface Treat {
  /** Where the hand wants its middle, and where that shows, in meters of the picture. */
  readonly goal: { x: number; y: number };
  readonly x: number;
  readonly y: number;
  /** The width that feels the gas below it, meters, and how much hotter than the room that gas is, kelvin. */
  readonly wide: number;
  gas: number;
  readonly burning: boolean;
  readonly eaten: boolean;
  /** One solver step over coals of this heat, from 0 to 1. */
  step(coals: number, dt: number): void;
  /** Whether a press here lands on it. */
  under(x: number, y: number): boolean;
  /** What it is like to eat, or nothing if that press only blew it out. */
  eat(at?: { x: number; y: number }): string | undefined;
  pack(data: Float32Array): void;
}

export class Marshmallow implements Treat {
  /** Where its middle shows and how fast it moves, in meters of the picture. */
  x: number;
  y = -0.1;
  private vx = 0;
  private vy = 0;
  readonly kelvin = new Float32Array(SIDES).fill(ROOM);
  /** How far each side has browned. 1 is golden, 2 is dark and 3 is charcoal. */
  readonly toast = new Float32Array(SIDES);
  /** How warm the middle is, kelvin. */
  middle = ROOM;
  turn = 0;
  burning = false;
  private sugar = SUGAR;
  private fanned = 0;
  readonly wide = 0.045;
  gas = 0;
  eaten = false;

  constructor(readonly goal: { x: number; y: number }) {
    this.x = goal.x;
  }

  /** The stick from the marshmallow to the hand, and two directions across it, with z toward the viewer. */
  frame(): { hand: [number, number]; axis: Vec; across: Vec; other: Vec } {
    const hand: [number, number] = [this.x + 0.32, -0.12];
    const l = Math.hypot(0.32, this.y + 0.12, 0.2), a: Vec = [0.32 / l, -(this.y + 0.12) / l, 0.2 / l];
    const m = Math.hypot(a[0], a[2]), u: Vec = [-a[2] / m, 0, a[0] / m];
    return { hand, axis: a, across: u, other: [-u[2] * a[1], u[2] * a[0] - u[0] * a[2], u[0] * a[1]] };
  }

  /** One solver step over coals of this heat, from 0 to 1. */
  step(coals: number, dt: number): void {
    // The hand moves it like a light weight on a springy stick.
    this.vx += ((this.goal.x - this.x) * 120 - this.vx * 20) * dt;
    this.vy += ((this.goal.y - this.y) * 120 - this.vy * 20) * dt;
    this.x += this.vx * dt;
    this.y += this.vy * dt;
    this.turn = (this.turn + 2 * Math.PI * dt / TURN) % (2 * Math.PI);
    if (this.burning) {
      this.sugar -= dt;
      this.fanned = Math.max(0, this.fanned + (Math.hypot(this.vx, this.vy) > SWING ? dt : -dt));
      if (this.sugar <= 0 || this.fanned > 0.12) this.blow();
    }
    const { across, other } = this.frame();
    const air = this.burning ? ROOM + Math.max(this.gas, FLAME) : ROOM + this.gas;
    // The share of its view that a strip of coals fills, from this far above it.
    const above = Math.max(this.y + SLANT * REACH - BED_TOP, 0.03);
    const glow = coals * SIGMA * COALS ** 4 * BED / Math.hypot(above, BED);
    let inward = 0;
    for (let i = 0; i < SIDES; i++) {
      const at = this.turn + 2 * Math.PI * i / SIDES, c = Math.cos(at), s = Math.sin(at);
      // The heat comes from the coals below and the fire behind.
      const facing = Math.max(0, -0.8 * s * other[1] - 0.6 * (c * across[2] + s * other[2]));
      const t = this.kelvin[i], sinks = MIDDLE * (t - this.middle);
      inward += sinks / SIDES;
      const flux = GAS * (this.burning ? 1 : 0.2 + 0.8 * facing) * (air - t) + facing * glow - SIGMA * (t ** 4 - ROOM ** 4) - sinks;
      this.kelvin[i] = t + flux / SKIN * dt;
      // Browning alone ends at dark. Only charring goes on to charcoal.
      this.toast[i] = Math.min(3, this.toast[i] + dt * (rate(BROWN, t) * Math.max(0, 2 - this.toast[i]) + rate(CHAR, t)));
      if (t > CATCHES && this.sugar > 0) this.burning = true;
    }
    this.middle += inward / 2500 * dt;
  }

  /** Puts the flame out. */
  blow(): void {
    this.burning = false;
    this.fanned = 0;
    for (let i = 0; i < SIDES; i++) this.kelvin[i] = Math.min(this.kelvin[i], 480);
  }

  under(x: number, y: number): boolean {
    return Math.hypot(x - this.x, y - this.y) < 0.05;
  }

  /** One on fire is blown out first. */
  eat(): string | undefined {
    if (this.burning) return void this.blow();
    this.eaten = true;
    return this.taste;
  }

  pack(data: Float32Array): void {
    const { hand, axis, across, other } = this.frame(), soft = Math.min(Math.max((this.middle - 302) / 30, 0), 1);
    data.set([this.x, this.y, ...hand, ...axis, Number(this.burning), ...across, this.turn, ...other, soft, ...this.toast]);
  }

  /** What it is like to eat now. */
  get taste(): string {
    const mean = this.toast.reduce((a, b) => a + b) / SIDES, most = Math.max(...this.toast), least = Math.min(...this.toast);
    if (mean > 2.2) return 'Charcoal.';
    if (most > 2.2) return 'Burnt on one side.';
    if (mean > 1.6) return 'Dark and crisp.';
    if (mean > 0.55) return least < 0.4 * most ? 'Golden on one side.' : this.middle < MELTS ? 'Golden, but firm inside.' : 'Golden brown. Perfect.';
    if (this.middle > MELTS) return 'Pale and melting.';
    return mean > 0.12 ? 'Lightly toasted.' : 'Still cold.';
  }
}

/** Draws a treat and feels the gas around it. */
export class Roaster {
  held?: Treat;
  private readonly data = new Float32Array(64);
  private readonly uniform: GPUBuffer;
  private readonly read: GPUBuffer;
  private pipe?: GPURenderPipeline;
  private group?: GPUBindGroup;
  private reading = false;
  private cells = 0;

  constructor(private readonly device: GPUDevice, format: GPUTextureFormat, blend: GPUBlendState, code: string) {
    this.uniform = device.createBuffer({ size: this.data.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.read = device.createBuffer({ size: 256, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const module = device.createShaderModule({ code });
    void compile(device, {
      roast: {
        layout: 'auto',
        vertex: { module, entryPoint: 'roast_vs' },
        fragment: { module, entryPoint: 'roast_fs', targets: [{ format, blend }] },
        primitive: { topology: 'triangle-strip' },
      } satisfies GPURenderPipelineDescriptor,
    }).then(({ roast }) => { this.pipe = roast; }, console.error);
  }

  /** The textures it reads were made again. */
  forget(): void {
    this.group = undefined;
  }

  draw(pass: GPURenderPassEncoder, entries: () => GPUBindGroupEntry[]): void {
    const m = this.held;
    if (!m || !this.pipe) return;
    m.pack(this.data);
    this.device.queue.writeBuffer(this.uniform, 0, this.data);
    this.group ??= this.device.createBindGroup({
      layout: this.pipe.getBindGroupLayout(0),
      entries: [...entries(), { binding: 20, resource: { buffer: this.uniform } }],
    });
    pass.setPipeline(this.pipe);
    pass.setBindGroup(0, this.group);
    pass.draw(4, 2);
  }

  /** Asks how hot the gas is just below it. The answer comes a step or two later. */
  feel(encoder: GPUCommandEncoder, grid: Grid): void {
    const m = this.held;
    if (!m || this.reading) return;
    const count = Math.min(64, Math.max(1, Math.round(m.wide / grid.h)));
    const i = Math.round(m.x / grid.h + (grid.nx - count) / 2), j = Math.floor((m.y - 0.02) / grid.h);
    if (i < 0 || i + count > grid.nx || j < 0 || j >= grid.ny) {
      m.gas = 0;
      return;
    }
    encoder.copyBufferToBuffer(grid.buffer, 4 * (grid.at.heat + j * grid.nx + i), this.read, 0, 4 * count);
    this.cells = count;
  }

  /** Call after the step that felt it is on its way. */
  felt(): void {
    const { held, cells } = this;
    if (!held || !cells) return;
    this.cells = 0;
    this.reading = true;
    this.read.mapAsync(GPUMapMode.READ, 0, 4 * cells).then(() => {
      // The grid keeps the hottest gas on each line of sight. What glows is a flame around it.
      // The rest is warm air somewhere behind it.
      held.gas = new Float32Array(this.read.getMappedRange(0, 4 * cells)).reduce((sum, t) => sum + touch(t), 0) / cells;
      this.read.unmap();
      this.reading = false;
    }, () => {});
  }
}
