import { BED_SURFACE, FLOOR, SLANT, VIEW_HEIGHT } from './camera';
import type { Fire } from './fire';
import { outline } from './segments';
import { type Stand, step } from './size';

const AMBIENT = 300;
const COAL_SPREAD = 0.08;
const BED_MIDDLE = FLOOR + 0.015;
const BED_SEEN = BED_SURFACE + SLANT * 0.2;
/** What the heat map's colors span, in kelvins, as heat-map.wgsl lays them out. */
export const COLDEST = AMBIENT, HOTTEST = 1700;
/** The first number beside the map's colors and the step to the next. */
const TICKS = { C: [200, 200], F: [400, 400] };

export interface Reading { label: string; kelvin?: number; note: string; fuel?: string }

// One map covers the surface, gas peak, two short rows of ember heat and any spent wood.
export interface Taken {
  aim: number; gen: number; size: number; gx: number; nx: number;
  cell: number; wood: Float32Array; conditions: string[];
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
  if (!(a > 0 && b > 0)) return { label, note: 'edge' };
  const reading: Reading = { label, kelvin: a + (b - a) * (u - i), note: conditions ? 'wood model' : 'last temperature' };
  if (!conditions) return reading;
  // Temperature varies smoothly. Fuel and moisture belong to the third under the tip.
  const section = start / 4 + Math.round(u);
  const left = 100 * (1 - wood[4 * section + 3]);
  const percent = left > 0 && left < 1 ? '<1' : Math.round(left);
  reading.fuel = `${percent}% fuel left · ${conditions[section]}`;
  return reading;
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
  if (slot >= 0) return log(t.wood, 4 * (1 + 3 * slot), pixel[18], t.conditions);
  const c = Array.from(bits.subarray(0, 4), half);
  const r = t.rows;
  if (!r || !(c[0] >= -2 && c[0] <= -1)) return { label: 'Surface', note: 'no temperature here' };
  const ax = Math.min(Math.max(t.gx + (-c[0] - 1.5) * COAL_SPREAD / t.cell - 0.5, 0), t.nx - 1.001), i = Math.floor(ax);
  const f = new Float32Array(bytes, 24, 2 * r.count), at = (row: number, n: number) => f[row * r.count + n - r.from];
  const row = (k: number) => at(k, i) + (at(k, i + 1) - at(k, i)) * (ax - i);
  const offset = c[3] - Math.floor((c[3] + 640) / 1024) * 1024;
  const temp = row(0) + (row(1) - row(0)) * r.fy;
  const kelvin = temp + offset * Math.min(1, Math.max(0, (temp - AMBIENT) / 800));
  return { label: 'Embers', kelvin, note: 'estimated' };
}

export function gas(rise: number, previous?: number): Reading {
  const instant = AMBIENT + rise;
  const kelvin = previous === undefined ? instant : previous + 0.25 * (instant - previous);
  return { label: 'Peak gas', kelvin, note: 'along the view' };
}

function degrees(kelvin: number, unit: 'C' | 'F'): number {
  return unit === 'C' ? kelvin - 273.15 : kelvin * 1.8 - 459.67;
}

/** Three figures would claim more than the model knows, so the last is always 0. */
function figure(r: Reading, unit: 'C' | 'F'): string {
  return r.kelvin === undefined || !Number.isFinite(r.kelvin) ? '' : String(Math.round(degrees(r.kelvin, unit) / 10) * 10);
}

/** Where a temperature lies on the map's colors, from 0 at the cold end to 1. */
export function warmth(kelvin: number): number {
  return Math.min(1, Math.max(0, (kelvin - COLDEST) / (HOTTEST - COLDEST)));
}

/** The numbers beside the map's colors, with where each belongs. */
export function ticks(unit: 'C' | 'F'): { text: string; at: number }[] {
  const [first, step] = TICKS[unit], end = degrees(HOTTEST, unit), list = [];
  for (let d = first; d <= end; d += step) {
    list.push({ text: String(d), at: warmth(unit === 'C' ? d + 273.15 : (d + 459.67) / 1.8) });
  }
  return list;
}

export function format(r: Reading, unit: 'C' | 'F'): string {
  const d = figure(r, unit);
  return d ? `≈ ${d} °${unit}` : '—';
}

export class Thermometer {
  on = false;
  /** Only the readings, without the instrument around them. */
  compact = false;
  /** The window has no room for the instrument, whatever was chosen. */
  private bare = false;
  private stands?: { instrument: Stand; readings: Stand };
  private at = { x: 0, up: 0 };
  mapped = false;
  pinned = false;
  unit: 'C' | 'F' = 'C';
  /** Where it points: from the middle and from the top, in heights of the picture. A wider window leaves it on its log. */
  x = 0;
  v = 0.65;
  /** Half the picture's width, in the same heights. */
  private side = Infinity;
  /** The part of x inside the picture. A narrow window holds the pin at its edge, and a wide one gives it back. */
  private seen = 0;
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
  /** The lit segments of the large and the small number. */
  private readonly lit: NodeListOf<SVGPathElement>;

