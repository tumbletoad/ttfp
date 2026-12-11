// TTFP in the browser: a fireplace that fills the window, simulated and lit on the GPU.
// This file starts the GPU, paces the fire to the display, takes the keys and touches,
// and keeps the frame rate on slower hardware by easing the resolution down.

import { Fire } from './fire';
import { Governor, type Level } from './govern';
import { Kernels } from './grid';
import { type Params, defaults, intensityLabel } from './life';
import { Meter, drawGear } from './meter';
import { Cap } from './pace';
import { cpu } from './profile';
import { type RecordChange, type RecordState, type Recording, Recorder } from './record';
import { Renderer } from './render';
import { type Key, Rng, seedOf } from './rng';
import { sootTable } from './spectrum';
import { INSIDE, LABELS, type Label, type Method, type Passes, Timing } from './timing';
import { type Volume, volumeOptions } from './volume';

/** Steps the solver may catch up on in one frame. A slower GPU shows the fire slower. */
const MOST_STEPS = 3;
/**
 * Render scales and grid rows the governor steps through, best first, and the 3D
 * solver's rows when it runs. The 2D path leaves `vox` aside.
 */
const LEVELS: Level[] = [
  { scale: 1, rows: 384, vox: 128 },
  { scale: 0.85, rows: 384, vox: 128 },
  { scale: 0.75, rows: 320, vox: 96 },
  { scale: 0.75, rows: 256, vox: 96 },
  { scale: 0.6, rows: 256, vox: 64 },
  { scale: 0.6, rows: 192, vox: 64 },
  { scale: 0.5, rows: 128, vox: 64 },
];
type Rebuild = Extract<RecordChange, { kind: 'rebuild' }>;
const STORE = 'ttfp-web';
/** How long the gear stays after the mouse rests, and after a tap, milliseconds. */
const GEAR_REST = 1200;
const GEAR_TAPPED = 4000;
const KNOBS = ['intensity', 'spread', 'draft', 'chimney', 'sparks'] as const;
type Knob = (typeof KNOBS)[number];

const query = new URLSearchParams(location.search);
const solver3d = volumeOptions(query);
const canvas = document.querySelector('canvas') as HTMLCanvasElement;
const hint = document.getElementById('hint') as HTMLDivElement;
const panel = document.getElementById('panel') as HTMLFormElement;

const FPS = ['60', 'uncapped'] as const;
type Fps = (typeof FPS)[number];
const QUALITIES = ['auto', 'high', 'medium', 'low'] as const;
type Quality = (typeof QUALITIES)[number];
const METER = ['on', 'off'] as const;

/** The address's value of `key` if it is one of `all`. */
function chosen<T extends string>(key: string, all: readonly T[]): T | undefined {
  const v = query.get(key);
  return all.find((a) => a === v);
}

/** What a visit leaves for the next: how the page runs and shows. The fire starts from its defaults every time. */
interface Stored {
  level?: number;
  fps?: Fps;
  quality?: Quality;
  meter?: boolean;
  /** Devices lost in a row, each followed by a reload a level lower. */
  losses?: number;
}
const STORED = ['level', 'fps', 'quality', 'meter', 'losses'] as const;
/** Reloads after losing the device before the page gives up and says so. */
const MOST_RECOVERIES = 2;
/** How long the fire must burn after a reload before losing the device counts afresh, seconds. */
const RECOVERED = 60;

/** The level each fixed quality keeps. Auto lets the governor choose. */
const QUALITY_LEVEL: Record<Exclude<Quality, 'auto'>, number> = { high: 0, medium: 2, low: 4 };

function load(): Stored {
  try {
    const all = JSON.parse(localStorage.getItem(STORE) ?? '{}') as Record<string, unknown>;
    return Object.fromEntries(STORED.filter((k) => k in all).map((k) => [k, all[k]])) as Stored;
  } catch {
    return {};
  }
}

/**
 * Saves `change` over what is stored, and drops what an older version stored beside it.
 * Says whether it was stored: private windows may refuse storage, and the fire burns the
 * same without it.
 */
function save(change: Stored): boolean {
  try {
    localStorage.setItem(STORE, JSON.stringify({ ...load(), ...change }));
    return true;
  } catch {
    return false;
  }
}

function fail(why: string): void {
  const m = document.getElementById('message') as HTMLDivElement;
  m.hidden = false;
  const detail = m.querySelector('.why');
  if (detail) detail.textContent = why;
  canvas.hidden = true;
}

const clamp01 = (x: number): number => Math.min(Math.max(x, 0), 1);
const tenth = (x: number): number => Math.round(x * 10) / 10;

/**
 * A start value from the address. The intensity is in percent, as `60` or `60%`, and a
 * fraction below 1, as `0.6`, reads as before. The other knobs run from 0 to 1.
 */
