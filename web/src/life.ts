// The slow life of the fire, as src/fire/life.rs: how much gas the wood gives off and
// how the air of the room moves. Each is smooth noise over time, keyed from the seed.
// The noise over the bed itself runs on the GPU, in fire.wgsl.

import { DEPTH } from './grid';
import { type Key, Rng, fbm } from './rng';

export interface Params {
  intensity: number;
  spread: number;
  draft: number;
  chimney: number;
  sparks: number;
}

/** The fire a visit starts from. In a browser window the bed looks best a little short of the full width. */
export const defaults = (): Params => ({ intensity: 0.6, spread: 0.9, draft: 0.3, chimney: 0.8, sparks: 0.4 });

/**
 * Gas the wood gives off, litres a second per meter of burning bed, at 0%, 50% and 100%
 * of the intensity. Between them it grows as 1 + A (e^(k p) - 1) with `p` in percent,
 * nearly by the same factor with each percent above the low end, so a percent changes
 * the flames about as much near smouldering as near roaring. A meter of bed gives off
 * the same gas at every spread.
 */
const GAS_AT_0 = 1;
const GAS_AT_50 = 50;
const GAS_AT_100 = 500;
/** e^(50 k), and A, from the three anchors. */
const HALF_RISE = (GAS_AT_100 - GAS_AT_0) / (GAS_AT_50 - GAS_AT_0) - 1;
const GAS_SCALE = (GAS_AT_50 - GAS_AT_0) / (HALF_RISE - 1);
/** Up to this intensity the wood passes smoothly from smouldering to flaming. */
const FLAMING_FROM = 0.1;
export const VENTS = 0.01;
export const VENT_LIFE = 20;
export const PATCH_LIFE = 6;
export const PUFF_LIFE = 1.2;
const SUPPLY_SPREAD = 0.2;
const SUPPLY_LIFE = 70;
const WIND = 0.35;
const GUST_LIFE = 5;
export const STIR = 2;
export const EDDY_SIZE = 0.05;
export const EDDY_RISE = 0.3;
const STILL_AIR = 0.15;
const UNREST_LIFE = 40;

const smoothEdge = (x: number): number => {
  const t = Math.min(Math.max(x, 0), 1);
  return t * t * (3 - 2 * t);
};

/** Gas the wood gives off at `intensity`, from 0 to 1, in litres a second per meter of burning bed. */
export function gasPerMeter(intensity: number): number {
  const i = Number.isNaN(intensity) ? 0 : Math.min(Math.max(intensity, 0), 1);
  return GAS_AT_0 + GAS_SCALE * (HALF_RISE ** (2 * i) - 1);
}

/** The intensity as the controls show it: `60% (81 l/s)`, the gas in tenths below 10 l/s. */
export function intensityLabel(intensity: number): string {
  const gas = gasPerMeter(intensity);
  const shown = Math.round(gas * 10) / 10 < 10 ? gas.toFixed(1) : String(Math.round(gas));
  return `${Math.round(intensity * 100)}% (${shown} l/s)`;
}

/** What the slow processes ask of the simulation for one step. */
export interface Weather {
  release: number;
  flaming: number;
  wind0: number;
  wind1: number;
  unrest: number;
  drift: number;
}

export class Life {
  private readonly supply: Key;
  readonly patches: Key;
  readonly vents: Key;
  readonly puffs: Key;
  private readonly driftKey: Key;
  private readonly unrestKey: Key;
  private readonly gust: Key;
  private readonly shear: Key;
  readonly eddies: Key;

  constructor(rng: Rng) {
    this.supply = rng.next();
    this.patches = rng.next();
    this.vents = rng.next();
    this.puffs = rng.next();
    this.driftKey = rng.next();
    this.unrestKey = rng.next();
    this.gust = rng.next();
    this.shear = rng.next();
    this.eddies = rng.next();
  }

  weather(t: number, p: Params, out: Weather): void {
    const intensity = Math.min(Math.max(p.intensity, 0), 1);
    const draft = Math.min(Math.max(p.draft, 0), 1);
    const supply = Math.exp(SUPPLY_SPREAD * fbm(this.supply, t / SUPPLY_LIFE, 3));
    const perVent = 1e-3 / (VENTS * DEPTH);
    const wood = gasPerMeter(intensity) * perVent;
    const unrest = STILL_AIR + draft * (1 + 0.5 * fbm(this.unrestKey, t / UNREST_LIFE, 2));
    const gust = fbm(this.gust, t / GUST_LIFE, 3);
    const shear = fbm(this.shear, t / (1.7 * GUST_LIFE), 2);
    out.release = wood * supply;
    out.flaming = smoothEdge(intensity / FLAMING_FROM);
    out.wind0 = unrest * WIND * (gust - 0.3 * shear);
    out.wind1 = unrest * WIND * (gust + shear);
    out.unrest = unrest;
    out.drift = 1.5 * fbm(this.driftKey, t / (4 * VENT_LIFE), 2);
  }
}
