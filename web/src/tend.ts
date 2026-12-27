import { BED_TOP, FLOOR, SLANT, SPAN_Z, VIEW_HEIGHT } from './camera';
import type { Fire, Tool } from './fire';
import { type Firework, FIREWORKS, type Piece } from './fireworks';
import { axes } from './poses';
import { grip, type Hit, inFrame, leaves, type Log, type Scene, smooth, swingYaw, type WoodKind } from './scene';
import { chopAt } from './wood';

export type Action = WoodKind | 'sweep' | 'move' | 'chop' | 'firework' | Tool;
/** What went wrong: no room, too short to chop, enough fireworks, or one that lies too cool to light. */
export type Problem = 'full' | 'short' | 'many' | 'cool';

function isPiece(action?: Action): action is WoodKind {
  return action === 'log' || action === 'split' || action === 'twig';
}
function isTool(action?: Action): action is Tool {
  return action === 'water' || action === 'fuel' || action === 'torch';
}
type Point = { x: number; y: number };
type HandHit = Hit & { offer?: number };
type Sample = Point & { t: number; held?: boolean };
type Tilt = { start: number; at: number; goal: number; sense: number; delta: number; room: number };
/** One axis of the wheel within a step: the goal before it and the notches so far. */
type Stroke = { goal?: number; ticks: number };
type Trim = {
  origin?: Log;
  pivot?: Point & { z: number };
  turn: number;
  roll: number;
  tilt?: Tilt;
  depth?: { at: number; back: number; front: number };
  wheel: number;
  pending?: { rested: boolean; tilt: Stroke; depth: Stroke };
};

const NOTCH = Math.PI / 40;
const DEPTH_NOTCH = 0.012;
const PIXELS_PER_NOTCH = 100;
const CARRY_DEPTH = 0.015;
const yaw = (l: Log) => Math.atan2(l.b[2] - l.a[2], l.b[0] - l.a[0]);
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const flip = (tilt: Tilt) => Math.cos(tilt.at) < 0 ? Math.PI : 0;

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
/** How long a finger with a tool waits for a second one, in ms and in fixed steps. Two that zoom rarely land together. */
const LANDING = 100;
const LANDING_STEPS = 6;
const STILL = 0.1;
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
  const { at, back, front } = trim?.depth ?? { at: CARRY_DEPTH, back: -0.18, front: 0.19 };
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
  hit: HandHit;
  fresh: boolean;
  /** The tile a new piece was pulled from. */
  tile?: HTMLElement;
  /** Whether it is over a tile that takes it, or came from one and has not shown half of itself since. */
  reaching?: boolean;
  caught: boolean;
  dragged: boolean;
  trail: Sample[];
  shown: number;
  visible: number;
  trim?: Trim;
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

/** Seconds a firework lies unlit before a hint says what it needs. */
const COOL = 6;
/** Pixels of a wheel to the next firework, and the least milliseconds between two. */
const WHEEL_NOTCH = 60, WHEEL_REST = 140;

