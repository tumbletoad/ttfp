import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SLANT, VIEW_HEIGHT } from '../src/camera';
import type { Fire } from '../src/fire';
import { Life } from '../src/life';
import { axes } from '../src/poses';
import { Rng, seedOf } from '../src/rng';
import { grip, Scene, type Log } from '../src/scene';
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
    for (const [dx, dy] of [[0, 0], [0.01, 0.02], [-0.12, 0.26], [0.15, 0.21]]) {
      const hand = { x: x + dx, y: y + dy };
      const held = lift(hit, hand, false);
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
  return { canvas, add, over, fire, hands, tended, taps: () => taps, send, press, wheel, scroll, grains, step, at, window: globalThis.window };
}

const depth = (l: Log) => (l.b[2] + l.a[2]) / 2;
const rise = (l: Log) => l.b[1] - l.a[1];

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
    const old = new Float64Array(9), now = new Float64Array(9);
    axes(old, hit.log);
    axes(now, c);
    const at = c.a.map((v, i) => hit.point.reduce((sum, p, j) =>
      sum + (p - hit.log.a[j]) * (old[j] * now[i] + old[j + 3] * now[i + 3] + old[j + 6] * now[i + 6]), v));
    close(at[0], x);
    close(at[1] - SLANT * at[2], 0.5);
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

test('scroll stops at the walls and the pitch limit, then reverses by a fraction of a notch', () => {
  const h = hearth(), held = () => h.fire.scene.logs.at(-1)!;
  h.send(h.add, 'pointerdown', 0.6, 0.86, { button: 0, buttons: 1 });
  h.send(h.window, 'pointermove', 0.1, 0.55, { buttons: 1 });
  for (const sign of [-1, 1]) {
    for (let i = 0; i < 10; i++) h.scroll(-sign * 10, sign * 10, { deltaMode: 2 });
    for (let i = 0; i < 40; i++) h.step();
    const edge = held();
    assert.ok(Math.max(edge.a[2], edge.b[2]) <= 0.190001 && Math.min(edge.a[2], edge.b[2]) >= -0.180001);
    assert.ok(sign * rise(edge) > 0.1 && sign * depth(edge) > 0.07);
    h.scroll(sign * 8, -sign * 8);
    for (let i = 0; i < 40; i++) h.step();
    assert.ok(sign * (rise(edge) - rise(held())) > 0);
    assert.ok(sign * (depth(edge) - depth(held())) > 0);
  }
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
