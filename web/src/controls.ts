import { defaults, type Params } from './life';
import { type Key, Rng } from './rng';

export const KNOBS = ['burn', 'spread', 'draft', 'chimney', 'sparks'] as const;

/** A fresh fire starts at the usual width, with air and sparks drawn from its seed. */
export function fresh(seed: Key): Params {
  const rng = new Rng([(seed[0] ^ 0x5bd1e995) >>> 0, (seed[1] ^ 0x27d4eb2f) >>> 0]);
  const between = (): number => (2 + Math.floor(rng.uniform(0, 7))) / 10;
  return { ...defaults(), draft: between(), chimney: between(), sparks: between() };
}

/** A seed or a restored pile fixes the shape. Flames carry over unless the address sets them. */
export function controls(seed: Key, query: URLSearchParams, saved?: Partial<Params>, restored?: Params) {
  const params = restored ? { ...restored } : fresh(seed);
  const keep: Partial<Params> = {};
  for (const k of KNOBS) {
    const raw = query.get(k);
    const value = raw ? Number(raw.replace(/%$/, '')) : NaN;
    const prior = saved?.[k];
    if (typeof prior === 'number' && prior >= 0 && prior <= 1) {
      keep[k] = prior;
      if (k === 'burn' || (!restored && !query.has('seed'))) params[k] = prior;
    }
    if (Number.isFinite(value)) params[k] = Math.min(Math.max(value, 0), 1);
  }
  return { params, keep };
}
