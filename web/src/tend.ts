import { BED_TOP, FLOOR, SLANT, SPAN_Z, VIEW_HEIGHT } from './camera';
import type { Fire, SavedFire, Tool } from './fire';
import { Look } from './look';
import { axes } from './poses';
import { Chestnuts } from './chestnuts';
import { Marshmallow } from './roast';
import { seedOf } from './rng';
import { grip, type Hit, inFrame, leaves, type Log, type Scene, smooth, swingYaw, type WoodKind } from './scene';
import { chopAt } from './wood';

export type Action = WoodKind | 'sweep' | 'chop' | 'move' | 'roast' | 'chestnuts' | 'letter' | Tool;

/** What the hand holds up in front of the fire. */
function isHeld(action?: Action): boolean {
  return isTreat(action) || action === 'letter';
}

export function isTreat(action?: Action): action is 'roast' | 'chestnuts' {
  return action === 'roast' || action === 'chestnuts';
}

function isPiece(action?: Action): action is WoodKind {
  return action === 'log' || action === 'split' || action === 'twig' || action === 'cone';
}

function isTool(action?: Action): action is Tool {
  return action === 'water' || action === 'fuel' || action === 'torch' || action === 'copper';
}
type Point = { x: number; y: number };
type HandHit = Hit & { offer?: number };
type Sample = Point & { t: number; held?: boolean };
type Tilt = { start: number; at: number; goal: number; sense: number; delta: number; room: number };
type Trim = {
  origin?: Log;
  pivot?: Point & { z: number };
  turn: number;
  roll: number;
  tilt?: Tilt;
  depth?: { at: number; back: number; front: number };
  resume?: { from: number; goal: number; idleSince?: number; turnTicks: number };
  wheel: number;
  pending?: { wheel: number; side: number; extra: number; tilt?: number; depth?: number };
};

const NOTCH = Math.PI / 40;
const DEPTH_NOTCH = 0.012;
const PIXELS_PER_NOTCH = 100;
const CARRY_DEPTH = 0.015;
const BACK = -0.18, FRONT = 0.19;
const yaw = (l: Log) => Math.atan2(l.b[2] - l.a[2], l.b[0] - l.a[0]);
const flip = (tilt: Tilt) => Math.cos(tilt.at) < 0 ? Math.PI : 0;
const tiltAt = (log: Log, at: number): Tilt => ({
  start: at, at, goal: at, sense: Math.cos(yaw(log)) < 0 ? -1 : 1, delta: 0, room: 0,
});

// Keep a plain flip in one plane, then take four more flips to turn crosswise.
// Beyond that, slow the swing by a sixteenth so later laps fill in the gaps.
function swing(tilt?: Tilt) {
  if (!tilt) return 0;
  const d = tilt.at - tilt.start;
  const heading = Math.max(0, Math.abs(d) - Math.PI) / 8;
  return tilt.sense * Math.sign(d) * (heading - Math.max(0, heading - Math.PI / 2) / 16);
}

const beamLength = ({ a, b }: Log) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);

// Compare the physical grain to the requested heading before the end-over-end flip.
function pitch(start: Log, log: Log, turn: number, tilt?: Tilt) {
  const target = tilt ? swingYaw(yaw(start), turn + swing(tilt), beamLength(start)) : yaw(start) + turn;
  const inverted = Math.cos(yaw(log) - target) < 0;
  const at = tilt?.at ?? 0;
  const span = Math.hypot(log.b[0] - log.a[0], log.b[2] - log.a[2]);
  const angle = Math.atan2(log.b[1] - log.a[1], inverted ? -span : span);
  return angle + 2 * Math.PI * Math.round((at - angle) / (2 * Math.PI));
}

const MOUSE_DRAG = 4;
const AIM_STEP = VIEW_HEIGHT * 0.01;
const STROKE = 0.05;
/** Fixed steps until a press on the coals becomes a breath. A tap ends sooner. */
const HOLD = 15;
const STILL = 0.1;
/** Milliseconds between two fingers that come down as one gesture. */
const TOGETHER = 150;
const SLOWEST_THROW = 0.5;
const FASTEST_THROW = 3;

function lastMove(trail: Sample[]) {
  const up = trail.at(-1)!;
  let end = trail.length - 1;
  while (end > 0 && trail[end - 1].x === up.x && trail[end - 1].y === up.y) end--;
  return end;
}

/** The hand's velocity as it lets go, in picture metres per second: zero below a throw. */
export function fling(trail: Sample[], end = lastMove(trail)): Point {
  const up = trail.at(-1)!;
  const t = trail[end].t - STROKE;
  let i = end;
  while (i > 0 && trail[i - 1].t > t) i--;
  const a = trail[Math.max(0, i - 1)], b = trail[i];
  const gap = b.t - a.t;
  const f = gap > 0 && gap < STILL ? Math.max(0, Math.min(1, (t - a.t) / gap)) : 0;
  const duration = Math.max(0.016, Math.min(STROKE, trail[end].t - a.t));
  const scale = (1 - smooth((up.t - trail[end].t) / STILL)) / duration;
  const x = (up.x - a.x - f * (b.x - a.x)) * scale, y = (up.y - a.y - f * (b.y - a.y)) * scale;
  const speed = Math.hypot(x, y);
  if (speed < SLOWEST_THROW) return { x: 0, y: 0 };
  const k = Math.min(1, FASTEST_THROW / speed);
  return { x: k * x, y: k * y };
}

function project([x, y, z]: Log['a']): Point {
  return { x, y: y - SLANT * z };
}

function drag({ log, point, u, offer }: HandHit, hand: Point, fresh: boolean, trim?: Trim) {
  const dx = hand.x - point[0], dy = hand.y - (point[1] - SLANT * point[2]);
  const reach = fresh ? 1 : smooth(Math.hypot(dx, dy) / 0.12);
  const heading = yaw(log), home = (log.a[2] + log.b[2]) / 2;
  let steer = 0.32 * (2 * u - 1) * Math.tanh(4 * dx) - 0.4 * reach * Math.sin(2 * heading);
  if (offer) steer += offer * ((heading < 0 ? -0.3 : 0.3) - heading - steer);
  const pull = home + reach * (CARRY_DEPTH - home);
  return { dx, dy, reach, pull, steer, turn: trim?.depth ? trim.turn : steer + (trim?.turn ?? 0) };
}

function poseTurn(start: Log, log: Log, turn: number, tilt?: Tilt) {
  const heading = yaw(start);
  const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
  if (!tilt) return wrap(yaw(log) - heading);
  const actual = yaw(log) - flip(tilt);
  const base = heading + swing(tilt);
  const length = beamLength(start);
  if (length <= SPAN_Z) return wrap(actual - base);
  // Undo grip's reflection on the same pass between the lips. Contact
  // changes the heading, but the return pass still runs the other way.
  const across = Math.round(heading / Math.PI) * Math.PI;
  const width = 2 * Math.asin(SPAN_Z / length);
  const pass = Math.round((base + turn - across) / width);
  const offset = wrap(actual - across);
  return across + pass * width + (pass % 2 ? -offset : offset) - base;
}

// Turn the picked patch of bark with the piece. Tracking just the point on
// the axis would let a cut end slip under the hand as the far end swings.
export function lift(hit: HandHit, hand: Point, fresh: boolean, basis = new Float64Array(9), trim?: Trim): Log {
  const { log, point, u } = hit;
  const { dx, dy, reach, pull, turn } = drag(hit, hand, fresh, trim);
  const { a, b } = log;
  const axis = (i: number) => a[i] + u * (b[i] - a[i]);
  const moved = grip(log, u, [axis(0) + dx, axis(1) + dy, axis(2)], turn + swing(trim?.tilt), trim?.tilt?.at);
  if (trim?.roll) moved.roll = (moved.roll ?? 0) + trim.roll;
  axes(basis, log);
  const local = (i: number) => (point[0] - a[0]) * basis[i] + (point[1] - a[1]) * basis[i + 1] + (point[2] - a[2]) * basis[i + 2];
  const along = local(0), side = local(3), up = local(6);
  const offset = (i: number) => along * basis[i] + side * basis[3 + i] + up * basis[6 + i];
  axes(basis, moved);
  const near = Math.max(moved.a[2], moved.b[2]), far = Math.min(moved.a[2], moved.b[2]);
  const middle = (near + far) / 2;
  const { at, back, front } = trim?.depth ?? { at: CARRY_DEPTH, back: BACK, front: FRONT };
  const pivot = trim?.pivot;
  let aim = trim?.tilt && !trim.depth ? pull : at;
  if (pivot) {
    // At the turn, hold the depth the wood reached. As the hand moves on,
    // let the normal pull resume by at most that much travel in the picture.
    const room = Math.hypot(hand.x - pivot.x, hand.y - pivot.y) / SLANT;
    aim = Math.max(pivot.z - room, Math.min(pivot.z + room, pull));
  }
  const z = (trim ? 1 : reach) * Math.max(back - far, Math.min(front - near, aim - middle));
  const x = hand.x - moved.a[0] - offset(0);
  const y = hand.y + SLANT * (moved.a[2] + z + offset(2)) - moved.a[1] - offset(1);
  for (const end of [moved.a, moved.b]) {
    end[0] += x;
    end[1] += y;
    end[2] += z;
  }
  return moved;
}

