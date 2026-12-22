// A letter in the fire. A sheet of paper hangs from a hand, catches, and burns from edge to edge.

import { BED_SURFACE, SLANT, VIEW_HEIGHT } from './camera';
import type { Grid } from './grid';
import { compile } from './pipelines';
import { type Key, noise } from './rng';
import { touch } from './roast';
import { smooth } from './scene';

/** Squares of the sheet, and the cells that burn in each square, along a side. */
export const COLS = 10;
export const ROWS = 14;
const PER = 4;
export const WIDE = COLS * PER;
export const TALL = ROWS * PER;
/** One side of a square, meters. The sheet is 17 by 24 cm. */
const SIDE = 0.017;
const POINTS = (COLS + 1) * (ROWS + 1);

const ROOM = 295;
const SIGMA = 5.67e-8;
const COALS = 900;
/** Watts per square meter and degree from hot gas to the thin sheet. Most flames in its line of sight burn well behind it. */
const GAS = 22;
/** Kilograms per square meter of fresh paper and of its ash, and joules per kilogram and degree. */
const PAPER = 0.12;
const ASH = 0.007;
const WARMS = 1400;
/** Paper turns to gas at this heat within `seconds`, and much faster when hotter. */
const GASES = { kelvin: 600, seconds: 2, rise: 14_000 };
/** The black sheet it leaves glows away. Air reaches it at a rate that limits the glow, watts per square meter. */
const GLOWS = { kelvin: 850, seconds: 1.8, rise: 9000 };
const CHAR = 170_000;
const AIR = 62_000;
/** Watts per square meter from the paper's own flame to the paper above it. */
const LICK = 45_000;
/** Seconds a letter lies where nothing sets it alight. */
const UNBURNT = 30;
/** A cell with less char than this has fallen to dust. */
export const DUST = 0.3;

/** Where the hand holds the sheet and where the draft carries it once it is loose, meters toward the viewer. */
const HOLD = 0.17;
const DRAWN = 0.04;
/** The hand tosses it onto the wood, meters per second up and toward the back. */
const TOSS = { up: 0.8, back: 1.1 };

const speedUp = ({ kelvin, seconds, rise }: typeof GASES, t: number): number =>
  t < 400 ? 0 : Math.exp(rise * (1 / kelvin - 1 / t)) / seconds;

/** What the letter feels of the hearth. */
export interface Hearth {
  /** The heat of the coals, from 0 to 1. */
  coals(x: number, z: number): number;
  /** The top of the wood or the bed, meters, and the heat of that wood, kelvin. */
  ground(x: number, z: number): { y: number; kelvin?: number };
}

/** Pairs of points a fixed distance apart, and the squares that both lie on. */
interface Link { a: number; b: number; rest: number; cell: number; bend: boolean }

function weave(): Link[] {
  const links: Link[] = [], at = (i: number, j: number) => j * (COLS + 1) + i;
  const tie = (i: number, j: number, di: number, dj: number, bend = false) => {
    if (i + di < 0 || i + di > COLS || j + dj > ROWS) return;
    const x = Math.min(WIDE - 1, Math.round(PER * (i + di / 2))), y = Math.min(TALL - 1, Math.round(PER * (j + dj / 2)));
    links.push({ a: at(i, j), b: at(i + di, j + dj), rest: SIDE * Math.hypot(di, dj), cell: y * WIDE + x, bend });
  };
  for (let j = 0; j <= ROWS; j++) {
    for (let i = 0; i <= COLS; i++) {
      tie(i, j, 1, 0);
      tie(i, j, 0, 1);
      tie(i, j, 1, 1);
      tie(i, j, -1, 1);
      // Paper bends in a wide curve, so points farther apart keep their distance too.
      for (const far of [2, 5]) {
        tie(i, j, far, 0, true);
        tie(i, j, 0, far, true);
      }
    }
  }
  return links;
}
const LINKS = weave();
/** Points between the finger and the thumb. */
const GRIP = [-1, 0, 1].flatMap(i => [COLS / 2 + i, COLS + 1 + COLS / 2 + i]);

