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
  /** Litres a second per meter of burning bed, at the ends of the spread and the intensity. */
  gas: [[number, number], [number, number]];
}

export const GAS: Params['gas'] = [
  [2.5, 150],
  [0.9, 200],
];

export const defaults = (): Params => ({ intensity: 0.6, spread: 1, draft: 0.3, chimney: 0.8, sparks: 0.4, gas: [[...GAS[0]], [...GAS[1]]] });

export const VENTS = 0.01;
const IDLE_RELEASE = 0.12;
const SMOULDERING = 0.1;
const FLAMING_FROM = 0.1;
const TAPER = 3;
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

/** Gas the wood gives off, litres a second per meter of burning bed. */
export function gasPerMeter(gas: Params['gas'], spread: number, intensity: number): number {
  const wood = (i: number): number => {
    const flaming = smoothEdge(i / FLAMING_FROM);
    return (IDLE_RELEASE + (1 - IDLE_RELEASE) * i) * SMOULDERING ** (1 - flaming);
  };
  const rise = (wood(Math.min(Math.max(intensity, 0), 1)) - wood(0)) / (wood(1) - wood(0));
  const s = Math.min(Math.max(spread, 0), 1);
  const wide = (1 - Math.exp(-TAPER * s)) / (1 - Math.exp(-TAPER));
  const at = ([idle, roaring]: [number, number]): number => idle + (roaring - idle) * rise;
  const compact = at(gas[0]);
  return Math.max(compact + (at(gas[1]) - compact) * wide, 0);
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
    const wood = gasPerMeter(p.gas, p.spread, intensity) * perVent;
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
