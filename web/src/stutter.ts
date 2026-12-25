// The preview's stutter check, which only `?stutter=1` starts. It records the page's own loop
// once and shows the long gaps between drawn frames, with what the record holds around them.

import { spread } from './profile';
import type { RecordFrame, Recording } from './record';

const SECONDS = 30;
/** Long gaps no further apart than this form a cluster. A change this close to a gap is named with it. Both in ms. */
const NEAR = 1000;
/** The most gaps the result describes. */
const MOST = 3;

/** The time between two drawn frames, from `at`, in ms after the record's first frame. */
interface Gap {
  at: number;
  ms: number;
  /** The drawn frame that began it. */
  before: RecordFrame;
  /** The nearest change, in ms from the gap: negative before it, 0 during it. */
  change?: { text: string; away: number };
}

const stats = (ms: number[]) => ms.length ? spread(ms) : null;
const timed = (all: (number | null)[]) => stats(all.filter(x => x !== null));
const pixels = ([w, h]: [number, number]): string => `${w} × ${h}`;

/** What a record says about stutter. A time nothing measured is null. */
export function stutters({ build, seconds, duration, start, end, frames, events, errors }: Recording) {
  const changes: { t: number; text: string }[] = [];
  const levelsAt: number[] = [];
  /** Indices of the first frame after the page was hidden and after it was shown again. */
  const hidden: [number, number][] = [];
  let state = start, from: number | undefined;
  for (const e of events) {
    if (e.kind === 'relight') changes.push({ t: e.t, text: 'Fresh fire' });
    if (e.kind !== 'state') continue;
    if (e.level !== state.level) {
      levelsAt.push(e.t);
      changes.push({ t: e.t, text: `Level ${state.level} to ${e.level}` });
    } else if (pixels(e.canvas) !== pixels(state.canvas)) changes.push({ t: e.t, text: 'New canvas size' });
    else if (e.fps !== state.fps) changes.push({ t: e.t, text: 'New frame rate' });
    if (e.visibility === 'hidden') from ??= e.frame;
    else if (from !== undefined) {
      hidden.push([from, e.frame]);
      from = undefined;
    }
    state = e;
  }
  if (from !== undefined) hidden.push([from, Infinity]);

  const gaps: Gap[] = [];
  let hiddenMs = 0, last = -1;
  frames.forEach((f, i) => {
    if (!f.drawn) return;
    if (last >= 0) {
      const before = frames[last], ms = f.t - before.t;
      // A hidden page gets no frames, so its gap is no stutter.
      if (hidden.some(([a, b]) => a <= i && b > last)) hiddenMs += ms;
      else gaps.push({ at: before.t, ms, before });
    }
    last = i;
  });
  const gapMs = stats(gaps.map(g => g.ms));
  // Frames skipped to hold 30 or 60 fps leave shorter gaps than this. So does one missed
  // refresh at 60 Hz. A steadily slow page is judged by its own pace.
  const limit = Math.max(45, 1.75 * (gapMs?.p50Ms ?? 0));
  const long = gaps.filter(g => g.ms > limit);

  let cluster: Gap[] = [], run: Gap[] = [];
  for (const g of long) {
    const prior = run.at(-1);
    if (prior && g.at - prior.at - prior.ms > NEAR) run = [];
    run.push(g);
    if (run.length > cluster.length) cluster = run;
  }

  const worst = [...gaps].sort((a, b) => b.ms - a.ms).slice(0, Math.min(MOST, Math.max(1, long.length)));
  for (const g of worst) {
    for (const { t, text } of changes) {
      const away = t < g.at ? t - g.at : Math.max(0, t - g.at - g.ms);
      if (Math.abs(away) <= Math.min(NEAR, Math.abs(g.change?.away ?? Infinity))) g.change = { text, away };
    }
  }

  const drawn = frames.filter(f => f.drawn);
  return {
    version: build.version, seconds, duration, hiddenMs,
    ended: events.some(e => e.kind === 'pause') ? 'paused' : hidden.some(([a]) => a >= frames.length) ? 'hidden' : undefined,
    fps: end.fps, quality: end.quality, levels: [start.level, end.level], levelsAt, canvas: [pixels(start.canvas), pixels(end.canvas)],
    drawn: drawn.length, skipped: frames.length - drawn.length, gpuTimed: drawn.filter(f => f.gpuMs !== null).length, errors: errors.length,
    gapMs, cpuMs: timed(drawn.map(f => f.cpuMs)), gpuMs: timed(drawn.map(f => f.gpuMs)),
    limit, long: long.length, worst,
    cluster: cluster.length > 1 ? { gaps: cluster.length, at: cluster[0].at, ms: cluster.at(-1)!.at + cluster.at(-1)!.ms - cluster[0].at } : undefined,
  };
}

