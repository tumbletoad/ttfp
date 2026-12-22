// The slow life of the fire, as src/fire/life.rs: how much gas the wood gives off and
// how the air of the room moves. Each is smooth noise over time, keyed from the seed.
// The noise over the bed itself runs on the GPU, in plume.wgsl.

import { FUEL_DEPTH } from './camera';
import { type Key, Rng, fbm } from './rng';

export interface Params {
  /** How hard the wood burns, from 0 for smouldering to 1 for a roar. */
  burn: number;
  spread: number;
  draft: number;
  /** Cross draft toward the left (0) or right (1). The middle leaves the gusts alone. */
  breeze: number;
  chimney: number;
  sparks: number;
}

/** The fire a visit starts from. In a browser window the bed looks best a little short of the full width. */
export const defaults = (): Params => ({ burn: STEADY, spread: 0.9, draft: 0.3, breeze: 0.5, chimney: 0.8, sparks: 0.4 });

// The opening fire ramps up to this reference burn as the vents catch.
// Each piece releases only the gas its heat and remaining fuel allow.
export const STEADY = 0.6;
const GAS_AT_0 = 1;
const GAS_AT_50 = 50;
const GAS_AT_100 = 500;
// Two equal steps up the exponential curve pass through all three gas flows.
const HALF_RISE = (GAS_AT_100 - GAS_AT_0) / (GAS_AT_50 - GAS_AT_0) - 1;
const GAS_SCALE = (GAS_AT_50 - GAS_AT_0) / (HALF_RISE - 1);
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

/** Reference flow in litres a second per metre at a given degree of combustion. */
export function gasPerMeter(burn: number): number {
  const i = Number.isNaN(burn) ? 0 : Math.min(Math.max(burn, 0), 1);
  return GAS_AT_0 + GAS_SCALE * (HALF_RISE ** (2 * i) - 1);
}

/** What the slow processes ask of the simulation for one step. */
export interface Weather {
  release: number;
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

  weather(t: number, kindled: number, { burn, draft, breeze }: Params, out: Weather): void {
    draft = Math.min(Math.max(draft, 0), 1);
    const supply = Math.exp(SUPPLY_SPREAD * fbm(this.supply, t / SUPPLY_LIFE, 3));
    const perVent = 1e-3 / (VENTS * FUEL_DEPTH);
    const wood = gasPerMeter(burn * kindled) * perVent;
    const unrest = STILL_AIR + draft * (1 + 0.5 * fbm(this.unrestKey, t / UNREST_LIFE, 2));
    const gust = fbm(this.gust, t / GUST_LIFE, 3);
    const shear = fbm(this.shear, t / (1.7 * GUST_LIFE), 2);
    out.release = wood * supply;
    // The pile shelters the foot of the fire more than the rising tips.
    const across = 2 * Math.min(Math.max(breeze, 0), 1) - 1;
    out.wind0 = unrest * WIND * (gust - 0.3 * shear) + 1.6 * across;
    out.wind1 = unrest * WIND * (gust + shear) + 4.8 * across;
    out.unrest = unrest;
    out.drift = 1.5 * fbm(this.driftKey, t / (4 * VENT_LIFE), 2);
  }
}
