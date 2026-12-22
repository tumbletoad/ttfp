import { BED_SURFACE, FLOOR, SLANT, VIEW_HEIGHT } from './camera';
import type { Fire } from './fire';

const AMBIENT = 300;
const COAL_SPREAD = 0.08;
const BED_MIDDLE = FLOOR + 0.015;
const BED_SEEN = BED_SURFACE + SLANT * 0.2;

export interface Reading { label: string; kelvin?: number; note: string }

// One map covers the surface, gas peak, two short rows of ember heat and any spent wood.
export interface Taken {
  aim: number; gen: number; size: number; gx: number; nx: number;
  cell: number; wood: Float32Array; conditions: string[];
  wind?: number;
  spent?: { slot: number; state: Float32Array }[];
  rows?: { from: number; count: number; j: number; fy: number };
}

export function half(bits: number): number {
  const e = (bits >> 10) & 31, m = bits & 1023, s = bits & 0x8000 ? -1 : 1;
  return e === 31 ? (m ? NaN : s * Infinity) : s * (e ? 1 + m / 1024 : m / 1024) * 2 ** ((e || 1) - 15);
}

// Keep the owner bits and the blend along the grain in step with composite.wgsl.
function owner(bits: number): number {
  const y = half(bits);
  return y >= 0 ? -1 : y > -1 ? (bits - 0x8400) >> 5 : Math.floor(-y - 1);
}

function log(wood: Float32Array, start: number, front: number, conditions?: string[]): Reading {
  const label = conditions ? 'Log' : 'Spent log';
  const u = Math.min(Math.max(3 * (front / 255) - 0.5, 0), 2), i = Math.min(Math.floor(u), 1), k = start + 4 * i;
  const a = wood[k], b = wood[k + 4];
  if (!(a > 0 && b > 0)) return { label, note: 'Log edge' };
  const kelvin = a + (b - a) * (u - i);
  if (!conditions) return { label, kelvin, note: 'Last wood temperature' };
  // Temperature varies smoothly. Fuel and moisture belong to the third under the tip.
  const section = start / 4 + Math.round(u);
  const left = Math.round(100 * (1 - wood[4 * section + 3]));
  return { label, kelvin, note: `Fuel ${left || '<1'}% · ${conditions[section]}` };
}

export function material(bytes: ArrayBuffer, t: Taken): Reading {
  const bits = new Uint16Array(bytes), pixel = new Uint8Array(bytes);
  // Last drawn first. Match remnant() at holes in the copy and within one depth code.
  if (t.spent) for (let i = t.spent.length - 1, at = t.size - 4; i >= 0; i--) {
    at -= 16;
    const f = t.spent[i];
    if (pixel[t.size - 1] > pixel[at + 3] + 1 || owner(bits[at / 2 + 5]) !== f.slot) continue;
    return log(f.state, 0, pixel[at + 6]);
  }
  const slot = owner(bits[1]);
  if (slot >= 0) return log(t.wood, 4 * (1 + 3 * slot), pixel[10], t.conditions);
  const c = Array.from(bits.subarray(0, 4), half);
  const r = t.rows;
  if (!r || !(c[0] >= -2 && c[0] <= -1)) return { label: 'Surface', note: 'No surface reading' };
  const ax = Math.min(Math.max(t.gx + (-c[0] - 1.5) * COAL_SPREAD / t.cell - 0.5, 0), t.nx - 1.001), i = Math.floor(ax);
  const f = new Float32Array(bytes, 16, 2 * r.count), at = (row: number, n: number) => f[row * r.count + n - r.from];
  const row = (k: number) => at(k, i) + (at(k, i + 1) - at(k, i)) * (ax - i);
  const offset = c[3] - Math.floor((c[3] + 640) / 1024) * 1024;
  const temp = row(0) + (row(1) - row(0)) * r.fy;
  const kelvin = temp + offset * Math.min(1, Math.max(0, (temp - AMBIENT) / 800));
  return { label: 'Embers', kelvin, note: 'Estimated coal heat' };
}

export function gas(rise: number, previous?: number): Reading {
  const instant = AMBIENT + rise;
  const kelvin = previous === undefined ? instant : previous + 0.25 * (instant - previous);
  return { label: 'Peak gas', kelvin, note: 'along the view' };
}

export function airflow(x: number, y: number): string {
  const speed = Math.hypot(x, y);
  if (!Number.isFinite(speed)) return 'Air —';
  if (speed < 0.05) return 'Air still';
  const directions = ['right', 'up right', 'up', 'up left', 'left', 'down left', 'down', 'down right'];
  const toward = directions[(8 + Math.round(4 * Math.atan2(y, x) / Math.PI)) % 8];
  return `Air ${speed.toFixed(1)} m/s ${toward}`;
}

function degrees(kelvin: number, unit: 'C' | 'F'): string {
  const d = unit === 'C' ? kelvin - 273.15 : kelvin * 1.8 - 459.67;
  return `${Math.round(d / 10) * 10} °${unit}`;
}

export function format(r: Reading, unit: 'C' | 'F'): string {
  return r.kelvin === undefined || !Number.isFinite(r.kelvin) ? '—' : '≈ ' + degrees(r.kelvin, unit);
}

export class Thermometer {
  on = false;
  mapped = false;
  flow = false;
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
  private wind = '';
  private say?: string;
  private sample = -1;
  private readonly cells: NodeListOf<HTMLElement>;

