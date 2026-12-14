import { FLOOR, SLANT, VIEW_HEIGHT } from './camera';
import type { Fire } from './fire';
import { axes, bound } from './poses';
import { grip, type Hit, inFrame, leaves, type Log, type Scene, smooth, TILT } from './scene';

type Point = { x: number; y: number };
type Sample = Point & { t: number };
type Aim = { pitch: number; depth: number; back: number; front: number };

const STROKE = 0.05;
const STILL = 0.1;
const SLOWEST_THROW = 0.5;
const FASTEST_THROW = 3;
const PITCH_LIMIT = Math.asin(TILT);
const WHEEL_TAIL = 200;
const BACK = -0.18;
const FRONT = 0.19;

/** The hand's velocity as it lets go, in picture metres per second: zero below a throw. */
export function fling(trail: Sample[]): Point {
  const up = trail.at(-1)!;
  // A release often repeats the last position a moment later. Measure the stroke that got there.
  let end = trail.length - 1;
  while (end > 0 && trail[end - 1].x === up.x && trail[end - 1].y === up.y) end--;
  const t = trail[end].t - STROKE;
  let i = end;
  while (i > 0 && trail[i - 1].t > t) i--;
  const a = trail[Math.max(0, i - 1)], b = trail[i];
  const f = b.t > a.t ? Math.max(0, Math.min(1, (t - a.t) / (b.t - a.t))) : 0;
  // A fixed window ignores how events are batched. A pause before the release stills the stroke.
  const scale = (1 - smooth((up.t - trail[end].t) / STILL)) / STROKE;
  const x = (up.x - a.x - f * (b.x - a.x)) * scale, y = (up.y - a.y - f * (b.y - a.y)) * scale;
  const speed = Math.hypot(x, y);
  if (speed < SLOWEST_THROW) return { x: 0, y: 0 };
  const k = Math.min(1, FASTEST_THROW / speed);
  return { x: k * x, y: k * y };
}

function distance(a: Log, b: Log) {
  return Math.hypot(a.a[0] - b.a[0], a.a[1] - b.a[1], a.a[2] - b.a[2], a.b[0] - b.b[0], a.b[1] - b.b[1], a.b[2] - b.b[2]);
}

function project([x, y, z]: Log['a']): Point {
  return { x, y: y - SLANT * z };
}

function heldPoint({ log, point }: Hit, moved: Log, basis: Float64Array): Log['a'] {
  axes(basis, log);
  const local = (i: number) => (point[0] - log.a[0]) * basis[i] + (point[1] - log.a[1]) * basis[i + 1] + (point[2] - log.a[2]) * basis[i + 2];
  const along = local(0), side = local(3), up = local(6);
  axes(basis, moved);
  const at = (i: number) => moved.a[i] + along * basis[i] + side * basis[3 + i] + up * basis[6 + i];
  return [at(0), at(1), at(2)];
}

// Turn the picked patch of bark with the piece. Tracking just the point on
// the axis would let a cut end slip under the hand as the far end swings.
export function lift(hit: Hit, hand: Point, reach: number, swing: number, basis = new Float64Array(9), draw = 0, pinned?: Log, aim?: Aim): Log {
  const { log, point, u } = hit;
  const dx = hand.x - point[0], dy = hand.y - (point[1] - SLANT * point[2]);
  const { a, b } = log;
  const axis = (i: number) => a[i] + u * (b[i] - a[i]);
  const turn = draw ? -reach * Math.atan2(b[2] - a[2], b[0] - a[0]) : 0.42 * (2 * u - 1) * Math.tanh(4 * dx);
  const moved = grip(log, u, [axis(0) + dx, axis(1) + dy + swing, axis(2)], turn, aim?.pitch);
  const target = pinned ? heldPoint(hit, pinned, basis)[0] : hand.x;
  const [gripX, gripY, gripZ] = heldPoint(hit, moved, basis);
  const near = Math.max(moved.a[2], moved.b[2]), far = Math.min(moved.a[2], moved.b[2]);
  const front = draw < 0 ? -0.15 : FRONT + 0.08 * smooth((Math.max(dy, Math.abs(dx)) - 0.045) / 0.065);
  const z = aim ? Math.max(aim.back - far, Math.min(aim.front - near, aim.depth - gripZ)) :
    draw ? (a[2] + b[2]) / 2 * (1 - reach) + reach * front - (near + far) / 2 :
    reach * Math.max(BACK - far, Math.min(FRONT - near, 0.07 - (near + far) / 2));
  const x = target - gripX;
  const y = hand.y + SLANT * (gripZ + z) - gripY;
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

interface Hand {
  down: PointerEvent;
  last: PointerEvent;
  basis: Float64Array<ArrayBuffer>;
  proposal?: ReturnType<typeof carry>;
  before: Scene;
  hit: Hit;
  fresh: boolean;
  dragged: boolean;
  trail: Sample[];
  shown: number;
  at: Point;
  swing: number;
  draw: number;
  following?: boolean;
  adjustment?: Aim & { time: number; pending: boolean };
}

function moved(down: PointerEvent, e: PointerEvent) {
  return Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) >= (down.pointerType === 'touch' ? 8 : 4);
}

