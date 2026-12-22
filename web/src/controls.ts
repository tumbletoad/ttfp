import { defaults, type Params } from './life';
import { type Key, Rng } from './rng';

export const KNOBS = ['burn', 'spread', 'draft', 'breeze', 'chimney', 'sparks'] as const;

/** Air and sparks come from the seed so a saved address lights the same fire. */
export function drawn(seed: Key): Pick<Params, 'draft' | 'chimney' | 'sparks'> {
  const rng = new Rng([(seed[0] ^ 0x5bd1e995) >>> 0, (seed[1] ^ 0x27d4eb2f) >>> 0]);
  const between = (): number => (2 + Math.floor(rng.uniform(0, 7))) / 10;
  return { draft: between(), chimney: between(), sparks: between() };
}

export function controls(seed: Key, query: URLSearchParams, saved?: Partial<Params>, restored?: Params) {
  const params = { ...defaults(), ...drawn(seed) };
  const keep: Partial<Params> = {};
  for (const k of KNOBS) {
    const raw = query.get(k), value = raw ? Number(raw.replace(/%$/, '')) : NaN;
    const prior = saved?.[k];
    if (Number.isFinite(value)) params[k] = Math.min(Math.max(value, 0), 1);
    else if (!query.has('seed')) {
      if (typeof prior === 'number' && prior >= 0 && prior <= 1) params[k] = keep[k] = prior;
      // The tab resumes its own fire. Its random values do not become preferences for future fires.
      if (restored?.[k] !== undefined) params[k] = restored[k];
    }
  }
  return { params, keep };
}