function middle(log: Log): Hit {
  return { log, u: 0.5, point: [(log.a[0] + log.b[0]) / 2, (log.a[1] + log.b[1]) / 2, (log.a[2] + log.b[2]) / 2] };
}

// A twig can be thinner than a fingertip. Prefer the inner ring and
// leave gaps alone if the finger covers more than one piece.
function pickWood({ scene, shown }: Fire, at: Point, reach: number) {
  const direct = scene.pick(at.x, at.y, shown);
  if (direct || !reach || !scene.logs.some(l => l.kind === 'twig')) return direct;
  let twig: Hit | undefined;
  for (const r of [reach / 2, reach]) {
    for (let i = 0; i < 8; i++) {
      const angle = i * Math.PI / 4;
      const x = at.x + r * Math.cos(angle), y = at.y + r * Math.sin(angle);
      if (Math.abs(x) > scene.halfWidth || y < 0 || y > VIEW_HEIGHT) continue;
      const hit = scene.pick(x, y, shown);
      if (!hit) continue;
      if (hit.log.kind !== 'twig' || (twig && twig.log.grain !== hit.log.grain)) return;
      twig ??= hit;
    }
  }
  return twig;
}

interface Hand {
  down: PointerEvent;
  last: PointerEvent;
  pinch?: ReturnType<typeof fingers>;
  pendingMove?: boolean;
  basis: Float64Array<ArrayBuffer>;
  before: Scene;
  prior: SavedFire;
  preview?: Scene;
  hit: HandHit;
  fresh: boolean;
  repeat: boolean;
  fromAdd: boolean;
  caught: boolean;
  dragged: boolean;
  trail: Sample[];
  shown: number;
  visible: number;
  trim?: Trim;
  shortcut?: () => void;
  next?: { down: PointerEvent; path: (PointerEvent | WheelEvent)[] } | { keyDown: KeyboardEvent; up?: boolean };
}

function fingers(first: PointerEvent, other: PointerEvent) {
  const x = other.clientX - first.clientX, y = other.clientY - first.clientY;
  return { other, angle: Math.atan2(y, x), span: Math.hypot(x, y) };
}

function moved(down: PointerEvent, e: PointerEvent, scale = 1) {
  const distance = down.pointerType === 'touch' ? 8 : MOUSE_DRAG;
  return Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) >= distance * scale;
}