function carry(hand: Hand, at: Point, scene: Scene, preview = false) {
  // The unheld end trails a lift, then catches up on the fixed clock.
  let swing = Math.max(-0.028, Math.min(0.028, 0.68 * hand.swing + 0.4 * (at.y - hand.at.y)));
  if (Math.abs(swing) < 0.0003 || hand.fresh) swing = 0;
  const start = project(hand.hit.point);
  const reach = hand.fresh ? 1 : smooth(Math.hypot(at.x - start.x, at.y - start.y) / 0.12);
  const free = hand.fresh || scene.logs.at(-1)?.grain === hand.hit.log.grain;
  const draw = free ? 0 : hand.draw;
  const piece = draw ? scene.logs.find(l => l.grain === hand.hit.log.grain) : undefined;
  const pinned = piece && scene.draw(piece) ? piece : undefined;
  const shove = pinned ? at.x - hand.at.x : 0;
  const held = lift(hand.hit, at, reach, swing, hand.basis, draw, pinned, hand.adjustment);
  // In free air a draw needs just the endpoints. Close to the pile use real contacts.
  const low = Math.min(held.a[1], held.b[1]) - bound(held);
  const stride = free ? Math.max(0.018, 1.5 * Math.hypot(at.x - hand.at.x, at.y - hand.at.y)) : 0.018;
  const clear = preview && free && !hand.following && low > FLOOR && scene.logs.every(l =>
    l.grain === held.grain ? distance(l, held) < stride : Math.max(l.a[1], l.b[1]) + bound(l) < low);
  return { at, swing, held, stride, draw, shove, scene: clear ? undefined : scene.carry(held, stride, hand.before, shove) };
}

