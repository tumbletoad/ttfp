import { BED_SURFACE, FLOOR, SLANT, VIEW_HEIGHT } from './camera';
import type { Fire } from './fire';

const AMBIENT = 300;
const COAL_SPREAD = 0.08;
const BED_MIDDLE = FLOOR + 0.015;
const FIRE_EDGE = 0.08;
const BED_SEEN = BED_SURFACE + SLANT * 0.2;

export interface Reading { label: string; kelvin?: number; note: string }

// One map covers both surface texels, the gas peak and two short rows of ember heat.
export interface Taken {
  aim: number; gen: number; size: number; gx: number; nx: number;
  cell: number; reach: number; wood: Float32Array;
  rows?: { from: number; count: number; j: number; fy: number };
}

export function half(bits: number): number {
  const e = (bits >> 10) & 31, m = bits & 1023, s = bits & 0x8000 ? -1 : 1;
  return e === 31 ? (m ? NaN : s * Infinity) : s * (e ? 1 + m / 1024 : m / 1024) * 2 ** ((e || 1) - 15);
}

// Keep the owner bits and the blend along the grain in step with composite.wgsl.
export function material(bytes: ArrayBuffer, t: Taken): Reading {
  const bits = new Uint16Array(bytes, 0, 4), c = Array.from(bits, half);
  if (c[1] < 0) {
    const owner = c[1] > -1 ? (bits[1] - 0x8400) >> 5 : Math.floor(-c[1] - 1);
    const front = new Uint8Array(bytes)[10] / 255;
    const u = Math.min(Math.max(3 * front - 0.5, 0), 2), i = Math.min(Math.floor(u), 1), k = 4 * (1 + 3 * owner + i);
    const a = t.wood[k], b = t.wood[k + 4];
    if (!(a > 0 && b > 0)) return { label: 'Log', note: 'edge' };
    return { label: 'Log', kelvin: a + (b - a) * (u - i), note: 'wood model' };
  }
  const r = t.rows;
  if (!r || !(c[0] >= -2 && c[0] <= -1)) return { label: 'Surface', note: 'no temperature here' };
  const ax = Math.min(Math.max(t.gx + (-c[0] - 1.5) * COAL_SPREAD / t.cell - 0.5, 0), t.nx - 1.001), i = Math.floor(ax);
  // At the edges the bed relaxes to an artificial glow floor of 750 K.
  const lit = (t.reach - (Math.abs(i + 1 - t.nx / 2) + 0.5) * t.cell) / FIRE_EDGE;
  if (lit < 1) return { label: 'Embers', note: lit <= 0 ? 'not burning here' : 'fire edge' };
  const f = new Float32Array(bytes, 16, 2 * r.count), at = (row: number, n: number) => f[row * r.count + n - r.from];
  const row = (k: number) => at(k, i) + (at(k, i + 1) - at(k, i)) * (ax - i);
  const offset = c[3] - Math.floor((c[3] + 640) / 1024) * 1024;
  return { label: 'Embers', kelvin: Math.max(row(0) + (row(1) - row(0)) * r.fy + offset, 0), note: 'estimated' };
}

export function gas(rise: number, previous?: number): Reading {
  const instant = AMBIENT + rise;
  const kelvin = previous === undefined ? instant : previous + 0.25 * (instant - previous);
  return { label: 'Peak gas', kelvin, note: 'along the view' };
}

export function format(r: Reading, unit: 'C' | 'F'): string {
  if (r.kelvin === undefined || !Number.isFinite(r.kelvin)) return '—';
  const d = unit === 'C' ? r.kelvin - 273.15 : r.kelvin * 1.8 - 459.67;
  return `≈ ${Math.round(d / 10) * 10} °${unit}`;
}

export class Thermometer {
  on = false;
  pinned = false;
  unit: 'C' | 'F' = 'C';
  u = 0.5;
  v = 0.65;
  private aimed = 0;
  private gen = 0;
  private due = 0;
  private busy = false;
  private buffer?: GPUBuffer;
  private taken?: Taken;
  private shown?: [Reading, Reading];
  private say?: string;
  private sample = -1;
  private readonly cells: NodeListOf<HTMLElement>;

  constructor(private readonly device: GPUDevice, private readonly root: HTMLElement, private readonly live: HTMLElement) {
    this.cells = root.querySelectorAll('[data-cell]');
    root.querySelector('[data-pin]')!.addEventListener('click', () => this.pin());
    root.querySelector('[data-unit]')!.addEventListener('click', () => this.switchUnit());
    root.querySelector('[data-close]')!.addEventListener('click', () => this.toggle(false));
  }

  toggle(on = !this.on): void {
    if (on === this.on) return;
    this.on = on;
    this.root.hidden = !on;
    this.pin(false);
    this.say = undefined;
    this.reset();
    if (on) this.aim(this.u, this.v, true);
    if (!on && !this.busy) this.buffer?.destroy();
    if (!on) this.buffer = undefined;
    this.tell(on ? 'Thermometer on.' : 'Thermometer off.');
  }

  aim(u: number, v: number, force = false): void {
    if (this.pinned && !force) return;
    u = Math.min(Math.max(u, 0), 1);
    v = Math.min(Math.max(v, 0), 1);
    if (u !== this.u || v !== this.v) this.aimed++;
    this.u = u;
    this.v = v;
    this.root.style.setProperty('--u', String(this.u));
    this.root.style.setProperty('--v', String(this.v));
  }