export class Letter {
  /** The points of the sheet in the hearth, meters. */
  readonly at = new Float32Array(3 * POINTS);
  private readonly was = new Float32Array(3 * POINTS);
  readonly normal = new Float32Array(3 * POINTS);
  /** How hot the glowing gas at each point is above the room, and how fast it rises. */
  readonly gas = new Float32Array(POINTS);
  readonly kelvin = new Float32Array(WIDE * TALL).fill(ROOM);
  /** What is left of the paper, from 1 to 0, and then of its char. */
  readonly paper = new Float32Array(WIDE * TALL).fill(1);
  readonly char = new Float32Array(WIDE * TALL).fill(1);
  /** Its own flame over each cell. */
  flame = new Float32Array(WIDE * TALL);
  private spare = new Float32Array(WIDE * TALL);
  private readonly grain = new Float32Array(WIDE * TALL);
  held = true;
  /** What each point lies on, kelvin. */
  private readonly under = new Float32Array(POINTS);
  private x: number;
  private y: number;
  private age = 0;
  /** Where it burns in the picture, how wide, and how hard from 0 to 1. */
  readonly blaze = { x: 0, y: 0, reach: 0, power: 0 };
  /** Where glowing char fell to dust in the last step, now and then. */
  dust?: { x: number; y: number };
  private fell = 0;
  /** The share of the sheet that is left. */
  left = 1;

  constructor(readonly goal: { x: number; y: number }, private readonly seed: Key) {
    this.x = goal.x;
    this.y = goal.y;
    for (let j = 0; j <= ROWS; j++) {
      for (let i = 0; i <= COLS; i++) {
        this.at.set([this.x + SIDE * (i - COLS / 2), this.y + SLANT * HOLD - SIDE * j, HOLD], 3 * (j * (COLS + 1) + i));
      }
    }
    this.was.set(this.at);
    // No sheet is the same everywhere, so the edge of the fire runs ragged.
    for (let y = 0; y < TALL; y++) {
      for (let x = 0; x < WIDE; x++) {
        this.grain[y * WIDE + x] = 0.6 * noise(seed, x / 7, y / 7) + 0.4 * noise(seed, 40 + x / 2.3, y / 2.3);
      }
    }
  }

  get gone(): boolean {
    return this.left < 0.004;
  }

  /** Nothing of it has browned yet. */
  get fresh(): boolean {
    return this.held && this.paper.every(p => p > 0.98);
  }

  drop(): void {
    this.held = false;
    this.age = 0;
  }

  /** One solver step. */
  step(hearth: Hearth, dt: number): void {
    this.age += dt;
    this.move(hearth, dt);
    this.tear();
    this.shape();
    this.burn(hearth, dt);
  }

  private move(hearth: Hearth, dt: number): void {
    const { at, was, normal, gas, seed } = this;
    const follow = -Math.expm1(-14 * dt);
    this.x += (this.goal.x - this.x) * follow;
    this.y += (this.goal.y - this.y) * follow;
    const toss = Number(!this.held && this.age <= dt);
    for (let j = 0, p = 0; j <= ROWS; j++) {
      for (let i = 0; i <= COLS; i++, p++) {
        const k = 3 * p, [nx, ny, nz] = [normal[k], normal[k + 1], normal[k + 2]];
        const cell = this.cellAt(i, j), weight = ASH + (PAPER - ASH) * this.paper[cell];
        const v = [0, 1, 2].map(d => (at[k + d] - was[k + d]) / dt);
        const [x, y, z] = [at[k], at[k + 1], at[k + 2]];
        was.set([x, y, z], k);
        // Air streams in low toward the fire and rises with the hot gas.
        const rise = 0.12 + 1.1 * smooth(gas[p] / 700);
        const sway = 0.22 * noise(seed, 3 * x + 9, 3 * y - 1.3 * this.age), swirl = 0.22 * noise(seed, 3 * x - 40, 3 * y - 1.3 * this.age);
        const rx = v[0] - sway, ry = v[1] - rise, rz = v[2] - swirl;
        // The flat side catches the wind, the edge hardly does.
        const across = rx * nx + ry * ny + rz * nz, pull = 0.7 * Math.abs(across) / weight * dt;
        const push = -across * pull / (1 + pull), rub = 0.35 * dt;
        v[0] += push * nx - rub * rx;
        v[1] += push * ny - rub * ry - 9.81 * dt + toss * TOSS.up;
        v[2] += push * nz - rub * rz + (this.held ? 0 : 9 * (DRAWN - z) * dt) - toss * TOSS.back;
        for (let d = 0; d < 3; d++) at[k + d] += Math.max(-3, Math.min(3, v[d])) * dt;
      }
    }
    const floor = new Float32Array(POINTS);
    for (let p = 0; p < POINTS; p++) {
      const { y, kelvin = 0 } = hearth.ground(at[3 * p], at[3 * p + 2]);
      floor[p] = y + 0.004;
      this.under[p] = at[3 * p + 1] > floor[p] + 0.004 ? 0 : kelvin;
    }
    for (let round = 0; round < 10; round++) {
      if (this.held) for (const p of GRIP) at.set([this.x + SIDE * (p % (COLS + 1) - COLS / 2), this.y + SLANT * HOLD - SIDE * Math.floor(p / (COLS + 1)), HOLD], 3 * p);
      for (const { a, b, rest, cell, bend } of LINKS) {
        if (this.char[cell] < DUST) continue;
        const k = 3 * a, m = 3 * b, done = 1 - this.paper[cell];
        const dx = at[m] - at[k], dy = at[m + 1] - at[k + 1], dz = at[m + 2] - at[k + 2];
        // Math.hypot takes several times as long.
        const l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6;
        // Burnt paper shrinks and curls.
        const want = rest * (bend ? 0.99 - 0.3 * done : 1 - 0.1 * done);
        if (bend && l >= want) continue;
        const by = (bend ? 0.25 : 0.5) * (l - want) / l;
        at[k] += by * dx; at[k + 1] += by * dy; at[k + 2] += by * dz;
        at[m] -= by * dx; at[m + 1] -= by * dy; at[m + 2] -= by * dz;
      }
      for (let k = 0; k < at.length; k += 3) {
        if (at[k + 1] >= floor[k / 3]) continue;
        at[k + 1] = floor[k / 3];
        // It lies where it lands.
        at[k] += 0.3 * (this.was[k] - at[k]);
        at[k + 2] += 0.3 * (this.was[k + 2] - at[k + 2]);
      }
    }
  }

