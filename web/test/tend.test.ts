import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SLANT, VIEW_HEIGHT } from '../src/camera';
import type { Fire } from '../src/fire';
import { type Firework, Fireworks, MAX_PIECES } from '../src/fireworks';
import { Life } from '../src/life';
import { axes } from '../src/poses';
import { Rng, seedOf } from '../src/rng';
import { grip, type Hit, inFrame, Scene, type Log } from '../src/scene';
import { BENT } from '../src/solid';
import { lift, tending } from '../src/tend';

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
  dataset: { piece?: string; firework?: string } = {};
  parentElement?: { getBoundingClientRect(): object };
  blur() {}
}

function hearth(open = false, covered?: (at: { x: number; y: number }) => boolean) {
  const canvas = new Element(), bin = new Element();
  const tiles = { log: new Element(), split: new Element(), twig: new Element() };
  for (const [piece, tile] of Object.entries(tiles)) tile.dataset.piece = piece;
  // One kind in the rack at the bottom, 300 px wide.
  const kind = new Element();
  kind.dataset.firework = 'fountain';
  kind.parentElement = { getBoundingClientRect: () => ({ left: 570, right: 870, top: 820, bottom: 880 }) };
  const mark = { hidden: true, classList: new Classes(), style: { setProperty() {} } };
  const cut = { hidden: true, style: {} };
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
    chops: [] as Hit[],
    chop(hit: Hit) { this.chops.push(hit); },
    tended: false,
    bed: { at: (_x: number, _z: number) => 1 },
    tend(scene: Scene, holding = false, picked?: number) { this.scene = scene; tended.push({ scene, holding, picked }); },
    settle() { this.scene.advance(1 / 60); },
    ash: [] as [number, number][],
    tap(x: number, y: number, surface = 'wood') {
      if (surface === 'ash') this.ash.push([x, y]);
      else taps++;
    },
    breaths: [] as number[],
    blow(x: number) { this.breaths.push(x); },
    gusts: [] as number[][],
    stir(x: number, y: number, from: { x: number; y: number }) { this.gusts.push([from.x, from.y, x, y]); },
    spent(_x: number, _y: number): (() => boolean) | undefined { return undefined; },
    sweepSpent(x: number, y: number) { return this.spent(x, y)?.() ?? false; },
    strokes: [] as [string, number, number][],
    spray(tool: string, x: number, y: number) { this.strokes.push([tool, x, y]); },
    ceased: 0,
    cease() { this.ceased++; },
    fireworks: new Fireworks(seedOf(5)),
    offer(kind: Firework, x: number, y: number) { return this.fireworks.add(kind, [x, y, 0], undefined, true)?.id; },
    carry(id: number, x: number, y: number) { this.fireworks.carry(id, [x, y, 0]); },
    grab(x: number, y: number) {
      const piece = this.fireworks.pick(x, y);
      if (piece) piece.held = true;
      return piece?.id;
    },
    tossIn(kind: Firework) { return !!this.fireworks.add(kind, [0, 0.4, 0]); },
    departed: [] as number[],
    depart(scene: Scene, grain: number) { this.departed.push(grain); this.scene = scene.remove(grain, 'hand'); },
  };
  let full = 0;
  const hands = tending(canvas as unknown as HTMLCanvasElement, bin as unknown as HTMLElement,
    [...Object.values(tiles), kind] as unknown as HTMLElement[], () => fire as unknown as Fire, () => !open, (_action, _kind, blocked) => { if (blocked) full++; }, covered && (() => covered));
  const at = (x: number, y: number) => ({
    clientX: (x / fire.scene.halfWidth + 1) / 2 * canvas.clientWidth,
    clientY: (1 - y / VIEW_HEIGHT) * canvas.clientHeight,
  });
  let clock = 0;
  const send = (target: EventTarget, type: string, x: number, y: number, more: object, delay = 0) => {
    const e = Object.assign(new Event(type, { cancelable: true }), { pointerId: 1, isPrimary: true, pointerType: 'mouse', ...at(x, y), ...more });
    if (target === window && (type === 'pointermove' || type === 'wheel')) Object.defineProperty(e, 'target', { value: under });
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
    fire.scene.advance(1 / 60);
  };
  const over = (el: Element | null) => { under = el; };
  const scroll = (deltaY: number, deltaX = 0, more = {}) =>
    send(window, 'wheel', 0, 0, { deltaMode: 0, deltaX, deltaY, ...more });
  const key = (key: string, more = {}) => hands.key({ key, target: canvas, ...more } as unknown as KeyboardEvent);
  const up = (key: string) => send(window, 'keyup', 0, 0, { key });
  return { canvas, bin, tiles, rackTile: kind, get tile() { return tiles[hands.kind]; }, mark, cut, key, up, over, fire, hands, tended, taps: () => taps, full: () => full, send, press, wheel, scroll, grains, step, at, window: globalThis.window };
}

test('a chop waits for release and takes only the front piece at the last aim', () => {
  const h = hearth(), down = { pointerType: 'touch', button: 0, buttons: 1 };
  const hit = h.fire.scene.pick(0, 0.24)!;
  for (const end of ['pointercancel', 'pointerup']) {
    h.hands.select('chop');
    h.send(h.canvas, 'pointerdown', 0.2, 0.7, down);
    h.send(h.window, 'pointermove', 0, 0.24, down);
    h.hands.sample();
    assert.equal(h.fire.chops.length, 0);
    assert.ok(!h.mark.hidden && !h.cut.hidden);
    h.send(h.window, end, 0, 0.24, { ...down, buttons: 0 });
    assert.ok(!h.hands.busy && h.cut.hidden);
    assert.equal(h.hands.armed, 'chop');
  }
  assert.equal(h.fire.chops.length, 1);
  assert.equal(h.fire.chops[0].log.grain, hit.log.grain);
  assert.equal(h.fire.gusts.length, 0);
});

test('one tool choice works on two distinct logs without a trip back to the tiles', () => {
  for (const pointerType of ['mouse', 'touch']) for (const tool of ['sweep', 'chop'] as const) {
    const h = hearth(), count = h.grains().length;
    h.hands.select(tool);
    for (const x of [0, 0.32]) {
      h.send(h.canvas, 'pointerdown', x, 0.24, { pointerType, button: 0, buttons: 1 });
      h.send(h.window, 'pointerup', x, 0.24, { pointerType, button: 0, buttons: 0 });
      assert.equal(h.hands.armed, tool);
      assert.ok(!h.hands.busy);
    }
    if (tool === 'sweep') assert.equal(h.grains().length, count - 2);
    else assert.equal(new Set(h.fire.chops.map(hit => hit.log.grain)).size, 2);
  }
});

test('a keyboard chop takes one blow and leaves the selected wood unchanged', () => {
  const h = hearth();
  h.hands.select('twig');
  h.hands.select('chop', true);
  h.key('Enter');
  h.key('Enter', { repeat: true });
  h.up('Enter');
  assert.equal(h.fire.chops.length, 1);
  assert.equal(h.hands.armed, 'chop');
  assert.ok(!h.mark.hidden);
  h.key('Enter');
  h.up('Enter');
  assert.equal(h.fire.chops.length, 2);
  h.hands.addWood();
  assert.equal(h.fire.scene.logs.at(-1)!.kind, 'twig');
});