  // While sweeping, show each read as it arrives. Once aimed, reject anything older.
  settle(): void {
    if (this.sample === this.aimed) return;
    this.sample = this.aimed;
    this.shown = undefined;
    this.paint();
    this.say ??= '';
  }

  pin(pinned = !this.pinned): void {
    if (pinned) this.settle();
    if (pinned === this.pinned) return;
    this.pinned = pinned;
    this.root.classList.toggle('pinned', pinned);
    this.root.querySelector('[data-pin]')?.setAttribute('aria-pressed', String(pinned));
    if (pinned) this.say = 'Pinned. ';
    else {
      this.say = undefined;
      if (this.on) this.tell('Unpinned.');
    }
  }

  nudge(du: number, dv: number, repeat = false): void {
    this.aim(this.u + du, this.v + dv, true);
    if (repeat) this.say ??= '';
    else this.settle();
  }

  switchUnit(): void {
    this.unit = this.unit === 'C' ? 'F' : 'C';
    this.paint();
    if (this.shown && this.sample === this.aimed) this.tell(this.words());
    else this.say ??= '';
  }

  reset(): void {
    this.gen++;
    this.shown = undefined;
    if (this.on) this.paint();
    this.taken = undefined;
  }

  encode(encoder: GPUCommandEncoder, fire: Fire): void {
    if (!this.on || this.busy) return;
    const now = performance.now();
    if (now < this.due) return;
    this.due = now + 250;
    const p = fire.probe(), w = p.c.width, h = p.c.height, { nx, ny, h: cell } = p.grid;
    const px = Math.min(Math.floor(this.u * w), w - 1), py = Math.min(Math.floor(this.v * h), h - 1);
    const pitch = VIEW_HEIGHT / h, y = (h - py - 0.5) * pitch;
    const gx = (px + 0.5 - w / 2) * pitch / cell + nx / 2;
    const i = Math.min(Math.max(Math.floor(gx), 0), nx - 1), j = Math.min(Math.floor(y / cell), ny - 1);
    let rows: Taken['rows'];
    if (y <= BED_SEEN) {
      const x = (v: number) => Math.floor(Math.min(Math.max(v, 0), nx - 1.001));
      const a = BED_MIDDLE / cell - 0.5;
      const from = x(gx - 0.5 - COAL_SPREAD / 2 / cell);
      rows = { from, count: x(gx - 0.5 + COAL_SPREAD / 2 / cell) + 2 - from, j: Math.floor(a), fy: a - Math.floor(a) };
    }
    const size = 16 + 8 * (rows?.count ?? 0);
    if (!this.buffer || this.buffer.size < size) {
      this.buffer?.destroy();
      this.buffer = this.device.createBuffer({ size: Math.max(size, 512), usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    }
    const buffer = this.buffer;
    encoder.copyTextureToBuffer({ texture: p.c, origin: [px, py] }, { buffer }, [1, 1]);
    encoder.copyTextureToBuffer({ texture: p.b, origin: [px, py] }, { buffer, offset: 8 }, [1, 1]);
    encoder.copyBufferToBuffer(p.grid.buffer, 4 * (p.grid.at.heat + j * nx + i), buffer, 12, 4);
    if (rows) for (let k = 0; k < 2; k++) {
      encoder.copyBufferToBuffer(p.therm, 4 * ((rows.j + k) * nx + rows.from), buffer, 16 + 4 * k * rows.count, 4 * rows.count);
    }
    this.taken = { aim: this.aimed, gen: this.gen, size, gx, nx, cell, reach: p.reach, wood: p.wood.slice(), rows };
  }

  submitted(): void {
    const t = this.taken, b = this.buffer;
    this.taken = undefined;
    if (!t || !b) return;
    this.busy = true;
    b.mapAsync(GPUMapMode.READ, 0, t.size).then(() => {
      const bytes = b.getMappedRange(0, t.size).slice(0);
      b.unmap();
      if (t.gen !== this.gen || t.aim < this.sample) return;
      const last = this.sample === t.aim ? this.shown?.[1].kelvin : undefined;
      this.sample = t.aim;
      const peak = t.gx < 0 || t.gx >= t.nx
        ? { label: 'Peak gas', note: 'outside the fire' }
        : gas(new Float32Array(bytes, 12, 1)[0], last);
      this.shown = [material(bytes, t), peak];
      this.paint();
      if (t.aim === this.aimed && this.say !== undefined) {
        this.tell(this.say + this.words());
        this.say = undefined;
      }
    }, () => { if (t.gen === this.gen) this.reset(); }).finally(() => {
      this.busy = false;
      if (b !== this.buffer) b.destroy();
    });
  }

  private words(): string {
    return this.shown ? this.shown.map(r => `${r.label} ${r.kelvin === undefined ? r.note : format(r, this.unit)}`).join(', ') + '.' : '';
  }

  private tell(text: string): void {
    this.live.textContent = text;
  }

  private paint(): void {
    const [m, g] = this.shown ?? [{ label: 'Surface', note: '' }, { label: 'Peak gas', note: '' }];
    [m.label, format(m, this.unit), g.label, format(g, this.unit)]
      .forEach((text, k) => { this.cells[k].textContent = text; });
    const other = this.unit === 'C' ? 'F' : 'C', unit = this.root.querySelector('[data-unit]')!;
    unit.textContent = `°${other}`;
    unit.setAttribute('aria-label', `Show in °${other}`);
  }
}
