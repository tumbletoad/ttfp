// TTFP in the browser: a fireplace that fills the window, simulated and lit on the GPU.
// This file starts the GPU, paces the fire to the display, takes the keys and touches,
// and keeps the frame rate on slower hardware by easing the resolution down.

import { advance } from './advance';
import { Awake } from './awake';
import { BED_SURFACE, BED_TOP } from './camera';
import { favorite, firstFire, thumbnail } from './favorite';
import { Fire, type SavedFire, type Tending } from './fire';
import { Governor, recoveryLevel } from './govern';
import { DT } from './grid';
import { Kernels } from './volume';
import { controls, drawn, KNOBS } from './controls';
import { Clip } from './clip';
import { type Params, defaults } from './life';
import { Look } from './look';
import { Meter } from './meter';
import { batch, FPS, type Fps, rateCap, Refresh } from './pace';
import { UI_SIZES, type UiSize, fit } from './size';
import { FORMAT, type Held, sound, tuck, untuck } from './photo';
import { cpu } from './profile';
import { type Action, isTreat, tending } from './tend';
import { type RecordState, type Recording, Recorder } from './record';
import { BRIGHTNESS, type Brightness, PACKED_HDR, Renderer } from './render';
import { type Key, seedOf } from './rng';
import type { Opening } from './scene';
import { Thermometer } from './thermo';
import { Tilt } from './tilt';
import { Timber } from './timber';
import { INSIDE, LABELS, type Label, type Method, type Passes, Timing } from './timing';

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
const STORE = 'ttfp-web';
const KEPT = 'ttfp-web-fire';
const MOUSE_REST = 1200;
const TAP_REST = 4000;

const query = new URLSearchParams(location.search);
const canvas = document.querySelector('canvas') as HTMLCanvasElement;
const panel = document.querySelector<HTMLDialogElement>('#panel')!;
const paused = document.querySelector<HTMLDialogElement>('#paused')!;
// Some web views have no wake lock.
const awake = new Awake(navigator.wakeLock as WakeLock | undefined);

const QUALITIES = ['auto', 'high', 'medium', 'low'] as const;
type Quality = (typeof QUALITIES)[number];
const METER = ['on', 'off'] as const;

/** The address's value of `key` if it is one of `all`. */
function chosen<T extends string>(key: string, all: readonly T[]): T | undefined {
  const v = query.get(key);
  return all.find((a) => a === v);
}

/** Keep the tending choices and display settings between fires. */
interface Stored {
  level?: number;
  fps?: Fps;
  quality?: Quality;
  brightness?: Brightness;
  meter?: boolean;
  awake?: boolean;
  tilt?: boolean;
  ui?: UiSize;
  tending?: Tending;
  knobs?: Partial<Params>;
  /** Devices lost in a row, each followed by a reload a level lower. */
  losses?: number;
  /** Different losses can leave the same count and level. */
  lossId?: string;
}
const STORED = ['level', 'fps', 'quality', 'brightness', 'meter', 'awake', 'tilt', 'ui', 'tending', 'knobs', 'losses', 'lossId'] as const;
/** Reloads after losing the device before the page gives up and says so. */
const MOST_RECOVERIES = 2;
/** How long the fire must burn after a reload before losing the device counts afresh, seconds. */
const RECOVERED = 60;

/** The level each fixed quality keeps. Auto lets the governor choose. */
const QUALITY_LEVEL: Record<Exclude<Quality, 'auto'>, number> = { high: 0, medium: 2, low: 4 };

function load(): Stored {
  try {
    const all = JSON.parse(localStorage.getItem(STORE) ?? '{}') as Record<string, unknown>;
    const stored = Object.fromEntries(STORED.filter((k) => k in all).map((k) => [k, all[k]])) as Stored;
    if (!QUALITIES.some(q => q === stored.quality)) delete stored.quality;
    if (!BRIGHTNESS.some(b => b === stored.brightness)) delete stored.brightness;
    if (!FPS.some(f => f === stored.fps)) delete stored.fps;
    if (typeof stored.meter !== 'boolean') delete stored.meter;
    if (!Number.isInteger(stored.level)) delete stored.level;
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
    localStorage.setItem(STORE, JSON.stringify({ ...current, ...change }));
    return true;
  } catch {
    return false;
  }
}

/** The fire this tab last burned, for a reload or a tab the browser put away. */
interface Kept extends Held {
  version: string;
  /** A pile opened unlit stays in Manual even after it catches. */
  manual?: boolean;
  /** The choice under Stop adding wood and when it ends. JSON turns no end into null. */
  hours: string;
  stopAt: number | null;
}

function takeKept(): Kept | undefined {
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEPT) ?? 'null') as Kept | null;
    // Take it once. If it cannot burn, the next reload lights a fresh fire.
    sessionStorage.removeItem(KEPT);
    if (kept?.version === __VERSION__) return kept;
  } catch { /* A private window may refuse storage. */ }
}

function fail(why: string, next?: string): void {
  window.documentPictureInPicture?.window?.close();
  const m = document.getElementById('message') as HTMLDivElement;
  m.hidden = false;
  const detail = m.querySelector('.why');
  if (detail) detail.textContent = why;
  if (next) m.querySelector('.next')!.textContent = next;
  canvas.hidden = true;
  awake.want(false);
  if (panel.open) panel.close();
  if (paused.open) paused.close();
}

// TypeScript's DOM types leave this one out, and so do some browsers.
declare global {
  interface Window {
    documentPictureInPicture?: {
      readonly window: Window | null;
      requestWindow(size: { width: number; height: number }): Promise<Window & typeof globalThis>;
    };
  }
}

function randomSeed(): Key {
  const a = new Uint32Array(2);
  crypto.getRandomValues(a);
  return [a[0], a[1]];
}