/** `bin` takes the wood dropped on it. Each of `stock` hands out its `data-piece` or `data-firework` when dragged. */
export function tending(canvas: HTMLCanvasElement, bin: HTMLElement, stock: Iterable<HTMLElement>, fire: () => Fire, enabled: () => boolean,
  changed?: (action: Action | undefined, kind: WoodKind, problem?: Problem) => void, cover: () => (at: Point) => boolean = () => () => false) {
  let hand: Hand | undefined;
  let lifted: { before: Scene; hit: Hit; placing?: boolean; dropping?: number } | undefined;
  let sweep: PointerEvent | undefined;
  /** The path of a finger that has not swept anything yet. */
  let waiting: PointerEvent[] | undefined;
  let spentStart = false;
  /** The fireworks this stroke took. What lay behind them waits for the next one. */
  const cleared: Piece[] = [];
  /** Takes the spent piece that finger went down on. */
  let takeSpent: (() => boolean) | undefined;
  let stroke: { down: PointerEvent; path: Point[]; fired: boolean; wait: number } | undefined;
  const taps: (Point & { tool: Tool })[] = [];
  let kind: WoodKind = 'log';
  let charge: Firework = 'cracker';
  /** A firework in the hand. It has an `id` from the first tick on. One picked up from the hearth goes back there. */
  let toss: { down: PointerEvent; last: PointerEvent; id?: number; found?: boolean; trail: Sample[]; wait: number; tile?: HTMLElement } | undefined;
  let hinted = false;
  const reel = { left: 0, at: 0 };
  /** A press on a wood tile. It takes a piece along once it leaves the tile. */
  let pull: { down: PointerEvent; tile: HTMLElement } | undefined;
  let pulled = false;
  /** A finger that went down on the fire while the tiles were in sight. A tap only sends them away. A drag or a hold works. */
  let first: { down: PointerEvent; held: number } | undefined;
  let armed: Action | undefined;
  const mark = document.querySelector<HTMLElement>('#aim')!;
  const cut = document.querySelector<HTMLElement>('#cut')!;
  let aim = { x: 0, y: 0.24 };
  let heldKey = '', keyFired = false;
  let sweepExit: HTMLElement | undefined;
  let expiry = 0;
  const busy = () => !!hand || !!lifted || !!sweep || !!stroke || !!toss || !!heldKey;
  let latest: PointerEvent | undefined;
  /** A press on bare coals. A tap scuffs their ash. A hold or a drag blows on them. */
  let ash: { down: PointerEvent; at: Point; held: number; released: boolean } | undefined;
  let breeze: { from: PointerEvent; last?: PointerEvent } | undefined;
  const onCoals = (at: Point) => Math.abs(at.x) < fire().scene.bedHalf &&
    at.y >= FLOOR - SLANT * 0.08 && at.y <= BED_TOP + SLANT * 0.10;
  const sampled = (e: PointerEvent): Sample => ({ ...picture(e), t: e.timeStamp / 1000 });
  const picture = (e: MouseEvent): Point => ({
    x: (2 * e.clientX / canvas.clientWidth - 1) * fire().scene.halfWidth,
    y: (1 - e.clientY / canvas.clientHeight) * VIEW_HEIGHT,
  });
  const clearance = (e: PointerEvent) => {
    const { x, y } = picture(e);
    return Math.min(fire().scene.halfWidth - Math.abs(x), y, VIEW_HEIGHT - y);
  };
  // A mouse can shift a few pixels as the wheel clicks.
  const moving = (trail: Sample[], now: number) => {
    const end = trail.at(-1)!;
    for (let i = trail.length - 1; i > 0 && now - trail[i].t < STILL; i--) {
      const p = trail[i - 1];
      if (Math.round(Math.hypot(end.x - p.x, end.y - p.y) * canvas.clientHeight / VIEW_HEIGHT) > MOUSE_DRAG) return true;
    }
    return false;
  };
  /** No tool works on wood behind the thermometer. */
  const seen = (at: Point) => cover()(at) ? undefined : pickWood(fire(), at, 0);
  function aimAtWood(action: 'move' | 'chop') {
    const f = fire();
    const target = (at: Point) => {
      const hit = seen(at);
      return hit && (action === 'move' || chopAt(hit));
    };
    if (target(aim)) return;
    // A remote may start far from the only remaining log.
    let nearest = Infinity, at = aim;
    for (const log of f.scene.logs) {
      const p = project(middle(f.shown?.get(log.grain) ?? log).point);
      const d = Math.hypot(p.x - aim.x, p.y - aim.y);
      if (d >= nearest || Math.abs(p.x) > f.scene.halfWidth || p.y < 0 || p.y > VIEW_HEIGHT || !target(p)) continue;
      nearest = d;
      at = p;
    }
    aim = at;
  }
  function showTarget(action = armed) {
    const f = fire();
    const hit = (action === 'move' && !lifted || action === 'chop') && seen(aim);
    mark.classList.toggle('ready', action === 'move' && !!hit);
    const u = hit && action === 'chop' && f.scene.canSplit && chopAt(hit);
    cut.hidden = !u;
    if (!hit || !u) return;
    const { a, b, ra, rb } = hit.log;
    const start = project(a), end = project(b);
    const dx = end.x - start.x, dy = end.y - start.y;
    cut.style.left = `${50 + 50 * (start.x + u * dx) / f.scene.halfWidth}%`;
    cut.style.top = `${100 * (1 - (start.y + u * dy) / VIEW_HEIGHT)}%`;
    cut.style.rotate = `${Math.atan2(-dy, dx)}rad`;
    cut.style.height = `calc(12px + ${200 * (ra + u * (rb - ra)) / VIEW_HEIGHT}%)`;
  }
  function showAim(action = armed) {
    // A hover queued before a key must not redirect the cut on the next tick.
    if (!hand) latest = undefined;
    // At a corner a sloping piece can touch the picture at just one point.
    const inset = isPiece(action) || lifted ? AIM_STEP : 0;
    const side = Math.max(0, fire().scene.halfWidth - inset);
    aim.x = Math.max(-side, Math.min(side, aim.x));
    aim.y = Math.max(inset, Math.min(VIEW_HEIGHT - inset, aim.y));
    mark.style.setProperty('--x', String(aim.x / VIEW_HEIGHT));
    mark.style.setProperty('--v', String(1 - aim.y / VIEW_HEIGHT));
    showTarget(action);
    mark.hidden = false;
  }
  function select(action?: Action, keyboard = false) {
    breeze = undefined;
    ash = undefined;
    if (hand || lifted || stroke || toss || heldKey) return;
    sweepExit = undefined;
    if ((action === 'move' || action === 'chop') && keyboard) aimAtWood(action);
    canvas.classList.remove('pick');
    if (action && keyboard) showAim(action);
    else mark.hidden = cut.hidden = true;
    if (armed === action) return;
    armed = action;
    canvas.tabIndex = action ? 0 : -1;
    if (isPiece(action)) kind = action;
    document.body.classList.toggle('aiming', !!action);
    changed?.(action, kind);
  }
  /** Choose the firework the next press throws. */
  function load(next: Firework) {
    if (toss) return;
    charge = next;
    if (armed === 'firework') changed?.(armed, kind);
    else select('firework');
  }
  function cycle(by: number) {
    load(FIREWORKS[(FIREWORKS.indexOf(charge) + by + FIREWORKS.length) % FIREWORKS.length]);
  }
  function takeToss(e: PointerEvent, tile?: HTMLElement, id?: number) {
    mark.hidden = true;
    latest = undefined;
    canvas.classList.remove('pick');
    toss = { down: e, last: e, id, found: id !== undefined, trail: [sampled(e)], tile,
      wait: e.pointerType === 'touch' && !tile && id === undefined ? LANDING_STEPS : 0 };
    document.body.classList.add('tossing');
    capture(tile ?? canvas, e.pointerId);
  }
  function endToss() {
    if (!toss) return;
    const { down, tile } = toss, el = tile ?? canvas;
    toss = undefined;
    document.body.classList.remove('tossing');
    if (el.hasPointerCapture(down.pointerId)) el.releasePointerCapture(down.pointerId);
    tile?.blur();
  }
  /** A firework leaves the hand at once, so nothing that ends the press later can hold on to it. A quick tap has none in the hand yet. */
  function land(at: Point, v: Point = { x: 0, y: 0 }, id = fire().offer(charge, at.x, at.y)) {
    if (id === undefined) changed?.(armed, kind, 'many');
    else fire().fireworks.release(id, [v.x, v.y, 0]);
  }
  /** Fireworks follow the hand in fixed steps. */
  function sampleToss() {
    const f = fire();
    if (toss && toss.wait) toss.wait--;
    else if (toss) {
      const { x, y } = picture(toss.last);
      if (toss.id !== undefined) f.carry(toss.id, x, y);
      else if ((toss.id = f.offer(charge, x, y)) === undefined) {
        endToss();
        changed?.(armed, kind, 'many');
      }
    }
    if (hinted || armed !== 'firework') return;
    hinted = f.fireworks.pieces.some(p => p.state === 'ready' && !p.held && p.age > COOL);
    if (hinted) changed?.(armed, kind, 'cool');
  }
  const capture = (el: HTMLElement, id: number) => {
    // A quick release can retire the pointer before capture. The window still gets its events.
    try { el.setPointerCapture(id); }
    catch (error) { if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error; }
  };
  // Sample the stroke even when the browser sends only its endpoints. Pick
  // against one pile so a single crossing doesn't drill through every layer.
  function erase(at: Point, from?: Point, path?: PointerEvent[]) {
    const covered = cover();
    if (!from && !covered(at) && fire().sweepSpent(at.x, at.y)) return 'spent';
    const { scene, shown, fireworks } = fire();
    const grains = new Set<number>();
    const pick = (x: number, y: number) => {
      if (Math.abs(x) > scene.halfWidth || y < 0 || y > VIEW_HEIGHT || covered({ x, y })) return;
      if (cleared.some(p => fireworks.face(p, x, y) !== undefined)) return;
      const hit = scene.pick(x, y, shown);
      // Only what shows goes. On the wood just beside a firework that is the wood.
      const firework = fireworks.active && fireworks.pick(x, y, hit && 0, hit?.point[2]);
      if (firework) {
        took = fireworks.remove(firework.id);
        cleared.push(firework);
      } else if (hit) grains.add(hit.log.grain);
    };
    let a = from ?? at, took = false;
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
    if (next !== scene) fire().tend(next);
    return next !== scene || took ? 'wood' : undefined;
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
    const { scene, bed, tended } = fire();
    const [x, , z] = middle(log).point;
    // Cold fragments can outlast the fire. Trust the coals even under a full pile.
    const centre = !tended && bed.at(0, 0) > bed.at(x, z) + 0.3;
    return scene.add(log, centre);
  }
  function addWood(at?: Point) {
    if (busy()) return;
    if (armed === 'firework') {
      if (at) land(at);
      else if (!fire().tossIn(charge)) changed?.(armed, kind, 'many');
      return;
    }
    const scene = fire().scene, log = scene.fresh('hand', kind);
    const next = log && (at ? scene.place(lift(middle(log), at, true)) : quickAdd(log));
    if (log && !next) return;
    // Wood laid for you leaves the choice in hand for the next piece.
    if (at || !isPiece(armed)) select();
    if (next) fire().tend(next);
    else changed?.(undefined, kind, 'full');
  }
  /** Lays one piece from its tile, as Add does. Like a drag from there, it puts any tool away. */
  function drop(piece: WoodKind) {
    select(piece);
    select();
    addWood();
  }
  function chop() {
    const hit = seen(aim);
    if (!hit) return;
    const problem = fire().chop(hit);
    showTarget();
    changed?.(armed, kind, problem);
  }
  function carry() {
    if (!lifted || lifted.dropping !== undefined) return;
    const { hit } = lifted;
    fire().tend(fire().scene.hold(lift(hit, aim, false), hit.u), true, hit.log.grain);
  }
  function move(hit?: Hit, before = fire().scene) {
    if (lifted) {
      carry();
      lifted.dropping ??= 0;
      return;
    }
    hit ??= seen(aim);
    if (!hit) return;
    // Grip the middle even when the tap lands on a protruding tip.
    lifted = { before, hit: middle(hit.log) };
    aim = project(lifted.hit.point);
    aim.y += 0.075;
    showAim();
    canvas.classList.remove('pick');
    document.body.classList.add('lifting');
    changed?.(armed, kind);
    carry();
  }
  function lower() {
    if (lifted?.dropping === undefined) return;
    const { scene } = fire(), grain = lifted.hit.log.grain;
    const log = scene.logs.find(l => l.grain === grain);
    if (!log) return cancel();
    const at = project(middle(log).point);
    // The solver carries the wood. Release it where it stops if another log blocks the way.
    if (Math.hypot(at.x - aim.x, at.y - aim.y) > 0.012 && ++lifted.dropping < 45) return;
    const next = scene.place(log, { slide: false, depth: true });
    if (!next) return cancel();
    fire().tend(next, false, grain);
    if (lifted.placing) mark.hidden = true;
    lifted = undefined;
    document.body.classList.remove('lifting');
    if (!mark.hidden) showTarget();
    changed?.(armed, kind);
  }
  // A released grip still owes the last notch a held step. A new press or key takes that step at once.
  function finishGrip() {
    if (hand?.last.type !== 'pointerup') return;
    if (hand.trim?.pending) {
      sampleHand();
      fire().settle();
    }
    sampleHand();
  }
  function shortcut(run: () => void) {
    finishGrip();
    if (!busy()) run();
  }
  function key(e: KeyboardEvent, remoteExit?: HTMLElement) {
    if (e.key !== 'Escape') finishGrip();
    else if (ash || breeze) cancel();
    if (sweepExit && e.target === sweepExit) {
      // Only Down resumes. Left and Right could be attempts to reach the toolbar.
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') return true;
      if (e.key === 'Enter' && !e.repeat) {
        select();
        bin.focus();
        return true;
      }
    }
    if (e.target !== canvas || !armed || !enabled() || hand || sweep || stroke || toss) return false;
    if (heldKey) sweepExit = undefined;
    const dx = Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft');
    const dy = Number(e.key === 'ArrowUp') - Number(e.key === 'ArrowDown');
    if (dx || dy) {
      if (lifted?.dropping !== undefined) return true;
      const step = e.shiftKey ? VIEW_HEIGHT * 0.05 : AIM_STEP;
      const from = aim;
      aim = { x: aim.x + dx * step, y: aim.y + dy * step };
      showAim();
      carry();
      if (remoteExit && !heldKey && aim.y === from.y) remoteExit.focus();
      if (heldKey && armed === 'sweep' && (aim.x !== from.x || aim.y !== from.y)) erase(aim, from);
    } else if (e.key === 'Enter' || e.key === ' ') {
      if (!e.repeat && !heldKey) {
        // After pointer use, show where the next key will act before changing the pile.
        const reveal = mark.hidden && (armed === 'move' || armed === 'chop' || armed === 'sweep');
        showAim();
        if (reveal) return true;
        if (isPiece(armed) || armed === 'firework') addWood({ ...aim });
        else if (armed === 'move') move();
        else if (armed === 'chop') chop();
        else {
          heldKey = e.key;
          keyFired = false;
          if (armed === 'sweep') {
            sweepExit = e.key === 'Enter' ? remoteExit : undefined;
            cleared.length = 0;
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
    if (!heldKey || value !== heldKey) return;
    releaseKey();
    // On a remote without chords, offer another aim. A second OK must not dig deeper.
    if (sweepExit) sweepExit.focus();
    else if (!keyFired && isTool(armed)) taps.push({ tool: armed, ...aim });
  }
  window.addEventListener('keyup', e => keyUp(e.key));
  canvas.addEventListener('focus', () => {
    if (armed && canvas.matches(':focus-visible')) showAim();
  });
  canvas.addEventListener('blur', () => {
    if (heldKey) cancel();
    mark.hidden = true;
  });
  const begin = (e: PointerEvent, tile?: HTMLElement) => {
    breeze = undefined;
    // Another finger leaves a press on the coals alone.
    if (ash && !ash.released && ash.down.pointerId !== e.pointerId) return;
    ash = undefined;
    finishGrip();
    if (!e.isPrimary && e.pointerType === 'touch' && !tile && hand?.down.pointerType === 'touch' &&
        hand.last.type !== 'pointerup') {
      hand.pinch ??= fingers(hand.last, e);
      return;
    }
    leaveRemote();
    if (lifted && !tile && e.isPrimary && e.button === 0) {
      // The click following a pickup still belongs to the first tap.
      lifted.placing = true;
      return;
    }
    if (busy() || !e.isPrimary) return;
    const wheel = !tile && e.button === 1 && e.buttons === 4;
    if (!wheel && e.button !== 0) return;
    if (wheel && armed && armed !== 'sweep') return;
    if (!enabled() && !tile) return;
    mark.hidden = true;
    const from = tile?.dataset.firework as Firework | undefined;
    if (from) load(from);
    if (from || (!wheel && !tile && armed === 'firework')) return takeToss(e, tile);
    if (!wheel && !tile && (isTool(armed) || armed === 'chop')) {
      stroke = { down: e, path: [picture(e)], fired: false, wait: e.pointerType === 'touch' ? LANDING_STEPS : 0 };
      if (armed === 'chop') { aim = picture(e); showAim(); }
      latest = undefined;
      capture(canvas, e.pointerId);
      return;
    }
    if (wheel || (!tile && armed === 'sweep')) {
      const { x, y } = picture(e);
      cleared.length = 0;
      if (e.pointerType === 'touch') {
        waiting = [e];
        takeSpent = cover()({ x, y }) ? undefined : fire().spent(x, y);
        spentStart = !!takeSpent;
      } else {
        const hit = erase({ x, y });
        if (!hit && wheel) return;
        spentStart = hit === 'spent';
      }
      sweep = e;
      latest = undefined;
      document.body.classList.add('sweeping');
      capture(canvas, e.pointerId);
      return;
    }
    const pickup = !tile && armed === 'move';
    const fresh = !!tile || isPiece(armed);
    if (tile) select(tile.dataset.piece as WoodKind);
    if (!pickup) select();
    const before = fire().scene;
    const at = picture(e);
    // A firework that waits can be laid somewhere else.
    const found = fresh || pickup ? undefined : fire().grab(at.x, at.y);
    if (found !== undefined) return takeToss(e, undefined, found);
    const log = fresh ? before.fresh('hand', kind) : undefined;
    if (fresh && !log) return changed?.(undefined, kind, 'full');
    const reach = e.pointerType === 'touch' ? 7 * VIEW_HEIGHT / canvas.clientHeight : 0;
    const hit: HandHit | undefined = fresh ? log && middle(log) : pickWood(fire(), at, reach);
    if (!hit) {
      if (pickup) {
        aim = at;
        return showAim();
      }
      if (onCoals(at)) ash = { down: e, at, held: 0, released: false };
      else if (e.pointerType === 'touch' || e.pointerType === 'pen') breeze = { from: e };
      return;
    }
    latest = undefined;
    const shown = inFrame(hit.log, before.halfWidth);
    const caught = !fresh && !before.landing(hit.log.grain) && !before.touching(hit.log.grain);
    const placing = fresh && !tile;
    // Show one sawn end only when choosing a log well clear of the stack.
    if (placing && kind === 'log' && at.y > 0.5 &&
        before.logs.every(l => at.y > Math.max(l.a[1], l.b[1]) + 0.2)) hit.offer = 1;
    hand = { down: e, last: e, basis: new Float64Array(9), before, hit, fresh, tile, caught, dragged: placing,
      trail: [sampled(e)], shown, visible: shown };
    // The fixed step advances falling neighbours. Keep the cancellation pile untouched.
    if (placing) {
      latest = e;
      sampleHand(true);
    } else fire().tend(caught ? before.hold(hit.log, hit.u) : before.copy(), true);
    if (!hand) return;
    tile?.classList.add('from');
    capture(tile ?? canvas, e.pointerId);
  };

  const start = () => {
    const { down } = first!;
    first = undefined;
    begin(down);
  };

  const end = () => {
    if (!hand) return;
    const { down, tile } = hand;
    hand = latest = undefined;
    const el = tile ?? canvas;
    if (el.hasPointerCapture(down.pointerId)) el.releasePointerCapture(down.pointerId);
    // Escape gives the pointer's tile keyboard focus styling until it loses focus.
    tile?.blur();
    document.body.classList.remove('carrying');
    for (const el of [bin, tile]) el?.classList.remove('target');
    tile?.classList.remove('from');
  };
  function stopStroke() {
    const id = stroke?.down.pointerId;
    stroke = undefined;
    if (id !== undefined && canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
  }

  function stopSpraying() {
    breeze = undefined;
    taps.length = 0;
    releaseKey();
    stopStroke();
  }

  function endSweep() {
    if (sweep) {
      const { pointerId } = sweep;
      sweep = waiting = takeSpent = undefined;
      if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
      document.body.classList.remove('sweeping');
    }
  }

  /** Ends the press and puts back what it held. The tool stays for the next one. */
  function letGo() {
    if (ash && canvas.hasPointerCapture(ash.down.pointerId)) canvas.releasePointerCapture(ash.down.pointerId);
    ash = pull = first = undefined;
    stopSpraying();
    fire().cease();
    endSweep();
    if (toss?.id !== undefined) {
      if (toss.found) fire().fireworks.release(toss.id, [0, 0, 0]);
      else fire().fireworks.remove(toss.id);
    }
    endToss();
    const held = lifted ?? hand;
    if (held) fire().tend(held.before.resume(fire().scene, held.hit.log.grain), false);
    lifted = undefined;
    document.body.classList.remove('lifting');
    end();
    mark.hidden = cut.hidden = true;
  }

  function cancel() {
    letGo();
    if (armed) select();
  }

  function sample(remaining = 1) {
    if (!mark.hidden && (armed === 'move' && !lifted || armed === 'chop')) showTarget();
    lower();
    // A flick can finish between ticks. Spend its last segment even after the finger lifts.
    if (breeze?.last && breeze.last !== breeze.from) {
      const { from, last } = breeze;
      const { x, y } = picture(last);
      fire().stir(x, y, picture(from));
      if (last.type === 'pointerup') breeze = undefined;
      else breeze.from = last;
    }
    if (first && ++first.held >= HOLD) start();
    if (toss || (armed === 'firework' && !hinted)) sampleToss();
    if (ash && !ash.released && ++ash.held >= HOLD) {
      const { pointerId } = ash.down;
      if (!canvas.hasPointerCapture(pointerId)) capture(canvas, pointerId);
      if (onCoals(ash.at)) fire().blow(ash.at.x);
    }
    // A quick tap can end before the next tick. Let go of the pointer
    // immediately and spend its dose even if another tool is selected.
    if (taps.length) {
      const { tool, x, y } = taps.shift()!;
      fire().spray(tool, x, y, true);
    } else if (stroke?.wait) stroke.wait--;
    else if (stroke && isTool(armed)) {
      const { x, y } = sprayPoint(stroke.path, remaining);
      fire().spray(armed, x, y, !stroke.fired);
      stroke.fired = true;
    } else if (heldKey && isTool(armed)) {
      fire().spray(armed, aim.x, aim.y, !keyFired);
      keyFired = true;
    }
    sampleHand();
  }

  function sampleHand(between = false) {
    if (stroke || toss) return;
    if (!between && hand?.pinch) twist(hand, hand.pinch);
    const tilt = hand?.trim?.tilt;
    const queued = tilt && (tilt.delta || tilt.at !== tilt.goal);
    const e = latest ?? (!between && queued ? hand?.last : undefined);
    const current = fire().scene.logs.find(l => l.grain === hand?.hit.log.grain);
    // A piece from its tile has no pose to turn from before its first tick.
    if (between && (e?.type === 'pointerup' || (hand?.tile && !current))) return;
    latest = undefined;
    if (!hand) {
      if (!e) return;
      const { x, y } = picture(e);
      if (armed === 'chop') { aim = { x, y }; showAim(); }
      const pick = !armed || (armed === 'move' && !lifted);
      canvas.classList.toggle('pick', pick && enabled() && (!!fire().scene.pick(x, y, fire().shown) || (!armed && fire().fireworks.pick(x, y)?.state === 'ready')));
      return;
    }
    const { down, fresh, hit } = hand;
    if (!between) {
      if (hand.trim) hand.trim.origin = undefined;
      hand.pendingMove = false;
    }
    if (e && !fresh && !current) return cancel();
    const dragged = hand.dragged || !!hand.trim;
    const up = e?.type === 'pointerup';
    if (up && dragged && (!fresh || hand.tile) && !hand.trim && !moved(down, e)) return cancel();
    if (dragged) document.body.classList.add('carrying');
    const target = e ? document.elementFromPoint(e.clientX, e.clientY) : null;
    // A new piece can also go back to its own tile.
    const takers = hand.tile ? [bin, hand.tile] : [bin];
    if (dragged) {
      if (!between && !up) hand.trail[lastMove(hand.trail)].held = true;
      if (e) {
        for (const t of takers) t.classList.toggle('target', t.contains(target));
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
        fire().tend(fire().scene.hold(held, hit.u), true, fresh ? undefined : hit.log.grain);
      }
      const scene = fire().scene;
      const log = scene.logs.find(l => l.grain === hit.log.grain)!;
      const visible = inFrame(log, scene.halfWidth);
      // A turn can swing the far end out. Wait for the grip to move another
      // half radius toward the edge, so a small wobble never drops the piece.
      const room = tilt ? clearance(hand.last) : 0;
      if (tilt) tilt.room = Math.max(tilt.room, room);
      const turning = tilt && !up && room >= 0 && tilt.room - room < 0.5 * Math.min(log.ra, log.rb);
      // Reaching a tile can lift the wood out at the top. On the way back only a pointer outside the picture takes it away.
      hand.reaching = takers.some(t => t.classList.contains('target')) ||
        !!hand.reaching && visible < 0.5 && clearance(hand.last) >= 0;
      if (!turning && !hand.reaching && leaves(hand.visible, visible, hand.shown)) {
        if (fresh && !hand.tile) return cancel();
        fire().depart(scene.place(log)!, log.grain);
        return end();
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
        move(hit, hand.before);
        return end();
      }
      const { x, y } = project(hit.point);
      const d = x < (hit.log.a[0] + hit.log.b[0]) / 2 ? -0.014 : 0.014;
      next = hand.caught ? scene.place(hit.log) : scene.nudge(grain, hit.u, d);
      fire().tap(x, y);
    } else if (bin.contains(target)) {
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
    end();
  }

  canvas.addEventListener('pointerdown', e => {
    if (e.isPrimary) first = undefined;
    if (e.isPrimary && e.pointerType !== 'mouse' && document.body.classList.contains('tools')) first = { down: e, held: 0 };
    else begin(e);
  });
  canvas.addEventListener('click', e => {
    if (lifted?.placing && e.detail && enabled() && lifted.dropping === undefined) {
      aim = picture(e);
      showAim();
      return move();
    }
    if (!ash?.released) return;
    const { down } = ash;
    ash = undefined;
    if (e.detail !== 1 || (e.pointerId > 0 && e.pointerId !== down.pointerId) ||
        moved(down, e) || busy() || armed || !enabled()) return;
    const { x, y } = picture(down);
    fire().tap(x, y, 'ash');
  });
  for (const tile of stock) tile.addEventListener('pointerdown', down => {
    if (down.isPrimary && down.button === 0) pull = { down, tile };
  });
  // Only the click of the same press belongs to the drag.
  window.addEventListener('pointerdown', e => {
    if (e.isPrimary) pulled = false;
    // Two fingers mean to zoom. What the first one landed on must not be lost.
    else if (e.pointerType === 'touch') {
      if (armed === 'sweep' || armed === 'chop' || armed === 'firework' || isTool(armed)) first = undefined;
      if (waiting || stroke && !stroke.fired || toss && toss.id === undefined) letGo();
    }
  }, true);
  function scroll(e: WheelEvent) {
    if (e.ctrlKey || e.metaKey || e.altKey || !(e.deltaX || e.deltaY)) return;
    if (armed === 'firework' && !toss && e.target === canvas) {
      const by = (e.deltaY || e.deltaX) * (e.deltaMode ? PIXELS_PER_NOTCH / 3 : 1);
      // A new direction starts over, and a free wheel runs through them slowly enough to stop at one.
      reel.left = reel.left * by < 0 ? by : reel.left + by;
      if (Math.abs(reel.left) < WHEEL_NOTCH || e.timeStamp - reel.at < WHEEL_REST) return;
      cycle(Math.sign(reel.left));
      reel.left = 0;
      reel.at = e.timeStamp;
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
    adjust(hand, e.timeStamp / 1000, turn * scale, depth * scale);
  }
  // Sample both fingers together so translating the grip doesn't turn it.
  function twist(hand: Hand, pinch: ReturnType<typeof fingers>) {
    const { angle, span } = fingers(hand.last, pinch.other);
    if (angle === pinch.angle && span === pinch.span) return;
    const radius = Math.min(span, pinch.span);
    const turn = wrap(angle - pinch.angle);
    // At a crossing the slightest wobble can reverse the angle.
    if (radius < 24 || Math.abs(turn) > 0.9 * Math.PI) {
      pinch.span = span;
      pinch.angle = angle;
      return;
    }
    // Accumulate small corrections on each axis without locking the other one.
    const tilt = Math.abs(turn) * radius >= 3 ? turn / NOTCH : 0;
    const depth = Math.abs(span - pinch.span) >= 3 ? (span - pinch.span) * VIEW_HEIGHT / canvas.clientHeight / DEPTH_NOTCH : 0;
    if (tilt) pinch.angle = angle;
    if (depth) pinch.span = span;
    if (tilt || depth) adjust(hand, Math.max(hand.last.timeStamp, pinch.other.timeStamp) / 1000, tilt, depth);
  }
  function adjust(hand: Hand, now: number, turn: number, depth: number) {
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
    // Add up the reports of one step, because browsers split them differently.
    const rested = now - trim.wheel >= STILL;
    const batch = trim.pending ?? {
      rested,
      tilt: { goal: trim.tilt?.goal, ticks: 0 },
      // Wood that has not arrived after a rest is blocked. The next small report must not set it off.
      depth: { goal: rested ? undefined : trim.depth?.at, ticks: 0 },
    };
    const wheel = (axis: 'tilt' | 'depth', at: number, notch: number, ticks: number) => {
      // Only against a support does the wood lag behind the wheel.
      if (!pressed) return at + notch * ticks;
      const stroke = batch[axis], goal = stroke.goal ?? at;
      stroke.ticks += ticks;
      // One axis must not stop the other on its way.
      if (!stroke.ticks) return batch.rested ? at : goal;
      const sign = Math.sign(stroke.ticks), step = notch * Math.abs(stroke.ticks), left = sign * (goal - at);
      // Small reports build up to one notch. After a rest no more than that is left of a turn.
      return at + sign * Math.max(step, batch.rested ? 0 : left, Math.min(notch, left + step));
    };
    trim.wheel = now;
    trim.pending = pressed || moving(hand.trail, now) ? batch : undefined;
    if (turn || (pressed && trim.tilt)) {
      const angle = pitch(start, pose, origin && !trim.tilt ? steer : heading, trim.tilt);
      const tilt = trim.tilt ??= {
        start: angle, at: angle, goal: angle, sense: Math.cos(yaw(start)) < 0 ? -1 : 1, delta: 0, room: 0,
      };
      if (turn) tilt.room = clearance(hand.last);
      const ticks = -turn * tilt.sense;
      if (pressed) {
        tilt.at = angle;
        tilt.goal = wheel('tilt', angle, NOTCH, ticks);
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
        at: wheel('depth', (from.a[2] + from.b[2]) / 2, DEPTH_NOTCH, depth),
        back: Math.min(-0.18, from.a[2], from.b[2]),
        front: Math.max(0.19, from.a[2], from.b[2]),
      };
    }
    latest = hand.last;
  }
  window.addEventListener('wheel', scroll, { passive: false });
  // Prevent autoscroll only for a wheel press that started on wood.
  canvas.addEventListener('mousedown', e => {
    if ((armed || sweep?.button === 1) && e.button === 1) e.preventDefault();
  });
  function track(e: PointerEvent) {
    if (pull?.down.pointerId === e.pointerId) {
      const { down, tile } = pull;
      if (e.type === 'pointerup' || !(e.buttons & 1)) pull = undefined;
      else if (moved(down, e) && !tile.contains(document.elementFromPoint(e.clientX, e.clientY))) {
        pull = undefined;
        pulled = true;
        begin(down, tile);
      }
    }
    if (first?.down.pointerId === e.pointerId) {
      if (e.type === 'pointerup') first = undefined;
      else if (moved(first.down, e)) start();
    }
    if (breeze?.from.pointerId === e.pointerId && breeze.last?.type !== 'pointerup') {
      if ((e.type === 'pointermove' && e.buttons !== 1) || clearance(e) < 0) breeze = undefined;
      // A tap that calls the tiles can drift farther than the start of a wood drag.
      else if (breeze.last || moved(breeze.from, e, 2)) breeze.last = e;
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
    if (toss) {
      if (e.pointerId !== toss.down.pointerId) return;
      if (e.type === 'pointermove' && !(e.buttons & 1)) return cancel();
      const { id, tile, trail, down } = toss, coalesced = e.getCoalescedEvents?.();
      if (e.type === 'pointermove' || moved(toss.last, e)) for (const point of coalesced?.length ? coalesced : [e]) trail.push(sampled(point));
      while (trail.length > 2 && trail[1].t < e.timeStamp / 1000 - 0.25) trail.shift();
      toss.last = e;
      if (moved(down, e)) toss.wait = 0;
      if (e.type !== 'pointerup') return;
      const at = picture(e), target = document.elementFromPoint(e.clientX, e.clientY);
      // The rack it came from lets the pointer through meanwhile.
      const from = tile?.parentElement?.getBoundingClientRect();
      const back = from && e.clientX >= from.left && e.clientX <= from.right && e.clientY >= from.top && e.clientY <= from.bottom;
      // Back on the tiles, or out of the window, it was not meant for the fire.
      if (clearance(e) < 0 || bin.contains(target) || back) return letGo();
      trail.push(sampled(e));
      endToss();
      return land(at, moved(down, e) ? fling(trail) : undefined, id);
    }
    if (!mark.hidden && e.type === 'pointermove' && (armed !== 'chop' || e.target !== canvas)) mark.hidden = true;
    if (stroke) {
      if (e.pointerId !== stroke.down.pointerId) return;
      if (e.type === 'pointermove' && !(e.buttons & 1)) return cancel();
      if (armed === 'chop') {
        aim = picture(e);
        showAim();
        if (e.type === 'pointerup') {
          stopStroke();
          if (clearance(e) < 0) cancel();
          else {
            chop();
            if (e.pointerType !== 'mouse') mark.hidden = cut.hidden = true;
          }
        }
        return;
      }
      if (e.type === 'pointerup') {
        if (!stroke.fired && isTool(armed)) taps.push({ tool: armed, ...picture(e) });
        return stopStroke();
      }
      if (moved(stroke.down, e)) stroke.wait = 0;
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
      const up = e.type === 'pointerup';
      // Give a tap on a fading piece room to wobble before cutting into the wood behind it.
      if (moved(sweep, e, spentStart ? 2 : 1) || waiting && waiting.length > 1) {
        const path = [...waiting ?? [], ...e.getCoalescedEvents?.() ?? []];
        if (waiting && !up && e.timeStamp - sweep.timeStamp < LANDING) waiting = [...path, e];
        else {
          if (waiting) takeSpent?.();
          erase(picture(e), picture(sweep), waiting && spentStart ? path.slice(1) : path);
          spentStart = false;
          sweep = e;
          waiting = undefined;
        }
      } else if (up && waiting) {
        if (takeSpent) takeSpent();
        else erase(picture(sweep));
      }
      if (up) {
        if (armed === 'sweep') aim = picture(e);
        endSweep();
      }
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
      hand.dragged ||= moved(hand.down, e);
      latest = e;
      if (e.type === 'pointerup' && !hand.trim?.pending) sampleHand();
    } else if (e.type === 'pointermove' && e.pointerType === 'mouse') latest = e.target === canvas ? e : undefined;
  }
  window.addEventListener('pointermove', track);
  window.addEventListener('pointerup', track);
  for (const event of ['pointercancel', 'lostpointercapture'] as const) {
    window.addEventListener(event, e => {
      // Touch releases its implicit capture after pointerup, before click.
      if (breeze?.from.pointerId === e.pointerId && (breeze.last?.type !== 'pointerup' || event === 'pointercancel')) breeze = undefined;
      if (ash?.down.pointerId === e.pointerId && (!ash.released || event === 'pointercancel')) ash = undefined;
      if (event === 'pointercancel' && first?.down.pointerId === e.pointerId) first = undefined;
      if (event === 'pointercancel' && pull?.down.pointerId === e.pointerId) pull = undefined;
      if (hand?.pinch?.other.pointerId === e.pointerId) hand.pinch = undefined;
      if (sweep?.pointerId === e.pointerId ||
          toss?.down.pointerId === e.pointerId ||
          stroke?.down.pointerId === e.pointerId ||
          (hand?.down.pointerId === e.pointerId && hand.last.type !== 'pointerup')) letGo();
    });
  }
  window.addEventListener('blur', cancel);
  window.addEventListener('resize', cancel);
  document.addEventListener('visibilitychange', cancel);
  return { sample, between: () => sampleHand(true), stopSpraying, cancel, picture, select, key, leaveRemote, shortcut, addWood, drop, load, cycle,
    get busy() { return busy(); },
    /** The kind of firework the next press throws. */
    get charge() { return charge; }, set charge(next) { charge = next; },
    get lifting() { return !!lifted; },
    get armed() { return armed; }, get kind() { return kind; },
    /** Whether the last press took a piece along from its tile, so the click after it adds nothing. */
    get pulled() { return pulled; } };
}
