// The preview's stutter check, which only `?stutter=1` starts. It records the page's own loop
// and shows the long gaps between drawn frames, with what the record holds around them.

import { spread } from './profile';
import type { RecordFrame, Recording } from './record';

const SECONDS = 30;
/** Long gaps no further apart than this form a cluster. A change this close to one is named with it. Both in ms. */
const NEAR = 1000;
/** The most clusters the result describes. */
const MOST = 3;

/** The time between two drawn frames, from `at`, in ms after the record's first frame. */
interface Gap {
  at: number;
  ms: number;
  /** The drawn frame that began it. */
  before: RecordFrame;
}

/** Long gaps close together, or one on its own: from the start of the first to the end of the last. */
interface Cluster {
  gaps: number;
  at: number;
  ms: number;
  longest: Gap;
  /** The nearest change, in ms from the cluster: negative before it, 0 during it. */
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
  let state = start, from = start.visibility === 'hidden' ? 0 : undefined;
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

  // A gap is long if the browser offered a frame late in it. The frame rate limit skips frames
  // that come on time, and a steadily slow page sets its own usual wait. A late offer can still
  // leave the picture on time, so the gap itself has a least length too. At 60 Hz, 30 ms is
  // under two refreshes, and the 45 ms for a limit of 30 fps is under three.
  const waits = frames.map((f, i) => i ? f.t - frames[i - 1].t : 0);
  const usual = stats(waits.slice(1))?.p50Ms ?? 0;
  const least = (i: number): number =>
    events.reduce((fps, e) => e.kind === 'state' && e.frame <= i ? e.fps : fps, start.fps) === '30' ? 45 : 30;
  const gaps: number[] = [], runs: Gap[][] = [];
  let hiddenMs = 0, last = -1;
  frames.forEach((f, i) => {
    if (!f.drawn) return;
    const before = frames[last], since = last;
    last = i;
    if (!before) return;
    const at = before.t, ms = f.t - at;
    // A hidden page gets no frames, so its gap is no stutter.
    if (hidden.some(([a, b]) => a <= i && b > since)) {
      hiddenMs += ms;
      return;
    }
    gaps.push(ms);
    if (Math.max(...waits.slice(since + 1, i + 1)) <= 1.75 * usual || ms <= least(since)) return;
    const run = runs.at(-1), prior = run?.at(-1);
    if (run && prior && at - prior.at - prior.ms <= NEAR) run.push({ at, ms, before });
    else runs.push([{ at, ms, before }]);
  });

  const clusters = runs.map((run): Cluster => {
    const { at } = run[0], ms = run.at(-1)!.at + run.at(-1)!.ms - at;
    const cluster: Cluster = { gaps: run.length, at, ms, longest: run.reduce((a, b) => b.ms > a.ms ? b : a) };
    for (const { t, text } of changes) {
      const away = t < at ? t - at : Math.max(0, t - at - ms);
      if (Math.abs(away) < Math.abs(cluster.change?.away ?? NEAR + 1)) cluster.change = { text, away };
    }
    return cluster;
  }).sort((a, b) => b.longest.ms - a.longest.ms);
  // Many short gaps in a row can look worse than one long one, so the largest cluster leads.
  const most = Math.max(...clusters.map(c => c.gaps));
  clusters.unshift(...clusters.splice(clusters.findIndex(c => c.gaps === most), 1));

  const drawn = frames.filter(f => f.drawn);
  return {
    version: build.version, seconds, duration, hiddenMs,
    // A frame can still come after the page is hidden, but none after the last one hidden.
    ended: events.some(e => e.kind === 'pause') ? 'paused' : hidden.some(([, b]) => b >= frames.length) ? 'hidden' : undefined,
    fps: end.fps, quality: end.quality, levels: [start.level, end.level], levelsAt, canvas: [pixels(start.canvas), pixels(end.canvas)],
    drawn: drawn.length, skipped: frames.length - drawn.length, gpuTimed: drawn.filter(f => f.gpuMs !== null).length, errors: errors.length,
    gapMs: stats(gaps), cpuMs: timed(drawn.map(f => f.cpuMs)), gpuMs: timed(drawn.map(f => f.gpuMs)),
    long: runs.flat().length, times: clusters.length, clusters: clusters.slice(0, MOST),
  };
}