async function start(): Promise<void> {
  if (!('gpu' in navigator)) {
    fail('WebGPU is not available here.', 'Try the latest Chrome, Edge or Safari. If you opened a website, use its HTTPS address.');
    return;
  }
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
  const initial = kept ?? (keeps ? firstFire() : undefined);
  let seed: Key = seedNumber !== null ? seedOf(seedNumber) : initial?.seed ?? randomSeed();
  const { params, keep: preferences } = controls(seed, query, stored.knobs,
    initial && { ...defaults(), ...initial.params });
  /** A fresh fire goes back to the usual settings after a saved fire. */
  let usual = controls(seed, query).params;
  // Each visit starts at the best level, or after a lost device where the loss left it.
  const floor = recoveryLevel(stored, LEVELS.length - 1);
  let level = floor;
  // The address's frame rate and quality hold for the visit, and are not stored.
  let refresh = new Refresh();
  let override = chosen('fps', FPS) ?? stored.fps;
  let fps: Fps = override ?? 'uncapped';
  let cap = rateCap(fps);
  let speed = Number(chosen('speed', ['1', '0.5', '0.25']) ?? 1);
  let quality: Quality = chosen('quality', QUALITIES) ?? stored.quality ?? 'auto';
  let brightness = chosen('brightness', BRIGHTNESS) ?? stored.brightness ?? 'normal';
  if (quality !== 'auto') level = Math.max(QUALITY_LEVEL[quality], floor);
  const pinnedRows = query.has('grid') ? Number(query.get('grid')) : undefined;
  const pinnedScale = query.has('scale') ? Number(query.get('scale')) : undefined;
  const governed = (): boolean => pinnedRows === undefined && pinnedScale === undefined && !query.has('still') && quality === 'auto';
  // A cap on the GPU's milliseconds per frame, below what the display's rate allows,
  // to keep a laptop cool: the quality steps down until the fire fits it.
  const budget = query.has('budget') ? Number(query.get('budget')) : undefined;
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
  const governor = new Governor(LEVELS, floor);
  const help = document.getElementById('untimed')!;
  help.hidden = !limited && timing !== undefined;
  if (limited) {
    help.textContent = 'A graphics problem limits quality for this visit. You can still choose a setting for later visits.' +
      (timing ? '' : ' Auto keeps the current quality on this device.');
  }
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
  const showMeter = (on: boolean): void => {
    meter.show(on);
    timeWhenWanted();
    // The meter decides whether a fixed quality's frames are timed.
    rec?.change({ kind: 'state', ...state() });
  };
  // The address's meter holds for the visit, and is not stored.
  const meterAsked = chosen('meter', METER);
  showMeter(meterAsked ? meterAsked === 'on' : (stored.meter ?? false));

  // Pass descriptors made once, so a frame allocates nothing for them.
  const compute = new Map<Label, GPUComputePassDescriptor>();
  const renders = new Map<Label, GPURenderPassDescriptor & { colorAttachments: GPURenderPassColorAttachment[] }>();
  for (const l of LABELS) {
    compute.set(l, { label: l });
    renders.set(l, { label: l, colorAttachments: [{ view: undefined as unknown as GPUTextureView, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }] });
  }
  const staged = method && timing;
  const passes: Passes = {
    compute(encoder, label) {
      const d = compute.get(label) as GPUComputePassDescriptor;
      d.timestampWrites = timing?.pass(label);
      const pass = encoder.beginComputePass(d);
      staged?.began(encoder, pass);
      return pass;
    },
    render(encoder, label, view, loadOp) {
      const d = renders.get(label) as GPURenderPassDescriptor & { colorAttachments: GPURenderPassColorAttachment[] };
      d.colorAttachments[0].view = view;
      d.colorAttachments[0].loadOp = loadOp;
      d.timestampWrites = timing?.pass(label);
      const pass = encoder.beginRenderPass(d);
      staged?.began(encoder, pass, true);
      return pass;
    },
    stage: staged ? (pass, name) => staged.stage(pass, name) : (pass) => pass,
  };

  /** Where the fire is on show: the page, or a small window that floats above the others. */
  let view = window;
  const look = new Look();
  /** The pixels of the window's own picture. */
  const shown = (): [number, number] => {
    const dpr = view.devicePixelRatio || 1;
    const s = scaleNow();
    const w = Math.max(Math.round(canvas.clientWidth * dpr * s), 16);
    const h = Math.max(Math.round(canvas.clientHeight * dpr * s), 16);
    return [Math.min(w, 7680), Math.min(h, 4320)];
  };
  /** The pixels of the whole picture, which is larger than the window when you look closer. */
  const size = (): [number, number] => look.whole(...shown());
  const fitted = (): boolean => {
    const [w, h] = shown();
    return canvas.width === w && canvas.height === h;
  };
  const fitCanvas = (): void => {
    if (!fitted()) [canvas.width, canvas.height] = shown();
  };

  let lost = false;
  const thermo = new Thermometer(device, document.querySelector('#thermo')!, document.querySelector('#thermo-said')!);
  device.addEventListener('uncapturederror', (e) => rec?.change({ kind: 'error', message: (e as GPUUncapturedErrorEvent).error.message }));
  device.lost.then((info) => {
    lost = true;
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
  const render = Renderer.create(device, format, wood);
  cpu?.close();
  cpu?.open('pipelines/wait');
  const [renderer, kernels] = await Promise.all([render, solve]);
  cpu?.close();
  if (lost) return;

  let [w, h] = size();
  fitCanvas();
  // Moving wood can cost more than the solver. Include it in the governor's frame.
  kernels.timeEvent = timing?.event;
  renderer.timeEvent = timing?.event;
  if (brightness !== 'normal') renderer.setBrightness(brightness);
  renderer.resize(w, h);
  let fire!: Fire;
  const add = document.querySelector<HTMLButtonElement>('#add')!;
  const woodChanges = panel.querySelector<HTMLElement>('#history')!;
  const choices = panel.querySelector('form')!.elements;
  const mode = choices.namedItem('feed') as RadioNodeList;
  const amount = choices.namedItem('load') as RadioNodeList;
  const stock = choices.namedItem('stock') as RadioNodeList;
  const hours = choices.namedItem('hours') as RadioNodeList;
  // When Automatic stops for the night. It goes with the fire, not with the settings.
  let stopAt = kept?.stopAt ?? Infinity;
  hours.value = kept?.hours ?? '0';
  const clear = panel.querySelector<HTMLInputElement>('[name=clear]')!;
  const recipe = panel.querySelector('#recipe')!;
  if (stored.tending) {
    mode.value = stored.tending.autoFeed === false ? 'manual' : 'auto';
    if (typeof stored.tending.target === 'string') amount.value = stored.tending.target;
    if (typeof stored.tending.autoKind === 'string') stock.value = stored.tending.autoKind;
    clear.checked = stored.tending.clearSpent !== false;
  }
  // Opening a cold pile changes the feed for this fire alone.
  let preferredFeed = mode.value;
  if (kept?.manual) mode.value = 'manual';
  const option = (name: string) => panel.querySelector<HTMLInputElement>(`[name=${name}]:checked`)!.parentElement!.textContent;
  const supply = (): Tending => {
    recipe.textContent = option('load') + ' · ' + option('stock') +
      (stopAt < Infinity ? (Date.now() < stopAt ? '\nuntil ' : '\nended ') + new Date(stopAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '');
    tray.querySelector('small')!.textContent = option('feed');
    return { autoFeed: mode.value === 'auto' && Date.now() < stopAt, target: amount.value as Tending['target'],
      autoKind: stock.value as Tending['autoKind'], clearSpent: clear.checked };
  };
  const tray = document.querySelector<HTMLElement>('#tray')!;
  const intent = document.querySelector<HTMLButtonElement>('#intent')!;
  const repeat = document.querySelector<HTMLButtonElement>('#repeat')!;
  const turns = Array.from(document.querySelectorAll<HTMLButtonElement>('#turn button'));
  const kindle = document.querySelector<HTMLButtonElement>('#kindle')!;
  const said = document.querySelector('#tend-said')!;
  const pieces = tray.querySelectorAll<HTMLButtonElement>('[data-piece]');
  const tools = tray.querySelectorAll<HTMLButtonElement>('[data-tool]');
  let notice = 0;
  const desk = document.querySelector<HTMLDialogElement>('#desk')!;
  const note = desk.querySelector('textarea')!;
  const swap = document.querySelector<HTMLButtonElement>('#swap')!;
  const roasting = () => hands.armed === 'chestnuts' ? 'Roast chestnuts' : 'Roast a marshmallow';
  const hush = (): void => {
    clearTimeout(notice);
    said.textContent = '';
    said.classList.add('said');
  };
  const tell = (text: string): void => {
    hush();
    said.classList.remove('said');
    said.textContent = text;
    notice = window.setTimeout(hush, 2400);
  };
  const hands = tending(canvas, add, () => fire, () => !panel.open && !desk.open && !thermo.on && view === window, (action, kind, problem) => {
    if (problem) return tell(problem === 'short' ? 'That piece is too short to chop.' : 'Hearth full. Remove a piece first.');
    hush();
    add.dataset.kind = kind;
    pieces.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.piece === kind)));
    panel.querySelector('#lay span')!.textContent = 'Add ' + kind;
    intent.hidden = !action;
    repeat.hidden = action !== kind;
    repeat.setAttribute('aria-pressed', String(hands.repeating));
    swap.hidden = !isTreat(action);
    swap.querySelector('span')!.textContent = action === 'chestnuts' ? 'Marshmallow' : 'Chestnuts';
    const cue = action === 'water' ? 'Spray water' : action === 'fuel' ? 'Spray fuel' :
      action === 'torch' ? 'Blowtorch' : action === 'copper' ? 'Sprinkle copper salt' :
      action === 'sweep' ? 'Sweep wood' : action === 'chop' ? 'Chop a log' : isTreat(action) ? roasting() : action === 'letter' ? 'Burn your letter' :
      action === 'move' ? (hands.lifting ? 'Set wood down' : 'Pick up wood') : 'Place ' + kind;
    intent.querySelector('span')!.textContent = hands.lifting ? 'Moving wood' : cue;
    said.textContent = action === 'roast' ? cue + '. Hold it over the coals. Tap it or press Enter to eat it. Y brings chestnuts. Escape puts it away.' :
      action === 'chestnuts' ? cue + '. Hold the pan over the coals and shake it, with Shift and the arrows too. Click or press Enter to eat the best one, or tap the one you want. Y brings a marshmallow. Escape puts the pan away.' :
      action === 'letter' ? cue + '. Hold it in the flames. Tap it or press Enter to let go. Escape puts a fresh one away.' :
      action === 'move' ? cue + '. Tap a spot or aim with the arrows and press Enter. Escape cancels.' +
      (hands.lifting ? ' Brackets turn the wood. Minus moves it away and plus brings it closer.' : '') :
      action === 'sweep' && remote ? 'Tap OK to remove one piece. Then press Down to aim again or OK to exit.' :
      action === 'sweep' ? 'Drag to remove wood or hold Enter and use the arrows. Release to stop.' :
      hands.repeating ? cue + ' as often as you like. Aim with arrows and press Enter. Escape stops placing.' :
      action ? cue + ' on the hearth. Aim with arrows and press Enter. Escape cancels.' : '';
  }, taste => {
    const label = intent.querySelector('span')!;
    hush();
    label.textContent = said.textContent = taste;
    notice = window.setTimeout(() => { if (isTreat(hands.armed)) label.textContent = roasting(); }, 2400);
  }, look);
  const glide = (dt: number): boolean => {
    if (!look.step(dt)) return false;
    const { style } = document.body;
    style.setProperty('--left-out', String(look.left));
    style.setProperty('--top-out', String(look.top));
    style.setProperty('--zoom', String(1 / look.span));
    hands.guide();
    return true;
  };
  const tilt = new Tilt(up => { fire.up = up; });
  const light = (start?: Opening | SavedFire | Fire, keepFlames = false): void => {
    hands.cancel();
    if (!keepFlames) {
      hands.clearUndo();
      // The renderer outlives the fire. A letter burns with the pile it fell on.
      fire?.post();
    }
    cpu?.open('light');
    governor.reset();
    const old = fire;
    if (!keepFlames) old?.destroy();
    fire = start instanceof Fire ? start : new Fire(kernels, renderer, passes, seed, rowsNow(), params, start);
    if (keepFlames) {
      fire.keepFlames(old);
      old.destroy();
    }
    kindle.hidden = fire.opening !== 'unlit';
    if (!kindle.hidden) mode.value = 'manual';
    fire.onKindle = () => {
      kindle.hidden = true;
      // Undoing a placement after lighting must not turn the fire off.
      hands.clearUndo();
      woodChanges.hidden = true;
      rec?.change({ kind: 'kindle' });
    };
    fire.tending = supply();
    fire.up = tilt.up;
    if (typeof start === 'object') {
      rec?.change({ kind: 'restore', key: [...seed], opening: start.opening, steps: start.steps, params: { ...params } });
    } else rec?.change({ kind: 'relight', key: [seed[0], seed[1]], opening: fire.opening, params: { ...params } });
    thermo.reset();
    fire.beforeStep = hands.sample;
    cpu?.close();
  };
  // Anything the device turns down while the fire is laid out stops the page with the
  // message, rather than leaving it to run without a picture.
  device.pushErrorScope('validation');
  light(initial?.fire);
  const refused = await device.popErrorScope();
  if (lost) return;
  if (refused) throw new Error(`The graphics device turned down the fire: ${refused.message}`);

  // ---- Tending and display ----
  const gear = document.querySelector<HTMLButtonElement>('#gear')!;
  const fpsChoice = choices.namedItem('fps') as RadioNodeList;
  const speedChoice = choices.namedItem('speed') as RadioNodeList;
  speedChoice.value = String(speed);
  const setSpeed = (rate: number): void => {
    speed = rate;
    speedChoice.value = String(rate);
    governor.reset();
    rec?.change({ kind: 'state', ...state() });
  };
  const qualityChoice = choices.namedItem('quality') as RadioNodeList;
  const brightnessChoice = choices.namedItem('brightness') as RadioNodeList;
  const lookChoice = choices.namedItem('look') as RadioNodeList;
  const uiChoice = choices.namedItem('ui') as RadioNodeList;
  const showStats = panel.querySelector<HTMLInputElement>('[name=meter]')!;
  const tabs = Array.from(panel.querySelectorAll<HTMLButtonElement>('[role=tab]'));
  const pages = panel.querySelectorAll<HTMLElement>('[role=tabpanel]');
  const showThermo = panel.querySelector<HTMLInputElement>('[name=thermo]')!;
  const keepOn = panel.querySelector<HTMLInputElement>('[name=awake]')!;
  keepOn.checked = stored.awake !== false;
  keepOn.parentElement!.hidden = !navigator.wakeLock;
  const tilted = panel.querySelector<HTMLInputElement>('[name=tilt]')!;
  tilted.checked = stored.tilt === true;
  // Only a device you hold turns the picture against gravity.
  tilted.parentElement!.hidden = !('DeviceOrientationEvent' in window && isSecureContext && matchMedia('(any-pointer: coarse)').matches);
  const followTilt = async (e?: Event): Promise<void> => {
    const still = panel.querySelector('#still')!;
    still.textContent = '';
    // Only a visitor who just asked for it waits for an answer. A page in the background gets no angles.
    const problem = await tilt.follow(tilted.checked, e?.type === 'change');
    if (problem) {
      tilted.checked = false;
      still.textContent = problem === 'refused' ? 'The browser did not allow the motion sensor.' : 'No motion sensor answered on this device.';
    }
    save({ tilt: tilted.checked });
  };
  if (tilted.checked && !tilted.parentElement!.hidden) {
    if (Tilt.asks) window.addEventListener('pointerup', followTilt, { once: true, capture: true });
    else void followTilt();
  }

  let uiSize = UI_SIZES.find(s => s === stored.ui) ?? 100;
  const sizeUi = () => {
    const inset = parseFloat(getComputedStyle(digits).left) + parseFloat(getComputedStyle(gear).right) - 12;
    const { button, panel, tray: trayScale, across, compact, meter: scale, meterTop } = fit(innerWidth - inset, innerHeight, uiSize);
    const style = document.documentElement.style;
    style.setProperty('--button-scale', String(button));
    style.setProperty('--panel-scale', String(panel));
    tray.style.setProperty('--tray-scale', String(trayScale));
    tray.classList.toggle('across', across);
    tray.classList.toggle('compact', compact);
    meter.place(scale, meterTop);
    style.setProperty('--meter-bottom', `calc(${digits.style.top} + ${digits.style.height})`);
  };
  sizeUi();
  window.addEventListener('resize', sizeUi);

  let idleTimer = 0;
  let restsAt = 0;
  const hideControls = (): void => {
    clearTimeout(idleTimer);
    document.body.classList.remove('controls');
  };
  const wake = (ms: number): void => {
    if (panel.open || paused.open) return;
    document.body.classList.add('controls');
    clearTimeout(idleTimer);
    // Motion after a press must not cut its longer rest short.
    restsAt = Math.max(restsAt, performance.now() + ms);
    idleTimer = window.setTimeout(hideControls, restsAt - performance.now());
  };
  const choose = (action: Action, keyboard: boolean, again = false) => {
    if (hands.busy) return;
    panel.close();
    tray.hidePopover();
    if (thermo.on) thermo.toggle(false);
    if (action === 'letter') {
      hands.cancel();
      desk.returnValue = '';
      return desk.showModal();
    }
    hands.select(action, keyboard, again);
    canvas.focus();
    wake(TAP_REST);
  };
  desk.addEventListener('close', () => {
    canvas.focus();
    const text = note.value.trim();
    note.value = '';
    if (desk.returnValue) hands.hold(text, false);
  });
  pieces.forEach(b => b.addEventListener('click', e => choose(b.dataset.piece as Action, !e.detail)));
  const toolKeys = new Map<string, Action>();
  tools.forEach(b => {
    const tool = b.dataset.tool as Action;
    toolKeys.set(b.getAttribute('aria-keyshortcuts')!.toLowerCase(), tool);
    b.addEventListener('click', e => choose(tool, !e.detail));
  });
  tray.addEventListener('beforetoggle', e => {
    if (e.newState !== 'open') return;
    if (hands.busy) return e.preventDefault();
    hands.select();
    fire.stopStirring();
  });
  canvas.addEventListener('pointerdown', e => {
    // The press dismissing the tray must not grab the wood behind it.
    if (!tray.matches(':popover-open')) return;
    tray.hidePopover();
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  intent.addEventListener('click', () => {
    hands.cancel();
    canvas.focus();
  });
  repeat.addEventListener('click', e => {
    if (hands.armed) choose(hands.armed, !e.detail, !hands.repeating);
  });
  swap.addEventListener('click', e => choose(hands.armed === 'roast' ? 'chestnuts' : 'roast', !e.detail));
  for (const button of turns) button.addEventListener('click', e => {
    hands.nudge(button.value);
    if (e.detail) canvas.focus();
  });
  const selectTab = (index: number): void => {
    tabs.forEach((tab, i) => {
      tab.setAttribute('aria-selected', String(i === index));
      tab.tabIndex = i === index ? 0 : -1;
      pages[i].hidden = i !== index;
    });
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
  const undoWood = panel.querySelector<HTMLButtonElement>('#undo')!;
  const redoWood = panel.querySelector<HTMLButtonElement>('#redo')!;
  shape.addEventListener('toggle', () => {
    if (shape.open) shape.scrollIntoView({ block: 'nearest' });
  });
  // Show each range without rounding the fire's exact settings. Only zero turns sparks off.
  const showKnobs = (): void => {
    for (const name of KNOBS) {
      const x = params[name];
      const radios = panel.querySelectorAll<HTMLInputElement>(`[name=${name}]`);
      if (name === 'breeze') {
        const strength = Math.abs(x - 0.5) >= 0.375 ? 2 : 1;
        radios[2 + Math.sign(x - 0.5) * strength].checked = true;
      } else {
        const steps = name === 'burn' ? [0.3, 0.5, 0.675] : [name === 'sparks' ? Number.MIN_VALUE : 0.3, 0.7];
        radios[steps.filter(step => x >= step).length].checked = true;
      }
    }
  };
  panel.querySelector('#reset-flames')!.addEventListener('click', () => {
    for (const name of KNOBS) delete preferences[name];
    Object.assign(params, defaults(), drawn(seed));
    usual = defaults();
    save({ knobs: undefined });
    rec?.change({ kind: 'params', ...params });
    showKnobs();
  });
  const openPanel = (shortcuts = false): void => {
    if (hands.busy) return;
    hands.cancel();
    tray.hidePopover();
    if (!panel.open) {
      fire.stopStirring();
      showThermo.checked = thermo.on;
      woodChanges.hidden = !hands.undos && !hands.redos;
      undoWood.disabled = !hands.undos;
      redoWood.disabled = !hands.redos;
      undoWood.querySelector('span')!.textContent = String(hands.undos);
      redoWood.querySelector('span')!.textContent = String(hands.redos);
      hideControls();
      showKnobs();
      qualityChoice.value = quality;
      brightnessChoice.value = brightness;
      lookChoice.value = look.zoom === 1 ? '1' : look.zoom < 2.3 ? '1.7' : '3';
      fpsChoice.value = fps;
      uiChoice.value = String(uiSize);
      showStats.checked = meter.shown;
      // Let the dialog restore focus before the next key, even if its close event comes later.
      canvas.focus();
      panel.showModal();
    }
    selectTab(shortcuts ? 2 : 0);
    pages[shortcuts ? 2 : 0].scrollTop = 0;
  };
  const feedOn = (): void => {
    hours.value = '0';
    stopAt = Infinity;
  };
  const applySupply = (): Tending => {
    const tending = supply();
    fire.tending = tending;
    rec?.change({ kind: 'tending', ...tending });
    return tending;
  };
  const checkTimer = (): void => {
    if (fire.tending.autoFeed && Date.now() >= stopAt) applySupply();
  };
  const checkFire = (): void => {
    checkTimer();
    awake.want(running && keepOn.checked && fire.burning);
  };
  const currentFire = (): Kept => ({
    version: __VERSION__, seed, params, fire: fire.save(), hours: hours.value, stopAt,
    manual: mode.value === 'manual' && preferredFeed === 'auto',
  });
  const back = panel.querySelector<HTMLButtonElement>('#previous')!;
  type Previous = Kept & { seedNumber: number | null };
  let previous: Previous | undefined;
  const rememberFire = (): void => {
    hush();
    // Keep one pile in this page. The next fire uses the same mutable controls.
    previous = structuredClone({ ...currentFire(), seedNumber });
    back.hidden = false;
  };
  const returnToFire = (): void => {
    if (!previous) return tell('No previous fire yet.');
    panel.close();
    restore(previous, 'The previous fire could not be opened.');
  };
  back.addEventListener('click', returnToFire);
  const relight = (opening?: Opening): void => {
    hands.cancel();
    rememberFire();
    const resumes = Date.now() >= stopAt;
    feedOn();
    if (!opening) mode.value = preferredFeed;
    tray.hidePopover();
    panel.close();
    seed = randomSeed();
    seedNumber = null;
    Object.assign(params, usual, drawn(seed), preferences);
    light(opening);
    if (resumes) applySupply();
  };
  const addWood = (): void => {
    tray.hidePopover();
    panel.close();
    hands.addWood();
  };
  gear.addEventListener('click', () => openPanel());
  const full = panel.querySelector<HTMLButtonElement>('#full')!;
  // An iPhone gives full screen to videos only.
  full.hidden = !document.fullscreenEnabled;
  const toggleFull = (): void => {
    if (full.hidden) return;
    // The page fills the screen, so take the dialog off it first.
    panel.close();
    const change = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    change.catch(() => {});
  };
  full.addEventListener('click', toggleFull);
  document.addEventListener('fullscreenchange', () => full.setAttribute('aria-pressed', String(!!document.fullscreenElement)));
  const pop = panel.querySelector<HTMLButtonElement>('#pop')!;
  pop.hidden = !window.documentPictureInPicture || query.has('still');
  pop.addEventListener('click', () => void float());
  const home = document.querySelector<HTMLButtonElement>('#home')!;
  home.addEventListener('click', () => void float());
  panel.querySelector('#lay')!.addEventListener('click', addWood);
  const undo = (redo: boolean): boolean => {
    if (!(redo ? hands.redos : hands.undos) || hands.busy || paused.open || view !== window) return false;
    panel.close();
    tray.hidePopover();
    hands.reverse(saved => light(saved, true), redo);
    return true;
  };
  undoWood.addEventListener('click', () => undo(false));
  redoWood.addEventListener('click', () => undo(true));
  panel.querySelector('#relight')!.addEventListener('click', () => relight());
  panel.querySelector('#embers')!.addEventListener('click', () => relight('embers'));
  panel.querySelector('#arrange')!.addEventListener('click', () => relight('unlit'));
  const lightPile = () => {
    if (kindle.hidden || hands.busy) return;
    panel.close();
    tray.hidePopover();
    hands.cancel();
    canvas.focus();
    if (!fire.scene.logs.length) return tell('Add some wood to light first.');
    fire.kindle();
    tell('The coals are heating the wood.');
  };
  kindle.addEventListener('click', lightPile);
  panel.querySelector('#cabin')!.addEventListener('click', () => relight('cabin'));
  let outside = false;
  panel.addEventListener('pointerdown', e => { outside = e.target === panel; });
  panel.addEventListener('click', e => {
    if (outside && e.target === panel) panel.close();
  });
  panel.addEventListener('change', (e) => {
    const t = e.target;
    if (!(t instanceof HTMLInputElement)) return;
    const knob = KNOBS.find(name => name === t.name);
    if (knob) {
      params[knob] = preferences[knob] = Number(t.value);
      const current = load();
      save({ knobs: { ...current.knobs, [knob]: params[knob] } }, current);
      rec?.change({ kind: 'params', ...params });
    } else if (t.name === 'feed' || t.name === 'load' || t.name === 'stock' || t.name === 'hours' || t === clear) {
      if (t.name === 'hours') stopAt = Number(t.value) ? Date.now() + Number(t.value) * 3_600_000 : Infinity;
      else if (t.name === 'feed' && Date.now() >= stopAt) feedOn();
      if (t.name === 'feed') preferredFeed = mode.value;
      save({ tending: { ...applySupply(), autoFeed: preferredFeed === 'auto' } });
    } else if (t.name === 'fps') {
      fps = t.value as Fps;
      override = fps === refresh.fps ? undefined : fps;
      save({ fps: override });
      cap = rateCap(fps);
      governor.reset();
      rec?.change({ kind: 'state', ...state() });
    } else if (t.name === 'speed') {
      hush();
      setSpeed(Number(t.value));
    } else if (t.name === 'quality') {
      quality = t.value as Quality;
      if (quality !== 'auto') level = Math.max(QUALITY_LEVEL[quality], floor);
      save({ quality });
      recordLimit();
      governor.reset();
      timeWhenWanted();
      const [nw, nh] = size();
      apply(nw, nh, rowsNow());
    } else if (t.name === 'look') {
      look.lean(Number(t.value) / look.zoom);
    } else if (t.name === 'brightness') {
      brightness = t.value as Brightness;
      renderer.setBrightness(brightness);
      save({ brightness });
      rec?.change({ kind: 'state', ...state() });
    } else if (t.name === 'ui') {
      uiSize = Number(t.value) as UiSize;
      sizeUi();
      save({ ui: uiSize === 100 ? undefined : uiSize });
    } else if (t === showStats) {
      showMeter(showStats.checked);
      save({ meter: showStats.checked });
    } else if (t === keepOn) {
      checkFire();
      save({ awake: t.checked });
    } else if (t === tilted) {
      void followTilt(e);
    } else if (t === showThermo) {
      thermo.toggle(t.checked);
    }
  });
  const rack = document.querySelector<HTMLButtonElement>('#rack')!;
  const thermoClose = document.querySelector<HTMLButtonElement>('#thermo [data-close]')!;
  const probeButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('#thermo button'));
  const toolbar: HTMLElement[] = [rack, add, gear];
  for (const button of [add, gear]) button.addEventListener('focus', () => tray.hidePopover());
  const items: HTMLElement[] = Array.from(tray.querySelectorAll('button'));
  let remote = false;
  const setRemote = (on: boolean) => {
    if (!on) hands.leaveRemote();
    remote = on;
    document.body.classList.toggle('remote', on);
  };
  const nearer: Record<string, number> = { '+': 1.4, '=': 1.4, '-': 1 / 1.4 };
  let heldArrow = '';
  window.addEventListener('keydown', (e) => {
    if (lost || desk.open || e.isComposing || e.defaultPrevented) return;
    if (e.altKey) {
      // Some layouts type brackets with Option or AltGr.
      if (hands.lifting && (e.key === '[' || e.key === ']') && !e.metaKey &&
          (!e.ctrlKey || e.getModifierState('AltGraph')) && hands.key(e)) e.preventDefault();
      return;
    }
    const key = e.key.toLowerCase();
    if (e.ctrlKey || e.metaKey) {
      if (!e.repeat && (key === 'z' || (key === 'y' && e.ctrlKey && !e.shiftKey)) &&
          undo(e.shiftKey || key === 'y')) e.preventDefault();
      return;
    }
    if (paused.open) {
      if (forward.key(e)) return;
      if (key === 'p' && !e.repeat) resume();
      else if (nearer[key]) {
        look.lean(nearer[key]);
        reframe();
      }
      else if (key.startsWith('arrow')) {
        const row = photo.hasAttribute('href') ? [play, next, photo, pick] : [play, next, pick];
        const step = key === 'arrowright' || key === 'arrowdown' ? 1 : -1;
        row[Math.min(Math.max(row.indexOf(document.activeElement as typeof play) + step, 0), row.length - 1)].focus();
      }
      else if (e.repeat && key === 'enter') e.preventDefault();
      return;
    }
    if (key === 'o' && !e.repeat) void float();
    if (view !== window) return;
    // Holding Up must still reach and use the very top of the fire.
    const pastTop = remote && key === 'arrowup' && !e.repeat && !e.shiftKey;
    if (hands.key(e, pastTop || (remote && key === 'enter') ? intent : undefined)) {
      e.preventDefault();
      return;
    }
    const dx = Number(key === 'arrowright') - Number(key === 'arrowleft');
    const dy = Number(key === 'arrowdown') - Number(key === 'arrowup');
    const row = [...(hands.lifting ? turns : [repeat, swap].filter(b => !b.hidden)), intent];
    if ((dx || dy) && row.length > 1 && row.includes(e.target as HTMLButtonElement)) {
      if (dx) row[(row.indexOf(e.target as HTMLButtonElement) + dx + row.length) % row.length].focus();
      else if (!e.repeat && dy > 0) canvas.focus();
      e.preventDefault();
      return;
    }
    if (remote && (dx || dy) && (e.target === intent || probeButtons.includes(e.target as HTMLButtonElement))) {
      if (dx && e.target !== intent) {
        const i = probeButtons.indexOf(e.target as HTMLButtonElement);
        probeButtons[(i + dx + probeButtons.length) % probeButtons.length].focus();
      } else if (!e.repeat && dy !== -1) canvas.focus();
      e.preventDefault();
      return;
    }
    const bar = kindle.hidden || !said.classList.contains('said') || thermo.on ? toolbar : [...toolbar, kindle];
    const navigating = (dx || dy) && (bar.includes(e.target as HTMLElement) || tray.matches(':popover-open'));
    if (thermo.on && !panel.open && !hands.busy && (dx || dy) && !navigating) {
      const step = e.shiftKey ? 0.05 : 0.01;
      heldArrow = e.repeat ? e.key : '';
      if (pastTop && thermo.v === 0 && e.target === canvas) thermoClose.focus();
      else {
        thermo.nudge(dx * step * canvas.clientHeight / canvas.clientWidth, dy * step, e.repeat);
        look.follow(thermo.u, thermo.v);
      }
      e.preventDefault();
      return;
    }
    const armed = hands.armed; // Leaving remote mode can put Sweep away before X toggles it.
    const tool = toolKeys.get(key);
    if (key === 'tab' || key === 'h' || key === '?' || /^[1-4]$/.test(key) || tool || (key === 't' && !panel.open)) setRemote(false);
    if (e.repeat) {
      if (key === 'enter' || (remote && dy && panel.open && e.target !== pages[2])) e.preventDefault();
      return;
    }
    if (key === 'escape' && tray.matches(':popover-open')) return;
    if ((key === 'escape' && (hands.busy || hands.armed)) || (hands.lifting && tool === armed)) hands.cancel();
    else if (key === 'r' && e.shiftKey) returnToFire();
    else if (key === 'r') relight();
    else if (/^[1-4]$/.test(key)) {
      const piece = (['log', 'split', 'twig', 'cone'] as const)[+key - 1];
      hands.shortcut(() => choose(piece, true, hands.armed === piece && !hands.repeating));
    } else if (tool) {
      // The key that opens the letter must not write in it.
      if (tool === 'letter') e.preventDefault();
      hands.shortcut(() => {
        if (tool === 'roast' && isTreat(armed)) swap.click();
        else if (armed === tool) hands.cancel();
        else choose(tool, true);
      });
    } else if (key === 'a') hands.shortcut(addWood);
    else if (hands.busy) return;
    else if (key === 'l') lightPile();
    else if (key === 'z') undo(e.shiftKey);
    else if (key === 'p') pause();
    else if (key === 'v') record();
    else if (key === ',') {
      setSpeed(speed === 0.25 ? 1 : speed / 2);
      tell(speed === 1 ? 'Normal speed' : speed === 0.5 ? 'Half speed' : 'Quarter speed');
    } else if (key === 't') {
      hands.cancel();
      tray.hidePopover();
      thermo.toggle();
      showThermo.checked = thermo.on;
      if (thermo.on && !panel.open) canvas.focus();
    } else if (key === 'm') {
      showMeter(!meter.shown);
      showStats.checked = meter.shown;
      save({ meter: meter.shown });
    } else if (key === '?' || key === 'h') openPanel(key === '?');
    else if (key === 's') toggleFull();
    else if (nearer[key]) look.lean(nearer[key]);
    else if (thermo.on && !panel.open && !navigating) {
      if (key === 'escape') thermo.toggle(false);
      else if (key === 'u') thermo.switchUnit();
      else if (key === 'i') thermo.map();
      else if (key === 'd') thermo.air();
      else if ((key === 'enter' || key === ' ') && (e.target === document.body || e.target === canvas)) thermo.pin();
      else return;
      e.preventDefault();
    } else if ((!hands.armed || navigating) && !e.shiftKey && !document.body.matches(':active')) {
      const target = e.target as HTMLElement;
      if ((dx || dy) && target instanceof HTMLButtonElement) setRemote(true);
      if (!panel.open && !tray.matches(':popover-open') && (target === canvas || target === document.body)) {
        if (key === 'escape') look.lean(0);
        if (!dx && !dy && key !== 'enter') return;
        setRemote(true);
        add.focus();
      } else if (!remote) return;
      else if (panel.open) {
        // Move between rows without changing a value. Left and Right stay native.
        const input = target instanceof HTMLInputElement;
        if (input && target.type === 'checkbox' && key === 'enter') {
          e.preventDefault();
          target.click();
          return;
        }
        const step = input && target.type === 'radio' && key === 'enter' ? 1 : dy;
        if (!step || (target === pages[2] && target.scrollTop)) return;
        const rows = Array.from(panel.querySelectorAll<HTMLElement>(
          '#full, #pop, .close, [aria-selected=true], summary, input:checked, input[type=checkbox], section button:enabled, section[tabindex]'
        )).filter(el => el.checkVisibility());
        const i = input ? rows.findIndex(row => row instanceof HTMLInputElement && row.name === target.name) : rows.indexOf(target);
        if (i < 0 || !rows[i + step]) return;
        rows[i + step].focus();
      } else if (tray.matches(':popover-open')) {
        const i = items.indexOf(target);
        if (target === rack && key === 'enter') {
          tray.hidePopover();
          hideControls();
          canvas.focus();
        } else if (target === rack && (dx || dy)) items[0].focus();
        else if (i >= 0 && dx) items[Math.max(0, Math.min(items.length - 1, i + dx))].focus();
        else if (i >= 0 && dy) {
          // The rows differ in length and stand side by side in a low window.
          const from = target.getBoundingClientRect();
          const away = (b: HTMLElement): number => {
            const r = b.getBoundingClientRect(), rows = dy * (r.top - from.top);
            return rows > 1 ? 1000 * rows + Math.abs(r.left + r.right - from.left - from.right) : Infinity;
          };
          const next = items.reduce((a, b) => away(b) < away(a) ? b : a);
          (away(next) < Infinity ? next : dy < 0 ? rack : target).focus();
        } else return;
      } else {
        const i = bar.indexOf(target);
        if (i < 0) return;
        if (key === 'escape') {
          hideControls();
          canvas.focus();
        } else if (dx || dy) bar[(i + dx + dy + bar.length) % bar.length].focus();
        else return;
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
  let air = false;
  canvas.addEventListener('click', e => {
    // Let the tap land before revealing any button underneath it.
    if (e.pointerType !== 'mouse') wake(TAP_REST);
    air = (e.detail === 1 || air) && !hands.touchedWood;
  });
  canvas.addEventListener('dblclick', () => { if (air && !thermo.on && view === window) openPanel(); });
  const aim = (e: PointerEvent, force: boolean): void => {
    if (force || !thermo.pinned) heldArrow = '';
    thermo.aim(...look.at(e.clientX / canvas.clientWidth, e.clientY / canvas.clientHeight), force);
  };
  canvas.addEventListener('pointerdown', e => {
    if (!thermo.on || e.button !== 0 || hands.busy) return;
    aim(e, true);
    thermo.pin(e.pointerType === 'mouse' ? !thermo.pinned : true);
  });
  canvas.addEventListener('pointermove', e => {
    if (!thermo.on || hands.busy) return;
    if (e.pointerType === 'mouse') aim(e, false);
    else if (e.buttons) aim(e, true);
  });
  canvas.addEventListener('pointerup', e => {
    if (thermo.pinned && e.pointerType !== 'mouse') thermo.settle();
  });

  const stopStirring = (): void => fire.stopStirring();
  canvas.addEventListener('pointerleave', stopStirring);
  for (const event of ['pointercancel', 'blur', 'keydown', 'wheel']) {
    window.addEventListener(event, stopStirring);
  }
  document.addEventListener('visibilitychange', stopStirring);
  window.addEventListener('pointerdown', (e) => {
    // Keep the cancel button under the pointer until the click lands.
    if (!intent.parentElement!.contains(e.target as Node)) setRemote(false);
    stopStirring();
    if (e.pointerType === 'mouse') wake(MOUSE_REST);
  });
  window.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'touch') wake(MOUSE_REST);
    if (thermo.on || hands.busy || hands.armed || e.buttons || tray.matches(':popover-open') || e.pointerType !== 'mouse' || e.target !== canvas ||
        canvas.hasPointerCapture(e.pointerId) || panel.open || document.hidden) return stopStirring();
    const { x, y } = hands.picture(e);
    fire.stir(x, y);
  });
  add.addEventListener('pointerdown', () => {
    tray.hidePopover();
    wake(TAP_REST);
  });
  // A used Add wood stays in reach for the next piece.
  add.addEventListener('pointerup', () => wake(TAP_REST));
  document.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') hideControls(); });
  document.addEventListener('visibilitychange', hideControls);
  window.addEventListener('blur', hideControls);

  // ---- Pacing ----
  // A hidden tab can outlive the recovery window without drawing a single frame.
  let recoverySteps = priorLosses > 0 ? RECOVERED / DT : 0;
  let last = performance.now();
  let resizeAt = Infinity;
  const observer = new ResizeObserver(() => {
    stopStirring();
    resizeAt = performance.now() + 100;
  });
  observer.observe(canvas);
  const resetClock = (): void => {
    last = performance.now();
    cap?.reset();
    refresh = new Refresh();
    // The GPU's times start afresh, without the frames before the tab was hidden.
    reportAt = last + 1000;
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
      renderer.resize(w, h);
    }
    fitCanvas();
    try {
      fire.resize(w, h, rows);
      thermo.reset();
    } catch (e) {
      // A window this device cannot hold a grid for stops the fire with the message.
      lost = true;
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
  const govern = (gpu: number | undefined): void => {
    if (!governed() || fire.age < 1) return;
    // At 30 fps a draw normally includes two steps. Give it the whole draw period.
    const next = governor.judge(level, gpu, budget, cap?.period ?? refresh.period);
    if (next === level) return;
    rec?.change({ kind: 'level', from: level, to: next, gpuMs: gpu ?? null });
    level = next;
    const [nw, nh] = size();
    apply(nw, nh, rowsNow());
  };

  let reportAt = performance.now() + 1000;
  let running = !query.has('still');
  if (running) awake.want(keepOn.checked);
  const askAwake = (): void => void awake.ask();
  document.addEventListener('visibilitychange', askAwake);
  for (const press of ['pointerup', 'keydown']) window.addEventListener(press, askAwake, true);
  // What the meter shows: frames a second, and this side's milliseconds per frame.
  let meterAt = performance.now() + 250;
  let meterFrames = 0;
  let meterStart = performance.now();
  let jsMs = 0;
  let drawnOnce = false;

  let nextFrame = 0;
  let clip: Clip | undefined;
  // A hidden tab gets no frames, so the window that shows the fire paces it. Its clock has its own zero.
  const schedule = (): void => {
    const ahead = view.performance.timeOrigin - performance.timeOrigin;
    nextFrame = view.requestAnimationFrame(now => frame(now + ahead));
  };
  const show = (where: typeof view): void => {
    view.cancelAnimationFrame(nextFrame);
    view = where;
    view.document.body.prepend(canvas);
    document.body.classList.toggle('afloat', view !== window);
    refresh = new Refresh();
    resizeAt = 0;
    schedule();
  };
  const float = async (): Promise<void> => {
    if (view !== window) return view.close();
    if (pop.hidden || lost) return;
    const small = await window.documentPictureInPicture!.requestWindow({ width: 480, height: 300 }).catch(() => {});
    if (!small) return;
    if (lost || paused.open) return small.close();
    if (document.fullscreenElement) void document.exitFullscreen();
    hands.cancel();
    thermo.toggle(showThermo.checked = false);
    tray.hidePopover();
    panel.close();
    small.document.title = document.title;
    small.document.head.append(document.querySelector('style')!.cloneNode(true));
    small.addEventListener('resize', () => { resizeAt = performance.now() + 100; });
    small.addEventListener('keydown', e => { if (e.key.toLowerCase() === 'o' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) small.close(); });
    small.addEventListener('pagehide', () => show(window));
    show(small);
    home.focus();
  };

  const frame = (now: number): void => {
    if (lost) return;
    refresh.tick(now);
    if (!override && refresh.fps && fps !== refresh.fps) {
      fps = refresh.fps;
      cap = rateCap(fps);
      governor.reset();
      fpsChoice.value = fps;
      rec?.change({ kind: 'state', ...state() });
    }
    if (cap && running && !cap.take(now, !override)) {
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
    // Draw the picture larger once it comes to rest. Until then it stretches.
    if (glide(dt)) resizeAt = now + 150;
    if (now >= resizeAt) {
      // Quality may have changed while the window was settling.
      const [nw, nh] = size();
      resizeAt = Infinity;
      if (nw !== w || nh !== h || !fitted()) {
        apply(nw, nh, rowsNow());
        refresh = new Refresh();
        governor.reset();
      }
    }
    cpu?.open('advance');
    const { most, regular } = batch[fps];
    const steps = running ? fire.advance(dt * speed, params, most, regular) : 0;
    cpu?.close();
    cpu?.open('draw');
    draw(undefined, i, running && !steps && (speed < 1 || fps === 'uncapped'));
    clip?.add(now);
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
    const spans = cpu;
    if (spans && !drawnOnce) {
      drawnOnce = true;
      // Its pipelines are built in the browser's GPU process, so their cost shows here.
      void device.queue.onSubmittedWorkDone().then(() => spans.startup.push({ name: 'first frame done, since the page opened', ms: performance.now(), parent: null }));
    }
    const spent = performance.now() - t0;
    jsMs += 0.1 * (spent - jsMs);
    if (i >= 0) rec?.drew(i, steps, spent);
    meterFrames++;
    if (meter.shown && now > meterAt) {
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
      checkFire();
      cpu?.open('govern');
      govern(timing?.report()?.mean);
      cpu?.close();
    }
    cpu?.close();
    if (running) schedule();
    // The loop's last frame has no next one to read its times.
    else timing?.flush();
  };

  /** One frame into `target`, or the canvas; `tag` names the frame to the record. */
  const draw = (target?: GPUTextureView, tag = -1, between = false): void => {
    cpu?.open('draw/view');
    const encoder = device.createCommandEncoder();
    if (between) {
      if (hands.busy) hands.between();
      // In slow motion even capped displays can draw between physics ticks.
      fire.glide(encoder, (cap?.period ?? refresh.period) * speed);
    }
    renderer.update(fire.alpha, fire.reach());
    renderer.show(look, canvas.width, canvas.height);
    cpu?.close();
    cpu?.open('draw/encode');
    renderer.frame(encoder, target ?? context.getCurrentTexture().createView(), passes, thermo.mapped, thermo.flow);
    if (!target) thermo.encode(encoder, fire);
    cpu?.close();
    timing?.finish(tag);
    cpu?.open('draw/submit');
    device.queue.submit([encoder.finish()]);
    if (thermo.on) thermo.submitted();
    cpu?.close();
  };

  // A phone can discard a hidden tab without another event. A lost device reloads the page.
  const keep = (e: Event): void => {
    if (!keeps || (e.type === 'visibilitychange' && !document.hidden)) return;
    hands.rest();
    try {
      sessionStorage.setItem(KEPT, JSON.stringify(currentFire()));
    } catch { /* Without storage a reload lights a fresh fire. */ }
  };
  document.addEventListener('visibilitychange', keep);
  window.addEventListener('pagehide', keep);

  // What the CPU did before this is the page's start.
  cpu?.started();
  schedule();

  const play = paused.querySelector<HTMLButtonElement>('#resume')!;
  const next = paused.querySelector<HTMLButtonElement>('#next')!;
  const photo = paused.querySelector<HTMLAnchorElement>('#photo')!;
  const pick = paused.querySelector<HTMLButtonElement>('#pick')!;
  let snapshot = 0;
  let settle: number;
  const pause = (): void => {
    if (!running || lost || hands.busy) return;
    panel.close();
    tray.hidePopover();
    hands.rest();
    hideControls();
    fire.stopStirring();
    canvas.focus();
    paused.showModal();
    cancelAnimationFrame(nextFrame);
    clip?.interrupt();
    awake.want(false);
    rec?.change({ kind: 'pause' });
    void rec?.close();
    prepare();
  };
  const discard = (): void => {
    snapshot++;
    clearTimeout(settle);
    if (photo.hasAttribute('href')) URL.revokeObjectURL(photo.href);
    photo.removeAttribute('href');
  };
  const prepare = (): void => {
    if (!paused.open || lost) return;
    // Read the bare canvas in the same turn as a draw. A presented WebGPU texture is discarded.
    const id = ++snapshot;
    photo.textContent = 'Preparing…';
    draw();
    const held = JSON.stringify({ format: FORMAT, seed, params, fire: fire.save() } satisfies Held & { format: number });
    // Chrome can leave an idle PNG encoder waiting until the next input
    // when the page stops asking for frames. Leave the fire itself still.
    let pending = true;
    const wait = () => { if (pending && paused.open && id === snapshot) requestAnimationFrame(wait); };
    wait();
    canvas.toBlob(async plain => {
      pending = false;
      if (id !== snapshot) return;
      const blob = plain && await tuck(plain, held).catch(() => plain);
      if (!paused.open || id !== snapshot) return;
      if (blob) photo.href = URL.createObjectURL(blob);
      photo.textContent = blob ? 'Save photo' : 'Photo unavailable';
    });
  };
  let framing = 0;
  /** Moves the picture while the fire stands still and nothing else draws it. */
  const reframe = (): void => {
    if (!paused.open || lost || framing) return;
    discard();
    photo.textContent = 'Preparing…';
    const move = (): void => {
      framing = 0;
      if (!paused.open || lost) return;
      if (glide(DT)) {
        draw();
        framing = requestAnimationFrame(move);
        return;
      }
      // A window that changed meanwhile waits for the fire to go on.
      if (fitted()) apply(...size(), rowsNow());
      prepare();
    };
    framing = requestAnimationFrame(move);
  };
  let turning = 0;
  const roam = (e: WheelEvent): void => {
    if (e.altKey || e.metaKey) return;
    // The wheel turns wood in the hand. Let it run out after you let go.
    if (hands.busy || e.timeStamp - turning < 300) {
      if (!e.ctrlKey) turning = e.timeStamp;
      return;
    }
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 1 / 3 : e.deltaMode === 2 ? 3 : 0.01;
    // A pinch on a trackpad arrives as a wheel with Ctrl and in small parts.
    const by = Math.exp(Math.max(-0.25, Math.min(0.25, -(e.ctrlKey ? e.deltaY * 0.01 : e.shiftKey ? 0 : e.deltaY * unit * 0.2))));
    const aside = e.shiftKey ? e.deltaX || e.deltaY : e.deltaX;
    look.lean(by, e.clientX / canvas.clientWidth, e.clientY / canvas.clientHeight, e.ctrlKey ? 0 : -aside * unit * 0.1);
    reframe();
  };
  canvas.addEventListener('wheel', roam, { passive: false });
  paused.addEventListener('wheel', roam, { passive: false });
  const forward = advance(next, first => {
    if (!paused.open || lost) return forward.stop();
    if (first) {
      discard();
      photo.textContent = 'Preparing…';
    }
    checkTimer();
    timing?.flush();
    // Leave room for the fractional step from before the pause.
    fire.advance(DT, params, 2);
    draw();
  }, () => {
    // A run of quick taps needs only the last picture.
    if (paused.open) settle = window.setTimeout(prepare, 100);
  });
  const resume = (): void => {
    if (!paused.open) return;
    paused.close();
    forward.stop();
    discard();
    if (!running || lost) return;
    resetClock();
    meterStart = last;
    meterAt = last + 250;
    meterFrames = 0;
    // The timer counts wall time, including the pause. Check it before adding any more wood.
    checkFire();
    schedule();
  };
  panel.querySelector('#pause')!.addEventListener('click', pause);

  const film = panel.querySelector<HTMLButtonElement>('#film')!;
  void Clip.possible().then(yes => { film.hidden = !yes; });
  const record = (): void => {
    if (film.hidden || clip) return;
    panel.close();
    clip = new Clip(canvas, video => {
      clip = undefined;
      if (!video) return tell('The clip stopped. Keep the fire in sight while it records.');
      const link = document.createElement('a');
      link.href = URL.createObjectURL(video);
      link.download = 'hearth.mp4';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
      tell('Saved hearth.mp4.');
    });
    tell('Recording ten seconds.');
  };
  film.addEventListener('click', record);
  document.addEventListener('visibilitychange', () => { if (document.hidden) clip?.interrupt(); });
  play.addEventListener('click', resume);
  paused.addEventListener('cancel', e => { e.preventDefault(); resume(); });

  const restore = (held: Held | Previous, problem: string): void => {
    hands.cancel();
    const knobs = { ...defaults(), ...held.params };
    let next: Fire;
    try {
      next = new Fire(kernels, renderer, passes, held.seed, rowsNow(), knobs, held.fire);
    } catch {
      return tell(problem);
    }
    tray.hidePopover();
    rememberFire();
    const feeding = fire.tending.autoFeed;
    seed = held.seed;
    seedNumber = null;
    Object.assign(params, knobs);
    mode.value = preferredFeed;
    if ('seedNumber' in held) {
      seedNumber = held.seedNumber;
      if (held.manual) mode.value = 'manual';
      hours.value = held.hours;
      stopAt = held.stopAt ?? Infinity;
    }
    light(next);
    if (feeding !== fire.tending.autoFeed) rec?.change({ kind: 'tending', ...fire.tending });
    showKnobs();
  };
  favorite(panel, () => {
    draw();
    return { at: Date.now(), seed, params, fire: fire.save(), preview: thumbnail(canvas) };
  }, saved => {
    panel.close();
    restore(saved, 'This saved fire is damaged.');
  });
  /** Lights the fire a photo holds, as it lay and burned when the photo was taken. */
  const openPhoto = async (file: Blob): Promise<void> => {
    const held: unknown = await untuck(file).then(text => text && JSON.parse(text)).catch(() => undefined);
    if (lost || !running) return;
    resume();
    panel.close();
    if (!held) return tell('This picture holds no fire.');
    if ((held as { format?: number }).format !== FORMAT) return tell('This photo is from another version of the fireplace.');
    const problem = 'The fire in this photo is damaged.';
    if (!sound(held)) return tell(problem);
    restore(held, problem);
  };
  // Its own Cancel would end the pause from inside that dialog.
  const picker = document.querySelector<HTMLInputElement>('#picker')!;
  for (const button of [pick, panel.querySelector('#unpack')!]) button.addEventListener('click', () => picker.click());
  picker.addEventListener('change', () => {
    if (picker.files?.length) void openPhoto(picker.files[0]);
    // The same photo can be chosen again.
    picker.value = '';
  });
  // A file dropped anywhere else would replace the page.
  window.addEventListener('dragover', e => e.preventDefault());
  window.addEventListener('drop', e => {
    e.preventDefault();
    const file = e.dataTransfer?.files[0];
    if (file) void openPhoto(file);
  });

  const state = (): RecordState => {
    const dpr = view.devicePixelRatio || 1;
    return {
      fps, speed, quality, brightness, level, scale: scaleNow(), canvas: [w, h], viewport: [Math.round(view.innerWidth * dpr), Math.round(view.innerHeight * dpr)], dpr,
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
    version: __VERSION__,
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
    },
    set(p: Partial<Params>): void {
      for (const k of KNOBS) if (p[k] !== undefined) params[k] = p[k];
    },
    relight(n: number): void {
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
    /** Steps the fire `steps` solver steps, handed to it `per` at a time as a display's frames would. */
    async batched(steps: number, per: number): Promise<void> {
      const end = fire.steps + steps;
      while (fire.steps < end) {
        fire.advance(Math.min(per, end - fire.steps) / 60, params, per);
        await device.queue.onSubmittedWorkDone();
      }
    },
    /** The projected field buffer and where each field lies, for measuring the fire. */
    async readFront(): Promise<{ f: Float32Array; at: Record<string, number>; nx: number; ny: number; h: number }> {
      const g = fire.volume.grid;
      const buf = device.createBuffer({ size: g.bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const encoder = device.createCommandEncoder();
      encoder.copyBufferToBuffer(g.buffer, 0, buf, 0, g.bytes);
      device.queue.submit([encoder.finish()]);
      await buf.mapAsync(GPUMapMode.READ);
      const f = new Float32Array(buf.getMappedRange().slice(0));
      buf.unmap();
      buf.destroy();
      return { f, at: g.at, nx: g.nx, ny: g.ny, h: g.h };
    },
    /**
     * The flame's height above the bed over `seconds`, as the terminal's dump measures it:
     * in each column the highest cell whose light after exposure reaches a dim red, on
     * the quarter of the columns in sight where it stands tallest on average.
     */
    async flameTop(seconds: number, every = 0.1): Promise<{ mean: number; half: number; tenth: number }> {
      const rows: number[][] = [];
      for (let s = 0; s < seconds; s += every) {
        await hooks.run(every);
        const { f, at, nx, ny, h: cell } = await hooks.readFront();
        const half = fire.scene.halfWidth / cell;
        const tops: number[] = [];
        for (let i = Math.ceil(0.5 * nx - half); i < Math.floor(0.5 * nx + half); i++) {
          let top = 0;
          for (let j = ny - 1; j >= 0; j--) {
            const k = j * nx + i;
            const light = 4 * f[at.light + k];
            if (light >= 0.05) {
              top = Math.max((j + 0.5) * cell - BED_TOP, 0);
              break;
            }
          }
          tops.push(top);
        }
        rows.push(tops);
      }
      const cols = rows[0].length;
      const meanTop = (i: number): number => rows.reduce((a, r) => a + r[i], 0);
      const axes = Array.from({ length: cols }, (_, i) => i).sort((a, b) => meanTop(b) - meanTop(a)).slice(0, Math.ceil(cols / 4));
      const tops = rows.flatMap((r) => axes.map((i) => r[i])).sort((a, b) => a - b);
      const reached = (share: number): number => tops[Math.floor((1 - share) * (tops.length - 1))];
      return { mean: tops.reduce((a, b) => a + b, 0) / tops.length, half: reached(0.5), tenth: reached(0.1) };
    },
    /** The flames' light, as the dump measures it, in rows `j0` to `j1` of the columns in sight. */
    async lightRows(j0: number, j1: number): Promise<{ light: Float32Array; cols: number; rows: number; cell: number; bedSurface: number }> {
      const g = fire.volume.grid;
      const n = (j1 - j0) * g.nx;
      const buf = device.createBuffer({ size: 4 * n, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const encoder = device.createCommandEncoder();
      encoder.copyBufferToBuffer(g.buffer, 4 * (g.at.light + j0 * g.nx), buf, 0, 4 * n);
      device.queue.submit([encoder.finish()]);
      await buf.mapAsync(GPUMapMode.READ);
      const f = new Float32Array(buf.getMappedRange().slice(0));
      buf.unmap();
      buf.destroy();
      const half = Math.floor(fire.scene.halfWidth / g.h);
      const i0 = Math.ceil(0.5 * g.nx - half);
      const cols = 2 * half;
      const rows = j1 - j0;
      const light = new Float32Array(cols * rows);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const k = r * g.nx + i0 + c;
          light[r * cols + c] = 4 * f[k];
        }
      }
      return { light, cols, rows, cell: g.h, bedSurface: BED_SURFACE };
    },
    grid(rows: number): void {
      apply(w, h, rows);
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
      const texture = device.createTexture({ size: [w, h], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
      const bpr = Math.ceil((4 * w) / 256) * 256;
      const buf = device.createBuffer({ size: bpr * h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      renderer.update(alpha, fire.reach());
      const encoder = device.createCommandEncoder();
      renderer.frame(encoder, texture.createView(), passes, thermo.mapped, thermo.flow);
      encoder.copyTextureToBuffer({ texture }, { buffer: buf, bytesPerRow: bpr }, [w, h]);
      device.queue.submit([encoder.finish()]);
      await buf.mapAsync(GPUMapMode.READ);
      const src = new Uint8Array(buf.getMappedRange());
      const out = new Uint8Array(4 * w * h);
      const bgra = format === 'bgra8unorm';
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const s = y * bpr + 4 * x;
          const d = 4 * (y * w + x);
          out[d] = src[s + (bgra ? 2 : 0)];
          out[d + 1] = src[s + 1];
          out[d + 2] = src[s + (bgra ? 0 : 2)];
          out[d + 3] = 255;
        }
      }
      buf.unmap();
      buf.destroy();
      texture.destroy();
      return { width: w, height: h, rgba: out, tending };
    },
    /** Frames at the display's pace for `seconds`, and the GPU and CPU times they took. */
    async bench(seconds: number): Promise<unknown> {
      hands.stopSpraying();
      running = false;
      timing?.flush();
      await device.queue.onSubmittedWorkDone();
      timing?.report();
      const frameGpu: number[] = [];
      const passesSum: Record<string, number> = {};
      let windows = 0;
      const cpu: number[] = [];
      const intervals: number[] = [];
      const t0 = performance.now();
      let prev = t0;
      let steps = 0;
      const collect = (): void => {
        const r = timing?.report();
        if (!r) return;
        windows++;
        frameGpu.push(...r.all);
        for (const [k, v] of Object.entries(r.passes)) passesSum[k] = (passesSum[k] ?? 0) + v;
      };
      await new Promise<void>((done) => {
        const tick = (now: number): void => {
          intervals.push(now - prev);
          prev = now;
          const c0 = performance.now();
          steps += fire.advance(Math.min((now - last) / 1000, 0.25), params, batch.uncapped.most);
          last = now;
          draw();
          cpu.push(performance.now() - c0);
          if (now > reportAt) {
            reportAt = now + 1000;
            collect();
          }
          if (now - t0 < seconds * 1000) requestAnimationFrame(tick);
          else done();
        };
        last = performance.now();
        requestAnimationFrame(tick);
      });
      timing?.flush();
      await device.queue.onSubmittedWorkDone();
      await new Promise((r) => setTimeout(r, 200));
      collect();
      const stats = (xs: number[]): { mean: number; p50: number; p99: number; max: number } | undefined => {
        if (!xs.length) return undefined;
        const s2 = xs.slice().sort((a, b) => a - b);
        return { mean: s2.reduce((a, b) => a + b, 0) / s2.length, p50: s2[Math.floor(0.5 * s2.length)], p99: s2[Math.floor(0.99 * (s2.length - 1))], max: s2[s2.length - 1] };
      };
      intervals.shift();
      const passMeans: Record<string, number> = {};
      for (const [k, v] of Object.entries(passesSum)) passMeans[k] = v / Math.max(windows, 1);
      return { seconds, frames: cpu.length, steps, gpuFramesTimed: frameGpu.length, cpuMs: stats(cpu), intervalMs: stats(intervals), gpuMs: stats(frameGpu), passes: passMeans };
    },
  };
  (window as unknown as { ttfp: typeof hooks }).ttfp = hooks;
}

declare const __DEV__: boolean;
declare const __VERSION__: string;

start().catch((e: unknown) => {
  console.error(e);
  fail(e instanceof Error ? e.message : String(e));
});
