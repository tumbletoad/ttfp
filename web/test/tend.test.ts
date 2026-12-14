import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SLANT, VIEW_HEIGHT } from '../src/camera';
import type { Fire } from '../src/fire';
import { Life } from '../src/life';
import { axes } from '../src/poses';
import { Rng, seedOf } from '../src/rng';
import { Scene, smooth, type Log } from '../src/scene';
import { lift, tending } from '../src/tend';

function pile(seed = 17) {
  const rng = new Rng(seedOf(seed));
  new Life(rng);
  return new Scene(rng.next(), 1440, 900, 0.9);
}

const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} vs ${b}`);

test('the picked bark stays under the hand while either end swings', () => {
  const scene = pile();
  const basis = (log: Log) => {
    const b = new Float64Array(9);
    axes(b, log);
    return b;
  };
  for (const [x, y] of [[-0.18, 0.235], [0.59, 0.27], [0.033, 0.244]]) {
    const hit = scene.pick(x, y)!;
    const a = basis(hit.log);
    for (const [dx, dy, swing] of [[0, 0, 0], [0.01, 0.02, 0.008], [-0.12, 0.26, 0.019], [0.15, 0.21, -0.02]]) {
      const hand = { x: x + dx, y: y + dy };
      const held = lift(hit, hand, dy ? 1 : 0, swing);
      if (!dy) for (const end of ['a', 'b'] as const) held[end].forEach((v, k) => close(v, hit.log[end][k]));
      const b = basis(held);
      const at = held.a.map((v, i) => hit.point.reduce((sum, p, j) =>
        sum + (p - hit.log.a[j]) * (a[j] * b[i] + a[j + 3] * b[i + 3] + a[j + 6] * b[i + 6]), v));
      close(at[0], hand.x);
      close(at[1] - SLANT * at[2], hand.y);
    }
  }
});

test('lifting a support frees its load while keeping the original pile available to cancel', () => {
  const scene = pile(), before = scene.pack();
  const hit = scene.pick(0.033, 0.244)!;
  assert.equal(hit.log.grain, 0);
  const held = lift(hit, { x: -0.1, y: 0.55 }, 1, 0);
  const next = scene.carry(held, 1);
  const moving = next.logs.at(-1)!;
  assert.equal(moving.grain, 0);
  assert.ok(next.advance(1 / 60));
  assert.equal(next.logs.at(-1), moving);
  assert.notDeepEqual(next.logs.find(l => l.grain === 3), scene.landing(3));
  const released = next.place(moving)!;
  close(released.logs.at(-1)!.a[1] - SLANT * released.logs.at(-1)!.a[2], held.a[1] - SLANT * held.a[2]);
  assert.ok(released.advance(1 / 60));
  assert.ok(released.logs.at(-1)!.a[1] < held.a[1]);
  assert.deepEqual(scene.pack(), before);
});

test('a short downward pull releases a support in place, even after a pause', () => {
  const scene = pile(), hit = scene.pick(-0.08, 0.122)!;
  const before = scene.pack();
  for (const dwell of [1, 30]) {
    const held = lift(hit, { x: -0.08, y: 0.117 }, smooth(0.005 / 0.12), -0.002, undefined, scene.draw(hit.log));
    const grip = scene.carry(held, 0.018, scene);
    for (let i = 0; i < dwell; i++) grip.advance(1 / 60);
    const log = grip.logs.find(l => l.grain === hit.log.grain)!;
    const next = grip.place(log)!;
    next.advance(1 / 60);
    const released = next.logs.find(l => l.grain === log.grain)!;
    for (const end of ['a', 'b'] as const) {
      assert.ok(Math.abs(log[end][1] - hit.log[end][1]) < 0.01);
      assert.ok(Math.abs(released[end][1] - log[end][1]) < 0.01);
    }
    for (let i = 0; i < 60; i++) next.advance(1 / 60);
    assert.equal(next.advance(1 / 60), false);
    assert.deepEqual(scene.pack(), before);
  }
});

test('lifting a pinched end makes progress as its load tips off', () => {
  const scene = pile(), hit = scene.pick(-0.08, 0.122)!;
  let next = scene, log = hit.log;
  for (let i = 1; i <= 28; i++) {
    const held = lift(hit, { x: -0.08, y: 0.122 + i * 0.01 }, smooth(i / 12), 0.012, undefined, scene.draw(hit.log));
    next = next.carry(held, 0.018, scene);
    next.advance(1 / 60);
    const prior = log;
    log = next.logs.find(l => l.grain === hit.log.grain)!;
    for (const end of ['a', 'b'] as const) assert.ok(Math.abs(log[end][1] - prior[end][1]) < 0.03);
  }
  assert.ok(log.b[1] > hit.log.b[1] + 0.15);
});

// Just enough of the page for the event handlers, which are what a user drives.
class Classes extends Set<string> {
  toggle(name: string, on: boolean) { if (on) this.add(name); else this.delete(name); }
  remove(name: string) { this.delete(name); }
  contains(name: string) { return this.has(name); }
}
class Element extends EventTarget {
  classList = new Classes();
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
  let under: Element | null = canvas;
  Object.assign(globalThis, {
    window: new EventTarget(),
    document: Object.assign(new EventTarget(), { body: { classList: new Classes() }, elementFromPoint: () => under }),
  });
  const tended: { scene: Scene; holding: boolean; picked?: number }[] = [];
  let taps = 0;
  const fire = {
    scene: pile(),
    tend(scene: Scene, holding = false, picked?: number) { this.scene = scene; tended.push({ scene, holding, picked }); },
    tap() { taps++; },
    departed: [] as number[],
    depart(scene: Scene, grain: number) { this.departed.push(grain); this.scene = scene.remove(grain, 'hand'); },
  };
  const hands = tending(canvas as unknown as HTMLCanvasElement, add as unknown as HTMLButtonElement,
    () => fire as unknown as Fire, () => !open);
  const at = (x: number, y: number) => ({
    clientX: (x / fire.scene.halfWidth + 1) / 2 * canvas.clientWidth,
    clientY: (1 - y / VIEW_HEIGHT) * canvas.clientHeight,
  });
  let clock = 0;
  const send = (target: EventTarget, type: string, x: number, y: number, more: object) => {
    const e = Object.assign(new Event(type, { cancelable: true }), { pointerId: 1, isPrimary: true, pointerType: 'mouse', ...at(x, y), ...more });
    Object.defineProperty(e, 'timeStamp', { value: clock });
    target.dispatchEvent(e);
    return e;
  };
  // A browser sends the pointer event, then the compatible mouse event.
  const press = (x: number, y: number, button: number, buttons: number) => {
    const down = send(canvas, 'pointerdown', x, y, { button, buttons });
    return { down, mouse: send(canvas, 'mousedown', x, y, { button, buttons }) };
  };
  const wheel = (x: number, y: number, buttons = 4) => press(x, y, 1, buttons).mouse;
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
  return { canvas, add, over, fire, hands, tended, taps: () => taps, send, press, wheel, scroll, grains, step, window: globalThis.window };
}

const depth = (l: Log) => (l.b[2] + l.a[2]) / 2;
const rise = (l: Log) => l.b[1] - l.a[1];

test('scroll turns the picked end in place and the side wheel moves along the camera ray', () => {
  for (const [x, y] of [[-0.18, 0.235], [0.59, 0.27]]) {
    const h = hearth(), hit = h.fire.scene.pick(x, y)!;
    const held = () => h.fire.scene.logs.find(l => l.grain === hit.log.grain)!;
    h.press(x, y, 0, 1);
    h.send(h.window, 'pointermove', x, 0.5, { buttons: 1 });
    for (let i = 0; i < 40; i++) h.step();
    const a = held();
    assert.ok(h.scroll(rise(a) > 0 ? 100 : -100).defaultPrevented);
    for (let i = 0; i < 4; i++) h.step();
    const b = held();
    assert.ok(rise(a) > 0 ? rise(b) < rise(a) : rise(b) > rise(a));
    h.scroll(0, -100);
    h.step();
    const c = held();
    assert.ok(depth(c) < depth(b) && depth(c) > depth(b) - 0.025);
    close(rise(b), rise(c));
    const old = new Float64Array(9), now = new Float64Array(9);
    axes(old, hit.log);
    axes(now, c);
    const at = c.a.map((v, i) => hit.point.reduce((sum, p, j) =>
      sum + (p - hit.log.a[j]) * (old[j] * now[i] + old[j + 3] * now[i + 3] + old[j + 6] * now[i + 6]), v));
    close(at[0], x);
    close(at[1] - SLANT * at[2], 0.5);
    h.scroll(100, 0, { shiftKey: true });
    h.send(h.window, 'pointerup', x, 0.5, { button: 0, buttons: 0 });
    close(depth(held()), depth(b));
    close(rise(held()), rise(c));
    assert.equal(h.hands.busy, false);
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
  const wood = h.fire.scene.logs.at(-1)!;
  assert.equal(wood.grain, log.grain);
  assert.ok(rise(wood) > 0 && depth(wood) < 0.07);
  close((wood.a[0] + wood.b[0]) / 2, 0.1);
  close((wood.a[1] + wood.b[1]) / 2 - SLANT * depth(wood), 0.6);
  assert.ok(!h.scroll(100).defaultPrevented);
});

test('scroll stops at the walls and the pitch limit, then reverses by a fraction of a notch', () => {
  const h = hearth(), held = () => h.fire.scene.logs.at(-1)!;
  h.send(h.add, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
  h.send(h.window, 'pointermove', 0.1, 0.55, { buttons: 1 });
  for (const sign of [-1, 1]) {
    for (let i = 0; i < 10; i++) h.scroll(-sign * 10, sign * 10, { deltaMode: 2 });
    h.step();
    const edge = held();
    assert.ok(Math.max(edge.a[2], edge.b[2]) <= 0.190001 && Math.min(edge.a[2], edge.b[2]) >= -0.180001);
    assert.ok(sign * rise(edge) > 0.1 && sign * depth(edge) > 0.07);
    h.scroll(sign * 8, -sign * 8);
    h.step();
    assert.ok(sign * (rise(edge) - rise(held())) > 0);
    assert.ok(sign * (depth(edge) - depth(held())) > 0);
  }
});

test('a drawn support past the front lip stays there until scrolled back', () => {
  const h = hearth(), held = () => h.fire.scene.logs.find(l => l.grain === 0)!;
  h.press(0.033, 0.244, 0, 1);
  for (let i = 0; i < 32 && depth(held()) < 0.25; i++) {
    h.send(h.window, 'pointermove', 0.033, 0.244 + 0.01 * i, { buttons: 1 });
    h.step();
  }
  const start = depth(held());
  assert.ok(start >= 0.25);
  for (let i = 0; i < 5; i++) {
    h.scroll(0, 100);
    h.step();
    assert.ok(Math.abs(depth(held()) - start) < 0.002);
  }
  h.scroll(0, -100);
  h.step();
  assert.ok(depth(held()) < start);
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
    h.step();
    assert.equal(h.fire.scene.landing(grain) === undefined, !pause);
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

test('a release far off the page goes only if the wood it carried left the picture', () => {
  const free = hearth(), grain = free.fire.scene.pick(0.59, 0.27)!.log.grain;
  free.over(null);
  drag(free, [0.59, 0.27], [[0.59, 0.35]], [3, 0.35]);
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

test('tapping a flying log drops it from the place caught on screen', () => {
  for (const wait of [0, 3]) {
    const h = hearth(), log = h.fire.scene.fresh()!;
    h.fire.scene = h.fire.scene.toss(log, 1, 2, 0.5)!;
    const shown = h.fire.scene.glide(1 / 60, 0.5)!;
    Object.assign(h.fire, { shown });
    const x = (shown.a[0] + shown.b[0]) / 2, y = (shown.a[1] + shown.b[1] - SLANT * (shown.a[2] + shown.b[2])) / 2;
    h.press(x, y, 0, 1);
    for (let i = 0; i < wait; i++) h.step();
    h.send(h.window, 'pointerup', x, y, { button: 0, buttons: 0 });
    assert.equal(h.taps(), 1);
    const released = h.fire.scene.logs.find(l => l.grain === log.grain)!;
    for (const end of ['a', 'b'] as const) released[end].forEach((v, k) => close(v, shown[end][k]));
    assert.ok(h.fire.scene.landing(log.grain));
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