  /** Fresh paper holds. A burnt square that comes loose at a corner goes to dust. */
  private tear(): void {
    const { at, char, paper, grain } = this, row = COLS + 1;
    const long = (a: number, b: number) =>
      Math.hypot(at[3 * a] - at[3 * b], at[3 * a + 1] - at[3 * b + 1], at[3 * a + 2] - at[3 * b + 2]) > 1.5 * SIDE;
    for (let j = 0; j < ROWS; j++) {
      for (let i = 0; i < COLS; i++) {
        const p = j * row + i;
        if (paper[(PER * j + PER / 2) * WIDE + PER * i + PER / 2] > 0.5) continue;
        if (!long(p, p + 1) && !long(p, p + row) && !long(p + 1, p + row + 1) && !long(p + row, p + row + 1)) continue;
        // It takes a ragged bite out of what stays.
        for (let y = Math.max(0, PER * j - 2); y < Math.min(TALL, PER * j + PER + 2); y++) {
          for (let x = Math.max(0, PER * i - 2); x < Math.min(WIDE, PER * i + PER + 2); x++) {
            const c = y * WIDE + x, inside = y >= PER * j && y < PER * j + PER && x >= PER * i && x < PER * i + PER;
            char[c] = Math.min(char[c], inside ? 0 : DUST + 0.3 * grain[c]);
          }
        }
      }
    }
  }

  /** The cell a point of the sheet lies on. */
  private cellAt(i: number, j: number): number {
    return Math.min(TALL - 1, PER * j) * WIDE + Math.min(WIDE - 1, PER * i);
  }

  private shape(): void {
    const { at, normal } = this, row = COLS + 1;
    for (let j = 0, p = 0; j <= ROWS; j++) {
      for (let i = 0; i <= COLS; i++, p++) {
        const l = 3 * (i ? p - 1 : p), r = 3 * (i < COLS ? p + 1 : p), t = 3 * (j ? p - row : p), b = 3 * (j < ROWS ? p + row : p);
        const ax = at[r] - at[l], ay = at[r + 1] - at[l + 1], az = at[r + 2] - at[l + 2];
        const bx = at[t] - at[b], by = at[t + 1] - at[b + 1], bz = at[t + 2] - at[b + 2];
        const x = ay * bz - az * by, y = az * bx - ax * bz, z = ax * by - ay * bx, n = Math.hypot(x, y, z) || 1;
        normal.set([x / n, y / n, z / n], 3 * p);
      }
    }
  }

