import { halfTrack } from './bed';
import type { SavedFire } from './fire';
import type { Params } from './life';
import type { Key } from './rng';
import { type Log, MAX_LOGS } from './scene';

export interface Favorite {
  at: number;
  seed: Key;
  params: Params;
  fire: SavedFire;
}

// Tie a favorite to the pile format, so a change to the page need not cost someone their fire.
const STORE = 'ttfp-web-favorite-1';

function piece(l: Log) {
  const tuple = (v: readonly number[], n: number) => v.length === n && v.every(Number.isFinite);
  return Number.isSafeInteger(l.grain) && tuple(l.a, 3) && tuple(l.b, 3) && tuple(l.girth, 4) &&
    [l.ra, l.rb, l.cuts].every(Number.isFinite) && (!l.thirds || tuple(l.thirds, 3));
}

/** Check the pile and its ledger together before replacing the running fire. */
export function unpack(raw: string): Favorite | undefined {
  try {
    const saved: Favorite = JSON.parse(raw);
    const { fire, params, seed } = saved;
    const { scene, wood, bed } = fire;
    const unit = (v: number) => Number.isFinite(v) && v >= 0 && v <= 1;
    if (!Number.isSafeInteger(saved.at) || seed.length !== 2 || !seed.every(Number.isInteger) ||
        ![params.draft, params.spread, params.chimney, params.sparks].every(unit) ||
        !['stack', 'embers', 'cabin'].includes(fire.opening) || !Number.isSafeInteger(fire.steps) || fire.steps < 0 ||
        ![scene.width, scene.height].every(n => Number.isInteger(n) && n > 0 && n <= 32768) ||
        !(scene.bedHalf > 0 && halfTrack(scene.bedHalf) <= bed.half && unit(scene.spread)) || !Number.isSafeInteger(scene.nextGrain) ||
        scene.logs.length > MAX_LOGS || !scene.logs.every(piece) ||
        scene.rests.length !== scene.logs.length || wood.fuel.length !== scene.logs.length ||
        !scene.rests.every(r => r === null || r.every(c => Number.isFinite(c.u) && Number.isFinite(c.force))) ||
        ![wood.nextFeed, wood.last, wood.coals, bed.outside].every(Number.isFinite) ||
        !Number.isInteger(bed.half) || bed.heat.length !== 3 * (2 * bed.half + 1) || !bed.heat.every(Number.isFinite)) return;
    const logs = new Set(scene.logs.map(l => l.grain));
    for (const { dry, parts } of wood.fuel) {
      if (!piece(dry) || !logs.delete(dry.grain) || parts.length !== 3 || !parts.every(s =>
        [s.capacity, s.initial, s.left, s.kelvin, s.moisture, s.damp, s.coat].every(Number.isFinite))) return;
    }
    return saved;
  } catch { return; }
}

export function favorite(panel: HTMLElement, capture: () => Favorite, resume: (saved: Favorite) => void) {
  const section = panel.querySelector<HTMLDetailsElement>('#favorite')!;
  const status = section.querySelector<HTMLElement>('[role=status]')!;
  const save = section.querySelector<HTMLButtonElement>('#remember')!;
  const open = section.querySelector<HTMLButtonElement>('#recall')!;
  const forget = section.querySelector<HTMLButtonElement>('#forget')!;
  function read() {
    try {
      const raw = localStorage.getItem(STORE);
      const saved = raw ? unpack(raw) : undefined;
      open.hidden = !saved;
      forget.hidden = raw === null;
      save.textContent = raw === null ? 'Save this fire' : 'Replace saved fire';
      if (saved) {
        const n = saved.fire.scene.logs.length;
        const when = new Date(saved.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
        status.textContent = `${n ? n + (n === 1 ? ' piece' : ' pieces') : 'Bare coals'} · ${when}`;
      } else status.textContent = raw === null ? 'No fire saved yet.' : 'This fire could not be read.';
      return saved;
    } catch {
      open.hidden = forget.hidden = true;
      status.textContent = 'This browser has blocked storage.';
    }
  }
  section.addEventListener('toggle', () => {
    if (!section.open) return;
    read();
    section.scrollIntoView({ block: 'nearest' });
  });
  window.addEventListener('storage', e => {
    if (section.open && (!e.key || e.key === STORE)) read();
  });
  save.addEventListener('click', () => {
    try {
      if (localStorage.getItem(STORE) !== null && !window.confirm('Replace your saved fire with this one?')) return;
      const raw = JSON.stringify(capture());
      if (!unpack(raw)) {
        status.textContent = 'Let the wood settle, then try saving again.';
        return;
      }
      localStorage.setItem(STORE, raw);
      if (read()) {
        status.textContent = 'Saved · ' + status.textContent;
        open.scrollIntoView({ block: 'nearest' });
        save.scrollIntoView({ block: 'nearest' });
      }
    } catch { status.textContent = 'Could not save this fire. Check browser storage.'; }
  });
  open.addEventListener('click', () => {
    // The running fire owns its logs. Read a fresh copy even if the section stayed open.
    const saved = read();
    if (saved) resume(saved);
  });
  forget.addEventListener('click', () => {
    try {
      if (!window.confirm('Forget your saved fire? The current fire will keep burning.')) return;
      localStorage.removeItem(STORE);
      read();
      save.focus();
    } catch { status.textContent = 'Could not remove the saved fire.'; }
  });
}
