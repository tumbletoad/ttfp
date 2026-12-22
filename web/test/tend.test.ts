import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SLANT, VIEW_HEIGHT } from '../src/camera';
import type { Fire } from '../src/fire';
import { Life } from '../src/life';
import { Look } from '../src/look';
import { Clock } from '../src/pace';
import { axes } from '../src/poses';
import { Rng, seedOf } from '../src/rng';
import { grip, type Hit, inFrame, Scene, type Log } from '../src/scene';
import { BENT } from '../src/solid';
import { Letter } from '../src/letter';
import type { Chestnuts } from '../src/chestnuts';
import type { Marshmallow, Treat } from '../src/roast';
import { lift, tending } from '../src/tend';
import { chopAt } from '../src/wood';

function pile(seed = 17) {
  const rng = new Rng(seedOf(seed));
  new Life(rng);
  return new Scene(rng.next(), 1440, 900, 0.9);
}

const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} vs ${b}`);

function basis(log: Log) {
  const b = new Float64Array(9);
  axes(b, log);
  return b;
}

function patch(hit: Hit, held: Log) {
  const a = basis(hit.log), b = basis(held);
  const at = held.a.map((v, i) => hit.point.reduce((sum, p, j) =>
    sum + (p - hit.log.a[j]) * (a[j] * b[i] + a[j + 3] * b[i + 3] + a[j + 6] * b[i + 6]), v));
  return { x: at[0], y: at[1] - SLANT * at[2] };
}

test('the picked bark stays under the hand while either end swings', () => {
  const scene = pile();
  for (const [x, y] of [[-0.18, 0.235], [0.59, 0.27], [0.033, 0.244]]) {
    const hit = scene.pick(x, y)!;
    for (const [dx, dy] of [[0, 0], [0.01, 0.02], [-0.12, 0.26], [0.15, 0.21]]) {
      const hand = { x: x + dx, y: y + dy };
      const held = lift(hit, hand, false);
      if (!dy) for (const end of ['a', 'b'] as const) held[end].forEach((v, k) => close(v, hit.log[end][k]));
      const at = patch(hit, held);
      close(at.x, hand.x);
      close(at.y, hand.y);
    }
  }
});

test('lifting a support frees its load while keeping the original pile available to cancel', () => {
  const h = hearth(), before = h.fire.scene.pack(), load = h.fire.scene.landing(3)!;
  h.press(0.033, 0.244, 0, 1);
  h.send(h.window, 'pointermove', -0.1, 0.55, { buttons: 1 });
  for (let i = 0; i < 50; i++) h.step();
  const moved = h.fire.scene.logs.find(l => l.grain === 3)!;
  assert.ok(Math.hypot(...moved.a.map((v, i) => v - load.a[i])) > 0.01);
  h.hands.cancel();
  assert.deepEqual(h.fire.scene.pack(), before);
});

test('cancelling a drag restores a flight that landed in the space the hand vacated', () => {
  const h = hearth();
  const log = grip(h.fire.scene.fresh()!, 0.5, [0.033, 0.65, 0.032]);
  h.fire.scene = h.fire.scene.toss(log, 0, -1, 0.5)!;
  h.step();
  const before = h.fire.scene.logs.slice();
  h.press(0.033, 0.244, 0, 1);
  for (let i = 1; i <= 36; i++) {
    if (i <= 15) h.send(h.window, 'pointermove', 0.033 - 0.323 * i / 15, 0.244 + 0.296 * i / 15, { buttons: 1 });
    h.step();
  }
  assert.ok(h.fire.scene.logs.at(-1)!.a[1] < 0.3);
  h.hands.cancel();
  assert.deepEqual(h.fire.scene.logs, before);
  h.step();
  assert.ok(h.fire.scene.logs.at(-1)!.a[1] < before.at(-1)!.a[1]);
});

test('a short downward pull releases a support in place, even after a pause', () => {
  for (const dwell of [1, 30]) {
    const h = hearth(), hit = h.fire.scene.pick(-0.08, 0.122)!;
    const held = () => h.fire.scene.logs.find(l => l.grain === hit.log.grain)!;
    h.press(-0.08, 0.122, 0, 1);
    h.send(h.window, 'pointermove', -0.08, 0.117, { buttons: 1 });
    for (let i = 0; i < dwell; i++) h.step();
    const log = held();
    h.send(h.window, 'pointerup', -0.08, 0.117, { buttons: 0 });
    h.step();
    for (const end of ['a', 'b'] as const) {
      assert.ok(Math.abs(log[end][1] - hit.log[end][1]) < 0.01);
      assert.ok(Math.abs(held()[end][1] - log[end][1]) < 0.01);
    }
    for (let i = 0; i < 60; i++) h.step();
    assert.equal(h.fire.scene.advance(1 / 60), false);
  }
});

test('lifting a pinched end makes progress as its load tips off', () => {
  const h = hearth(), hit = h.fire.scene.pick(-0.08, 0.122)!;
  let log = hit.log;
  h.press(-0.08, 0.122, 0, 1);
  for (let i = 1; i <= 28; i++) {
    h.send(h.window, 'pointermove', -0.08, 0.122 + i * 0.01, { buttons: 1 });
    h.step();
    const prior = log;
    log = h.fire.scene.logs.find(l => l.grain === hit.log.grain)!;
    for (const end of ['a', 'b'] as const) assert.ok(Math.abs(log[end][1] - prior[end][1]) < 0.03);
  }
  assert.ok(log.b[1] > hit.log.b[1] + 0.15);
});

test('pulling a twig across a support and lifting it does not spin it through the fingers', () => {
  const h = hearth();
  h.fire.scene = pile(185);
  const wait = (n: number) => { while (n--) h.step(); };
  h.hands.select('twig');
  h.press(0.2, 0.47, 0, 1);
  wait(36);
  h.send(h.window, 'pointerup', 0.2, 0.47, { buttons: 0 });
  wait(90);
  const twig = () => h.fire.scene.logs.at(-1)!;
  const grain = twig().grain;
  assert.equal(h.fire.scene.pick(0.054, 0.275)!.log.grain, grain);
  assert.ok(h.fire.scene.touching(grain));
  h.press(0.054, 0.275, 0, 1);
  h.step();
  let last = basis(twig());
  for (let i = 1; i <= 100; i++) {
    if (i <= 23 || (i > 29 && i <= 52)) {
      const x = 54 - Math.round(180 * Math.min(i, 23) / 23);
      const y = 275 + Math.round(180 * Math.max(0, i - 29) / 23);
      h.send(h.window, 'pointermove', x / 1000, y / 1000, { buttons: 1 });
    }
    h.step();
    const now = basis(twig());
    const side = last[3] * now[3] + last[4] * now[4] + last[5] * now[5];
    assert.ok(side > Math.cos(Math.PI / 6), `turned over 30 degrees on tick ${i}`);
    last = now;
  }
  assert.ok(!h.fire.scene.touching(grain));
});

test('lowering a tilted split onto the pile lets it roll without a sudden spin', () => {
  const h = hearth();
  h.fire.scene = pile(7);
  const wait = (n: number) => { while (n--) h.step(); };
  h.hands.select('split');
  h.press(0, 0.565, 0, 1);
  wait(12);
  for (let i = 0; i < 12; i++) { h.scroll(-100); wait(3); }
  wait(24);
  const split = () => h.fire.scene.logs.at(-1)!;
  const first = basis(split());
  const side = (a: Float64Array, b: Float64Array) => a[3] * b[3] + a[4] * b[4] + a[5] * b[5];
  let last = first;
  for (let i = 1; i <= 15; i++) {
    h.send(h.window, 'pointermove', 0, Math.round(565 - 325 * i / 15) / 1000, { buttons: 1 });
    h.step();
    const now = basis(split());
    assert.ok(side(last, now) > Math.cos(Math.PI / 6), `turned over 30 degrees on tick ${i}`);
    last = now;
  }
  assert.ok(h.fire.scene.touching(split().grain));
  assert.ok(side(first, last) < Math.cos(Math.PI / 3));
});

test('lifting the end of a split piece under load does not catapult its far end', () => {
  const h = hearth(), { scene } = h.fire;
  h.fire.scene = scene.erode(scene.logs[1], 0.67);
  for (let i = 0; i < 120; i++) if (!h.fire.scene.advance(1 / 60)) break;
  const x = -0.264, y = 0.211, hit = h.fire.scene.pick(x, y)!;
  assert.ok(hit.u > 0.9);
  h.press(x, y, 0, 1);
  for (let i = 1; i <= 10; i++) {
    h.send(h.window, 'pointermove', x, y + i * 0.007, { buttons: 1 });
    h.step();
  }
  const lifted = h.fire.scene.logs.find(l => l.grain === hit.log.grain)!;
  assert.ok(lifted.b[1] > hit.log.b[1] + 0.03);
  assert.ok(lifted.b[1] > lifted.a[1]);
});

// Just enough of the page for the event handlers, which are what a user drives.
class Classes extends Set<string> {
  toggle(name: string, on: boolean) { if (on) this.add(name); else this.delete(name); }
  remove(name: string) { this.delete(name); }
  contains(name: string) { return this.has(name); }
}
class Element extends EventTarget {
  classList = new Classes();
  tabIndex = -1;
  matches(selector: string) { return selector === ':focus-visible'; }
  clientWidth = 1440;
  clientHeight = 900;
  captured = new Set<number>();
  setPointerCapture(id: number) { this.captured.add(id); }
  hasPointerCapture(id: number) { return this.captured.has(id); }
  releasePointerCapture(id: number) { this.captured.delete(id); }
  contains(other: unknown) { return other === this; }
  querySelector() { return { textContent: '' }; }
  blur() {}
}

function hearth(open = false) {
  const canvas = new Element(), add = new Element();
  const mark = { hidden: true, classList: new Classes(), style: { setProperty() {} } };
  const drawn: Record<string, string> = {};
  const cut = { hidden: true, style: { setProperty(name: string, value: string) { drawn[name] = value; } } };
  let under: Element | null = canvas;
  Object.assign(globalThis, {
    window: Object.assign(new EventTarget(), { setTimeout }),
    document: Object.assign(new EventTarget(), {
      body: { classList: new Classes() }, elementFromPoint: () => under, querySelector: (id: string) => id === '#cut' ? cut : mark,
    }),
  });
  const tended: { scene: Scene; holding: boolean; picked?: number }[] = [];
  let taps = 0;
  const fire = {
    scene: pile(),
    save() { return { scene: this.scene.save(), steps: tended.length }; },
    tending: { autoFeed: false },
    bed: { at: (_x: number, _z: number) => 1 },
    tend(scene: Scene, holding = false, picked?: number) { this.scene = scene; tended.push({ scene, holding, picked }); },
    ash: [] as [number, number][],
    tap(x: number, y: number, surface = 'wood') {
      if (surface === 'ash') this.ash.push([x, y]);
      else taps++;
    },
    breaths: [] as number[],
    blow(x: number) { this.breaths.push(x); },
    sweepSpent(_x: number, _y: number) { return false; },
    chops: [] as Hit[],
    chop(hit: Hit) { this.chops.push(hit); },
    strokes: [] as [string, number, number][],
    gusts: [] as number[][],
    stir(x: number, y: number, from: { x: number; y: number }) { this.gusts.push([from.x, from.y, x, y]); },
    spray(tool: string, x: number, y: number) { this.strokes.push([tool, x, y]); },
    treat: undefined as Treat | undefined,
    letter: undefined as Letter | undefined,
    post(text?: string, at = { x: 0, y: 0 }) { this.letter = text === undefined ? undefined : new Letter(at, [1, 1]); },
    departed: [] as number[],
    depart(scene: Scene, grain: number) { this.departed.push(grain); this.scene = scene.remove(grain, 'hand'); },
  };
  let full = 0;
  const look = new Look();
  const tastes: string[] = [];
  const hands = tending(canvas as unknown as HTMLCanvasElement, add as unknown as HTMLButtonElement,
    () => fire as unknown as Fire, () => !open, (_action, _kind, blocked) => { if (blocked) full++; }, taste => tastes.push(taste), look);
  const at = (x: number, y: number) => ({
    clientX: (x / fire.scene.halfWidth + 1) / 2 * canvas.clientWidth,
    clientY: (1 - y / VIEW_HEIGHT) * canvas.clientHeight,
  });
  let clock = 0;
  const send = (target: EventTarget, type: string, x: number, y: number, more: object, delay = 0) => {
    const e = Object.assign(new Event(type, { cancelable: true }), { pointerId: 1, isPrimary: true, pointerType: 'mouse', ...at(x, y), ...more });
    clock += delay;
    Object.defineProperty(e, 'timeStamp', { value: clock });
    target.dispatchEvent(e);
    return e;
  };
  // A browser sends the pointer event, then the compatible mouse event.
  const press = (x: number, y: number, button: number, buttons: number) => {
    const down = send(canvas, 'pointerdown', x, y, { button, buttons });
    return { down, mouse: send(canvas, 'mousedown', x, y, { button, buttons }) };
  };
  const wheel = (x: number, y: number, buttons = 4) => {
    const { mouse } = press(x, y, 1, buttons);
    if (mouse.defaultPrevented) send(window, 'pointerup', x, y, { button: 1, buttons: 0 });
    return mouse;
  };
  const grains = () => fire.scene.logs.map(l => l.grain);
  // One fixed step of the page's clock, as the fire runs it.
  const step = () => {
    clock += 1000 / 60;
    hands.sample();
    fire.treat?.step(1, 1 / 60);
    fire.scene.advance(1 / 60);
  };
  const over = (el: Element | null) => { under = el; };
  const scroll = (deltaY: number, deltaX = 0, more = {}) =>
    send(window, 'wheel', 0, 0, { deltaMode: 0, deltaX, deltaY, ...more });
  const key = (key: string, more = {}) => hands.key({ key, target: canvas, ...more } as unknown as KeyboardEvent);
  const up = (key: string) => send(window, 'keyup', 0, 0, { key });
  return { canvas, add, mark, cut, drawn, look, key, up, over, fire, tastes, hands, tended, taps: () => taps, full: () => full, send, press, wheel, scroll, grains, step, at, window: globalThis.window };
}

test('a hold or a drag on bare coals blows there until it lifts and leaves no scuff', () => {
  for (const pointerType of ['mouse', 'touch']) {
    const h = hearth();
    for (const log of h.fire.scene.logs) h.fire.scene = h.fire.scene.remove(log.grain, 'hand');
    const steps = (n: number) => { for (let i = 0; i < n; i++) h.step(); return h.fire.breaths.splice(0); };
    const press = () => h.send(h.canvas, 'pointerdown', -0.06, 0.151, { pointerType, button: 0, buttons: 1 });
    const move = (x: number, y = 0.151) => h.send(h.window, 'pointermove', x, y, { pointerType, buttons: 1 });
    const release = (x: number) => {
      h.send(h.window, 'pointerup', x, 0.151, { pointerType, buttons: 0 });
      h.send(h.canvas, 'click', x, 0.151, { pointerType, detail: 1 });
    };
    press();
    assert.equal(steps(8).length, 0);
    release(-0.06);
    assert.equal(h.fire.ash.length, 1);
    assert.equal(steps(60).length, 0);

    press();
    const held = steps(60);
    assert.ok(held.length > 30 && held.every(x => Math.abs(x + 0.06) < 1e-9));
    assert.ok(h.hands.touchedWood);
    move(0.2);
    assert.ok(steps(5).every(x => Math.abs(x - 0.2) < 1e-9));
    // Off the coals the breath waits. Back on them it goes on.
    move(0.2, 0.6);
    assert.equal(steps(5).length, 0);
    move(0.1);
    assert.equal(steps(5).length, 5);
    release(0.1);
    assert.equal(steps(60).length, 0);

    press();
    move(0.1);
    assert.equal(steps(5).length, 5);
    h.hands.cancel();
    assert.equal(steps(60).length, 0);
    release(0.1);
    assert.equal(h.fire.ash.length, 1);

    h.hands.select('chop');
    press();
    assert.equal(steps(60).length, 0);
  }
});

test('a finger or pen sweeps the air once per step, including a flick released between steps', () => {
  for (const pointerType of ['touch', 'pen']) {
    const h = hearth();
    const down = { pointerType, button: 0, buttons: 1 };
    h.send(h.canvas, 'pointerdown', -0.08, 0.6, down);
    h.send(h.window, 'pointermove', -0.05, 0.61, down);
    h.send(h.window, 'pointermove', 0.02, 0.62, down);
    h.step();
    h.step();
    assert.equal(h.fire.gusts.length, 1);
    h.send(h.window, 'pointerup', 0.08, 0.65, { ...down, buttons: 0 });
    h.send(h.window, 'lostpointercapture', 0.08, 0.65, { ...down, buttons: 0 });
    h.step();
    h.step();
    assert.equal(h.fire.gusts.length, 2);
    const expected = [-0.08, 0.6, 0.02, 0.62, 0.02, 0.62, 0.08, 0.65];
    h.fire.gusts.flat().forEach((value, i) => close(value, expected[i]));
    assert.equal(h.tended.length, 0);
  }
});

test('pen hover after a flick cannot erase or extend the stroke waiting for its first step', () => {
  const h = hearth(), pen = { pointerType: 'pen', button: 0, buttons: 0 };
  h.send(h.canvas, 'pointerdown', -0.08, 0.6, { ...pen, buttons: 1 });
  h.send(h.window, 'pointerup', 0.08, 0.65, pen);
  h.send(h.window, 'pointermove', 0.12, 0.7, pen);
  h.step();
  h.step();
  assert.equal(h.fire.gusts.length, 1);
  h.fire.gusts[0].forEach((value, i) => close(value, [-0.08, 0.6, 0.08, 0.65][i]));
});

test('a swipe that crosses the coals keeps the gesture it started with', () => {
  for (const pointerType of ['touch', 'pen']) {
    for (const coals of [true, false]) {
      const h = hearth(), down = { pointerType, button: 0, buttons: 1 };
      for (const log of h.fire.scene.logs) h.fire.scene = h.fire.scene.remove(log.grain, 'hand');
      h.send(h.canvas, 'pointerdown', 0, coals ? 0.151 : 0.6, down);
      h.send(h.window, 'pointermove', 0.11, 0.151, down);
      h.step();
      assert.equal(h.fire.breaths.length, Number(coals));
      h.send(h.window, 'pointermove', 0.12, 0.6, down);
      h.step();
      assert.equal(h.fire.breaths.length, Number(coals));
      assert.equal(h.fire.gusts.length, coals ? 0 : 2);
    }
  }
});

test('only the start of a swipe chooses between grabbing wood and stirring the air', () => {
  for (const grab of [true, false]) {
    const h = hearth(), down = { pointerType: 'touch', button: 0, buttons: 1 };
    assert.ok(h.fire.scene.pick(0, 0.24));
    h.send(h.canvas, 'pointerdown', 0, grab ? 0.24 : 0.6, down);
    h.send(h.window, 'pointermove', 0, grab ? 0.6 : 0.24, down);
    h.step();
    assert.equal(h.hands.busy, grab);
    assert.equal(h.fire.gusts.length, Number(!grab));
  }
});

test('a tap, cancelled swipe, second contact or tool leaves the air alone', () => {
  for (const mode of ['tap', 'cancel', 'second', 'spray', 'resize', 'lost']) {
    const h = hearth(), down = { pointerType: 'touch', button: 0, buttons: 1 };
    if (mode === 'spray') h.hands.select('water');
    h.send(h.canvas, 'pointerdown', 0, 0.6, down);
    h.send(h.window, 'pointermove', mode === 'tap' ? 0.003 : 0.08, 0.6, down);
    if (mode === 'tap') h.send(h.window, 'pointerup', 0.003, 0.6, { ...down, buttons: 0 });
    if (mode === 'cancel') h.send(h.window, 'pointercancel', 0.08, 0.6, down);
    if (mode === 'second') h.send(h.canvas, 'pointerdown', -0.08, 0.6, { ...down, isPrimary: false, pointerId: 2 });
    if (mode === 'resize') h.window.dispatchEvent(new Event('resize'));
    if (mode === 'lost') h.send(h.window, 'lostpointercapture', 0.08, 0.6, down);
    h.step();
    assert.equal(h.fire.gusts.length, 0, mode);
    assert.equal(h.fire.strokes.length, Number(mode === 'spray'));
  }
});

test('a bare bed takes one scuff on a completed tap without taking the pointer', () => {
  for (const pointerType of ['mouse', 'touch']) {
    const h = hearth();
    for (const log of h.fire.scene.logs) h.fire.scene = h.fire.scene.remove(log.grain, 'hand');
    const press = () => h.send(h.canvas, 'pointerdown', -0.06, 0.151, { pointerType, button: 0, buttons: 1 });
    const release = (x: number, detail = 1) => {
      h.send(h.window, 'pointerup', x, 0.151, { pointerType, buttons: 0 });
      h.send(h.canvas, 'click', x, 0.151, { pointerType, detail });
    };
    press();
    assert.ok(!h.hands.busy && !h.hands.touchedWood && !h.canvas.hasPointerCapture(1));
    assert.equal(h.fire.ash.length, 0);
    release(-0.06);
    press();
    release(-0.06, 2);
    press();
    release(0.06);
    press();
    h.send(h.window, 'pointermove', 0.06, 0.151, { pointerType, buttons: 1 });
    release(-0.06);
    press();
    h.send(h.window, 'pointermove', -0.06, 0.151, {
      pointerType, buttons: 1, getCoalescedEvents: () => [h.at(-0.048, 0.151), h.at(-0.06, 0.151)],
    });
    release(-0.06);
    press();
    h.hands.select();
    release(-0.06);
    press();
    h.hands.cancel();
    release(-0.06);
    assert.equal(h.fire.ash.length, 1);
    close(h.fire.ash[0][0], -0.06);
    close(h.fire.ash[0][1], 0.151);
    assert.equal(h.taps(), 0);
  }
});

test('a bed click needs a matching release and tolerates capture loss only after it', () => {
  for (const stop of ['normal', 'lost', 'cancel', 'missing', 'other', 'buttons']) {
    const h = hearth();
    for (const grain of h.grains()) h.fire.scene = h.fire.scene.remove(grain, 'hand');
    const pointer = { pointerType: stop === 'buttons' ? 'mouse' : 'touch', pointerId: 7, button: 0 };
    h.send(h.canvas, 'pointerdown', 0, 0.151, { ...pointer, buttons: 1 });
    if (stop === 'lost') h.send(h.window, 'lostpointercapture', 0, 0.151, { ...pointer, buttons: 1 });
    if (stop === 'buttons') h.send(h.window, 'pointermove', 0, 0.151, { ...pointer, buttons: 0 });
    if (stop === 'cancel') h.send(h.window, 'pointercancel', 0, 0.151, pointer);
    if (stop !== 'missing') h.send(h.window, 'pointerup', 0, 0.151, { ...pointer, buttons: 0 });
    if (stop === 'normal') h.send(h.window, 'lostpointercapture', 0, 0.151, { ...pointer, buttons: 0 });
    h.send(h.canvas, 'click', 0, 0.151, { ...pointer, pointerId: stop === 'other' ? 8 : 7, detail: 1 });
    assert.equal(h.fire.ash.length, stop === 'normal' ? 1 : 0, stop);
    assert.ok(!h.hands.busy && !h.taps());
  }
});

test('keyboard placement drops one piece at the crosshair and keeps Add instant', () => {
  for (const kind of ['log', 'split', 'twig'] as const) {
    const h = hearth(), count = h.grains().length;
    h.hands.select(kind, true);
    assert.ok(!h.mark.hidden);
    h.key('ArrowRight');
    for (let i = 0; i < 8; i++) h.key('ArrowUp', { shiftKey: true, repeat: i > 0 });
    h.key('Enter');
    h.key('Enter', { repeat: true });
    h.up('Enter');
    const log = h.fire.scene.logs.at(-1)!;
    assert.equal(h.grains().length, count + 1);
    assert.equal(log.kind ?? 'log', kind);
    close((log.a[0] + log.b[0]) / 2, VIEW_HEIGHT * 0.01);
    close((log.a[1] + log.b[1]) / 2 - SLANT * depth(log), 0.6);
    assert.ok(h.mark.hidden && !h.hands.busy && !h.hands.armed);
    h.hands.addWood();
    assert.equal(h.grains().length, count + 2);
    assert.equal(h.fire.scene.logs.at(-1)!.kind ?? 'log', kind);
  }
});

test('Keep placing leaves the aim ready, one undo per press, until the last single drop', () => {
  const h = hearth(), count = h.grains().length;
  h.hands.select('split', true, true);
  for (let i = 0; i < 3; i++) {
    h.key('ArrowRight', { shiftKey: true });
    h.key('Enter');
    h.key('Enter', { repeat: true });
    h.up('Enter');
    const piece = h.fire.scene.logs.at(-1)!;
    assert.equal(piece.kind, 'split');
    close((piece.a[0] + piece.b[0]) / 2, VIEW_HEIGHT * 0.05 * (i + 1));
    assert.equal(h.hands.previous?.scene.logs.length, count + i);
    assert.ok(h.hands.repeating && !h.mark.hidden);
  }
  h.hands.select('split', true);
  h.key(' ');
  assert.equal(h.grains().length, count + 4);
  assert.equal(h.hands.undos, 4);
  assert.ok(!h.hands.armed && !h.hands.repeating && h.mark.hidden);
});

test('Undo and Redo keep the next piece ready for a correction with the same aim', () => {
  for (const keyboard of [true, false]) {
    const h = hearth(), first = h.fire.scene;
    h.hands.select('split', keyboard, true);
    if (keyboard) {
      h.key('ArrowRight', { shiftKey: true });
      h.key('Enter');
    } else {
      h.press(0.1, 0.6, 0, 1);
      h.send(h.window, 'pointerup', 0.1, 0.6, { button: 0, buttons: 0 });
      h.step();
    }
    const placed = h.fire.scene;
    for (const redo of [false, true, false]) {
      h.hands.reverse(() => {
        h.hands.cancel();
        h.fire.scene = redo ? placed : first;
      }, redo);
      assert.equal(h.hands.armed, 'split');
      assert.ok(h.hands.repeating);
      assert.equal(h.mark.hidden, !keyboard);
    }
    h.key('ArrowRight', { shiftKey: true });
    h.key('Enter');
    assert.equal(h.hands.redos, 0);
    const piece = h.fire.scene.logs.at(-1)!;
    assert.equal(piece.kind, 'split');
    if (keyboard) close((piece.a[0] + piece.b[0]) / 2, VIEW_HEIGHT * 0.1);
  }
});

test('quick taps place separate pieces and cancelling the next ends the series', () => {
  for (const pointerType of ['touch', 'mouse']) {
    const h = hearth(), count = h.grains().length;
    h.hands.select('twig', false, true);
    const down = (x: number) => h.send(h.canvas, 'pointerdown', x, 0.5, { button: 0, buttons: 1, pointerType });
    for (const x of [-0.16, 0, 0.16]) {
      down(x);
      h.send(h.window, 'pointerup', x, 0.5, { button: 0, buttons: 0, pointerType });
    }
    h.step();
    assert.equal(h.hands.armed, 'twig');
    assert.deepEqual(h.fire.scene.logs.slice(count).map(l => l.kind), ['twig', 'twig', 'twig']);
    const before = h.grains();
    down(0.3);
    h.send(h.window, 'pointercancel', 0.3, 0.5, { pointerType });
    assert.deepEqual(h.grains(), before);
    assert.equal(h.hands.undos, 3);
    assert.ok(!h.hands.busy && !h.hands.armed && !h.hands.repeating);
  }
});

test('keyboard placement accepts each kind of wood at all four corners', () => {
  for (const kind of ['log', 'split', 'twig'] as const) {
    for (const x of ['ArrowLeft', 'ArrowRight']) for (const y of ['ArrowDown', 'ArrowUp']) {
      const h = hearth(), count = h.grains().length;
      h.hands.select(kind, true);
      for (let i = 0; i < 20; i++) {
        h.key(x, { shiftKey: true });
        h.key(y, { shiftKey: true });
      }
      h.key('Enter');
      h.up('Enter');
      assert.equal(h.full(), 0);
      assert.equal(h.grains().length, count + 1);
      const log = h.fire.scene.logs.at(-1)!;
      assert.equal(log.kind ?? 'log', kind);
      const edge = (x === 'ArrowLeft' ? -1 : 1) * h.fire.scene.halfWidth;
      assert.ok(log.a[0] < edge && log.b[0] > edge);
      assert.equal((log.a[1] + log.b[1]) / 2 > VIEW_HEIGHT / 2, y === 'ArrowUp');
    }
  }
});

test('Undo returns to the start of a whole sweep, including a stroke from an empty spot', () => {
  for (const x of [-0.62, 0]) {
    const h = hearth();
    assert.equal(!!h.fire.scene.pick(x, 0.24), x === 0);
    const before = structuredClone(h.fire.scene.save());
    const down = { pointerType: 'touch', button: 0, buttons: 1 };
    h.hands.select('sweep');
    h.send(h.canvas, 'pointerdown', x, 0.24, down);
    for (const left of [0.1, 0.2, 0.35]) {
      h.send(h.window, 'pointermove', left, 0.24, down);
      h.step();
    }
    h.send(h.window, 'pointerup', 0.35, 0.24, { ...down, buttons: 0 });
    assert.ok(h.grains().length <= before.logs.length - 2);
    assert.deepEqual(h.hands.previous?.scene, before);
    h.hands.clearUndo();
    assert.equal(h.hands.previous, undefined);
  }
});

test('only a completed wood change adds an undo', () => {
  const h = hearth();
  assert.equal(h.hands.previous, undefined);
  const first = structuredClone(h.fire.scene.save());
  h.hands.addWood();
  assert.deepEqual(h.hands.previous?.scene, first);
  h.press(0, 0.24, 0, 1);
  h.send(h.window, 'pointermove', 0.07, 0.5, { buttons: 1 });
  h.step();
  h.hands.cancel();
  assert.deepEqual(h.hands.previous?.scene, first);
  assert.equal(h.hands.undos, 1);
  const added = structuredClone(h.fire.scene.save());
  h.hands.select('sweep', true);
  h.key('Enter');
  for (let i = 0; i < 36; i++) h.key('ArrowRight');
  h.up('Enter');
  assert.ok(h.grains().length <= added.logs.length - 2);
  assert.deepEqual(h.hands.previous?.scene, added);
});

test('Redo returns to the moment of Undo until another change takes its place', () => {
  const h = hearth(), first = h.fire.scene;
  h.hands.addWood();
  for (let i = 0; i < 20; i++) h.step();
  const added = h.fire.scene, beforeUndo = structuredClone(added.save());
  h.hands.reverse(saved => {
    assert.deepEqual(saved.scene, first.save());
    h.fire.scene = first;
  });
  assert.equal(h.hands.redos, 1);
  h.press(0, 0.24, 0, 1);
  h.hands.reverse(() => assert.fail('redo during a grip'), true);
  h.hands.cancel();
  assert.equal(h.hands.redos, 1);
  h.hands.reverse(saved => {
    assert.deepEqual(saved.scene, beforeUndo);
    h.fire.scene = added;
  }, true);
  assert.equal(h.hands.redos, 0);
  h.hands.reverse(() => { h.fire.scene = first; });
  assert.equal(h.hands.redos, 1);
  h.hands.addWood();
  assert.equal(h.hands.redos, 0);
  assert.deepEqual(h.hands.previous?.scene, first.save());
});

test('twelve wood changes can be retraced both ways, until a new branch or a new fire', () => {
  const h = hearth(), piles = [h.fire.scene];
  for (let i = 0; i < 14; i++) {
    h.hands.addWood();
    piles.push(h.fire.scene);
  }
  const go = (i: number, redo = false) => {
    h.hands.reverse(saved => {
      assert.deepEqual(saved.scene, piles[i].save());
      h.fire.scene = piles[i];
    }, redo);
    assert.equal(h.fire.scene, piles[i]);
  };
  for (let i = 13; i >= 2; i--) go(i);
  h.hands.reverse(() => assert.fail('more than twelve changes retained'));
  assert.equal(h.hands.redos, 12);
  for (let i = 3; i <= 14; i++) go(i, true);
  h.hands.reverse(() => assert.fail('beyond the latest pile'), true);
  go(13);
  go(12);
  h.hands.addWood();
  assert.equal(h.hands.undos, 11);
  assert.equal(h.hands.redos, 0);
  go(12);
  go(11);
  h.hands.clearUndo();
  assert.equal(h.hands.undos + h.hands.redos, 0);
});

test('a later chop follows a drag in Undo, even if the wood was still moving', () => {
  const h = hearth();
  const before = structuredClone(h.fire.scene.save());
  h.press(0, 0.24, 0, 1);
  h.send(h.window, 'pointermove', 0.1, 0.4, { buttons: 1 });
  h.step();
  h.send(h.window, 'pointerup', 0.1, 0.4, { buttons: 0 });
  assert.deepEqual(h.hands.previous?.scene, before);
  h.hands.select('chop', true);
  const moved = structuredClone(h.fire.scene.save());
  h.key('Enter');
  assert.equal(h.fire.chops.length, 1);
  assert.deepEqual(h.hands.previous?.scene, moved);
});

test('holding Enter on Add lays one piece per press', () => {
  const h = hearth(), count = h.grains().length;
  h.hands.select('twig', true);
  const enter = (repeat: boolean) => {
    const e = h.send(h.add, 'keydown', 0, 0, { key: 'Enter', repeat });
    if (!e.defaultPrevented) h.send(h.add, 'click', 0, 0, { detail: 0 });
  };
  enter(false);
  enter(true);
  enter(true);
  h.up('Enter');
  assert.equal(h.grains().length, count + 1);
  enter(false);
  h.up('Enter');
  assert.equal(h.grains().length, count + 2);
  assert.equal(h.fire.scene.logs.at(-1)!.kind, 'twig');
});

test('chopping waits for release, cancels cleanly and takes only the front piece at the final aim', () => {
  const h = hearth();
  const hit = h.fire.scene.pick(0, 0.24)!;
  for (const end of ['pointercancel', 'pointerup']) {
    h.hands.select('chop');
    h.send(h.canvas, 'pointerdown', 0.2, 0.7, { pointerType: 'touch', button: 0, buttons: 1 });
    h.send(h.window, 'pointermove', 0, 0.24, { pointerType: 'touch', buttons: 1 });
    h.hands.sample();
    assert.equal(h.fire.chops.length, 0);
    assert.ok(!h.mark.hidden && !h.cut.hidden);
    h.send(h.window, end, 0, 0.24, { pointerType: 'touch', buttons: 0 });
    assert.ok(!h.hands.busy && !h.hands.armed && h.cut.hidden);
  }
  assert.equal(h.fire.chops.length, 1);
  assert.equal(h.fire.chops[0].log.grain, hit.log.grain);
  assert.equal(h.fire.strokes.length, 0);
  assert.equal(h.tended.length, 0);
});

test('a keyboard chop takes one blow and leaves the selected wood unchanged', () => {
  const h = hearth();
  h.hands.select('twig');
  h.hands.select('chop', true);
  h.key('Enter');
  h.key('Enter', { repeat: true });
  h.up('Enter');
  assert.equal(h.fire.chops.length, 1);
  assert.ok(!h.hands.armed && h.mark.hidden);
  h.hands.addWood();
  assert.equal(h.fire.scene.logs.at(-1)!.kind, 'twig');
});

test('a keyboard sweep takes only the visible piece per press and follows the arrows until release', () => {
  const h = hearth();
  h.hands.select('sweep', true);
  const hit = h.fire.scene.pick(0, 0.24)!;
  const count = h.grains().length;
  h.key(' ');
  h.key(' ', { repeat: true });
  assert.ok(!h.grains().includes(hit.log.grain));
  assert.equal(h.grains().length, count - 1);
  for (let i = 0; i < 15; i++) h.key('ArrowLeft', { shiftKey: true });
  assert.ok(h.grains().length < count - 1);
  h.up(' ');
  assert.ok(h.mark.hidden && !h.hands.armed && !h.hands.busy);
});

test('a remote Sweep tap offers another aim and a second OK safely returns to Add', () => {
  const h = hearth(), count = h.grains().length;
  let focus = 'fire';
  const exit = { focus() { focus = 'exit'; } } as HTMLElement;
  Object.assign(h.add, { focus() { focus = 'add'; } });
  const ok = (target: unknown) => h.hands.key({ key: 'Enter', target } as KeyboardEvent, exit);
  h.hands.select('sweep', true);
  ok(h.canvas);
  h.up('Enter');
  assert.equal(focus, 'exit');
  assert.equal(h.hands.armed, 'sweep');
  assert.ok(!h.hands.busy);
  assert.ok(ok(exit));
  assert.equal(focus, 'add');
  assert.ok(!h.hands.armed);
  assert.equal(h.grains().length, count - 1);
});

test('switching from a remote Sweep tap to the mouse keeps the next piece', () => {
  const h = hearth();
  h.hands.select('sweep', true);
  h.hands.key({ key: 'Enter', target: h.canvas } as unknown as KeyboardEvent, { focus() {} } as HTMLElement);
  h.up('Enter');
  const left = h.grains();
  assert.ok(h.fire.scene.pick(-0.08, 0.122));
  h.press(-0.08, 0.122, 0, 1);
  assert.deepEqual(h.grains(), left);
  assert.ok(!h.hands.armed);
});

test('repeating OK or sweeping with arrows ends a remote sweep on release', () => {
  for (const key of ['Enter', 'ArrowRight']) {
    const h = hearth();
    const exit = { focus() { assert.fail('held sweep offered another tap'); } } as HTMLElement;
    h.hands.select('sweep', true);
    h.hands.key({ key: 'Enter', target: h.canvas } as unknown as KeyboardEvent, exit);
    h.key(key, { repeat: key === 'Enter' });
    h.up('Enter');
    assert.ok(!h.hands.armed && !h.hands.busy);
  }
});

test('Move starts on visible wood and hiding the tab returns the log to its old place', () => {
  const h = hearth();
  h.hands.select('water', true);
  for (let i = 0; i < 13; i++) h.key('ArrowUp', { shiftKey: true });
  h.hands.select('move', true);
  assert.ok(h.mark.classList.contains('ready'));
  const before = h.fire.scene.pack();
  h.key('Enter');
  assert.ok(h.hands.lifting && !h.mark.classList.contains('ready'));
  for (let i = 0; i < 12; i++) h.step();
  document.dispatchEvent(new Event('visibilitychange'));
  assert.ok(!h.hands.busy && !h.hands.armed);
  assert.deepEqual(h.fire.scene.pack(), before);
});

test('Move lifts the same log, follows the arrow keys and puts it down on a second press', () => {
  const h = hearth();
  const before = structuredClone(h.fire.scene.save());
  const { log } = h.fire.scene.pick(0, 0.24)!;
  const x = (log.a[0] + log.b[0]) / 2;
  h.hands.select('move', true);
  h.key('Enter');
  h.key('Enter', { repeat: true });
  h.up('Enter');
  for (let i = 0; i < 10; i++) h.step();
  assert.ok(h.hands.lifting && h.hands.busy);
  for (let i = 0; i < 5; i++) h.key('ArrowRight', { shiftKey: true });
  h.key(' ');
  for (let i = 0; i < 50; i++) h.step();
  assert.ok(!h.hands.lifting && !h.hands.busy && !h.hands.armed);
  const moved = h.fire.scene.logs.find(l => l.grain === log.grain)!;
  assert.ok((moved.a[0] + moved.b[0]) / 2 > x + 0.15);
  assert.equal(h.tended.at(-1)?.holding, false);
  assert.equal(h.taps(), 0);
  assert.deepEqual(h.hands.previous?.scene, before);
});

test('Move keeps the turn and depth when aiming again and waits for both before letting go', () => {
  for (const sign of [-1, 1]) {
    const h = hearth();
    const before = structuredClone(h.fire.scene.save());
    const { log } = h.fire.scene.pick(0, 0.24)!;
    const piece = () => h.fire.scene.logs.find(l => l.grain === log.grain)!;
    const height = ({ a, b }: Log) => (a[1] + b[1] - SLANT * (a[2] + b[2])) / 2;
    h.hands.select('move', true);
    assert.ok(!h.key('['));
    h.key('Enter');
    for (let i = 0; i < 5; i++) h.key('ArrowUp', { shiftKey: true });
    for (let i = 0; i < 20; i++) h.step();
    const start = height(piece());
    for (let i = 0; i < 3; i++) {
      assert.ok(h.key(sign > 0 ? '[' : ']'));
      assert.ok(h.key(sign > 0 ? '+' : '-'));
    }
    h.key('ArrowLeft');
    h.key('Enter');
    assert.ok(!h.hands.nudge('-'));
    for (let i = 0; i < 45 && h.hands.lifting; i++) h.step();
    assert.ok(!h.hands.busy);
    const { a, b } = piece();
    assert.ok(sign * (b[1] - a[1]) > Math.abs(b[0] - a[0]) * 0.35);
    assert.ok(sign * ((a[2] + b[2]) / 2 - 0.015) > 0.055);
    assert.ok(Math.abs(height(piece()) - start) < 0.012);
    assert.deepEqual(h.hands.previous?.scene, before);
  }
});

test('Move can reverse from the lip in one tap and cancel a turn through vertical', () => {
  const h = hearth();
  const before = h.fire.scene.pack();
  const { log } = h.fire.scene.pick(0, 0.24)!;
  const piece = () => h.fire.scene.logs.find(l => l.grain === log.grain)!;
  h.hands.select('move', true);
  h.key('Enter');
  for (let i = 0; i < 5; i++) h.key('ArrowUp', { shiftKey: true });
  for (let i = 0; i < 12; i++) h.hands.nudge(']');
  for (let i = 0; i < 15; i++) h.hands.nudge('=');
  for (let i = 0; i < 35; i++) h.step();
  assert.ok(piece().a[0] > piece().b[0]);
  const near = piece().a[2];
  h.hands.nudge('-');
  for (let i = 0; i < 10; i++) h.step();
  assert.ok(piece().a[2] < near - 0.015);
  h.hands.cancel();
  assert.ok(!h.hands.lifting && !h.hands.previous);
  assert.deepEqual(h.fire.scene.pack(), before);
});

test('a drag with Move selected still carries the original log and never lifts the one at release', () => {
  for (const pointerType of ['mouse', 'touch']) {
    function drag(armed: boolean) {
      const h = hearth();
      const source = h.fire.scene.pick(0, 0.24)!.log;
      assert.notEqual(h.fire.scene.pick(0.32, 0.24)!.log.grain, source.grain);
      if (armed) h.hands.select('move');
      const down = { pointerType, button: 0, buttons: 1 };
      h.send(h.canvas, 'pointerdown', 0, 0.24, down);
      for (let i = 1; i <= 25; i++) {
        h.send(h.window, 'pointermove', 0.32 * i / 25, 0.24 + 0.27 * Math.sin(Math.PI * i / 25), down);
        h.step();
      }
      for (let i = 0; i < 10; i++) h.step();
      h.send(h.window, 'pointerup', 0.32, 0.24, { ...down, buttons: 0 });
      h.send(h.canvas, 'click', 0.32, 0.24, { pointerType, detail: 1 });
      assert.ok(!h.hands.busy && !h.hands.armed);
      assert.equal(h.tended.at(-1)?.picked, source.grain);
      return h.fire.scene.pack();
    }
    assert.deepEqual(drag(true), drag(false));
  }
});

test('Move takes two separate taps, and cancellation can still restore a piece in transit', () => {
  for (const cancel of [true, false]) {
    const h = hearth(), { log } = h.fire.scene.pick(0, 0.24)!;
    const before = structuredClone(h.fire.scene.save());
    const tap = (x: number, y: number) => {
      h.send(h.canvas, 'pointerdown', x, y, { pointerType: 'touch', button: 0, buttons: 1 });
      h.send(h.window, 'pointerup', x, y, { pointerType: 'touch', button: 0, buttons: 0 });
      h.send(h.canvas, 'click', x, y, { pointerType: 'touch', detail: 1 });
    };
    h.hands.select('move');
    tap(0, 0.74);
    assert.ok(!h.hands.busy && h.hands.armed);
    tap(0, 0.24);
    assert.ok(h.hands.lifting);
    tap(-0.4, 0.6);
    h.step();
    assert.ok(h.hands.busy);
    if (cancel) h.hands.cancel();
    else for (let i = 0; i < 50; i++) h.step();
    assert.ok(!h.hands.armed && !h.hands.busy);
    const moved = h.fire.scene.logs.find(l => l.grain === log.grain)!;
    if (cancel) assert.deepEqual(moved.a, log.a);
    else assert.ok((moved.a[0] + moved.b[0]) / 2 < -0.3);
    assert.deepEqual(h.hands.previous?.scene, cancel ? undefined : before);
  }
});

test('Tab can return to an armed hearth and restore its aim', () => {
  const h = hearth();
  h.hands.select('water', true);
  h.send(h.canvas, 'blur', 0, 0, {});
  assert.ok(h.mark.hidden);
  assert.equal(h.canvas.tabIndex, 0);
  h.send(h.canvas, 'focus', 0, 0, {});
  assert.ok(!h.mark.hidden);
  h.hands.cancel();
  assert.equal(h.canvas.tabIndex, -1);
});

test('only focused hearth keys spray, once per tick or once for a short tap', () => {
  const h = hearth();
  assert.ok(!h.key('ArrowLeft'));
  h.hands.select('water');
  assert.ok(h.mark.hidden);
  assert.ok(!h.key('Enter', { target: h.add }) && !h.key('Tab'));
  h.key('Enter', { repeat: true });
  h.up('Enter');
  h.step();
  assert.equal(h.fire.strokes.length, 0);
  h.key('ArrowRight');
  h.key(' ');
  h.up(' ');
  h.hands.select('torch', true);
  h.key('Enter');
  h.step();
  h.step();
  h.key('Enter', { repeat: true });
  h.hands.between();
  h.up(' ');
  h.key('ArrowLeft');
  h.step();
  h.up('Enter');
  h.step();
  assert.deepEqual(h.fire.strokes.map(s => s[0]), ['water', 'torch', 'torch']);
  close(h.fire.strokes[0][1], h.fire.strokes[1][1]);
  close(h.fire.strokes[2][1], 0);
  assert.ok(!h.mark.hidden && !h.hands.busy);
  h.send(h.window, 'pointermove', 0, 0, {});
  assert.ok(h.mark.hidden);
  const blocked = hearth(true);
  blocked.hands.select('fuel');
  assert.ok(!blocked.key('ArrowUp') && !blocked.key('Enter'));
});

test('losing a key release cannot leave a tool running or replay a tap', () => {
  for (const stop of ['cancel', 'tab', 'blur', 'resize', 'visibilitychange', 'timeout']) {
    const h = hearth();
    let expire!: () => void;
    Object.assign(h.window, { setTimeout(fn: () => void) { expire = fn; } });
    h.hands.select('fuel', true);
    h.key(' ');
    if (stop === 'cancel') h.hands.cancel();
    else if (stop === 'timeout') expire();
    else if (stop === 'tab') h.send(h.canvas, 'blur', 0, 0, {});
    else h.send(stop === 'visibilitychange' ? document : h.window, stop, 0, 0, {});
    h.key(' ', { repeat: true });
    h.up(' ');
    h.step();
    assert.ok(!h.hands.busy);
    assert.equal(h.hands.armed, stop === 'timeout' ? 'fuel' : undefined);
    assert.equal(h.mark.hidden, stop !== 'timeout');
    assert.equal(h.fire.strokes.length, 0);
  }
});

const depth = (l: Log) => (l.b[2] + l.a[2]) / 2;
const rise = (l: Log) => l.b[1] - l.a[1];

function phone(...rows: number[]) {
  const h = hearth();
  h.canvas.clientWidth = 844;
  h.canvas.clientHeight = 390;
  let scene = h.fire.scene.fit(3 * h.canvas.clientWidth, 3 * h.canvas.clientHeight);
  const y = (row: number) => 0.55 + row * VIEW_HEIGHT / h.canvas.clientHeight;
  // Measure the reach from a straight edge, without the bow of fresh twigs.
  for (const row of rows) {
    const twig = scene.fresh('hand', 'twig')!;
    scene = scene.place({ ...twig, cuts: twig.cuts & ~BENT, ra: 0.01, rb: 0.01, a: [-0.1, y(row), 0], b: [0.1, y(row), 0] })!;
  }
  h.fire.scene = scene;
  const down = (row: number, pointerType = 'touch') =>
    h.send(h.canvas, 'pointerdown', 0, y(row), { pointerType, button: 0, buttons: 1 });
  return { ...h, y, down };
}

test('only a finger can grab a twig a few CSS pixels outside its visible edge', () => {
  const h = phone(0), before = h.fire.scene.pack(), twig = h.fire.scene.logs.at(-1)!;
  assert.equal(h.fire.scene.pick(0, h.y(10)), undefined);
  for (const pointer of ['mouse', 'pen']) h.down(10, pointer);
  h.down(14);
  assert.equal(h.tended.length, 0);
  h.down(10);
  assert.ok(h.canvas.captured.has(1));
  h.send(h.window, 'pointermove', 0, h.y(40), { pointerType: 'touch', buttons: 1 });
  h.step();
  assert.equal(h.tended.at(-1)?.picked, twig.grain);
  h.send(h.window, 'pointercancel', 0, h.y(40), { pointerType: 'touch', buttons: 0 });
  assert.ok(!h.hands.busy && !h.canvas.captured.size);
  assert.deepEqual(h.fire.scene.pack(), before);
});

test('a finger leaves a gap alone and always takes a direct hit, even beside another twig', () => {
  const h = phone(0, 14), twig = h.fire.scene.logs.at(-2)!;
  h.down(7);
  assert.ok(!h.hands.busy && !h.tended.length);
  assert.equal(h.fire.scene.pick(0, h.y(3))?.log.grain, twig.grain);
  h.down(3);
  h.send(h.window, 'pointerup', 0, h.y(3), { pointerType: 'touch', buttons: 0 });
  assert.equal(h.tended.at(-1)?.picked, twig.grain);
  assert.equal(h.taps(), 1);
});

test('a finger reaches the displayed twig between steps but a sweep must actually cross it', () => {
  const h = phone(0), twig = h.fire.scene.logs.at(-1)!;
  Object.assign(h.fire, { shown: new Map([[twig.grain, grip(twig, 0.5, [0, h.y(30), 0], 0)]]) });
  h.down(10);
  assert.equal(h.tended.length, 0);
  h.hands.select('sweep');
  h.down(40);
  h.send(h.window, 'pointerup', 0.06, h.y(40), { pointerType: 'touch', buttons: 0 });
  assert.equal(h.tended.length, 0);
  h.down(40);
  h.send(h.window, 'pointerup', 0, h.y(40), { pointerType: 'touch', buttons: 0 });
  assert.equal(h.tended.at(-1)?.picked, twig.grain);
  assert.ok(!h.hands.busy && !h.canvas.captured.size);
});

test('choosing wood arms one press and grips it at the cursor before any motion or wheel input', () => {
  for (const pointerType of ['mouse', 'touch']) {
    const h = hearth(), count = h.grains().length, grain = h.fire.scene.fresh()!.grain;
    h.hands.select('twig');
    assert.equal(h.tended.length, 0);
    h.send(h.canvas, 'pointerdown', -0.22, 0.6, { button: 0, buttons: 1, pointerType });
    const log = h.fire.scene.logs.at(-1)!;
    assert.equal(log.grain, grain);
    assert.ok(h.hands.busy && !h.hands.armed && h.canvas.captured.has(1));
    assert.ok(h.tended.at(-1)!.holding);
    close((log.a[0] + log.b[0]) / 2, -0.22);
    close((log.a[1] + log.b[1]) / 2 - SLANT * depth(log), 0.6);
    assert.equal(h.fire.scene.fresh()!.grain, grain);
    h.send(h.window, 'pointerup', -0.22, 0.6, { button: 0, buttons: 0, pointerType });
    assert.equal(h.grains().length, count + 1);
    assert.equal(h.fire.scene.fresh()!.grain, grain + 1);
    assert.ok(!h.hands.busy && !h.canvas.captured.size);
    h.press(0.033, 0.244, 0, 1);
    h.send(h.window, 'pointerup', 0.033, 0.244, { button: 0, buttons: 0 });
    assert.equal(h.taps(), 1);
  }
});

test('a chosen log shows an end in open air and squares up for placement on mouse and touch', () => {
  for (const pointerType of ['mouse', 'touch']) {
    const h = hearth(), held = () => h.fire.scene.logs.at(-1)!;
    const stock = h.fire.scene.fresh()!;
    const length = (l: Log) => Math.hypot(...l.b.map((v, i) => v - l.a[i]));
    const press = (y: number) => {
      h.hands.select('log');
      h.send(h.canvas, 'pointerdown', 0, y, { pointerType, button: 0, buttons: 1 });
    };
    press(0.45);
    const flat = basis(held());
    h.hands.cancel();
    press(0.62);
    assert.ok(Math.abs(basis(held())[2]) > 0.25);
    close(length(held()), length(stock));
    close((held().a[0] + held().b[0]) / 2, 0);
    close((held().a[1] + held().b[1]) / 2 - SLANT * depth(held()), 0.62);
    h.send(h.window, 'pointermove', 0, 0.45, { pointerType, buttons: 1 });
    for (let i = 0; i < 30; i++) h.step();
    basis(held()).forEach((v, i) => close(v, flat[i]));
    h.send(h.window, 'pointerup', 0, 0.45, { pointerType, buttons: 0 });
    assert.ok(!h.hands.busy && !h.canvas.captured.size);
    basis(held()).forEach((v, i) => close(v, flat[i]));
  }
});

test('a twist turns the wood around the first finger and a pinch sets depth without moving the grip', () => {
  const h = hearth(), held = () => h.fire.scene.logs.at(-1)!;
  const touch = { pointerType: 'touch', button: 0, buttons: 1 };
  const other = { ...touch, isPrimary: false, pointerId: 2 };
  const wait = () => { for (let i = 0; i < 40; i++) h.step(); };
  h.hands.select('split');
  h.send(h.canvas, 'pointerdown', 0, 0.57, touch);
  h.send(h.canvas, 'pointerdown', 0.12, 0.57, other);
  const start = held(), z = depth(start);
  h.send(h.window, 'pointermove', 0, 0.69, other);
  wait();
  close(basis(held())[1], 1);
  close(depth(held()), z);
  h.send(h.window, 'pointermove', 0, 0.75, other);
  wait();
  close(depth(held()), z + 0.06);
  h.send(h.window, 'pointermove', 0, 0.65, other);
  wait();
  close(depth(held()), z - 0.04);
  close((held().a[1] + held().b[1]) / 2 - SLANT * depth(held()), 0.57);
  h.send(h.window, 'pointerup', 0, 0.65, { ...other, buttons: 0 });
  assert.ok(h.hands.busy);
  h.send(h.window, 'pointermove', 0.12, 0.57, touch);
  wait();
  close(basis(held())[1], 1);
  close((held().a[0] + held().b[0]) / 2, 0.12);
  h.send(h.window, 'pointerup', 0.12, 0.57, { ...touch, buttons: 0 });
  h.step();
  assert.ok(!h.hands.busy);
  assert.equal(held().grain, start.grain);
});

test('a second finger can cross, move with the first or cancel without turning the wood', () => {
  const h = hearth(), held = () => h.fire.scene.logs.at(-1)!;
  const touch = { pointerType: 'touch', button: 0, buttons: 1 };
  const other = { ...touch, isPrimary: false, pointerId: 2 };
  h.hands.select('twig');
  h.send(h.canvas, 'pointerdown', 0, 0.56, touch);
  h.send(h.canvas, 'pointerdown', 0.12, 0.56, other);
  const start = held();
  h.send(h.window, 'pointermove', 0.06, 0.62, touch);
  h.send(h.window, 'pointermove', 0.18, 0.62, other);
  h.step();
  for (const x of [0.06, -0.06, 0.18]) {
    h.send(h.window, 'pointermove', x, 0.62, other);
    h.step();
  }
  h.send(h.window, 'pointercancel', 0.18, 0.62, other);
  h.send(h.window, 'pointermove', 0.06, 0.80, other);
  for (let i = 0; i < 40; i++) h.step();
  close(depth(held()), depth(start));
  close(rise(held()), rise(start));
  assert.ok(h.hands.busy);
  h.hands.cancel();
});

test('letting go with the first finger ends the turn even while the other finger moves', () => {
  const h = hearth(), count = h.grains().length;
  const touch = { pointerType: 'touch', button: 0, buttons: 1 };
  const other = { ...touch, isPrimary: false, pointerId: 2 };
  h.send(h.add, 'pointerdown', 0.6, 0.86, touch);
  h.send(h.window, 'pointermove', 0, 0.6, touch);
  h.send(h.canvas, 'pointerdown', 0.12, 0.6, other);
  h.send(h.window, 'pointermove', 0.12, 0.68, other);
  for (let i = 0; i < 30; i++) h.step();
  const held = h.fire.scene.logs.at(-1)!;
  assert.ok(rise(held) > 0.06);
  h.send(h.window, 'pointerup', 0, 0.6, { ...touch, buttons: 0 });
  h.send(h.window, 'pointermove', 0.12, 0.5, other);
  h.send(h.window, 'pointerup', 0.12, 0.5, { ...other, buttons: 0 });
  assert.deepEqual(h.fire.scene.logs.at(-1), held);
  assert.ok(!h.hands.busy && !h.add.captured.size);
  assert.equal(h.grains().length, count + 1);
});

test('a draw between a move and a side scroll keeps the offered end at the same angle', () => {
  function turn(draw: boolean) {
    const h = hearth();
    h.hands.select('log');
    h.press(0, 0.65, 0, 1);
    for (let i = 0; i < 4; i++) h.step();
    h.send(h.window, 'pointermove', 0.12, 0.65, { buttons: 1 });
    if (draw) h.hands.between();
    h.scroll(0, 25);
    for (let i = 0; i < 40; i++) h.step();
    return basis(h.fire.scene.logs.at(-1)!);
  }
  const expected = turn(false);
  turn(true).forEach((v, i) => close(v, expected[i]));
});

test('a tilted log squares up on a drag and a long spin reverses to the new heading', () => {
  const h = hearth(), held = () => h.fire.scene.logs.at(-1)!;
  h.hands.select('log');
  h.press(0, 0.45, 0, 1);
  const flat = basis(held());
  h.hands.cancel();
  h.hands.select('log');
  h.press(0, 0.62, 0, 1);
  h.scroll(-100);
  h.send(h.window, 'pointermove', -0.16, 0.62, { buttons: 1 });
  for (let i = 0; i < 30; i++) h.step();
  const tilted = basis(held());
  close(tilted[1], Math.sin(Math.PI / 40));
  close(Math.atan2(tilted[2], tilted[0]), Math.atan2(flat[2], flat[0]));
  for (const sign of [-1, 1]) {
    for (let i = 0; i < 240; i++) {
      h.scroll(sign * 100);
      h.step();
    }
    for (let i = 0; i < 30; i++) h.step();
    if (sign < 0) assert.ok(Math.abs(basis(held())[2]) > 0.6);
  }
  basis(held()).forEach((v, i) => close(v, tilted[i]));
  h.scroll(100);
  for (let i = 0; i < 30; i++) h.step();
  basis(held()).forEach((v, i) => close(v, flat[i]));
  close((held().a[0] + held().b[0]) / 2, -0.16);
  h.hands.cancel();
});

test('a newly gripped piece turns and moves in depth without a drag, then cancels cleanly', () => {
  for (const stop of ['cancel', 'pointercancel', 'lostpointercapture', 'blur', 'resize', 'visibilitychange']) {
    const h = hearth(), before = h.fire.scene.pack(), grain = h.fire.scene.fresh()!.grain;
    h.hands.select('split');
    h.press(0.1, 0.64, 0, 1);
    const log = h.fire.scene.logs.at(-1)!;
    assert.ok(h.scroll(-100).defaultPrevented);
    assert.ok(h.scroll(200, 0, { shiftKey: true }).defaultPrevented);
    for (let i = 0; i < 20; i++) h.step();
    const held = h.fire.scene.logs.at(-1)!;
    assert.ok(Math.abs(rise(held) - rise(log)) > 0.005);
    assert.ok(depth(held) > depth(log) + 0.01);
    if (stop === 'cancel') h.hands.cancel();
    else h.send(stop === 'visibilitychange' ? document : h.window, stop, 0.1, 0.64, {});
    h.send(h.window, 'pointerup', 0.1, 0.64, { buttons: 0 });
    assert.deepEqual(h.fire.scene.pack(), before);
    assert.equal(h.fire.scene.fresh()!.grain, grain);
    assert.ok(!h.hands.busy && !h.canvas.captured.size && !h.add.captured.size);
  }
});

test('Quick Add follows warmer coals in Manual even when many pieces remain', () => {
  for (const mode of ['dying', 'hot', 'automatic', 'pile', 'wet centre']) {
    const h = hearth(), { fire } = h;
    if (mode !== 'pile') for (const grain of h.grains().slice(1)) fire.scene = fire.scene.remove(grain, 'hand');
    fire.tending.autoFeed = mode === 'automatic';
    fire.bed.at = x => {
      if (mode === 'hot') return 1;
      if (mode === 'wet centre') return Math.abs(x) < 0.1 ? 0 : 0.6;
      return Math.abs(x) < 0.1 ? 0.6 : 0;
    };
    const centre = mode === 'dying' || mode === 'pile';
    function checkSpot(piece: Log) {
      const x = (piece.a[0] + piece.b[0]) / 2;
      assert.ok(Math.abs(x) > 0.1);
      const laid = fire.scene.logs.at(-1)!;
      assert.equal(laid.grain, piece.grain);
      close((laid.a[0] + laid.b[0]) / 2, centre ? 0 : x);
      close(depth(laid), centre ? 0 : depth(piece));
    }
    const twig = fire.scene.fresh('hand', 'twig')!;
    h.hands.select('twig');
    h.hands.addWood();
    checkSpot(twig);
    h.hands.select('split');
    const split = fire.scene.fresh('hand', 'split')!;
    h.over(h.add);
    h.send(h.add, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
    h.send(h.window, 'pointerup', 0.6, 0.86, { button: 0, buttons: 0 });
    checkSpot(split);
  }
});

test('Add, drag from Add and keyboard activation request the selected stock, even after Escape', () => {
  for (const kind of ['log', 'split', 'twig'] as const) for (const use of ['tap', 'drag', 'key']) {
    const h = hearth(), before = h.grains().length, requested: unknown[][] = [];
    const stock = h.fire.scene.fresh.bind(h.fire.scene);
    h.fire.scene.fresh = (...args) => { requested.push(args); return stock(...args); };
    h.hands.select(kind);
    if (use === 'key') {
      h.hands.cancel();
      h.send(h.add, 'click', 0.6, 0.86, { detail: 0 });
    } else {
      h.over(h.add);
      h.send(h.add, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1, pointerType: 'touch' });
      if (use === 'drag') {
        h.over(h.canvas);
        h.send(h.window, 'pointermove', 0.1, 0.55, { buttons: 1, pointerType: 'touch' });
        h.step();
      }
      h.send(h.window, 'pointerup', use === 'drag' ? 0.1 : 0.6, use === 'drag' ? 0.55 : 0.86,
        { buttons: 0, pointerType: 'touch' });
      h.send(h.add, 'click', 0.6, 0.86, { detail: 1 });
    }
    assert.deepEqual(requested, [['hand', kind]]);
    assert.equal(h.grains().length, before + 1);
    assert.ok(!h.hands.busy && !h.hands.armed);
  }
});

test('a spray follows one pointer and spends a dose only on a simulation step', () => {
  for (const [tool, pointerType] of [['water', 'mouse'], ['fuel', 'pen'], ['torch', 'touch']] as const) {
    const h = hearth();
    const before = h.grains();
    h.hands.select(tool);
    h.send(h.canvas, 'pointerdown', 0.033, 0.244, { button: 0, buttons: 1, pointerType });
    h.hands.between();
    assert.equal(h.fire.strokes.length, 0);
    h.step();
    h.send(h.window, 'pointermove', -0.15, 0.5, { buttons: 1, pointerType });
    h.send(h.window, 'pointermove', 0.1, 0.33, { buttons: 1, pointerType, pointerId: 2 });
    h.step();
    h.hands.between();
    h.step();
    h.send(h.window, 'pointerup', -0.15, 0.5, { buttons: 0, pointerType });
    h.step();
    assert.equal(h.fire.strokes.length, 3);
    h.fire.strokes.forEach(([name, x, y], i) => {
      assert.equal(name, tool);
      close(x, i ? -0.15 : 0.033);
      close(y, i ? 0.5 : 0.244);
    });
    assert.ok(!h.hands.busy);
    assert.equal(h.hands.armed, tool);
    assert.deepEqual(h.grains(), before);
    assert.equal(h.taps(), 0);
  }
});

test('a steady stroke covers the same ground with one or several steps per draw', () => {
  for (const batch of [1, 2, 3]) for (const moves of [1, 4]) {
    const h = hearth();
    h.hands.select('water');
    h.press(-0.6, 0.1, 0, 1);
    for (let i = 0; i < 12; i += batch) {
      for (let j = 1; j <= moves; j++) {
        const t = i + batch * j / moves;
        h.send(h.window, 'pointermove', -0.6 + t / 10, 0.1 + t / 20, { buttons: 1 });
      }
      for (let left = batch; left; left--) h.hands.sample(left);
    }
    h.send(h.window, 'pointerup', 0.6, 0.7, { buttons: 0 });
    h.step();
    assert.equal(h.fire.strokes.length, 12);
    h.fire.strokes.forEach(([, x, y], i) => {
      close(x, -0.6 + (i + 1) / 10);
      close(y, 0.1 + (i + 1) / 20);
    });
  }
});

test('a spray follows a turn between ticks even when the pointer returns to its start', () => {
  for (const coalesced of [false, true]) {
    const h = hearth();
    h.hands.select('water');
    h.press(-0.02, 0.36, 0, 1);
    if (!coalesced) h.send(h.window, 'pointermove', -0.02, 0.212, { buttons: 1 });
    h.send(h.window, 'pointermove', -0.02, 0.36, {
      buttons: 1, getCoalescedEvents: () => coalesced ? [h.at(-0.02, 0.212), h.at(-0.02, 0.36)] : [],
    });
    h.hands.sample(2);
    h.hands.sample(1);
    h.hands.sample(1);
    assert.equal(h.fire.strokes.length, 3);
    [0.212, 0.36, 0.36].forEach((y, i) => close(h.fire.strokes[i][2], y));
  }
});

test('repeating each move as its own coalesced sample does not crowd out a bend', () => {
  const h = hearth();
  h.hands.select('water');
  h.press(0, 0.34, 0, 1);
  for (let i = 1; i <= 120; i++) {
    const y = 0.30 + 0.001 * Math.abs(i % 80 - 40);
    h.send(h.window, 'pointermove', 0, y, { buttons: 1, getCoalescedEvents: () => [h.at(0, y)] });
  }
  for (let left = 3; left; left--) h.hands.sample(left);
  assert.equal(h.fire.strokes.length, 3);
  [0.30, 0.34, 0.30].forEach((y, i) => close(h.fire.strokes[i][2], y));
});

test('a tap takes one tick and the next stroke spends only the remaining ticks', () => {
  const h = hearth();
  h.hands.select('fuel');
  h.press(-0.5, 0.2, 0, 1);
  h.send(h.window, 'pointerup', -0.5, 0.2, { buttons: 0 });
  h.hands.select('torch');
  h.press(0.1, 0.2, 0, 1);
  h.send(h.window, 'pointermove', 0.5, 0.2, { buttons: 1 });
  for (let left = 3; left; left--) h.hands.sample(left);
  h.send(h.window, 'pointerup', 0.5, 0.2, { buttons: 0 });
  h.press(-0.3, 0.2, 0, 1);
  h.hands.sample(2);
  h.hands.sample(1);
  assert.deepEqual(h.fire.strokes.map(s => s[0]), ['fuel', 'torch', 'torch', 'torch', 'torch']);
  [-0.5, 0.3, 0.5, -0.3, -0.3].forEach((x, i) => close(h.fire.strokes[i][1], x));
});

test('stopping clears queued taps and any unfinished drag before another draw', () => {
  for (const event of ['blur', 'resize', 'visibilitychange', 'stop']) {
    const h = hearth();
    h.hands.select('water');
    h.press(-0.3, 0.2, 0, 1);
    h.send(h.window, 'pointerup', -0.3, 0.2, { buttons: 0 });
    h.press(0.1, 0.2, 0, 1);
    h.send(h.window, 'pointermove', 0.3, 0.2, { buttons: 1 });
    if (event === 'stop') h.hands.stopSpraying();
    else (event === 'visibilitychange' ? document : h.window).dispatchEvent(new Event(event));
    assert.ok(!h.hands.busy && !h.canvas.captured.size);
    h.step();
    assert.deepEqual(h.fire.strokes, []);
    h.hands.select('water');
    h.press(-0.4, 0.2, 0, 1);
    h.hands.sample(2);
    close(h.fire.strokes[0][1], -0.4);
  }
});

test('a wood release between ticks leaves a queued spray for the next step', () => {
  const h = hearth();
  h.hands.select('fuel');
  h.press(-0.4, 0.2, 0, 1);
  h.send(h.window, 'pointerup', -0.4, 0.2, { buttons: 0 });
  h.hands.select();
  h.press(0.033, 0.244, 0, 1);
  h.send(h.window, 'pointerup', 0.033, 0.244, { buttons: 0 });
  assert.equal(h.taps(), 1);
  assert.deepEqual(h.fire.strokes, []);
  h.step();
  assert.equal(h.fire.strokes.length, 1);
});

test('finishing a pointer sweep between ticks keeps the preceding keyboard tap', () => {
  const h = hearth();
  h.hands.select('water', true);
  h.key('Enter');
  h.up('Enter');
  h.hands.select('sweep', true);
  h.press(0.033, 0.244, 0, 1);
  h.send(h.window, 'pointerup', 0.033, 0.244, { buttons: 0 });
  assert.ok(!h.hands.busy && !h.hands.armed && !h.canvas.captured.size);
  h.step();
  h.step();
  assert.deepEqual(h.fire.strokes, [['water', 0, 0.24]]);
});

test('a tap between frames fires once while cancelling a stroke stops it', () => {
  const h = hearth();
  h.hands.select('water');
  h.press(0.1, 0.24, 0, 1);
  h.send(h.window, 'pointerup', 0.1, 0.24, { buttons: 0 });
  h.send(h.window, 'lostpointercapture', 0.1, 0.24, { buttons: 0 });
  h.step();
  h.step();
  assert.equal(h.fire.strokes.length, 1);
  h.press(0.1, 0.24, 0, 1);
  h.step();
  h.hands.cancel();
  h.step();
  assert.equal(h.fire.strokes.length, 2);
  assert.ok(!h.hands.busy && !h.hands.armed && !h.canvas.captured.size);
});

test('a short tap lets go immediately and keeps its dose when the next press uses a different tool', () => {
  for (const tap of [false, true]) {
    const h = hearth();
    h.hands.select('water');
    h.press(-0.2, 0.1, 0, 1);
    h.send(h.window, 'pointerup', -0.2, 0.1, { buttons: 0 });
    assert.ok(!h.hands.busy && !h.canvas.captured.size);
    h.hands.select('torch');
    h.press(0.3, 0.4, 0, 1);
    if (tap) h.send(h.window, 'pointerup', 0.3, 0.4, { buttons: 0 });
    h.hands.between();
    assert.deepEqual(h.fire.strokes, []);
    h.step();
    assert.deepEqual(h.fire.strokes.map(s => s[0]), ['water']);
    h.step();
    if (!tap) h.send(h.window, 'pointerup', 0.3, 0.4, { buttons: 0 });
    h.step();
    assert.deepEqual(h.fire.strokes.map(s => s[0]), ['water', 'torch']);
    close(h.fire.strokes[0][1], -0.2);
    close(h.fire.strokes[1][1], 0.3);
  }
});

test('a middle press cannot sweep away wood while placing a piece or aiming a tool', () => {
  for (const action of ['twig', 'water'] as const) {
    const h = hearth(), before = h.grains();
    h.hands.select(action);
    h.press(0.033, 0.244, 1, 4);
    h.send(h.window, 'pointerup', 0.033, 0.244, { button: 1, buttons: 0 });
    h.step();
    assert.equal(h.hands.armed, action);
    assert.deepEqual(h.grains(), before);
    assert.ok(!h.hands.busy);
  }
});

test('both quick add and cursor placement report when the hearth has no room', () => {
  const h = hearth();
  h.fire.scene.fresh = () => undefined;
  h.send(h.add, 'click', 0.6, 0.86, { detail: 0 });
  assert.equal(h.full(), 1);
  h.hands.select('twig');
  h.press(0.033, 0.244, 0, 1);
  assert.equal(h.full(), 2);
  h.hands.select('log', true);
  h.key(' ');
  assert.equal(h.full(), 3);
  h.hands.select('cone', true, true);
  h.key('Enter');
  assert.equal(h.full(), 4);
  assert.ok(!h.hands.repeating);
  assert.ok(h.mark.hidden && !h.hands.armed);
  assert.equal(h.tended.length, 0);
});

test('a shaky press on a spent piece leaves the wood behind it alone', () => {
  for (const pointerType of ['mouse', 'pen', 'touch']) {
    const h = hearth(), before = h.grains();
    h.fire.sweepSpent = () => true;
    h.hands.select('sweep');
    const dx = pointerType === 'touch' ? 0.006 : 0.003;
    h.send(h.canvas, 'pointerdown', -0.18, 0.235, { pointerType, button: 0, buttons: 1 });
    h.send(h.window, 'pointermove', -0.18 + dx, 0.235 + dx, { pointerType, buttons: 1 });
    h.send(h.window, 'pointerup', -0.18, 0.235, { pointerType, buttons: 0 });
    assert.deepEqual(h.grains(), before);
    assert.ok(!h.hands.busy && !h.canvas.captured.size);
  }
});

test('a spent piece takes the first press and the rest of the sweep still clears live wood', () => {
  const h = hearth(), before = h.grains();
  const crossed = h.fire.scene.pick(0.033, 0.244)!.log.grain;
  let presses = 0;
  h.fire.sweepSpent = () => { presses++; return true; };
  h.press(-0.18, 0.235, 1, 4);
  assert.deepEqual(h.grains(), before);
  h.send(h.window, 'pointerup', 0.033, 0.244, { button: 1, buttons: 0 });
  assert.equal(presses, 1);
  assert.ok(!h.grains().includes(crossed) && !h.hands.busy);
});

test('a quick sweep crosses visible wood even between events and never allocates a piece', () => {
  for (const pointerType of ['mouse', 'touch']) {
    const h = hearth(), before = h.grains(), grain = h.fire.scene.fresh()!.grain;
    const other = h.fire.scene.pick(0.033, 0.244)!.log.grain;
    if (pointerType === 'touch') h.hands.select('sweep');
    const button = pointerType === 'touch' ? 0 : 1, buttons = button ? 4 : 1;
    h.send(h.canvas, 'pointerdown', -0.18, 0.235, { pointerType, button, buttons });
    assert.ok(h.hands.busy && h.canvas.captured.has(1));
    h.send(h.window, 'pointermove', 0.59, 0.27, { pointerId: 2, pointerType, buttons });
    assert.equal(h.grains().length, before.length - 1);
    h.send(h.window, 'pointerup', 0.59, 0.27, { pointerType, button, buttons: 0 });
    assert.ok(!h.grains().includes(other));
    assert.ok(h.grains().length <= before.length - 3 && h.grains().length > 0);
    assert.equal(h.fire.scene.fresh()!.grain, grain);
    assert.ok(h.tended.every(t => !t.holding));
    assert.ok(!h.hands.busy && !h.hands.armed && !h.canvas.captured.size);
  }
});

test('a captured sweep past a narrower window leaves the hidden wood for when it widens', () => {
  const h = hearth();
  const crossed = h.fire.scene.pick(0.19, 0.21)!.log.grain;
  const hidden = h.fire.scene.pick(0.39, 0.21)!.log.grain;
  h.canvas.clientWidth = 400;
  h.fire.scene = h.fire.scene.fit(400, 900);
  h.press(0.12, 0.21, 1, 4);
  h.send(h.window, 'pointerup', 0.4, 0.21, { button: 1, buttons: 0 });
  h.canvas.clientWidth = 1440;
  h.fire.scene = h.fire.scene.fit(1440, 900);
  assert.ok(!h.grains().includes(crossed));
  assert.ok(h.grains().includes(hidden));
});

test('sweeping past the last visible end clears a narrow view', () => {
  const h = hearth();
  h.canvas.clientWidth = 372;
  const crop = h.fire.scene.fit(372, 900), edge = crop.halfWidth;
  const end = crop.pick(edge - 0.001, 0.29)!.log.grain;
  h.fire.scene = crop;
  for (const log of crop.logs) {
    if (log.grain !== end && inFrame(log, edge)) h.fire.scene = h.fire.scene.remove(log.grain, 'hand');
  }
  assert.ok(!h.fire.scene.clearedCrop);
  h.hands.select('sweep');
  h.send(h.canvas, 'pointerdown', edge - 0.025, 0.29, { button: 0, buttons: 1 });
  h.send(h.window, 'pointerup', edge + 0.011, 0.29, { button: 0, buttons: 0 });
  assert.ok(!h.grains().includes(end));
  assert.ok(h.fire.scene.clearedCrop);
});

test('an ordinary drag, cancelled sweep or chord cannot sweep the pile', () => {
  for (const stop of ['ordinary', 'cancel', 'chord', 'lostpointercapture']) {
    const h = hearth();
    if (stop === 'ordinary') h.press(-0.18, 0.235, 0, 1);
    else {
      h.press(-0.18, 0.235, 1, 4);
      if (stop === 'cancel') h.hands.cancel();
      else if (stop === 'chord') h.send(h.window, 'pointermove', 0, 0.25, { buttons: 5 });
      else h.send(h.window, stop, -0.18, 0.235, {});
    }
    const before = h.grains();
    h.send(h.window, 'pointermove', 0.59, 0.27, { buttons: 1 });
    h.send(h.window, 'pointerup', 0.59, 0.27, { buttons: 0 });
    assert.deepEqual(h.grains(), before);
  }
});

test('a curved sweep follows the coalesced path above the middle of the pile', () => {
  const h = hearth(), middle = h.fire.scene.pick(0.033, 0.244)!.log.grain;
  const last = h.fire.scene.pick(0.59, 0.27)!.log.grain;
  h.press(-0.18, 0.235, 1, 4);
  h.send(h.window, 'pointermove', 0.59, 0.27, {
    buttons: 4, getCoalescedEvents: () => [h.at(-0.18, 0.65), h.at(0.59, 0.65), h.at(0.59, 0.27)],
  });
  h.send(h.window, 'pointerup', 0.59, 0.27, { button: 1, buttons: 0 });
  assert.ok(h.grains().includes(middle));
  assert.ok(!h.grains().includes(last));
});

test('a blocked or cancelled placement never picks up existing wood or spends the next grain', () => {
  for (const stop of ['full', 'offscreen', 'cancel button']) {
    const h = hearth(), before = h.fire.scene.pack(), grain = h.fire.scene.fresh()!.grain;
    const fresh = h.fire.scene.fresh;
    if (stop === 'full') h.fire.scene.fresh = () => undefined;
    h.hands.select('split');
    h.press(0.033, 0.244, 0, 1);
    if (stop === 'full') {
      assert.equal(h.tended.length, 0);
      h.fire.scene.fresh = fresh;
    } else if (stop === 'offscreen') {
      h.over(null);
      h.send(h.window, 'pointermove', 2, 0.64, { buttons: 1 });
      for (let i = 0; i < 50 && h.hands.busy; i++) h.step();
    } else h.over(h.add);
    h.send(h.window, 'pointerup', 0.6, 0.86, { buttons: 0 });
    assert.ok(!h.hands.busy && !h.hands.armed && !h.canvas.captured.size);
    assert.equal(h.taps(), 0);
    assert.deepEqual(h.fire.scene.pack(), before);
    assert.equal(h.fire.scene.fresh()!.grain, grain);
  }
});

test('one reverse notch turns away from a support after several blocked turns', () => {
  const h = hearth(), held = () => h.fire.scene.logs.at(-1)!;
  h.send(h.add, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
  h.send(h.window, 'pointermove', -0.288, 0.306, { buttons: 1 });
  for (let i = 0; i < 30; i++) h.step();
  for (let i = 0; i < 3; i++) {
    h.scroll(100);
    for (let j = 0; j < 8; j++) h.step();
  }
  assert.ok(h.fire.scene.loads().at(-1)!.contacts.length);
  const before = rise(held());
  h.scroll(-100);
  for (let i = 0; i < 5; i++) h.step();
  assert.ok(rise(held()) > before + 0.005);
});

test('letting go during the final wheel turn completes it as the piece drops', () => {
  for (const wait of [0, 1, 3, 7]) {
    const h = hearth(), held = () => h.fire.scene.logs.at(-1)!;
    h.send(h.add, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
    h.send(h.window, 'pointermove', 0, 0.6, { buttons: 1 });
    for (let i = 0; i < 20; i++) h.step();
    const a = held(), length = Math.hypot(...a.b.map((x, i) => x - a.a[i]));
    const height = () => (held().a[1] + held().b[1]) / 2 - SLANT * depth(held());
    h.scroll(-100);
    h.scroll(0, 25);
    h.scroll(100, 0, { shiftKey: true });
    for (let i = 0; i < wait; i++) h.step();
    h.send(h.window, 'pointerup', 0, 0.6, { buttons: 0 });
    assert.ok(!h.hands.busy);
    h.step();
    assert.ok(height() < 0.5995);
    for (let i = 1; i < 10; i++) h.step();
    assert.ok(Math.abs(height() - 0.46) < 0.005);
    assert.ok(Math.abs(rise(held()) / length - 0.08) < 0.005);
    assert.ok(Math.abs(depth(held()) - depth(a) - 0.024) < 0.001);
  }
});

test('a slight pointer drift as a wheel turns does not throw the log past its mark', () => {
  const h = hearth(), held = () => h.fire.scene.logs.at(-1)!;
  h.send(h.add, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
  h.send(h.window, 'pointermove', 0, 0.6, { buttons: 1 });
  for (let i = 0; i < 20; i++) h.step();
  const a = held(), length = Math.hypot(...a.b.map((x, i) => x - a.a[i]));
  h.send(h.window, 'pointermove', 0.001, 0.6, { buttons: 1 });
  h.scroll(-100, 25);
  h.send(h.window, 'pointerup', 0.001, 0.6, { buttons: 0 });
  for (let i = 0; i < 10; i++) h.step();
  assert.ok(Math.abs(depth(held()) - depth(a) - 0.012) < 0.001);
  assert.ok(Math.abs(rise(held()) / length - 0.08) < 0.005);
});

test('a tool shortcut can follow the last held step of a wheel turn', () => {
  const h = hearth();
  h.press(0.59, 0.27, 0, 1);
  h.scroll(0, -100);
  h.send(h.window, 'pointerup', 0.59, 0.27, { buttons: 0 });
  assert.ok(h.hands.busy);
  h.step();
  assert.ok(!h.key('b'));
  assert.ok(!h.hands.busy);
  h.hands.select('torch', true);
  h.key('Enter');
  h.up('Enter');
  h.step();
  assert.deepEqual(h.fire.strokes.map(s => s[0]), ['torch']);
});

test('a shortcut just after wheel release waits for the final held step and respects cancellation', () => {
  for (const action of ['add', 'sweep', 'cancel'] as const) {
    const h = hearth(), count = h.grains().length;
    h.press(0.59, 0.27, 0, 1);
    h.scroll(0, -100);
    h.send(h.window, 'pointerup', 0.59, 0.27, { buttons: 0 });
    h.hands.shortcut(action === 'sweep' ? () => h.hands.select('sweep', true) : () => h.hands.addWood());
    if (action === 'cancel') h.hands.cancel();
    h.step();
    assert.equal(h.grains().length, count);
    assert.equal(h.hands.busy, action !== 'cancel');
    h.step();
    assert.ok(!h.hands.busy);
    assert.equal(h.grains().length, count + Number(action === 'add'));
    assert.equal(h.hands.armed, action === 'sweep' ? 'sweep' : undefined);
  }
});

test('a press before the final wheel step waits for the turn and uses the new tool', () => {
  for (const keyboard of [false, true]) for (const tap of [false, true]) {
    const h = hearth(), start = h.fire.scene.pick(0.59, 0.27)!.log;
    h.press(0.59, 0.27, 0, 1);
    h.scroll(0, -25);
    h.send(h.window, 'pointerup', 0.59, 0.27, { buttons: 0 });
    h.hands.shortcut(() => h.hands.select('torch', true));
    if (keyboard) h.key('Enter');
    else h.press(0.033, 0.244, 0, 1);
    const release = () => {
      if (keyboard) h.up('Enter');
      else {
        h.send(h.window, 'pointerup', 0.033, 0.244, { buttons: 0 });
        h.send(h.window, 'lostpointercapture', 0.033, 0.244, { buttons: 0 });
      }
    };
    if (tap) release();
    h.step();
    assert.deepEqual(h.fire.strokes, []);
    h.step();
    h.step();
    if (!tap) release();
    h.step();
    assert.deepEqual(h.fire.strokes.map(s => s[0]), tap ? ['torch'] : ['torch', 'torch']);
    assert.ok(!h.hands.busy && !h.canvas.captured.size);
    assert.ok(depth(start) - depth(h.fire.scene.logs.find(l => l.grain === start.grain)!) > 0.005);
  }
});

test('a cancelled press waiting for a wheel turn cannot start a tool later', () => {
  for (const stop of ['lostpointercapture', 'pointercancel', 'blur', 'stop']) {
    const h = hearth();
    const start = h.fire.scene.pick(0.59, 0.27)!.log;
    h.press(0.59, 0.27, 0, 1);
    h.scroll(0, -25);
    h.send(h.window, 'pointerup', 0.59, 0.27, { buttons: 0 });
    h.hands.shortcut(() => h.hands.select('water', true));
    if (stop === 'blur') {
      h.key(' ');
      h.send(h.canvas, 'blur', 0, 0, {});
    } else {
      h.send(h.canvas, 'pointerdown', 0.033, 0.244, { pointerId: 2, button: 0, buttons: 1 });
      if (stop === 'stop') h.hands.stopSpraying();
      else h.send(h.window, stop, 0.033, 0.244, { pointerId: 2 });
    }
    h.step();
    h.step();
    h.up(' ');
    h.step();
    assert.deepEqual(h.fire.strokes, []);
    assert.ok(!h.hands.busy && !h.canvas.captured.size);
    assert.ok(depth(start) - depth(h.fire.scene.logs.find(l => l.grain === start.grain)!) > 0.005);
  }
});

test('a queued sweep follows the path and stops at a button chord even if already released', () => {
  for (const chord of [false, true]) {
    const h = hearth(), middle = h.fire.scene.pick(0.033, 0.244)!.log.grain;
    const last = h.fire.scene.pick(0.59, 0.27)!.log.grain;
    h.press(0.59, 0.27, 0, 1);
    h.scroll(0, -25);
    h.send(h.window, 'pointerup', 0.59, 0.27, { buttons: 0 });
    h.hands.shortcut(() => h.hands.select('sweep', true));
    h.press(-0.18, 0.235, 0, 1);
    if (chord) h.send(h.window, 'pointermove', 0.033, 0.244, { buttons: 3 });
    else h.send(h.window, 'pointermove', 0.59, 0.27, {
      buttons: 1, getCoalescedEvents: () => [h.at(-0.18, 0.65), h.at(0.59, 0.65), h.at(0.59, 0.27)],
    });
    h.send(h.window, 'pointerup', 0.59, 0.27, { buttons: 0 });
    h.step();
    h.step();
    assert.ok(h.grains().includes(middle));
    assert.equal(h.grains().includes(last), chord);
    assert.ok(!h.hands.busy && !h.canvas.captured.size);
  }
});

test('a queued re-grip with Shift and wheel adjusts depth instead of nudging the piece', () => {
  const h = hearth(), start = h.fire.scene.pick(0.59, 0.27)!.log;
  for (const delta of [-100, 100]) {
    h.press(0.59, 0.27, 0, 1);
    h.scroll(delta, 0, { shiftKey: true });
    h.send(h.window, 'pointerup', 0.59, 0.27, { buttons: 0 });
  }
  for (let i = 0; i < 4; i++) h.step();
  assert.equal(h.taps(), 0);
  assert.ok(depth(h.fire.scene.logs.find(l => l.grain === start.grain)!) > depth(start));
  assert.ok(!h.hands.busy && !h.canvas.captured.size);
});

test('a second grip can start after the last held step of a wheel turn', () => {
  const h = hearth(), x = 0.59, y = 0.27;
  const grain = h.fire.scene.pick(x, y)!.log.grain;
  h.press(x, y, 0, 1);
  h.scroll(0, -100);
  h.send(h.window, 'pointerup', x, y, { buttons: 0 });
  h.step();
  h.press(x, y, 0, 1);
  h.send(h.window, 'pointermove', 0.34, 0.61, { buttons: 1 });
  for (let i = 0; i < 30; i++) h.step();
  const held = h.fire.scene.logs.find(l => l.grain === grain)!;
  assert.ok((held.a[1] + held.b[1]) / 2 > 0.45);
});

test('small side wheel increments still move a log resting on the pile', () => {
  const h = hearth(), x = 0.59, y = 0.27;
  const start = h.fire.scene.pick(x, y)!.log;
  h.press(x, y, 0, 1);
  assert.ok(h.fire.scene.touching(start.grain));
  for (let i = 0; i < 5; i++) {
    h.scroll(0, -5);
    h.step();
  }
  for (let i = 0; i < 8; i++) h.step();
  const moved = depth(start) - depth(h.fire.scene.logs.find(l => l.grain === start.grain)!);
  assert.ok(moved > 0.01 && moved < 0.013);
});

test('a second depth report in one step adds to the first under load', () => {
  const move = (shift: boolean, repeat: boolean) => {
    const h = hearth(), x = -0.26, y = 0.275;
    const start = h.fire.scene.pick(x, y)!.log;
    h.press(x, y, 0, 1);
    h.scroll(0, -25);
    h.step();
    const scroll = (px: number) => shift ? h.scroll(-4 * px, 0, { shiftKey: true }) : h.scroll(0, -px);
    scroll(12);
    if (repeat) scroll(16);
    for (let i = 0; i < 12; i++) h.step();
    return depth(start) - depth(h.fire.scene.logs.find(l => l.grain === start.grain)!);
  };
  // The second report asks for another 7.68 mm. Allow the pile to resist.
  for (const shift of [false, true]) assert.ok(move(shift, true) - move(shift, false) > 0.006);
});

test('a diagonal wheel gesture under load works when its axes arrive separately', () => {
  const move = (order: 'both' | 'vertical first' | 'side first') => {
    const h = hearth(), x = -0.26, y = 0.275;
    const start = h.fire.scene.pick(x, y)!.log;
    h.press(x, y, 0, 1);
    for (let i = 0; i < 50; i++) {
      if (order === 'vertical first') h.scroll(1);
      h.scroll(order === 'both' ? 1 : 0, -2);
      if (order === 'side first') h.scroll(1);
      h.step();
    }
    const held = h.fire.scene.logs.find(l => l.grain === start.grain)!;
    return depth(start) - depth(held);
  };
  const diagonal = move('both');
  assert.ok(diagonal > 0.04 && diagonal < 0.05);
  close(move('vertical first'), diagonal);
  close(move('side first'), diagonal);
});

function checkSideStroke(pause: boolean) {
  const h = hearth(), x = -0.26, y = 0.275;
  const start = h.fire.scene.pick(x, y)!.log;
  const moved = () => depth(start) - depth(h.fire.scene.logs.find(l => l.grain === start.grain)!);
  h.press(x, y, 0, 1);
  for (let i = 0; i < 50; i++) {
    h.scroll(0, -2);
    h.step();
    h.scroll(1);
    h.step();
    if (pause) h.step();
  }
  const at = moved();
  assert.ok(at > 0.04 && at < 0.05, String(at));
  h.send(h.window, 'pointermove', x, 0.82, { buttons: 1 });
  for (let i = 0; i < 40; i++) h.step();
  assert.ok(!h.fire.scene.touching(start.grain));
  assert.ok(Math.abs(moved() - at) < 0.001);
}

test('a small turn between side steps preserves travel only if the side wheel continues', () => checkSideStroke(false));
test('a quiet step between wheel reports keeps the side stroke under load', () => checkSideStroke(true));

function interruptedSideStroke(piece: 'log' | 'split' = 'log', pixels = piece === 'split' ? 2 : 25) {
  const h = hearth();
  if (piece === 'split') {
    h.hands.select('split');
    h.press(-0.288, 0.306, 0, 1);
    for (let i = 0; i < 32; i++) h.step();
  } else h.press(-0.26, 0.275, 0, 1);
  const start = piece === 'split' ? h.fire.scene.logs.at(-1)! : h.fire.scene.pick(-0.26, 0.275)!.log;
  h.scroll(0, -pixels);
  h.step();
  h.scroll(1);
  h.step();
  const travel = (steps = 12) => {
    for (let i = 0; i < steps; i++) h.step();
    return depth(start) - depth(h.fire.scene.logs.find(l => l.grain === start.grain)!);
  };
  return { h, travel };
}

test('small turns between side reports preserve the stroke without extending it', () => {
  const move = (turns: number[], side = -0.25) => {
    const { h, travel } = interruptedSideStroke();
    for (const turn of turns) {
      h.scroll(turn);
      h.step();
    }
    h.scroll(0, side);
    return travel();
  };
  assert.ok(move([1]) > 0.01);
  assert.ok(move([1], -0.001) < 0.007);
  assert.ok(move([6, 6]) < 0.007);
  assert.ok(move([1, 1, 1, 1, 1]) < 0.007);
});

test('a small correction after two turns keeps nearby side strokes close and leaves a full notch behind', () => {
  const move = (pixels: number, correct = true) => {
    const { h, travel } = interruptedSideStroke('log', pixels);
    h.scroll(1);
    h.step();
    h.step();
    if (correct) h.scroll(0, -0.25);
    return travel();
  };
  assert.ok(Math.abs(move(38) - move(37)) < 0.001);
  assert.ok(Math.abs(move(100) - move(100, false)) < 0.001);
});

test('a fine reversal starts at the wood after it passes the saved depth', () => {
  const { h, travel } = interruptedSideStroke('log', 100);
  h.scroll(1);
  h.step();
  const before = travel(0);
  h.scroll(0, 0.25);
  const back = before - travel();
  assert.ok(back > 0 && back < 0.001, String(back));
});

test('a fine Shift correction after a quiet step leaves the old side stroke behind', () => {
  const { h, travel } = interruptedSideStroke('log', 20);
  h.step();
  const before = travel(0);
  h.scroll(-1, 0, { shiftKey: true });
  assert.ok(Math.abs(travel() - before) < 0.001);
});

test('Shift continues the stroke immediately but stays fine after a pause or another turn', () => {
  const move = (gap: 'none' | 'quiet' | 'turn', pixels: number, side = 0) => {
    const { h, travel } = interruptedSideStroke();
    if (gap === 'turn') h.scroll(1);
    if (gap !== 'none') h.step();
    if (pixels) h.scroll(-pixels, 0, { shiftKey: true });
    if (side) h.scroll(0, side);
    return travel();
  };
  assert.ok(move('none', 1) > 0.01);
  for (const gap of ['quiet', 'turn'] as const) {
    const fine = move(gap, 1);
    assert.ok(fine > move(gap, 0) && fine < 0.007, gap);
  }
  assert.ok(Math.abs(move('quiet', 1, -0.001) - move('quiet', 1)) < 0.0001);
});

test('a Shift report in the same step as a continuing side stroke keeps both increments', () => {
  for (const piece of ['log', 'split'] as const) for (const pause of [false, true]) {
    const move = (fineFirst: boolean, pixels: number, parts = 1) => {
      const { h, travel } = interruptedSideStroke(piece);
      if (pause) h.step();
      if (fineFirst) h.scroll(-pixels, 0, { shiftKey: true });
      for (let i = 0; i < parts; i++) h.scroll(0, -0.25 / parts);
      if (!fineFirst) h.scroll(-pixels, 0, { shiftKey: true });
      return travel();
    };
    for (const pixels of [1, 150]) {
      const sideFirst = move(false, pixels);
      if (piece === 'log') assert.ok(sideFirst > 0.01 + pixels * 0.00012);
      close(move(true, pixels), sideFirst);
      close(move(true, pixels, 4), sideFirst);
    }
  }
});

test('a continuing side stroke and Shift share the same pause within a step', () => {
  const move = (fineFirst: boolean) => {
    const { h, travel } = interruptedSideStroke();
    h.step();
    h.step();
    const side = { deltaMode: 0, deltaX: -0.25, deltaY: 0 };
    const fine = { deltaMode: 0, deltaX: 0, deltaY: -1, shiftKey: true };
    h.send(h.window, 'wheel', 0, 0, fineFirst ? fine : side);
    h.send(h.window, 'wheel', 0, 0, fineFirst ? side : fine, 8);
    return travel();
  };
  close(move(true), move(false));
});

test('steering and resuming a side stroke in one step work in either order', () => {
  const move = (steerFirst: boolean) => {
    const { h, travel } = interruptedSideStroke();
    h.step();
    if (!steerFirst) h.scroll(0, -0.25);
    h.send(h.window, 'pointermove', -0.24, 0.275, { buttons: 1 });
    if (steerFirst) h.scroll(0, -0.25);
    return travel();
  };
  const sideFirst = move(false);
  assert.ok(sideFirst > 0.01);
  close(move(true), sideFirst);
});

test('a turn stops unfinished side travel even if its first report was small', () => {
  const move = (first: number, second: number) => {
    const h = hearth(), x = -0.26, y = 0.275;
    const grain = h.fire.scene.pick(x, y)!.log.grain;
    h.press(x, y, 0, 1);
    h.scroll(0, -25);
    h.step();
    h.scroll(first);
    h.scroll(second);
    h.step();
    h.scroll(-1, 0, { shiftKey: true });
    for (let i = 0; i < 10; i++) h.step();
    return depth(h.fire.scene.logs.find(l => l.grain === grain)!);
  };
  close(move(1, 20), move(20, 1));
  close(move(8, 8), move(1, 15));
});

test('a turn clear of the pile ends the previous side stroke', () => {
  const h = hearth(), x = -0.18, y = 0.235;
  const grain = h.fire.scene.pick(x, y)!.log.grain;
  const held = () => h.fire.scene.logs.find(l => l.grain === grain)!;
  h.press(x, y, 0, 1);
  h.scroll(0, -20);
  h.step();
  h.step();
  for (const [turn, height] of [[5, y + 0.015], [20, y]]) {
    h.scroll(turn);
    h.send(h.window, 'pointermove', x, height, { buttons: 1 });
    h.step();
    assert.equal(h.fire.scene.touching(grain), height === y);
  }
  const at = depth(held());
  h.scroll(0, -4);
  for (let i = 0; i < 20; i++) h.step();
  // Four pixels ask for 1.92 mm, with a little room for settling.
  const moved = at - depth(held());
  assert.ok(moved > 0.001 && moved < 0.003, String(moved));
});

test('fast side turns do not build up behind a support', () => {
  const h = hearth(), x = 0.59, y = 0.27;
  const start = h.fire.scene.pick(x, y)!.log;
  h.press(x, y, 0, 1);
  for (let i = 0; i < 3; i++) {
    h.scroll(0, -37.5);
    h.step();
  }
  for (let i = 0; i < 8; i++) h.step();
  const moved = depth(start) - depth(h.fire.scene.logs.find(l => l.grain === start.grain)!);
  assert.ok(moved > 0.02 && moved < 0.042);
});

test('a fine wheel turn lifts the far end of a log carrying weight', () => {
  const h = hearth(), x = -0.26, y = 0.275;
  const start = h.fire.scene.pick(x, y)!.log;
  h.press(x, y, 0, 1);
  assert.ok(h.fire.scene.loads().some(l => l.log.grain === start.grain && l.contacts.some(c => c.force < 0)));
  for (let i = 0; i < 5; i++) {
    h.scroll(-20);
    h.step();
  }
  for (let i = 0; i < 8; i++) h.step();
  const held = h.fire.scene.logs.find(l => l.grain === start.grain)!;
  assert.ok(rise(held) > rise(start) + 0.01);
});

test('a fine reverse turn under load also works when another event shares its frame', () => {
  for (const move of [true, false]) {
    const h = hearth(), x = -0.26, y = 0.275;
    const grain = h.fire.scene.pick(x, y)!.log.grain;
    const held = () => h.fire.scene.logs.find(l => l.grain === grain)!;
    h.press(x, y, 0, 1);
    for (let i = 0; i < 5; i++) {
      h.scroll(-20);
      h.step();
    }
    const before = rise(held());
    if (move) h.send(h.window, 'pointermove', x + 0.0012, y, { buttons: 1 });
    else h.scroll(-1);
    h.scroll(20);
    for (let i = 0; i < 8; i++) h.step();
    assert.ok(rise(held()) < before);
  }
});

test('a last depth adjustment against the pile does not send the wood sliding away', () => {
  const h = hearth(), x = 0.59, y = 0.27;
  const start = h.fire.scene.pick(x, y)!.log;
  h.press(x, y, 0, 1);
  for (let i = 0; i < 10; i++) h.step();
  assert.ok(h.fire.scene.touching(start.grain));
  h.scroll(0, -25);
  h.send(h.window, 'pointerup', x, y, { buttons: 0 });
  for (let i = 0; i < 12; i++) h.step();
  const moved = depth(start) - depth(h.fire.scene.logs.find(l => l.grain === start.grain)!);
  assert.ok(moved > 0.005 && moved < 0.018);
});

test('turning a sliding piece at release keeps its travel and finishes the turn', () => {
  const h = hearth(), held = () => h.fire.scene.logs.at(-1)!;
  h.send(h.add, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
  h.send(h.window, 'pointermove', 0, 0.65, { buttons: 1 });
  for (let i = 0; i < 20; i++) h.step();
  const a = held(), length = Math.hypot(...a.b.map((x, i) => x - a.a[i]));
  for (let i = 1; i <= 16; i++) {
    h.send(h.window, 'pointermove', 0.006 * i, 0.65, { buttons: 1 });
    if (i === 15) h.scroll(-100, 25);
    h.step();
  }
  h.send(h.window, 'pointerup', 0.096, 0.65, { buttons: 0 });
  for (let i = 0; i < 9; i++) h.step();
  assert.ok((held().a[0] + held().b[0]) / 2 > 0.125);
  assert.ok(Math.abs(depth(held()) - depth(a) - 0.012) < 0.001);
  assert.ok(Math.abs(rise(held()) / length - 0.08) < 0.005);
});

test('a wheel adjustment immediately before a flick keeps the throw', () => {
  const h = hearth(), held = () => h.fire.scene.logs.at(-1)!;
  h.send(h.add, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
  h.send(h.window, 'pointermove', 0, 0.6, { buttons: 1 });
  for (let i = 0; i < 20; i++) h.step();
  h.scroll(-100);
  h.send(h.window, 'pointermove', 0.06, 0.6, { buttons: 1 }, 40);
  h.send(h.window, 'pointerup', 0.06, 0.6, { buttons: 0 });
  const x = held().a[0];
  for (let i = 0; i < 6; i++) h.step();
  assert.ok(held().a[0] - x > 0.1);
});

function sweepHeavyLog(x: number, wheel = false) {
  const h = hearth();
  h.fire.scene = pile(102);
  h.send(h.add, 'pointerdown', 0.56, 0.82, { button: 0, buttons: 1 });
  h.send(h.window, 'pointermove', x, 0.6, { buttons: 1 });
  for (let i = 0; i < 20; i++) h.step();
  const start = depth(h.fire.scene.logs.at(-1)!);
  for (let i = 1; i <= 6; i++) {
    h.send(h.window, 'pointermove', x * (1 - i / 6), 0.6, { buttons: 1 });
    if (wheel && i >= 5) h.scroll(0, 100);
    h.step();
  }
  for (let i = 0; i < (wheel ? 4 : 8); i++) {
    if (wheel && i === 3) h.scroll(0, 100);
    h.step();
  }
  h.send(h.window, 'pointerup', 0, 0.6, { buttons: 0 });
  for (let i = 0; i < 6; i++) h.step();
  return { start, log: h.fire.scene.logs.at(-1)! };
}

test('a heavy log swept to the middle does not spring back on release', () => {
  const { a, b } = sweepHeavyLog(0.3).log;
  assert.ok(Math.abs((a[0] + b[0]) / 2) < 0.015);
});

test('sideways motion leaves the last depth adjustment free to finish', () => {
  const { start, log } = sweepHeavyLog(0.5, true);
  assert.ok(Math.abs(depth(log) - start - 3 * 0.048) < 0.001);
});

test('releasing a braked drag does not launch the wood again', () => {
  const h = hearth(), held = () => h.fire.scene.logs.at(-1)!;
  h.send(h.add, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
  h.send(h.window, 'pointermove', 0, 0.6, { buttons: 1 });
  for (let i = 0; i < 20; i++) h.step();
  for (const x of [0.05, 0.09, 0.11, 0.105]) {
    h.send(h.window, 'pointermove', x, 0.6, { buttons: 1 });
    h.step();
  }
  h.step();
  h.step();
  const x = held().a[0];
  h.send(h.window, 'pointerup', 0.105, 0.6, { buttons: 0 });
  for (let i = 0; i < 6; i++) h.step();
  assert.ok(Math.abs(held().a[0] - x) < 0.01);
});

test('a quick stroke from a still grip throws equally far across event rates', () => {
  for (const count of [1, 2, 5, 40]) {
    const h = hearth(), held = () => h.fire.scene.logs.at(-1)!;
    h.send(h.add, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
    h.send(h.window, 'pointermove', 0, 0.6, { buttons: 1 });
    for (let i = 0; i < 30; i++) h.step();
    for (let i = 1; i <= count; i++) h.send(h.window, 'pointermove', 0.06 * i / count, 0.6, { buttons: 1 }, 40 / count);
    h.send(h.window, 'pointerup', 0.06, 0.6, { buttons: 0 });
    const start = held().a[0];
    for (let i = 0; i < 6; i++) h.step();
    assert.ok(Math.abs(held().a[0] - start - 0.12) < 0.01);
  }
});

test('a coalesced flick can turn back and release at the previous pointer position', () => {
  const h = hearth(), held = () => h.fire.scene.logs.at(-1)!;
  h.send(h.add, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
  h.send(h.window, 'pointermove', 0, 0.6, { buttons: 1 });
  for (let i = 0; i < 30; i++) h.step();
  const getCoalescedEvents = () => [0.08, 0.04, 0].map((x, i) => ({ ...h.at(x, 0.6), timeStamp: 500 + 30 * i }));
  h.send(h.window, 'pointermove', 0, 0.6, { buttons: 1, getCoalescedEvents }, 60);
  h.send(h.window, 'pointerup', 0, 0.6, { buttons: 0 });
  const start = held().a[0];
  h.step();
  assert.ok(held().a[0] < start - 0.015);
});

test('scroll turns the picked end in place and the side wheel moves along the camera ray', () => {
  for (const [x, y] of [[-0.18, 0.235], [0.59, 0.27]]) {
    const h = hearth(), hit = h.fire.scene.pick(x, y)!;
    const held = () => h.fire.scene.logs.find(l => l.grain === hit.log.grain)!;
    h.press(x, y, 0, 1);
    h.send(h.window, 'pointermove', x, 0.5, { buttons: 1 });
    for (let i = 0; i < 40; i++) h.step();
    const a = held();
    assert.ok(h.scroll(rise(a) > 0 ? 100 : -100).defaultPrevented);
    for (let i = 0; i < 40; i++) h.step();
    const b = held();
    assert.ok(rise(a) > 0 ? rise(b) < rise(a) : rise(b) > rise(a));
    h.scroll(0, -25);
    for (let i = 0; i < 40; i++) h.step();
    const c = held();
    assert.ok(depth(c) < depth(b) && depth(c) > depth(b) - 0.025);
    close(rise(b), rise(c));
    const at = patch(hit, c);
    close(at.x, x);
    close(at.y, 0.5);
    h.scroll(100, 0, { shiftKey: true });
    h.send(h.window, 'pointerup', x, 0.5, { button: 0, buttons: 0 });
    h.send(h.window, 'lostpointercapture', x, 0.5, {});
    h.step();
    h.step();
    assert.ok(depth(held()) > depth(c));
    close(rise(held()), rise(c));
    assert.equal(h.hands.busy, false);
  }
});

test('small cross-axis motion leaves the other end-drag control available', () => {
  const move = (dy: number, dx: number, shiftKey = false) => {
    const h = hearth(), grain = h.fire.scene.pick(0.1, 0.33)!.log.grain;
    const held = () => h.fire.scene.logs.find(l => l.grain === grain)!;
    h.press(0.1, 0.33, 0, 1);
    h.send(h.window, 'pointermove', 0.1, 0.52, { buttons: 1 });
    for (let i = 0; i < 40; i++) h.step();
    for (let i = 0; i < 5; i++) h.scroll(dy, dx, { shiftKey });
    for (let i = 0; i < 40; i++) h.step();
    const before = held();
    h.send(h.window, 'pointermove', -0.1, 0.59, { buttons: 1 });
    for (let i = 0; i < 40; i++) h.step();
    const after = held();
    return { swing: after.a[2] - before.a[2], lift: rise(after) - rise(before), depth: depth(after) };
  };
  const tilt = move(-20, 0), side = move(0, 20);
  assert.ok(tilt.swing > 0.02 && side.lift > 0.04);
  assert.deepEqual(move(-20, 0.2), tilt);
  assert.deepEqual(move(-0.2, 20), side);
  assert.deepEqual(move(80, -0.2, true), side);
  assert.deepEqual(move(0, 80, true), side);
  close(move(-20, 5).depth, tilt.depth + 0.012);
});

test('eight side wheel notches cross the hearth and Shift still makes small corrections', () => {
  const h = hearth(), held = () => h.fire.scene.logs.at(-1)!;
  h.send(h.add, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
  h.send(h.window, 'pointermove', 0, 0.6, { buttons: 1 });
  for (const sign of [-1, 1]) {
    for (let i = 0; i < 8; i++) {
      h.scroll(0, sign * 100);
      h.step();
    }
    for (let i = 0; i < 24; i++) h.step();
    const edge = held();
    const gap = sign < 0 ? Math.min(edge.a[2], edge.b[2]) + 0.18 : 0.19 - Math.max(edge.a[2], edge.b[2]);
    assert.ok(Math.abs(gap) < 0.001);
    h.scroll(-sign * 100, 0, { shiftKey: true });
    for (let i = 0; i < 24; i++) h.step();
    assert.ok(Math.abs(sign * (depth(edge) - depth(held())) - 0.012) < 0.001);
  }
});

test('a drag from Add accepts both wheel axes before the first tick and leaves browser zoom alone', () => {
  const h = hearth(), log = h.fire.scene.fresh()!;
  assert.ok(!h.scroll(100).defaultPrevented);
  h.send(h.add, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
  h.send(h.window, 'pointermove', 0.1, 0.6, { buttons: 1 });
  for (const key of ['ctrlKey', 'metaKey']) assert.ok(!h.scroll(100, 0, { [key]: true }).defaultPrevented);
  h.scroll(-3, -3, { deltaMode: 1 });
  h.send(h.window, 'pointerup', 0.1, 0.6, { buttons: 0 });
  h.step();
  const wood = h.fire.scene.logs.at(-1)!;
  assert.equal(wood.grain, log.grain);
  assert.ok(rise(wood) > 0 && depth(wood) < 0.01);
  close((wood.a[0] + wood.b[0]) / 2, 0.1);
  close((wood.a[1] + wood.b[1]) / 2 - SLANT * depth(wood), 0.6);
  assert.ok(!h.scroll(100).defaultPrevented);
});

test('each lap turns the picked wood through vertical, swings in depth and retraces on reversal', () => {
  const h = hearth(), hit = h.fire.scene.pick(0.033, 0.244)!;
  const held = () => h.fire.scene.logs.find(l => l.grain === hit.log.grain)!;
  const mass = () => h.fire.scene.loads().find(l => l.log.grain === hit.log.grain)!.mass;
  const before = mass();
  h.press(0.033, 0.244, 0, 1);
  h.send(h.window, 'pointermove', 0, 0.61, { buttons: 1 });
  for (let i = 0; i < 40; i++) h.step();
  const start = basis(held());
  let last = start;
  const lap = (sign: number) => {
    let turned = 0, high = 0, low = 0;
    for (let i = 0; i < 120; i++) {
      if (i < 80) h.scroll(-sign * 100);
      h.step();
      const now = basis(held());
      assert.ok(now.every((v, j) => Math.abs(v - last[j]) < 0.12));
      const at = patch(hit, held());
      assert.ok(Math.hypot(at.x, at.y - 0.61) < 0.01);
      high = Math.max(high, now[1]);
      low = Math.min(low, now[1]);
      // Measure the arc in 3D. A lap need not return to its starting angle on screen.
      turned += Math.acos(Math.min(1, last[0] * now[0] + last[1] * now[1] + last[2] * now[2]));
      last = now;
    }
    assert.ok(high > 0.999 && low < -0.999);
    assert.ok(Math.abs(turned - 2 * Math.PI) < 0.1);
    const at = patch(hit, held());
    close(at.x, 0);
    close(at.y, 0.61);
    return last;
  };
  const first = lap(1), second = lap(1);
  assert.ok(Math.abs(first[2] - start[2]) > 0.05 && Math.abs(second[2] - first[2]) > 0.03);
  lap(-1).forEach((v, i) => close(v, first[i]));
  lap(-1).forEach((v, i) => close(v, start[i]));
  assert.equal(mass(), before);
  assert.equal(held().ra, hit.log.ra);
  assert.equal(held().rb, hit.log.rb);
  h.hands.cancel();
  assert.deepEqual(held(), hit.log);
});

test('a fresh log flips flat, turns crosswise and carries on past the crosswise lay', () => {
  const h = hearth(), held = () => h.fire.scene.logs.at(-1)!;
  h.send(h.add, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
  h.send(h.window, 'pointermove', 0, 0.62, { buttons: 1 });
  for (let i = 0; i < 30; i++) h.step();
  const start = basis(held());
  for (let half = 1; half <= 13; half++) {
    for (let i = 0; i < 40; i++) { h.scroll(-100); h.step(); }
    for (let i = 0; i < 24; i++) h.step();
    const now = basis(held());
    close(now[1], 0);
    if (half === 1) close(now[0], -start[0]);
    if (half === 5) assert.ok(Math.abs(now[2]) > 0.99);
    if (half === 7) assert.ok(Math.abs(now[0]) > 0.6);
    // Four more laps bring a new angle between a crosswise lay and its neighbour.
    if (half === 13) assert.ok(Math.abs(now[0]) > 0.15 && Math.abs(now[0]) < 0.25);
    if (half === 6) {
      h.scroll(0, 100);
      for (let i = 0; i < 30; i++) h.step();
      basis(held()).forEach((v, i) => close(v, now[i]));
    }
  }
});

test('the wheel still turns the same way after dropping and picking up a flipped log', () => {
  const h = hearth();
  for (const grain of h.grains()) h.fire.scene = h.fire.scene.remove(grain);
  h.send(h.add, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
  h.send(h.window, 'pointermove', 0, 0.62, { buttons: 1 });
  for (let i = 0; i < 30; i++) h.step();
  h.scroll(-4000);
  for (let i = 0; i < 80; i++) h.step();
  h.send(h.window, 'pointerup', 0, 0.62, { buttons: 0 });
  for (let i = 0; i < 400; i++) h.step();
  const log = h.fire.scene.logs[0];
  assert.ok(log.a[0] > log.b[0]);
  h.press((log.a[0] + log.b[0]) / 2, (log.a[1] + log.b[1]) / 2 - SLANT * depth(log), 0, 1);
  h.send(h.window, 'pointermove', 0, 0.62, { buttons: 1 });
  for (let i = 0; i < 60; i++) h.step();
  const before = rise(h.fire.scene.logs[0]);
  h.scroll(-500);
  for (let i = 0; i < 30; i++) h.step();
  assert.ok(rise(h.fire.scene.logs[0]) < before - 0.04);
});

test('an end can swing above the picture while held, and dragging the grip out still removes the log', () => {
  const h = hearth(), hit = h.fire.scene.pick(-0.18, 0.235)!;
  h.press(-0.18, 0.235, 0, 1);
  h.send(h.window, 'pointermove', 0, 0.8, { buttons: 1 });
  for (let i = 0; i < 60; i++) h.step();
  for (let i = 0; i < 80; i++) {
    h.scroll(-100);
    for (let j = 0; j < 4; j++) h.step();
  }
  assert.deepEqual(h.fire.departed, []);
  h.send(h.window, 'pointermove', 1.2, 0.8, { buttons: 1 });
  for (let i = 0; i < 90; i++) h.step();
  assert.deepEqual(h.fire.departed, [hit.log.grain]);
});

test('a wheel adjustment still lets a drag carry the log out inside a full window', () => {
  const h = hearth(), grain = h.fire.scene.pick(-0.18, 0.235)!.log.grain;
  h.press(-0.18, 0.235, 0, 1);
  h.send(h.window, 'pointermove', 0, 0.6, { buttons: 1 });
  for (let i = 0; i < 30; i++) h.step();
  h.scroll(-100);
  for (let i = 0; i < 10; i++) h.step();
  h.send(h.window, 'pointermove', h.fire.scene.halfWidth - 0.002, 0.6, { buttons: 1 });
  for (let i = 0; i < 50; i++) h.step();
  assert.deepEqual(h.fire.departed, [grain]);
  assert.equal(h.hands.busy, false);
});

function swingPastEdge() {
  const h = hearth(), grain = h.fire.scene.pick(-0.18, 0.235)!.log.grain;
  h.press(-0.18, 0.235, 0, 1);
  h.send(h.window, 'pointermove', 0, 0.84, { buttons: 1 });
  for (let i = 0; i < 50; i++) h.step();
  h.scroll(-2000);
  for (let i = 0; i < 45; i++) h.step();
  assert.ok(h.hands.busy);
  return { h, grain };
}

test('a swing past the edge lets the hand bring the wood back or let it go there', () => {
  for (const back of [false, true]) {
    const { h, grain } = swingPastEdge();
    if (back) {
      // A small pull inward leaves the far end outside while the grip settles.
      h.send(h.window, 'pointermove', 0, 0.835, { buttons: 1 });
      for (let i = 0; i < 45; i++) h.step();
      assert.ok(h.hands.busy);
      h.send(h.window, 'pointermove', 0, 0.48, { buttons: 1 });
      for (let i = 0; i < 45; i++) h.step();
      assert.ok(h.hands.busy);
    }
    h.send(h.window, 'pointerup', 0, back ? 0.48 : 0.84, { buttons: 0 });
    h.step();
    assert.deepEqual(h.fire.departed, back ? [] : [grain]);
  }
});

test('letting go beyond the edge keeps the next press while the last notch settles', () => {
  const { h, grain } = swingPastEdge();
  h.send(h.window, 'pointermove', 0.012, 0.84, { buttons: 1 }, 1);
  h.scroll(-25);
  h.send(h.window, 'pointerup', 0.012, 0.84, { buttons: 0 }, 1);
  h.hands.shortcut(() => h.hands.select('water', true));
  h.press(0.59, 0.27, 0, 1);
  h.step();
  h.step();
  assert.deepEqual(h.fire.departed, [grain]);
  assert.equal(h.fire.strokes[0]?.[0], 'water');
  h.send(h.window, 'pointerup', 0.59, 0.27, { buttons: 0 });
  assert.ok(!h.hands.busy && !h.canvas.captured.size);
});

test('opposite wheel notches in the same frame add up before the log starts to turn', () => {
  const h = hearth(), held = () => h.fire.scene.logs.at(-1)!;
  h.send(h.add, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
  h.send(h.window, 'pointermove', 0, 0.62, { buttons: 1 });
  for (let i = 0; i < 30; i++) h.step();
  const start = basis(held());
  h.scroll(-100);
  h.scroll(100);
  for (let i = 0; i < 40; i++) h.step();
  basis(held()).forEach((value, i) => close(value, start[i]));
  h.scroll(-300);
  h.scroll(100);
  for (let i = 0; i < 40; i++) h.step();
  close(basis(held())[1], Math.sin(Math.PI / 20));
});

test('one notch back cancels the rest of a fast spin in the air', () => {
  const h = hearth(), held = () => h.fire.scene.logs.at(-1)!;
  h.send(h.add, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
  h.send(h.window, 'pointermove', 0, 0.68, { buttons: 1 });
  for (let i = 0; i < 30; i++) h.step();
  h.scroll(-8000);
  for (let i = 0; i < 10; i++) h.step();
  const before = basis(held());
  h.send(h.window, 'pointermove', 0, 0.681, { buttons: 1 });
  h.scroll(100);
  for (let i = 0; i < 25; i++) {
    h.step();
    const now = basis(held());
    assert.ok(now[0] > 0 && now[1] > 0);
  }
  assert.ok(basis(held())[1] < before[1]);
});

test('a preview shows the turn without spending it before a reverse notch', () => {
  for (const drift of [false, true]) {
    const h = hearth(), held = () => h.fire.scene.logs.at(-1)!;
    h.hands.select('log');
    h.press(0, 0.68, 0, 1);
    h.scroll(-300);
    if (drift) {
      h.step();
      h.step();
      h.send(h.window, 'pointermove', 0.004, 0.68, { buttons: 1 });
    }
    const before = basis(held())[1];
    h.hands.between();
    assert.ok(basis(h.fire.scene.glide(1 / 60, 0.5)!.get(held().grain)!)[1] > before);
    h.scroll(100);
    for (let i = 0; i < 30; i++) h.step();
    if (drift) assert.ok(basis(held())[1] < before);
    else close(basis(held())[1], Math.sin(Math.PI / 20));
  }
});

test('a preview keeps the lift of a caught end before the first wheel notch', () => {
  const turn = (draw: boolean) => {
    const h = hearth(), { scene } = h.fire;
    const log = grip(scene.fresh()!, 0.5, [0, 0.68, 0.015]);
    h.fire.scene = scene.place(log)!;
    h.step();
    const { a, b } = h.fire.scene.logs.at(-1)!;
    const end = b.map((v, i) => v + 0.06 * (a[i] - v));
    const x = end[0], y = end[1] - SLANT * end[2];
    assert.ok(h.fire.scene.pick(x, y)!.u > 0.8);
    h.press(x, y, 0, 1);
    h.send(h.window, 'pointermove', x, y + 0.011, { buttons: 1 }, 8);
    if (draw) h.hands.between();
    h.scroll(-100);
    for (let i = 0; i < 15; i++) h.step();
    return rise(h.fire.scene.logs.at(-1)!);
  };
  close(turn(true), turn(false));
});

test('a stationary coalesced sample cannot restart a lift after the tick', () => {
  const turn = (repeat: boolean) => {
    const h = hearth(), { scene } = h.fire;
    h.fire.scene = scene.place(grip(scene.fresh()!, 0.5, [0, 0.68, 0.015]))!;
    h.step();
    h.press(0.09, 0.67, 0, 1);
    h.send(h.window, 'pointermove', 0.13, 0.78, { buttons: 1 }, 8);
    h.step();
    if (repeat) h.send(h.window, 'pointermove', 0.13, 0.78, {
      buttons: 1, getCoalescedEvents: () => [{ ...h.at(0.13, 0.78), timeStamp: 48 }],
    }, 8);
    h.hands.between();
    h.scroll(-100);
    for (let i = 0; i < 15; i++) h.step();
    return rise(h.fire.scene.logs.at(-1)!);
  };
  close(turn(true), turn(false));
});

test('a preview on a support keeps the turn when a depth notch follows', () => {
  const turn = (draw: boolean) => {
    const h = hearth();
    h.hands.select('log');
    h.press(-0.288, 0.306, 0, 1);
    for (let i = 0; i < 24; i++) h.step();
    assert.ok(h.fire.scene.touching(h.grains().at(-1)!));
    h.scroll(-100);
    if (draw) h.hands.between();
    h.scroll(0, 25);
    h.send(h.window, 'pointerup', -0.288, 0.306, { buttons: 0 });
    for (let i = 0; i < 5; i++) h.step();
    assert.ok(!h.hands.busy);
    return rise(h.fire.scene.logs.at(-1)!);
  };
  close(turn(true), turn(false));
});

test('a burst on the first move from Add starts at the same angle across draws', () => {
  const turn = (draw: boolean) => {
    const h = hearth();
    h.send(h.add, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
    h.send(h.window, 'pointermove', 0, 0.68, { buttons: 1 }, 10);
    h.scroll(-8000);
    if (draw) h.hands.between();
    h.scroll(100);
    h.step();
    return rise(h.fire.scene.logs.at(-1)!);
  };
  close(turn(true), turn(false));
});

test('a depth notch just short of vertical keeps the same side of the bark up', () => {
  const h = hearth(), held = () => h.fire.scene.logs.at(-1)!;
  h.send(h.add, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
  h.send(h.window, 'pointermove', -0.1, 0.4, { buttons: 1 });
  for (let i = 0; i < 40; i++) h.step();
  h.scroll(-3000);
  for (let i = 0; i < 18; i++) h.step();
  const before = basis(held());
  assert.ok(before[0] > 0 && before[1] > 0.99);
  assert.ok(h.fire.scene.touching(held().grain));
  h.scroll(0, 25);
  for (let i = 0; i < 40; i++) h.step();
  assert.ok(basis(held()).every((v, i) => Math.abs(v - before[i]) < 0.3));
  h.send(h.window, 'pointermove', -0.1, 0.66, { buttons: 1 });
  for (let i = 0; i < 40; i++) h.step();
  for (let i = 0; i < 6; i++) { h.scroll(-100); h.step(); }
  for (let i = 0; i < 30; i++) h.step();
  assert.ok(basis(held())[0] < -0.2);
});

test('a wheel burst on Add takes the long way around and the last notch can cross vertical on release', () => {
  const h = hearth(), held = () => h.fire.scene.logs.at(-1)!;
  h.send(h.add, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
  h.send(h.window, 'pointermove', 0, 0.62, { buttons: 1 });
  for (let i = 0; i < 20; i++) h.step();
  h.scroll(-100 * 99.5);
  let inverted = false;
  for (let i = 0; i < 120; i++) {
    h.step();
    inverted ||= basis(held())[0] < -0.9;
  }
  const before = basis(held());
  assert.ok(inverted && before[0] > 0.03 && before[1] > 0.99);
  h.scroll(-100);
  h.send(h.window, 'pointerup', 0, 0.62, { buttons: 0 });
  for (let i = 0; i < 9; i++) h.step();
  const after = basis(held());
  assert.ok(after[0] < -0.03 && after[1] > 0.99);
  assert.ok(after.every((v, i) => Math.abs(v - before[i]) < 0.1));
  const y = (held().a[1] + held().b[1]) / 2 - SLANT * depth(held());
  assert.ok(y < 0.55);
  assert.equal(h.fire.scene.pick(0, y)?.log.grain, held().grain);
});

test('a long wheel burst stops when a stationary hand releases the log', () => {
  for (const delay of [5, 14, 70]) {
    const h = hearth(), held = () => h.fire.scene.logs.at(-1)!;
    h.send(h.add, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
    h.send(h.window, 'pointermove', 0, 0.68, { buttons: 1 });
    for (let i = 0; i < 30; i++) h.step();
    h.scroll(-8000);
    for (let i = 0; i < delay; i++) h.step();
    const before = basis(held());
    h.send(h.window, 'pointerup', 0, 0.68, { buttons: 0 });
    for (let i = 0; i < 12; i++) h.step();
    const after = basis(held());
    assert.ok(before[0] * after[0] + before[1] * after[1] + before[2] * after[2] > Math.cos(Math.PI / 12));
    assert.ok((held().a[1] + held().b[1]) / 2 < 0.55);
  }
});

test('scroll stops at the depth limits and reverses by a fraction of a notch', () => {
  const h = hearth(), held = () => h.fire.scene.logs.at(-1)!;
  h.send(h.add, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
  h.send(h.window, 'pointermove', 0.1, 0.55, { buttons: 1 });
  for (const sign of [-1, 1]) {
    for (let i = 0; i < 10; i++) h.scroll(0, sign * 10, { deltaMode: 2 });
    for (let i = 0; i < 40; i++) h.step();
    const edge = held();
    assert.ok(Math.max(edge.a[2], edge.b[2]) <= 0.190001 && Math.min(edge.a[2], edge.b[2]) >= -0.180001);
    assert.ok(sign * depth(edge) > 0.07);
    h.scroll(0, -sign * 8);
    for (let i = 0; i < 40; i++) h.step();
    close(rise(edge), rise(held()));
    assert.ok(sign * (depth(edge) - depth(held())) > 0);
  }
});

test('a long beam turning in place still fits between the lips of the hearth', () => {
  const h = hearth();
  for (const grain of h.grains()) h.fire.scene = h.fire.scene.remove(grain);
  const log: Log = { ...h.fire.scene.fresh()!, a: [-0.19, 0.59, -0.163], b: [0.19, 0.59, 0.177] };
  h.fire.scene = h.fire.scene.place(log)!;
  h.press(0, 0.59 - SLANT * depth(log), 0, 1);
  h.scroll(-100 * 40);
  for (let i = 0; i < 80; i++) {
    h.step();
    const { a, b } = h.fire.scene.logs[0];
    assert.ok(Math.max(a[2], b[2]) <= 0.19 && Math.min(a[2], b[2]) >= -0.18);
  }
  const { a, b } = h.fire.scene.logs[0];
  assert.ok(a[0] > b[0] && a[2] > b[2]);
  close(Math.hypot(...a.map((v, i) => v - b[i])), Math.hypot(0.38, 0.34));
  h.scroll(0, -100);
  for (let i = 0; i < 30; i++) h.step();
  const shifted = h.fire.scene.logs[0];
  assert.ok(shifted.a[2] < a[2] && shifted.b[2] < b[2]);
  close(shifted.a[0], a[0]);
  close(shifted.b[0], b[0]);
});

function heldBeam() {
  const h = hearth(), grain = h.fire.scene.pick(0.405, 0.284)!.log.grain;
  const held = () => h.fire.scene.logs.find(l => l.grain === grain)!;
  const wait = (n: number) => { while (n--) h.step(); };
  const move = (x: number, y: number, steps = 65) => {
    h.send(h.window, 'pointermove', x, y, { buttons: 1 });
    wait(steps);
  };
  const spin = (notches: number, settle = 40) => {
    for (let i = 0; i < Math.abs(notches); i++) {
      h.scroll(Math.sign(notches) * 100);
      h.step();
      assert.ok(!h.fire.scene.touching(grain));
    }
    wait(settle);
  };
  h.press(0.405, 0.284, 0, 1);
  return { h, grain, held, wait, move, spin };
}

test('a fine depth correction after a long log swings back from the lip keeps its return path', () => {
  const { h, held, wait, move, spin } = heldBeam();
  move(0, 0.565, 50);
  const start = basis(held());
  spin(-160);
  const before = depth(held());
  h.scroll(5, 0, { shiftKey: true });
  wait(30);
  close(depth(held()) - before, 0.0006);
  spin(160);
  basis(held()).forEach((value, i) => close(value, start[i]));
});

function crossedGrip(y: number) {
  const h = hearth();
  h.fire.scene = pile(185);
  const wait = (n: number) => { while (n--) h.step(); };
  h.hands.select('log');
  h.press(0, 0.565, 0, 1);
  wait(50);
  h.scroll(5, 0, { shiftKey: true });
  wait(10);
  for (let i = 0; i < 160; i++) { h.scroll(-100); h.step(); }
  wait(50);
  h.send(h.window, 'pointerup', 0, 0.565, { buttons: 0 });
  wait(2);
  const held = () => h.fire.scene.logs.at(-1)!;
  assert.equal(h.fire.scene.pick(0.015, 0.481)!.log.grain, held().grain);
  h.press(0.015, 0.481, 0, 1);
  h.step();
  h.send(h.window, 'pointermove', 0.28, y, { buttons: 1 });
  wait(60);
  h.scroll(5, 0, { shiftKey: true });
  wait(40);
  return { h, held, wait };
}

test('dragging a regripped beam past crosswise does not reverse the first wheel turn', () => {
  const { h, held, wait } = crossedGrip(0.48);
  const before = basis(held());
  assert.ok(before[0] < 0 && before[2] > 0.98);
  h.scroll(-100);
  wait(80);
  const after = basis(held());
  assert.ok(after[2] > 0.95 && after[1] > before[1]);
});

test('a crossed grip on the pile turns from the supported pose on the first notch', () => {
  const { h, held, wait } = crossedGrip(0.2);
  assert.ok(h.fire.scene.touching(held().grain));
  const before = basis(held());
  assert.ok(before[0] < 0 && before[2] > 0.6);
  h.scroll(-100);
  wait(12);
  h.send(h.window, 'pointermove', 0.28, 0.65, { buttons: 1 });
  wait(65);
  assert.ok(!h.fire.scene.touching(held().grain));
  const after = basis(held());
  assert.ok(after[2] > 0.6 && after[1] > before[1]);
});

test('a depth nudge on the pile preserves the heading and return swing of a long beam', () => {
  for (const laps of [2, 7]) {
    const { h, grain, held, wait, move, spin } = heldBeam();
    const heading = () => Math.atan2(held().b[2] - held().a[2], held().b[0] - held().a[0]);
    move(0, 0.565);
    const start = heading();
    spin(-80 * laps);
    move(0, 0.29);
    assert.ok(h.fire.scene.touching(grain));
    const resting = heading();
    h.scroll(5, 0, { shiftKey: true });
    wait(35);
    move(0, 0.565);
    assert.ok(!h.fire.scene.touching(grain));
    close(heading(), resting);
    spin(80 * laps);
    assert.ok(Math.abs(heading() - start) < 0.02);
  }
});

test('a fine depth adjustment keeps the direction of a beam that rolled against the pile', () => {
  const { h, grain, held, wait, move, spin } = heldBeam();
  move(0, 0.565);
  spin(-141, 50);
  move(0.14, 0.24);
  assert.ok(h.fire.scene.touching(grain));
  const resting = basis(held());
  h.scroll(5, 0, { shiftKey: true });
  wait(35);
  move(0.14, 0.65);
  assert.ok(!h.fire.scene.touching(grain));
  basis(held()).forEach((value, i) => close(value, resting[i]));
});

function uprightSplit() {
  const h = hearth(), wait = (n: number) => { while (n--) h.step(); };
  const held = () => h.fire.scene.logs.at(-1)!;
  h.hands.select('split');
  h.press(0, 0.565, 0, 1);
  wait(12);
  for (let i = 0; i < 21; i++) { h.scroll(-100); wait(3); }
  wait(24);
  return { h, held, wait };
}

test('a fine depth adjustment keeps the same cleft face after the pile tips a split', () => {
  const { h, held, wait } = uprightSplit();
  const move = (x: number, y: number) => h.send(h.window, 'pointermove', x, y, { buttons: 1 });
  for (let i = 1; i <= 13; i++) {
    move(0.14 * i / 13, 0.565 - 0.325 * i / 13);
    h.step();
  }
  wait(24);
  assert.ok(h.fire.scene.touching(held().grain));
  const before = basis(held());
  h.scroll(5, 0, { shiftKey: true });
  move(0.152, 0.248);
  wait(12);
  move(0.14, 0.65);
  wait(55);
  assert.ok(!h.fire.scene.touching(held().grain));
  basis(held()).forEach((value, i) => close(value, before[i]));
});

function regripSplit() {
  const { h, held, wait } = uprightSplit();
  h.send(h.window, 'pointerup', 0, 0.565, { buttons: 0 });
  wait(2);
  assert.equal(h.fire.scene.pick(0.007, 0.473)!.log.grain, held().grain);
  h.press(0.007, 0.473, 0, 1);
  h.step();
  return { h, held, wait };
}

test('a first diagonal notch on a tipped split keeps the same face and depth in either event order', () => {
  const orders = [
    [[-100, 25]], [[0, 25], [-100, 0]], [[-100, 0], [0, 25]], [[0, 10], [-100, 15]],
  ];
  for (const clear of [false, true]) for (const reports of orders) {
    const { h, held, wait } = regripSplit();
    h.send(h.window, 'pointermove', 0.4, 0.22, { buttons: 1 });
    wait(clear ? 12 : 7);
    assert.ok(h.fire.scene.touching(held().grain));
    if (clear) {
      h.send(h.window, 'pointermove', 0.4, 0.65, { buttons: 1 });
      wait(2);
      assert.ok(!h.fire.scene.touching(held().grain));
    }
    const before = basis(held()), z = depth(held());
    for (const [i, [dy, dx]] of reports.entries()) {
      if (i) h.hands.between();
      h.scroll(dy, dx);
    }
    if (!clear) {
      wait(12);
      h.send(h.window, 'pointermove', 0.4, 0.65, { buttons: 1 });
    }
    wait(clear ? 44 : 60);
    assert.ok(!h.fire.scene.touching(held().grain));
    const after = basis(held());
    assert.ok(after[1] > before[1]);
    assert.ok(after.slice(3, 6).reduce((sum, v, i) => sum + v * before[3 + i], 0) > 0.99);
    close(depth(held()) - z, 0.012);
  }
});

test('small turns throughout a descent bring a rear log back on the same face', () => {
  for (const [seed, x, y, back] of [[7, 0.1, 0.252, -20], [32, -0.415, 0.291, 20]]) {
    const h = hearth();
    h.fire.scene = pile(seed);
    const wait = (n: number) => { while (n--) h.step(); };
    wait(60);
    const { log } = h.fire.scene.pick(x, y)!;
    assert.ok(depth(log) < -0.05);
    h.press(x, y, 0, 1);
    wait(2);
    for (let i = 1; i <= 32; i++) {
      h.send(h.window, 'pointermove', x, y + 0.015 * Math.min(i, 32 - i), { buttons: 1 });
      if (i > 16 && i % 2 === 0) assert.ok(h.scroll(i % 4 === 0 ? back : -20).defaultPrevented);
      h.step();
      if (i === 16) wait(20);
    }
    wait(40);
    h.send(h.window, 'pointerup', x, y, { buttons: 0 });
    wait(150);
    const rest = h.fire.scene.logs.find(l => l.grain === log.grain)!;
    assert.ok(Math.abs(depth(rest) - depth(log)) < 0.005);
    const face = basis(log).slice(3, 6);
    assert.ok(basis(rest).slice(3, 6).reduce((sum, v, i) => sum + v * face[i], 0) > 0.95);
  }
});

test('a turn during a lift or descent lets the log return to the pile and come away again', () => {
  for (const [x, y, rise, steps, from = 0] of [
    [-0.381, 0.235, 0.06, 1],
    [-0.381, 0.235, 0.27, 40],
    [-0.1, 0.252, 0.045, 1],
    [-0.381, 0.235, 0.035, 12, 0.24],
    [-0.05, 0.267, 0.035, 8, 0.24],
  ]) {
    const h = hearth();
    const wait = (n: number) => { while (n--) h.step(); };
    const move = (rise: number) => {
      h.send(h.window, 'pointermove', x, y + rise, { buttons: 1 });
      h.step();
    };
    const { log } = h.fire.scene.pick(x, y)!;
    const held = () => h.fire.scene.logs.find(l => l.grain === log.grain)!;
    assert.ok(Math.abs(depth(log)) > 0.05);
    h.press(x, y, 0, 1);
    h.step();
    if (from) {
      for (let i = 1; i <= 20; i++) move(from * i / 20);
      wait(24);
    }
    for (let i = 1; i <= steps; i++) move(from + (rise - from) * i / steps);
    assert.ok(!h.fire.scene.touching(log.grain));
    const z = depth(held());
    h.scroll(-5);
    wait(30);
    assert.ok(Math.abs(depth(held()) - z) < 0.001);
    for (let i = 1; i <= 24; i++) move(rise * (1 - i / 24));
    wait(45);
    assert.ok(Math.abs(depth(held()) - depth(log)) < 0.005);
    assert.ok(h.fire.scene.touching(log.grain));
    move(0.27);
    wait(45);
    assert.ok(Math.abs(depth(held()) - 0.015) < 0.001);
    move(0);
    wait(45);
    h.send(h.window, 'pointerup', x, y, { buttons: 0 });
    wait(60);
    assert.ok(Math.abs(depth(held()) - depth(log)) < 0.005);
    assert.ok(h.fire.scene.touching(log.grain));
  }
});

test('a lifted split keeps its face when the side wheel arrives a few steps later', () => {
  for (const steps of [3, 4]) {
    const turn = (gap: number) => {
      const { h, held, wait } = regripSplit();
      const pixel = (m: number) => Math.round(m * 1000) / 1000;
      const move = (x: number, y: number) => {
        h.send(h.window, 'pointermove', pixel(x), pixel(y), { buttons: 1 });
        h.step();
      };
      for (let i = 1; i <= 22; i++) move(0.007 + (0.4 - 0.007) * i / 22, 0.473 + (0.22 - 0.473) * i / 22);
      wait(6);
      for (let i = 1; i <= steps; i++) move(0.4, 0.22 + (0.65 - 0.22) * i / 20);
      assert.equal(h.fire.scene.touching(held().grain), steps === 3);
      const before = basis(held()), z = depth(held());
      h.scroll(-100, gap ? 0 : 25);
      if (gap) {
        wait(gap);
        assert.ok(!h.fire.scene.touching(held().grain));
        if (gap === 44) close(depth(held()), z);
        h.scroll(0, 25);
      }
      wait(50);
      const after = basis(held());
      close(Math.asin(after[1]) - Math.asin(before[1]), Math.PI / 40);
      close(depth(held()) - z, 0.012);
      h.scroll(0, -25);
      wait(2);
      h.scroll(100);
      wait(44);
      close(depth(held()), z);
      basis(held()).forEach((value, i) => close(value, before[i]));
      return after;
    };
    const diagonal = turn(0);
    for (const gap of [1, 3, 44]) turn(gap).forEach((value, i) => close(value, diagonal[i]));
  }
});

test('a reverse notch takes the face from the new support and a lift frees the depth', () => {
  const { h, held, wait } = regripSplit();
  const move = (y: number) => h.send(h.window, 'pointermove', 0.15, y, { buttons: 1 });
  move(0.65);
  wait(40);
  h.scroll(-5);
  wait(36);
  const clear = held();
  move(0.23);
  wait(38);
  const rest = held();
  assert.ok(h.fire.scene.touching(rest.grain));
  assert.ok(Math.cos(rest.roll! - clear.roll!) < 0.99);
  move(0.235);
  h.scroll(5);
  wait(2);
  move(0.65);
  wait(54);
  assert.ok(!h.fire.scene.touching(rest.grain));
  close(depth(held()), depth(clear));
  close(Math.cos(held().roll! - rest.roll!), 1);
  const heading = (l: Log) => Math.atan2(l.b[2] - l.a[2], l.b[0] - l.a[0]);
  close(heading(held()), heading(rest));
  close(Math.asin(basis(held())[1]) - Math.asin(basis(rest)[1]), Math.PI / 800);
});

test('scrolling back on a crowded pile can meet resistance but never pulls the wood forward', () => {
  const h = hearth();
  h.fire.scene = pile(7);
  const x = -0.519, y = 0.23455, grain = h.fire.scene.pick(x, y)!.log.grain;
  const held = () => h.fire.scene.logs.find(l => l.grain === grain)!;
  h.press(x, y, 0, 1);
  for (let i = 0; i < 17; i++) {
    h.scroll(0, 100);
    h.step();
  }
  for (let i = 0; i < 40; i++) h.step();
  const front = depth(held());
  for (let i = 0; i < 17; i++) {
    const before = depth(held());
    h.scroll(0, -100);
    h.step();
    assert.ok(depth(held()) <= before + 0.0001);
  }
  assert.ok(depth(held()) < front - 0.02);
});

test('a small drift back to the picked spot commits a wheel adjustment', () => {
  const h = hearth(), start = h.fire.scene.pick(0.59, 0.27)!.log;
  h.press(0.59, 0.27, 0, 1);
  h.scroll(0, -100);
  h.step();
  h.send(h.window, 'pointermove', 0.5855, 0.27, { buttons: 1 });
  h.step();
  h.send(h.window, 'pointerup', 0.59, 0.27, { buttons: 0 });
  assert.ok(depth(h.fire.scene.logs.find(l => l.grain === start.grain)!) < depth(start) - 0.005);
});

test('without capture the window still tracks a drag and releases a missed mouse-up', () => {
  for (const fresh of [true, false]) {
    const h = hearth(), before = h.fire.scene.pack(), start = fresh ? h.add : h.canvas;
    start.setPointerCapture = () => { throw new DOMException('inactive', 'NotFoundError'); };
    h.send(start, 'pointerdown', 0.59, 0.27, { button: 0, buttons: 1 });
    h.send(h.window, 'pointermove', 0.2, 0.55, { buttons: 1 });
    h.step();
    assert.ok(h.hands.busy);
    h.send(h.window, 'pointermove', 0.2, 0.55, { buttons: 0 });
    assert.ok(!h.hands.busy);
    assert.deepEqual(h.fire.scene.pack(), before);
  }
});

test('a wheel adjustment without translating is a placement, while a touch remains a tap', () => {
  for (const pointerType of ['mouse', 'touch']) {
    const h = hearth();
    h.send(h.canvas, 'pointerdown', 0.59, 0.27, { pointerType, button: 0, buttons: 1 });
    assert.equal(h.scroll(-100).defaultPrevented, pointerType === 'mouse');
    h.send(h.window, 'pointerup', 0.59, 0.27, { pointerType, buttons: 0 });
    h.step();
    h.step();
    assert.equal(h.taps(), pointerType === 'mouse' ? 0 : 1);
    assert.equal(h.hands.busy, false);
  }
});

test('cancelling Add before or after a move leaves the next keyboard activation intact', () => {
  for (const drag of [true, false]) {
    const h = hearth(), before = h.fire.scene.pack(), count = h.grains().length;
    h.send(h.add, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
    if (drag) {
      h.send(h.window, 'pointermove', 0.1, 0.55, { buttons: 1 });
      h.scroll(-100, 100);
      h.step();
    }
    h.hands.cancel();
    h.send(h.window, 'pointerup', 0.6, 0.86, { buttons: 0 });
    h.send(h.add, 'click', 0.6, 0.86, { detail: 1 });
    assert.equal(h.add.captured.size, 0);
    assert.deepEqual(h.fire.scene.pack(), before);
    h.send(h.add, 'click', 0.6, 0.86, { detail: 0 });
    assert.equal(h.grains().length, count + 1);
  }
});

test('a wheel press on wood takes that piece out at once and lets its load settle', () => {
  const h = hearth(), before = h.grains();
  const e = h.wheel(0.033, 0.244);
  assert.equal(e.defaultPrevented, true);
  assert.deepEqual(h.grains(), before.filter(g => g !== 0));
  assert.equal(h.tended.length, 1);
  // Not held: the wood ledger drops the fuel and spaces the next feed as for any removal.
  assert.equal(h.tended[0].holding, false);
  assert.equal(h.taps(), 0);
  assert.equal(h.hands.busy, false);
  // The piece it carried was resting on it and now comes down.
  const height = () => {
    const { a, b } = h.fire.scene.logs.find(l => l.grain === 3)!;
    return a[1] + b[1];
  };
  const start = height();
  assert.ok(h.fire.scene.advance(1 / 60));
  assert.ok(height() < start, `${height()} vs ${start}`);
});

test('a wheel press reaches a piece while it falls', () => {
  const h = hearth();
  h.wheel(0.033, 0.244);
  for (let i = 0; i < 4; i++) h.fire.scene.advance(1 / 60);
  const log = h.fire.scene.logs.find(l => l.grain === 3)!;
  assert.notDeepEqual(log, h.fire.scene.landing(3));
  const x = (log.a[0] + log.b[0]) / 2, y = (log.a[1] + log.b[1]) / 2 - SLANT * (log.a[2] + log.b[2]) / 2;
  assert.equal(h.fire.scene.pick(x, y)?.log.grain, 3);
  assert.equal(h.wheel(x, y).defaultPrevented, true);
  assert.ok(!h.grains().includes(3));
});

test('a wheel press leaves the fire alone off the wood, with other buttons, and with the settings open', () => {
  const miss = hearth();
  assert.equal(miss.fire.scene.pick(0, 0.85), undefined);
  assert.equal(miss.wheel(0, 0.85).defaultPrevented, false);
  for (const buttons of [5, 6]) assert.equal(miss.wheel(0.033, 0.244, buttons).defaultPrevented, false);
  assert.equal(miss.press(-0.18, 0.235, 2, 2).mouse.defaultPrevented, false);
  assert.equal(miss.tended.length, 0);
  const open = hearth(true);
  assert.equal(open.wheel(0.033, 0.244).defaultPrevented, false);
  assert.equal(open.tended.length, 0);
});

test('a wheel press never takes wood out of a hand', () => {
  for (const pointerType of ['mouse', 'touch']) {
    const h = hearth();
    h.send(h.canvas, 'pointerdown', 0.59, 0.27, { pointerType, button: 0, buttons: 1 });
    h.send(h.window, 'pointermove', 0.62, 0.4, { pointerType, buttons: 1 });
    assert.equal(h.hands.busy, true);
    const count = h.tended.length, held = h.grains();
    // A mouse chord reports both buttons. A wheel press beside a touch reports only its own.
    assert.equal(h.wheel(-0.18, 0.235, pointerType === 'mouse' ? 5 : 4).defaultPrevented, false);
    assert.equal(h.tended.length, count);
    assert.deepEqual(h.grains(), held);
    assert.equal(h.hands.busy, true);
  }
});

test('a wheel press right after a left tap lets the tap land first', () => {
  const h = hearth();
  h.press(0.59, 0.27, 0, 1);
  h.send(h.window, 'pointerup', 0.59, 0.27, { button: 0, buttons: 0 });
  const tapped = h.fire.scene.pick(0.59, 0.27)!.log.grain;
  assert.equal(h.wheel(-0.18, 0.235).defaultPrevented, true);
  assert.equal(h.taps(), 1);
  assert.equal(h.hands.busy, false);
  assert.ok(h.grains().includes(tapped));
  assert.equal(h.tended.at(-1)!.holding, false);
  assert.equal(h.grains().length, pile().logs.length - 1);
});

test('a fast drag lets go of a log in flight, and a pause before letting go lays it down', () => {
  for (const pause of [0, 12]) {
    const h = hearth(), grain = h.fire.scene.pick(0.59, 0.27)!.log.grain;
    h.send(h.canvas, 'pointerdown', 0.59, 0.27, { button: 0, buttons: 1 });
    let x = 0.59, y = 0.27;
    for (let i = 1; i <= 25; i++) {
      [x, y] = i <= 20 ? [0.59 - 0.007 * i, 0.27 + 0.0115 * i] : [x + 0.04, y + 0.004];
      h.step();
      h.send(h.window, 'pointermove', x, y, { buttons: 1 });
    }
    for (let i = 0; i < pause; i++) h.step();
    h.step();
    h.send(h.window, 'pointerup', x, y, { button: 0, buttons: 0 });
    assert.equal(h.hands.busy, false);
    const held = () => h.fire.scene.logs.find(l => l.grain === grain)!;
    const start = held().a[0];
    h.step();
    assert.equal(held().a[0] - start > 0.01, !pause);
    if (pause) continue;
    // Cancelling another drag leaves the throw where it has flown.
    h.send(h.canvas, 'pointerdown', -0.18, 0.235, { button: 0, buttons: 1 });
    for (let i = 1; i <= 3; i++) {
      h.step();
      h.send(h.window, 'pointermove', -0.18, 0.235 + 0.01 * i, { buttons: 1 });
    }
    h.step();
    const flown = h.fire.scene.logs.find(l => l.grain === grain);
    h.hands.cancel();
    assert.deepEqual(h.fire.scene.logs.find(l => l.grain === grain), flown);
  }
});

function drag(h: ReturnType<typeof hearth>, [x, y]: number[], path: number[][], release = path.at(-1)!) {
  h.send(h.canvas, 'pointerdown', x, y, { button: 0, buttons: 1 });
  for (const [px, py] of path) {
    if (!h.hands.busy) break;
    h.send(h.window, 'pointermove', px, py, { buttons: 1 });
    h.step();
  }
  h.send(h.window, 'pointerup', release[0], release[1], { button: 0, buttons: 0 });
  h.step();
}

test('a log dragged out by a side or the top goes once under half of it shows and lets go of the pointer', () => {
  for (const [dx, dy] of [[0.03, 0], [0, 0.03]]) {
    const h = hearth(), grain = h.fire.scene.pick(0.59, 0.27)!.log.grain;
    drag(h, [0.59, 0.27], Array.from({ length: 40 }, (_, i) => [0.59 + dx * i, 0.4 + dy * i]));
    assert.deepEqual(h.fire.departed, [grain]);
    assert.equal(h.hands.busy, false);
    assert.equal(h.canvas.captured.size, 0);
  }
});

test('a drag from Add can cross the edge and come back before its first tick', () => {
  for (const back of [false, true]) {
    const h = hearth(), edge = h.fire.scene.halfWidth;
    h.send(h.add, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
    const move = (x: number) => {
      h.over(x > edge ? null : h.canvas);
      h.send(h.window, 'pointermove', x, 0.7, { buttons: 1 });
    };
    move(edge - 0.01);
    h.hands.between();
    move(edge + 0.01);
    h.hands.between();
    if (back) move(edge - 0.01);
    h.step();
    assert.equal(h.hands.busy, back);
    assert.equal(h.fire.departed.length, back ? 0 : 1);
  }
});

test('a carried-out Add and the halves broken by its last blow have distinct grains', () => {
  const h = hearth(), parent = h.fire.scene.logs[0];
  const preview = h.fire.scene.fresh()!.grain;
  h.fire.depart = (scene, grain) => {
    h.fire.scene = scene.erode(parent, 0.5).remove(grain, 'hand');
  };
  h.send(h.add, 'pointerdown', 0.65, 0.87, { button: 0, buttons: 1 });
  for (const x of [0, -1]) {
    h.send(h.window, 'pointermove', x, 0.65, { buttons: 1 });
    for (let i = 0; i < 30 && h.hands.busy; i++) h.step();
  }
  assert.equal(h.fire.scene.logs.filter(l => l.source === parent.grain).length, 2);
  assert.ok(!h.grains().includes(preview));
});

test('a release far off the page goes only if the wood it carried left the picture', () => {
  const free = hearth(), grain = free.fire.scene.pick(0.59, 0.27)!.log.grain;
  free.over(null);
  drag(free, [0.59, 0.27], [[0.59, 0.35], ...Array(24).fill([1.3, 0.35])], [3, 0.35]);
  assert.deepEqual(free.fire.departed, [grain]);
  // A support moves only a little in one step. The release cancels as usual.
  const held = hearth(), before = held.fire.scene.pack();
  held.over(null);
  drag(held, [0.033, 0.244], [[0.04, 0.26]], [3, 0.26]);
  assert.deepEqual(held.fire.departed, []);
  assert.equal(held.hands.busy, false);
  assert.deepEqual(held.fire.scene.pack(), before);
});

test('wood carried over Remove goes there, wherever it is', () => {
  const h = hearth(), grain = h.fire.scene.pick(0.59, 0.27)!.log.grain;
  h.over(h.add);
  drag(h, [0.59, 0.27], [[0.59, 0.35], [3, 0.35]]);
  assert.deepEqual(h.fire.departed, []);
  assert.ok(!h.grains().includes(grain));
});

test('tapping an end nudges toward that side of the picture even after a flip', () => {
  for (const pitch of [0, Math.PI]) for (const u of [0.2, 0.8]) {
    const h = hearth();
    for (const grain of h.grains()) h.fire.scene = h.fire.scene.remove(grain);
    const log = grip(h.fire.scene.fresh()!, 0.5, [0, 0.25, 0], 0, pitch);
    h.fire.scene = h.fire.scene.place(log)!;
    for (let i = 0; i < 120; i++) h.step();
    const { a, b } = h.fire.scene.landing(log.grain)!;
    const at = (i: number) => a[i] + u * (b[i] - a[i]);
    const x = at(0), y = at(1) - SLANT * at(2);
    h.press(x, y, 0, 1);
    h.send(h.window, 'pointerup', x, y, { button: 0, buttons: 0 });
    h.step();
    const moved = h.fire.scene.logs[0];
    const centre = (a[0] + b[0]) / 2;
    assert.ok((x - centre) * ((moved.a[0] + moved.b[0]) / 2 - centre) > 0);
  }
});

test('a split standing on the pile nudges toward the tapped side of its bark', () => {
  for (const x of [-0.014, 0.014]) {
    const { h, held, wait } = uprightSplit();
    h.send(h.window, 'pointerup', 0, 0.565, { button: 0, buttons: 0 });
    wait(120);
    const log = held();
    assert.equal(h.fire.scene.pick(x, 0.45)?.log.grain, log.grain);
    h.press(x, 0.45, 0, 1);
    h.send(h.window, 'pointerup', x, 0.45, { button: 0, buttons: 0 });
    h.step();
    const centre = (log.a[0] + log.b[0]) / 2;
    assert.ok((x - centre) * ((held().a[0] + held().b[0]) / 2 - centre) > 0);
  }
});

test('a second tap nudges settling wood without lifting it through its load', () => {
  for (const [x, y] of [[-0.08, 0.122], [0.033, 0.244]]) {
    const h = hearth();
    for (let i = 0; i < 2; i++) {
      const grain = h.fire.scene.pick(x, y)!.log.grain;
      const held = () => h.fire.scene.logs.find(l => l.grain === grain)!;
      if (i) assert.equal(h.fire.scene.landing(grain), undefined);
      h.press(x, y, 0, 1);
      h.step();
      const last = held();
      const released = h.fire.scene.place(last)!;
      h.send(h.window, 'pointerup', x, y, { button: 0, buttons: 0 });
      assert.equal(held(), last);
      released.advance(1 / 60);
      h.step();
      assert.ok(Math.abs(held().a[1] - last.a[1]) < 0.01);
      const untouched = released.logs.find(l => l.grain === grain)!;
      assert.ok(Math.abs(held().a[0] - untouched.a[0]) > 0.0001);
    }
    assert.equal(h.taps(), 2);
  }
});

test('a tap on a flying log releases at the physical catch, even with an interpolated view', () => {
  for (const wait of [0, 3]) {
    const h = hearth(), log = h.fire.scene.fresh()!;
    h.fire.scene = h.fire.scene.toss(log, 1, 2, 0.5)!;
    const poses = h.fire.scene.glide(1 / 60, 0.5)!;
    Object.assign(h.fire, { shown: poses });
    const shown = poses.get(log.grain)!;
    const x = (shown.a[0] + shown.b[0]) / 2, y = (shown.a[1] + shown.b[1] - SLANT * (shown.a[2] + shown.b[2])) / 2;
    h.press(x, y, 0, 1);
    for (let i = 0; i < wait; i++) h.step();
    const held = () => h.fire.scene.logs.find(l => l.grain === log.grain)!;
    const caught = held();
    h.send(h.window, 'pointerup', x, y, { button: 0, buttons: 0 });
    assert.equal(h.taps(), 1);
    assert.equal(held(), caught);
    h.step();
    assert.equal(held().a[1] < caught.a[1], wait > 0);
  }
});

test('a drag or scroll loses its grip when the pressed log rolls out', () => {
  for (const wheel of [false, true]) {
    const h = hearth();
    const [x, y] = [-0.08, 0.122];
    const grain = h.fire.scene.pick(x, y)!.log.grain;
    h.fire.scene = h.fire.scene.nudge(grain, 0.5, 0.014);
    h.step();
    h.press(x, y, 0, 1);
    assert.ok(h.hands.busy);
    h.fire.scene = h.fire.scene.remove(grain, 'hand');
    if (wheel) h.scroll(100);
    else h.send(h.window, 'pointermove', x + 0.05, y, { buttons: 1 });
    h.step();
    assert.ok(!h.hands.busy && !h.tended.at(-1)!.holding);
    assert.ok(!h.grains().includes(grain));
  }
});

test('a tap cannot bring back a log that flew out during the press', () => {
  const h = hearth(), a = h.fire.scene.fresh()!;
  h.fire.scene = h.fire.scene.toss(a, 0, 4, 0.5)!;
  h.send(h.canvas, 'pointerdown', -0.18, 0.235, { button: 0, buttons: 1 });
  h.step();
  h.fire.scene = h.fire.scene.remove(a.grain, 'hand');
  h.send(h.window, 'pointerup', -0.18, 0.235, { button: 0, buttons: 0 });
  h.step();
  assert.equal(h.taps(), 1);
  assert.ok(!h.grains().includes(a.grain));
});

test('a tap or a hand names the wood it moves from the fire, so it keeps its heat; new wood names none', () => {
  const tap = hearth(), tapped = tap.fire.scene.pick(0.59, 0.27)!.log.grain;
  tap.send(tap.canvas, 'pointerdown', 0.59, 0.27, { button: 0, buttons: 1 });
  tap.send(tap.window, 'pointerup', 0.59, 0.27, { button: 0, buttons: 0 });
  tap.step();
  assert.equal(tap.taps(), 1);
  assert.equal(tap.tended.at(-1)!.picked, tapped);
  const hand = hearth(), held = hand.fire.scene.pick(0.59, 0.27)!.log.grain;
  drag(hand, [0.59, 0.27], [[0.59, 0.35], [0.6, 0.4]]);
  const moves = hand.tended.slice(1);
  assert.ok(moves.length > 1 && moves.every(t => t.picked === held));
  const fresh = hearth(), log = fresh.fire.scene.fresh()!;
  fresh.send(fresh.add, 'pointerdown', 0, 0.4, { button: 0, buttons: 1 });
  for (const [x, y] of [[0, 0.45], [0.1, 0.4]]) {
    fresh.send(fresh.window, 'pointermove', x, y, { buttons: 1 });
    fresh.step();
  }
  fresh.over(fresh.canvas);
  fresh.send(fresh.window, 'pointerup', 0.1, 0.4, { button: 0, buttons: 0 });
  fresh.step();
  assert.ok(fresh.grains().includes(log.grain));
  assert.ok(fresh.tended.every(t => t.picked === undefined));
});

/** Something in the hand, by default a marshmallow. */
function roasting(pointerType = 'mouse', text?: string) {
  const h = hearth();
  if (text === undefined) h.hands.select('roast');
  else h.hands.hold(text, false);
  const wait = (n: number) => { while (n--) h.step(); };
  const held = () => h.fire.treat as Marshmallow;
  const down = (x: number, y: number) => h.send(h.canvas, 'pointerdown', x, y, { pointerType, button: 0, buttons: 1 });
  // The window hears what bubbles up from the canvas.
  const bubble = (type: string, x: number, y: number, buttons: number) => {
    const e = Object.assign(new Event(type), { pointerId: 1, isPrimary: true, pointerType, buttons, ...h.at(x, y) });
    Object.defineProperty(e, 'target', { value: h.canvas });
    h.window.dispatchEvent(e);
  };
  const move = (x: number, y: number, buttons = 1) => bubble('pointermove', x, y, buttons);
  const up = (x: number, y: number) => bubble('pointerup', x, y, 0);
  const near = (x: number, y: number) => assert.ok(Math.hypot(held().x - x, held().y - y) < 0.01, `${held().x}, ${held().y}`);
  return { ...h, wait, held, down, move, up, near };
}

test('a marshmallow follows a mouse, and a finger holds it from below and leaves it there', () => {
  const m = roasting(), logs = m.fire.scene.logs;
  m.move(0.2, 0.4, 0);
  m.wait(90);
  m.near(0.2, 0.4);
  const t = roasting('touch');
  t.down(-0.2, 0.3);
  t.move(-0.1, 0.3);
  t.wait(90);
  assert.ok(Math.abs(t.held().x + 0.1) < 0.01 && t.held().y > 0.35);
  t.up(-0.1, 0.3);
  const { x, y } = t.held();
  t.wait(60);
  t.near(x, y);
  // It passes in front of the wood without touching it.
  assert.equal(m.fire.scene.logs, logs);
  assert.deepEqual([...m.tastes, ...t.tastes], []);
});

test('a tap on the marshmallow or Enter eats it and brings a fresh one, but a drag does not', () => {
  for (const pointerType of ['mouse', 'touch']) {
    const h = roasting(pointerType);
    h.wait(90);
    const { x, y } = h.held(), first = h.held();
    first.toast.fill(1);
    first.middle = 330;
    h.down(x, y);
    h.move(x + 0.2, y);
    h.up(x + 0.2, y);
    assert.equal(h.held(), first);
    h.wait(90);
    h.down(first.x, first.y);
    h.up(first.x, first.y);
    assert.deepEqual(h.tastes, ['Golden brown. Perfect.']);
    assert.ok(h.held() !== first && Math.max(...h.held().toast) === 0);
    h.key('Enter');
    assert.equal(h.tastes.length, 2);
  }
});

test('a pan of chestnuts is eaten one by one, and an empty pan brings a new one to the same place', () => {
  const h = roasting();
  h.move(0.2, 0.4, 0);
  h.hands.select('chestnuts');
  h.wait(120);
  h.near(0.2, 0.4);
  const pan = h.held();
  h.down(0.2, 0.4);
  h.up(0.2, 0.4);
  assert.deepEqual(h.tastes, ['Raw and hard.']);
  for (let i = 0; i < 5; i++) h.key('Enter');
  assert.equal(h.held(), pan);
  h.key('Enter');
  assert.equal(h.tastes.length, 7);
  assert.ok(h.held() !== pan);
  h.wait(120);
  h.near(0.2, 0.4);
  h.hands.cancel();
  assert.equal(h.held(), undefined);
});

test('a finger takes the chestnut it taps, and a click takes the best one, since the pan follows the mouse', () => {
  for (const pointerType of ['mouse', 'touch']) {
    const h = roasting(pointerType);
    h.hands.select('chestnuts');
    h.wait(120);
    const pan = h.fire.treat as unknown as Chestnuts, best = pan.nuts[0], side = pan.nuts.reduce((a, b) => b.x > a.x ? b : a);
    best.done = 1.2;
    const [x, y] = [pan.x + side.x, pan.y + 0.01 - 0.43 * side.z];
    h.down(x, y);
    h.up(x, y);
    assert.deepEqual(h.tastes, [pointerType === 'mouse' ? 'Sweet and soft. Perfect.' : 'Raw and hard.']);
    assert.ok(!pan.nuts.includes(pointerType === 'mouse' ? best : side));
  }
});

test('a tap blows out a burning marshmallow before the next one eats it', () => {
  const h = roasting();
  h.wait(90);
  const first = h.held();
  first.burning = true;
  h.key('Enter');
  assert.ok(!first.burning && h.held() === first && !h.tastes.length);
  h.key('Enter');
  assert.equal(h.tastes.length, 1);
});

test('looking away keeps the marshmallow over the fire and cancelling puts it away', () => {
  const h = roasting();
  h.wait(30);
  const first = h.held();
  h.window.dispatchEvent(new Event('blur'));
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(h.held(), first);
  h.key('ArrowRight');
  h.wait(60);
  assert.ok(h.held().goal.x > 0);
  h.hands.cancel();
  assert.equal(h.held(), undefined);
  assert.equal(h.hands.armed, undefined);
  h.wait(5);
});

test('a letter follows the hand, and a tap on it or Enter lets go of it', () => {
  for (const pointerType of ['mouse', 'touch', 'keyboard']) {
    const h = roasting(pointerType, 'Dear Santa,'), letter = h.fire.letter!, logs = h.fire.scene.logs;
    assert.equal(h.hands.armed, 'letter');
    if (pointerType === 'keyboard') {
      h.key('ArrowLeft');
      h.wait(1);
      assert.ok(letter.goal.x < 0 && letter.held);
      h.key('Enter');
    } else {
      h.down(0.2, 0.5);
      h.move(0.1, 0.5);
      h.wait(1);
      assert.ok(Math.abs(letter.goal.x - 0.1) < 0.01);
      h.up(0.1, 0.5);
      assert.ok(letter.held, 'a drag keeps it in the hand');
      // Just below the fingers there is paper.
      h.down(0.1, 0.45);
      h.up(0.1, 0.45);
    }
    assert.ok(!letter.held);
    assert.equal(h.fire.letter, letter);
    assert.equal(h.hands.armed, undefined);
    assert.equal(h.fire.scene.logs, logs);
  }
});

test('Escape takes a fresh letter back and lets go of one that burns', () => {
  const h = roasting('mouse', 'Dear Santa,');
  h.hands.rest();
  assert.ok(h.fire.letter, 'it waits while you look away');
  h.hands.cancel();
  assert.equal(h.fire.letter, undefined);
  const b = roasting('mouse', '');
  b.fire.letter!.paper[0] = 0.5;
  b.hands.cancel();
  assert.equal(b.fire.letter!.held, false);
  // When the fire reaches the hand, the hand is free again.
  const c = roasting('mouse', '');
  c.fire.letter!.drop();
  c.wait(1);
  assert.equal(c.hands.armed, undefined);
});

test('two fingers together bring the picture closer, also over wood, and a tap then lands where it shows', () => {
  for (const over of ['air', 'wood', 'wood, late']) {
    const h = hearth(), { scene } = h.fire, log = scene.logs[0], late = over === 'wood, late';
    const x = (log.a[0] + log.b[0]) / 2, y = (log.a[1] + log.b[1]) / 2 - SLANT * (log.a[2] + log.b[2]) / 2;
    const middle = h.at(over === 'air' ? 0 : x, over === 'air' ? 0.7 : y);
    const { clientWidth: w, clientHeight: tall } = h.canvas;
    const touch = (type: string, pointerId: number, dx: number, timeStamp = 0) => {
      const e = Object.assign(new Event(type, { cancelable: true }), {
        pointerId, isPrimary: pointerId === 1, pointerType: 'touch', button: 0, buttons: 1, clientX: middle.clientX + dx, clientY: middle.clientY,
      });
      Object.defineProperty(e, 'timeStamp', { value: timeStamp });
      (type === 'pointerdown' ? h.canvas : window).dispatchEvent(e);
    };
    touch('pointerdown', 1, 0);
    touch('pointerdown', 2, 60, late ? 400 : 40);
    const at = [(middle.clientX + 30) / w, middle.clientY / tall] as const, under = h.look.at(...at);
    touch('pointermove', 1, -30, 500);
    touch('pointermove', 2, 90, 500);
    while (h.look.step(1 / 60));
    assert.equal(h.hands.busy, late, over);
    assert.ok(Math.abs(h.look.zoom - (late ? 1 : 2)) < 1e-6, over);
    if (late) continue;
    h.look.at(...at).forEach((p, k) => close(p, under[k]));
    touch('pointerup', 2, 90, 600);
    touch('pointermove', 1, 0, 600);
    touch('pointerup', 1, 0, 600);
    h.step();
    assert.ok(!h.fire.gusts.length && !h.hands.busy);
    assert.equal(h.fire.scene.logs.length, scene.logs.length);
    const { left, top, span } = h.look;
    const e = { clientX: ((x / scene.halfWidth + 1) / 2 - left) / span * w, clientY: (1 - y / VIEW_HEIGHT - top) / span * tall };
    const point = h.hands.picture(e as MouseEvent);
    close(point.x, x);
    close(point.y, y);
  }
});

test('a chop held still at the edge of a close look cuts at its guide, also while the picture glides', () => {
  for (const px of [12, 948]) for (const leaving of [false, true]) {
    const h = hearth(), { look, canvas, fire } = h, { clientWidth: w, clientHeight: tall } = canvas;
    const edge = px / 960, v = 1 - 0.28 / VIEW_HEIGHT;
    const settle = (by: number, ...rest: number[]) => { look.lean(by, ...rest); while (look.step(1 / 60)); };
    settle(3, 0.5, v);
    settle(1, 0.5, v, edge - 0.5);
    const spot = { clientX: edge * w, clientY: v * tall, button: 0 }, { left, top } = look;
    h.hands.select('chop');
    h.send(canvas, 'pointerdown', 0, 0, { ...spot, buttons: 1 });
    if (leaving) look.lean(1 / 1.1, 0.5, v);
    for (let i = 0; i < 12; i++) {
      look.step(1 / 60);
      h.hands.sample();
    }
    assert.equal(look.left !== left || look.top !== top, leaving);
    assert.ok(!h.cut.hidden);
    const guide = Number(h.drawn['--u']);
    h.send(h.window, 'pointerup', 0, 0, { ...spot, buttons: 0 });
    const hit = fire.chops[0], { a, b } = hit.log;
    close(0.5 + (a[0] + chopAt(hit)! * (b[0] - a[0])) / (2 * fire.scene.halfWidth), guide);
  }
});

test('the guide of a chop keeps up on every draw of a display faster than the fire', () => {
  for (let released = 1; released <= 12; released++) {
    const h = hearth(), { look, canvas, fire } = h, { clientWidth: w, clientHeight: tall } = canvas;
    const edge = 948 / 960, v = 1 - 0.28 / VIEW_HEIGHT;
    const settle = (by: number, ...rest: number[]) => { look.lean(by, ...rest); while (look.step(1 / 60)); };
    settle(3, 0.5, v);
    settle(1, 0.5, v, edge - 0.5);
    look.lean(1, 0.5, v, 0.1);
    const spot = { clientX: edge * w, clientY: v * tall, button: 0 }, clock = new Clock();
    h.hands.select('chop');
    h.send(canvas, 'pointerdown', 0, 0, { ...spot, buttons: 1 });
    h.hands.sample();
    for (let draw = 0; draw < released; draw++) {
      if (look.step(1 / 90)) h.hands.guide();
      for (let steps = clock.take(1 / 90, 3); steps; steps--) h.hands.sample();
    }
    const guide = Number(h.drawn['--u']);
    h.send(h.window, 'pointerup', 0, 0, { ...spot, buttons: 0 });
    const hit = fire.chops[0], { a, b } = hit.log;
    close(0.5 + (a[0] + chopAt(hit)! * (b[0] - a[0])) / (2 * fire.scene.halfWidth), guide);
  }
});

test('picking up wood with a key takes the end that shows, not a middle beside the close view', () => {
  const h = hearth(), { look, fire } = h, half = fire.scene.halfWidth;
  const [log, ...rest] = fire.scene.logs.slice().sort((p, q) => Math.abs(q.b[0] - q.a[0]) - Math.abs(p.b[0] - p.a[0]));
  for (const l of rest) fire.scene = fire.scene.remove(l.grain, 'hand');
  const [near, far] = log.a[0] < log.b[0] ? [log.a, log.b] : [log.b, log.a];
  const x = near[0] - 0.12, middle = (near[0] + far[0]) / 2;
  look.lean(3, 0.5 + x / (2 * half), 1 - (near[1] - SLANT * near[2]) / VIEW_HEIGHT);
  while (look.step(1 / 60));
  // Put the view's middle just past the end of the only log.
  look.lean(1, 0.5, 0.5, 0.5 + x / (2 * half) - look.left - look.span / 2);
  while (look.step(1 / 60));
  const { left, top, span } = look;
  assert.ok(0.5 + middle / (2 * half) > left + span, 'the middle lies beside the view');
  h.hands.select('move', true);
  while (look.step(1 / 60));
  assert.deepEqual([look.left, look.top], [left, top]);
  h.key('Enter');
  assert.equal(h.hands.lifting, true);
});

test('aiming a chop with the arrows brings its guide into a close view, also at a log end beside the window', () => {
  const h = hearth(), { look, fire, canvas } = h, half = fire.scene.halfWidth;
  const [log, ...rest] = fire.scene.logs.slice().sort((p, q) => Math.abs(q.b[0] - q.a[0]) - Math.abs(p.b[0] - p.a[0]));
  for (const l of rest) fire.scene = fire.scene.remove(l.grain, 'hand');
  const [end, other] = log.a[0] < log.b[0] ? [log.a, log.b] : [log.b, log.a];
  const at = (t: number): [number, number] => {
    const [x, y, z] = end.map((e, i) => e + t * (other[i] - e));
    return [0.5 + x / (2 * half), 1 - (y - SLANT * z) / VIEW_HEIGHT];
  };
  const settle = () => { while (look.step(1 / 60)); }, [u, v] = at(0.05);
  look.lean(3, 0.5, v);
  settle();
  // Only the last centimeters of the log show at the right edge of the window.
  look.lean(1, 0.5, v, (look.left - at(0.12)[0]) / look.span + 1);
  settle();
  const spot = { clientX: (u - look.left) / look.span * canvas.clientWidth, clientY: (v - look.top) / look.span * canvas.clientHeight };
  h.hands.select('chop');
  const hover = Object.assign(new Event('pointermove'), { pointerId: 1, isPrimary: true, pointerType: 'mouse', buttons: 0, ...spot });
  Object.defineProperty(hover, 'target', { value: canvas });
  h.window.dispatchEvent(hover);
  h.hands.sample();
  h.hands.guide();
  const guide = () => Number(h.drawn['--u']) - look.left;
  assert.ok(!h.cut.hidden && guide() > look.span, 'the guide lies beside the window');
  h.key('ArrowRight');
  settle();
  h.hands.guide();
  assert.ok(!h.cut.hidden && guide() > 0 && guide() < look.span);
});

test('a tool picked with a key starts in the part of the hearth you look at, and the arrows move the picture', () => {
  for (const at of [0.03, 0.5, 0.97]) {
    const h = hearth(), { look } = h, v = 1 - 0.28 / VIEW_HEIGHT;
    const settle = () => { while (look.step(1 / 60)); };
    look.lean(3, at, v);
    settle();
    const { left, top } = look;
    for (const tool of ['chop', 'move', 'spray', 'chop'] as const) {
      h.hands.select(tool, true);
      settle();
      assert.deepEqual([look.left, look.top], [left, top], `${tool} at ${at}`);
      h.hands.select();
    }
    h.hands.select('chop', true);
    for (let i = 0; i < 40; i++) h.key(at < 0.5 ? 'ArrowRight' : 'ArrowLeft');
    settle();
    assert.ok(at < 0.5 ? look.left > left : look.left < left);
  }
});