  private burn({ coals }: Hearth, dt: number): void {
    const { at, normal, gas, kelvin, paper, char, grain, spare } = this, row = COLS + 1;
    // What reaches each point of the sheet from the coals, and which way along the sheet is up.
    const warm = new Float32Array(POINTS), du = new Float32Array(POINTS), dv = new Float32Array(POINTS);
    for (let j = 0, p = 0; j <= ROWS; j++) {
      for (let i = 0; i <= COLS; i++, p++) {
        const k = 3 * p, above = Math.max(at[k + 1] - BED_SURFACE, 0.004);
        const facing = 0.35 + 0.65 * Math.abs(normal[k + 1]);
        // Glowing wood that it lies on heats it like a coal.
        warm[p] = 0.8 * SIGMA * this.under[p] ** 4 + coals(at[k], at[k + 2]) * SIGMA * COALS ** 4 * facing * (1 - above / Math.hypot(above, 0.1));
        const l = i ? p - 1 : p, r = i < COLS ? p + 1 : p, t = j ? p - row : p, b = j < ROWS ? p + row : p;
        du[p] = (at[3 * r + 1] - at[3 * l + 1]) / (SIDE * (r - l));
        dv[p] = (at[3 * b + 1] - at[3 * t + 1]) / (SIDE * (b - t) / row);
      }
    }
    let left = 0, bx = 0, by = 0, power = 0;
    // The square around a cell, and the weight of each of its corners there.
    let p = 0, w0 = 0, w1 = 0, w2 = 0, w3 = 0;
    const mix = (f: Float32Array) => w0 * f[p] + w1 * f[p + 1] + w2 * f[p + row] + w3 * f[p + row + 1];
    const along = (k: number) => w0 * at[3 * p + k] + w1 * at[3 * p + 3 + k] + w2 * at[3 * (p + row) + k] + w3 * at[3 * (p + row) + 3 + k];
    const stays = (c: number, inside: boolean) => Number(inside && char[c] >= DUST);
    const { blaze } = this;
    this.dust = undefined;
    for (let y = 0, c = 0; y < TALL; y++) {
      const v = (y + 0.5) / PER, j = Math.floor(v), fv = v - j;
      for (let x = 0; x < WIDE; x++, c++) {
        if (char[c] < DUST) {
          spare[c] = 0;
          continue;
        }
        left++;
        // A loose thread of char does not hold together.
        if (paper[c] < 0.3 && stays(c - 1, x > 0) + stays(c + 1, x < WIDE - 1) + stays(c - WIDE, y > 0) + stays(c + WIDE, y < TALL - 1) < 2) {
          char[c] = 0;
          continue;
        }
        const u = (x + 0.5) / PER, i = Math.floor(u), fu = u - i;
        p = j * row + i;
        [w0, w1, w2, w3] = [(1 - fu) * (1 - fv), fu * (1 - fv), (1 - fu) * fv, fu * fv];
        const t = kelvin[c], fuel = paper[c];
        // Gas that leaves hot paper burns, and that flame licks along the sheet the way it rises.
        const leaves = fuel * speedUp(GASES, t) * (1 + 0.5 * grain[c]);
        const lit = smooth((t - 560) / 90) * Math.min(1, leaves / 0.33);
        const below = this.flameAt(x - 1.5 * mix(du), y - 1.5 * mix(dv));
        const beside = Math.max(this.flameAt(x - 1, y), this.flameAt(x + 1, y), this.flameAt(x, y - 1), this.flameAt(x, y + 1));
        const licks = Math.max(lit, 0.9 * below, 0.55 * beside);
        spare[c] = licks < 0.01 ? 0 : Math.min(1, licks);
        // Bare char glows as long as air reaches it.
        const eats = fuel < 0.25 ? Math.min(char[c] * speedUp(GLOWS, t), AIR * (1 + 0.9 * grain[c]) / CHAR) : 0;
        const mass = WARMS * (ASH + 0.018 * char[c] + (PAPER - ASH - 0.018) * fuel);
        const flux = GAS * Math.max(0, mix(gas) + ROOM - t) + mix(warm) + LICK * spare[c] * (0.35 + 0.65 * fuel) + CHAR * eats
          - 12 * (t - ROOM) - 1.8 * SIGMA * (t * t * t * t - ROOM ** 4);
        kelvin[c] = Math.min(1350, Math.max(ROOM, t + flux / mass * dt));
        paper[c] = fuel - Math.min(fuel, leaves * dt);
        // On dead coals it lies unburnt for a while and then goes the way of spent wood.
        char[c] -= (eats + Number(!this.held && t < 700 && (this.age > UNBURNT || this.left < 0.25)) * (1.2 + grain[c]) / 2) * dt;
        if (lit > 0.02) {
          bx += lit * along(0);
          by += lit * (along(1) - SLANT * along(2));
          power += lit;
        }
        if (char[c] < DUST && t > 780 && ++this.fell % 24 === 0) this.dust = { x: along(0), y: along(1) - SLANT * along(2) };
      }
    }
    [this.flame, this.spare] = [spare, this.flame];
    if (power > 0) Object.assign(blaze, { x: bx / power, y: by / power });
    blaze.power = Math.min(1, power / 160);
    blaze.reach = 0.018 + 0.05 * Math.sqrt(blaze.power);
    // Whatever flew out of the picture is gone too.
    let lowest = Infinity;
    for (let k = 1; k < at.length; k += 3) lowest = Math.min(lowest, at[k]);
    this.left = lowest > VIEW_HEIGHT + 0.1 ? 0 : left / (WIDE * TALL);
    // The hand lets go before the fire reaches it, and of a stub that has gone out.
    if (this.held && (this.left < 0.4 && !power || GRIP.some(p => paper[this.cellAt(p % (COLS + 1), 2)] < 0.97))) this.drop();
  }