test('a mouse move waiting for a tick cannot redirect a later keyboard chop', () => {
  const cut = (when: 'sampled' | 'before K' | 'before arrow' | 'after arrow') => {
    const h = hearth();
    const hover = () => h.send(h.window, 'pointermove', 0.59, 0.27, { buttons: 0 });
    if (when === 'sampled' || when === 'before K') hover();
    if (when === 'sampled') h.hands.sample();
    h.hands.select('chop', true);
    if (when === 'before K') h.hands.sample();
    if (when === 'before arrow') hover();
    h.key('ArrowRight');
    if (when === 'after arrow') hover();
    h.hands.sample();
    h.key('Enter');
    const { log, u } = h.fire.chops[0];
    return [log.grain, u];
  };
  const intended = cut('sampled');
  assert.deepEqual(cut('before K'), intended);
  assert.deepEqual(cut('before arrow'), intended);
  assert.notDeepEqual(cut('after arrow'), intended);
});

test('a swipe stirs each stretch once, including a flick released between steps', () => {
  for (const pointerType of ['touch', 'pen']) {
    const h = hearth(), down = { pointerType, button: 0, buttons: 1 };
    h.send(h.canvas, 'pointerdown', -0.08, 0.6, down);
    h.send(h.window, 'pointermove', 0, 0.6, down);
    h.step();
    h.step();
    h.send(h.window, 'pointerup', 0.08, 0.65, { ...down, buttons: 0 });
    h.send(h.window, 'lostpointercapture', 0.08, 0.65, down);
    if (pointerType === 'pen') h.send(h.window, 'pointermove', 0.2, 0.7, { ...down, buttons: 0 });
    h.step();
    h.step();
    assert.equal(h.fire.gusts.length, 2);
    const expected = [-0.08, 0.6, 0, 0.6, 0, 0.6, 0.08, 0.65];
    h.fire.gusts.flat().forEach((value, i) => close(value, expected[i]));
  }
});

test('a tap in open air can drift a little without stirring it', () => {
  for (const pointerType of ['touch', 'pen']) {
    const h = hearth(), down = { pointerType, button: 0, buttons: 1 };
    const clientX = h.at(0, 0.6).clientX + (pointerType === 'touch' ? 9 : 5);
    for (let tap = 0; tap < 2; tap++) {
      h.send(h.canvas, 'pointerdown', 0, 0.6, down);
      h.send(h.window, 'pointermove', 0, 0.6, { ...down, clientX });
      h.step();
      h.send(h.window, 'pointerup', 0, 0.6, { ...down, clientX, buttons: 0 });
    }
    assert.deepEqual(h.fire.gusts, []);
  }
});

test('only a swipe begun in open air stirs, even when crossing wood', () => {
  for (const start of ['air', 'wood', 'cancel', 'tap', 'spray']) {
    const h = hearth(), down = { pointerType: 'touch', button: 0, buttons: 1 };
    assert.ok(h.fire.scene.pick(0, 0.24));
    if (start === 'spray') h.hands.select('water');
    h.send(h.canvas, 'pointerdown', 0, start === 'wood' ? 0.24 : 0.6, down);
    h.send(h.window, 'pointermove', 0, start === 'tap' ? 0.599 : start === 'wood' ? 0.6 : 0.24, down);
    if (start === 'cancel') h.send(h.window, 'pointercancel', 0, 0.24, down);
    if (start === 'tap') h.send(h.window, 'pointerup', 0, 0.599, { ...down, buttons: 0 });
    h.step();
    assert.equal(h.fire.gusts.length, Number(start === 'air'), start);
    assert.equal(h.fire.strokes.length, Number(start === 'spray'), start);
    assert.equal(h.tended.length > 0, start === 'wood', start);
  }
});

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
    assert.ok(h.canvas.hasPointerCapture(1));
    move(0.2);
    assert.ok(steps(5).every(x => Math.abs(x - 0.2) < 1e-9));
    // Off the coals the breath waits. Back on them it goes on.
    move(0.2, 0.6);
    assert.equal(steps(5).length, 0);
    move(0.1);
    assert.equal(steps(5).length, 5);
    // A second finger on the picture or on a tile neither takes the breath over nor ends it.
    const other = { pointerType: 'touch', pointerId: 7, isPrimary: false, button: 0 };
    for (const target of [h.canvas, h.tile]) {
      h.send(target, 'pointerdown', -0.1, 0.151, { ...other, buttons: 1 });
      move(0.15);
      const held = steps(5);
      assert.ok(held.length === 5 && held.every(x => Math.abs(x - 0.15) < 1e-9));
      h.send(h.window, 'pointerup', -0.1, 0.151, { ...other, buttons: 0 });
      h.send(target, 'click', -0.1, 0.151, { ...other, detail: 1 });
      assert.equal(steps(5).length, 5);
    }
    release(0.1);
    assert.equal(steps(60).length, 0);
    assert.deepEqual(h.fire.gusts, []);

    // After Escape nothing blows until the next press, even if it comes before the hold.
    for (const before of [5, 60]) {
      press();
      steps(before);
      h.key('Escape');
      assert.ok(!h.canvas.hasPointerCapture(1));
      move(0.1);
      assert.equal(steps(60).length, 0);
      release(0.1);
      assert.equal(h.fire.ash.length, 1);
    }

    h.hands.select('torch');
    press();
    assert.equal(steps(60).length, 0);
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
    assert.ok(!h.hands.busy && !h.canvas.hasPointerCapture(1));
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

test('keyboard placement drops one piece at the crosshair and keeps quick add instant', () => {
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

test('wood laid for you leaves the chosen kind in hand for the next piece', () => {
  const h = hearth(), count = h.grains().length;
  h.hands.select('twig', true);
  h.hands.addWood();
  assert.equal(h.hands.armed, 'twig');
  h.hands.addWood();
  assert.equal(h.grains().length, count + 2);
  assert.equal(h.fire.scene.logs.at(-1)!.kind, 'twig');
  // Placing one by hand finishes the choice, and another request still lays the same kind.
  h.key('Enter');
  assert.ok(!h.hands.armed);
  h.hands.addWood();
  assert.ok(!h.hands.armed);
  assert.equal(h.grains().length, count + 4);
  assert.equal(h.fire.scene.logs.at(-1)!.kind, 'twig');
});

test('switching back to keys reveals a hidden wood target before acting', () => {
  for (const action of ['move', 'chop', 'sweep'] as const) for (const key of ['Enter', ' ']) {
    const h = hearth(), count = h.grains().length;
    h.hands.select('move', true);
    h.hands.select(action);
    assert.ok(h.mark.hidden);
    h.key(key);
    h.key(key, { repeat: true });
    h.up(key);
    assert.ok(!h.mark.hidden && !h.hands.busy);
    assert.equal(h.fire.chops.length, 0);
    assert.equal(h.grains().length, count);
    h.key(key);
    h.up(key);
    if (action === 'chop') assert.equal(h.fire.chops.length, 1);
    else if (action === 'move') assert.ok(h.hands.lifting);
    else assert.equal(h.grains().length, count - 1);
  }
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
  assert.ok(!h.mark.hidden && !h.hands.busy);
  assert.equal(h.hands.armed, 'sweep');
});

test('a remote Sweep tap offers another aim and a second OK safely returns to its tile', () => {
  const h = hearth(), count = h.grains().length;
  let focus = 'fire';
  const exit = { focus() { focus = 'exit'; } } as HTMLElement;
  Object.assign(h.bin, { focus() { focus = 'tile'; } });
  const ok = (target: unknown) => h.hands.key({ key: 'Enter', target } as KeyboardEvent, exit);
  h.hands.select('sweep', true);
  ok(h.canvas);
  h.up('Enter');
  assert.equal(focus, 'exit');
  assert.equal(h.hands.armed, 'sweep');
  assert.ok(!h.hands.busy);
  assert.ok(ok(exit));
  assert.equal(focus, 'tile');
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
  assert.ok(!h.hands.lifting && !h.hands.busy && !h.mark.hidden);
  assert.equal(h.hands.armed, 'move');
  const moved = h.fire.scene.logs.find(l => l.grain === log.grain)!;
  assert.ok((moved.a[0] + moved.b[0]) / 2 > x + 0.15);
  assert.equal(h.tended.at(-1)?.holding, false);
  assert.equal(h.taps(), 0);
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
      assert.ok(!h.hands.busy);
      assert.equal(h.hands.armed, armed ? 'move' : undefined);
      assert.equal(h.tended.at(-1)?.picked, source.grain);
      return h.fire.scene.pack();
    }
    assert.deepEqual(drag(true), drag(false));
  }
});