const CSS = `
#stutter { position: fixed; left: var(--left); bottom: var(--bottom); z-index: 1; font-size: 12px; color: var(--dim); text-shadow: 0 0 3px #000; pointer-events: none; }
#stutter button { padding: 0 12px; border: 1px solid #e9a56a4d; border-radius: 12px; color: var(--cream); background: #19110c; font-size: 14px; pointer-events: auto; }
body:is(.measuring, .carrying, .sweeping, .lifting) #stutter { display: none; }
#stutters {
  box-sizing: border-box; width: min(360px, 100vw - 2 * max(var(--left), var(--right))); max-width: none; max-height: calc(100dvh - 2 * max(var(--top), var(--bottom)));
  margin: auto; padding: 2px 12px 10px; overflow: auto; border: 1px solid #8a5f3e; border-radius: 14px;
  color: var(--cream); background: #1a1411; font-size: 13px; line-height: 1.3; font-variant-numeric: tabular-nums;
}
#stutters > div { display: flex; justify-content: space-between; align-items: center; }
#stutters button { padding: 0 12px; color: var(--gold); font-weight: 600; }
#stutters p { margin: 0 0 6px; overflow-wrap: anywhere; }
#stutters table { width: 100%; margin-bottom: 6px; border-collapse: collapse; text-align: right; }
#stutters :is(th, td) { padding: 1px 0; }
#stutters th { font-weight: 500; color: var(--dim); }
#stutters :is(th:first-child, td[colspan]) { text-align: left; }
`;

function element<K extends keyof HTMLElementTagNameMap>(tag: K, ...inside: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.append(...inside);
  return e;
}

function lines(s: ReturnType<typeof stutters>): HTMLElement[] {
  const one = (ms: number): string => ms.toFixed(1), sec = (ms: number): string => (ms / 1000).toFixed(1);
  const cost = (ms: number | null): string => ms === null ? 'not measured' : `${one(ms)} ms`;
  const row = (name: string, of: typeof s.gapMs): HTMLElement => {
    const cells = of ? [of.p50Ms, of.p95Ms, of.maxMs].map(ms => element('td', one(ms))) : [element('td', 'Not measured')];
    if (!of) cells[0].colSpan = 3;
    return element('tr', element('th', name), ...cells);
  };
  const [first, final] = s.levels, [before, after] = s.canvas;
  const text = [
    s.version,
    `${sec(s.duration)} of ${s.seconds} s measured` + (s.ended ? `, then ${s.ended}` : '') + (s.hiddenMs ? `, with ${sec(s.hiddenMs)} s hidden and left out` : '') +
      `. Canvas ${before}` + (after === before ? '.' : ` to ${after}.`),
    `Quality ${s.quality}, ${s.fps === 'uncapped' ? 'Match display' : `${s.fps} fps`}. Level ${first}` +
      (s.levelsAt.length ? ` to ${final}, changed at ${s.levelsAt.map(sec).join(', ')} s.` : ', unchanged.'),
    `${s.drawn} frames drawn, ${s.skipped} skipped to hold the frame rate, ${s.gpuTimed} timed on the GPU.` +
      (s.errors ? ` Graphics errors: ${s.errors}.` : ''),
  ].map(t => element('p', t));
  const table = element('table', element('tr', ...['ms', 'Median', 'p95', 'Worst'].map(t => element('th', t))),
    row('Between frames', s.gapMs), row('JavaScript', s.cpuMs), row('GPU', s.gpuMs));
  if (!s.gapMs) return [...text, table, element('p', 'Too few frames to look for stutter.')];

  const found = `Gaps over ${s.limit.toFixed(0)} ms: ${s.long}.` +
    (s.cluster ? ` Largest cluster: ${s.cluster.gaps} within ${sec(s.cluster.ms)} s, from ${sec(s.cluster.at)} s.` : s.long > 1 ? ' No cluster.' : '');
  const worst = s.worst.map(({ at, ms, before: f, change }) => element('p',
    element('b', `${one(ms)} ms at ${sec(at)} s. `),
    `Frame before it: ${f.steps} ${f.steps === 1 ? 'step' : 'steps'}, JavaScript ${cost(f.cpuMs)}, GPU ${cost(f.gpuMs)}. ` +
      (!change ? `No recorded change within ${NEAR / 1000} s.` : change.away ? `${change.text}, ${sec(Math.abs(change.away))} s ${change.away < 0 ? 'before' : 'after'} it.` : `${change.text} during it.`)));
  return [...text, table, element('p', found), ...worst];
}

/**
 * Records the loop once and leaves a button that opens the result. `lost` says whether the
 * fire stopped for good, and `settle` puts tools away so a dialog can open.
 */
export async function checkStutter(record: (seconds: number) => Promise<Recording>, lost: () => boolean, settle: () => void): Promise<void> {
  document.head.append(element('style', CSS));
  const note = element('div', `Checking for stutter for ${SECONDS} s`);
  note.id = 'stutter';
  note.setAttribute('role', 'status');
  document.body.append(note);
  const recording = await record(SECONDS).catch(() => undefined);
  if (lost()) return note.remove();
  if (!recording) {
    note.textContent = 'The stutter check could not start. Reload to try again.';
    return;
  }

  const dialog = element('dialog'), close = element('button', 'Close'), show = element('button', 'Show stutter check');
  dialog.id = 'stutters';
  dialog.setAttribute('aria-label', 'Stutter check');
  dialog.append(element('div', element('h2', 'Stutter check'), close), ...lines(stutters(recording)));
  // A tap on the text leaves the focus on the page, whose keys work on the fire.
  const keep = (e: Event): void => e.stopPropagation();
  close.type = show.type = 'button';
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    window.removeEventListener('keydown', keep, true);
    dialog.remove();
  });
  show.addEventListener('click', () => {
    settle();
    note.remove();
    document.body.append(dialog);
    window.addEventListener('keydown', keep, true);
    dialog.showModal();
  });
  // The page never opens the result by itself: a finger may be at work in the fire.
  note.replaceChildren(show);
}