  private flameAt(x: number, y: number): number {
    if (x < 0 || y < 0 || x > WIDE - 1 || y > TALL - 1) return 0;
    return this.flame[Math.round(y) * WIDE + Math.round(x)];
  }
}

/** The picture of a letter, made for the size it shows at. */
function write(text: string, pitch: number): HTMLCanvasElement {
  const page = document.createElement('canvas');
  page.width = Math.min(1024, Math.round(SIDE * COLS / pitch));
  page.height = Math.round(page.width * ROWS / COLS);
  const pen = page.getContext('2d')!, edge = 0.1 * page.width, wide = page.width - 2 * edge;
  // The corners beside the grip fold over.
  const top = 0.17 * page.height;
  pen.fillStyle = '#fff';
  pen.fillRect(0, 0, page.width, page.height);
  pen.fillStyle = '#000';
  // The writing is as large as the sheet allows.
  for (let size = 0.13 * page.width; ; size *= 0.93) {
    pen.font = `${size}px "Segoe Print", "Bradley Hand", "Marker Felt", cursive`;
    const lines: string[] = [];
    for (const line of text.split('\n')) {
      let row = '';
      for (const word of line.split(' ')) {
        const longer = row ? row + ' ' + word : word;
        if (row && pen.measureText(longer).width > wide) {
          lines.push(row);
          row = word;
        } else row = longer;
      }
      lines.push(row);
    }
    const tall = 1.3 * size * lines.length;
    if (size > 0.03 * page.width && (tall > page.height - top - edge || lines.some(l => pen.measureText(l).width > wide))) continue;
    lines.forEach((l, i) => pen.fillText(l, edge, top + size * (1 + 1.3 * i), wide));
    return page;
  }
}

/** Rows of gas it feels at a time. */
const FEELS = 12;

/** Draws the letter and feels the gas around it. */
export class Sheet {
  letter?: Letter;
  private readonly points: GPUBuffer;
  private readonly read: GPUBuffer;
  private readonly cells: GPUTexture;
  private ink?: GPUTexture;
  private pipe?: GPURenderPipeline;
  private group?: GPUBindGroup;
  private readonly data = new Float32Array(5 * POINTS + COLS * ROWS);
  private readonly bytes = new Uint8Array(4 * WIDE * TALL);
  private asked?: { left: number; count: number; rows: number[]; cell: number };
  private reading = false;