const CSS = `
#stutter { position: fixed; left: var(--left); bottom: var(--bottom); z-index: 1; display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--dim); text-shadow: 0 0 3px #000; pointer-events: none; }
#stutter button { padding: 0 12px; border: 1px solid #e9a56a4d; border-radius: 12px; color: var(--cream); background: #19110c; font-size: 13px; pointer-events: auto; }
body:is(.measuring, .aiming, .carrying, .sweeping, .lifting) #stutter, canvas:first-child[hidden] ~ #stutter { display: none; }
#stutters {
  box-sizing: border-box; width: min(360px, 100vw - 2 * max(var(--left), var(--right))); max-width: none; max-height: calc(100dvh - 2 * max(var(--top), var(--bottom)));
  margin: auto; padding: 2px 12px 10px; overflow: auto; border: 1px solid #8a5f3e; border-radius: 14px;
  color: var(--cream); background: #1a1411; font-size: 13px; line-height: 1.3; font-variant-numeric: tabular-nums;
}
#stutters > div { display: flex; justify-content: space-between; align-items: center; }
#stutters button { padding: 0 12px; color: var(--gold); font-weight: 600; }
#stutters p { margin: 0 0 6px; overflow-wrap: anywhere; }
#stutters p:last-child { margin: 0; font-size: 11px; }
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

function button(label: string, press: () => void): HTMLButtonElement {
  const b = element('button', label);
  b.type = 'button';
  b.addEventListener('click', press);
  return b;
}

/** The result in words. What tells most about a stutter comes first, for a small screen. */
function lines(s: ReturnType<typeof stutters>): HTMLElement[] {
  const one = (ms: number): string => ms.toFixed(1), sec = (ms: number): string => (ms / 1000).toFixed(1);
  const cost = (ms: number | null): string => ms === null ? 'not measured' : `${one(ms)} ms`;
  const row = (name: string, of: typeof s.gapMs): HTMLElement => {
    const cells = of ? [of.p50Ms, of.p95Ms, of.maxMs].map(ms => element('td', one(ms))) : [element('td', 'Not measured')];
    if (!of) cells[0].colSpan = 3;
    return element('tr', element('th', name), ...cells);
  };
  const clusters = s.clusters.map(({ gaps, at, ms, longest: { at: then, ms: gap, before: f }, change }) => element('p',
    element('b', (gaps > 1 ? `${gaps} gaps within ${sec(ms)} s from ${sec(at)} s, longest ` : 'One gap, ') + `${one(gap)} ms at ${sec(then)} s. `),
    `Frame before that: ${f.steps} ${f.steps === 1 ? 'step' : 'steps'}, JavaScript ${cost(f.cpuMs)}, GPU ${cost(f.gpuMs)}. ` +
      (!change ? `No recorded change within ${NEAR / 1000} s.` : `${change.text} ` +
        (change.away ? `${sec(Math.abs(change.away))} s ${change.away < 0 ? 'earlier' : 'later'}.` : 'in that time.'))));
  const table = element('table', element('tr', ...['ms', 'Median', 'p95', 'Worst'].map(t => element('th', t))),
    row('Between frames', s.gapMs), row('JavaScript', s.cpuMs), row('GPU', s.gpuMs));
  const [first, final] = s.levels, [before, after] = s.canvas;
  return [
    element('p', !s.gapMs ? 'Too few frames to look for stutter.' : s.long ? `Long gaps: ${s.long}. Separate times: ${s.times}.` : 'No long gaps.'),
    ...clusters,
    table,
    ...[
      `Quality ${s.quality}, ${s.fps === 'uncapped' ? 'Match display' : `${s.fps} fps`}. Level ${first}` +
        (s.levelsAt.length ? ` to ${final}, changed at ${s.levelsAt.map(sec).join(', ')} s.` : ', unchanged.'),
      `${sec(s.duration)} of ${s.seconds} s measured` + (s.ended ? `, then ${s.ended}` : '') + (s.hiddenMs ? `, with ${sec(s.hiddenMs)} s hidden and left out` : '') +
        `. Canvas ${before}` + (after === before ? '.' : ` to ${after}.`),
      `${s.drawn} frames drawn, ${s.skipped} skipped to hold the frame rate, ${s.gpuTimed} timed on the GPU.` +
        (s.errors ? ` Graphics errors: ${s.errors}.` : ''),
      s.version,
    ].map(t => element('p', t)),
  ];
}

/** Opens a result over the fire until it is closed. */
function show(result: ReturnType<typeof stutters>): Promise<void> {
  return new Promise(closed => {
    const dialog: HTMLDialogElement = element('dialog', element('div', element('h2', 'Stutter check'), button('Close', () => dialog.close())), ...lines(result));
    // A tap on the text leaves the focus on the page, whose keys work on the fire.
    const keep = (e: Event): void => e.stopPropagation();
    dialog.id = 'stutters';
    dialog.setAttribute('aria-label', 'Stutter check');
    dialog.addEventListener('close', () => {
      window.removeEventListener('keydown', keep, true);
      dialog.remove();
      closed();
    });
    document.body.append(dialog);
    window.addEventListener('keydown', keep, true);
    dialog.showModal();
  });
}

/**
 * Records the loop once, then again each time someone asks, until they hide the check. `lost`
 * says whether the fire stopped for good, and `settle` puts tools away and focuses the fire.
 */
export async function checkStutter(record: (seconds: number) => Promise<Recording>, lost: () => boolean, settle: () => void): Promise<void> {
  const style = element('style', CSS), note = element('div');
  note.id = 'stutter';
  note.setAttribute('role', 'status');
  document.head.append(style);
  document.body.append(note);
  const ask = (said: string, ...labels: string[]): Promise<string> => new Promise(answer => {
    note.replaceChildren(said, ...labels.map(label => button(label, () => {
      settle();
      note.replaceChildren();
      answer(label);
    })));
  });
  for (let again = true; again;) {
    note.textContent = `Checking for stutter for ${SECONDS} s`;
    const result = await record(SECONDS).then(stutters, () => undefined);
    if (lost()) break;
    if (result) {
      // The result never opens by itself: a finger may be at work in the fire.
      await ask('', 'Show stutter check');
      await show(result);
    }
    again = await ask(result ? '' : 'The check could not start.', 'Check again', 'Hide') === 'Check again';
  }
  note.remove();
  style.remove();
}
