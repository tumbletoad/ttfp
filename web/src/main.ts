// TT Fireplace fills the browser window with a fire simulated and lit on the GPU.
// This file starts the GPU, paces the fire to the display, takes the keys and touches,
// and keeps the frame rate on slower hardware by easing the resolution down.

import { awake } from './awake';
import { BED_SURFACE, BED_TOP, VIEW_HEIGHT } from './camera';
import { calmly } from './calmly';
import { controls, fresh, KNOBS } from './controls';
import { Fire, type SavedFire, type Tending } from './fire';
import { type Firework, FIREWORKS } from './fireworks';
import { Governor, recoveryLevel } from './govern';
import { DT, sampleSteps } from './grid';
import { Kernels } from './volume';
import type { Params } from './life';
import { Meter } from './meter';
import { batch, FPS, type Fps, rateCap, Refresh } from './pace';
import { FLAT, LABEL, TALL, UI_SIZES, type UiSize, fit, hits } from './size';
import { cpu } from './profile';
import { type Action, type Problem, tending } from './tend';
import { type RecordState, type Recording, Recorder, summary } from './record';
import { BRIGHTNESS, type Brightness, PACKED_HDR, Renderer } from './render';
import { type Key, seedOf } from './rng';
import { canWidenPile, type Opening, type V3, type WoodKind } from './scene';
import { Thermometer } from './thermo';
import { Speaker, type SoundSettings } from './speaker';
import { checkStutter } from './stutter';
import { Timber } from './timber';
import { INSIDE, type Method, type Passes, type Report, Timing } from './timing';
import { updates } from './updates';

/** Render scales and grid rows the governor steps through, best first. */
const LEVELS: { scale: number; rows: number }[] = [
  { scale: 1, rows: 384 },
  { scale: 0.85, rows: 384 },
  { scale: 0.75, rows: 320 },
  { scale: 0.75, rows: 256 },
  { scale: 0.6, rows: 256 },
  { scale: 0.6, rows: 192 },
  { scale: 0.5, rows: 128 },
];
const PAGE_VERSION = document.documentElement.dataset.version!;
const preview = document.documentElement.hasAttribute('data-preview');
const STORE = preview ? 'ttfp-web-preview' : 'ttfp-web';
const KEPT = STORE + '-fire';
const RETRY = STORE + '-retry';
const preferences = (): Storage => preview ? sessionStorage : localStorage;
/** How long the cue stays after the mouse moves, and the tiles after a tap, ms. */
const MOUSE_REST = 1200;
const TOOLS_REST = 8000;
/** How long the rack of fireworks stays bright, ms. */
const RACK_REST = 3500;
/** The menu button, or the key beside the bare readings, and its gap, at the text's own size. */
const OFF = 50;

const query = new URLSearchParams(location.search);
const canvas = document.querySelector('canvas') as HTMLCanvasElement;
const panel = document.querySelector<HTMLDialogElement>('#panel')!;
const paused = document.querySelector<HTMLDialogElement>('#paused')!;
const photo = paused.querySelector<HTMLAnchorElement>('#photo')!;
const play = paused.querySelector<HTMLButtonElement>('#resume')!;
const step = paused.querySelector<HTMLButtonElement>('#step')!;
const keepOn = panel.querySelector<HTMLInputElement>('[name=awake]')!;
/** Seconds the coals hold the screen after the last flame. */
const AFTERGLOW = 300;
let out = false;
const keepAwake = awake(() => keepOn.checked && !canvas.hidden && !out && !paused.open, navigator.wakeLock);

const QUALITIES = ['auto', 'high', 'medium', 'low'] as const;
type Quality = (typeof QUALITIES)[number];
const METER = ['on', 'off'] as const;

/** The address's value of `key` if it is one of `all`. */
function chosen<T extends string>(key: string, all: readonly T[]): T | undefined {
  const v = query.get(key);
  return all.find((a) => a === v);
}

/** Keep the tending choices and display settings between fires. */
interface Stored extends Partial<Params>, SoundSettings {
  level?: number;
  /** The level Auto last settled at. */
  settled?: number;
  /** The same while the machine ran on its battery. */
  unplugged?: number;
  fps?: Fps;
  quality?: Quality;
  brightness?: Brightness;
  meter?: boolean;
  awake?: boolean;
  ui?: UiSize;
  tending?: Tending;
  /** The kind of firework last in hand. */
  firework?: Firework;
  /** Devices lost in a row, each followed by a reload a level lower. */
  losses?: number;
  /** Different losses can leave the same count and level. */
  lossId?: string;
}
const STORED = ['level', 'settled', 'unplugged', 'fps', 'quality', 'brightness', 'meter', 'awake', 'ui', 'tending', 'firework', 'sound', 'volume', ...KNOBS, 'losses', 'lossId'] as const;
/** Reloads after losing the device before the page gives up and says so. */
const MOST_RECOVERIES = 2;
/** How long the fire must burn after a reload before losing the device counts afresh, seconds. */
const RECOVERED = 60;

/** The level each fixed quality keeps. Auto lets the governor choose. */
const QUALITY_LEVEL: Record<Exclude<Quality, 'auto'>, number> = { high: 0, medium: 2, low: 4 };

function load(): Stored {
  try {
    const all = JSON.parse(preferences().getItem(STORE) ?? '{}') as Record<string, unknown>;
    const stored = Object.fromEntries(STORED.filter((k) => k in all).map((k) => [k, all[k]])) as Stored;
    if (!QUALITIES.some(q => q === stored.quality)) delete stored.quality;
    if (!BRIGHTNESS.some(b => b === stored.brightness)) delete stored.brightness;
    if (!FPS.some(f => f === stored.fps)) delete stored.fps;
    if (!FIREWORKS.some(f => f === stored.firework)) delete stored.firework;
    if (typeof stored.meter !== 'boolean') delete stored.meter;
    if (!Number.isInteger(stored.level)) delete stored.level;
    for (const key of ['settled', 'unplugged'] as const) if (!LEVELS.some((_, i) => i === stored[key])) delete stored[key];
    if (!Number.isSafeInteger(stored.losses) || (stored.losses ?? 0) < 0) delete stored.losses;
    if (typeof stored.lossId !== 'string') delete stored.lossId;
    return stored;
  } catch {
    return {};
  }
}

/**
 * Saves `change` over what is stored, and drops what an older version stored beside it.
 * Says whether it was stored: private windows may refuse storage, and the fire burns the
 * same without it.
 */
function save(change: Stored, current = load()): boolean {
  try {
    preferences().setItem(STORE, JSON.stringify({ ...current, ...change }));
    if (preview && change.lossId) sessionStorage.setItem(RETRY, PAGE_VERSION);
    return true;
  } catch {
    return false;
  }
}

/** The fire this tab last burned, for a reload or a tab the browser put away. */
interface Kept {
  version: string;
  seed: Key;
  params: Params;
  fire: SavedFire;
}

function takeKept(): Kept | undefined {
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEPT) ?? 'null') as Kept | null;
    // Take it once. If it cannot burn, the next reload lights a fresh fire.
    sessionStorage.removeItem(KEPT);
    if (kept?.version === PAGE_VERSION) return kept;
  } catch { /* A private window may refuse storage. */ }
}

// TypeScript's DOM types leave this one out, and so do some browsers.
declare global {
  interface Window {
    documentPictureInPicture?: {
      readonly window: Window | null;
      requestWindow(size: { width: number; height: number }): Promise<Window>;
    };
  }
}

function clearPhoto(): void {
  if (photo.hasAttribute('href')) URL.revokeObjectURL(photo.href);
  photo.removeAttribute('href');
}

function closePhoto(): void {
  clearPhoto();
  paused.close();
}

function fail(why: string, next?: string): void {
  window.documentPictureInPicture?.window?.close();
  document.getElementById('lighting')?.remove();
  const m = document.getElementById('message') as HTMLDivElement;
  m.hidden = false;
  const detail = m.querySelector('.why');
  if (detail) detail.textContent = why;
  if (next) m.querySelector('.next')!.textContent = next;
  canvas.hidden = true;
  if (paused.open) closePhoto();
  keepAwake();
  if (panel.open) panel.close();
}

function randomSeed(): Key {
  const a = new Uint32Array(2);
  crypto.getRandomValues(a);
  return [a[0], a[1]];
}

