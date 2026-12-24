import { type EmberBed } from './bed';
import { BED_TOP, SLANT } from './camera';
import type { Bead, Liquid, Spot } from './film';
import { DT } from './grid';
import { type Hit, type Log, type Scene, smooth } from './scene';
import type { Wood } from './wood';

/** How fast each falls, m/s², as in spray.wgsl. */
const FALLS = { water: 9.81, fuel: 7 };
const DRIPS = 48;
/** This much boiled water, in cells of a full film, makes one billow. */
const BILLOW = 0.8;
/** The most places that burn at once, as in grid.wgsl. */
export const FLARES = 6;
/** Fuel that burns off this fast, in cells of a full film a second, makes a full flare. */
const ROARS = 9;

/** The first surface under a point. The rays from above stop at wood, so nothing soaks through it. */
export function below(scene: Scene, x: number, y: number, z: number): { y: number; hit?: Hit } {
  let top = scene.bedBase(x, z), hit: Hit | undefined;
  for (const log of scene.logs) {
    const found = under(log, x, y, z);
    if (found && found.point[1] > top) { top = found.point[1]; hit = found; }
  }
  return { y: top, hit };
}

function under(log: Log, x: number, y: number, z: number): Hit | undefined {
  const { a, b, ra, rb, girth } = log;
  const dx = b[0] - a[0], dz = b[2] - a[2], flat = dx * dx + dz * dz;
  if (!(flat > 1e-6)) return;
  const u = ((x - a[0]) * dx + (z - a[2]) * dz) / flat;
  if (u < 0 || u > 1) return;
  const k = Math.min(2, Math.floor(3 * u));
  const r = (ra + u * (rb - ra)) * (girth[k] + (3 * u - k) * (girth[k + 1] - girth[k]));
  const side = ((x - a[0]) * dz - (z - a[2]) * dx) ** 2 / flat;
  if (side >= r * r) return;
  const rise = b[1] - a[1], top = a[1] + u * rise + Math.sqrt((r * r - side) * (1 + rise * rise / flat));
  return top < y ? { log, u, point: [x, top, z] } : undefined;
}

/** What the liquid does after it lands: it drips onto what lies below, steams and burns. */
export class Runoff {
  private falling: (Bead & { left: number })[] = [];
  private boiled = 0;
  /** A bead that lets go in this step, with the steps it falls. */
  drip?: Bead & { left: number };
  hiss?: Spot;
  flares: Spot[] = [];

  get active(): boolean {
    return this.falling.length > 0 || this.flares.length > 0 || !!this.hiss;
  }

  step(scene: Scene, wood: Wood, bed: EmberBed, reach: number): void {
    this.drip = this.hiss = undefined;
    this.flares = [];
    if (!wood.films.live.size && !this.falling.length && !bed.treated) return;
    let source: Spot | undefined;
    const steam = (at: Spot) => {
      this.boiled += at.amount;
      if (!source || at.amount > source.amount) source = at;
    };
    const landed = this.falling.filter(d => --d.left <= 0);
    this.falling = this.falling.filter(d => d.left > 0);
    for (const d of landed) {
      // Look again where it lands. The pile may have moved meanwhile.
      const { y, hit } = below(scene, d.x, d.y, d.z);
      if (hit) {
        const heat = wood.pour(d.liquid, hit, d.amount, 0.018);
        if (heat) steam({ x: d.x, y, z: d.z, amount: d.amount * heat });
      } else if (Math.abs(d.x) < scene.bedHalf) {
        const heat = Math.abs(d.x) < reach ? douse(bed, d.liquid, d.x, d.z, d.amount, 0.06) : 0;
        if (heat) steam({ x: d.x, y, z: d.z, amount: d.amount * heat });
      }
    }
    for (const film of wood.films.live.values()) {
      if (film.steam.amount) steam(film.steam);
      for (const bead of film.beads) {
        const drop = bead.y - below(scene, bead.x, bead.y - 0.002, bead.z).y;
        const left = Math.max(1, Math.round(Math.sqrt(2 * Math.max(0, drop) / FALLS[bead.liquid]) / DT));
        if (this.falling.length >= DRIPS) this.falling.shift();
        this.falling.push({ ...bead, left });
        if (!this.drip || bead.amount > this.drip.amount) this.drip = { ...bead, left };
      }
      for (const { x, y, z, amount } of film.flares) if (amount) this.flares.push({ x, y, z, amount: amount / DT });
    }
    bed.burning((x, z, amount) => this.flares.push({ x, y: BED_TOP, z, amount }));
    this.flares = this.flares.sort((a, b) => b.amount - a.amount).slice(0, FLARES)
      .map(f => ({ ...f, amount: Math.min(1, f.amount / ROARS) }));
    if (source && this.boiled >= BILLOW) {
      this.hiss = { ...source, amount: Math.min(0.5, 0.2 + 0.12 * this.boiled) };
      this.boiled = 0;
    }
    // A last breath of steam does not wait for the next splash.
    this.boiled *= 0.97;
  }
}

/** Liquid on the coals. Returns how hotly it meets them, from 0 to 1. */
export function douse(bed: EmberBed, liquid: Liquid, x: number, z: number, amount: number, reach: number): number {
  const heat = smooth((bed.at(x, z) - 0.1) / 0.9);
  bed.pour(liquid, x, z, amount, reach);
  return liquid === 'water' ? heat : 0;
}

/** Where a point of the hearth shows in the picture. */
export const shown = ({ y, z }: { y: number; z: number }): number => y - SLANT * z;