  constructor(private readonly device: GPUDevice, private readonly root: HTMLElement, private readonly live: HTMLElement,
    private readonly toggled: (on: boolean) => void) {
    this.cells = root.querySelectorAll('[data-cell]');
    this.lit = root.querySelectorAll('[data-lit]');
    for (const path of root.querySelectorAll('[data-ghost]')) path.setAttribute('d', outline('8888'));
    root.querySelector('[data-unit]')!.addEventListener('click', () => this.switchUnit());
    root.querySelector('[data-map]')!.addEventListener('click', () => this.map());
    root.querySelector('[data-close]')!.addEventListener('click', () => this.shrink());
    root.querySelector('[data-off]')!.addEventListener('click', () => this.toggle(false));
  }

  /** Whether only the readings show, by choice or for want of room. */
  get slim(): boolean {
    return this.compact || this.bare;
  }

  /** The room in the window. */
  layout(bare: boolean, instrument: Stand, readings: Stand): void {
    this.bare = bare;
    this.stands = { instrument, readings };
    this.dress();
  }

  private dress(): void {
    this.root.classList.toggle('compact', this.slim);
    this.place();
  }

  /** Keep the figures off the spot. Only arithmetic, as this runs on every move. */
  private place(): void {
    if (!this.on || !this.stands) return;
    const s = this.slim ? this.stands.readings : this.stands.instrument;
    const { x, up } = step(s, s.w / 2 + this.seen * s.h, this.v * s.h, this.at);
    if (x !== this.at.x || up !== this.at.up) {
      this.root.style.setProperty('--shift', x + 'px');
      this.root.style.setProperty('--lift', up + 'px');
    }
    this.at = { x, up };
    this.root.classList.toggle('lifted', up > 0);
    // The tool's label then goes to the very top, in the meter's place.
    this.root.classList.toggle('under', up > 0 && !!s.label && s.h - up - s.high < s.label);
    // The rack of fireworks then has the bottom of the window to itself. It must not come and go under a mouse.
    this.root.classList.toggle('raised', up > 0 && !!s.rack && s.h - up - s.high < s.rack && !(s.hover && this.slim && !this.pinned));
    // What reaches the tiles waits until they are gone, and what reaches the scale takes its place.
    this.root.classList.toggle('tucked', s.h - up - s.high < s.tiles + 8);
    this.root.classList.toggle('tight', up > 0 && (s.w - s.across) / 2 + x < 70 * s.ui);
  }

  /** Whether the instrument stands in front of this spot. */
  hides(x: number, v: number): boolean {
    if (!this.on || this.slim || !this.stands) return false;
    const { h, across, high } = this.stands.instrument, up = (1 - v) * h - this.at.up;
    return up > 0 && up < high && Math.abs(x * h - this.at.x) < across / 2;
  }

  /** Aim by a mouse on the move. The instrument stays where it is, so its keys hold still for the pointer. */
  follow(x: number, v: number): void {
    if (this.pinned || this.hides(x, v)) return;
    this.point(x, v);
    if (this.slim) this.place();
  }

  /** The tile and its key: digits, heat map, off. From the bare readings the instrument comes back as it was. */
  cycle(): void {
    if (this.on && this.compact && !this.bare) this.shrink(false);
    else if (!this.on) this.toggle(true);
    else if (!this.mapped) this.map();
    else this.toggle(false);
  }

  /** The same round without the instrument. */
  glance(): void {
    if (this.on && !this.slim) this.shrink();
    else if (!this.on) {
      this.shrink();
      this.toggle(true);
    } else if (!this.mapped) this.map();
    else this.toggle(false);
  }

  shrink(compact = true): void {
    this.compact = compact;
    this.dress();
    if (this.on) this.tell(compact ? 'Readings only.' : 'Thermometer back.');
  }

  toggle(on = !this.on): void {
    if (on === this.on) return;
    this.on = on;
    this.root.hidden = !on;
    this.toggled(on);
    if (!on && this.mapped) {
      this.mapped = false;
      this.scale();
    }
    this.pin(false);
    this.say = undefined;
    this.reset();
    if (on) this.aim(this.x, this.v, true);
    if (!on && !this.busy) this.buffer?.destroy();
    if (!on) this.buffer = undefined;
    if (!on) this.shrink(false);
    this.tell(on ? 'Thermometer on.' : 'Thermometer off.');
  }

  aim(x: number, v: number, force = false): void {
    if (this.pinned && !force) return;
    this.point(x, v);
    this.place();
  }

  private point(x: number, v: number): void {
    const seen = Math.min(Math.max(x, -this.side), this.side);
    v = Math.min(Math.max(v, 0), 1);
    if (seen !== this.seen || v !== this.v) this.aimed++;
    this.x = x;
    this.seen = seen;
    this.v = v;
    this.root.style.setProperty('--x', String(this.seen));
    this.root.style.setProperty('--v', String(this.v));
    // The instrument leans toward its aim. At the far ends it must still read well.
    this.root.style.setProperty('--yaw', String(Math.min(1, Math.max(-1, this.seen / 0.8))));
    this.root.style.setProperty('--pitch', String((v - 0.6) / 0.6));
  }