export function tending(canvas: HTMLCanvasElement, add: HTMLButtonElement, fire: () => Fire, enabled: () => boolean) {
  let hand: Hand | undefined;
  let latest: PointerEvent | undefined;
  let touchedWood = false;
  const sampled = (e: PointerEvent): Sample => ({ ...picture(e), t: e.timeStamp / 1000 });
  const picture = (e: MouseEvent): Point => ({
    x: (2 * e.clientX / canvas.clientWidth - 1) * fire().scene.halfWidth,
    y: (1 - e.clientY / canvas.clientHeight) * VIEW_HEIGHT,
  });
  const label = add.querySelector('span')!;
  const begin = (e: PointerEvent) => {
    if (hand || !e.isPrimary || e.button !== 0) return;
    const fresh = e.currentTarget === add;
    touchedWood = false;
    if (!enabled() && !fresh) return;
    const before = fire().scene;
    const at = picture(e);
    const log = fresh ? before.fresh() : undefined;
    const hit = fresh ? log && middle(log) : before.pick(at.x, at.y, fire().shown);
    if (!hit) return;
    touchedWood = true;
    latest = undefined;
    hand = { down: e, last: e, draw: fresh ? 0 : before.draw(hit.log), basis: new Float64Array(9), before, hit, fresh, dragged: false,
      trail: [sampled(e)], shown: inFrame(hit.log, before.halfWidth), at, swing: 0 };
    // The fixed step advances falling neighbours. Keep the cancellation pile untouched.
    const falling = !fresh && before.landing(hit.log.grain) !== hit.log;
    fire().tend(falling ? before.carry(hit.log, 0) : before.fit(before.width, before.height), true);
    (fresh ? add : canvas).setPointerCapture(e.pointerId);
  };

  const end = () => {
    if (!hand) return;
    const { down, fresh } = hand;
    hand = latest = undefined;
    const el = fresh ? add : canvas;
    if (el.hasPointerCapture(down.pointerId)) el.releasePointerCapture(down.pointerId);
    // Escape gives the pointer's Add button keyboard focus styling until it loses focus.
    if (fresh) add.blur();
    document.body.classList.remove('carrying');
    add.classList.remove('target');
    label.textContent = 'Add wood';
  };
  function cancel() {
    if (!hand) return;
    fire().tend(hand.before.resume(fire().scene, hand.hit.log.grain), false);
    end();
  }

  // A draw between ticks may show the proposal, but only the fixed clock accepts it.
  function preview(encoder: GPUCommandEncoder) {
    if (!hand?.dragged || (latest?.type !== 'pointermove' && !hand.adjustment?.pending) || hand.proposal) return;
    const proposal = hand.proposal = carry(hand, latest ? picture(latest) : hand.at, fire().scene, true);
    fire().preview(encoder, proposal.scene?.logs.find(l => l.grain === proposal.held.grain) ?? proposal.held);
  }

  function sample() {
    const e = latest;
    latest = undefined;
    if (!hand) {
      if (!e) return;
      const { x, y } = picture(e);
      canvas.classList.toggle('pick', enabled() && !!fire().scene.pick(x, y, fire().shown));
      return;
    }
    const { down, fresh, hit, dragged } = hand;
    const adjusted = hand.adjustment?.pending;
    if (!e && !hand.swing && !hand.following && !adjusted) return;
    const up = e?.type === 'pointerup';
    if (up && dragged && !hand.adjustment && !moved(down, e)) return cancel();
    if (dragged && !document.body.classList.contains('carrying')) {
      document.body.classList.add('carrying');
      label.textContent = fresh ? 'Cancel' : 'Remove';
    }
    const target = e ? document.elementFromPoint(e.clientX, e.clientY) : null;
    const at = e ? picture(e) : hand.at;
    if (dragged && (adjusted || !up || at.x !== hand.at.x || at.y !== hand.at.y)) {
      if (e) add.classList.toggle('target', add.contains(target));
      const next = hand.proposal ?? carry(hand, at, fire().scene);
      hand.proposal = undefined;
      if (hand.adjustment) hand.adjustment.pending = false;
      hand.swing = next.swing;
      hand.at = next.at;
      const before = fire().scene;
      const scene = next.scene ?? before.carry(next.held, next.stride, hand.before, next.shove);
      const log = scene.logs.find(l => l.grain === hit.log.grain)!;
      const prior = before.logs.find(l => l.grain === hit.log.grain);
      const freed = next.draw && scene.logs.at(-1) === log;
      hand.following = !!freed || (!fresh && !!prior && distance(log, prior) > 0.0002 && distance(log, next.held) > 0.0002);
      const { halfWidth } = scene;
      if (!add.classList.contains('target') && leaves(prior ? inFrame(prior, halfWidth) : hand.shown, inFrame(log, halfWidth), hand.shown)) {
        fire().depart(scene, hit.log.grain);
        return end();
      }
      fire().tend(scene, true, fresh ? undefined : hit.log.grain);
    }
    if (up && !target) return cancel();
    if (!up) return;
    const scene = fire().scene;
    const grain = hit.log.grain;
    let next: Scene | undefined;
    if (!dragged) {
      if (fresh) next = scene.add(hit.log);
      else {
        const d = hit.u < 0.5 ? -0.014 : 0.014;
        next = scene.nudge(grain, hit.u, d);
        if (next === scene) next = scene.nudge(grain, hit.u, -d);
        if (next === scene && hand.before.landing(grain) !== hit.log) {
          next = scene.place(scene.logs.find(l => l.grain === grain)!);
        }
        const { x, y } = project(hit.point);
        fire().tap(x, y);
      }
    } else if (add.contains(target)) {
      if (!fresh) next = scene.remove(grain, 'hand');
    } else if (target === canvas) {
      const log = scene.logs.find(l => l.grain === grain)!;
      // A piece pulled free of its load is still catching up with the hand. It drops where it is.
      const v = scene.logs.at(-1) === log && !(hand.draw && hand.following) ? fling(hand.trail) : { x: 0, y: 0 };
      next = v.x || v.y ? scene.toss(log, v.x, v.y, hit.u) : scene.place(log);
    }
    if (!next) return cancel();
    // A hand or a tap that moves wood from the fire starts its memory. New wood has none to keep.
    fire().tend(next, false, fresh ? undefined : grain);
    end();
  }

  canvas.addEventListener('pointerdown', begin);
  add.addEventListener('pointerdown', begin);
  canvas.addEventListener('wheel', e => {
    if (!hand || hand.down.pointerType !== 'mouse' || (hand.fresh && !hand.dragged) || !enabled() ||
        e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
    // A scroll burst can have follow-up events whose default action cannot be canceled.
    if (!e.cancelable && e.timeStamp - (hand.adjustment?.time ?? -Infinity) > WHEEL_TAIL) return;
    const mode = e.deltaMode;
    const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY);
    const delta = (horizontal ? e.deltaX : e.deltaY) * (mode === 1 ? 32 : mode === 2 ? 120 : 1);
    if (!delta || !Number.isFinite(delta)) return;
    const { hit, basis } = hand;
    const log = fire().scene.logs.find(l => l.grain === hit.log.grain) ?? hit.log;
    const [,, depth] = heldPoint(hit, log, basis);
    const pitch = Math.atan2(log.b[1] - log.a[1], Math.hypot(log.b[0] - log.a[0], log.b[2] - log.a[2]));
    // Drawing a wedged piece free can already put an end beyond the usual reach.
    const near = Math.max(log.a[2], log.b[2]), far = Math.min(log.a[2], log.b[2]);
    const aim = hand.adjustment ??= { pitch, depth, back: Math.min(far, BACK), front: Math.max(near, FRONT), time: e.timeStamp, pending: true };
    if (horizontal || e.shiftKey) {
      const next = (aim.pending ? aim.depth : depth) + 0.00012 * delta;
      aim.depth = Math.max(depth + aim.back - far, Math.min(depth + aim.front - near, next));
    } else {
      aim.pitch = Math.max(Math.min(-PITCH_LIMIT, pitch), Math.min(Math.max(PITCH_LIMIT, pitch), aim.pitch - 0.00052 * delta));
    }
    aim.time = e.timeStamp;
    aim.pending = true;
    hand.dragged = true;
    hand.proposal = undefined;
    if (e.cancelable) e.preventDefault();
  }, { passive: false });
  // A wheel press takes the piece straight out, as carrying it to Remove does.
  // Mousedown, because its default starts autoscroll and a chord still reaches it.
  canvas.addEventListener('mousedown', e => {
    if (hand || e.button !== 1 || e.buttons !== 4 || !enabled()) return;
    const scene = fire().scene, { x, y } = picture(e);
    const hit = scene.pick(x, y, fire().shown);
    if (!hit) return;
    e.preventDefault();
    fire().tend(scene.remove(hit.log.grain, 'hand'));
  });
  add.addEventListener('click', e => {
    if (e.detail || hand) return;
    const scene = fire().scene, log = scene.fresh();
    if (log) fire().tend(scene.add(log) ?? scene);
  });
  function track(e: PointerEvent) {
    if (hand) {
      if (hand.down.pointerId !== e.pointerId) return;
      if (e.type === 'pointermove' && hand.last.clientX === e.clientX && hand.last.clientY === e.clientY) return;
      hand.last = e;
      const { trail } = hand;
      trail.push(sampled(e));
      while (trail.length > 2 && trail[1].t < e.timeStamp / 1000 - 0.25) trail.shift();
      hand.dragged ||= moved(hand.down, e) && (!hand.fresh || !add.contains(document.elementFromPoint(e.clientX, e.clientY)));
      hand.proposal = undefined;
      latest = e;
      if (e.type === 'pointerup') sample();
    } else if (e.type === 'pointermove' && e.target === canvas && e.pointerType === 'mouse') latest = e;
  }
  window.addEventListener('pointermove', track);
  window.addEventListener('pointerup', track);
  for (const event of ['pointercancel', 'lostpointercapture'] as const) {
    window.addEventListener(event, e => { if (hand?.down.pointerId === e.pointerId) cancel(); });
  }
  window.addEventListener('blur', cancel);
  window.addEventListener('resize', cancel);
  document.addEventListener('visibilitychange', cancel);
  function invalidate() { if (hand) hand.proposal = undefined; }
  return { sample, preview, invalidate, cancel, picture, get busy() { return !!hand; }, get touchedWood() { return touchedWood; } };
}