function fromQuery(k: Knob, q: string): number | undefined {
  const n = Number(q.replace(/%$/, ''));
  if (q === '' || !Number.isFinite(n)) return undefined;
  if (k !== 'intensity') return clamp01(n);
  const fraction = !q.endsWith('%') && !Number.isInteger(n) && n < 1;
  return clamp01(Math.round(fraction ? n * 100 : n) / 100);
}

/**
 * The draft, chimney and sparks a fire with `seed` starts from, each a tenth from 0.2 to
 * 0.8, and the intensity a fresh fire draws, a whole percent from 20% to 80%. They come
 * from the seed, so an address with a seed lights the same fire.
 */
function drawn(seed: Key): Pick<Params, 'draft' | 'chimney' | 'sparks' | 'intensity'> {
  const rng = new Rng([(seed[0] ^ 0x5bd1e995) >>> 0, (seed[1] ^ 0x27d4eb2f) >>> 0]);
  const between = (): number => (2 + Math.floor(rng.uniform(0, 7))) / 10;
  return { draft: between(), chimney: between(), sparks: between(), intensity: (20 + Math.floor(rng.uniform(0, 61))) / 100 };
}

function randomSeed(): Key {
  const a = new Uint32Array(2);
  crypto.getRandomValues(a);
  return [a[0], a[1]];
}