  constructor(private readonly device: GPUDevice, private readonly root: HTMLElement, private readonly live: HTMLElement) {
    this.cells = root.querySelectorAll('[data-cell]');
    root.querySelector('[data-pin]')!.addEventListener('click', () => this.pin());
    root.querySelector('[data-unit]')!.addEventListener('click', () => this.switchUnit());
    root.querySelector('[data-map]')!.addEventListener('click', () => this.map());
    root.querySelector('[data-flow]')!.addEventListener('click', () => this.air());
    root.querySelector('[data-close]')!.addEventListener('click', () => this.toggle(false));
  }

  toggle(on = !this.on): void {
    if (on === this.on) return;
    this.on = on;
    this.root.hidden = !on;
    if (!on && this.flow) this.air(false);
    if (!on && this.mapped) {
      this.mapped = false;
      this.scale();
    }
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
    if (this.mapped) this.scale();
    this.paint();
    if (this.shown && this.sample === this.aimed) this.tell(this.words());
    else this.say ??= '';
  }

  map(): void {
    if (!this.on) return;
    this.mapped = !this.mapped;
    this.scale();
    this.reset();
    this.tell(this.mapped ? 'Heat map on. Wood and coals in front of peak gas.' : 'Heat map off.');
  }

  air(on = !this.flow): void {
    if (!this.on && on) return;
    this.flow = on;
    this.root.querySelector('[data-flow]')!.setAttribute('aria-pressed', String(on));
    this.root.querySelector<HTMLElement>('[data-wind]')!.hidden = !on;
    this.reset();
    this.tell(on ? 'Airflow on. Longer arrows show faster air.' : 'Airflow off.');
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
    // Divide last, as in heat_map. A pixel center can be exactly on a gas cell edge.
    const gx = ((2 * px + 1 - w) * ny + nx * h) / (2 * h);
    const i = Math.min(Math.max(Math.floor(gx), 0), nx - 1), j = Math.floor((2 * (h - py) - 1) * ny / (2 * h));
    let rows: Taken['rows'];
    if (y <= BED_SEEN) {
      const x = (v: number) => Math.floor(Math.min(Math.max(v, 0), nx - 1.001));
      const a = BED_MIDDLE / cell - 0.5;
      const from = x(gx - 0.5 - COAL_SPREAD / 2 / cell);
      rows = { from, count: x(gx - 0.5 + COAL_SPREAD / 2 / cell) + 2 - from, j: Math.floor(a), fy: a - Math.floor(a) };
    }
    // The map sees straight through the last image of a retired log.
    const spent = this.mapped ? [] : p.spent(px, py), afterBed = 16 + 8 * (rows?.count ?? 0);
    const wind = this.flow ? afterBed : undefined, base = afterBed + (this.flow ? 8 : 0);
    const size = base + (spent.length ? 16 * spent.length + 4 : 0);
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
    if (wind !== undefined) {
      encoder.copyBufferToBuffer(p.grid.buffer, 4 * (p.grid.at.mu + j * nx + i), buffer, wind, 4);
      encoder.copyBufferToBuffer(p.grid.buffer, 4 * (p.grid.at.mv + j * nx + i), buffer, wind + 4, 4);
    }
    // Append each saved A/B/C pixel (4/4/8 bytes), then live A for the depth test.
    spent.forEach(({ rect, textures }, i) => {
      const origin = [px - rect[0], py - rect[1]];
      textures.forEach((texture, j) => encoder.copyTextureToBuffer({ texture, origin }, { buffer, offset: base + 16 * i + 4 * j }, [1, 1]));
    });
    if (spent.length) encoder.copyTextureToBuffer({ texture: p.a, origin: [px, py] }, { buffer, offset: size - 4 }, [1, 1]);
    this.taken = { aim: this.aimed, gen: this.gen, size, gx, nx, cell, wood: p.wood.slice(), conditions: p.conditions, rows, wind, spent };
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
        ? { label: 'Peak gas', note: 'Peak gas outside the fire' }
        : gas(new Float32Array(bytes, 12, 1)[0], last);
      this.shown = [material(bytes, t), peak];
      if (t.wind !== undefined) {
        const [u, v] = new Float32Array(bytes, t.wind, 2);
        this.wind = peak.kelvin === undefined ? 'Air —' : airflow(u, v);
      }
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
    if (!this.shown) return '';
    const [m] = this.shown;
    const readings = this.shown.map(r => r.kelvin === undefined ? r.note : `${r.label} ${format(r, this.unit)}`).join(', ');
    return readings + '.' + (m.kelvin === undefined ? '' : ` ${m.note}.`) + (this.flow ? ` ${this.wind}.` : '');
  }

  private tell(text: string): void {
    this.live.textContent = text;
  }

  private paint(): void {
    const [m, g] = this.shown ?? [{ label: 'Surface', note: '' }, { label: 'Peak gas', note: '' }];
    [m.label, format(m, this.unit), g.label, format(g, this.unit), m.note]
      .forEach((text, k) => { this.cells[k].textContent = text; });
    if (this.flow) this.root.querySelector('[data-wind]')!.textContent = this.shown ? this.wind : 'Air —';
    const other = this.unit === 'C' ? 'F' : 'C', unit = this.root.querySelector('[data-unit]')!;
    unit.textContent = `°${other}`;
    unit.setAttribute('aria-label', `Show in °${other}`);
  }

  private scale(): void {
    this.root.querySelector('[data-map]')!.setAttribute('aria-pressed', String(this.mapped));
    this.root.querySelector<HTMLElement>('[data-scale]')!.hidden = !this.mapped;
    if (this.mapped) {
      this.root.querySelectorAll('[data-scale] span').forEach((el, i) => {
        el.textContent = degrees(300 + 700 * i, this.unit);
      });
    }
  }
}