  constructor(private readonly device: GPUDevice, format: GPUTextureFormat, blend: GPUBlendState, code: string) {
    this.points = device.createBuffer({ size: this.data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.read = device.createBuffer({ size: 4 * 128 * FEELS, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    this.cells = device.createTexture({ size: [WIDE, TALL], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    const module = device.createShaderModule({ code });
    void compile(device, {
      letter: {
        layout: 'auto',
        vertex: { module, entryPoint: 'letter_vs' },
        fragment: { module, entryPoint: 'letter_fs', targets: [{ format, blend }] },
        primitive: { topology: 'triangle-strip' },
      } satisfies GPURenderPipelineDescriptor,
    }).then(({ letter }) => { this.pipe = letter; }, console.error);
  }

  /** Lays out what the letter says, for pixels this large in meters. */
  write(text: string, pitch: number): void {
    const page = write(text, pitch);
    this.ink?.destroy();
    this.ink = this.device.createTexture({
      size: [page.width, page.height], format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.device.queue.copyExternalImageToTexture({ source: page }, { texture: this.ink }, [page.width, page.height]);
    this.forget();
  }

  /** Takes the letter away, and its words with it. */
  clear(): void {
    this.letter = undefined;
    this.ink?.destroy();
    this.ink = undefined;
    this.forget();
  }

  /** The textures it reads were made again. */
  forget(): void {
    this.group = undefined;
  }

  draw(pass: GPURenderPassEncoder, entries: () => GPUBindGroupEntry[]): void {
    const { letter, pipe, data, bytes, device } = this;
    if (!letter || !pipe) return;
    const { at, normal } = letter, row = COLS + 1;
    for (let p = 0; p < POINTS; p++) {
      data.set([at[3 * p], at[3 * p + 1] - SLANT * at[3 * p + 2], normal[3 * p], normal[3 * p + 1], normal[3 * p + 2]], 5 * p);
    }
    const near = (s: number) => {
      const p = Math.floor(s / COLS) * row + s % COLS;
      return at[3 * p + 2] + at[3 * p + 5] + at[3 * (p + row) + 2] + at[3 * (p + row) + 5];
    };
    data.set(Array.from({ length: COLS * ROWS }, (_, s) => s).sort((a, b) => near(a) - near(b)), 5 * POINTS);
    for (let c = 0; c < WIDE * TALL; c++) {
      bytes[4 * c] = 255 * letter.paper[c];
      bytes[4 * c + 1] = 255 * letter.char[c];
      bytes[4 * c + 2] = Math.min(255, Math.max(0, (letter.kelvin[c] - 600) / 800 * 255));
      bytes[4 * c + 3] = 255 * letter.flame[c];
    }
    device.queue.writeBuffer(this.points, 0, data);
    device.queue.writeTexture({ texture: this.cells }, bytes, { bytesPerRow: 4 * WIDE }, [WIDE, TALL]);
    this.group ??= device.createBindGroup({
      layout: pipe.getBindGroupLayout(0),
      entries: [...entries(), { binding: 20, resource: { buffer: this.points } },
        { binding: 21, resource: this.cells.createView() }, { binding: 22, resource: this.ink!.createView() }],
    });
    pass.setPipeline(pipe);
    pass.setBindGroup(0, this.group);
    pass.draw(4, COLS * ROWS);
  }

  /** Asks how hot the gas around it is. The answer comes a step or two later. */
  feel(encoder: GPUCommandEncoder, { nx, ny, h, at, buffer }: Grid): void {
    const { letter } = this;
    if (!letter || this.reading) return;
    let left = Infinity, right = -Infinity, low = Infinity, high = -Infinity;
    for (let k = 0; k < letter.at.length; k += 3) {
      const x = letter.at[k], y = letter.at[k + 1] - SLANT * letter.at[k + 2];
      left = Math.min(left, x); right = Math.max(right, x);
      low = Math.min(low, y); high = Math.max(high, y);
    }
    const inside = (v: number, n: number) => Math.min(n - 1, Math.max(0, Math.floor(v)));
    const i = inside(left / h + nx / 2, nx), count = Math.min(128, inside(right / h + nx / 2, nx) - i + 1);
    const rows = Array.from({ length: FEELS }, (_, r) => inside((low + (high - low) * (r + 0.5) / FEELS) / h, ny));
    rows.forEach((j, r) => encoder.copyBufferToBuffer(buffer, 4 * (at.heat + j * nx + i), this.read, 512 * r, 4 * count));
    this.asked = { left: (i - nx / 2) * h, count, rows, cell: h };
  }

  /** Call after the step that felt it is on its way. */
  felt(): void {
    const { letter, asked } = this;
    if (!letter || !asked) return;
    this.asked = undefined;
    this.reading = true;
    this.read.mapAsync(GPUMapMode.READ).then(() => {
      const heat = new Float32Array(this.read.getMappedRange()), { left, count, rows, cell } = asked;
      for (let p = 0; p < POINTS; p++) {
        const y = (letter.at[3 * p + 1] - SLANT * letter.at[3 * p + 2]) / cell;
        const i = Math.min(count - 1, Math.max(0, Math.floor((letter.at[3 * p] - left) / cell)));
        let r = 0;
        while (r < FEELS - 1 && rows[r] < y) r++;
        letter.gas[p] = touch(heat[128 * r + i]);
      }
      this.read.unmap();
      this.reading = false;
    }, () => {});
  }
}