  /** The picture's size, before the next pointer event can aim by it. */
  resize(w: number, h: number): void {
    this.side = w / h / 2;
    this.aim(this.x, this.v, true);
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
    if (pinned) this.place();
    if (pinned) this.say = 'Pinned. ';
    else {
      this.say = undefined;
      if (this.on) this.tell('Unpinned.');
    }
  }

  nudge(dx: number, dv: number, repeat = false): void {
    this.aim(this.seen + dx, this.v + dv, true);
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
    // From nothing, show the map with only the readings over it.
    if (!this.on) {
      this.shrink();
      this.toggle(true);
    }
    this.mapped = !this.mapped;
    this.scale();
    // Keep the last reading, but discard a pending read from the other view.
    // A fading log can cover the pin in the fire and leave it clear on the map.
    this.gen++;
    this.tell(this.mapped ? 'Heat map on. Wood and coals in front of peak gas.' : 'Heat map off.');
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
    const px = Math.min(Math.max(Math.floor(w / 2 + this.seen * h), 0), w - 1), py = Math.min(Math.floor(this.v * h), h - 1);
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
    const spent = this.mapped ? [] : p.spent(px, py), base = 24 + 8 * (rows?.count ?? 0);
    const size = base + (spent.length ? 16 * spent.length + 4 : 0);
    if (!this.buffer || this.buffer.size < size) {
      this.buffer?.destroy();
      this.buffer = this.device.createBuffer({ size: Math.max(size, 512), usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    }
    const buffer = this.buffer;
    encoder.copyTextureToBuffer({ texture: p.c, origin: [px, py] }, { buffer }, [1, 1]);
    encoder.copyTextureToBuffer({ texture: p.grid.gas, origin: [i, j] }, { buffer, offset: 8 }, [1, 1]);
    encoder.copyTextureToBuffer({ texture: p.b, origin: [px, py] }, { buffer, offset: 16 }, [1, 1]);
    if (rows) for (let k = 0; k < 2; k++) {
      encoder.copyBufferToBuffer(p.therm, 4 * ((rows.j + k) * nx + rows.from), buffer, 24 + 4 * k * rows.count, 4 * rows.count);
    }
    // Append each saved A/B/C pixel (4/4/8 bytes), then live A for the depth test.
    spent.forEach(({ rect, textures }, i) => {
      const origin = [px - rect[0], py - rect[1]];
      textures.forEach((texture, j) => encoder.copyTextureToBuffer({ texture, origin }, { buffer, offset: base + 16 * i + 4 * j }, [1, 1]));
    });
    if (spent.length) encoder.copyTextureToBuffer({ texture: p.a, origin: [px, py] }, { buffer, offset: size - 4 }, [1, 1]);
    this.taken = { aim: this.aimed, gen: this.gen, size, gx, nx, cell, wood: p.wood.slice(), conditions: p.conditions, rows, spent };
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
        : gas(half(new Uint16Array(bytes, 8, 1)[0]), last);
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
    if (!this.shown) return '';
    const fuel = this.shown[0].fuel;
    const readings = this.shown.map(r => `${r.label} ${r.kelvin === undefined ? r.note : format(r, this.unit)}`).join(', ');
    return readings + '.' + (fuel ? ` ${fuel}.` : '');
  }

  private tell(text: string): void {
    this.live.textContent = text;
  }

  private paint(): void {
    const [m, g] = this.shown ?? [{ label: 'Surface', note: '' } as Reading, { label: 'Peak gas', note: '' }];
    // In open air the gas is the reading.
    const air = m.label === 'Surface' && g.kelvin !== undefined;
    const both = air ? [g, m] : [m, g];
    [...both.flatMap(r => [r.label, format(r, this.unit)]), m.fuel ?? (m.label === 'Surface' ? '' : m.note)]
      .forEach((text, k) => { this.cells[k].textContent = text; });
    this.lit.forEach((path, k) => path.setAttribute('d', outline((figure(both[k], this.unit) || '----').padStart(4))));
    this.root.classList.toggle('fahrenheit', this.unit === 'F');
    this.root.querySelector('[data-unit]')!.setAttribute('aria-label', `Show in °${this.unit === 'C' ? 'F' : 'C'}`);
    this.root.classList.toggle('unread', both[0].kelvin === undefined);
    this.root.style.setProperty('--warmth', String(warmth(both[0].kelvin ?? 0)));
  }

  private scale(): void {
    this.root.querySelector('[data-map]')!.setAttribute('aria-pressed', String(this.mapped));
    this.root.querySelector<HTMLElement>('[data-scale]')!.hidden = !this.mapped;
    if (this.mapped) {
      const list = ticks(this.unit);
      this.root.querySelectorAll<HTMLElement>('[data-scale] span').forEach((el, i) => {
        el.hidden = !list[i];
        el.textContent = list[i]?.text ?? '';
        el.style.setProperty('--at', String(list[i]?.at ?? 0));
      });
    }
  }
}