async function start(): Promise<void> {
  // Only an automatic graphics retry carries the preview across a reload.
  // Dropping its loss count could leave a failing device reloading forever.
  if (preview) {
    try {
      const retry = sessionStorage.getItem(RETRY) === PAGE_VERSION;
      sessionStorage.removeItem(RETRY);
      if (!retry) {
        sessionStorage.removeItem(STORE);
        sessionStorage.removeItem(KEPT);
      }
    } catch { /* The fire also runs without storage. */ }
  }
  if (!('gpu' in navigator)) {
    fail('WebGPU is not available here.', 'Try the latest Chrome, Edge or Safari. If you opened a website, use its HTTPS address.');
    return;
  }
  // V can itself unlock audio while the graphics device is still starting up.
  let toggleAtStart = false;
  const earlyKey = (e: KeyboardEvent) => {
    if (e.key.toLowerCase() === 'v' && !e.repeat && !e.isComposing && !e.defaultPrevented && !e.ctrlKey && !e.metaKey && !e.altKey) {
      toggleAtStart = !toggleAtStart;
    }
  };
  window.addEventListener('keydown', earlyKey);
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) {
    fail('WebGPU found no graphics adapter.', 'Update your browser. On a computer, check that graphics acceleration is on and your graphics driver is up to date.');
    return;
  }
  const timed = adapter.features.has('timestamp-query');
  // `profile` times the stages inside each pass: by timestamps between them where the
  // browser has those, unless `profile=split`, else by a pass for each.
  const inside = timed && query.has('profile') && query.get('profile') !== 'split' && adapter.features.has(INSIDE);
  const method: Method | undefined = timed && query.has('profile') ? (inside ? 'inside' : 'split') : undefined;
  const requiredFeatures: GPUFeatureName[] = [];
  if (timed) requiredFeatures.push('timestamp-query');
  if (inside) requiredFeatures.push(INSIDE);
  if (adapter.features.has(PACKED_HDR)) requiredFeatures.push(PACKED_HDR);
  const device = await adapter.requestDevice({
    requiredFeatures,
    requiredLimits: {
      maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
      maxBufferSize: adapter.limits.maxBufferSize,
    },
  });
  const stored = load();
  // Another tab giving up cannot grant this visit extra retries.
  let priorLosses = stored.losses ?? 0;
  // Neither success nor giving up in this tab should clear another tab's retry.
  const clearRecovery = (current = load()): void => {
    if (current.lossId === stored.lossId && current.losses === stored.losses && current.level === stored.level) {
      save({ losses: 0, level: undefined, lossId: undefined }, current);
    }
  };
  let seedNumber = query.has('seed') ? Number(query.get('seed')) : null;
  // An address with a seed asks for that fire from the start.
  const keeps = seedNumber === null && !query.has('still');
  const kept = keeps ? takeKept() : undefined;
  let seed: Key = seedNumber !== null ? seedOf(seedNumber) : kept?.seed ?? randomSeed();
  const { params, keep: preferred } = controls(seed, query, stored, kept?.params);
  // The best level this visit may reach: the first, or after a lost device where the loss left it.
  const floor = recoveryLevel(stored, LEVELS.length - 1);
  let level = floor;
  // Display choices in the address hold for this visit only.
  let refresh = new Refresh();
  let override = chosen('fps', FPS) ?? stored.fps;
  let fps: Fps = override ?? 'uncapped';
  let cap = rateCap(fps);
  let quality: Quality = chosen('quality', QUALITIES) ?? stored.quality ?? 'auto';
  let brightness = chosen('brightness', BRIGHTNESS) ?? stored.brightness ?? 'normal';
  if (quality !== 'auto') level = Math.max(QUALITY_LEVEL[quality], floor);
  const pinnedRows = query.has('grid') ? Number(query.get('grid')) : undefined;
  const pinnedScale = query.has('scale') ? Number(query.get('scale')) : undefined;
  const governed = (): boolean => pinnedRows === undefined && pinnedScale === undefined && !query.has('still') && quality === 'auto';
  // A cap on the GPU's milliseconds per frame, below what the display's rate allows,
  // to keep a laptop cool: the quality steps down until the fire fits it.
  const budget = query.has('budget') ? Number(query.get('budget')) : undefined;
  const governor = new Governor(LEVELS, floor, stored.settled, stored.unplugged);
  // Only Chromium tells, and it keeps `charging` current. TypeScript's DOM types leave it out.
  let battery: { charging: boolean } | undefined;
  (navigator as { getBattery?(): Promise<{ charging: boolean }> }).getBattery?.().then(b => { battery = b; }, () => {});
  if (timed && governed() && budget === undefined) level = governor.start;
  const rowsNow = (): number => pinnedRows ?? LEVELS[level].rows;
  const scaleNow = (): number => pinnedScale ?? LEVELS[level].scale;
  const limited = floor > 0 && (pinnedRows === undefined || pinnedScale === undefined);

  const format = navigator.gpu.getPreferredCanvasFormat();
  const context = canvas.getContext('webgpu') as GPUCanvasContext;
  context.configure({ device, format, alphaMode: 'opaque' });
  const timing = timed ? new Timing(device, method) : undefined;
  const digits = document.getElementById('meter') as HTMLCanvasElement;
  const meter = new Meter(digits);
  const timeAlways = query.has('timing') || query.has('profile') || __DEV__;
  const help = document.getElementById('untimed')!;
  help.hidden = !limited && timing !== undefined;
  if (limited) {
    help.textContent = 'A graphics problem limits quality for this visit.' +
      (preview ? '' : ' You can still choose a setting for later visits.') +
      (timing ? '' : ' Auto keeps the current quality on this device.');
  }
  help.closest('details')!.open = !help.hidden;
  // Passes are timed for the meter, when asked for, and for the governor while it
  // chooses the quality or keeps to a budget.
  const timeWhenWanted = (): void => {
    if (!timing) return;
    const on = meter.shown || timeAlways || budget !== undefined || governed();
    if (on && !timing.enabled) timing.forget();
    timing.enabled = on;
  };
  // The record of the loop that `record` keeps, while one runs.
  let rec: Recorder | undefined;
  const recordLimit = (): void => {
    const asked = quality === 'auto' ? 0 : QUALITY_LEVEL[quality];
    if (limited && floor > asked) {
      rec?.change({
        kind: 'error',
        message: `a device lost on an earlier visit limits quality to level ${floor} or worse (0 is the best), while ${quality} requests level ${asked}`,
      });
    }
  };
  let meterAt = 0;
  const showMeter = (on: boolean): void => {
    meter.show(on);
    // The next frame draws the present rate.
    meterAt = 0;
    timeWhenWanted();
    // The meter decides whether a fixed quality's frames are timed.
    rec?.change({ kind: 'state', ...state() });
  };
  // The address's meter holds for the visit, and is not stored.
  const meterAsked = chosen('meter', METER);
  showMeter(meterAsked ? meterAsked === 'on' : (stored.meter ?? false));

  const staged = method && timing;
  const passes: Passes = {
    compute(encoder, label) {
      const pass = encoder.beginComputePass({ label, timestampWrites: timing?.pass(label) });
      staged?.began(encoder, pass);
      return pass;
    },
    render(encoder, label, view) {
      const pass = encoder.beginRenderPass({
        label, timestampWrites: timing?.pass(label), colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
      });
      staged?.began(encoder, pass, true);
      return pass;
    },
    stage: staged ? (pass, name) => staged.stage(pass, name) : (pass) => pass,
  };

  /** Where the fire is on show: the page, or a small window that floats above the others. */
  let view: Window = window;
  const size = (s = scaleNow()): [number, number] => {
    const dpr = view.devicePixelRatio || 1;
    const w = canvas.clientWidth * dpr;
    const h = canvas.clientHeight * dpr;
    // The browser crops a picture of another shape, so the limits must keep the window's.
    const k = Math.min(s, 7680 / w, 4320 / h);
    return [Math.max(Math.round(w * k), 16), Math.max(Math.round(h * k), 16)];
  };

  let lost = false;
  let sound: Speaker | undefined;
  const speaker = document.querySelector<HTMLButtonElement>('#speaker')!;
  const probe = document.querySelector<HTMLButtonElement>('#probe')!;
  const thermo = new Thermometer(device, document.querySelector('#thermo')!, document.querySelector('#thermo-said')!,
    on => {
      probe.setAttribute('aria-pressed', String(on));
      document.body.classList.toggle('measuring', on);
    });
  device.addEventListener('uncapturederror', (e) => rec?.change({ kind: 'error', message: (e as GPUUncapturedErrorEvent).error.message }));
  device.lost.then((info) => {
    lost = true;
    sound?.close();
    thermo.toggle(false);
    console.error(`WebGPU device lost: ${info.reason} ${info.message}`);
    rec?.change({ kind: 'error', message: `device lost: ${info.reason} ${info.message}` });
    void rec?.close();
    if (info.reason === 'destroyed' || query.has('still')) {
      fail('The graphics device stopped.');
      return;
    }
    // Start again one level lower, so a device that could not keep up gets a lighter
    // load, a few times at most, and not again from the lowest level.
    const current = load();
    const losses = Math.max(priorLosses, current.losses ?? 0) + 1;
    if (losses > MOST_RECOVERIES || level >= LEVELS.length - 1) {
      clearRecovery(current);
      fail('The graphics device stopped, and the fire could not restart by itself.');
      return;
    }
    // Without the count stored, every reload would look like the first.
    const retry = recoveryLevel(current, LEVELS.length - 1, level + 1);
    if (!save({ level: retry, losses, lossId: crypto.randomUUID() }, current)) {
      fail('The graphics device stopped, and the fire could not restart by itself.');
      return;
    }
    location.reload();
  });

  cpu?.open('pipelines/wood');
  const wood = Timber.create(device);
  cpu?.close();
  cpu?.open('pipelines/solver');
  const solve = Kernels.create(device);
  cpu?.close();
  cpu?.open('pipelines/render');
  const render = Renderer.create(device, format, wood, brightness);
  cpu?.close();
  cpu?.open('pipelines/wait');
  const [renderer, kernels] = await Promise.all([render, solve]);
  cpu?.close();
  if (lost) return;

  let [w, h] = size();
  canvas.width = w;
  canvas.height = h;
  // Moving wood can cost more than the solver. Include it in the governor's frame.
  kernels.timeEvent = timing?.event;
  renderer.timeEvent = timing?.event;
  renderer.resize(w, h);
  thermo.resize(w, h);
  let fire!: Fire;
  const choices = panel.querySelector('form')!.elements;
  const mode = choices.namedItem('feed') as RadioNodeList;
  const amount = choices.namedItem('load') as RadioNodeList;
  const stock = choices.namedItem('stock') as RadioNodeList;
  const hours = choices.namedItem('hours') as RadioNodeList;
  const clear = panel.querySelector<HTMLInputElement>('[name=clear]')!;
  const recipe = panel.querySelector('#recipe')!;
  if (stored.tending) {
    mode.value = stored.tending.autoFeed === false ? 'manual' : 'auto';
    if (typeof stored.tending.target === 'string') amount.value = stored.tending.target;
    if (typeof stored.tending.autoKind === 'string') stock.value = stored.tending.autoKind;
    clear.checked = stored.tending.clearSpent !== false;
  }
  const option = (name: string) => panel.querySelector<HTMLInputElement>(`[name=${name}]:checked`)!.parentElement!.textContent!.trim();
  const showRecipe = (): void => {
    const left = fire.supplyMinutes;
    const timer = left === Infinity ? '' : left ? `\n${left} min left` : '\nTimer ended';
    const text = `${option('load')} · ${option('stock')}${timer}`;
    if (recipe.textContent !== text) recipe.textContent = text;
  };
  const supply = (): Tending => {
    return { autoFeed: mode.value === 'auto', target: amount.value as Tending['target'],
      autoKind: stock.value as Tending['autoKind'], clearSpent: clear.checked, hours: Number(hours.value) };
  };
  const bar = document.querySelector<HTMLElement>('#bar')!;
  const held = document.querySelector<HTMLElement>('#held')!;
  const lay = held.querySelector<HTMLButtonElement>('#lay')!;
  // Its words can wrap. What hangs below it goes down with them.
  new ResizeObserver(() => { if (held.offsetHeight) document.documentElement.style.setProperty('--held', held.offsetHeight + 'px'); }).observe(held);
  const intent = document.querySelector<HTMLButtonElement>('#intent')!;
  const cueText = intent.querySelector('span')!;
  let cue = '';
  /** The tool's label makes room for a problem and keeps its ×. A button that has the focus only goes out of sight. */
  const showCue = (problem?: string): void => {
    cueText.textContent = problem ?? cue;
    held.classList.toggle('failed', !!problem);
    lay.classList.toggle('said', !!problem);
  };
  const said = document.querySelector('#tend-said')!;
  const pieces = bar.querySelectorAll<HTMLButtonElement>('[data-piece]');
  const tools = Array.from(bar.querySelectorAll<HTMLButtonElement>('[data-piece], [data-tool]'));
  const actionOf = (tile: HTMLElement) => (tile.dataset.piece ?? tile.dataset.tool) as Action;
  // Use the tile drawing for both the native pointer and the arrow-key sight.
  // The small cross marks the exact hit, clear of the tool and the cut line.
  const cursors = new Map<Action | Firework, string>();
  const rack = document.querySelector<HTMLElement>('#rack')!;
  const kinds = Array.from(rack.querySelectorAll<HTMLButtonElement>('button'));
  const fireworkOf = (tile: HTMLElement) => tile.dataset.firework as Firework;
  for (const tile of [...tools, ...kinds]) {
    const action = tile.dataset.firework ? fireworkOf(tile) : actionOf(tile);
    if (action !== 'move' && action !== 'chop' && action !== 'sweep' && !tile.dataset.firework) continue;
    const paths = tile.querySelector('svg')!.innerHTML;
    const image = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" fill="none" stroke-linecap="round" stroke-linejoin="round">
      <path d="M2 6h8M6 2v8" stroke="#1b1009" stroke-width="4"/>
      <path d="M2 6h8M6 2v8" stroke="white" stroke-width="2"/>
      <g transform="translate(9 9) scale(.5)">
        <g stroke="#1b1009" stroke-width="7">${paths}</g>
        <g stroke="#ffdfa5" stroke-width="3.5">${paths}</g>
      </g></svg>`;
    cursors.set(action, `url("data:image/svg+xml,${encodeURIComponent(image)}")`);
  }
  // Each tile lists its number and any letter.
  const toolKeys = new Map(tools.flatMap(b => b.getAttribute('aria-keyshortcuts')!.toLowerCase().split(' ').map(key => [key, actionOf(b)] as const)));
  let notice = 0;
  const PROBLEMS: Record<Problem | 'unseen', [cue: string, said: string]> = {
    full: ['Hearth full', 'Hearth full. Remove a piece first.'],
    short: ['Too short to chop', 'That piece is too short to chop.'],
    many: ['Enough for now', 'The hearth has enough fireworks. Let some burn first.'],
    cool: ['Too cool to light. Try the blowtorch', 'It lies too cool to light. Use the blowtorch, or lay it closer to the flames.'],
    unseen: ['Cannot draw fireworks here', 'This browser cannot draw the fireworks.'],
  };
  /** The rack of fireworks fades once nobody has touched anything for a while. */
  let calm = 0;
  const stirRack = (): void => {
    if (rack.hidden) return;
    rack.classList.remove('quiet');
    clearTimeout(calm);
    calm = window.setTimeout(() => rack.classList.add('quiet'), RACK_REST);
  };
  for (const event of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'focusin']) window.addEventListener(event, stirRack, { capture: true, passive: true });
  /** The names of the outer kinds stay inside a narrow window. */
  const fitNames = (): void => {
    if (!rack.hidden) for (const k of kinds) {
      const middle = rack.offsetLeft + k.offsetLeft + k.offsetWidth / 2, reach = k.querySelector<HTMLElement>('.tip')!.offsetWidth / 2 + 6;
      k.style.setProperty('--aside', Math.max(reach, Math.min(innerWidth - reach, middle)) - middle + 'px');
    }
  };
  const showRack = (on: boolean): void => {
    for (const k of kinds) {
      const chosen = fireworkOf(k) === hands.charge;
      k.setAttribute('aria-checked', String(chosen));
      k.tabIndex = chosen ? 0 : -1;
    }
    if (on === !rack.hidden) return;
    if (!on && rack.contains(document.activeElement)) canvas.focus();
    rack.hidden = !on;
    fitNames();
    stirRack();
  };
  const complain = (problem: keyof typeof PROBLEMS): void => {
    clearTimeout(notice);
    // Without a tool in hand the whole message shows by itself.
    said.classList.toggle('said', !held.hidden);
    showCue(PROBLEMS[problem][0]);
    said.textContent = PROBLEMS[problem][1];
    notice = window.setTimeout(() => {
      said.textContent = '';
      said.classList.add('said');
      showCue();
    }, problem === 'cool' || problem === 'unseen' ? 5000 : 2400);
  };
  let rehearsed: Promise<void> | undefined;
  /** Get ready while the hand still chooses, so the first firework does not stutter. */
  const rehearse = (): Promise<boolean> => {
    void fire.sound?.rehearse();
    rehearsed ??= calmly(fire.rehearse());
    return renderer.prepareShow();
  };
  /** Fireworks that cannot be drawn leave again, rather than burn unseen. */
  const readyShow = async (): Promise<void> => {
    if (await rehearse() || lost) return;
    if (hands.armed === 'firework') hands.cancel();
    fire.fireworks.clear();
    complain('unseen');
  };
  const hands = tending(canvas, bar.querySelector<HTMLElement>('#sweep')!, [...pieces, ...kinds], () => fire, () => !panel.open && (!thermo.on || !!hands.armed || hands.busy) && view === window, (action, kind, problem) => {
    if (problem) return complain(problem);
    clearTimeout(notice);
    said.classList.add('said');
    const lighting = action === 'firework';
    if (lighting) {
      void readyShow();
      if (stored.firework !== hands.charge) save({ firework: stored.firework = hands.charge });
    }
    showRack(lighting);
    for (const b of tools) b.setAttribute('aria-pressed', String(actionOf(b) === action));
    const cursor = action && cursors.get(lighting ? hands.charge : action);
    document.body.classList.toggle('wood-tool', !!cursor);
    document.body.style.setProperty('--wood-cursor', cursor ?? '');
    held.hidden = !action;
    lay.hidden = action !== kind && !lighting;
    cue = action === 'water' ? 'Spray water' : action === 'fuel' ? 'Spray fuel' :
      action === 'torch' ? 'Blowtorch' : action === 'sweep' ? 'Remove wood' :
      action === 'chop' ? 'Chop a log' : action === 'move' ? (hands.lifting ? 'Set wood down' : 'Pick up wood') :
      lighting ? kinds.find(k => fireworkOf(k) === hands.charge)!.textContent!.trim() : 'Place ' + kind;
    showCue();
    said.textContent = action === 'move' ? cue + '. Tap a spot or aim with the arrows and press Enter. Escape cancels.' :
      action === 'sweep' && remote ? 'Tap OK to remove one piece. Then press Down to aim again or OK to exit.' :
      action === 'sweep' ? 'Drag to remove wood or hold Enter and use the arrows. Release to stop.' :
      lighting ? cue + '. Tap the hearth or aim with the arrows and press Enter. N chooses the next kind. Escape puts them away.' :
      action ? cue + ' on the hearth. Aim with arrows and press Enter. Escape cancels.' : '';
  }, () => {
    // Sample the moving strip once per stroke segment.
    if (!thermo.on || !thermo.slim) return at => thermo.hides(at.x / VIEW_HEIGHT, 1 - at.y / VIEW_HEIGHT);
    const box = document.getElementById('lcd')!.getBoundingClientRect();
    const unit = innerHeight / VIEW_HEIGHT, mid = innerWidth / 2, bottom = innerHeight;
    return at => {
      const x = mid + at.x * unit, y = bottom - at.y * unit;
      return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
    };
  });

  if (stored.firework) hands.charge = stored.firework;

  const light = (start: SavedFire | Opening = 'stack'): void => {
    cpu?.open('light');
    governor.reset();
    const first = !fire;
    fire?.destroy();
    fire = new Fire(kernels, renderer, passes, seed, rowsNow(), params, start);
    // A kept pile can hold some that still wait for a flame.
    if (fire.fireworks.active) void readyShow();
    sound?.update(true);
    // Keep each pile's time left, even if the other fire had a different timer.
    if (typeof start !== 'string') hours.value = String(start.wood.lasts);
    fire.tending = supply();
    if (mode.value === 'manual' && !fire.scene.logs.length) {
      // On bare coals a twig catches first. Have A add it, without holding one.
      hands.select('twig');
      hands.select();
    }
    rec?.change({ kind: 'relight', key: [seed[0], seed[1]], opening: fire.opening, params: { ...params }, hours: fire.tending.hours });
    thermo.reset();
    fire.beforeStep = hands.sample;
    // Open on the dark, like the first shot of a film. The page was dark long enough before its first fire.
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      canvas.animate({ opacity: [0, 1] }, first ? { duration: 450, easing: 'ease-out' } : 1000);
    }
    cpu?.close();
  };
  // Anything the device turns down while the fire is laid out stops the page with the
  // message, rather than leaving it to run without a picture.
  device.pushErrorScope('validation');
  light(kept?.fire);
  const refused = await device.popErrorScope();
  if (lost) return;
  if (refused) throw new Error(`The graphics device turned down the fire: ${refused.message}`);

  // ---- Tending and display ----
  const gear = document.querySelector<HTMLButtonElement>('#gear')!;
  const showUpdate = updates(gear, PAGE_VERSION, preview);
  const menu = document.querySelector<HTMLButtonElement>('#menu')!;
  const fpsChoice = choices.namedItem('fps') as RadioNodeList;
  const qualityChoice = choices.namedItem('quality') as RadioNodeList;
  const brightnessChoice = choices.namedItem('brightness') as RadioNodeList;
  const uiChoice = choices.namedItem('ui') as RadioNodeList;
  const showStats = panel.querySelector<HTMLInputElement>('[name=meter]')!;
  const tabs = Array.from(panel.querySelectorAll<HTMLButtonElement>('[role=tab]'));
  const pages = panel.querySelectorAll<HTMLElement>('[role=tabpanel]');
  const links = panel.querySelector<HTMLElement>('#links')!;

  const toolbar = [...tools, probe, speaker];
  const tiles = [...toolbar, gear];
  let uiSize = UI_SIZES.find(s => s === stored.ui) ?? 100;
  let roomy = false;
  let zone = 0;
  /** Whether a mouse is at the top of the window. It holds the tiles for as long as it stays. */
  let over = false;
  /** Whether a tap called the tiles. A finger does not leave, so this lapses. */
  let called = false;
  const showTools = (): void => {
    document.body.classList.toggle('tools', !paused.open && (panel.open ? roomy : over || called || tiles.some(t => t.matches(':focus-visible'))));
  };
  const sizeUi = () => {
    const safe = getComputedStyle(digits);
    const { ui, tile, gap, inset, side, rows, roomy: room, panel, probe, flat, bare, lines, strip, bottom, legend, legendTop, sparse, cramped, crowded, beneath, rack: rackTile, columns, meter: scale } = fit(innerWidth - parseFloat(safe.left) - parseFloat(safe.marginRight), innerHeight, uiSize, meter.shown);
    const style = document.documentElement.style;
    style.setProperty('--ui', String(ui));
    style.setProperty('--tile', tile + 'px');
    style.setProperty('--gap', gap + 'px');
    style.setProperty('--inset', inset + 'px');
    style.setProperty('--side', side + 'px');
    style.setProperty('--rows', String(rows));
    bar.classList.toggle('wrap', rows > 1);
    bar.classList.toggle('narrow', rows > 2);
    bar.classList.toggle('tight', rows > 3);
    style.setProperty('--rack', rackTile + 'px');
    style.setProperty('--columns', String(columns));
    rack.classList.toggle('rows', columns < kinds.length);
    document.body.classList.toggle('roomy', roomy = room);
    document.body.classList.toggle('crowded', crowded);
    document.body.classList.toggle('beneath', beneath);
    style.setProperty('--panel-scale', String(panel));
    style.setProperty('--probe-scale', String(probe));
    document.body.classList.toggle('flat', flat);
    document.body.classList.toggle('cramped', cramped);
    document.body.classList.toggle('sparse', sparse);
    document.body.classList.toggle('stacked', lines > 0);
    document.body.classList.toggle('tiny', lines > 1);
    // A notch pushes down everything at the top.
    const notch = parseFloat(safe.top), top = Math.max(inset, notch), figures = notch + 50 * scale;
    const label = (beneath && meter.shown ? figures + 6 : top) + LABEL + 2;
    const below = Math.max(0, parseFloat(safe.marginBottom) - 10);
    // The meter's figures use the first 300 px of its canvas. In a narrow window the menu goes below them.
    const lower = meter.shown && 300 * scale + 8 > innerWidth - side - 48 * ui;
    document.body.classList.toggle('below', lower);
    // Beside or above the readings a finger finds the key that puts them away.
    const finger = !document.body.classList.contains('mouse');
    // The tiles drop in over the top fifth, or a little past themselves in a short window.
    const foot = bar.offsetTop + bar.offsetHeight;
    zone = Math.max(innerHeight / 5, foot + 12);
    style.setProperty('--zone', zone + 'px');
    const under = (finger ? label + 8 : Math.max(label + 8, zone)) + Math.ceil(kinds.length / columns) * (rackTile + 4) + 6;
    const space = { w: innerWidth, h: innerHeight, ui, tiles: bottom, label, rack: under, hover: !finger }, [across, high] = flat ? FLAT : TALL;
    const key = OFF * ui, beside = strip[0] + key + 12 <= innerWidth;
    document.body.classList.toggle('beside', beside);
    let menu = finger ? { wide: side + key, low: (lower ? figures : top) + 52 * ui } : undefined;
    const instrument = { ...space, across: across * probe, high: high * probe, foot: 0, slim: false, menu };
    const readings = { ...space, across: strip[0] + (finger && beside ? key : 0), high: strip[1] + below + (finger && !beside ? key : 0), foot: 4 + below, slim: true, menu };
    // Where they cannot make room for the menu, the meter does, and the menu takes its least size.
    // The key above the readings goes next to it.
    const low = !bare && hits(instrument) || hits(readings);
    document.body.classList.toggle('low', low);
    if (low) {
      menu = { wide: side + (beside ? 1 : 2) * OFF, low: top + 40 };
      if (!beside) readings.high -= key;
    }
    thermo.layout(bare, { ...instrument, menu }, { ...readings, menu });
    if (thermo.slim && document.activeElement?.closest('#triggers')) canvas.focus();
    style.setProperty('--legend', legend + 'px');
    style.setProperty('--legend-top', legendTop + 'px');
    meter.place(scale);
    style.setProperty('--meter-bottom', `calc(env(safe-area-inset-top) + ${digits.style.height})`);
    fitNames();
    // Names hang below the last row, so they cover no tile, and stay inside the window.
    for (const t of tiles) {
      const from = t === gear ? { offsetLeft: 0, offsetTop: 0 } : bar;
      const middle = from.offsetLeft + t.offsetLeft + t.offsetWidth / 2;
      const reach = t.querySelector<HTMLElement>('.tip')!.offsetWidth / 2 + 8;
      const inside = Math.max(parseFloat(safe.left) + reach, Math.min(innerWidth - parseFloat(safe.marginRight) - reach, middle));
      t.style.setProperty('--aside', inside - middle + 'px');
      t.style.setProperty('--below', foot - from.offsetTop - t.offsetTop - t.offsetHeight + 'px');
    }
    // A new size can take the room above open settings, or give it back.
    showTools();
  };
  sizeUi();
  window.addEventListener('resize', sizeUi);
  // The settings let two fingers zoom the page. Once zoomed, the fire has to let them zoom back.
  const lens = window.visualViewport;
  const zoom = (): void => { document.body.classList.toggle('zoomed', !!lens && lens.scale > 1.01); };
  zoom();
  lens?.addEventListener('resize', zoom);

  let idleTimer = 0;
  const hideControls = (): void => {
    clearTimeout(idleTimer);
    called = false;
    document.body.classList.remove('controls');
    showTools();
  };
  // A mouse calls the tiles by moving up, so its cue only tells. A finger or a remote needs one to press.
  const useMouse = (on: boolean): void => {
    if (on === document.body.classList.contains('mouse')) return;
    document.body.classList.toggle('mouse', on);
    sizeUi();
  };
  useMouse(matchMedia('(hover: hover)').matches);
  const touchOnly = matchMedia('(hover: none) and (pointer: coarse)');
  let typed = false;
  const showKeys = (): void => { document.body.classList.toggle('keyless', touchOnly.matches && !typed); };
  showKeys();
  touchOnly.addEventListener('change', showKeys);
  const wake = (tools = false, rest = tools ? TOOLS_REST : MOUSE_REST): void => {
    if (panel.open || paused.open) return;
    called = tools;
    document.body.classList.add('controls');
    showTools();
    clearTimeout(idleTimer);
    if (!over) idleTimer = window.setTimeout(hideControls, rest);
  };
  /** The mouse is gone, or may be. Its next move tells. */
  const leave = (): void => {
    over = false;
    hideControls();
  };
  // Behind the settings or a photo the mouse can stay at the top or go there.
  const uncover = (): void => { if (over) wake(); else showTools(); };
  paused.addEventListener('close', uncover);
  // One tile shows its name: the one the mouse or the focus reached last.
  let hovered: HTMLElement | undefined;
  const name = (moved: boolean): void => {
    const focused = tiles.find(t => t.matches(':focus-visible'));
    const named = moved ? hovered ?? focused : focused ?? hovered;
    for (const t of tiles) t.classList.toggle('named', t === named);
  };
  for (const t of tiles) {
    t.addEventListener('pointerenter', e => {
      if (e.pointerType === 'touch') return;
      hovered = t;
      name(true);
    });
    t.addEventListener('pointerleave', () => {
      if (hovered === t) hovered = undefined;
      name(true);
    });
  }
  for (const event of ['focusin', 'focusout']) window.addEventListener(event, () => queueMicrotask(() => {
    showTools();
    name(false);
  }));
  // Tab stops at the tiles once. The arrows move between them from there.
  bar.addEventListener('focusin', e => { for (const t of toolbar) t.tabIndex = t === e.target ? 0 : -1; });
  for (const t of toolbar) t.tabIndex = t === pieces[0] ? 0 : -1;
  const choose = (action: Action, keyboard: boolean) => {
    if (hands.busy) return;
    panel.close();
    hands.select(action, keyboard);
    canvas.focus();
  };
  /** The thermometer starts in hand, so another tool goes away first. From then on both stay as they are. */
  const measure = (step: () => void): void => {
    if (!thermo.on) hands.cancel();
    step();
    if (!panel.open) canvas.focus();
  };
  // A double tap can bring a tile under the finger halfway through the gesture.
  // Ignore only that second tap. Repeated presses on visible wood must all count.
  let reveal: MouseEvent | undefined;
  window.addEventListener('click', e => {
    const first = reveal;
    reveal = undefined;
    if (first && e.detail && e.pointerType !== 'mouse' && e.timeStamp - first.timeStamp < 350 &&
        Math.hypot(e.clientX - first.clientX, e.clientY - first.clientY) < 16 &&
        tiles.some(tile => tile.contains(e.target as Node))) e.stopPropagation();
  }, true);
  // With the thermometer or a tool in hand a tap on the fire works there, so a finger gets a button for the tiles.
  menu.addEventListener('click', e => {
    reveal = e;
    wake(true);
    if (e.detail) canvas.focus();
    else tiles.find(t => !t.tabIndex)!.focus();
  });
  let touched = false;
  let between = false;
  /** Whether the last press began with a tool in hand. The press itself can put it away. */
  let working = false;
  window.addEventListener('pointerdown', e => {
    if (!e.isPrimary) return;
    touched = e.pointerType !== 'mouse';
    working = !!hands.armed;
    // Chrome can retarget a gap to a nearby tile, then move the click inside it.
    // Use the finger's original position so a gap never adds wood or changes the sound.
    between = touched && bar.contains(e.target as Node) && document.elementFromPoint(e.clientX, e.clientY) === bar;
    if (between) {
      e.stopPropagation();
      wake(true);
    }
  }, true);
  const use = (tile: HTMLButtonElement, e: MouseEvent): void => {
    if (between && e.detail) return;
    if (tile === speaker) {
      sound?.toggle();
      if (touched) wake(true);
      return;
    }
    // Each click on wood lays a piece. The one that ends a drag from the tile adds no second one.
    if (e.detail && tile.dataset.piece) {
      if (!hands.pulled) hands.shortcut(() => {
        hands.drop(tile.dataset.piece as WoodKind);
        canvas.focus();
      });
      if (touched) wake(true);
      return;
    }
    if (hands.busy) return;
    if (tile === probe) measure(() => thermo.cycle());
    else if (hands.armed === actionOf(tile)) {
      hands.cancel();
      canvas.focus();
    } else choose(actionOf(tile), !e.detail);
    // A finger needs the hearth clear. The cue above it names the choice.
    if (e.detail && touched) hideControls();
  };
  for (const tile of toolbar) tile.addEventListener('click', e => use(tile, e));
  for (const k of kinds) k.addEventListener('click', e => {
    if (!e.detail || !hands.pulled) hands.load(fireworkOf(k));
    canvas.focus();
  });
  tools.find(t => t.dataset.tool === 'firework')!.addEventListener('pointerenter', () => void rehearse(), { once: true });
  intent.addEventListener('click', () => {
    hands.cancel();
    canvas.focus();
  });
  lay.addEventListener('click', () => {
    hands.addWood();
    canvas.focus();
  });
  const selectTab = (index: number): void => {
    showRecipe();
    showForm();
    tabs.forEach((tab, i) => {
      tab.setAttribute('aria-selected', String(i === index));
      tab.tabIndex = i === index ? 0 : -1;
      pages[i].hidden = i !== index;
    });
    // Keep the links in the active tab's scroll area on short screens.
    pages[index].append(links);
    showUpdate(pages[index]);
    if (index === 2) {
      pages[2].querySelector('details[open]')?.removeAttribute('open');
      pages[2].scrollTop = 0;
    }
    tabs[index].focus();
  };
  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => selectTab(i));
    tab.addEventListener('keydown', e => {
      if (e.key === 'Home') selectTab(0);
      else if (e.key === 'End') selectTab(tabs.length - 1);
      else if (e.key === 'ArrowLeft') selectTab((i + tabs.length - 1) % tabs.length);
      else if (e.key === 'ArrowRight') selectTab((i + 1) % tabs.length);
      else return;
      e.preventDefault();
    });
  });
  const shape = panel.querySelector<HTMLDetailsElement>('#shape')!;
  const fitArea = (): void => {
    // Rounding the canvas can gain or lose a slot. Keep the row stable as Auto changes levels.
    const hidden = LEVELS.some(({ scale }) => !canWidenPile(...size(pinnedScale ?? scale)));
    if (hidden && document.activeElement?.matches('[name=spread]')) shape.querySelector('summary')!.focus();
    for (const el of shape.querySelectorAll<HTMLElement>('.heated')) el.hidden = hidden;
  };
  fitArea();
  for (const group of panel.querySelectorAll('details')) {
    group.addEventListener('toggle', () => {
      if (group.open) group.scrollIntoView({ block: group.name === 'help' ? 'start' : 'nearest' });
    });
  }
  // Show the range without rounding the fire's exact value. Only zero turns sparks off.
  const showKnobs = (): void => {
    for (const name of KNOBS) {
      const x = params[name];
      const low = name === 'sparks' ? x === 0 : x < 0.3;
      const radios = panel.querySelectorAll<HTMLInputElement>(`[name=${name}]`);
      const index = name === 'burn'
        ? [0.3, 0.5, 0.675].filter(step => x >= step).length
        : low ? 0 : x < 0.7 ? 1 : 2;
      radios[index].checked = true;
    }
  };
  const form = panel.querySelector('#form')!, pace = panel.querySelector('#pace')!;
  /** What the closed groups hold. */
  const showForm = (): void => {
    const sparks = option('sparks');
    form.textContent = `${option('chimney')} · ${sparks === 'Off' ? 'No' : sparks} sparks`;
    pace.textContent = option('quality') + (fpsChoice.value === 'uncapped' ? '' : ' · ' + option('fps'));
  };
  panel.querySelector('#reset-flames')!.addEventListener('click', () => {
    const current = load();
    for (const name of KNOBS) {
      delete preferred[name];
      delete current[name];
    }
    Object.assign(params, fresh(seed));
    save({}, current);
    rec?.change({ kind: 'params', ...params });
    showKnobs();
    showForm();
  });
  // How the pile was fed when the panel opened. A choice made there before a new fire is for the new one.
  let fed = mode.value;
  const openPanel = (shortcuts = false): void => {
    if (hands.busy) return;
    hands.cancel();
    if (!panel.open) {
      fed = mode.value;
      fire.stopStirring();
      hideControls();
      showKnobs();
      qualityChoice.value = quality;
      brightnessChoice.value = brightness;
      fpsChoice.value = fps;
      uiChoice.value = String(uiSize);
      showStats.checked = meter.shown;
      // Let the dialog restore focus before the next key, even if its close event comes later.
      // The keyboard returns to the Settings tile it came from, a pointer to the fire.
      if (!gear.matches(':focus-visible')) canvas.focus();
      panel.showModal();
      gear.setAttribute('aria-expanded', 'true');
      showTools();
    }
    selectTab(shortcuts ? 2 : 0);
    if (!shortcuts) pages[0].scrollTop = 0;
  };
  const currentPile = (): Kept => ({ version: PAGE_VERSION, seed, params: { ...params }, fire: fire.save() });
  const previousButton = panel.querySelector<HTMLButtonElement>('#previous')!;
  type Previous = Kept & { seedNumber: number | null; feed: string; kind: WoodKind };
  let previous: Previous | undefined;
  const relight = (start: Opening | Previous = 'stack'): void => {
    const feed = panel.open && typeof start === 'string' ? fed : mode.value;
    panel.close();
    hands.cancel();
    previous = { ...currentPile(), seedNumber, feed, kind: hands.kind };
    previousButton.hidden = false;
    if (typeof start === 'string') {
      seed = randomSeed();
      seedNumber = null;
      Object.assign(params, fresh(seed), { burn: params.burn }, preferred);
      light(start);
    } else {
      seed = start.seed;
      seedNumber = start.seedNumber;
      Object.assign(params, start.params, { burn: params.burn });
      mode.value = start.feed;
      light(start.fire);
      // Add lays what it did on this pile. The second call puts the piece down.
      hands.select(start.kind);
      hands.select();
      tend();
    }
  };
  const tend = (): void => {
    const tending = supply();
    fire.tending = tending;
    showRecipe();
    save({ tending });
    rec?.change({ kind: 'tending', ...tending });
  };
  const goBack = (): void => { if (previous) relight(previous); };
  const addWood = (): void => {
    panel.close();
    hands.addWood();
  };
  gear.addEventListener('click', () => openPanel());
  const full = panel.querySelector<HTMLInputElement>('[name=full]')!;
  // An iPhone gives full screen to videos only.
  panel.querySelectorAll<HTMLElement>('.full').forEach(el => { el.hidden = !document.fullscreenEnabled; });
  // The browser can leave full screen by itself, or refuse to enter it.
  const showFull = (): void => { full.checked = !!document.fullscreenElement; };
  document.addEventListener('fullscreenchange', showFull);
  const fillScreen = (): void => {
    if (!document.fullscreenEnabled) return;
    // The page would cover its own open dialog.
    panel.close();
    (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen({ navigationUI: 'hide' })).catch(showFull);
  };
  const small = panel.querySelector<HTMLInputElement>('[name=small]')!;
  panel.querySelectorAll<HTMLElement>('.small').forEach(el => { el.hidden = !window.documentPictureInPicture; });
  const home = document.querySelector<HTMLButtonElement>('#home')!;
  home.addEventListener('click', () => void float());
  panel.querySelector('#relight')!.addEventListener('click', () => relight());
  previousButton.addEventListener('click', goBack);
  panel.querySelector('#embers')!.addEventListener('click', () => relight('embers'));
  panel.querySelector('#cabin')!.addEventListener('click', () => relight('cabin'));
  let outside = false;
  panel.addEventListener('pointerdown', e => { outside = e.target === panel; });
  panel.addEventListener('close', () => {
    gear.setAttribute('aria-expanded', 'false');
    uncover();
  });
  panel.addEventListener('keydown', e => {
    // Space can be silent on an already checked radio. It should pin that range too.
    const t = e.target;
    if (e.key !== ' ' || !(t instanceof HTMLInputElement) || !t.checked || !KNOBS.some(k => k === t.name)) return;
    e.preventDefault();
    if (!e.repeat) t.click();
  });
  panel.addEventListener('click', e => {
    if (outside && e.target === panel) {
      panel.close();
      // The tiles stay in sight above the settings, so a press on one should count.
      const tile = roomy && tiles.find(t => {
        const { left, right, top, bottom } = t.getBoundingClientRect();
        return e.clientX >= left && e.clientX <= right && e.clientY >= top && e.clientY <= bottom;
      });
      if (tile && tile !== gear) use(tile, e);
      else if (e.clientY < zone) wake(true);
    }
    const t = e.target;
    if (!(t instanceof HTMLInputElement)) return;
    const knob = KNOBS.find(name => name === t.name);
    if (!knob) return;
    params[knob] = preferred[knob] = Number(t.value);
    save({ [knob]: params[knob] });
    showForm();
    rec?.change({ kind: 'params', ...params });
  });
  panel.addEventListener('change', (e) => {
    const t = e.target;
    if (!(t instanceof HTMLInputElement)) return;
    if (t.name === 'feed' || t.name === 'load' || t.name === 'stock' || t.name === 'hours' || t === clear) {
      tend();
    } else if (t.name === 'fps') {
      fps = t.value as Fps;
      override = fps === refresh.fps ? undefined : fps;
      save({ fps: override });
      cap = rateCap(fps, !override);
      governor.reset();
      rec?.change({ kind: 'state', ...state() });
    } else if (t.name === 'quality') {
      quality = t.value as Quality;
      if (quality !== 'auto') level = Math.max(QUALITY_LEVEL[quality], floor);
      save({ quality });
      recordLimit();
      governor.reset();
      timeWhenWanted();
      const [nw, nh] = size();
      apply(nw, nh, rowsNow());
    } else if (t.name === 'brightness') {
      brightness = t.value as Brightness;
      renderer.setBrightness(brightness);
      save({ brightness });
      rec?.change({ kind: 'state', ...state() });
    } else if (t.name === 'ui') {
      uiSize = Number(t.value) as UiSize;
      sizeUi();
      t.scrollIntoView({ block: 'nearest' });
      save({ ui: uiSize === 100 ? undefined : uiSize });
    } else if (t === showStats) {
      showMeter(showStats.checked);
      sizeUi();
      save({ meter: showStats.checked });
    } else if (t === keepOn) {
      keepAwake();
      save({ awake: t.checked });
    } else if (t === full) {
      fillScreen();
    } else if (t === small) {
      void float();
    }
    showForm();
  });
  const probeButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('#triggers button'));
  // Give a mouse's Enter back to the pin. The close button takes itself away.
  for (const b of probeButtons) b.addEventListener('click', e => { if (e.detail || thermo.slim) canvas.focus(); });
  let remote = false;
  const setRemote = (on: boolean) => {
    if (!on) hands.leaveRemote();
    remote = on;
    document.body.classList.toggle('remote', on);
  };
  let heldArrow = '';
  window.addEventListener('keydown', (e) => {
    if (lost || e.isComposing || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    const key = e.key.toLowerCase();
    if (!typed && key.length === 1 && key !== ' ') {
      // A tablet with a keyboard can use the hints after all.
      typed = true;
      showKeys();
    }
    if (key === 'v') {
      if (!e.repeat) sound?.toggle();
      return;
    }
    if (view !== window) {
      if (key === 'o' && !e.repeat) view.close();
      return;
    }
    if (paused.open) {
      if (key === 'p' && !e.repeat) resume();
      else if (key === '.') {
        e.preventDefault();
        step.click();
      } else if (key === 'arrowright' || key === 'arrowdown') (e.target === play ? step : photo).focus();
      else if (key === 'arrowleft' || key === 'arrowup') (e.target === photo ? step : play).focus();
      else if (e.repeat && key === 'enter') e.preventDefault();
      return;
    }
    // Holding Up must still reach and use the very top of the fire.
    const pastTop = remote && key === 'arrowup' && !e.repeat && !e.shiftKey;
    const pastFoot = remote && key === 'arrowdown' && !e.repeat && !rack.hidden && kinds.find(k => !k.tabIndex);
    if (hands.key(e, pastFoot || (pastTop || (remote && key === 'enter') ? intent : undefined))) {
      e.preventDefault();
      return;
    }
    if (rack.contains(e.target as Node) && key.startsWith('arrow')) {
      if (key === 'arrowleft' || key === 'arrowright') {
        hands.cycle(key === 'arrowright' ? 1 : -1);
        kinds.find(k => !k.tabIndex)!.focus();
      } else canvas.focus();
      e.preventDefault();
      return;
    }
    const dx = Number(key === 'arrowright') - Number(key === 'arrowleft');
    const dy = Number(key === 'arrowdown') - Number(key === 'arrowup');
    const around = [probeButtons, [intent, lay].filter(b => !b.hidden)].find(all => all.includes(e.target as HTMLButtonElement));
    if (remote && (dx || dy) && around) {
      if (dx) around[(around.indexOf(e.target as HTMLButtonElement) + dx + around.length) % around.length].focus();
      else if (!e.repeat && dy !== -1) canvas.focus();
      else if (!e.repeat && around === probeButtons) probe.focus();
      e.preventDefault();
      return;
    }
    const navigating = (dx || dy) && tiles.includes(e.target as HTMLButtonElement);
    if (thermo.on && !panel.open && !hands.busy && (dx || dy) && !navigating) {
      const step = e.shiftKey ? 0.05 : 0.01;
      heldArrow = e.repeat ? e.key : '';
      if (pastTop && thermo.v === 0 && e.target === canvas) (thermo.slim ? probe : probeButtons.at(-1)!).focus();
      else thermo.nudge(dx * step, dy * step, e.repeat);
      e.preventDefault();
      return;
    }
    const armed = hands.armed; // Leaving remote mode can put Sweep away before X toggles it.
    const tool = toolKeys.get(key);
    if (key === 'tab' || key === 'h' || key === '?' || tool || ((key === 't' || key === '0') && !panel.open)) setRemote(false);
    // Let the arrows scroll a long answer before moving on to another heading.
    if (dy && e.target instanceof HTMLElement && e.target.matches('#shortcuts details[open] > summary')) {
      const box = e.target.parentElement!.getBoundingClientRect(), view = pages[2].getBoundingClientRect();
      if (dy > 0 ? box.bottom > view.bottom + 1 : box.top < view.top - 1) return;
    }
    if (e.repeat) {
      if (key === 'enter' || (remote && dy && panel.open)) e.preventDefault();
      return;
    }
    if ((key === 'escape' && (hands.busy || hands.armed)) || (hands.lifting && tool === armed)) hands.cancel();
    else if (key === 'r' && e.shiftKey) goBack();
    else if (key === 'r') relight();
    else if (tool) {
      hands.shortcut(() => {
        if (armed === tool) hands.cancel();
        else choose(tool, true);
      });
    } else if (key === 'n' && hands.armed === 'firework') hands.shortcut(() => hands.cycle(e.shiftKey ? -1 : 1));
    else if (key === 'a') hands.shortcut(addWood);
    else if (hands.busy) return;
    else if (key === '0') measure(() => thermo.cycle());
    else if (key === 't') measure(() => thermo.glance());
    else if (key === 'i' && !panel.open) measure(() => thermo.map());
    else if (key === 'm') {
      showMeter(!meter.shown);
      sizeUi();
      showStats.checked = meter.shown;
      save({ meter: meter.shown });
    } else if (key === 'h' && panel.open) panel.close();
    else if (key === '?' || key === 'h') openPanel(key === '?');
    else if (key === 'p') pause();
    else if (key === 's') fillScreen();
    else if (key === 'o') void float();
    // Escape leaves the tiles before it ends the measurement.
    else if (thermo.on && !panel.open && !navigating && !(key === 'escape' && tiles.includes(e.target as HTMLButtonElement))) {
      if (key === 'escape') thermo.toggle(false);
      else if (key === 'u') thermo.switchUnit();
      else if ((key === 'enter' || key === ' ') && (e.target === document.body || e.target === canvas)) thermo.pin();
      else return;
      e.preventDefault();
    } else if ((!hands.armed || navigating) && !e.shiftKey && !document.body.matches(':active')) {
      const target = e.target as HTMLElement;
      if ((dx || dy) && target instanceof HTMLButtonElement) setRemote(true);
      if (!panel.open && (target === canvas || target === document.body)) {
        if (!dx && !dy && key !== 'enter') return;
        setRemote(true);
        tiles.find(t => !t.tabIndex)!.focus();
      } else if (!remote && !(key === 'escape' && tiles.includes(target as HTMLButtonElement))) return;
      else if (panel.open) {
        // Move between rows without changing a value. Left and Right stay native.
        const input = target instanceof HTMLInputElement;
        if (input && target.type === 'checkbox' && key === 'enter') {
          e.preventDefault();
          target.click();
          return;
        }
        const sibling = dx < 0 ? target.previousElementSibling : target.nextElementSibling;
        const across = target.parentElement?.matches('header, .actions, #manual-note, #links, #update') &&
          sibling?.matches('button, a') && sibling.checkVisibility() ? dx : 0;
        const step = input && target.type === 'radio' && key === 'enter' ? 1 : dy || across;
        if (!step) return;
        const rows = Array.from(panel.querySelectorAll<HTMLElement>(
          'header :is(button, a), [aria-selected=true], summary, input:checked, input[type=checkbox], input[type=range], section :is(button, a)'
        )).filter(el => el.checkVisibility());
        const i = input ? rows.findIndex(row => row instanceof HTMLInputElement && row.name === target.name) : rows.indexOf(target);
        if (i < 0 || !rows[i + step]) return;
        rows[i + step].focus();
      } else {
        const i = tiles.indexOf(target as HTMLButtonElement);
        if (i < 0) return;
        const at = target.getBoundingClientRect();
        const seen = tiles.map(t => ({ t, r: t.getBoundingClientRect() }));
        // Down from the last row, like Escape, returns to the fire.
        const row = dy && seen.filter(({ r }) => (r.top - at.top) * dy > at.height / 2)
          .sort((a, b) => Math.abs(a.r.top - at.top) - Math.abs(b.r.top - at.top) || Math.abs(a.r.left - at.left) - Math.abs(b.r.left - at.left))[0];
        if (key === 'escape' || (dy > 0 && !row)) {
          canvas.focus();
          hideControls();
        } else if (row) row.t.focus();
        else if (dx) {
          // A narrow window lays the rows out in another order.
          seen.sort((a, b) => Math.abs(a.r.top - b.r.top) > at.height / 2 ? a.r.top - b.r.top : a.r.left - b.r.left);
          seen[(seen.findIndex(s => s.t === target) + dx + seen.length) % seen.length].t.focus();
        } else if (!dy) return;
      }
      e.preventDefault();
    }
  });
  const releaseArrow = (): void => {
    if (heldArrow && thermo.on) thermo.settle();
    heldArrow = '';
  };
  window.addEventListener('keyup', e => { if (e.key === heldArrow) releaseArrow(); });
  window.addEventListener('blur', releaseArrow);
  canvas.addEventListener('click', e => {
    if (e.pointerType === 'mouse') return;
    // Let the tap land before revealing any tile underneath it. Another tap only dismisses them.
    // With a tool or the thermometer out every tap works there. The menu button calls the tiles then.
    if (document.body.classList.contains('tools')) hideControls();
    else if (!tray && !working && !hands.armed && !hands.lifting && !thermo.on) {
      reveal = e;
      wake(true);
    }
  });
  const aim = (e: PointerEvent, force: boolean): void => {
    if (force || !thermo.pinned) heldArrow = '';
    const x = (e.clientX - canvas.clientWidth / 2) / canvas.clientHeight, v = e.clientY / canvas.clientHeight;
    if (force) thermo.aim(x, v, true);
    else thermo.follow(x, v);
  };
  /** Whether a finger went down on the fire while the tiles were in sight. Its tap only sends them away. */
  let tray = false;
  /** A finger on the fire. A tap holds or releases the spot. A drag takes it along and holds it. */
  let finger: { left: number; top: number; drag: boolean; x: number; v: number; pinned: boolean; tray: boolean } | undefined;
  /** The system or a second finger made something else of it. */
  const forget = (): void => {
    if (finger && thermo.on) {
      thermo.aim(finger.x, finger.v, true);
      thermo.pin(finger.pinned);
    }
    finger = undefined;
  };
  canvas.addEventListener('pointerdown', e => {
    if (e.isPrimary) finger = undefined;
    if (e.isPrimary) tray = e.pointerType !== 'mouse' && document.body.classList.contains('tools');
    if (!thermo.on || e.button !== 0 || !e.isPrimary) return;
    // A press with a tool belongs to the tool, also when it puts the tool away.
    if (working || hands.busy) return tray ? undefined : aim(e, false);
    if (e.pointerType !== 'mouse') {
      finger = { left: e.clientX, top: e.clientY, drag: false, x: thermo.x, v: thermo.v, pinned: thermo.pinned, tray };
      return tray ? undefined : aim(e, false);
    }
    aim(e, true);
    thermo.pin();
  });
  // Where a mouse last held still. On its way to a button it crosses the fire, and that is no aim.
  const rest = { x: 0, v: 0, left: 0, moved: 0 };
  canvas.addEventListener('pointerleave', e => {
    if (thermo.on && e.pointerType === 'mouse' && e.relatedTarget && e.timeStamp - rest.left < 1500) thermo.follow(rest.x, rest.v);
  });
  canvas.addEventListener('pointermove', e => {
    if (!thermo.on || !e.isPrimary) return;
    if (e.pointerType === 'mouse') {
      if (e.timeStamp - rest.moved > 250) Object.assign(rest, { x: thermo.x, v: thermo.v, left: e.timeStamp });
      rest.moved = e.timeStamp;
      aim(e, false);
    }
    else if (working || hands.busy) {
      if (e.buttons && !tray) aim(e, false);
    } else if (finger) {
      finger.drag ||= Math.hypot(e.clientX - finger.left, e.clientY - finger.top) > 8;
      if (!finger.drag) return;
      aim(e, true);
      // Pinning clears the last sample. Keep it visible between readings until the finger lifts.
      if (!thermo.pinned) thermo.pin(true);
    }
  });
  canvas.addEventListener('pointerup', e => {
    if (!finger || !e.isPrimary) return;
    if (thermo.on && !finger.drag && !finger.tray) {
      aim(e, true);
      thermo.pin();
    }
    if (thermo.on && thermo.pinned) thermo.settle();
    finger = undefined;
  });
  canvas.addEventListener('pointercancel', forget);
  // The second finger can land on a button too.
  window.addEventListener('pointerdown', e => { if (!e.isPrimary) forget(); }, true);
  // A drag goes on to work below the tiles, so they make room.
  window.addEventListener('pointerup', e => { if (tray && e.isPrimary && e.target === canvas) hideControls(); });

  /** Whether a finger went down on the tiles. */
  let reaching = false;
  const stopStirring = (): void => fire.stopStirring();
  canvas.addEventListener('pointerleave', stopStirring);
  for (const event of ['pointercancel', 'blur', 'keydown', 'wheel']) {
    window.addEventListener(event, stopStirring);
  }
  document.addEventListener('visibilitychange', stopStirring);
  window.addEventListener('pointerdown', (e) => {
    // Keep the cancel button under the pointer until the click lands.
    if (!intent.contains(e.target as Node)) setRemote(false);
    useMouse(e.pointerType === 'mouse');
    stopStirring();
    if (e.pointerType !== 'mouse') over = false;
    if (e.pointerType === 'mouse' && e.target === canvas) wake();
    // The tiles must not leave under a finger. After a drag from one they come back for the next piece.
    if (e.isPrimary) reaching = e.pointerType !== 'mouse' && bar.contains(e.target as Node);
    if (reaching) wake(true);
  });
  window.addEventListener('pointerup', e => { if (reaching && e.isPrimary) wake(true); });
  window.addEventListener('pointermove', (e) => {
    // A stroke or a drag into the top must not drop the tiles in its way.
    useMouse(e.pointerType === 'mouse');
    if (e.pointerType === 'mouse') {
      over = e.clientY < zone && (over || !(hands.busy || e.buttons));
      wake();
    }
    if (thermo.on || hands.busy || hands.armed || e.buttons || e.pointerType !== 'mouse' || e.target !== canvas ||
        canvas.hasPointerCapture(e.pointerId) || panel.open || document.hidden) return stopStirring();
    const { x, y } = hands.picture(e);
    fire.stir(x, y);
  });
  document.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') leave(); });
  document.addEventListener('visibilitychange', leave);
  window.addEventListener('blur', leave);

  // ---- Pacing ----
  // A hidden tab can outlive the recovery window without drawing a single frame.
  let recoverySteps = priorLosses > 0 ? RECOVERED / DT : 0;
  let last = performance.now();
  let resizeAt = Infinity;
  const resized = (): void => {
    // The height sets the fire's scale. Until the new size is drawn, a wider window keeps dark sides.
    canvas.classList.toggle('wider', canvas.clientWidth * h > canvas.clientHeight * w);
    resizeAt = performance.now() + 100;
  };
  const observer = new ResizeObserver(() => {
    stopStirring();
    resized();
  });
  observer.observe(canvas);
  let density = view.devicePixelRatio;
  const resetClock = (): void => {
    last = performance.now();
    cap?.reset();
    refresh = new Refresh();
    // The meter and the GPU's times start afresh, without the time the tab was hidden.
    reportAt = meterAt = last + 1000;
    meterStart = last;
    meterFrames = 0;
    timing?.forget();
    governor.reset();
    rec?.change({ kind: 'state', ...state() });
  };
  document.addEventListener('visibilitychange', resetClock);

  const apply = (nw: number, nh: number, rows: number): void => {
    cpu?.open('rebuild');
    if (nw !== w || nh !== h) {
      w = nw;
      h = nh;
      canvas.width = w;
      canvas.height = h;
      renderer.resize(w, h);
      thermo.resize(w, h);
    }
    try {
      fire.resize(w, h, rows);
      thermo.reset();
    } catch (e) {
      // A window this device cannot hold a grid for stops the fire with the message.
      lost = true;
      sound?.close();
      const why = e instanceof Error ? e.message : String(e);
      fail(why);
      rec?.change({ kind: 'error', message: why });
      void rec?.close();
      cpu?.close();
      return;
    }
    cpu?.close();
    rec?.change({ kind: 'state', ...state() });
  };

  // The governor, once a second, as the GPU's times for that second come in.
  const govern = (gpu: Report | undefined): void => {
    if (!governed() || fire.age < 1) return;
    const { settled, unplugged } = governor;
    // The map skips bloom. Its cheaper frames can still arrive after the fire returns.
    const reduced = fire.resting || thermo.mapped || gpu?.passes.has('map');
    const next = governor.judge(level, gpu?.mean, budget, cap?.period ?? refresh.period, battery?.charging === false, reduced);
    if (budget === undefined && (governor.settled !== settled || governor.unplugged !== unplugged)) {
      save({ settled: governor.settled, unplugged: governor.unplugged });
    }
    if (next === level) return;
    rec?.change({ kind: 'level', from: level, to: next, gpuMs: gpu?.mean ?? null });
    level = next;
    const [nw, nh] = size();
    apply(nw, nh, rowsNow());
  };

  let reportAt = performance.now() + 1000;
  let running = !query.has('still');
  sound = new Speaker(speaker, stored, save, mix => {
    fire.sound = mix;
    // The press that chose the fireworks can be the one that starts the sound.
    if (hands.armed === 'firework') void mix?.rehearse();
  }, () => running && !lost && !paused.open && !view.document.hidden);
  window.removeEventListener('keydown', earlyKey);
  if (toggleAtStart) sound.toggle();
  // What the meter shows: frames a second, and this side's milliseconds per frame.
  meterAt = performance.now() + 250;
  let meterFrames = 0;
  let meterStart = performance.now();
  let jsMs = 0;
  let drawnOnce = false;

  let nextFrame = 0;
  // A hidden tab gets no frames, so the window that shows the fire paces it. Its clock has its own zero.
  const schedule = (): void => {
    const ahead = view.performance.timeOrigin - performance.timeOrigin;
    nextFrame = view.requestAnimationFrame(now => frame(now + ahead));
  };
  const show = (where: Window): void => {
    view.cancelAnimationFrame(nextFrame);
    view = where;
    view.document.body.prepend(canvas);
    sound?.update();
    small.checked = view !== window;
    document.body.classList.toggle('afloat', small.checked);
    refresh = new Refresh();
    resizeAt = 0;
    schedule();
  };
  const float = async (): Promise<void> => {
    if (view !== window) return view.close();
    const pip = await window.documentPictureInPicture?.requestWindow({ width: 480, height: 300 }).catch(() => undefined);
    small.checked = false;
    if (!pip) return;
    if (lost || paused.open) return pip.close();
    if (document.fullscreenElement) void document.exitFullscreen();
    hands.cancel();
    thermo.toggle(false);
    panel.close();
    pip.document.title = document.title;
    // The page hides a pointer at rest and shows it with its buttons. This window has none.
    pip.document.body.className = 'controls';
    pip.document.head.append(document.querySelector('style')!.cloneNode(true));
    pip.addEventListener('resize', resized);
    sound?.listen(pip);
    pip.addEventListener('keydown', e => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key.toLowerCase() === 'o') pip.close();
      if (e.key.toLowerCase() === 'v') sound?.toggle();
    });
    pip.addEventListener('pagehide', () => show(window));
    show(pip);
    home.focus();
  };

  const frame = (now: number): void => {
    if (lost) return;
    refresh.tick(now);
    if (!override && refresh.fps && fps !== refresh.fps) {
      fps = refresh.fps;
      cap = rateCap(fps, true);
      governor.reset();
      fpsChoice.value = fps;
      rec?.change({ kind: 'state', ...state() });
    }
    if (cap && running && !cap.take(now)) {
      rec?.frame(now, false);
      schedule();
      return;
    }
    const i = rec ? rec.frame(now, true) : -1;
    cpu?.open('frame');
    const t0 = performance.now();
    // The frame before is resolved and read here, where the profile can name that work.
    cpu?.open('draw/resolve');
    timing?.flush();
    cpu?.close();
    const dt = Math.min((now - last) / 1000, 0.25);
    last = now;
    // A move to a display with another scale keeps the size in CSS pixels, so the observer stays silent.
    if (view.devicePixelRatio !== density) {
      density = view.devicePixelRatio;
      resizeAt = now + 100;
    }
    if (now >= resizeAt) {
      // Quality may have changed while the window was settling.
      const [nw, nh] = size();
      resizeAt = Infinity;
      canvas.classList.remove('wider');
      fitArea();
      if (nw !== w || nh !== h) {
        apply(nw, nh, rowsNow());
        refresh = new Refresh();
        governor.reset();
      }
    }
    cpu?.open('advance');
    const { most, regular } = batch[fps];
    const steps = running ? fire.advance(dt, params, most, regular) : 0;
    cpu?.close();
    cpu?.open('draw');
    draw(undefined, i, running && !steps && fps === 'uncapped');
    cpu?.close();
    if (recoverySteps > 0) {
      recoverySteps -= steps;
      if (recoverySteps <= 0) {
        // The last batch can still fail.
        void device.queue.onSubmittedWorkDone().then(() => {
          if (lost) return;
          priorLosses = 0;
          clearRecovery();
        }, console.error);
      }
    }
    const spent = performance.now() - t0;
    jsMs += 0.1 * (spent - jsMs);
    if (i >= 0) rec?.drew(i, steps, spent);
    meterFrames++;
    if (now > meterAt) {
      cpu?.open('meter');
      meter.draw((meterFrames * 1000) / (now - meterStart), jsMs, timing?.recent());
      cpu?.close();
      meterAt = now + 250;
      if (now - meterStart > 1000) {
        meterStart = now;
        meterFrames = 0;
      }
    }
    if (now > reportAt) {
      reportAt = now + 1000;
      if (panel.open && !pages[0].hidden && hours.value !== '0') showRecipe();
      if (out !== fire.dark > AFTERGLOW) {
        out = !out;
        keepAwake();
      }
      cpu?.open('govern');
      govern(timing?.report());
      cpu?.close();
    }
    cpu?.close();
    if (running) schedule();
    // The loop's last frame has no next one to read its times.
    else timing?.flush();
  };

  const canvasView = (): GPUTextureView => {
    try {
      return context.getCurrentTexture().createView();
    } catch (e) {
      // Without a first picture nothing else would say that the start failed.
      if (!drawnOnce) fail(e instanceof Error ? e.message : String(e));
      throw e;
    }
  };

  /** One frame into `target`, or the canvas; `tag` names the frame to the record. */
  const draw = (target?: GPUTextureView, tag = -1, between = false): void => {
    cpu?.open('draw/view');
    const encoder = device.createCommandEncoder();
    if (between) {
      if (hands.busy) hands.between();
      fire.glide(encoder, refresh.period);
    }
    renderer.update(fire.alpha, fire.reach());
    cpu?.close();
    cpu?.open('draw/encode');
    renderer.frame(encoder, target ?? canvasView(), passes, thermo.mapped, fire.fireworks.active ? fire.fireworks : undefined);
    if (!target) thermo.encode(encoder, fire);
    cpu?.close();
    timing?.finish(tag);
    cpu?.open('draw/submit');
    device.queue.submit([encoder.finish()]);
    if (thermo.on) thermo.submitted();
    cpu?.close();
    if (target || drawnOnce) return;
    // The photo of an early pause can come before the loop's first frame.
    drawnOnce = true;
    // Its pipelines are built in the browser's GPU process, so their cost shows here.
    void device.queue.onSubmittedWorkDone().then(() => {
      cpu?.startup.push({ name: 'first frame done, since the page opened', ms: performance.now(), parent: null });
    }).catch(console.error).finally(() => {
      document.getElementById('lighting')?.remove();
      sound?.start();
    });
  };

  keepOn.checked = stored.awake !== false;
  // Some web views have no screen lock.
  keepOn.parentElement!.hidden = !navigator.wakeLock;
  // A fire that was out before the reload must not ask for the screen again.
  out = fire.dark > AFTERGLOW;
  keepAwake();
  // A hidden tab loses the lock, and Safari grants the first one only after a press.
  document.addEventListener('visibilitychange', keepAwake);
  for (const press of ['pointerup', 'keydown']) window.addEventListener(press, keepAwake, true);
  // A phone can discard a hidden tab without another event. A lost device reloads the page.
  const keep = (e: Event): void => {
    if (!keeps || (e.type === 'visibilitychange' && !document.hidden)) return;
    hands.cancel();
    try {
      sessionStorage.setItem(KEPT, JSON.stringify(currentPile()));
    } catch { /* Without storage a reload lights a fresh fire. */ }
  };
  document.addEventListener('visibilitychange', keep);
  window.addEventListener('pagehide', keep);

  // A finger does not hover, so show it where the tiles are.
  if (matchMedia('(hover: none)').matches) wake(false, TOOLS_REST);
  // What the CPU did before this is the page's start.
  cpu?.started();
  schedule();

  let snapshot = 0;
  let settle: number;
  const pause = (): void => {
    if (!running || lost || hands.busy || view !== window) return;
    panel.close();
    hands.cancel();
    hideControls();
    fire.stopStirring();
    canvas.focus();
    paused.showModal();
    sound?.update();
    showTools();
    view.cancelAnimationFrame(nextFrame);
    keepAwake();
    rec?.change({ kind: 'pause' });
    void rec?.close();
    prepare();
  };
  const prepare = (): void => {
    if (!paused.open || lost) return;
    // A presented WebGPU texture is discarded. Read it in the same turn as a draw.
    const id = ++snapshot;
    photo.textContent = 'Preparing…';
    // The photo has the full light of the fire, so show it too.
    for (const fade of canvas.getAnimations()) fade.finish();
    draw();
    // Chrome can defer its idle PNG encoder for a second after drawing stops.
    let pending = true;
    const wait = () => { if (pending && paused.open && id === snapshot) requestAnimationFrame(wait); };
    wait();
    canvas.toBlob(blob => {
      pending = false;
      if (!paused.open || id !== snapshot) return;
      if (blob) photo.href = URL.createObjectURL(blob);
      photo.textContent = blob ? 'Save photo' : 'No photo';
    });
  };
  step.addEventListener('click', () => {
    if (!paused.open || lost) return;
    snapshot++;
    clearPhoto();
    photo.textContent = 'Preparing…';
    // Keep the fraction of a tick the display had reached when it paused.
    fire.advance(DT, params, 2);
    draw();
    // A run of quick taps needs only the last PNG.
    clearTimeout(settle);
    settle = window.setTimeout(prepare, 120);
  });
  const resume = (): void => {
    if (!paused.open) return;
    clearTimeout(settle);
    closePhoto();
    if (!running || lost) return;
    sound?.update();
    resetClock();
    keepAwake();
    schedule();
  };
  panel.querySelector('#pause')!.addEventListener('click', pause);
  play.addEventListener('click', resume);
  paused.addEventListener('cancel', e => { e.preventDefault(); resume(); });

  const state = (): RecordState => {
    const dpr = view.devicePixelRatio || 1;
    return {
      fps, quality, brightness, level, scale: scaleNow(), canvas: [w, h], viewport: [Math.round(view.innerWidth * dpr), Math.round(view.innerHeight * dpr)], dpr,
      ...fire.volume.size, visibility: view.document.visibilityState, meter: meter.shown, timed: timing?.enabled ?? false,
    };
  };
  const recorded = {
    state,
    fire: (): Recording['fire'] => ({
      seed: seedNumber,
      opening: fire.opening,
      key: [seed[0], seed[1]] as [number, number],
      params: { ...params, ...fire.tending },
      substeps: 1,
      age: fire.age,
    }),
    timing,
    cpu,
    adapter: adapter.info ? { vendor: adapter.info.vendor, architecture: adapter.info.architecture, description: adapter.info.description } : {},
    version: `${PAGE_VERSION} ${document.documentElement.dataset.commit}`,
    dev: __DEV__,
  };

  // ---- Hooks for the headless capture and benchmark in tools/ ----
  const hooks = {
    ready: true,
    adapter: recorded.adapter,
    get tending(): Tending {
      return fire.tending;
    },
    get size() {
      const size = fire.volume.size;
      return { w, h, ...size, gas: size.volume, level, bytes: fire.volume.bytes };
    },
    /** Solver steps the fire has taken. */
    get steps(): number {
      return fire.steps;
    },
    stop(): void {
      hands.stopSpraying();
      running = false;
      sound?.update();
    },
    set(p: Partial<Params>): void {
      for (const k of KNOBS) if (p[k] !== undefined) params[k] = p[k];
    },
    relight(n: number): void {
      hands.cancel();
      seedNumber = n;
      seed = seedOf(n);
      light();
    },
    /**
     * The loop as it runs, for `seconds` from its next frame: every frame drawn or skipped,
     * its steps and times, and every change. It leaves the loop as it is.
     */
    record(seconds: number): Promise<Recording> {
      if (rec) return Promise.reject(new Error('a record is already running'));
      if (lost || !running || paused.open) return Promise.reject(new Error('the loop is not running'));
      return new Promise((resolve) => {
        rec = new Recorder(recorded, seconds, (r) => {
          rec = undefined;
          resolve(r);
        });
        recordLimit();
      });
    },
    /** What `record` measures, in short. */
    bench: async (seconds: number) => summary(await hooks.record(seconds)),
    /** Steps the fire `steps` solver steps, handed to it `per` at a time as a display's frames would. */
    async batched(steps: number, per: number): Promise<void> {
      const end = fire.steps + steps;
      while (fire.steps < end) {
        fire.advance(Math.min(per, end - fire.steps) / 60, params, per);
        await device.queue.onSubmittedWorkDone();
      }
    },
    /**
     * The projection, for measuring the fire: the buffer `f` and where each field lies, and in `gas` the half
     * floats of each cell's heat, flow and burning.
     */
    async readFront(): Promise<{ f: Float32Array; at: Record<string, number>; gas: Uint16Array; nx: number; ny: number; h: number }> {
      const g = fire.volume.grid;
      const [f, gas] = await Promise.all([g.read(device), g.readGas(device)]);
      return { f, at: g.at, gas, nx: g.nx, ny: g.ny, h: g.h };
    },
    /**
     * The flame's height above the bed over `seconds`, as the terminal's dump measures it:
     * in each column the highest cell whose light after exposure reaches a dim red, on
     * the quarter of the columns in sight where it stands tallest on average.
     */
    async flameTop(seconds: number, every = 0.1): Promise<{ mean: number; half: number; tenth: number }> {
      const grid = fire.volume.grid;
      const { nx, ny, h: cell } = grid;
      const half = Math.floor(fire.scene.halfWidth / cell);
      const rows: number[][] = [];
      for (const steps of sampleSteps(seconds, every)) {
        await hooks.run(steps * DT);
        // Resizing can destroy the original grid while the GPU is busy.
        if (!half || grid !== fire.volume.grid) throw new Error('No stable flame view');
        const light = await grid.read(device, grid.at.light, nx * ny);
        const tops: number[] = [];
        for (let i = nx / 2 - half; i < nx / 2 + half; i++) {
          let top = 0;
          for (let j = ny - 1; j >= 0; j--) {
            if (4 * light[j * nx + i] >= 0.05) {
              top = Math.max((j + 0.5) * cell - BED_TOP, 0);
              break;
            }
          }
          tops.push(top);
        }
        rows.push(tops);
      }
      const sums = rows[0].map((_, i) => rows.reduce((a, r) => a + r[i], 0));
      const axes = sums.map((_, i) => i).sort((a, b) => sums[b] - sums[a]).slice(0, Math.ceil(sums.length / 4));
      const tops = rows.flatMap((r) => axes.map((i) => r[i])).sort((a, b) => a - b);
      const reached = (share: number): number => tops[Math.floor((1 - share) * (tops.length - 1))];
      return { mean: tops.reduce((a, b) => a + b, 0) / tops.length, half: reached(0.5), tenth: reached(0.1) };
    },
    /** The flames' light, as the dump measures it, in rows `j0` to `j1` of the columns in sight. */
    async lightRows(j0: number, j1: number): Promise<{ light: Float32Array; cols: number; rows: number; cell: number; bedSurface: number }> {
      const g = fire.volume.grid;
      if (!Number.isInteger(j0) || !Number.isInteger(j1) || j0 < 0 || j1 > g.ny || j1 <= j0) {
        throw new RangeError('Expected rows within the grid');
      }
      const half = Math.floor(fire.scene.halfWidth / g.h);
      const f = await g.read(device, g.at.light + j0 * g.nx, (j1 - j0) * g.nx);
      const i0 = g.nx / 2 - half;
      const cols = 2 * half;
      const rows = j1 - j0;
      const light = new Float32Array(cols * rows);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const k = r * g.nx + i0 + c;
          light[r * cols + c] = 4 * Math.max(f[k], 0);
        }
      }
      return { light, cols, rows, cell: g.h, bedSurface: BED_SURFACE };
    },
    grid(rows: number): void {
      apply(w, h, rows);
    },
    /** Lay a firework at a place in the hearth, in meters from the middle, up and toward the viewer. Its fuse still has to catch. */
    async firework(kind: Firework, at: V3, v?: V3): Promise<boolean> {
      await renderer.prepareShow();
      return !!fire.fireworks.add(kind, at, v);
    },
    get fireworks() {
      return fire.fireworks.pieces.map(({ kind, state, a, b, kelvin, left, age }) => ({ kind, state, a, b, kelvin, left, age }));
    },
    /** Steps the fire `seconds` without the clock, waiting on the GPU now and then. */
    async run(seconds: number): Promise<void> {
      const n = Math.round(seconds * 60);
      for (let i = 0; i < n; i++) {
        fire.advance(1 / 60, params, 1);
        if (i % 30 === 29) await device.queue.onSubmittedWorkDone();
      }
      await device.queue.onSubmittedWorkDone();
    },
    /** The current frame as RGBA bytes at the canvas's backing size, rendered into a texture of its own. */
    async capture(alpha = 1): Promise<{ width: number; height: number; rgba: Uint8Array; tending: Tending }> {
      const tending = fire.tending;
      // The size as the frame is drawn: under Auto it may differ from the window's.
      const [w, h] = [canvas.width, canvas.height];
      const row = 4 * w;
      const bpr = Math.ceil(row / 256) * 256;
      const texture = device.createTexture({ size: [w, h], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
      let buf: GPUBuffer | undefined;
      try {
        buf = device.createBuffer({ size: bpr * h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
        renderer.update(alpha, fire.reach());
        const encoder = device.createCommandEncoder();
        renderer.frame(encoder, texture.createView(), passes, thermo.mapped, fire.fireworks.active ? fire.fireworks : undefined);
        encoder.copyTextureToBuffer({ texture }, { buffer: buf, bytesPerRow: bpr }, [w, h]);
        device.queue.submit([encoder.finish()]);
        await buf.mapAsync(GPUMapMode.READ);
        // The tone pass writes opaque pixels. Drop any row padding before swapping channels.
        const src = new Uint8Array(buf.getMappedRange());
        const rgba = new Uint8Array(row * h);
        if (bpr === row) rgba.set(src);
        else for (let y = 0; y < h; y++) rgba.set(src.subarray(y * bpr, y * bpr + row), y * row);
        if (format === 'bgra8unorm') {
          for (let i = 0; i < rgba.length; i += 4) {
            const blue = rgba[i];
            rgba[i] = rgba[i + 2];
            rgba[i + 2] = blue;
          }
        }
        return { width: w, height: h, rgba, tending };
      } finally {
        buf?.destroy();
        texture.destroy();
      }
    },
  };
  (window as unknown as { ttfp: typeof hooks }).ttfp = hooks;

  if (preview && query.get('stutter') === '1') {
    // This callback follows the loop's first one. Wait for that picture too, since its pipelines are built then.
    requestAnimationFrame(() => void device.queue.onSubmittedWorkDone().then(() => checkStutter(hooks.record, () => lost, () => {
      hands.cancel();
      hideControls();
      canvas.focus();
    })).catch(console.error));
  }
}

declare const __DEV__: boolean;

document.body.dataset.started = '';
start().catch((e: unknown) => {
  console.error(e);
  fail(e instanceof Error ? e.message : String(e));
});
