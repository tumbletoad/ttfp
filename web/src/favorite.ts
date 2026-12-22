import { FORMAT, type Held, sound } from './photo';

export interface Favorite extends Held {
  at: number;
  preview?: string;
}

const STORE = 'ttfp-web-favorite-' + FORMAT;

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
  const places = Array.from(section.querySelectorAll('label'), (label, i) => ({
    radio: label.querySelector('input')!, image: label.querySelector('img')!, caption: label.querySelector('span')!,
    key: i ? STORE + '-' + (i + 1) : STORE, number: i + 1,
  }));
  const selected = () => places.find(p => p.radio.checked)!;

  function read() {
    try {
      const current = selected();
      let saved: Favorite | undefined;
      for (const p of places) {
        const raw = localStorage.getItem(p.key);
        const fire = raw ? unpack(raw) : undefined;
        p.image.hidden = !fire?.preview;
        if (fire?.preview) p.image.src = fire.preview;
        else p.image.removeAttribute('src');
        p.caption.textContent = raw === null ? p.number + ' · Empty' : 'Fire ' + p.number;
        if (p !== current) continue;
        saved = fire;
        open.hidden = !saved;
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
      open.hidden = forget.hidden = save.disabled = true;
      status.textContent = 'This browser has blocked storage.';
    }
  }
  section.addEventListener('change', read);
  section.addEventListener('toggle', () => {
    if (!section.open) return;
    read();
    section.scrollIntoView({ block: 'nearest' });
  });
  window.addEventListener('storage', e => {
    if (section.open && (!e.key || places.some(p => p.key === e.key))) read();
  });
  save.addEventListener('click', () => {
    try {
      const { key, number } = selected();
      if (localStorage.getItem(key) !== null && !window.confirm(`Replace fire ${number} with this one?`)) return;
      const raw = JSON.stringify(capture());
      if (!unpack(raw)) {
        status.textContent = 'Let the wood settle, then try saving again.';
        return;
      }
      localStorage.setItem(key, raw);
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
      read();
      save.focus();
    } catch { status.textContent = 'Could not remove the saved fire.'; }
  });
}
