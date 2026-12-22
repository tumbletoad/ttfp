import { FORMAT, type Held, sound } from './photo';

export interface Favorite extends Held {
  at: number;
  preview?: string;
}

const STORE = 'ttfp-web-favorite-' + FORMAT;
const START = STORE + '-start';
const place = (n: number) => n === 1 ? STORE : STORE + '-' + n;
const mark = (n: number, saved: Favorite) => n + ':' + saved.at;

/** Replacing a picture must not silently choose its replacement for every visit. */
export function firstFire(read = (key: string) => localStorage.getItem(key)): Favorite | undefined {
  try {
    const choice = read(START);
    if (!choice || !/^[123]:/.test(choice)) return;
    const n = Number(choice[0]), raw = read(place(n));
    const saved = raw && unpack(raw);
    if (saved && choice === mark(n, saved)) return saved;
  } catch { /* Storage is optional. */ }
}

export function unpack(raw: string): Favorite | undefined {
  try {
    const saved: Favorite = JSON.parse(raw);
    const { at, preview, ...data } = saved;
    if (!Number.isSafeInteger(at) || !Number.isFinite(new Date(at).getTime()) || !sound({ format: FORMAT, ...data })) return;
    if (typeof preview !== 'string' || preview.length > 65536 || !/^data:image\/jpeg;base64,[a-zA-Z0-9+/]+={0,2}$/.test(preview)) delete saved.preview;
    return saved;
  } catch { return; }
}

/** A small reminder of the pile. A missing picture must not cost you a fire. */
export function thumbnail(canvas: HTMLCanvasElement): string | undefined {
  try {
    const shot = document.createElement('canvas');
    shot.width = 180;
    shot.height = 108;
    const ctx = shot.getContext('2d');
    if (!ctx) return;
    ctx.imageSmoothingQuality = 'high';
    const scale = Math.min(shot.width / canvas.width, shot.height / canvas.height);
    const w = canvas.width * scale, h = canvas.height * scale;
    ctx.drawImage(canvas, (shot.width - w) / 2, (shot.height - h) / 2, w, h);
    return shot.toDataURL('image/jpeg', 0.8);
  } catch { return; }
}

export function favorite(panel: HTMLElement, capture: () => Favorite, resume: (saved: Held) => void) {
  const section = panel.querySelector<HTMLDetailsElement>('#favorite')!;
  const status = section.querySelector<HTMLElement>('[role=status]')!;
  const save = section.querySelector<HTMLButtonElement>('#remember')!;
  const open = section.querySelector<HTMLButtonElement>('#recall')!;
  const forget = section.querySelector<HTMLButtonElement>('#forget')!;
  const first = section.querySelector<HTMLInputElement>('[name=first-fire]')!;
  const places = Array.from(section.querySelectorAll('.choices label'), (label, i) => ({
    radio: label.querySelector('input')!, image: label.querySelector('img')!, caption: label.querySelector('span')!,
    key: place(i + 1), number: i + 1,
  }));
  const selected = () => places.find(p => p.radio.checked)!;
  let shown: string | undefined;

  function read() {
    try {
      const current = selected(), choice = localStorage.getItem(START);
      let saved: Favorite | undefined;
      for (const p of places) {
        const raw = localStorage.getItem(p.key);
        const fire = raw ? unpack(raw) : undefined;
        p.image.hidden = !fire?.preview;
        if (fire?.preview) p.image.src = fire.preview;
        else p.image.removeAttribute('src');
        const id = fire && mark(p.number, fire), starts = choice === id;
        p.caption.textContent = raw === null ? p.number + ' · Empty' : starts ? p.number + ' · Start' : 'Fire ' + p.number;
        if (p !== current) continue;
        saved = fire;
        shown = id;
        first.checked = starts;
        first.parentElement!.hidden = open.hidden = !saved;
        forget.hidden = raw === null;
        save.textContent = raw === null ? 'Save this fire' : 'Replace';
        if (!saved) status.textContent = raw === null ? 'No fire saved here yet.' : 'This fire could not be read.';
      }
      if (saved) {
        const n = saved.fire.scene.logs.length;
        const when = new Date(saved.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
        const unlit = saved.fire.opening === 'unlit' ? 'Unlit · ' : '';
        status.textContent = `${unlit}${n ? n + (n === 1 ? ' piece' : ' pieces') : 'Bare coals'} · ${when}`;
      }
      save.disabled = false;
      return saved;
    } catch {
      shown = undefined;
      first.parentElement!.hidden = open.hidden = forget.hidden = save.disabled = true;
      status.textContent = 'This browser has blocked storage.';
    }
  }
  function unmark() {
    if (shown && localStorage.getItem(START) === shown) localStorage.removeItem(START);
  }
  section.addEventListener('change', e => {
    if (e.target === first && shown) {
      try {
        if (first.checked) localStorage.setItem(START, shown);
        else unmark();
      } catch {
        read();
        status.textContent = 'Could not change the starting fire. Check browser storage.';
        return;
      }
    }
    read();
  });
  section.addEventListener('toggle', () => {
    if (!section.open) return;
    read();
    section.scrollIntoView({ block: 'nearest' });
  });
  window.addEventListener('storage', e => {
    if (section.open && (!e.key || e.key === START || places.some(p => p.key === e.key))) read();
  });
  save.addEventListener('click', () => {
    try {
      const { key, number } = selected();
      const effect = first.checked ? ' New visits will start with a fresh stack.' : '';
      if (localStorage.getItem(key) !== null && !window.confirm(`Replace fire ${number} with this one?` + effect)) return;
      const raw = JSON.stringify(capture());
      if (!unpack(raw)) {
        status.textContent = 'Let the wood settle, then try saving again.';
        return;
      }
      localStorage.setItem(key, raw);
      unmark();
      if (read()) {
        status.textContent = 'Saved · ' + status.textContent;
        section.scrollIntoView({ block: 'nearest' });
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
      const { key, number } = selected();
      if (!window.confirm(`Forget fire ${number}? The current fire will keep burning.`)) return;
      localStorage.removeItem(key);
      unmark();
      read();
      save.focus();
    } catch { status.textContent = 'Could not remove the saved fire.'; }
  });
}