async function start(): Promise<void> {
  if (!('gpu' in navigator)) {
    fail('This browser has no WebGPU.');
    return;
  }
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) {
    fail('WebGPU found no graphics adapter.');
    return;
  }
  const timed = adapter.features.has('timestamp-query');
  // `profile` times the stages inside each pass: by timestamps between them where the
  // browser has those, unless `profile=split`, else by a pass for each.
  const inside = timed && query.has('profile') && query.get('profile') !== 'split' && adapter.features.has(INSIDE);
  const method: Method | undefined = timed && query.has('profile') ? (inside ? 'inside' : 'split') : undefined;
  const device = await adapter.requestDevice({
    requiredFeatures: timed ? ['timestamp-query', ...(inside ? [INSIDE] : [])] : [],
    requiredLimits: {
      maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
      maxBufferSize: adapter.limits.maxBufferSize,
    },
  });
  const stored = load();
  let seedNumber = query.has('seed') ? Number(query.get('seed')) : null;
  let seed: Key = seedNumber !== null ? seedOf(seedNumber) : randomSeed();
  // A visit starts at 60% and the default spread, with the rest drawn from the seed.
  const { draft, chimney, sparks } = drawn(seed);
  const params: Params = { ...defaults(), draft, chimney, sparks };
  for (const k of KNOBS) {
    const q = query.get(k);
    const v = q === null ? undefined : fromQuery(k, q);
    if (v !== undefined) params[k] = v;
  }
  // Each visit starts at the best level, or after a lost device where the loss left it.
  const floor = (stored.losses ?? 0) > 0 ? Math.min(Math.max(stored.level ?? 0, 0), LEVELS.length - 1) : 0;
  let level = floor;
  // The address's frame rate and quality hold for the visit, and are not stored.
  let fps: Fps = chosen('fps', FPS) ?? stored.fps ?? '60';
  let quality: Quality = chosen('quality', QUALITIES) ?? stored.quality ?? 'auto';
  if (quality !== 'auto') level = Math.max(QUALITY_LEVEL[quality], floor);
  const pinnedRows = query.has('grid') ? Number(query.get('grid')) : undefined;
  const pinnedScale = query.has('scale') ? Number(query.get('scale')) : undefined;
  const governed = (): boolean => pinnedRows === undefined && pinnedScale === undefined && !query.has('still') && quality === 'auto' && !query.has('vox');
  // A cap on the GPU's milliseconds per frame, below what the display's rate allows,
  // to keep a laptop cool: the quality steps down until the fire fits it.
  const budget = query.has('budget') ? Number(query.get('budget')) : undefined;
  const rowsNow = (): number => pinnedRows ?? LEVELS[level].rows;
  const scaleNow = (): number => pinnedScale ?? LEVELS[level].scale;
  const voxNow = (): number => (query.has('vox') ? Number(query.get('vox')) : (LEVELS[level].vox as number));
  // The same address then does less work than it asks for, which a record must say.
  const asked = quality === 'auto' ? 0 : QUALITY_LEVEL[quality];
  const lowered =
    floor > asked && (pinnedRows === undefined || pinnedScale === undefined)
      ? `a device lost on an earlier visit holds this visit to level ${floor} or worse (0 is the best), where the address asks for level ${asked}`
      : undefined;

  const format = navigator.gpu.getPreferredCanvasFormat();
  const context = canvas.getContext('webgpu') as GPUCanvasContext;
  context.configure({ device, format, alphaMode: 'opaque' });
  cpu?.open('pipelines/solver');
  const kernels = new Kernels(device);
  cpu?.close();
  const timing = timed ? new Timing(device, method) : undefined;
  const meter = new Meter(document.getElementById('meter') as HTMLCanvasElement);
  const timeAlways = query.has('timing') || query.has('profile') || __DEV__;
  const governor = new Governor(solver3d ? LEVELS : LEVELS.map(({ scale, rows }) => ({ scale, rows })), floor);
  (document.getElementById('untimed') as HTMLParagraphElement).hidden = timing !== undefined;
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

  const size = (): [number, number] => {
    const dpr = window.devicePixelRatio || 1;
    const s = scaleNow();
    const w = Math.max(Math.round(canvas.clientWidth * dpr * s), 16);
    const h = Math.max(Math.round(canvas.clientHeight * dpr * s), 16);
    return [Math.min(w, 7680), Math.min(h, 4320)];
  };
  let [w, h] = size();
  canvas.width = w;
  canvas.height = h;
  cpu?.open('pipelines/render');
  const renderer = new Renderer(device, format, (s) => fire.sceneBuffer(s));
  cpu?.close();
  // With `profile`, the GPU work of a change (a new size, spread, grid or chimney) is timed too.
  if (staged) {
    const event = (name: string): GPUComputePassTimestampWrites | undefined => staged.pass(`event/${name}`);
    kernels.timeEvent = event;
    renderer.timeEvent = event;
  }
  renderer.resize(w, h);
  let fire!: Fire;
  const light = (): void => {
    cpu?.open('light');
    governor.reset();
    fire?.destroy();
    fire = new Fire(kernels, seed, w, h, rowsNow(), params, solver3d && { ...solver3d, rows: voxNow() });
    fire.onScene = (scene, fade) => renderer.setScene(scene, fade);
    fire.onGrid = (grid) => renderer.setGrid(grid);
    fire.onVolume = (since) => {
      const cpuMs = performance.now() - since;
      renderer.volumeChanged();
      const v = fire.volume as Volume;
      const e = rec?.change<Rebuild>({ kind: 'rebuild', volume: [v.nx, v.ny, v.nz], cpuMs, doneMs: null });
      if (e) void device.queue.onSubmittedWorkDone().then(() => (e.doneMs = performance.now() - since));
    };
    fire.onStep = (encoder) => renderer.step(encoder, passes, fire.reach());
    renderer.volume = fire.volume
      ? {
          march: (pass, flame, view, soot) => fire.volume?.march(pass, flame, view, soot),
          near: () => (fire.volume as Volume).near,
          stops: () => (fire.volume as Volume).stopTexture,
          layStops: (pass, depth, view) => fire.volume?.layStops(pass, depth, view),
        }
      : undefined;
    renderer.setGrid(fire.front);
    renderer.setScene(fire.scene, false);
    renderer.bindSparks(fire.sparkBuffer);
    cpu?.close();
  };
  // Anything the device turns down while the fire is laid out stops the page with the
  // message, rather than leaving it to run without a picture.
  device.pushErrorScope('validation');
  light();
  const refused = await device.popErrorScope();
  if (refused) throw new Error(`The graphics device turned down the fire: ${refused.message}`);

  let lost = false;
  device.addEventListener('uncapturederror', (e) => rec?.change({ kind: 'error', message: (e as GPUUncapturedErrorEvent).error.message }));
  device.lost.then((info) => {
    lost = true;
    console.error(`WebGPU device lost: ${info.reason} ${info.message}`);
    rec?.change({ kind: 'error', message: `device lost: ${info.reason} ${info.message}` });
    void rec?.close();
    if (info.reason === 'destroyed' || query.has('still')) return;
    // Start again one level lower, so a device that could not keep up gets a lighter
    // load, a few times at most, and not again from the lowest level.
    const losses = (load().losses ?? 0) + 1;
    if (losses > MOST_RECOVERIES || level >= LEVELS.length - 1) {
      save({ losses: 0, level: undefined });
      fail('The graphics device stopped, and the fire could not start again.');
      return;
    }
    // Without the count stored, every reload would look like the first.
    if (!save({ level: Math.min(level + 1, LEVELS.length - 1), losses })) {
      fail('The graphics device stopped, and the fire could not start again.');
      return;
    }
    location.reload();
  });
  if ((stored.losses ?? 0) > 0) {
    window.setTimeout(() => {
      if (!lost) save({ losses: 0, level: undefined });
    }, RECOVERED * 1000);
  }

  // ---- The keys of the terminal version, and a small panel for touch ----
  let hintTimer = 0;
  const show = (text: string): void => {
    hint.textContent = text;
    hint.classList.add('on');
    clearTimeout(hintTimer);
    hintTimer = window.setTimeout(() => hint.classList.remove('on'), 2000);
  };
  const showKnob = (k: Knob): void => {
    syncPanel();
    show(`${k} ${k === 'intensity' ? intensityLabel(params[k]) : params[k].toFixed(1)}`);
  };
  // The intensity steps a percent, the others a tenth.
  const change = (k: Knob, up: boolean): void => {
    const sign = up ? 1 : -1;
    params[k] = k === 'intensity' ? clamp01(Math.round(params[k] * 100 + sign) / 100) : clamp01(tenth(params[k] + 0.1 * sign));
    showKnob(k);
  };
  // The wheel moves the intensity onto the next multiple of 5% up or down.
  const wheelIntensity = (up: boolean): void => {
    const percent = Math.round(params.intensity * 100);
    const next = up ? Math.floor(percent / 5) * 5 + 5 : Math.ceil(percent / 5) * 5 - 5;
    params.intensity = clamp01(next / 100);
    showKnob('intensity');
  };
  // A fresh fire draws its intensity too, and keeps the spread.
  const relight = (): void => {
    seed = randomSeed();
    seedNumber = null;
    Object.assign(params, drawn(seed));
    syncPanel();
    light();
    rec?.change({ kind: 'relight', key: [seed[0], seed[1]] });
  };
  const togglePanel = (open = panel.hidden || !panel.classList.contains('on')): void => {
    if (open) {
      panel.hidden = false;
      // A layout first, so the panel fades in rather than appearing.
      void panel.offsetWidth;
      panel.classList.add('on');
    } else {
      panel.classList.remove('on');
    }
  };
  panel.addEventListener('transitionend', () => {
    if (!panel.classList.contains('on')) panel.hidden = true;
  });
  const field = <T extends HTMLElement>(name: string): T => panel.elements.namedItem(name) as T;
  const syncPanel = (): void => {
    for (const k of KNOBS) field<HTMLInputElement>(k).value = String(params[k]);
    field<HTMLOutputElement>('intensityShown').value = intensityLabel(params.intensity);
    field<HTMLSelectElement>('fps').value = fps;
    field<HTMLSelectElement>('quality').value = quality;
    field<HTMLInputElement>('meter').checked = meter.shown;
  };
  panel.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement;
    if ((KNOBS as readonly string[]).includes(t.name)) {
      params[t.name as Knob] = clamp01(Number(t.value));
      field<HTMLOutputElement>('intensityShown').value = intensityLabel(params.intensity);
    }
  });
  panel.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement & HTMLSelectElement;
    if (t.name === 'fps') {
      fps = t.value as Fps;
      save({ fps });
      governor.reset();
      rec?.change({ kind: 'state', ...state() });
    } else if (t.name === 'quality') {
      quality = t.value as Quality;
      if (quality !== 'auto') level = QUALITY_LEVEL[quality];
      save({ quality });
      governor.reset();
      timeWhenWanted();
      const [nw, nh] = size();
      apply(nw, nh, rowsNow());
    } else if (t.name === 'meter') {
      showMeter(t.checked);
      save({ meter: t.checked });
    }
  });
  panel.addEventListener('submit', (e) => {
    e.preventDefault();
    relight();
  });
  syncPanel();
  const keys: Record<string, [Knob, boolean]> = {
    ArrowUp: ['intensity', true],
    ArrowDown: ['intensity', false],
    W: ['spread', true],
    w: ['spread', false],
    ArrowRight: ['draft', true],
    ArrowLeft: ['draft', false],
    C: ['chimney', true],
    c: ['chimney', false],
    S: ['sparks', true],
    s: ['sparks', false],
  };
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Escape') {
      togglePanel(false);
      return;
    }
    // Keys pressed in the settings are theirs: a list, a slider or a button.
    if (e.target instanceof Node && panel.contains(e.target)) return;
    const k = keys[e.key];
    if (k) {
      e.preventDefault();
      change(k[0], k[1]);
    } else if (e.key === 'r' || e.key === 'R') {
      relight();
    } else if (e.key === 'm' || e.key === 'M') {
      showMeter(!meter.shown);
      save({ meter: meter.shown });
      syncPanel();
    } else if (e.key === '?' || e.key === 'h' || e.key === 'H') {
      togglePanel();
    }
  });
  canvas.addEventListener('dblclick', () => togglePanel());

  // The gear: shown while the mouse moves over the window, faded once it rests or
  // leaves, and shown by a tap on a touch screen. It opens the settings.
  const gear = document.getElementById('gear') as HTMLButtonElement;
  drawGear(gear);
  let gearTimer = 0;
  const showGear = (ms: number): void => {
    gear.classList.add('on');
    clearTimeout(gearTimer);
    gearTimer = window.setTimeout(() => {
      if (!gear.matches(':hover')) gear.classList.remove('on');
    }, ms);
  };
  const hideGear = (): void => {
    clearTimeout(gearTimer);
    gear.classList.remove('on');
  };
  window.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'mouse') showGear(GEAR_REST);
  });
  document.addEventListener('mouseout', (e) => {
    if (!e.relatedTarget) hideGear();
  });
  canvas.addEventListener('pointerup', (e) => {
    if (e.pointerType === 'mouse') return;
    if (panel.classList.contains('on')) togglePanel(false);
    else showGear(GEAR_TAPPED);
  });
  gear.addEventListener('click', () => togglePanel());
  // Reached by the keyboard, it stays in sight while it has the focus.
  gear.addEventListener('focus', () => {
    clearTimeout(gearTimer);
    gear.classList.add('on');
  });
  gear.addEventListener('blur', () => showGear(GEAR_REST));
  // A mouse's notch moves the intensity one step. A trackpad's small moves add up to one first.
  let wheel = 0;
  canvas.addEventListener(
    'wheel',
    (e) => {
      if (e.ctrlKey) return;
      const px = e.deltaMode === 1 ? 40 * e.deltaY : e.deltaMode === 2 ? 800 * e.deltaY : e.deltaY;
      wheel = Math.sign(wheel) === Math.sign(px) ? wheel + px : px;
      if (Math.abs(wheel) < 40) return;
      wheelIntensity(wheel < 0);
      wheel = 0;
    },
    { passive: true },
  );

  // ---- Pacing ----
  let last = performance.now();
  let pendingSize: [number, number] | undefined;
  let resizeAt = 0;
  const observer = new ResizeObserver(() => {
    pendingSize = size();
    resizeAt = performance.now() + 100;
  });
  observer.observe(canvas);
  document.addEventListener('visibilitychange', () => {
    last = performance.now();
    cap.reset();
    // The GPU's times start afresh, without the frames before the tab was hidden.
    reportAt = last + 1000;
    timing?.forget();
    governor.reset();
    rec?.change({ kind: 'state', ...state() });
  });

  const apply = (nw: number, nh: number, rows: number): void => {
    cpu?.open('rebuild');
    if (nw !== w || nh !== h) {
      w = nw;
      h = nh;
      canvas.width = w;
      canvas.height = h;
      renderer.resize(w, h);
    }
    try {
      fire.resize(w, h, rows, voxNow());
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
    const next = governor.judge(level, gpu, budget);
    if (next === level) return;
    rec?.change({ kind: 'level', from: level, to: next, gpuMs: gpu ?? null });
    level = next;
    const [nw, nh] = size();
    apply(nw, nh, rowsNow());
  };

  let reportAt = performance.now() + 1000;
  let running = !query.has('still');
  // The cap that holds the frames to 60 on a faster display.
  const cap = new Cap(1000 / 60);
  // What the meter shows: frames a second, and this side's milliseconds per frame.
  let meterAt = performance.now() + 250;
  let meterFrames = 0;
  let meterStart = performance.now();
  let jsMs = 0;
  let drawnOnce = false;

  const frame = (now: number): void => {
    if (lost) return;
    if (fps === '60' && running && !cap.take(now)) {
      rec?.frame(now, false);
      requestAnimationFrame(frame);
      return;
    }
    const i = rec ? rec.frame(now, true) : -1;
    cpu?.open('frame');
    const t0 = performance.now();
    const dt = Math.min((now - last) / 1000, 0.25);
    last = now;
    if (pendingSize && now >= resizeAt) {
      const [nw, nh] = pendingSize;
      pendingSize = undefined;
      if (nw !== w || nh !== h) {
        apply(nw, nh, rowsNow());
        governor.reset();
      }
    }
    cpu?.open('advance');
    const steps = running ? fire.advance(dt, params, passes, MOST_STEPS) : 0;
    cpu?.close();
    cpu?.open('draw');
    draw(undefined, i);
    cpu?.close();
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
      cpu?.open('govern');
      govern(timing?.report()?.mean);
      cpu?.close();
    }
    cpu?.close();
    if (running) requestAnimationFrame(frame);
  };

  /** One frame into `target`, or the canvas; `tag` names the frame to the record. */
  const draw = (target?: GPUTextureView, tag = -1): void => {
    // At a display as fast as the solver each frame shows its own step. Faster displays
    // blend toward the next.
    cpu?.open('draw/view');
    renderer.update(fire.alpha, fire.fading, fire.reach());
    if (fire.fading === undefined) renderer.faded();
    cpu?.close();
    cpu?.open('draw/encode');
    const encoder = device.createCommandEncoder();
    renderer.frame(encoder, target ?? context.getCurrentTexture().createView(), passes);
    cpu?.close();
    cpu?.open('draw/resolve');
    const read = timing?.finish(encoder, tag);
    cpu?.close();
    cpu?.open('draw/submit');
    device.queue.submit([encoder.finish()]);
    cpu?.close();
    cpu?.open('draw/readback');
    read?.();
    cpu?.close();
  };

  // What the CPU did before this is the page's start.
  cpu?.started();
  requestAnimationFrame(frame);

  const state = (): RecordState => {
    const dpr = window.devicePixelRatio || 1;
    return {
      fps, quality, level, scale: scaleNow(), canvas: [w, h], viewport: [Math.round(innerWidth * dpr), Math.round(innerHeight * dpr)], dpr,
      grid: [fire.front.nx, fire.front.ny], slices: fire.slices, visibility: document.visibilityState, meter: meter.shown, timed: timing?.enabled ?? false,
      solver: fire.volume ? '3d' : '2d', volume: fire.volume ? [fire.volume.nx, fire.volume.ny, fire.volume.nz] : null,
    };
  };
  const recorded = {
    state,
    fire: (): Recording['fire'] => ({
      seed: seedNumber,
      key: [seed[0], seed[1]] as [number, number],
      params: { intensity: params.intensity, spread: params.spread, draft: params.draft, chimney: params.chimney, sparks: params.sparks },
      substeps: fire.front.substeps,
      age: fire.age,
    }),
    timing,
    cpu,
    adapter: adapter.info ? { vendor: adapter.info.vendor, architecture: adapter.info.architecture, description: adapter.info.description } : {},
    version: __VERSION__,
    dev: __DEV__,
    dead: solver3d ? [{ name: 'light/emit', work: 'its write of the flames\' light', why: 'the march writes over it; only its write of what the hearth\'s heat answers to is read' }] : [],
  };

  // ---- Hooks for the headless capture and benchmark in tools/ ----
  const hooks = {
    ready: true,
    adapter: recorded.adapter,
    get size() {
      const v = fire.volume;
      return {
        w, h, grid: [fire.front.nx, fire.front.ny], slices: fire.slices, level, diffuse: fire.front.diffusePasses, bytes: fire.front.bytes + fire.sides.bytes,
        volume: v ? { grid: [v.nx, v.ny, v.nz], cell: v.h, cells: v.cells, bytes: v.bytes } : undefined,
      };
    },
    /** Solver steps the fire has taken. */
    get steps(): number {
      return fire.steps;
    },
    stop(): void {
      running = false;
    },
    set(p: Partial<Params>): void {
      Object.assign(params, p);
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
      if (lost || !running) return Promise.reject(new Error('the loop is not running'));
      return new Promise((resolve) => {
        rec = new Recorder(recorded, seconds, (r) => {
          rec = undefined;
          resolve(r);
        });
        if (lowered) rec.change({ kind: 'error', message: lowered });
      });
    },
    /** Steps the fire `steps` solver steps, handed to it `per` at a time as a display's frames would. */
    async batched(steps: number, per: number): Promise<void> {
      const end = fire.steps + steps;
      while (fire.steps < end) {
        fire.advance(Math.min(per, end - fire.steps) / 60, params, passes, per);
        await device.queue.onSubmittedWorkDone();
      }
    },
    /** The front view's whole buffer and where each field lies, for measuring the fire. */
    async readFront(): Promise<{ f: Float32Array; at: Record<string, number>; nx: number; ny: number; h: number }> {
      const g = fire.front;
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
        const half = (0.5 * w * (0.8 / h)) / cell;
        const tops: number[] = [];
        for (let i = Math.ceil(0.5 * nx - half); i < Math.floor(0.5 * nx + half); i++) {
          let top = 0;
          for (let j = ny - 1; j >= 0; j--) {
            const k = j * nx + i;
            const light = flameLight(f[at.heat + k], f[at.soot + k]);
            if (light >= 0.05) {
              top = Math.max((j + 0.5) * cell - 0.095, 0);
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
    /**
     * The flame's height as `flameTop`, from the light the step drew rather than the
     * front view's fields, so the 2D and the 3D solver are measured alike.
     */
    async flameTopLight(seconds: number, every = 0.1): Promise<{ mean: number; half: number; tenth: number }> {
      const rows: number[][] = [];
      const half16 = (x: number): number => {
        const e = (x >> 10) & 0x1f;
        const m = x & 0x3ff;
        return e === 0 ? m * 2 ** -24 : e === 31 ? 0 : 2 ** (e - 15) * (1 + m / 1024);
      };
      for (let s = 0; s < seconds; s += every) {
        await hooks.run(every);
        const g = fire.front;
        const t = renderer.flame;
        const bpr = Math.ceil((8 * g.nx) / 256) * 256;
        const buf = device.createBuffer({ size: bpr * g.ny, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
        const e = device.createCommandEncoder();
        e.copyTextureToBuffer({ texture: t }, { buffer: buf, bytesPerRow: bpr }, [g.nx, g.ny]);
        device.queue.submit([e.finish()]);
        await buf.mapAsync(GPUMapMode.READ);
        const px = new Uint16Array(buf.getMappedRange());
        const halfW = (0.5 * w * (0.8 / h)) / g.h;
        const tops: number[] = [];
        for (let i = Math.ceil(0.5 * g.nx - halfW); i < Math.floor(0.5 * g.nx + halfW); i++) {
          let top = 0;
          for (let j = g.ny - 1; j >= 0; j--) {
            const o = j * (bpr / 2) + 4 * i;
            const light = 4 * (0.2126 * half16(px[o]) + 0.7152 * half16(px[o + 1]) + 0.0722 * half16(px[o + 2]));
            if (light >= 0.05) {
              top = Math.max((j + 0.5) * g.h - 0.095, 0);
              break;
            }
          }
          tops.push(top);
        }
        buf.unmap();
        buf.destroy();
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
    async lightRows(j0: number, j1: number): Promise<{ light: Float32Array; cols: number; rows: number; cell: number }> {
      const g = fire.front;
      const n = (j1 - j0) * g.nx;
      const buf = device.createBuffer({ size: 8 * n, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const encoder = device.createCommandEncoder();
      encoder.copyBufferToBuffer(g.buffer, 4 * (g.at.heat + j0 * g.nx), buf, 0, 4 * n);
      encoder.copyBufferToBuffer(g.buffer, 4 * (g.at.soot + j0 * g.nx), buf, 4 * n, 4 * n);
      device.queue.submit([encoder.finish()]);
      await buf.mapAsync(GPUMapMode.READ);
      const f = new Float32Array(buf.getMappedRange().slice(0));
      buf.unmap();
      buf.destroy();
      const half = Math.floor((0.5 * w * (0.8 / h)) / g.h);
      const i0 = Math.ceil(0.5 * g.nx - half);
      const cols = 2 * half;
      const rows = j1 - j0;
      const light = new Float32Array(cols * rows);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const k = r * g.nx + i0 + c;
          light[r * cols + c] = flameLight(f[k], f[n + k]);
        }
      }
      return { light, cols, rows, cell: g.h };
    },
    /**
     * How much flame lies over the logs: over the cells of the front view whose four rays
     * all meet a log, the mean cover and light the newest step drew, by the depth they meet it at.
     */
    async veil(): Promise<unknown> {
      const v = fire.volume;
      if (!v) return undefined;
      const st = await v.stops();
      const g = fire.front;
      const t = renderer.flame;
      const bpr = Math.ceil((8 * g.nx) / 256) * 256;
      const buf = device.createBuffer({ size: bpr * g.ny, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const e = device.createCommandEncoder();
      e.copyTextureToBuffer({ texture: t }, { buffer: buf, bytesPerRow: bpr }, [g.nx, g.ny]);
      device.queue.submit([e.finish()]);
      await buf.mapAsync(GPUMapMode.READ);
      const px = new Uint16Array(buf.getMappedRange());
      const half16 = (x: number): number => {
        const ex = (x >> 10) & 0x1f;
        const m = x & 0x3ff;
        return ex === 0 ? m * 2 ** -24 : ex === 31 ? 0 : 2 ** (ex - 15) * (1 + m / 1024);
      };
      const bands: Record<string, [number, number, number]> = { front: [0, 0, 0], middle: [0, 0, 0], back: [0, 0, 0] };
      for (let j = 0; j < g.ny; j++) {
        for (let i = 0; i < g.nx; i++) {
          const k = 4 * (j * g.nx + i);
          if (st[k + 3] < 3 || st[k + 2] < 1) continue;
          const z = st[k];
          const band = z > 0.06 ? 'front' : z > -0.04 ? 'middle' : 'back';
          const o = j * (bpr / 2) + 4 * i;
          const light = 0.2126 * half16(px[o]) + 0.7152 * half16(px[o + 1]) + 0.0722 * half16(px[o + 2]);
          bands[band][0] += half16(px[o + 3]);
          bands[band][1] += light;
          bands[band][2]++;
        }
      }
      buf.unmap();
      buf.destroy();
      return Object.fromEntries(Object.entries(bands).map(([k, [c, l, n]]) => [k, { cover: c / Math.max(n, 1), light: l / Math.max(n, 1), cells: n }]));
    },
    /**
     * The light each step drew, step by step for `seconds`, at every `stride`-th column in
     * sight and at `heights` meters above the bed: the flicker as a viewer sees it, from
     * either solver.
     */
    async lightSeries(heights: number[], stride: number, seconds: number): Promise<{ points: number; steps: number; light: number[] }> {
      const g = fire.front;
      const bpr = Math.ceil((8 * g.nx) / 256) * 256;
      const halfW = (0.5 * w * (0.8 / h)) / g.h;
      const cols: number[] = [];
      for (let i = Math.ceil(0.5 * g.nx - halfW); i < Math.floor(0.5 * g.nx + halfW); i += stride) cols.push(i);
      const rows = heights.map((y) => Math.min(Math.round((y + 0.095) / g.h), g.ny - 1));
      const half16 = (x: number): number => {
        const ex = (x >> 10) & 0x1f;
        const m = x & 0x3ff;
        return ex === 0 ? m * 2 ** -24 : ex === 31 ? 0 : 2 ** (ex - 15) * (1 + m / 1024);
      };
      const steps = Math.round(seconds * 60);
      const light: number[] = [];
      const buf = device.createBuffer({ size: bpr * g.ny, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      for (let s = 0; s < steps; s++) {
        fire.advance(1 / 60, params, passes, 1);
        const e = device.createCommandEncoder();
        e.copyTextureToBuffer({ texture: renderer.flame }, { buffer: buf, bytesPerRow: bpr }, [g.nx, g.ny]);
        device.queue.submit([e.finish()]);
        await buf.mapAsync(GPUMapMode.READ);
        const px = new Uint16Array(buf.getMappedRange());
        for (const j of rows) {
          for (const i of cols) {
            const o = j * (bpr / 2) + 4 * i;
            light.push(0.2126 * half16(px[o]) + 0.7152 * half16(px[o + 1]) + 0.0722 * half16(px[o + 2]));
          }
        }
        buf.unmap();
      }
      buf.destroy();
      return { points: rows.length * cols.length, steps, light };
    },
    async side(): Promise<unknown> {
      return fire.volume?.side();
    },
    /** The light the newest step drew, after the dump's exposure, in rows `j0` to `j1` of the columns in sight, as `lightRows` reads it from the fields. */
    async drawnRows(j0: number, j1: number): Promise<{ light: Float32Array; cols: number; rows: number; cell: number }> {
      const g = fire.front;
      const bpr = Math.ceil((8 * g.nx) / 256) * 256;
      const buf = device.createBuffer({ size: bpr * g.ny, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const e = device.createCommandEncoder();
      e.copyTextureToBuffer({ texture: renderer.flame }, { buffer: buf, bytesPerRow: bpr }, [g.nx, g.ny]);
      device.queue.submit([e.finish()]);
      await buf.mapAsync(GPUMapMode.READ);
      const px = new Uint16Array(buf.getMappedRange());
      const half16 = (x: number): number => {
        const ex = (x >> 10) & 0x1f;
        const m = x & 0x3ff;
        return ex === 0 ? m * 2 ** -24 : ex === 31 ? 0 : 2 ** (ex - 15) * (1 + m / 1024);
      };
      const halfW = Math.floor((0.5 * w * (0.8 / h)) / g.h);
      const i0 = Math.ceil(0.5 * g.nx - halfW);
      const cols = 2 * halfW;
      const rows = j1 - j0;
      const light = new Float32Array(cols * rows);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const o = (j0 + r) * (bpr / 2) + 4 * (i0 + c);
          light[r * cols + c] = 4 * (0.2126 * half16(px[o]) + 0.7152 * half16(px[o + 1]) + 0.0722 * half16(px[o + 2]));
        }
      }
      buf.unmap();
      buf.destroy();
      return { light, cols, rows, cell: g.h };
    },
    /** Moves the 3D solver to a volume of `rows` rows, as the governor would. */
    vox(rows: number): void {
      fire.resize(w, h, rowsNow(), rows);
    },
    grid(rows: number): void {
      fire.resize(w, h, rows, voxNow());
    },
    /** Steps the fire `seconds` without the clock, waiting on the GPU now and then. */
    async run(seconds: number): Promise<void> {
      const n = Math.round(seconds * 60);
      for (let i = 0; i < n; i++) {
        fire.advance(1 / 60, params, passes, 1);
        if (i % 30 === 29) await device.queue.onSubmittedWorkDone();
      }
      await device.queue.onSubmittedWorkDone();
    },
    /** The current frame as RGBA bytes at the canvas's backing size, rendered into a texture of its own. */
    async capture(alpha = 1): Promise<{ width: number; height: number; rgba: Uint8Array }> {
      // The size as the frame is drawn: under Auto it may differ from the window's.
      const [w, h] = [canvas.width, canvas.height];
      const texture = device.createTexture({ size: [w, h], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
      const bpr = Math.ceil((4 * w) / 256) * 256;
      const buf = device.createBuffer({ size: bpr * h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      renderer.update(alpha, fire.fading, fire.reach());
      // The eye adapts frame by frame: a few seconds of frames first, as a viewer saw.
      for (let n = 0; n < 240; n++) {
        const warm = device.createCommandEncoder();
        renderer.frame(warm, texture.createView(), passes);
        device.queue.submit([warm.finish()]);
      }
      const encoder = device.createCommandEncoder();
      renderer.frame(encoder, texture.createView(), passes);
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
      return { width: w, height: h, rgba: out };
    },
    /** Frames at the display's pace for `seconds`, and the GPU and CPU times they took. */
    async bench(seconds: number): Promise<unknown> {
      running = false;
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
          steps += fire.advance(Math.min((now - last) / 1000, 0.25), params, passes, MOST_STEPS);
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

let lumTable: Float32Array | undefined;

/** The flame's light after the dump's exposure: 1 shows as display white. */
function flameLight(heat: number, soot: number): number {
  lumTable ??= sootTable();
  const t = lumTable;
  const x = Math.min(Math.max(((300 + heat) * 2047) / 2600, 0), 2046);
  const i = Math.floor(x);
  const a = 0.2126 * t[4 * i] + 0.7152 * t[4 * i + 1] + 0.0722 * t[4 * i + 2];
  const b = 0.2126 * t[4 * i + 4] + 0.7152 * t[4 * i + 5] + 0.0722 * t[4 * i + 6];
  return 4 * (1 - Math.exp(-20 * soot)) * (a + (b - a) * (x - i));
}

declare const __DEV__: boolean;
declare const __VERSION__: string;

start().catch((e: unknown) => {
  console.error(e);
  fail(e instanceof Error ? e.message : String(e));
});