// Divide the distance left to travel, so a catch-up step can land on a
// bend even when the pointer has already doubled back.
function sprayPoint(path: Point[], remaining: number): Point {
  if (path.length === 1) return path[0];
  if (remaining > 1) {
    const length = (i: number) => Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
    let left = 0;
    for (let i = 1; i < path.length; i++) left += length(i);
    left /= remaining;
    for (let i = 1; i < path.length; i++) {
      const d = length(i);
      if (d && left <= d) {
        const a = path[i - 1], b = path[i], t = left / d;
        const at = { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
        path.splice(0, i, at);
        return at;
      }
      left -= d;
    }
  }
  const end = path.at(-1)!;
  path[0] = end;
  path.length = 1;
  return end;
}

export function tending(canvas: HTMLCanvasElement, add: HTMLButtonElement, fire: () => Fire, enabled: () => boolean,
  changed?: (action: Action | undefined, kind: WoodKind, problem?: 'full' | 'short') => void, tasted?: (taste: string) => void,
  look = new Look()) {
  let hand: Hand | undefined;
  let tongs: {
    before: Scene; prior: SavedFire; grip: Hit; target: Log; trim?: Trim; placing?: boolean; dropping?: number;
  } | undefined;
  // A saved scene shares its logs with the solver until it is copied.
  const snapshot = () => structuredClone(fire().save());
  const past: SavedFire[] = [], future: SavedFire[] = [];
  function rememberPile(saved: SavedFire) {
    future.length = 0;
    if (past.length === 12) past.shift();
    past.push(saved);
  }
  function reverse(restore: (saved: SavedFire) => void, redo = false) {
    const from = redo ? future : past, to = redo ? past : future;
    const saved = from.at(-1);
    if (!saved || busy()) return;
    // Capture the fire as it is now, including whatever has burned since the last change.
    const other = snapshot();
    // Restoring a pile puts the tools away. Keep a builder ready to correct the last drop.
    const piece = repeating ? kind : undefined, aiming = !mark.hidden;
    restore(saved);
    if (piece) select(piece, aiming, true);
    from.pop();
    to.push(other);
  }
  let swept = false;
  let sweep: PointerEvent | undefined;
  let spentStart = false;
  let stroke: { pointerId: number; path: Point[]; fired: boolean } | undefined;
  const taps: (Point & { tool: Tool })[] = [];
  let kind: WoodKind = 'log';
  let armed: Action | undefined;
  let repeating = false;
  const mark = document.querySelector<HTMLElement>('#aim')!;
  const turns = document.querySelector<HTMLElement>('#turn')!;
  const gauge = document.querySelector<HTMLElement>('#depth')!;
  const cut = document.querySelector<HTMLElement>('#cut')!;
  let aim = { x: 0, y: 0.24 };
  let heldKey = '', keyFired = false;
  let sweepExit: HTMLElement | undefined;
  let expiry = 0;
  const busy = () => !!hand || !!tongs || !!sweep || !!stroke || !!heldKey;
  let latest: PointerEvent | undefined;
  /** The pointer that rests on the aim. */
  let pointing: PointerEvent | undefined;
  /** A press with a treat or a letter in the hand, and whether it landed on it. */
  let bite: { down: PointerEvent; on: boolean } | undefined;
  /** A press on bare coals. A tap scuffs their ash. A hold or a drag blows on them. */
  let ash: { down: PointerEvent; at: Point; held: number; released: boolean } | undefined;
  const onCoals = (at: Point) => Math.abs(at.x) < fire().scene.bedHalf &&
    at.y >= FLOOR - SLANT * 0.08 && at.y <= BED_TOP + SLANT * 0.10;
  let breeze: { from: PointerEvent; last?: PointerEvent } | undefined;
  /** Two fingers that move the picture. */
  let spread: [PointerEvent, PointerEvent] | undefined;
  let touchedWood = false;
  const sampled = (e: PointerEvent): Sample => ({ ...picture(e), t: e.timeStamp / 1000 });
  const picture = (e: MouseEvent): Point => {
    const [u, v] = look.at(e.clientX / canvas.clientWidth, e.clientY / canvas.clientHeight);
    return { x: (2 * u - 1) * fire().scene.halfWidth, y: (1 - v) * VIEW_HEIGHT };
  };
  /** Meters in the picture for each pixel of the window. */
  const pixel = () => look.span * VIEW_HEIGHT / canvas.clientHeight;
  /** How far the pointer is from the nearest edge of the window. */
  const clearance = (e: PointerEvent) =>
    Math.min(e.clientX, canvas.clientWidth - e.clientX, e.clientY, canvas.clientHeight - e.clientY) * pixel();
  // A mouse can shift a few pixels as the wheel clicks.
  const moving = (trail: Sample[], now: number) => {
    const end = trail.at(-1)!;
    for (let i = trail.length - 1; i > 0 && now - trail[i].t < STILL; i--) {
      const p = trail[i - 1];
      if (Math.round(Math.hypot(end.x - p.x, end.y - p.y) / pixel()) > MOUSE_DRAG) return true;
    }
    return false;
  };
  const label = add.querySelector('span')!;
  function nearWood() {
    const f = fire();
    if (pickWood(f, aim, 0)) return;
    // On a sparse bed the aim can be far from any wood. Start a remote on a visible piece.
    let nearest = Infinity, at = aim;
    for (const log of f.scene.logs) {
      const { a, b } = f.shown?.get(log.grain) ?? log;
      // In a close view the end of a piece may show while its middle does not.
      for (const u of [0.5, 0.1, 0.9]) {
        const p = project(a.map((x, i) => x + u * (b[i] - x)) as Log['a']);
        const d = Math.hypot(p.x - aim.x, p.y - aim.y);
        if (d >= nearest || Math.abs(p.x) > f.scene.halfWidth || p.y < 0 || p.y > VIEW_HEIGHT || !pickWood(f, p, 0)) continue;
        nearest = d;
        at = p;
      }
    }
    aim = at;
  }
  function point(e: PointerEvent) {
    aim = picture(e);
    // A lifted finger leaves its aim on the wood.
    showAim(armed, e);
    if (e.type === 'pointerup' && e.pointerType !== 'mouse') pointing = undefined;
  }
  function showGrip(action = armed) {
    mark.classList.toggle('ready', action === 'move' && !tongs && !!pickWood(fire(), aim, 0));
  }
  /** `held` is the pointer that holds the aim. Without one the keys do, and the picture slides along. */
  function showAim(action = armed, held?: PointerEvent) {
    pointing = held;
    // At a corner a sloping piece can touch the picture at just one point.
    const inset = isPiece(action) ? AIM_STEP : 0;
    const half = fire().scene.halfWidth, side = Math.max(0, half - inset);
    aim.x = Math.max(-side, Math.min(side, aim.x));
    aim.y = Math.max(inset, Math.min(VIEW_HEIGHT - inset, aim.y));
    const u = 0.5 + aim.x / (2 * half), v = 1 - aim.y / VIEW_HEIGHT;
    mark.style.setProperty('--u', String(u));
    mark.style.setProperty('--v', String(v));
    if (!held) look.follow(u, v);
    showGrip(action);
    mark.hidden = isHeld(action);
  }
  function select(action?: Action, keyboard = false, repeat = false) {
    breeze = undefined;
    ash = undefined;
    if (hand || tongs || stroke || heldKey) return;
    sweepExit = undefined;
    cut.hidden = true;
    if (action && keyboard) {
      // The aim comes to where you look. From there on the keys move the picture.
      const half = fire().scene.halfWidth, seen = look.instead(0.5 + aim.x / (2 * half), 1 - aim.y / VIEW_HEIGHT);
      if (seen) aim = { x: (2 * seen[0] - 1) * half, y: (1 - seen[1]) * VIEW_HEIGHT };
    }
    if (action === 'move' && keyboard) nearWood();
    canvas.classList.remove('pick');
    if (action && keyboard) showAim(action);
    else mark.hidden = true;
    const again = repeat && isPiece(action);
    if (armed === action && repeating === again) return;
    const { letter } = fire();
    if (armed === 'letter' && letter?.held) {
      if (letter.fresh) fire().post();
      else letter.drop();
    }
    armed = action;
    repeating = again;
    bite = undefined;
    fire().treat = isTreat(action) ? fresh(action, aim) : undefined;
    document.body.classList.toggle('roasting', isHeld(action));
    canvas.tabIndex = action ? 0 : -1;
    if (isPiece(action)) kind = action;
    label.textContent = 'Add ' + kind;
    document.body.classList.toggle('aiming', !!action);
    changed?.(action, kind);
  }

  /** Shows where a chop cuts and returns that place, as shares of the picture. */
  function showCut(): [number, number] | undefined {
    const { scene, shown } = fire();
    const hit = scene.canSplit && scene.pick(aim.x, aim.y, shown);
    const u = hit && chopAt(hit);
    cut.hidden = !u;
    if (!hit || !u) return;
    const { a, b, ra, rb } = hit.log;
    const dx = b[0] - a[0], dy = b[1] - a[1] - SLANT * (b[2] - a[2]);
    const at: [number, number] = [0.5 + (a[0] + u * dx) / (2 * scene.halfWidth), 1 - (a[1] - SLANT * a[2] + u * dy) / VIEW_HEIGHT];
    cut.style.setProperty('--u', String(at[0]));
    cut.style.setProperty('--v', String(at[1]));
    cut.style.rotate = `${Math.atan2(-dy, dx)}rad`;
    cut.style.setProperty('--long', String(2 * (ra + u * (rb - ra)) / VIEW_HEIGHT));
    return at;
  }

  function chop(at: Point) {
    const { scene, shown } = fire();
    const hit = scene.pick(at.x, at.y, shown);
    if (!hit) return;
    const prior = snapshot();
    const problem = fire().chop(hit);
    if (!problem) rememberPile(prior);
    select();
    if (problem) changed?.(undefined, kind, problem);
  }
  const capture = (el: HTMLElement, id: number) => {
    // A quick release can retire the pointer before capture. The window still gets its events.
    try { el.setPointerCapture(id); }
    catch (error) { if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error; }
  };
  // Sample the stroke even when the browser sends only its endpoints. Pick
  // against one pile so a single crossing doesn't drill through every layer.
  function erase(at: Point, from?: Point, path?: PointerEvent[]) {
    if (!from) swept = false;
    if (!from && fire().sweepSpent(at.x, at.y)) return 'spent';
    const { scene, shown } = fire();
    const grains = new Set<number>();
    const pick = (x: number, y: number) => {
      if (Math.abs(x) > scene.halfWidth || y < 0 || y > VIEW_HEIGHT) return;
      const hit = scene.pick(x, y, shown);
      if (hit) grains.add(hit.log.grain);
    };
    let a = from ?? at;
    const along = (b: Point) => {
      const dx = b.x - a.x, dy = b.y - a.y;
      // A cropped end between samples can keep automatic deliveries going.
      for (const x of [-scene.halfWidth, scene.halfWidth]) {
        if (Math.min(a.x, b.x) < x && x < Math.max(a.x, b.x)) pick(x, a.y + dy * (x - a.x) / dx);
      }
      const n = Math.min(256, Math.max(1, Math.ceil(Math.hypot(dx, dy) / 0.01)));
      for (let i = 1; i <= n; i++) pick(a.x + dx * i / n, a.y + dy * i / n);
      a = b;
    };
    if (path) for (const point of path) along(picture(point));
    along(at);
    let next = scene;
    for (const grain of grains) next = next.remove(grain, 'hand');
    if (next !== scene) {
      if (!swept) rememberPile(snapshot());
      swept = true;
      fire().tend(next);
    }
    return next !== scene ? 'wood' : undefined;
  }
  function releaseKey() {
    clearTimeout(expiry);
    heldKey = '';
  }
  function leaveRemote() {
    if (heldKey) sweepExit = undefined;
    else if (sweepExit) select();
  }
  function quickAdd(log: Log) {
    const { scene, bed, tending } = fire();
    const [x, , z] = middle(log).point;
    // Cold fragments can outlast the fire. Trust the coals even under a full pile.
    const centre = !tending.autoFeed && bed.at(0, 0) > bed.at(x, z) + 0.3;
    return scene.add(log, centre);
  }
  function addWood(at?: Point) {
    if (busy()) return;
    const scene = fire().scene, log = scene.fresh('hand', kind);
    const next = log && (at ? scene.place(lift(middle(log), at, true)) : quickAdd(log));
    if (log && !next) return;
    if (!at || !next || !repeating) select();
    if (!next) return changed?.(undefined, kind, 'full');
    rememberPile(snapshot());
    fire().tend(next);
  }
  // A released grip only needs to wait for the last notch's held step.
  function finishGrip() {
    if (hand?.last.type === 'pointerup' && !hand.trim?.pending) sampleHand();
  }
  function carry() {
    if (!tongs || tongs.dropping !== undefined) return;
    const { grip, trim } = tongs;
    const target = tongs.target = lift(grip, aim, false, undefined, trim);
    const depth = (target.a[2] + target.b[2]) / 2;
    const at = Math.max(0, Math.min(1, (depth - BACK) / (FRONT - BACK)));
    gauge.ariaValueNow = String(Math.round(100 * at));
    gauge.style.setProperty('--at', gauge.ariaValueNow + '%');
    const a = project(target.a), b = project(target.b);
    turns.style.setProperty('--tilt', Math.atan2(a.y - b.y, b.x - a.x) + 'rad');
    fire().tend(fire().scene.hold(target, grip.u), true, grip.log.grain);
  }
  function nudge(key: string) {
    if (!tongs || tongs.dropping !== undefined) return false;
    const turn = Number(key === '[') - Number(key === ']');
    const depth = Number(key === '+' || key === '=') - Number(key === '-');
    if (!turn && !depth) return false;
    // Keep the pose across changes of aim. Start each nudge at the previous
    // target so a run of taps adds up but cannot build up past either lip.
    const { target, grip } = tongs;
    const trim = tongs.trim ??= { turn: drag(grip, aim, false).steer, roll: 0, wheel: 0 };
    if (turn) {
      const tilt = trim.tilt ??= tiltAt(grip.log, pitch(grip.log, target, trim.turn));
      tilt.at += 2 * NOTCH * turn * tilt.sense;
    }
    trim.depth = { at: (target.a[2] + target.b[2]) / 2 + depth * 2 * DEPTH_NOTCH, back: BACK, front: FRONT };
    carry();
    return true;
  }
  function move(hit?: Hit) {
    if (tongs?.dropping !== undefined) return;
    if (!tongs) {
      hit ??= pickWood(fire(), aim, 0);
      if (!hit) return;
      // Take the middle so a tap on a projecting end cannot swing the log out of the picture.
      tongs = { before: hand?.before ?? fire().scene, prior: hand?.prior ?? snapshot(), grip: middle(hit.log), target: hit.log };
      canvas.classList.remove('pick');
      aim = project(tongs.grip.point);
      aim.y += 0.075;
      showAim();
      document.body.classList.add('lifting');
      changed?.(armed, kind);
      carry();
    } else {
      carry();
      tongs.dropping = 0;
    }
  }
  function lower() {
    if (tongs?.dropping === undefined) return;
    const { scene } = fire(), grain = tongs.grip.log.grain;
    const log = scene.logs.find(l => l.grain === grain);
    if (!log) return cancel();
    // Let the solver carry the wood there. Give up the grip if a support blocks the way.
    const { target } = tongs;
    const far = (end: 'a' | 'b') => {
      const p = log[end], q = target[end];
      return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) > 0.012;
    };
    const at = project(middle(log).point);
    const waiting = tongs.trim ? far('a') || far('b') : Math.hypot(at.x - aim.x, at.y - aim.y) > 0.012;
    if (waiting && ++tongs.dropping < 45) return;
    const next = scene.place(log, { slide: false, depth: true });
    if (!next) return cancel();
    rememberPile(tongs.prior);
    fire().tend(next, false, grain);
    tongs = undefined;
    document.body.classList.remove('lifting');
    select();
  }
  let pans = 0;
  const fresh = (treat: 'roast' | 'chestnuts', { x, y }: Point) => treat === 'roast' ? new Marshmallow({ x, y }) : new Chestnuts({ x, y }, seedOf(++pans));
  /** Eats it, and the hand brings more once nothing is left. */
  function eat(at?: Point) {
    const { treat } = fire(), taste = treat?.eat(at);
    if (!treat || !taste || !isTreat(armed)) return;
    tasted?.(taste);
    if (treat.eaten) fire().treat = fresh(armed, treat.goal);
  }
  /** Lets go of the letter over the fire. */
  function letGo() {
    fire().letter?.drop();
    select();
  }
  /** Takes a written letter in the hand. */
  function hold(text: string, keyboard: boolean) {
    if (busy()) return;
    select();
    aim = { x: 0, y: 0.82 };
    fire().post(text, aim);
    select('letter', keyboard);
  }
  function shortcut(run: () => void) {
    finishGrip();
    if (hand?.last.type === 'pointerup' && !hand.next) hand.shortcut = run;
    else if (!busy()) run();
  }
  function key(e: KeyboardEvent, remoteExit?: HTMLElement) {
    if (e.key !== 'Escape') finishGrip();
    if (sweepExit && e.target === sweepExit) {
      // Only Down resumes. Left and Right could be attempts to reach the toolbar.
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') return true;
      if (e.key === 'Enter' && !e.repeat) {
        select();
        add.focus();
        return true;
      }
    }
    if (hand?.shortcut && e.target === canvas && (e.key === 'Enter' || e.key === ' ')) {
      if (!e.repeat) hand.next ??= { keyDown: e };
      return true;
    }
    if (e.target !== canvas || !armed || !enabled() || hand || sweep || stroke) return false;
    if (nudge(e.key)) return true;
    if (heldKey) sweepExit = undefined;
    const dx = Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft');
    const dy = Number(e.key === 'ArrowUp') - Number(e.key === 'ArrowDown');
    if (dx || dy) {
      if (tongs?.dropping !== undefined) return true;
      const step = e.shiftKey ? VIEW_HEIGHT * 0.05 : AIM_STEP;
      const from = aim;
      aim = { x: aim.x + dx * step, y: aim.y + dy * step };
      showAim();
      // The guide keeps away from the end of a log, so it can lie outside a close view that shows the crosshair.
      const cuts = armed === 'chop' && showCut();
      if (cuts) look.follow(...cuts);
      carry();
      if (remoteExit && !heldKey && aim.y === from.y) remoteExit.focus();
      if (heldKey && armed === 'sweep' && (aim.x !== from.x || aim.y !== from.y)) erase(aim, from);
    } else if (e.key === 'Enter' || e.key === ' ') {
      if (!e.repeat && !heldKey) {
        showAim();
        if (isPiece(armed)) addWood(aim);
        else if (armed === 'chop') chop(aim);
        else if (armed === 'move') move();
        else if (isTreat(armed)) eat();
        else if (armed === 'letter') letGo();
        else {
          heldKey = e.key;
          keyFired = false;
          if (armed === 'sweep') {
            sweepExit = e.key === 'Enter' ? remoteExit : undefined;
            erase(aim);
          }
        }
      }
    } else return false;
    if (heldKey) {
      // Some remotes lose the release even when focus stays on the fire.
      clearTimeout(expiry);
      expiry = window.setTimeout(isTool(armed) ? releaseKey : cancel, 5000);
    }
    return true;
  }
  function keyUp(value: string) {
    const press = hand?.next;
    if (press && 'keyDown' in press && press.keyDown.key === value) press.up = true;
    if (!heldKey || value !== heldKey) return;
    releaseKey();
    // On a remote without chords, offer another aim. A second OK must not dig deeper.
    if (sweepExit) sweepExit.focus();
    else if (armed === 'sweep') select();
    else if (!keyFired && isTool(armed)) taps.push({ tool: armed, ...aim });
  }
  window.addEventListener('keyup', e => keyUp(e.key));
  canvas.addEventListener('focus', () => {
    if (armed && canvas.matches(':focus-visible')) showAim();
  });
  canvas.addEventListener('blur', () => {
    if (heldKey) cancel();
    if (hand?.next && 'keyDown' in hand.next) {
      hand.next = undefined;
      hand.shortcut = undefined;
    }
    mark.hidden = true;
  });
  /** Where to hold a treat or a letter for this pointer. A finger would cover it. */
  const above = (e: PointerEvent): Point => {
    const { x, y } = picture(e), half = fire().scene.halfWidth;
    return { x: Math.max(-half, Math.min(half, x)), y: Math.max(0.05, Math.min(VIEW_HEIGHT - 0.03, y + (e.pointerType === 'touch' ? 0.08 : 0))) };
  };
  const begin = (e: PointerEvent) => {
    // Fingers that come down together mean the picture. A later one turns the wood in the hand.
    const together = hand && !hand.fresh && !hand.dragged && e.timeStamp - hand.down.timeStamp < TOGETHER;
    const first = together ? hand!.last : busy() ? undefined : breeze?.last ?? breeze?.from ?? ash?.down;
    if (!e.isPrimary && e.pointerType === 'touch' && e.currentTarget === canvas && first?.pointerType === 'touch' && first.type !== 'pointerup') {
      cancel();
      spread = [first, e];
      capture(canvas, e.pointerId);
      return;
    }
    if (spread) return;
    breeze = undefined;
    ash = undefined;
    finishGrip();
    if (!e.isPrimary && e.pointerType === 'touch' && e.currentTarget === canvas && hand?.down.pointerType === 'touch' &&
        hand.last.type !== 'pointerup' && (!hand.fromAdd || hand.dragged)) {
      hand.pinch ??= fingers(hand.last, e);
      return;
    }
    // Keep one new press while the last notch still needs its held step.
    if (hand?.last.type === 'pointerup' && !hand.next && e.currentTarget === canvas && e.isPrimary && e.button === 0) {
      hand.next = { down: e, path: [] };
      capture(canvas, e.pointerId);
      return;
    }
    leaveRemote();
    if (tongs && e.currentTarget === canvas && e.isPrimary && e.button === 0) {
      // The click following the pickup belongs to the first tap.
      tongs.placing = true;
      touchedWood = true;
      return;
    }
    if (busy() || !e.isPrimary) return;
    const fromAdd = e.currentTarget === add;
    const wheel = !fromAdd && e.button === 1 && e.buttons === 4;
    if (!wheel && e.button !== 0) return;
    if (wheel && armed && armed !== 'sweep') return;
    touchedWood = false;
    if (!enabled() && !fromAdd) return;
    mark.hidden = true;
    if (isHeld(armed) && !fromAdd) {
      touchedWood = true;
      const { x, y } = picture(e);
      bite = { down: e, on: armed === 'letter' ? Math.abs(x - aim.x) < 0.09 && y < aim.y + 0.03 && y > aim.y - 0.24 : !!fire().treat?.under(x, y) };
      if (!bite.on) aim = above(e);
      capture(canvas, e.pointerId);
      return;
    }
    if (!wheel && !fromAdd && (isTool(armed) || armed === 'chop')) {
      touchedWood = true;
      stroke = { pointerId: e.pointerId, path: [picture(e)], fired: false };
      if (armed === 'chop') point(e);
      latest = undefined;
      capture(canvas, e.pointerId);
      return;
    }
    if (wheel || (!fromAdd && armed === 'sweep')) {
      const hit = erase(picture(e));
      if (!hit && wheel) return;
      spentStart = hit === 'spent';
      sweep = e;
      latest = undefined;
      touchedWood = true;
      select();
      document.body.classList.add('sweeping');
      capture(canvas, e.pointerId);
      return;
    }
    const pickup = !fromAdd && armed === 'move';
    const fresh = fromAdd || isPiece(armed);
    const repeat = !fromAdd && repeating;
    if (!pickup) select();
    const before = fire().scene;
    const at = picture(e);
    const log = fresh ? before.fresh('hand', kind) : undefined;
    if (fresh && !log) return changed?.(undefined, kind, 'full');
    const reach = e.pointerType === 'touch' ? 7 * pixel() : 0;
    const hit: HandHit | undefined = fresh ? log && middle(log) : pickWood(fire(), at, reach);
    if (!hit) {
      if (pickup) {
        touchedWood = true;
        aim = at;
        return showAim(armed, e);
      }
      if (onCoals(at)) ash = { down: e, at, held: 0, released: false };
      else if (e.pointerType === 'touch' || e.pointerType === 'pen') breeze = { from: e };
      return;
    }
    touchedWood = true;
    latest = undefined;
    const shown = inFrame(hit.log, before.halfWidth);
    const caught = !fresh && !before.landing(hit.log.grain) && !before.touching(hit.log.grain);
    const placing = fresh && !fromAdd;
    // Show one sawn end only when choosing a log well clear of the stack.
    if (placing && kind === 'log' && at.y > 0.5 &&
        before.logs.every(l => at.y > Math.max(l.a[1], l.b[1]) + 0.2)) hit.offer = 1;
    hand = { down: e, last: e, basis: new Float64Array(9), before, prior: snapshot(), hit, fresh, repeat, fromAdd, caught, dragged: placing,
      trail: [sampled(e)], shown, visible: shown };
    // The fixed step advances falling neighbours. Keep the cancellation pile untouched.
    if (placing) {
      latest = e;
      sampleHand(true);
    } else fire().tend(caught ? before.hold(hit.log, hit.u) : before.fit(before.width, before.height), true);
    if (hand) capture(fromAdd ? add : canvas, e.pointerId);
  };

  function waitingPointer(id?: number) {
    const press = hand?.next;
    if (press && 'down' in press && (id === undefined || press.down.pointerId === id) &&
        press.path.at(-1)?.type !== 'pointerup') return press;
  }
  function remember(path: (PointerEvent | WheelEvent)[], e: PointerEvent | WheelEvent) {
    // If stepping stalls, drop the gesture rather than replaying a truncated sweep.
    if (path.length >= 128) forgetPress();
    else path.push(e);
  }
  function forgetPress() {
    if (!hand?.next) return;
    const press = hand.next;
    hand.next = undefined;
    if ('down' in press && canvas.hasPointerCapture(press.down.pointerId)) canvas.releasePointerCapture(press.down.pointerId);
  }
  const end = () => {
    if (!hand) return;
    forgetPress();
    const { down, fromAdd } = hand;
    hand = latest = undefined;
    const el = fromAdd ? add : canvas;
    if (el.hasPointerCapture(down.pointerId)) el.releasePointerCapture(down.pointerId);
    // Escape gives the pointer's Add button keyboard focus styling until it loses focus.
    if (fromAdd) add.blur();
    document.body.classList.remove('carrying');
    add.classList.remove('target');
    if (armed === 'move' && !tongs) select();
    label.textContent = 'Add ' + kind;
  };
  function stopStroke() {
    const id = stroke?.pointerId;
    stroke = undefined;
    if (id !== undefined && canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
  }

  function stopSpraying() {
    forgetPress();
    taps.length = 0;
    releaseKey();
    stopStroke();
  }

  function endSweep() {
    if (sweep) {
      const { pointerId } = sweep;
      sweep = undefined;
      if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
      document.body.classList.remove('sweeping');
    }
  }

  function cancel() {
    breeze = undefined;
    ash = undefined;
    stopSpraying();
    endSweep();
    if (tongs) {
      fire().tend(tongs.before.resume(fire().scene, tongs.grip.log.grain), false);
      tongs = undefined;
      document.body.classList.remove('lifting');
    }
    if (armed) select();
    if (!hand) return;
    fire().tend(hand.before.resume(fire().scene, hand.hit.log.grain), false);
    end();
  }

  function sample(remaining = 1) {
    if (isTreat(armed)) Object.assign(fire().treat!.goal, aim);
    if (armed === 'letter') {
      const { letter } = fire();
      if (letter?.held) Object.assign(letter.goal, aim);
      else select();
    }
    if (ash && !ash.released && ++ash.held >= HOLD) {
      if (!touchedWood) capture(canvas, ash.down.pointerId);
      touchedWood = true;
      if (onCoals(ash.at)) fire().blow(ash.at.x);
    }
    if (hand?.next) finishGrip();
    if (armed === 'move' && !tongs && !mark.hidden) showGrip();
    lower();
    // A flick can finish between ticks. Spend its last segment even after the finger lifts.
    if (breeze?.last && breeze.last !== breeze.from) {
      const { from, last } = breeze;
      const { x, y } = picture(last);
      fire().stir(x, y, picture(from));
      if (last.type === 'pointerup') breeze = undefined;
      else breeze.from = last;
    }
    // A quick tap can end before the next tick. Let go of the pointer
    // immediately and spend its dose even if another tool is selected.
    if (taps.length) {
      const { tool, x, y } = taps.shift()!;
      fire().spray(tool, x, y);
    } else if (stroke && isTool(armed)) {
      const { x, y } = sprayPoint(stroke.path, remaining);
      fire().spray(armed, x, y);
      stroke.fired = true;
    } else if (heldKey && isTool(armed)) {
      fire().spray(armed, aim.x, aim.y);
      keyFired = true;
    }
    sampleHand();
    guide();
  }

  /** Shows where a chop cuts, also when the picture or the wood moved under a pointer that rests. */
  function guide() {
    if (armed !== 'chop' || mark.hidden) return;
    if (pointing) point(pointing);
    showCut();
  }

  function sampleHand(between = false) {
    if (stroke) return;
    if (!between && hand?.pinch) twist(hand, hand.pinch);
    const tilt = hand?.trim?.tilt;
    const queued = tilt && (tilt.delta || tilt.at !== tilt.goal);
    const e = latest ?? (!between && queued ? hand?.last : undefined);
    if (between && e?.type === 'pointerup') return;
    latest = undefined;
    if (!hand) {
      if (!e) return;
      const { x, y } = picture(e);
      if (armed === 'chop') point(e);
      const pick = !armed || (armed === 'move' && !tongs);
      canvas.classList.toggle('pick', pick && enabled() && !!fire().scene.pick(x, y, fire().shown));
      return;
    }
    const { down, fresh, hit } = hand;
    // Until the first tick, an Add preview has no physical pose to turn from.
    const source = hand.preview ?? fire().scene;
    if (!between) {
      const trim = hand.trim;
      if (trim) {
        trim.origin = undefined;
        // A move on its own ends the stroke. A move and a wheel report
        // in one step steer together, whichever arrives first.
        const { resume, pending } = trim;
        if (resume) {
          if (pending?.side || pending?.extra || resume.turnTicks >= 1 / 8 ||
              (!pending && hand.pendingMove) || !source.touching(hit.log.grain)) trim.resume = undefined;
          else if (!pending) resume.idleSince ??= trim.wheel;
        }
      }
      hand.pendingMove = false;
      hand.preview = undefined;
    }
    const current = e && source.logs.find(l => l.grain === hit.log.grain);
    if (e && !fresh && !current) return cancel();
    const dragged = hand.dragged || !!hand.trim;
    const up = e?.type === 'pointerup';
    if (up && dragged && (!fresh || hand.fromAdd) && !hand.trim && !moved(down, e)) return cancel();
    if (dragged && !document.body.classList.contains('carrying')) {
      document.body.classList.add('carrying');
      label.textContent = fresh ? 'Cancel' : 'Remove';
    }
    const target = e ? document.elementFromPoint(e.clientX, e.clientY) : null;
    if (dragged) {
      if (!between && !up) hand.trail[lastMove(hand.trail)].held = true;
      if (e) {
        add.classList.toggle('target', add.contains(target));
        // Keep a burst just ahead of the physical angle so even a whole lap
        // in one event takes the intended path. A support stops queued travel.
        const point = picture(e);
        let trim = hand.trim;
        if (trim && tilt && queued) {
          const { turn } = drag(hit, point, fresh, trim);
          const at = current ? pitch(hit.log, current, turn, tilt) : tilt.at;
          const pressed = fire().scene.touching(hit.log.grain);
          const goal = (tilt.delta * (tilt.goal - tilt.at) < 0 ? at : tilt.goal) + tilt.delta;
          const next = Math.max(at - 0.2, Math.min(at + 0.2, goal));
          // Preview the turn, but let the whole tick's input decide whether it reverses a burst.
          if (between && !pressed) trim = { ...trim, tilt: { ...tilt, at: next } };
          else {
            tilt.at = next;
            tilt.goal = pressed ? next : goal;
            tilt.delta = 0;
          }
        }
        const held = lift(hit, point, fresh, hand.basis, trim);
        if (between && hand.fromAdd && !current) hand.preview = source;
        fire().tend(source.hold(held, hit.u), true, fresh ? undefined : hit.log.grain);
      }
      // The first Add preview can come back inside before the next tick or release.
      if (hand.preview) return;
      const scene = fire().scene;
      const log = scene.logs.find(l => l.grain === hit.log.grain)!;
      const visible = inFrame(log, scene.halfWidth);
      // A turn can swing the far end out. Wait for the grip to move another
      // half radius toward the edge, so a small wobble never drops the piece.
      const room = tilt ? clearance(hand.last) : 0;
      if (tilt) tilt.room = Math.max(tilt.room, room);
      const turning = tilt && !up && room >= 0 && tilt.room - room < 0.5 * Math.min(log.ra, log.rb);
      if (!turning && !add.classList.contains('target') && leaves(hand.visible, visible, hand.shown)) {
        if (fresh && !hand.fromAdd) return cancel();
        fire().depart(scene.place(log)!, log.grain);
        return release(hand);
      }
      hand.visible = visible;
      if (!between && hand.trim?.pending) {
        hand.trim.pending = undefined;
        if (up && target === canvas) { latest = e; return; }
      }
    }
    if (up && !target) return cancel();
    if (!up) return;
    const scene = fire().scene;
    const grain = hit.log.grain;
    let next: Scene | undefined;
    if (!dragged) {
      if (armed === 'move') {
        if (target !== canvas) return cancel();
        move(hit);
        return end();
      }
      if (fresh) next = quickAdd(hit.log);
      else {
        const { x, y } = project(hit.point);
        const d = x < (hit.log.a[0] + hit.log.b[0]) / 2 ? -0.014 : 0.014;
        next = hand.caught ? scene.place(hit.log) : scene.nudge(grain, hit.u, d);
        fire().tap(x, y);
      }
    } else if (add.contains(target)) {
      if (!fresh) next = scene.remove(grain, 'hand');
    } else if (target === canvas) {
      const log = scene.logs.find(l => l.grain === grain)!;
      const last = lastMove(hand.trail);
      const at = hand.trail[last];
      const v = fling(hand.trail, last);
      const now = e.timeStamp / 1000;
      // Brake at a stationary release. The wood can still be catching up to the last angle.
      const slide = moving(hand.trail, now);
      const by = hand.trim && (now - hand.trim.wheel < STILL || tilt && !slide) ?
        { slide, depth: !!hand.trim.depth } : 'hand';
      if (!v.x && !v.y) next = scene.place(log, by);
      // Once the grip has followed the stroke, keep its real momentum, including a stop.
      else if (at.held && hand.trail.some(p => p.held && p !== at && at.t - p.t <= STROKE)) next = scene.place(log);
      else next = scene.toss(log, v.x, v.y, hit.u);
    }
    if (!next) return cancel();
    // A hand or a tap that moves wood from the fire starts its memory. New wood has none to keep.
    fire().tend(next, false, fresh ? undefined : grain);
    release(hand);
  }

  function release({ shortcut: queued, next: press, prior, repeat }: Hand) {
    rememberPile(prior);
    end();
    // Re-arm only a completed drop, before the next tap can pick up existing wood.
    if (repeat) select(kind, false, true);
    queued?.();
    if (press && 'down' in press) {
      begin(press.down);
      // Joining only the endpoints of a curved sweep can erase wood it never touched.
      for (const event of press.path) {
        if ('deltaMode' in event) scroll(event);
        else track(event);
      }
    } else if (press) {
      key(press.keyDown);
      if (press.up) keyUp(press.keyDown.key);
    }
  }

  canvas.addEventListener('pointerdown', begin);
  canvas.addEventListener('click', e => {
    if (tongs?.placing && e.detail && enabled() && tongs.dropping === undefined) {
      aim = picture(e);
      showAim();
      move();
      return;
    }
    const down = ash?.released && ash.down;
    ash = undefined;
    if (!down || e.detail !== 1 || (e.pointerId > 0 && e.pointerId !== down.pointerId) ||
        moved(down, e) || busy() || armed || !enabled()) return;
    const { x, y } = picture(down);
    fire().tap(x, y, 'ash');
  });
  add.addEventListener('pointerdown', begin);
  function scroll(e: WheelEvent) {
    if (e.ctrlKey || e.metaKey || e.altKey || !(e.deltaX || e.deltaY)) return;
    const press = waitingPointer();
    if (press?.down.pointerType === 'mouse') {
      e.preventDefault();
      remember(press.path, e);
      return;
    }
    if (!hand || hand.last.type === 'pointerup' || hand.down.pointerType !== 'mouse' || (hand.fresh && !hand.dragged)) return;
    e.preventDefault();
    // Shift can arrive as either axis. One wheel notch is about three lines or 100 CSS pixels.
    const scale = e.deltaMode === 1 ? 1 / 3 : e.deltaMode === 2 ? 3 : 1 / PIXELS_PER_NOTCH;
    // Ignore small cross-axis motion so a straight swipe only locks one angle.
    const x = Math.abs(e.deltaX), y = Math.abs(e.deltaY);
    // Thumb wheels often report much less travel. Keep Shift as the fine adjustment.
    const depth = e.shiftKey ? (y > x ? e.deltaY : e.deltaX) : x * 8 < y ? 0 : 4 * e.deltaX;
    const turn = e.shiftKey || y * 8 < x ? 0 : e.deltaY;
    adjust(hand, e.timeStamp / 1000, turn * scale, depth * scale, e.shiftKey);
  }
  // Sample both fingers together so translating the grip doesn't turn it.
  function twist(hand: Hand, pinch: ReturnType<typeof fingers>) {
    const { angle, span } = fingers(hand.last, pinch.other);
    const radius = Math.min(span, pinch.span);
    const delta = angle - pinch.angle;
    const turn = Math.atan2(Math.sin(delta), Math.cos(delta));
    // At a crossing the slightest wobble can reverse the angle.
    if (radius < 24 || Math.abs(turn) > 0.9 * Math.PI) {
      pinch.span = span;
      pinch.angle = angle;
      return;
    }
    // Accumulate small corrections on each axis without locking the other one.
    const tilt = Math.abs(turn) * radius >= 3 ? turn / NOTCH : 0;
    const depth = Math.abs(span - pinch.span) >= 3 ? (span - pinch.span) * pixel() / DEPTH_NOTCH : 0;
    if (tilt) pinch.angle = angle;
    if (depth) pinch.span = span;
    if (tilt || depth) adjust(hand, Math.max(hand.last.timeStamp, pinch.other.timeStamp) / 1000, tilt, depth);
  }
  function adjust(hand: Hand, now: number, turn: number, depth: number, fine = false) {
    const scene = fire().scene, start = hand.hit.log, grain = start.grain;
    const pressed = scene.touching(grain);
    // A preview can consume the move before the first notch. Until the next
    // tick, turn from the hand's angle unless a support holds the wood back.
    const point = picture(hand.last);
    const aiming = !pressed && (hand.pendingMove || hand.trim || hand.hit.offer !== undefined);
    const log = aiming ?
      lift(hand.hit, point, hand.fresh, hand.basis, hand.trim) :
      scene.logs.find(l => l.grain === grain);
    if (!log) return cancel();
    // Both halves of the first diagonal notch start from the same face, even just clear of a support.
    const origin = (turn && !hand.trim?.tilt) || (depth && !hand.trim?.depth) ? hand.trim?.origin : undefined;
    const pose = origin ?? log;
    // The pointer can stop while the wood is still rolling.
    const anchor = !aiming && !hand.fresh && (!hand.trim || scene.still(grain));
    const capturePose = pressed || !hand.trim?.tilt || !!origin;
    const trim: Trim = hand.trim ??= { wheel: 0, origin: log, turn: 0, roll: 0 };
    const { steer, turn: heading } = drag(hand.hit, point, hand.fresh, trim);
    // A wheel may deliver a notch in many parts. Against a support keep at
    // most one notch of unfinished travel. Reverse from the physical pose.
    const grouped = pressed && trim.pending;
    if (!pressed) trim.resume = undefined;
    const resume = trim.resume;
    // Once the wood passes the saved goal, a reversal starts from the wood.
    const z = (log.a[2] + log.b[2]) / 2;
    const goal = resume && (resume.goal - resume.from) * (resume.goal - z) > 0 ? resume.goal : z;
    // The axes can arrive separately. Start both from their goals before this step.
    const batch = trim.pending ?? {
      wheel: trim.wheel, side: 0, extra: 0,
      tilt: trim.tilt?.goal,
      depth: resume && resume.idleSince === undefined ? goal : trim.depth?.at,
    };
    // After a quiet step or a second turn, only the side wheel can reclaim
    // the old goal. Its allowance still ages from the first turn.
    if (resume && !depth) resume.idleSince ??= trim.wheel;
    const wheel = (axis: 'tilt' | 'depth', at: number, notch: number, ticks: number, previous = at) => {
      const since = axis === 'depth' && resume?.idleSince !== undefined ?
        Math.min(batch.wheel, resume.idleSince) : batch.wheel;
      const carry = pressed ? 1 - smooth((now - since) / STILL) : 0;
      if (axis === 'depth' && !ticks && pressed) {
        if (!grouped && !resume) {
          // Fade out by three depth notches of lag, before a fully blocked
          // side notch (four) can ride along on a small correction.
          const lag = previous - at;
          const room = Math.max(0, notch * carry - Math.abs(lag) / 3);
          const goal = Math.abs(lag) <= room ? previous : at + Math.sign(lag) * room;
          trim.resume = { from: at, goal, turnTicks: 0 };
        }
        if (trim.resume) trim.resume.turnTicks += Math.abs(turn);
      }
      if (!ticks) return grouped || origin ? previous : at;
      const sign = Math.sign(ticks);
      let prior = batch[axis], step = notch * ticks;
      // Same-frame notches can add up until the wheel changes direction.
      if (grouped && prior === undefined && step * (previous - at) >= 0) return previous + step;
      batch[axis] = undefined;
      let room = notch - Math.abs(step);
      if (axis === 'depth' && pressed && prior !== undefined) {
        if ((batch.side + batch.extra) * step < 0) return at + step;
        const unit = notch / PIXELS_PER_NOTCH;
        // Once the side stroke resumes, further reports add travel.
        // Only the old goal keeps decaying until the last depth report.
        if (Math.abs(batch.side) >= unit) batch.extra += step;
        else if (fine) {
          if (!batch.extra && sign * (prior - at) + Math.abs(step) > notch) {
            trim.resume ??= { from: at, goal: prior, turnTicks: 0 };
            prior = at + sign * Math.max(0, room);
          }
          batch.extra += step;
        } else batch.side += step;
        const intent = smooth(Math.abs(batch.side) / unit);
        batch.depth = prior;
        step = batch.side + batch.extra;
        room = notch - Math.abs(batch.side);
        const left = resume ? sign * (goal - prior) : 0;
        if (left > 0) prior += sign * Math.min(left, notch * intent);
      }
      const pending = Math.min(notch * carry, sign * ((prior ?? previous) - at));
      return at + step + sign * Math.max(0, Math.min(room, pending));
    };
    trim.wheel = now;
    trim.pending = pressed || moving(hand.trail, now) ? batch : undefined;
    if (turn || (pressed && trim.tilt)) {
      const angle = pitch(start, pose, origin && !trim.tilt ? steer : heading, trim.tilt);
      const tilt = trim.tilt ??= tiltAt(start, angle);
      if (turn) tilt.room = clearance(hand.last);
      const ticks = -turn * tilt.sense;
      if (pressed) {
        tilt.at = angle;
        tilt.goal = wheel('tilt', angle, NOTCH, ticks, tilt.goal);
      } else tilt.delta += ticks * NOTCH;
    }
    // A picked piece can leave its support between wheel reports. Steer
    // from that face until depth locks. New wood follows the offered pose.
    const lock = depth || ((pressed || origin) && trim.depth);
    if (lock || anchor) {
      if (capturePose) {
        trim.turn = poseTurn(start, pose, heading, trim.tilt) - (lock ? 0 : steer);
        trim.roll = (pose.roll ?? 0) - (start.roll ?? 0) - (trim.tilt ? flip(trim.tilt) : 0);
      } else trim.turn = heading;
      const z = (pose.a[2] + pose.b[2]) / 2;
      trim.pivot = lock ? undefined : { ...point, z };
    }
    // A trapped piece can already be past the lip. Permit a return without forcing a jump.
    if (lock) {
      const from = trim.depth ? log : pose;
      trim.depth = {
        at: wheel('depth', (from.a[2] + from.b[2]) / 2, DEPTH_NOTCH, depth, trim.depth?.at),
        back: Math.min(BACK, from.a[2], from.b[2]),
        front: Math.max(FRONT, from.a[2], from.b[2]),
      };
    }
    latest = hand.last;
  }
  window.addEventListener('wheel', scroll, { passive: false });
  // Prevent autoscroll only for a wheel press that started on wood.
  canvas.addEventListener('mousedown', e => {
    if ((armed || sweep?.button === 1) && e.button === 1) e.preventDefault();
  });
  add.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.repeat) e.preventDefault();
  });
  add.addEventListener('click', e => { if (!e.detail) shortcut(addWood); });
  function stretch(e: PointerEvent, other: PointerEvent, from: PointerEvent) {
    const { clientWidth: w, clientHeight: h } = canvas;
    const before = Math.max(24, fingers(from, other).span), after = Math.max(24, fingers(e, other).span);
    look.lean(after / before, (from.clientX + other.clientX) / 2 / w, (from.clientY + other.clientY) / 2 / h,
      (e.clientX - from.clientX) / 2 / w, (e.clientY - from.clientY) / 2 / h);
  }
  function track(e: PointerEvent) {
    const finger = spread ? spread.findIndex(p => p.pointerId === e.pointerId) : -1;
    if (spread && finger >= 0) {
      stretch(e, spread[1 - finger], spread[finger]);
      spread[finger] = e;
      if (e.type === 'pointerup') spread = undefined;
      return;
    }
    if (breeze?.from.pointerId === e.pointerId && breeze.last?.type !== 'pointerup') {
      if ((e.type === 'pointermove' && e.buttons !== 1) || clearance(e) < 0) breeze = undefined;
      else if (breeze.last || moved(breeze.from, e)) breeze.last = e;
      else if (e.type === 'pointerup') breeze = undefined;
    }
    if (ash?.down.pointerId === e.pointerId && !ash.released) {
      const { down } = ash;
      ash.at = picture(e);
      if (moved(down, e) || e.getCoalescedEvents?.().some(p => moved(down, p))) ash.held = HOLD;
      if (e.type === 'pointermove' && !(e.buttons & 1) || e.type === 'pointerup' && ash.held >= HOLD) ash = undefined;
      else if (e.type === 'pointerup') ash.released = true;
    }
    if (heldKey) return;
    const press = waitingPointer(e.pointerId);
    if (press) {
      remember(press.path, e);
      return;
    }
    if (isHeld(armed)) {
      if (bite?.down.pointerId === e.pointerId) {
        const drag = moved(bite.down, e);
        if (drag) bite.on = false;
        if (drag || e.pointerType === 'mouse') aim = above(e);
        if (e.type !== 'pointerup') return;
        // The pan follows a mouse, so a click cannot point at one chestnut.
        if (bite.on) armed === 'letter' ? letGo() : eat(e.pointerType === 'mouse' ? undefined : picture(e));
        bite = undefined;
      } else if (e.type === 'pointermove' && e.target === canvas && e.pointerType === 'mouse') aim = above(e);
      return;
    }
    if (!mark.hidden && e.type === 'pointermove' && (armed !== 'chop' || e.target !== canvas)) mark.hidden = true;
    if (stroke) {
      if (e.pointerId !== stroke.pointerId) return;
      if (e.type === 'pointermove' && !(e.buttons & 1)) return cancel();
      if (armed === 'chop') {
        point(e);
        if (e.type === 'pointerup') {
          stopStroke();
          if (clearance(e) < 0) cancel();
          else chop(aim);
        }
        return;
      }
      if (e.type === 'pointerup') {
        if (!stroke.fired && isTool(armed)) taps.push({ tool: armed, ...picture(e) });
        return stopStroke();
      }
      const { path } = stroke;
      const append = (point: PointerEvent) => {
        const at = picture(point), last = path.at(-1)!;
        if (at.x !== last.x || at.y !== last.y) path.push(at);
      };
      for (const point of e.getCoalescedEvents?.() ?? []) append(point);
      append(e);
      // Bound the trail if the simulation stalls. Keep its last dose.
      if (path.length > 128) path.splice(1, path.length - 128);
      return;
    }
    if (sweep) {
      if (e.pointerId !== sweep.pointerId) return;
      if (e.type === 'pointermove' && e.buttons !== sweep.buttons) return cancel();
      // Give a tap on a fading piece room to wobble before cutting into the wood behind it.
      if (moved(sweep, e, spentStart ? 2 : 1)) {
        spentStart = false;
        erase(picture(e), picture(sweep), e.getCoalescedEvents?.());
        sweep = e;
      }
      if (e.type === 'pointerup') endSweep();
      return;
    }
    if (hand) {
      if (hand.last.type === 'pointerup') return;
      if (hand.pinch?.other.pointerId === e.pointerId) {
        const pinch = hand.pinch;
        pinch.other = e;
        if (e.type === 'pointerup') {
          hand.pinch = undefined;
          twist(hand, pinch);
        }
        return;
      }
      if (hand.down.pointerId !== e.pointerId) return;
      if (e.type === 'pointermove' && e.pointerType === 'mouse' && e.buttons === 0) return cancel();
      const coalesced = e.getCoalescedEvents?.();
      if (e.type === 'pointermove' && hand.last.clientX === e.clientX && hand.last.clientY === e.clientY &&
          !coalesced?.some(p => p.clientX !== e.clientX || p.clientY !== e.clientY)) return;
      hand.last = e;
      hand.pendingMove = e.type === 'pointermove';
      // A tilt still lets the log square up. Setting depth locks its heading.
      if (hand.hit.offer && !hand.trim?.depth) {
        const start = picture(hand.down), at = picture(e);
        hand.hit.offer = Math.min(hand.hit.offer, 1 - smooth(Math.hypot(at.x - start.x, at.y - start.y) / 0.12));
      }
      const { trail } = hand;
      if (coalesced?.length) for (const point of coalesced) trail.push(sampled(point));
      else trail.push(sampled(e));
      while (trail.length > 2 && trail[1].t < e.timeStamp / 1000 - 0.25) trail.shift();
      hand.dragged ||= moved(hand.down, e) && (!hand.fresh || !add.contains(document.elementFromPoint(e.clientX, e.clientY)));
      latest = e;
      if (e.type === 'pointerup') {
        if (!hand.trim?.pending) sampleHand();
        // While the last notch settles, Enter belongs to the hearth, not Add.
        else if (hand.fromAdd && document.activeElement === add) canvas.focus();
      }
    } else if (e.type === 'pointermove' && e.target === canvas && e.pointerType === 'mouse') latest = e;
  }
  window.addEventListener('pointermove', track);
  window.addEventListener('pointerup', track);
  for (const event of ['pointercancel', 'lostpointercapture'] as const) {
    window.addEventListener(event, e => {
      // Touch releases its implicit capture after pointerup, before click.
      if (ash?.down.pointerId === e.pointerId && (!ash.released || event === 'pointercancel')) ash = undefined;
      if (breeze?.from.pointerId === e.pointerId && breeze.last?.type !== 'pointerup') breeze = undefined;
      if (event === 'pointercancel' && spread?.some(p => p.pointerId === e.pointerId)) spread = undefined;
      if (waitingPointer(e.pointerId)) forgetPress();
      if (hand?.pinch?.other.pointerId === e.pointerId) hand.pinch = undefined;
      if (sweep?.pointerId === e.pointerId ||
          stroke?.pointerId === e.pointerId ||
          (hand?.down.pointerId === e.pointerId && hand.last.type !== 'pointerup')) cancel();
    });
  }
  /** Lets go when the person looks away. Roasting takes a while, so a treat stays over the fire. */
  const rest = () => { if (!isHeld(armed)) cancel(); };
  window.addEventListener('blur', rest);
  window.addEventListener('resize', cancel);
  document.addEventListener('visibilitychange', rest);
  return { sample, between: () => sampleHand(true), guide, stopSpraying, cancel, rest, picture, select, hold, key, nudge, leaveRemote, shortcut, addWood,
    get lifting() { return !!tongs; },
    get previous() { return past.at(-1); }, get undos() { return past.length; }, get redos() { return future.length; },
    clearUndo() { past.length = future.length = 0; }, reverse,
    get busy() { return busy(); },
    get armed() { return armed; }, get repeating() { return repeating; }, get touchedWood() { return touchedWood; } };
}