test('Move takes two separate taps, and cancellation can still restore a piece in transit', () => {
  for (const cancel of [true, false]) {
    const h = hearth(), { log } = h.fire.scene.pick(0, 0.24)!;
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
    assert.ok(!h.hands.busy);
    assert.equal(h.hands.armed, cancel ? undefined : 'move');
    const moved = h.fire.scene.logs.find(l => l.grain === log.grain)!;
    if (cancel) assert.deepEqual(moved.a, log.a);
    else {
      assert.ok((moved.a[0] + moved.b[0]) / 2 < -0.3);
      const other = h.fire.scene.pick(0.32, 0.24)!;
      assert.notEqual(other.log.grain, log.grain);
      tap(0.32, 0.24);
      assert.ok(h.hands.lifting);
      tap(0.45, 0.5);
      for (let i = 0; i < 50; i++) h.step();
      assert.equal(h.tended.at(-1)?.picked, other.log.grain);
      assert.equal(h.hands.armed, 'move');
      assert.ok(!h.hands.busy);
    }
  }
});

test('repeating OK or sweeping with arrows stops the stroke but keeps Remove selected', () => {
  for (const key of ['Enter', 'ArrowRight']) {
    const h = hearth();
    const exit = { focus() { assert.fail('held sweep offered another tap'); } } as HTMLElement;
    h.hands.select('sweep', true);
    h.hands.key({ key: 'Enter', target: h.canvas } as unknown as KeyboardEvent, exit);
    h.key(key, { repeat: key === 'Enter' });
    h.up('Enter');
    assert.equal(h.hands.armed, 'sweep');
    assert.ok(!h.hands.busy);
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
  assert.ok(!h.key('Enter', { target: h.bin }) && !h.key('Tab'));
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
  assert.equal(h.hands.armed, 'sweep');
  h.hands.cancel();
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

const firstFinger = { pointerType: 'touch', button: 0, buttons: 1 };
const secondFinger = { ...firstFinger, isPrimary: false, pointerId: 2 };

test('a twist turns the wood around the first finger and a pinch sets depth without moving the grip', () => {
  const h = hearth(), held = () => h.fire.scene.logs.at(-1)!;
  const wait = () => { for (let i = 0; i < 40; i++) h.step(); };
  h.hands.select('split');
  h.send(h.canvas, 'pointerdown', 0, 0.57, firstFinger);
  h.send(h.canvas, 'pointerdown', 0.12, 0.57, secondFinger);
  const start = held(), z = depth(start);
  h.send(h.window, 'pointermove', 0, 0.69, secondFinger);
  wait();
  close(basis(held())[1], 1);
  close(depth(held()), z);
  h.send(h.window, 'pointermove', 0, 0.75, secondFinger);
  wait();
  close(depth(held()), z + 0.06);
  h.send(h.window, 'pointermove', 0, 0.65, secondFinger);
  wait();
  close(depth(held()), z - 0.04);
  close((held().a[1] + held().b[1]) / 2 - SLANT * depth(held()), 0.57);
  h.send(h.window, 'pointerup', 0, 0.65, { ...secondFinger, buttons: 0 });
  assert.ok(h.hands.busy);
  h.send(h.window, 'pointermove', 0.12, 0.57, firstFinger);
  wait();
  close(basis(held())[1], 1);
  close((held().a[0] + held().b[0]) / 2, 0.12);
  h.send(h.window, 'pointerup', 0.12, 0.57, { ...firstFinger, buttons: 0 });
  h.step();
  assert.ok(!h.hands.busy);
  assert.equal(held().grain, start.grain);
});

test('a second finger can cross, move with the first or cancel without turning the wood', () => {
  const h = hearth(), held = () => h.fire.scene.logs.at(-1)!;
  h.hands.select('twig');
  h.send(h.canvas, 'pointerdown', 0, 0.56, firstFinger);
  h.send(h.canvas, 'pointerdown', 0.12, 0.56, secondFinger);
  const start = held();
  h.send(h.window, 'pointermove', 0.06, 0.62, firstFinger);
  h.send(h.window, 'pointermove', 0.18, 0.62, secondFinger);
  h.step();
  for (const x of [0.06, -0.06, 0.18]) {
    h.send(h.window, 'pointermove', x, 0.62, secondFinger);
    h.step();
  }
  h.send(h.window, 'pointercancel', 0.18, 0.62, secondFinger);
  h.send(h.window, 'pointermove', 0.06, 0.80, secondFinger);
  for (let i = 0; i < 40; i++) h.step();
  close(depth(held()), depth(start));
  close(rise(held()), rise(start));
  assert.ok(h.hands.busy);
  h.hands.cancel();
});

test('letting go with the first finger ends the turn even while the other finger moves', () => {
  const h = hearth(), count = h.grains().length;
  h.send(h.tile, 'pointerdown', 0.6, 0.86, firstFinger);
  h.send(h.window, 'pointermove', 0, 0.6, firstFinger);
  h.send(h.canvas, 'pointerdown', 0.12, 0.6, secondFinger);
  h.send(h.window, 'pointermove', 0.12, 0.68, secondFinger);
  for (let i = 0; i < 30; i++) h.step();
  const held = h.fire.scene.logs.at(-1)!;
  assert.ok(rise(held) > 0.06);
  h.send(h.window, 'pointerup', 0, 0.6, { ...firstFinger, buttons: 0 });
  h.send(h.window, 'pointermove', 0.12, 0.5, secondFinger);
  h.send(h.window, 'pointerup', 0.12, 0.5, { ...secondFinger, buttons: 0 });
  assert.deepEqual(h.fire.scene.logs.at(-1), held);
  assert.ok(!h.hands.busy && !h.tile.captured.size);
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
    assert.ok(!h.hands.busy && !h.canvas.captured.size && !h.tile.captured.size);
  }
});

test('Quick Add follows warmer coals in Manual even when many pieces remain', () => {
  for (const mode of ['dying', 'hot', 'automatic', 'pile', 'wet centre']) {
    const h = hearth(), { fire } = h;
    if (mode !== 'pile') for (const grain of h.grains().slice(1)) fire.scene = fire.scene.remove(grain, 'hand');
    fire.tended = mode === 'automatic';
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
    h.hands.addWood();
    checkSpot(split);
  }
});

test('dragging a tile places its own kind, whatever was chosen, and a tap leaves the choice to the click', () => {
  for (const kind of ['log', 'split', 'twig'] as const) for (const use of ['tap', 'wobble', 'drag']) {
    const h = hearth(), before = h.grains().length, requested: unknown[][] = [];
    const stock = h.fire.scene.fresh.bind(h.fire.scene);
    h.fire.scene.fresh = (...args) => { requested.push(args); return stock(...args); };
    const tile = h.tiles[kind];
    h.hands.select('water');
    h.over(tile);
    h.send(tile, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1, pointerType: 'touch' });
    assert.ok(!h.hands.busy);
    if (use === 'wobble') h.send(h.window, 'pointermove', 0.58, 0.85, { buttons: 1, pointerType: 'touch' });
    if (use === 'drag') {
      h.over(h.canvas);
      h.send(h.window, 'pointermove', 0.1, 0.55, { buttons: 1, pointerType: 'touch' });
      assert.ok(h.hands.busy);
      h.step();
    }
    h.send(h.window, 'pointerup', use === 'drag' ? 0.1 : 0.6, use === 'drag' ? 0.55 : 0.86,
      { buttons: 0, pointerType: 'touch' });
    const drag = use === 'drag';
    assert.equal(h.hands.pulled, drag);
    assert.deepEqual(requested, drag ? [['hand', kind]] : []);
    assert.equal(h.grains().length, before + Number(drag));
    assert.equal(h.hands.kind, drag ? kind : 'log');
    assert.equal(h.hands.armed, drag ? undefined : 'water');
    assert.ok(!h.hands.busy);
  }
});

test('each click on a wood tile lays its own kind and puts any tool away', () => {
  const h = hearth(), count = h.grains().length;
  h.hands.select('water');
  for (const kind of ['log', 'log', 'twig', 'split', 'twig'] as const) {
    h.hands.drop(kind);
    assert.equal(h.fire.scene.logs.at(-1)!.kind ?? 'log', kind);
    assert.ok(!h.hands.armed && !h.hands.busy);
  }
  assert.equal(h.grains().length, count + 5);
  // A choice by key does not take the click for itself, and Add repeats the last kind.
  h.hands.select('log', true);
  h.hands.drop('log');
  assert.ok(!h.hands.armed && h.mark.hidden);
  h.hands.drop('twig');
  h.hands.addWood();
  assert.equal(h.grains().length, count + 8);
  assert.equal(h.fire.scene.logs.at(-1)!.kind, 'twig');
  h.fire.scene.fresh = () => undefined;
  h.hands.drop('log');
  assert.equal(h.full(), 1);
  assert.equal(h.grains().length, count + 8);
});

test('a new piece dropped on Remove or on its own tile goes back', () => {
  for (const kind of ['log', 'split', 'twig'] as const) for (const own of [false, true]) {
    const h = hearth(), before = h.fire.scene.pack(), tile = h.tiles[kind], taker = own ? tile : h.bin;
    h.send(tile, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
    h.send(h.window, 'pointermove', 0.1, 0.55, { buttons: 1 });
    h.step();
    assert.ok(tile.classList.contains('from'));
    h.over(taker);
    h.send(h.window, 'pointermove', 0.6, 0.85, { buttons: 1 });
    h.step();
    assert.ok(taker.classList.contains('target'));
    h.send(h.window, 'pointerup', 0.6, 0.85, { buttons: 0 });
    assert.ok(!h.hands.busy && !taker.classList.contains('target') && !tile.classList.contains('from'));
    assert.deepEqual(h.fire.scene.pack(), before);
  }
});

test('a spray follows one pointer and spends a dose only on a simulation step', () => {
  for (const [tool, pointerType] of [['water', 'mouse'], ['fuel', 'pen'], ['torch', 'touch']] as const) {
    const h = hearth();
    const before = h.grains();
    h.hands.select(tool);
    h.send(h.canvas, 'pointerdown', 0.033, 0.244, { button: 0, buttons: 1, pointerType });
    h.hands.between();
    // A finger first gives a second one time to land.
    for (let i = 0; i < (pointerType === 'touch' ? 6 : 0); i++) h.step();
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
  assert.ok(!h.hands.busy && !h.canvas.captured.size);
  assert.equal(h.hands.armed, 'sweep');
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

test('while the tiles are down a tap only closes them, and a hold or a stroke works', () => {
  const down = { pointerType: 'touch', button: 0, buttons: 1 }, up = { ...down, buttons: 0 };
  for (const use of ['tap', 'hold', 'stroke', 'cancel']) {
    const h = hearth(), page = document.body.classList;
    h.hands.select('water');
    page.add('tools');
    h.send(h.canvas, 'pointerdown', 0, 0.3, down);
    if (use === 'stroke') h.send(h.window, 'pointermove', 0.2, 0.3, down);
    for (let i = 0; i < (use === 'hold' ? 40 : 3); i++) h.step();
    h.send(h.window, use === 'cancel' ? 'pointercancel' : 'pointerup', use === 'stroke' ? 0.2 : 0, 0.3, up);
    for (let i = 0; i < 40; i++) h.step();
    assert.equal(h.fire.strokes.length > 0, use === 'hold' || use === 'stroke', use);
    assert.ok(!h.hands.busy);
    // Without them a tap sprays at once.
    page.remove('tools');
    const before = h.fire.strokes.length;
    h.send(h.canvas, 'pointerdown', 0, 0.3, down);
    h.send(h.window, 'pointerup', 0, 0.3, up);
    h.step();
    assert.equal(h.fire.strokes.length, before + 1, use);
  }
});

test('two fingers never use the tool in hand, whichever lands first and however they leave', () => {
  const log = [0.033, 0.244] as const, bare = [-0.6, 0.7] as const;
  for (const tool of ['sweep', 'chop', 'water', 'fuel', 'torch'] as const) for (const tiles of [false, true]) {
    for (const [a, b] of [[log, bare], [bare, log], [log, log]]) for (const end of ['pointerup', 'pointercancel']) {
      const h = hearth(), before = h.grains(), page = document.body.classList;
      const one = { pointerType: 'touch', button: 0, buttons: 1 }, two = { ...one, pointerId: 2, isPrimary: false };
      const press = (at: readonly [number, number], finger: object) => {
        h.send(h.window, 'pointerdown', ...at, finger);
        h.send(h.canvas, 'pointerdown', ...at, finger);
      };
      h.hands.select(tool);
      if (tiles) page.add('tools');
      press(a, one);
      // The first finger can start to drift before the second one lands.
      h.send(h.window, 'pointermove', a[0] + 0.004, a[1], one, 20);
      if (tool === 'sweep') h.send(h.window, 'pointermove', a[0] + 0.03, a[1], one, 20);
      h.step();
      press(b, two);
      for (let i = 1; i <= 20; i++) {
        h.send(h.window, 'pointermove', a[0] + i / 100, a[1], one);
        h.send(h.window, 'pointermove', b[0] - i / 100, b[1], two);
        h.step();
      }
      h.send(h.window, end, ...a, { ...one, buttons: 0 });
      h.send(h.window, end, ...b, { ...two, buttons: 0 });
      h.step();
      const what = `${tool} ${tiles} ${a} ${end}`;
      assert.deepEqual(h.grains(), before, what);
      assert.deepEqual([h.fire.chops.length, h.fire.strokes.length], [0, 0], what);
      assert.ok(!h.hands.busy && !h.canvas.captured.size && h.mark.hidden && h.cut.hidden, what);
      // The tool is still there for the next tap.
      assert.equal(h.hands.armed, tool, what);
      page.remove('tools');
      press(log, one);
      h.send(h.window, 'pointerup', ...log, { ...one, buttons: 0 }, 40);
      h.step();
      assert.equal(before.length - h.grains().length + h.fire.chops.length + h.fire.strokes.length, 1, what);
    }
  }
});

test('one finger removes the piece it taps, or all wood along a drag', () => {
  const finger = { pointerType: 'touch', button: 0, buttons: 1 };
  for (const use of ['tap', 'drag', 'cancel']) {
    const h = hearth(), before = h.grains(), grain = h.fire.scene.pick(0.033, 0.244)!.log.grain;
    h.hands.select('sweep');
    h.send(h.canvas, 'pointerdown', 0.033, 0.244, finger);
    if (use === 'drag') {
      h.send(h.window, 'pointermove', 0.3, 0.25, finger, 40);
      assert.deepEqual(h.grains(), before);
      h.send(h.window, 'pointermove', 0.59, 0.27, finger, 80);
      // It does not wait for the finger to lift.
      assert.ok(!h.grains().includes(grain) && h.grains().length <= before.length - 2);
    }
    h.send(h.window, use === 'cancel' ? 'pointercancel' : 'pointerup', use === 'drag' ? 0.59 : 0.033, 0.25, { ...finger, buttons: 0 }, 60);
    if (use === 'tap') assert.deepEqual(h.grains(), before.filter(g => g !== grain));
    if (use === 'cancel') assert.deepEqual(h.grains(), before);
    assert.equal(h.hands.armed, 'sweep');
    assert.ok(!h.hands.busy && !h.canvas.captured.size);
  }
});

test('no tool takes wood that something covers', () => {
  const at = { x: 0.033, y: 0.244 }, near = (p: { x: number; y: number }) => Math.abs(p.x - at.x) < 0.1 && Math.abs(p.y - at.y) < 0.1;
  for (const covered of [undefined, near]) {
    const h = hearth(false, covered), behind = h.fire.scene.pick(at.x, at.y)!.log.grain;
    // A stroke that starts and ends in the open passes behind the cover.
    h.hands.select('sweep');
    h.send(h.canvas, 'pointerdown', at.x, 0.7, { button: 0, buttons: 1 });
    h.send(h.window, 'pointermove', at.x, at.y, { buttons: 1 });
    h.send(h.window, 'pointerup', at.x, at.y, { buttons: 0 });
    assert.equal(h.grains().includes(behind), !!covered);
  }
  const h = hearth(false, near);
  h.hands.select('chop');
  h.press(at.x, 0.7, 0, 1);
  h.send(h.window, 'pointermove', at.x, at.y, { buttons: 1 });
  assert.ok(h.cut.hidden);
  h.send(h.window, 'pointerup', at.x, at.y, { buttons: 0 });
  assert.equal(h.fire.chops.length, 0);
});

test('quick add, a drag from a tile and cursor placement report when the hearth has no room', () => {
  const h = hearth();
  h.fire.scene.fresh = () => undefined;
  h.hands.addWood();
  assert.equal(h.full(), 1);
  h.hands.select('twig');
  h.press(0.033, 0.244, 0, 1);
  assert.equal(h.full(), 2);
  h.send(h.tile, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
  h.send(h.window, 'pointermove', 0.1, 0.55, { buttons: 1 });
  assert.equal(h.full(), 3);
  h.hands.select('log', true);
  h.key(' ');
  assert.equal(h.full(), 4);
  assert.ok(h.mark.hidden && !h.hands.armed);
  assert.equal(h.tended.length, 0);
});

test('a shaky press on a spent piece leaves the wood behind it alone', () => {
  for (const pointerType of ['mouse', 'pen', 'touch']) {
    const h = hearth(), before = h.grains();
    h.fire.spent = () => () => true;
    h.hands.select('sweep');
    const dx = pointerType === 'touch' ? 0.006 : 0.003;
    h.send(h.canvas, 'pointerdown', -0.18, 0.235, { pointerType, button: 0, buttons: 1 });
    h.send(h.window, 'pointermove', -0.18 + dx, 0.235 + dx, { pointerType, buttons: 1 });
    h.send(h.window, 'pointerup', -0.18, 0.235, { pointerType, buttons: 0 });
    assert.deepEqual(h.grains(), before);
    assert.ok(!h.hands.busy && !h.canvas.captured.size);
  }
});

test('a finger takes only the spent piece it went down on, once it is alone', () => {
  const at = [0.033, 0.244] as const, finger = { pointerType: 'touch', button: 0, buttons: 1 }, second = { ...finger, pointerId: 2, isPrimary: false };
  for (const use of ['tap', 'wobble', 'faded', 'drag', 'quick drag', 'second', 'pointercancel', 'covered']) {
    const h = hearth(false, use === 'covered' ? () => true : undefined), before = h.grains();
    let there = true, taken = 0;
    h.fire.spent = () => there ? () => { if (there) taken++; const was = there; there = false; return was; } : undefined;
    h.hands.select('sweep');
    h.send(h.canvas, 'pointerdown', ...at, finger);
    assert.equal(taken, 0, `${use}: landing takes nothing`);
    if (use === 'wobble') h.send(h.window, 'pointermove', at[0] + 0.012, at[1], finger, 120);
    if (use === 'faded') there = false;
    if (use === 'drag') {
      h.send(h.window, 'pointermove', 0.59, 0.27, finger, 120);
      assert.equal(taken, 1, 'a drag does not wait for release');
    }
    if (use === 'second') {
      h.send(h.window, 'pointerdown', -0.6, 0.7, second);
      h.send(h.canvas, 'pointerdown', -0.6, 0.7, second);
      h.send(h.window, 'pointermove', at[0] + 0.1, at[1], finger, 120);
    }
    const dragged = use.endsWith('drag');
    h.send(h.window, use === 'pointercancel' ? use : 'pointerup', dragged ? 0.59 : at[0], dragged ? 0.27 : at[1], { ...finger, buttons: 0 }, 50);
    assert.equal(taken, Number(dragged || use === 'tap' || use === 'wobble'), use);
    if (dragged) assert.ok(h.grains().length < before.length, 'the drag clears live wood');
    else {
      assert.deepEqual(h.grains(), before, `${use}: the wood behind stays`);
    }
    assert.ok(!h.hands.busy && !h.canvas.captured.size);
    assert.equal(h.hands.armed, 'sweep');
  }
});

test('a spent piece takes the first press and the rest of the sweep still clears live wood', () => {
  const h = hearth(), before = h.grains();
  const crossed = h.fire.scene.pick(0.033, 0.244)!.log.grain;
  let presses = 0;
  h.fire.spent = () => () => { presses++; return true; };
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
    // A mouse takes the first piece at once.
    assert.equal(h.grains().length, before.length - button);
    h.send(h.window, 'pointerup', 0.59, 0.27, { pointerType, button, buttons: 0 });
    assert.ok(!h.grains().includes(other));
    assert.ok(h.grains().length <= before.length - 3 && h.grains().length > 0);
    assert.equal(h.fire.scene.fresh()!.grain, grain);
    assert.ok(h.tended.every(t => !t.holding));
    assert.ok(!h.hands.busy && !h.canvas.captured.size);
    assert.equal(h.hands.armed, pointerType === 'touch' ? 'sweep' : undefined);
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
  assert.ok(h.fire.scene.woodInView());
  h.hands.select('sweep');
  h.send(h.canvas, 'pointerdown', edge - 0.025, 0.29, { button: 0, buttons: 1 });
  h.send(h.window, 'pointerup', edge + 0.011, 0.29, { button: 0, buttons: 0 });
  assert.ok(!h.grains().includes(end));
  assert.ok(!h.fire.scene.woodInView());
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
    } else h.over(h.bin);
    h.send(h.window, 'pointerup', 0.6, 0.86, { buttons: 0 });
    assert.ok(!h.hands.busy && !h.hands.armed && !h.canvas.captured.size);
    assert.equal(h.taps(), 0);
    assert.deepEqual(h.fire.scene.pack(), before);
    assert.equal(h.fire.scene.fresh()!.grain, grain);
  }
});

test('one reverse notch turns away from a support after several blocked turns', () => {
  const h = hearth(), held = () => h.fire.scene.logs.at(-1)!;
  h.send(h.tile, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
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
    h.send(h.tile, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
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
  h.send(h.tile, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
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

test('a new tool, press or piece right after a wheel turn starts at once and keeps the last notch', () => {
  for (const wait of [0, 1]) for (const next of ['press', 'key', 'add'] as const) {
    const h = hearth(), start = h.fire.scene.pick(0.59, 0.27)!.log, count = h.grains().length;
    h.press(0.59, 0.27, 0, 1);
    h.scroll(0, -25);
    h.send(h.window, 'pointerup', 0.59, 0.27, { buttons: 0 });
    if (wait) h.step();
    assert.ok(h.hands.busy);
    h.hands.shortcut(() => next === 'add' ? h.hands.addWood() : h.hands.select('torch', true));
    assert.ok(!h.hands.busy);
    if (next === 'press') {
      h.press(0.033, 0.244, 0, 1);
      h.send(h.window, 'pointerup', 0.033, 0.244, { buttons: 0 });
    } else if (next === 'key') {
      h.key('Enter');
      h.up('Enter');
    }
    h.step();
    assert.deepEqual(h.fire.strokes.map(s => s[0]), next === 'add' ? [] : ['torch']);
    assert.equal(h.grains().length, count + Number(next === 'add'));
    assert.ok(!h.hands.busy && !h.canvas.captured.size);
    for (let i = 0; i < 9; i++) h.step();
    assert.ok(depth(start) - depth(h.fire.scene.logs.find(l => l.grain === start.grain)!) > 0.005);
  }
});

test('a page shortcut right after a wheel turn finds the hands free', () => {
  for (const wait of [0, 1]) {
    const h = hearth();
    h.press(0.59, 0.27, 0, 1);
    h.scroll(0, -25);
    h.send(h.window, 'pointerup', 0.59, 0.27, { buttons: 0 });
    if (wait) h.step();
    assert.ok(h.hands.busy);
    assert.ok(!h.key('h'));
    assert.ok(!h.hands.busy);
  }
});

test('a new grip right after a wheel turn adjusts depth instead of nudging the piece', () => {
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

/** Holds a log under load, plays the wheel reports of each step and returns how far back the log went. */
function pushed(...steps: { side?: number; shift?: number; turn?: number }[][]) {
  const h = hearth(), x = -0.26, y = 0.275;
  const start = h.fire.scene.pick(x, y)!.log;
  h.press(x, y, 0, 1);
  for (const reports of steps) {
    for (const { side = 0, shift = 0, turn = 0 } of reports) h.scroll(turn - shift, -side, { shiftKey: !!shift });
    h.step();
  }
  for (let i = 0; i < 40; i++) h.step();
  return depth(start) - depth(h.fire.scene.logs.find(l => l.grain === start.grain)!);
}

test('turning a log under load leaves it the depth that the side wheel asked for', () => {
  // 100 pixels ask for 48 mm, in one click or in small reports.
  assert.ok(pushed([{ side: 100 }], [{ turn: 5 }]) > 0.04);
  assert.ok(pushed(...Array.from({ length: 100 }, (_, i) => [i % 2 ? { turn: 1 } : { side: 2 }])) > 0.04);
});

test('scrolling on under load never shortens a side stroke, however the browser splits the reports', () => {
  for (const stroke of [[[{ side: 100 }]], [[{ side: 100 }], [{ turn: 5 }]], [[{ side: 25 }]]]) {
    const joined = pushed(...stroke, [{ side: 25 }]);
    assert.ok(joined > pushed(...stroke, []) - 0.001);
    // Shift moves the wood a quarter as far.
    for (const split of [[{ side: 1 }, { side: 24 }], [{ side: 24 }, { side: 1 }], [{ side: 10 }, { shift: 60 }]]) {
      close(pushed(...stroke, split), joined);
    }
  }
});

test('a small correction after a rest does not send off a log that was blocked', () => {
  const moved = (seed: number, x: number, y: number, [turn, side]: number[], ...steps: number[][][]) => {
    const h = hearth();
    h.fire.scene = pile(seed);
    const grain = h.fire.scene.pick(x, y)!.log.grain;
    const at = () => depth(h.fire.scene.logs.find(l => l.grain === grain)!);
    h.press(x, y, 0, 1);
    h.scroll(turn, side);
    for (let i = 0; i < 30; i++) h.step();
    const blocked = at();
    for (const reports of steps) {
      for (const [turn, side] of reports) h.scroll(turn, side);
      h.step();
    }
    for (let i = 0; i < 40; i++) h.step();
    return Math.abs(at() - blocked);
  };
  // The turn and the side wheel, alone, in one report and in two.
  for (const reports of [[[5, 0]], [[0, 1]], [[5, 1]], [[5, 0], [0, 1]]]) {
    assert.ok(moved(3, -0.26, 0.22, [0, 400], reports) < 0.005, String(reports));
  }
  // The same after a hard turn.
  assert.ok(moved(10, -0.1, 0.18, [-400, 0], ...Array.from({ length: 30 }, () => [[-1, 0]])) < 0.005);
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

test('a fine wheel turn lifts the far end of a log carrying weight, at any pace', () => {
  for (const gap of [1, 9]) {
    const h = hearth(), x = -0.26, y = 0.275;
    const start = h.fire.scene.pick(x, y)!.log;
    h.press(x, y, 0, 1);
    assert.ok(h.fire.scene.loads().some(l => l.log.grain === start.grain && l.contacts.some(c => c.force < 0)));
    for (let i = 0; i < 5; i++) {
      h.scroll(-20);
      for (let j = 0; j < gap; j++) h.step();
    }
    for (let i = 0; i < 8; i++) h.step();
    const held = h.fire.scene.logs.find(l => l.grain === start.grain)!;
    assert.ok(rise(held) > rise(start) + 0.01);
  }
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
  h.send(h.tile, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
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
  h.send(h.tile, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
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
  h.send(h.tile, 'pointerdown', 0.56, 0.82, { button: 0, buttons: 1 });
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
  h.send(h.tile, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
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
    h.send(h.tile, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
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
  h.send(h.tile, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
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
  h.send(h.tile, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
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

test('a drag from a tile accepts both wheel axes before the first tick and leaves browser zoom alone', () => {
  const h = hearth(), log = h.fire.scene.fresh()!;
  assert.ok(!h.scroll(100).defaultPrevented);
  h.send(h.tile, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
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
  h.send(h.tile, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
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
  h.send(h.tile, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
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
  h.send(h.tile, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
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
  h.send(h.tile, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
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

test('a burst on the first move from a tile starts at the same angle across draws', () => {
  const turn = (draw: boolean) => {
    const h = hearth();
    h.send(h.tile, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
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
  h.send(h.tile, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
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

test('a wheel burst on a new log takes the long way around and the last notch can cross vertical on release', () => {
  const h = hearth(), held = () => h.fire.scene.logs.at(-1)!;
  h.send(h.tile, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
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
    h.send(h.tile, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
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
  h.send(h.tile, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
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
    const h = hearth(), before = h.fire.scene.pack(), start = fresh ? h.tile : h.canvas;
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

test('cancelling a drag from a tile before or after a move leaves the pile and the next request intact', () => {
  for (const drag of [true, false]) {
    const h = hearth(), before = h.fire.scene.pack(), count = h.grains().length;
    h.send(h.tile, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
    if (drag) {
      h.send(h.window, 'pointermove', 0.1, 0.55, { buttons: 1 });
      h.scroll(-100, 100);
      h.step();
    }
    h.hands.cancel();
    h.send(h.window, 'pointermove', 0.2, 0.5, { buttons: 1 });
    h.send(h.window, 'pointerup', 0.6, 0.86, { buttons: 0 });
    assert.ok(!h.hands.busy);
    assert.equal(h.tile.captured.size, 0);
    assert.deepEqual(h.fire.scene.pack(), before);
    h.hands.addWood();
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

test('a drag from a tile can cross the edge and come back before its first tick', () => {
  for (const back of [false, true]) {
    const h = hearth(), edge = h.fire.scene.halfWidth;
    h.send(h.tile, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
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

test('a carried-out new log and the halves broken by its last blow have distinct grains', () => {
  const h = hearth(), parent = h.fire.scene.logs[0];
  const preview = h.fire.scene.fresh()!.grain;
  h.fire.depart = (scene, grain) => {
    h.fire.scene = scene.erode(parent, 0.5).remove(grain, 'hand');
  };
  h.send(h.tile, 'pointerdown', 0.65, 0.87, { button: 0, buttons: 1 });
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

test('wood that crosses Remove stays in hand until half of it shows again or the pointer leaves the picture', () => {
  for (const out of [false, true]) {
    const h = hearth();
    for (const grain of h.grains()) h.fire.scene = h.fire.scene.remove(grain);
    const { grain } = h.fire.scene.fresh()!;
    h.fire.scene = h.fire.scene.place(grip(h.fire.scene.fresh()!, 0.5, [0, 0.25, 0]))!;
    for (let i = 0; i < 120; i++) h.step();
    // Gripped by its lower edge, the log's middle passes the top before the pointer does.
    const { a, b } = h.fire.scene.logs[0];
    let y = (a[1] + b[1]) / 2 - SLANT * (a[2] + b[2]) / 2;
    while (h.fire.scene.pick(0, y - 0.002)) y -= 0.002;
    h.press(0, y, 0, 1);
    const to = (y: number, el = h.canvas) => {
      h.over(el);
      h.send(h.window, 'pointermove', 0, y, { buttons: 1 });
      h.step();
    };
    for (let at = y; at < 0.8; at += 0.02) to(at);
    for (const at of [0.82, 0.85, 0.89]) to(at, h.bin);
    const held = () => h.fire.scene.logs.find(l => l.grain === grain)!;
    assert.ok(inFrame(held(), h.fire.scene.halfWidth) < 0.5);
    to(out ? 0.91 : 0.88);
    assert.equal(h.hands.busy, !out);
    assert.deepEqual(h.fire.departed, out ? [grain] : []);
    if (out) continue;
    for (const at of [0.8, 0.7, 0.6]) to(at);
    // From here it can leave again as usual.
    for (let at = 0.61; at < 0.895 && h.hands.busy; at += 0.01) to(at);
    assert.deepEqual(h.fire.departed, [grain]);
  }
});

test('wood carried over Remove goes there, wherever it is', () => {
  const h = hearth(), grain = h.fire.scene.pick(0.59, 0.27)!.log.grain;
  h.over(h.bin);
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
  fresh.send(fresh.tile, 'pointerdown', 0, 0.4, { button: 0, buttons: 1 });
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

test('every tap leaves one more of the chosen firework, and nothing burns or picks up wood', () => {
  for (const pointerType of ['mouse', 'touch']) {
    const h = hearth(), wood = h.fire.scene.pack();
    h.hands.load('rocket');
    assert.equal(h.hands.armed, 'firework');
    for (const [i, x] of [-0.2, 0, 0.32].entries()) {
      h.send(h.canvas, 'pointerdown', x, 0.24, { pointerType, button: 0, buttons: 1 });
      h.send(h.window, 'pointerup', x, 0.24, { pointerType, button: 0, buttons: 0 });
      h.step();
      const { pieces } = h.fire.fireworks;
      assert.equal(pieces.length, i + 1);
      assert.ok(pieces.every(p => p.kind === 'rocket' && p.state === 'ready' && !p.held));
      assert.equal(h.hands.armed, 'firework');
      assert.ok(!h.hands.busy);
    }
    assert.deepEqual(h.fire.scene.pack(), wood);
    assert.equal(h.taps(), 0);
  }
});

test('a flick throws a firework the way the hand went and a slow drag only sets it down', () => {
  for (const [stride, still] of [[0.02, 0], [0.004, 12]]) for (const pointerType of ['mouse', 'touch']) {
    const h = hearth();
    h.hands.load('cracker');
    h.send(h.canvas, 'pointerdown', -0.3, 0.5, { pointerType, button: 0, buttons: 1 });
    let x = -0.3;
    for (let i = 0; i < 10; i++) {
      h.send(h.window, 'pointermove', x += stride, 0.5, { pointerType, buttons: 1 });
      h.step();
    }
    assert.ok(h.fire.fireworks.pieces[0].held);
    for (let i = 0; i < still; i++) h.step();
    h.send(h.window, 'pointerup', x, 0.5, { pointerType, button: 0, buttons: 0 });
    h.step();
    const [piece] = h.fire.fireworks.pieces, along = (piece.va[0] + piece.vb[0]) / 2;
    assert.ok(!piece.held && h.fire.fireworks.pieces.length === 1);
    if (still) assert.ok(Math.abs(along) < 0.3, `${along}`);
    else assert.ok(along > 0.8 && along < 5, `${along}`);
  }
});

test('a cancelled throw takes its firework back, and one let go over the tiles never lands', () => {
  for (const how of ['pointercancel', 'escape', 'tiles', 'second finger']) {
    const h = hearth(), touch = { pointerType: 'touch', button: 0 };
    h.hands.load('cake');
    h.send(h.canvas, 'pointerdown', 0, 0.5, { ...touch, buttons: 1 });
    h.send(h.window, 'pointermove', 0.1, 0.5, { ...touch, buttons: 1 });
    h.step();
    assert.equal(h.fire.fireworks.pieces.length, 1);
    if (how === 'escape') h.hands.cancel();
    else if (how === 'second finger') h.send(h.canvas, 'pointerdown', -0.3, 0.5, { ...touch, buttons: 1, pointerId: 2, isPrimary: false });
    else {
      if (how === 'tiles') h.over(h.bin);
      h.send(h.window, how === 'tiles' ? 'pointerup' : how, 0.1, 0.5, { ...touch, buttons: 0 });
    }
    h.step();
    if (how === 'second finger') continue;
    assert.equal(h.fire.fireworks.pieces.length, 0, how);
    assert.ok(!h.hands.busy, how);
  }
});

test('a firework that was let go lands, whatever ends the press right after', () => {
  const ends: Record<string, (h: ReturnType<typeof hearth>) => void> = {
    escape: h => h.hands.cancel(),
    blur: h => h.send(h.window, 'blur', 0, 0),
    'pointer lost': h => h.send(h.canvas, 'lostpointercapture', 0.1, 0.5),
    'second finger': h => h.send(h.window, 'pointerdown', -0.3, 0.5, { pointerType: 'touch', button: 0, buttons: 1, pointerId: 2, isPrimary: false }),
  };
  for (const [how, end] of Object.entries(ends)) for (const pointerType of ['mouse', 'touch']) for (const from of ['tap', 'hand', 'hearth']) {
    const h = hearth(), what = `${how}, ${pointerType}, ${from}`;
    if (from === 'hearth') h.fire.fireworks.add('cracker', [0, 0.5, 0]);
    else h.hands.load('cracker');
    h.send(h.canvas, 'pointerdown', 0, 0.5, { pointerType, button: 0, buttons: 1 });
    if (from !== 'tap') {
      h.send(h.window, 'pointermove', 0.1, 0.5, { pointerType, buttons: 1 });
      h.step();
      assert.ok(h.fire.fireworks.pieces[0].held, what);
    }
    h.send(h.window, 'pointerup', 0.1, 0.5, { pointerType, button: 0, buttons: 0 });
    end(h);
    for (const steps of [0, 60]) {
      for (let i = 0; i < steps; i++) h.step();
      assert.deepEqual(h.fire.fireworks.pieces.map(p => p.held), [false], what);
      assert.equal(h.fire.fireworks.save().length, 1, what);
    }
    assert.ok(!h.hands.busy, what);
  }
});

test('a bare hand moves a firework that waits, and Remove takes it away without the wood behind it', () => {
  const h = hearth(), piece = h.fire.fireworks.add('fountain', [0, 0.62, 0])!;
  h.send(h.canvas, 'pointerdown', 0, 0.62, { button: 0, buttons: 1 });
  h.send(h.window, 'pointermove', 0.2, 0.6, { buttons: 1 });
  h.step();
  assert.ok(piece.held);
  h.send(h.window, 'pointerup', 0.2, 0.6, { button: 0, buttons: 0 });
  h.step();
  assert.ok(!piece.held);
  assert.equal(h.hands.armed, undefined);
  const wood = h.grains();
  h.hands.select('sweep');
  h.send(h.canvas, 'pointerdown', 0, 0.62, { button: 0, buttons: 1 });
  h.send(h.window, 'pointerup', 0, 0.62, { button: 0, buttons: 0 });
  assert.equal(h.fire.fireworks.pieces.length, 0);
  assert.deepEqual(h.grains(), wood);
});

test('Remove takes what shows, a firework or the wood before it, and no more in one stroke', () => {
  const hit = hearth().fire.scene.pick(0, 0.24)!, [x, , z] = hit.point, grain = hit.log.grain;
  for (const pointerType of ['mouse', 'touch']) for (const wobble of [0, 0.006]) {
    const lay = (depth: number) => {
      const h = hearth();
      h.fire.fireworks.add('cake', [x, 0.24 + SLANT * (z + depth), z + depth]);
      h.hands.select('sweep');
      return h;
    };
    const click = (h: ReturnType<typeof hearth>) => {
      h.send(h.canvas, 'pointerdown', 0, 0.24, { pointerType, button: 0, buttons: 1 });
      if (wobble) h.send(h.window, 'pointermove', wobble, 0.24, { pointerType, button: 0, buttons: 1 }, 200);
      h.send(h.window, 'pointerup', wobble, 0.24, { pointerType, button: 0, buttons: 0 });
    };
    const what = `${pointerType}, moved ${wobble}`, wood = hearth().grains();
    const before = lay(0.08);
    click(before);
    assert.equal(before.fire.fireworks.pieces.length, 0, what);
    assert.deepEqual(before.grains(), wood, `${what}: the wood behind it stays`);
    click(before);
    assert.ok(!before.grains().includes(grain), `${what}: the next press takes that`);
    const behind = lay(-0.12);
    click(behind);
    assert.ok(!behind.grains().includes(grain), what);
    if (!wobble) assert.equal(behind.fire.fireworks.pieces.length, 1, `${what}: a firework behind the wood stays`);
  }
});

test('a firework from the rack that goes back there throws nothing, and a flick from it still does', () => {
  // Pixels in the window of 1440 by 900. The rack lets the pointer through meanwhile, so what lies under it is the canvas.
  const spot = (h: ReturnType<typeof hearth>, x: number, y: number) => [(2 * x / 1440 - 1) * h.fire.scene.halfWidth, (1 - y / 900) * VIEW_HEIGHT] as const;
  for (const pointerType of ['mouse', 'touch']) for (const [x, y, lands] of [[720, 850, 0], [600, 830, 0], [720, 780, 1], [500, 850, 1], [900, 400, 1]]) {
    const h = hearth();
    h.send(h.rackTile, 'pointerdown', ...spot(h, 720, 850), { pointerType, button: 0, buttons: 1 });
    for (const y of [800, 700, 600]) {
      h.send(h.window, 'pointermove', ...spot(h, 720, y), { pointerType, buttons: 1 });
      h.step();
    }
    assert.equal(h.fire.fireworks.pieces.length, 1, 'it comes along');
    h.send(h.window, 'pointermove', ...spot(h, x, y), { pointerType, buttons: 1 });
    h.send(h.window, 'pointerup', ...spot(h, x, y), { pointerType, button: 0, buttons: 0 });
    h.step();
    assert.deepEqual(h.fire.fireworks.pieces.map(p => [p.kind, p.held]), lands ? [['fountain', false]] : [], `${pointerType} at ${x}, ${y}`);
    assert.ok(!h.hands.busy);
  }
});

test('keys lay and change fireworks, and a held key lays only one', () => {
  const h = hearth();
  h.hands.select('firework', true);
  h.key('Enter');
  h.key('Enter', { repeat: true });
  h.up('Enter');
  h.step();
  assert.equal(h.fire.fireworks.pieces.length, 1);
  const first = h.hands.charge;
  h.hands.cycle(1);
  assert.notEqual(h.hands.charge, first);
  h.key('Enter');
  h.up('Enter');
  h.step();
  assert.deepEqual(h.fire.fireworks.pieces.map(p => p.kind), [first, h.hands.charge]);
  h.hands.cycle(-1);
  assert.equal(h.hands.charge, first);
});

test('the wheel changes the firework a notch at a time while the tool is out, and turns no wood', () => {
  const h = hearth(), wood = h.fire.scene.pack();
  h.hands.load('cracker');
  h.send(h.window, 'wheel', 0, 0.4, { deltaMode: 0, deltaX: 0, deltaY: 100 }, 500);
  assert.equal(h.hands.charge, 'bigcracker');
  h.send(h.window, 'wheel', 0, 0.4, { deltaMode: 0, deltaX: 0, deltaY: -100 }, 500);
  assert.equal(h.hands.charge, 'cracker');
  // A trackpad sends many small steps at once.
  for (let i = 0; i < 6; i++) h.send(h.window, 'wheel', 0, 0.4, { deltaMode: 0, deltaX: 0, deltaY: 12 }, 40);
  assert.equal(h.hands.charge, 'bigcracker');
  assert.deepEqual(h.fire.scene.pack(), wood);
});

test('a hearth full of fireworks says so and takes no more', () => {
  const h = hearth();
  h.hands.load('cracker');
  for (let i = 0; i < MAX_PIECES + 3; i++) {
    h.send(h.canvas, 'pointerdown', 0, 0.5, { button: 0, buttons: 1 });
    h.send(h.window, 'pointerup', 0, 0.5, { button: 0, buttons: 0 });
    h.step();
  }
  assert.equal(h.fire.fireworks.pieces.length, MAX_PIECES);
  assert.equal(h.full(), 3);
  assert.equal(h.hands.armed, 'firework');
});

test('one that lies too cool to light says so once', () => {
  const h = hearth();
  h.hands.load('cracker');
  h.send(h.canvas, 'pointerdown', 0, 0.5, { button: 0, buttons: 1 });
  h.send(h.window, 'pointerup', 0, 0.5, { button: 0, buttons: 0 });
  const stone = { half: 0.7, floor: () => 0.14, press: () => undefined, heat: () => 400, blast() {}, thud() {} };
  const wait = (seconds: number) => { for (let i = 0; i < 60 * seconds; i++) { h.step(); h.fire.fireworks.step(stone); } };
  wait(3);
  assert.equal(h.full(), 0, 'give it time to catch');
  wait(5);
  assert.equal(h.full(), 1);
  wait(20);
  assert.equal(h.full(), 1, 'once is enough');
});
