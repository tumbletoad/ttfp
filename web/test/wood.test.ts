import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EmberBed } from '../src/bed';
import { SLANT } from '../src/camera';
import { kilograms } from '../src/solid';
import { DT } from '../src/grid';
import { gasPerMeter, Life } from '../src/life';
import { Rng, seedOf } from '../src/rng';
import { FIRST_FRESH, grip, inFrame, Scene, type Stock } from '../src/scene';
import { chopAt, Wood } from '../src/wood';

/** Let the tender finish within the second, as a quiet fire does. */
function tended(wood: Wood, scene: Scene, seconds: number): Scene {
  let next = wood.tend(scene, seconds);
  for (let i = 1; i < 60 && next === scene; i++) next = wood.proceed(scene, false);
  return next;
}

/** The second from `from` at which the tender first adds a piece, tending once a second until `to`. */
function fedBy(wood: Wood, scene: Scene, from: number, to: number): number | undefined {
  for (let t = from; t < to; t++) {
    const next = tended(wood, scene, t);
    if (next.nextGrain !== scene.nextGrain) return t;
    if (next !== scene) for (let i = 0; i < 60; i++) next.advance(DT);
    scene = next;
    wood.layout(scene, false, t);
  }
}

function hearth(seed = 77) {
  const rng = new Rng(seedOf(seed));
  const wood = new Wood(new Life(rng).patches);
  const scene = new Scene(rng.next(), 320, 1200, 0.9);
  wood.layout(scene);
  return { wood, scene };
}

const reference = 0.001 * gasPerMeter(0.6);

function freshWood(radius = 0.045, split = false) {
  const { wood, scene } = hearth();
  const empty = scene.remove(scene.logs[0].grain).fit(1440, 900);
  const pile = empty.place({ ...empty.fresh()!, a: [-0.135, 0.15, 0], b: [0.135, 0.15, 0],
    ra: radius, rb: radius, cuts: split ? 2 : 0, girth: [1, 1, 1, 1] })!;
  wood.layout(pile);
  const log = pile.logs[0];
  return { wood, pile, log, parts: wood.material(log.grain).parts };
}

test('the probe distinguishes drying, burning and a splash without rewriting an earlier reading', () => {
  const { wood, parts, log } = freshWood();
  const { owner } = parts[0];
  const fresh = wood.conditions();
  let drying = false;
  for (let i = 0; i < 16 / DT; i++) {
    wood.step(10 + i * DT, 0.6, reference, 0);
    if (wood.conditions()[owner] === 'drying') drying = true;
  }
  assert.ok(drying);
  const lit = wood.conditions();
  wood.spray('water', { log, u: 0, point: log.a });
  assert.equal(wood.conditions()[owner], 'wet');
  assert.equal(lit[owner], 'burning');
  assert.equal(fresh[owner], 'moist');
});

test('a fresh face dries before giving gas, faster on hotter coals and with less wood behind it', () => {
  function firstGas(radius: number, heat: number, split = false, reach = 0.6) {
    const { wood } = freshWood(radius, split);
    wood.bedHeat = () => heat;
    for (let i = 0; i < 60 / DT; i++) {
      if (wood.step(10 + i * DT, reach, reference, 0) > 0) return i * DT;
    }
    return Infinity;
  }
  const log = firstGas(0.045, 1), split = firstGas(0.03, 1, true), twig = firstGas(0.01, 1);
  assert.ok(twig > 0 && twig < split && split < log);
  // Even a slightly narrower round has more wood behind its face.
  assert.ok(split < firstGas(0.025, 1));
  assert.ok(log > 5 && log < 15);
  const weak = firstGas(0.045, 0.5);
  assert.ok(weak > 2 * log && weak < 60);
  assert.ok(Number.isFinite(firstGas(0.025, 0.4, true)));
  assert.equal(firstGas(0.025, 0.4), Infinity);
  assert.equal(firstGas(0.045, 0.25), Infinity);
  assert.equal(firstGas(0.01, 0), Infinity);
  assert.equal(firstGas(0.01, 1, false, 0), Infinity);
});

test('hand kindling catches first and the tender brings fuller splits and twigs', () => {
  for (const seed of [3, 7, 17, 53]) {
    const light = (stock: Stock, by: 'hand' | 'tender' = 'hand') => {
      const { wood, scene } = hearth(seed);
      let empty = scene;
      for (const l of scene.logs) empty = empty.remove(l.grain, 'hand');
      // Give each piece the same landing over the hot centre.
      const log = empty.fresh(by, stock)!;
      const pile = empty.add(log)!;
      wood.layout(pile, false, 10);
      const fuel = wood.material(log.grain).parts.reduce((sum, p) => sum + p.capacity, 0);
      for (let i = 0; i < 30 / DT; i++) {
        const t = 10 + i * DT;
        if (pile.advance(DT)) wood.layout(pile, false, t);
        if (wood.step(t, pile.reach(0.9), reference, 0) > 0) return { fuel, mass: empty.mass(log), i };
      }
      assert.fail(`${stock} did not catch on seed ${seed}`);
    };
    const twig = light('twig'), split = light('split'), log = light('log');
    assert.ok(twig.i > 0 && twig.i < split.i && split.i < log.i);
    const kindling = light('twig', 'tender'), branch = light('branch', 'tender');
    assert.ok(kindling.fuel > 1.25 * twig.fuel && branch.fuel > kindling.fuel);
    assert.ok(branch.fuel < split.fuel && split.fuel < log.fuel);
    const chunk = light('split', 'tender');
    assert.ok(split.mass < chunk.mass && chunk.mass < log.mass && split.i < chunk.i);
  }
});

test('a close addition shields the fire at first, then catches from it and contributes gas', () => {
  function stack(gap: number) {
    const { wood, pile, log } = freshWood();
    for (let i = 0; i < 20 / DT; i++) wood.step(10 + i * DT, 0.6, reference, 0);
    const top = grip({ ...log, grain: pile.nextGrain }, 0.5, [0, log.a[1] + 2 * log.ra + gap, 0]);
    wood.layout(pile.place(top)!);
    wood.bedHeat = () => 0;
    const parts = wood.material(top.grain).parts;
    let caught = Infinity, first = 0, last = 0;
    for (let i = 0; i < 40 / DT; i++) {
      last = wood.step(30 + i * DT, 0.6, reference, 0);
      if (!i) first = last;
      if (caught === Infinity && parts.some(p => p.spent > 0)) caught = i * DT;
    }
    return { first, last, caught };
  }
  const close = stack(0.015), above = stack(0.07), far = stack(0.155);
  assert.ok(close.first < above.first && above.first < far.first);
  assert.ok(close.caught > 0 && close.caught < above.caught && above.caught < 40);
  assert.equal(far.caught, Infinity);
  assert.ok(close.last > 1.5 * far.last);
});

test('regripping during drying or burning cannot change ignition or give extra gas', () => {
  function burn(shuffle: boolean) {
    const { wood, pile, log, parts } = freshWood();
    const stock = parts.reduce((n, p) => n + p.left, 0);
    let gas = 0;
    for (let i = 0; i < 25 / DT; i++) {
      const t = 10 + i * DT;
      if (shuffle && i % 30 === 0) {
        const held = pile.hold(log, 0.5);
        wood.layout(held, true, t);
        const back = held.place(log)!;
        wood.release(back, t);
        wood.layout(back, false, t);
      }
      gas += wood.step(t, 0.6, reference, 0) * DT;
    }
    assert.ok(gas > 0 && Math.abs(stock - gas - parts.reduce((n, p) => n + p.left, 0)) < 1e-10);
    return { gas, data: wood.data };
  }
  assert.deepEqual(burn(true), burn(false));
});

test('a chop divides fresh wood at the guide, preserving fuel and the two different faces', () => {
  const { wood, pile, log, parts } = freshWood(0.025);
  const hit = { log, u: 0.36, point: log.a };
  wood.spray('torch', { ...hit, u: 0 });
  wood.spray('water', { ...hit, u: 1 });
  const left = parts.reduce((sum, s) => sum + s.left, 0);
  const cut = chopAt(hit)!;
  assert.equal(cut, hit.u);
  assert.ok(chopAt({ ...hit, u: 0 })! >= 0.07 / 0.27);
  const next = wood.chop(pile, hit, 3);
  assert.ok(next instanceof Scene);
  assert.equal(next.logs.length, 2);
  const [a, b] = next.logs;
  assert.ok(Math.abs((a.b[0] - a.a[0]) / (log.b[0] - log.a[0]) - cut) < 1e-6);
  assert.ok(a.source === log.grain && b.source === log.grain);
  wood.layout(next);
  const pieces = next.logs.flatMap(l => wood.material(l.grain).parts);
  assert.ok(Math.abs(left - pieces.reduce((sum, s) => sum + s.left, 0)) < 1e-10);
  assert.ok(pieces[0].kelvin > 900 && pieces[0].damp === 0);
  assert.ok(pieces[5].kelvin === 300 && pieces[5].damp > 0);
  assert.equal(wood.chop(next, { log: a, u: 0.5, point: a.b }, 4), 'short');
  next.advance(DT);
  assert.ok(next.logs[1].a[0] > next.logs[0].b[0], 'the two cut faces move apart');
});

test('burning wood flares up where it breaks, pays for it and calms down', () => {
  const burn = (breaks: boolean, kelvin?: number) => {
    const { wood, pile, log } = freshWood();
    let scene = pile, t = 10;
    const run = (seconds: number) => {
      let gas = 0;
      for (let i = 0; i < seconds / DT; i++, t += DT) gas += DT * wood.step(t, 0.6, reference, 0);
      return gas;
    };
    const left = () => scene.logs.flatMap(l => wood.material(l.grain).parts).reduce((sum, s) => sum + s.left, 0);
    if (!kelvin) run(120);
    if (breaks) wood.layout(scene = wood.chop(scene, { log, u: 0.5, point: log.a }, t) as Scene);
    const before = left(), first = run(2), next = run(18), later = run(5);
    assert.ok(Math.abs(before - left() - first - next - later) < 1e-9);
    return { first, later };
  };
  const whole = burn(false), broken = burn(true);
  assert.ok(broken.first > 3 * whole.first, `${broken.first} against ${whole.first}`);
  assert.ok(Math.abs(broken.later / whole.later - 1) < 0.3, `${broken.later} against ${whole.later}`);
  assert.equal(burn(true, 300).first, 0, 'cold wood has no gas to let out');
});

test('a cut conserves residual moisture and keeps a burning end dry', () => {
  const { wood, pile, log, parts } = freshWood();
  wood.bedHeat = x => x < -0.01 ? 1 : 0;
  for (let i = 0; i < 15 / DT; i++) wood.step(10 + i * DT, 0.6, reference, 0);
  assert.ok(parts[0].spent > 0 && parts[2].moisture > 0);
  pile.crack = { grain: log.grain, cut: 5 / 12, ratio: 2 };
  const broken = wood.proceed(pile, true, 25);
  wood.layout(broken);
  const pieces = broken.logs.flatMap(l => wood.material(l.grain).parts);
  assert.equal(pieces.length, 6);
  assert.equal(pieces[0].moisture, 0);
  assert.ok(pieces[5].moisture > 0);
  const water = (ps: typeof parts) => ps.reduce((n, p) => n + p.moisture, 0);
  assert.ok(Math.abs(water(parts) - water(pieces)) < 1e-10);
});

test('the last volatile stock tapers to charcoal even on a hot face with a steady supply', () => {
  function rate(fill: number, supply = reference) {
    const { wood, parts } = freshWood();
    for (const p of parts) {
      p.kelvin = 1000;
      p.moisture = 0;
      p.left = p.capacity * fill;
    }
    return wood.step(30, 0.6, supply, 0);
  }
  const full = rate(1), half = rate(0.5), low = rate(0.2), coal = rate(0.04);
  assert.ok(full > half && half > low && low > coal && coal > 0);
  assert.ok(half > full * 0.6 && coal < full * 0.1);
  assert.equal(rate(1, 0), 0);
  assert.equal(rate(1, reference / 2), full / 2);
});

test('removing the last split keeps the bed empty, adding one lets it catch gradually', () => {
  const { wood, scene } = hearth();
  const empty = scene.remove(scene.logs[0].grain).fit(1440, 900);
  wood.layout(empty);
  assert.equal(wood.tend(empty, 3600), empty);
  assert.equal(wood.step(3600, empty.bedHalf, 0.08, 0), 0);
  const fresh = empty.place(grip(empty.fresh()!, 0.5, [0, 0.3, 0]))!;
  for (let i = 0; i < 60; i++) fresh.advance(DT);
  wood.layout(fresh);
  assert.equal(wood.step(3601, fresh.bedHalf, 0.08, 0), 0);
  for (let i = 1; i < 600; i++) wood.step(3601 + i * DT, fresh.bedHalf, 0.08, 0);
  assert.ok(wood.step(3611, fresh.bedHalf, 0.08, 0) > 0);
});

test('Add wood on an empty narrow bed lets the first piece catch from cold', () => {
  const { wood, scene } = hearth();
  const empty = scene.remove(scene.logs[0].grain);
  wood.layout(empty);
  const added = empty.add(empty.fresh()!)!;
  assert.equal(added.logs.length, 1);
  wood.layout(added);
  assert.equal(wood.step(65, added.bedHalf, 0.08, 0), 0);
  for (let i = 1; i < 600; i++) {
    if (added.advance(DT)) wood.layout(added);
    wood.step(65 + i * DT, added.bedHalf, 0.08, 0);
  }
  assert.ok(wood.step(75, added.bedHalf, 0.08, 0) > 0);
});

test('widening reveals partly burned wood and keeps a fresh addition cold', () => {
  const { wood, scene } = hearth();
  wood.step(8, 1, 0.08, 0);
  const heat = wood.data[4];
  const wide = scene.fit(1440, 900);
  const hand = wide.fresh()!;
  wood.layout(wide.place(hand)!, false, 8);
  assert.equal(wood.data[4], heat);
  assert.ok(wide.logs.length > scene.logs.length);
  for (const log of wide.logs.slice(scene.logs.length)) {
    const at = 4 + 12 * wood.slot(log.grain);
    assert.equal(wood.data[at], 730);
    assert.ok(wood.data[at + 3] > 0);
  }
  const at = 4 + 12 * wood.slot(hand.grain);
  assert.deepEqual([...wood.data.slice(at, at + 4)], [300, 0, 0, 0]);
});

test('the surface tracks the share burned from each section, including the opening and a departing log', () => {
  const { wood, scene } = hearth();
  const grain = scene.logs[0].grain;
  const { parts } = wood.material(grain);
  const remaining = () => parts.reduce((sum, p) => sum + p.capacity * (1 - wood.data[4 * p.owner + 3]), 0);
  const opening = remaining();
  assert.ok(Math.abs(opening - parts.reduce((sum, p) => sum + p.initial, 0)) < 1e-6);
  let spent = 0;
  for (let i = 0; i < 600; i++) spent += wood.step(5 + i * DT, 1, 2, 0) * DT;
  assert.ok(spent > 0 && spent < opening);
  assert.ok(Math.abs(remaining() + spent - opening) < 1e-6);
  const { state } = wood.remnant(grain)!;
  parts.forEach((p, i) => assert.equal(state[4 * i + 3], Math.fround(1 - p.left / p.capacity)));
});

test('a hot Add preview keeps its heat only if placed, even on an immediate retry', () => {
  for (const cancel of [true, false]) {
    const { wood, scene } = hearth();
    const empty = scene.remove(scene.logs[0].grain).fit(1440, 900);
    wood.layout(empty);
    const log = grip(empty.fresh()!, 0.5, [0, 0.07, 0]);
    wood.layout(empty.hold(log, 0.5), true);
    for (let i = 0; i < 10 / DT; i++) wood.step(10 + i * DT, empty.bedHalf, 0.08, 0);
    const start = 4 + 12 * wood.slot(log.grain);
    const hot = wood.data[start], dose = wood.data[start + 3];
    assert.ok(dose > 0);
    assert.ok(hot > 600);
    if (cancel) wood.release(empty, 20);
    const placed = empty.place(log)!;
    wood.release(placed, 20);
    wood.layout(placed);
    const placedAt = 4 + 12 * wood.slot(log.grain);
    assert.equal(wood.data[placedAt], cancel ? 300 : hot);
    assert.equal(wood.data[placedAt + 3], cancel ? 0 : dose);
    assert.equal(wood.step(20, empty.bedHalf, 0.08, 0) === 0, cancel);
  }
});

test('an Add piece that leaves before it is held costs the tender no feed', () => {
  const refill = (leaves: boolean) => {
    const rng = new Rng(seedOf(53));
    const wood = new Wood(new Life(rng).patches);
    const scene = new Scene(rng.next(), 1440, 900, 0.9);
    wood.layout(scene);
    if (leaves) {
      // Fire.depart releases the hand, then lays out the scene that still carries the piece.
      const away = scene.hold(scene.fresh()!, 0.5);
      wood.release(away, 0);
      wood.layout(away);
    }
    wood.layout(scene, false, 1);
    wood.step(2, 1, 1e6, 0);
    let s = wood.tend(scene, 3);
    for (let t = 4; t < 4000; t++) {
      wood.layout(s, false, t);
      s = tended(wood, s, t);
    }
    return s.logs.length;
  };
  assert.equal(refill(true), refill(false));
});

test('cancelling Add during a natural vacancy still lets the tender refill it', () => {
  const { wood, scene } = hearth();
  wood.step(5, 1, 1e6, 0);
  const empty = wood.tend(scene, 6);
  wood.layout(empty);
  wood.layout(empty.hold(empty.fresh()!, 0.5), true);
  wood.release(empty, 6);
  wood.layout(empty);
  assert.equal(tended(wood, empty, 8).logs.length, 1);
});

test('burnt wood is announced with its glowing state, leaves its last stock in the coals and its replacement starts cold', () => {
  const { wood, scene } = hearth();
  // Exhaust an identical piece to measure the opening stock.
  const stock = hearth().wood.step(5, 1, 1e6, 0) * DT;
  let spent = 0;
  for (let i = 0; i < 6000 && spent < 0.97 * stock; i++) {
    spent += wood.step(5 + i * DT, 1, stock, 0) * DT;
  }
  // The picture's fade still reads the piece's slot and glowing wood as it goes.
  const grain = scene.logs[0].grain;
  const slot = wood.slot(grain);
  const before = { slot, state: wood.data.slice(4 + 12 * slot, 16 + 12 * slot) };
  const heard: unknown[] = [];
  const empty = wood.tend(scene, 120, g => heard.push(g, wood.remnant(g)));
  assert.deepEqual(heard, [grain, before]);
  assert.ok(before.state[0] > 600);
  assert.equal(wood.remnant(grain), undefined);
  assert.equal(empty.logs.length, 0);
  assert.ok(wood.coals > 0);
  assert.ok(Math.abs(spent + wood.coals - stock) < 1e-8);
  wood.layout(empty);
  const replacement = tended(wood, empty, 121);
  assert.equal(replacement.logs.length, 1);
  assert.notEqual(replacement.logs[0].grain, scene.logs[0].grain);
  wood.layout(replacement);
  const at = 4 * (1 + 3 * wood.slot(replacement.logs[0].grain));
  assert.deepEqual([...wood.data.slice(at, at + 4)], [300, 0, 0, 0]);
  assert.equal(wood.step(121, 1, 0.08, 0), 0);
});

function clearView(seed: number, fill: number) {
  const { wood, scene } = hearth(seed);
  const wide = scene.fit(1440, 900);
  wood.layout(wide);
  for (const log of wide.logs) {
    for (const p of wood.material(log.grain).parts) p.left = fill * p.capacity;
  }
  let empty = wide.fit(390, 844);
  for (const l of empty.logs) if (inFrame(l, empty.halfWidth)) empty = empty.remove(l.grain, 'hand');
  wood.layout(empty, false, 6);
  return { wood, empty };
}

test('switching back to automatic starts a cleared fire on the first quiet steps', () => {
  for (const crop of [false, true]) {
    const { wood, empty } = clearView(2, 1);
    let scene = empty;
    if (!crop) for (const l of scene.logs) scene = scene.remove(l.grain, 'hand');
    wood.layout(scene, false, 6);
    assert.equal(scene.clearedCrop, crop);
    Object.assign(wood, { autoFeed: true, target: 'large' });
    const t = crop ? 60 : 7;
    assert.equal(tended(wood, scene, t), scene);

    wood.autoFeed = false;
    if (crop) assert.equal(wood.proceed(scene, false, t + DT), scene);
    wood.autoFeed = true;
    for (let i = 2; i < 6; i++) assert.equal(wood.proceed(scene, false, t + i * DT, true), scene);
    assert.equal(wood.proceed(scene, false, t + 6 * DT), scene);
    if (crop) {
      scene = scene.fit(391, 844);
      wood.layout(scene, false, t + 7 * DT);
    }
    const fresh = scene.fresh()!;
    for (let i = 7; i < 15 && scene.isFresh(fresh); i++) scene = wood.proceed(scene, false, t + i * DT);
    assert.ok(scene.logs.some(l => l.grain === fresh.grain));
  }
});

test('the tender waits for a wider view before topping up worn hidden wood', () => {
  let { wood, empty: pile } = clearView(2, 0.1);
  // Let worn pieces settle before the next feed is due.
  for (let t = 7; t < 25; t++) {
    for (let i = 0; i < 60; i++) pile.advance(DT);
    pile = wood.tend(pile, t);
    wood.layout(pile, false, t);
  }
  assert.equal(tended(wood, pile, 60).nextGrain, pile.nextGrain);
  const wide = pile.fit(1440, 900);
  wood.layout(wide, false, 60);
  for (let i = 0; i < 60; i++) if (wide.advance(DT)) wood.layout(wide, false, 60 + (i + 1) * DT);
  // The visitor emptied what they saw, so the tender eases back in.
  const first = fedBy(wood, wide, 61, 61 + 600);
  assert.ok(first !== undefined && first >= 60 + 38);
});

test('returning to a cleared crop after a brief reveal keeps deliveries paused', () => {
  const { wood, empty } = clearView(10, 1);
  const glimpse = empty.fit(390, 820);
  assert.ok(glimpse.woodInView());
  wood.layout(glimpse, false, 599.8);
  assert.ok(!wood.tending);
  assert.equal(tended(wood, glimpse, 600), glimpse);
  const back = glimpse.fit(390, 844);
  assert.ok(back.clearedCrop && !back.woodInView());
  wood.layout(back, false, 600.05);
  assert.ok(!wood.tending);
  for (const p of wood.material(back.logs[0].grain).parts) p.left = 0;
  const retired = wood.tend(back, 601);
  assert.equal(retired.logs.length, back.logs.length - 1);
  wood.layout(retired, false, 601);
  assert.equal(fedBy(wood, retired, 602, 1200), undefined);
  const wide = retired.fit(1440, 900);
  wood.layout(wide, false, 1200);
  for (let i = 0; i < 60; i++) if (wide.advance(DT)) wood.layout(wide, false, 1200 + (i + 1) * DT);
  assert.ok(wood.tending);
});

test('wood slipping into a cleared view cannot call the tender back', () => {
  let { wood, empty } = clearView(1, 0);
  const hidden = empty.logs.length;
  assert.ok(hidden > 1);
  assert.ok(!empty.logs.some(l => inFrame(l, empty.halfWidth)));
  for (let i = 0; i < 60; i++) empty.advance(DT);
  assert.ok(empty.logs.some(l => inFrame(l, empty.halfWidth)));
  wood.layout(empty, false, 6);
  for (let i = 0; i < hidden; i++) {
    empty = wood.tend(empty, 60 + i);
    wood.layout(empty, false, 60 + i);
    assert.equal(empty.logs.length, hidden - i - 1);
  }
  assert.equal(tended(wood, empty, 180).logs.length, 0);
  assert.equal(fedBy(wood, empty, 181, 3600), undefined);
  // The visitor's own piece restarts the fire, and the tender lets it settle first.
  const added = empty.add(empty.fresh()!)!;
  wood.layout(added, false, 3600);
  assert.ok(fedBy(wood, added, 3601, 4800)! >= 3638);
});

test('wood that slides in after a small widening cannot restart deliveries', () => {
  const { scene } = hearth(1);
  let empty = scene.fit(1440, 900).fit(390, 900);
  for (const l of empty.logs) if (inFrame(l, empty.halfWidth)) empty = empty.remove(l.grain, 'hand');
  empty = empty.fit(410, 900);
  assert.ok(empty.clearedCrop);
  for (let i = 0; i < 180; i++) empty.advance(DT);
  assert.ok(empty.logs.some(l => inFrame(l, empty.halfWidth)));
  assert.ok(empty.fit(410, 900).clearedCrop);
});

function staysCleared(scene: Scene): boolean {
  for (let i = 0; i < 60; i++) scene.advance(DT);
  return scene.clearedCrop;
}

test('a quality step keeps a cleared crop that only a real widening can reveal', () => {
  // Two governor levels of a 393 by 852 phone at 2.625 device pixels. A log ends at the edge.
  const coarse = hearth().scene.fit(619, 1342), fresh = coarse.fresh()!;
  let kept = 0;
  for (let d = 0.0005; d < 0.012; d += 0.0001) {
    const x = coarse.halfWidth - d;
    let empty = coarse.place({ ...fresh, a: [x, 0.35, 0], b: [x + 0.25, 0.35, 0] })!;
    for (const l of coarse.logs) empty = empty.remove(l.grain, 'hand');
    if (!empty.clearedCrop) continue;
    kept++;
    assert.ok(staysCleared(empty.fit(774, 1677)), `${d}`);
    assert.ok(!staysCleared(empty.fit(900, 1677)));
    let slow = empty.fit(774, 1677);
    for (let w = 780; w <= 900; w += 6) slow = slow.fit(w, 1677);
    assert.ok(!staysCleared(slow));
  }
  assert.ok(kept > 10);
});

test('a cropped bevel with no wood to pick cannot keep deliveries going after a clear', () => {
  const { scene } = hearth();
  const x = scene.halfWidth - 0.003;
  const pile = scene.place({ ...scene.fresh()!, a: [x, 0.35, 0], b: [x + 0.25, 0.35, 0] })!;
  const empty = pile.remove(scene.logs[0].grain, 'hand');
  assert.ok(inFrame(empty.logs[0], empty.halfWidth));
  assert.equal(empty.pick(empty.halfWidth, empty.logs[0].a[1]), undefined);
  assert.ok(empty.clearedCrop);
  assert.ok(empty.fit(321, 1200).clearedCrop);
  assert.ok(!staysCleared(empty.fit(390, 844)));
  assert.ok(!empty.add(empty.fresh()!)!.clearedCrop);
});

test('only automatic supply revives a log that burned and went cold off the coals', () => {
  const { wood, scene } = hearth();
  const log = scene.logs[0];
  assert.ok(wood.step(6, scene.bedHalf, 0.08, 0) > 0);
  const cold = scene.place(grip(log, 0.5, [0, 0.2, 0.18]))!;
  for (let i = 0; i < 180; i++) cold.advance(DT);
  wood.layout(cold);
  for (let i = 0; i < 60 * 60; i++) wood.step(6 + i * DT, cold.bedHalf, 0.001, 0);
  assert.equal(wood.step(66, cold.bedHalf, 0.5, 0), 0);
  wood.autoFeed = false;
  assert.equal(tended(wood, cold, 67), cold);
  wood.autoFeed = true;
  const fed = tended(wood, cold, 68);
  assert.equal(fed.logs.length, 2);
  wood.layout(fed);
  for (let i = 0; i < 600; i++) {
    if (fed.advance(DT)) wood.layout(fed);
    wood.step(68 + i * DT, fed.bedHalf, 0.5, 0);
  }
  assert.ok(wood.step(78, fed.bedHalf, 0.5, 0) > 0);
});

test('after a crop the tender replaces the last burning log close enough to catch', () => {
  const rng = new Rng(seedOf(53));
  const wood = new Wood(new Life(rng).patches);
  let scene = new Scene(rng.next(), 1440, 900, 0.9);
  const last = scene.logs[0].grain;
  wood.layout(scene);
  for (const log of scene.logs.slice(1)) scene = scene.remove(log.grain);
  scene = scene.fit(320, 1200);
  wood.layout(scene);
  const reach = scene.reach(scene.spread);
  let caught = false;
  // Spend stock faster, keeping the real cooling and settling steps.
  for (let t = 0; t < 60; t++) {
    const replaced = scene.logs.every(log => (log.source ?? log.grain) !== last);
    for (let i = 0; i < 60; i++) {
      if (scene.advance(DT)) wood.layout(scene);
      const gas = wood.step(t + i * DT, reach, 4, 0);
      caught ||= replaced && gas > 0;
    }
    scene = tended(wood, scene, t + 1);
    wood.layout(scene);
  }
  assert.ok(caught);
});

test('a cold stack catches from below and stays hottest near the bed', () => {
  const burn = (power: number) => {
    const { wood, scene } = hearth();
    let pile = scene.remove(scene.logs[0].grain).fit(1440, 900);
    // Hold the geometry fixed so a falling log cannot catch early on the bed.
    for (let i = 0; i < 6; i++) {
      const y = 0.215 + i * 0.08;
      pile = pile.place({ ...pile.fresh()!, a: [-0.15, y, 0], b: [0.15, y, 0],
        ra: 0.04, rb: 0.04, cuts: 0, girth: [1, 1, 1, 1] })!;
    }
    wood.layout(pile);
    const supply = 0.001 * gasPerMeter(power);
    const tiers = pile.logs.map(l => wood.material(l.grain).parts);
    const caught = tiers.map(() => Infinity);
    for (let step = 1; step <= 120 / DT; step++) {
      wood.step(10 + step * DT, pile.bedHalf, supply, 0);
      tiers.forEach((parts, i) => {
        if (caught[i] === Infinity && parts.some(p => p.kelvin >= 830)) caught[i] = step * DT;
      });
    }
    assert.ok(Number.isFinite(caught[5]));
    for (let i = 1; i < tiers.length; i++) assert.ok(caught[i] > caught[i - 1]);
    const hottest = tiers.map(parts => Math.max(...parts.map(p => p.kelvin)));
    assert.ok(hottest[0] > hottest[5] + 50, 'keep a temperature gradient up the stack');
    return caught[5];
  };
  const gentle = burn(0.3), lower = burn(0.4), higher = burn(0.45), strong = burn(0.6);
  assert.ok(gentle > lower && lower > higher && higher > strong);
  assert.ok(lower < 1.5 * higher);
});

test('a cut through unevenly burned wood preserves heat as the pieces warm a neighbour', () => {
  const { wood, scene } = hearth(61);
  const pair = scene.place(grip(scene.fresh()!, 0.5, [0, 0.26, 0]))!;
  for (let i = 0; i < 180; i++) pair.advance(DT);
  wood.layout(pair);
  const [hot, cold] = pair.logs.map(l => wood.material(l.grain));
  hot.parts.forEach((s, i) => { s.left = i * 0.5 * s.capacity; s.kelvin = 1250; });
  pair.crack = { grain: hot.dry.grain, cut: 5 / 12, ratio: 2 };
  const split = wood.proceed(pair, true, 10);
  wood.layout(split);
  assert.equal(split.logs.length, 3);
  const pieces = split.logs.flatMap(l => {
    const { dry, parts } = l.source === hot.dry.grain ? hot : cold;
    const full = parts.reduce((n, s) => n + s.capacity, 0);
    return wood.material(l.grain).parts.map(s => ({
      s, kg: scene.mass(dry, s.left / s.capacity) * s.capacity / full,
    }));
  });
  const heat = () => pieces.reduce((n, { s, kg }) => n + kg * (s.kelvin - 300), 0);
  const before = heat();
  for (let i = 0; i < 360; i++) assert.equal(wood.step(10 + i * DT, 0, 0, 0), 0);
  assert.ok(Math.abs(heat() / before - Math.exp(-360 * DT / 16)) < 0.0001, 'exchange must conserve heat');
  assert.ok(cold.parts.some(s => s.kelvin > 300));
});

test('only the end that catches scorches, and cooling cannot undo it', () => {
  const { wood, scene } = hearth();
  const empty = scene.remove(scene.logs[0].grain).fit(1440, 900);
  const log = grip(empty.fresh()!, 0.97, [0.075, 0.205, 0.01]);
  const held = empty.hold(log, 0.5);
  wood.layout(held, true);
  const start = 4 * (1 + 3 * wood.slot(log.grain));
  const end = start + 8;
  assert.equal(wood.data[end + 3], 0);
  for (let i = 0; i < 20 / DT; i++) wood.step(10 + i * DT, 1, 0.08, 0);
  const dose = wood.data[end + 3], heat = wood.data[end];
  assert.ok(dose > 0);
  assert.equal(wood.data[start + 3], 0);
  wood.layout(held.fit(720, 1280), true);
  for (let i = 0; i < 1200; i++) wood.step(30 + i * DT, 0, 0, 0);
  assert.ok(wood.data[end] < heat);
  assert.equal(wood.data[end + 3], dose);
});

test('a replacement comes over the lip and settles without jumping through a support', () => {
  const rng = new Rng(seedOf(16));
  new Life(rng);
  const scene = new Scene(rng.next(), 2560, 1080, 0.9);
  const next = scene.place(scene.fresh('tender')!, 'tender')!;
  const incoming = () => next.logs.at(-1)!;
  const heights = () => [incoming().a, incoming().b].map(([_, y, z]) => y - SLANT * z);
  const length = () => Math.hypot(...incoming().b.map((x, i) => x - incoming().a[i]));
  const size = length();
  let y = heights();
  assert.ok(Math.max(...y) < 0);
  for (let i = 0; i < 600 && next.advance(DT); i++) {
    const h = heights();
    assert.ok(h.every((v, j) => Math.abs(v - y[j]) < 0.035));
    assert.ok(Math.abs(length() - size) < 1e-10);
    y = h;
  }
  assert.equal(incoming(), next.landing(incoming().grain));
});

test('a panorama can replace its wood above the hand limit, up to the picking limit', () => {
  const rng = new Rng(seedOf(17));
  new Life(rng);
  const full = new Scene(rng.next(), 640, 16, 0.9);
  assert.equal(full.logs.length, 255);
  assert.equal(full.fresh('tender'), undefined);
  const gap = full.remove(full.logs.at(-1)!.grain);
  assert.equal(gap.fresh(), undefined);
  const piece = gap.fresh('tender')!;
  assert.equal(gap.place(piece), undefined);
  assert.equal(gap.place(piece, 'tender')!.logs.length, 255);
});

test('a fracture transfers only heat and scorch from the part each fragment occupied', () => {
  const rng = new Rng(seedOf(17));
  const wood = new Wood(new Life(rng).patches);
  let scene = new Scene(rng.next(), 1440, 900, 0.9);
  wood.layout(scene);
  // Capacity is proportional to dry volume, so its scale cancels in the comparison.
  const heat = (grain: number) => wood.material(grain).parts.reduce((sum, p) =>
    sum + kilograms(p.capacity, p.left / p.capacity) * (p.kelvin - 300), 0);
  // Spend stock faster, without changing the order of the heat and fall steps.
  for (let t = 1; t <= 90; t++) {
    for (let i = 0; i < 60; i++) {
      if (scene.advance(DT)) wood.layout(scene);
      wood.step(t + i * DT, scene.bedHalf, 2, 0);
    }
    const prior = new Map(scene.logs.map(l => [l.grain, { slot: wood.slot(l.grain), heat: heat(l.grain) }]));
    const next = tended(wood, scene, t);
    if (scene === next) continue;
    const old = wood.data.slice();
    wood.layout(next);
    const children = next.logs.filter(l => l.source !== undefined && !prior.has(l.grain)).sort((a, b) => a.grain - b.grain);
    const lengths = children.map(l => Math.hypot(l.a[0] - l.b[0], l.a[1] - l.b[1], l.a[2] - l.b[2]));
    // Only an uneven cut tells the two fragments' shares apart.
    if (children.length && Math.abs(lengths[0] - lengths[1]) > 0.01) {
      assert.equal(children.length, 2);
      assert.ok(Math.min(...lengths) >= 0.09);
      const source = children[0].source!;
      const skin = (data: Float32Array, slot: number) => [0, 1, 2].map(i => {
        const k = 4 * (1 + 3 * slot + i);
        return [data[k], data[k + 3]];
      });
      const parent = prior.get(source)!;
      assert.ok(Math.abs(heat(children[0].grain) + heat(children[1].grain) - parent.heat) < 1e-9 * parent.heat,
        'the cut must conserve heat');
      const before = skin(old, parent.slot);
      assert.ok(new Set(before.map(p => p[0])).size > 1);
      assert.ok(new Set(before.map(p => p[1])).size > 1);
      const after = children.flatMap(l => {
        const base = 16 + 16 * next.logs.indexOf(l);
        assert.equal(next.pack()[base + 13], source);
        return skin(wood.data, wood.slot(l.grain));
      });
      const cut = lengths[0] / (lengths[0] + lengths[1]);
      let startAt = 0;
      for (const [j, current] of after.entries()) {
        const endAt = j < 3 ? (j + 1) * cut : 3 - (5 - j) * (1 - cut);
        const from = before.filter((_, i) => i + 1 > startAt + 1e-6 && i < endAt - 1e-6);
        for (const [k, value] of current.entries()) {
          const values = from.map(pair => pair[k]);
          assert.ok(value >= Math.min(...values) && value <= Math.max(...values));
        }
        startAt = endAt;
      }
      return;
    }
    scene = next;
  }
  assert.fail('no span broke');
});

function loadedSpan() {
  const rng = new Rng(seedOf(53));
  const wood = new Wood(new Life(rng).patches);
  const scene = new Scene(rng.next(), 1440, 900, 0.9);
  wood.layout(scene);
  // Weaken just this span without exhausting it before the load is applied.
  for (const p of wood.material(-2).parts) p.left = 0.1 * p.capacity;
  wood.layout(scene);
  return { wood, scene };
}

test('removing a fragment delays refilling a lone stub', () => {
  const { wood, scene } = loadedSpan();
  const broken = tended(wood, scene, 20);
  const children = broken.logs.filter(l => l.source === -2);
  assert.equal(children.length, 2);
  wood.layout(broken);
  const less = broken.remove(children[0].grain);
  for (let i = 0; i < 60; i++) less.advance(DT);
  wood.layout(less, false, 21);
  // A spent fragment may still snap, but the tender adds nothing.
  const fed = (s: Scene) => s.logs.filter(l => l.source === undefined && l.grain >= FIRST_FRESH).length;
  assert.equal(fed(tended(wood, less, 120)), 0);

  let last = less;
  for (const l of less.logs) if (l.grain !== children[1].grain) last = last.remove(l.grain);
  for (let i = 0; i < 60; i++) last.advance(DT);
  wood.layout(last, false, 121);
  assert.equal(fed(tended(wood, last, 122)), 0);
  assert.ok(fedBy(wood, last, 123, 123 + 600)! >= 121 + 38);
});

test('a cancelled lift keeps the stock, heat and slot of the absent piece', () => {
  const { wood, scene } = hearth();
  const grain = scene.logs[0].grain;
  wood.step(1, 1, 0.08, 0);
  const slot = wood.slot(grain);
  const heat = wood.data[4 + 12 * slot];
  const lifted = scene.remove(grain);
  wood.layout(lifted, true);
  assert.equal(wood.step(2, 1, 0.08, 0), 0);
  wood.layout(lifted.fit(540, 1200), true);
  wood.layout(scene);
  assert.equal(wood.slot(grain), slot);
  assert.equal(wood.data[4 + 12 * slot], heat);
  assert.equal(wood.tend(scene, 30), scene);
});

// Spend one piece of the opening pile of seed 53 until the tender changes it, and report that change.
function spend(grain: number, without: number[] = []) {
  const rng = new Rng(seedOf(53));
  const wood = new Wood(new Life(rng).patches);
  wood.autoFeed = false;
  let scene = new Scene(rng.next(), 1440, 900, 0.9);
  for (const g of without) scene = scene.remove(g);
  for (let i = 0; i < 120; i++) scene.advance(DT);
  wood.layout(scene);
  const alone = (s: Scene) => s.logs.reduce((o, l) => l.grain === grain ? o : o.remove(l.grain), s);
  let only = alone(scene);
  const stock = () => {
    const parts = (wood as unknown as { logs: Map<number, { parts: { left: number; initial: number; capacity: number }[] }> }).logs;
    return new Map([...parts].map(([g, f]) => [g, ['left', 'initial', 'capacity'].map(k => f.parts.reduce((s, p) => s + p[k as 'left'], 0))]));
  };
  for (let t = 0; t < 4000; t++) {
    wood.layout(only, true);
    for (let i = 0; i < 6; i++) wood.step(t + i * DT, scene.bedHalf, 2, 0);
    const before = stock();
    const next = tended(wood, scene, t);
    if (next === scene) continue;
    if (!next.logs.some(l => l.grain === grain)) return { scene, next, before, after: stock(), wood };
    // Redrawn thinner: let it settle and spend on.
    wood.layout(next);
    for (let i = 0; i < 120; i++) next.advance(DT);
    scene = next;
    only = alone(scene);
  }
  assert.fail('the piece never went');
}

test('a brittle span can carry the same rider over a bearing that snaps it in midspan', () => {
  const splits = (length: number, stock: number, at: number, speed = 0, rider = false) => {
    const rng = new Rng(seedOf(53));
    const wood = new Wood(new Life(rng).patches);
    let s = new Scene(rng.next(), 1440, 900, 0.9);
    for (const l of s.logs) s = s.remove(l.grain, 'hand');
    const settle = () => {
      for (let i = 0; i < 600 && s.advance(DT); i++);
      wood.layout(s);
    };
    const cross = (x: number, y: number, r: number, v = 0) => {
      const l = s.fresh()!;
      l.a = [x, y, -0.1175]; l.b = [x, y, 0.1175];
      l.ra = l.rb = r; l.girth.fill(1); l.cuts = 0;
      s = v ? s.toss(l, 0, -v, 0.5)! : s.place(l)!;
    };
    cross(-0.36 * length, 0.205, 0.036);
    cross(0.36 * length, 0.205, 0.036);
    settle();
    const beam = s.fresh()!;
    s = s.place({ ...beam, a: [-length / 2, 0.287, 0], b: [length / 2, 0.287, 0],
      ra: 0.036, rb: 0.036, girth: [1, 1, 1, 1], cuts: 0 })!;
    settle();
    for (const part of wood.material(beam.grain).parts) part.left = stock * part.capacity;
    s = tended(wood, s, 20);
    settle();
    const span = s.logs.find(l => l.grain === beam.grain)!;
    const x = (at - 0.5) * length;
    let y = Math.max(span.a[1], span.b[1]);
    if (rider) {
      cross(x, y + 0.073, 0.04);
      settle();
      assert.equal(tended(wood, s, 25), s);
      y += 0.08;
    }
    cross(x, y + (speed ? 0.09 : 0.073), 0.04, speed);
    if (speed) {
      wood.layout(s);
      for (let i = 0; i < 120 && s.advance(DT); i++) {
        const next = wood.proceed(s, true, 30 + i * DT);
        if (next !== s) return next.logs.some(l => l.source === beam.grain);
      }
      return false;
    }
    settle();
    const load = s.loads().find(l => l.log.grain === beam.grain)!;
    assert.ok(load.contacts.some(c => c.force < -5 && Math.abs(c.u - at) < 0.04));
    return tended(wood, s, 30).logs.some(l => l.source === beam.grain);
  };
  assert.ok(!splits(0.4, 1, 0.5));
  assert.ok(!splits(0.4, 0.4, 0.86));
  assert.ok(splits(0.4, 0.4, 0.5));
  assert.ok(!splits(0.24, 0.4, 0.5));
  assert.ok(splits(0.24, 0.3, 0.5));
  assert.ok(splits(0.4, 0.4, 0.5, 1.8));
  assert.ok(!splits(0.4, 0.4, 0.86, 1.8));
  assert.ok(!splits(0.4, 0.6, 0.86, 3, true));
  assert.ok(splits(0.4, 0.6, 0.5, 3, true));
});

test('a bridging span holds while sound and snaps clear of its ends once spent, conserving its stock', () => {
  const { scene, next, before, after } = spend(-2);
  const children = next.logs.filter(l => l.source === -2);
  assert.equal(children.length, 2, 'the first change to the span is a break');
  const [left, initial, capacity] = before.get(-2)!;
  assert.ok(left / initial < 0.35 && left / initial > 0.04, `fill at the break ${left / initial}`);
  const sum = (k: number) => children.reduce((s, l) => s + after.get(l.grain)![k], 0);
  assert.ok(Math.abs(sum(0) - left) < 1e-12 && Math.abs(sum(1) - initial) < 1e-12 && Math.abs(sum(2) - capacity) < 1e-12);
  for (const l of children) {
    const [cl, ci] = after.get(l.grain)!;
    const length = Math.hypot(l.a[0] - l.b[0], l.a[1] - l.b[1], l.a[2] - l.b[2]);
    assert.ok(length >= 0.07 && length >= 2.5 * Math.max(l.ra, l.rb) * 0.75, `fragment ${length} m`);
    assert.ok(cl / ci <= 0.35, 'no fragment comes back fresher');
  }
  assert.equal(next.logs.length, scene.logs.length + 1);
});

test('what rests on a piece makes it snap sooner', () => {
  // Pieces 11 and -5 rest on 8 and -8 in this pile.
  const loaded = spend(8), bare = spend(8, [11]);
  const fill = (r: ReturnType<typeof spend>) => r.before.get(8)![0] / r.before.get(8)![1];
  const broke = (r: ReturnType<typeof spend>) => r.next.logs.some(l => l.source === 8);
  assert.ok(broke(loaded));
  assert.ok(!broke(bare) || fill(bare) < fill(loaded), `loaded ${fill(loaded)}, bare ${fill(bare)}`);
});

test('sharing a support force between two contacts does not move the breaking point', () => {
  function breaks(fill: number, contacts: number) {
    const rng = new Rng(seedOf(53));
    const wood = new Wood(new Life(rng).patches);
    const scene = new Scene(rng.next(), 1440, 900, 0.9);
    const [beam, support] = scene.logs;
    beam.a = [-0.2, 0.3, 0]; beam.b = [0.2, 0.3, 0];
    beam.ra = beam.rb = 0.034;
    beam.girth.fill(1);
    wood.layout(scene);
    const fuel = wood.material(beam.grain);
    for (const p of fuel.parts) p.left = fill * (0.6 * p.initial + 0.4 * p.capacity);
    scene.loads = () => [{ log: beam, mass: 3 / 9.81, contacts: [
      { u: 0.2, force: 6, other: support.grain }, { u: 0.5, force: -8 },
      ...Array(contacts).fill({ u: 0.8, force: 5 / contacts }),
    ] }];
    return tended(wood, scene, 1).logs.some(l => l.source === beam.grain);
  }
  for (const contacts of [1, 2]) {
    assert.equal(breaks(0.5, contacts), false);
    assert.equal(breaks(0.48, contacts), true);
  }
});

test('a tapered span on two crosspieces carries its own weight until it weakens', () => {
  const splits = (stock: number) => {
    const rng = new Rng(seedOf(53));
    const wood = new Wood(new Life(rng).patches);
    let s = new Scene(rng.next(), 1440, 900, 0.9);
    for (const l of s.logs) s = s.remove(l.grain, 'hand');
    const settle = () => {
      for (let i = 0; i < 360; i++) if (!s.advance(DT)) return;
      assert.fail('wood did not settle');
    };
    for (const x of [-0.1, 0.1]) s = s.place({ ...s.fresh()!, a: [x, 0.22, -0.115], b: [x, 0.22, 0.115],
      ra: 0.036, rb: 0.036, cuts: 0, girth: [1, 1, 1, 1] })!;
    settle();
    const beam = s.fresh()!;
    beam.a = [-0.2, 0.32, 0]; beam.b = [0.2, 0.32, 0];
    beam.ra = 0.05; beam.rb = 0.03; beam.cuts = 0; beam.girth.fill(1);
    beam.mass = s.mass(beam, stock);
    s = s.place(beam)!;
    settle();
    wood.layout(s);
    for (const p of wood.material(beam.grain).parts) p.left = stock * p.capacity;
    return wood.tend(s, 1).logs.some(l => l.source === beam.grain);
  };
  assert.equal(splits(0.18), false);
  assert.equal(splits(0.08), true);
});

test('a load beyond the supports breaks a uniform beam the same way at either end', () => {
  const overhang = (side: number) => {
    const rng = new Rng(seedOf(53));
    const wood = new Wood(new Life(rng).patches);
    const scene = new Scene(rng.next(), 1440, 900, 0.9);
    const [beam, rider] = scene.logs;
    beam.ra = beam.rb = 0.012;
    beam.girth.fill(1);
    scene.loads = () => [
      { log: beam, mass: 0.1, contacts: [
        { u: 0.5 + side * 0.15, force: 15.981 },
        { u: 0.5 + side * 0.475, force: -15, other: rider.grain },
      ] },
    ];
    wood.layout(scene);
    const pair = tended(wood, scene, 1).logs.filter(l => l.source === beam.grain).sort((l, r) => l.grain - r.grain);
    assert.equal(pair.length, 2);
    const [a, b] = pair.map(l => Math.hypot(...l.b.map((x, i) => x - l.a[i])));
    return a / (a + b);
  };
  const left = overhang(-1), right = overhang(1);
  assert.ok(left < 0.5 && Math.abs(left + right - 1) < 1e-12);
});

test('spent wood keeps three quarters of its girth and is redrawn in small steps', () => {
  const rng = new Rng(seedOf(77));
  const wood = new Wood(new Life(rng).patches);
  wood.autoFeed = false;
  const scene = new Scene(rng.next(), 320, 1200, 0.9);
  wood.layout(scene);
  let now = scene;
  const ring = (l: { girth: number[]; ra: number; rb: number }, j: number) => l.girth[j] * (l.ra + (l.rb - l.ra) * j / 3);
  for (let t = 0; t < 3000 && now.logs.length; t++) {
    for (let i = 0; i < 6; i++) wood.step(t + i * DT, now.bedHalf, 4, 0);
    const next = tended(wood, now, t);
    if (next === now) continue;
    for (const l of next.logs) {
      const old = now.logs.find(o => o.grain === l.grain);
      if (!old) continue;
      for (let j = 0; j < 4; j++) {
        assert.ok(ring(old, j) - ring(l, j) < 0.0045, `a ring lost ${ring(old, j) - ring(l, j)} m at once`);
        assert.ok(l.girth[j] >= 0.75 * (scene.logs.find(o => o.grain === l.grain) ?? l).girth[j] - 1e-9);
      }
    }
    for (let i = 0; i < 90; i++) next.advance(DT);
    wood.layout(next);
    now = next;
  }
});

test('loads stay on pieces still in the scene after a nudge and after a snap', () => {
  const check = (s: Scene) => {
    const loads = s.loads();
    assert.deepEqual(loads.map(p => p.log.grain), s.logs.map(l => l.grain));
    for (const p of loads) for (const c of p.contacts) {
      if (c.other !== undefined) assert.ok(loads.some(q => q.log.grain === c.other));
      assert.ok(Number.isFinite(c.force) && p.mass > 0);
    }
  };
  const settled = (s: Scene) => {
    for (let i = 0; i < 600 && s.advance(DT); i++);
    return s;
  };
  const rng = new Rng(seedOf(53));
  const scene = settled(new Scene(rng.next(), 1440, 900, 0.9));
  check(scene);
  assert.ok(scene.loads().some(p => p.contacts.some(c => c.other !== undefined)));
  for (const l of scene.logs) check(settled(scene.nudge(l.grain, 0.3, 0.04)));
  check(settled(spend(-2).next));
});

test('switching off automatic wood lets the pile burn out and cancels a pending refill', () => {
  const { wood, scene } = hearth();
  wood.autoFeed = false;
  wood.step(5, 1, 1e6, 0);
  const empty = wood.tend(scene, 6);
  wood.layout(empty);
  assert.equal(empty.logs.length, 0);
  assert.equal(tended(wood, empty, 600), empty);
  assert.ok(empty.add(empty.fresh()!)?.logs.length);

  wood.autoFeed = true;
  assert.equal(wood.tend(empty, 601), empty);
  wood.autoFeed = false;
  assert.equal(tended(wood, empty, 602), empty);
  wood.autoFeed = true;
  assert.equal(tended(wood, empty, 603).logs.length, 1);
});

test('a fire that is no longer fed dies down over minutes and then gives no gas at all', () => {
  const rng = new Rng(seedOf(4)), wood = new Wood(new Life(rng).patches), bed = new EmberBed();
  let scene = new Scene(rng.next(), 1440, 900, 0.9), steps = 0, gas = 0;
  bed.fit(scene.bedHalf);
  wood.bedHeat = (x, z) => bed.at(x, z);
  wood.layout(scene);
  const burn = (minutes: number) => {
    for (const end = steps + Math.round(60 * minutes / DT); steps < end; steps++) {
      const t = steps * DT, moving = scene.advance(DT);
      let next = wood.proceed(scene, moving, t);
      if (next === scene && !moving && steps % 60 === 0) next = wood.tend(scene, t);
      if (moving || next !== scene) wood.layout(next, false, t);
      scene = next;
      gas = wood.step(t, scene.reach(0.9), 0.08, 0);
      bed.step(scene, wood);
    }
    return gas;
  };
  const fed = burn(5);
  assert.ok(fed > 0);
  wood.autoFeed = false;
  const later = burn(5);
  assert.ok(later > 0 && later < fed, `${later} of ${fed}`);
  assert.equal(burn(25), 0);
  assert.ok(bed.at(0.5, 0) < 0.05, 'the coals have gone dark');
});

test('a hold or a resize interrupts the tender before it commits a log or its fuel', () => {
  for (const hold of [true, false]) {
    const { wood, scene } = hearth();
    wood.step(5, 1, 1e6, 0);
    const empty = wood.tend(scene, 6);
    wood.layout(empty);
    const grain = empty.fresh('tender')!.grain;
    assert.equal(wood.tend(empty, 7), empty);
    const pile = hold ? empty : empty.fit(310, 1200);
    assert.equal(wood.proceed(pile, hold), pile);
    for (let i = 0; i < 60; i++) assert.equal(wood.proceed(pile, false), pile);
    assert.equal(wood.remnant(grain), undefined);
    const fed = tended(wood, pile, 8);
    assert.ok(fed.logs.some(l => l.grain === grain));
    assert.ok(wood.remnant(grain));
  }
});

test('cancelling an impact during a grip leaves the load intact', () => {
  const { wood, scene } = loadedSpan();
  const before = wood.remnant(-2);
  const target = scene.logs.find(l => l.grain === -2)!;
  const held = scene.hold(target, 0.5);
  held.strikes.push({ grain: -2, u: 0.5, mass: 1.5, speed: 4 });
  assert.equal(wood.proceed(held, true, 20, true), held);
  const back = scene.resume(held, -2);
  assert.equal(wood.proceed(back, false, 21), back);
  assert.deepEqual(wood.remnant(-2), before);
  const later = tended(wood, back, 22);
  assert.equal(later.logs.filter(l => l.source === -2).length, 2);
});

test('a long grip cannot turn a safe blow into a break as the wood burns', () => {
  const rng = new Rng(seedOf(53));
  const wood = new Wood(new Life(rng).patches);
  const scene = new Scene(rng.next(), 1440, 900, 0.9);
  wood.layout(scene);
  const log = scene.fresh()!;
  const held = scene.hold(log, 0.5);
  const hit = { grain: -2, u: 0.5, mass: 0.1, speed: 2 };
  held.strikes.push(hit);
  assert.equal(wood.proceed(held, true, 5, true), held);
  for (const p of wood.material(hit.grain).parts) p.left *= 0.2;
  const released = held.place(log)!;
  assert.equal(wood.proceed(released, false, 20), released);
  released.strikes.push(hit);
  const next = wood.proceed(released, true, 21);
  assert.equal(next.logs.filter(l => l.source === hit.grain).length, 2);
});

test('a piece on its way out cannot leave broken halves beyond the edge', () => {
  const { wood, scene } = loadedSpan();
  scene.strikes.push({ grain: -2, u: 0.5, mass: 1.5, speed: 4 });
  assert.equal(wood.proceed(scene, true, 20, true), scene);
  assert.equal(wood.proceed(scene, true, 21, false, [-2]), scene);
  const rest = scene.remove(-2, 'hand');
  assert.equal(wood.proceed(rest, false, 22), rest);
});

test('a hard strike splits brittle wood once and carries its fuel and heat through the cut', () => {
  const hit = (u: number, speed: number, cold = false) => {
    const rng = new Rng(seedOf(53));
    const wood = new Wood(new Life(rng).patches);
    let scene = new Scene(rng.next(), 1440, 900, 0.9);
    const beam = scene.logs.find(l => l.grain === -2)!;
    let grain = beam.grain;
    if (cold) {
      grain = scene.fresh()!.grain;
      scene = scene.place(grip({ ...beam, grain }, 0.5, [0, 0.6, 0]))!;
      for (let i = 0; i < 120; i++) scene.advance(DT);
    }
    wood.layout(scene);
    const fuel = wood.material(grain);
    const stock = fuel.parts.reduce((n, p) => n + p.left, 0);
    const heat = fuel.parts.reduce((n, p) => n + p.kelvin * p.capacity, 0);
    for (let i = 0; i < 10; i++) {
      scene.strikes.push({ grain, u, speed, mass: 0.35 });
      assert.equal(wood.proceed(scene, true, 5, true), scene);
    }
    let next = scene;
    for (let i = 0; next === scene && i < 120; i++) next = wood.proceed(scene, false, 6);
    if (scene === next) return;
    const children = next.logs.filter(l => l.source === grain).sort((a, b) => a.grain - b.grain);
    assert.equal(children.length, 2);
    assert.equal(next.logs.length, scene.logs.length + 1);
    wood.layout(next);
    const pieces = children.flatMap(l => wood.material(l.grain).parts);
    assert.ok(Math.abs(pieces.reduce((n, p) => n + p.left, 0) - stock) < 1e-10);
    assert.ok(Math.abs(pieces.reduce((n, p) => n + p.kelvin * p.capacity, 0) - heat) < 1e-8);
    for (let i = 0; i < 120; i++) assert.equal(wood.proceed(next, false, 30), next);
    const [a, b] = children.map(l => Math.hypot(...l.b.map((x, i) => x - l.a[i])));
    return a / (a + b);
  };
  assert.equal(hit(0.5, 0.2), undefined);
  assert.equal(hit(0.5, 1.1), undefined);
  assert.equal(hit(0.5, 3, true), undefined);
  assert.ok(Math.abs(hit(0.5, 3)! - 0.5) < 0.08);
  assert.ok(hit(0.05, 3)! < 0.4);
});

test('a balanced span tips toward the end with more wood left as it burns', () => {
  for (const side of [-1, 1]) {
    const { wood, scene } = hearth();
    let s = scene.remove(scene.logs[0].grain).fit(1440, 900);
    const settle = () => {
      for (let i = 0; i < 360; i++) if (!s.advance(DT)) return;
      assert.fail('wood did not settle');
    };
    s = s.place({ ...s.fresh()!, a: [0, 0.215, -0.115], b: [0, 0.215, 0.115],
      ra: 0.036, rb: 0.036, cuts: 0, girth: [1, 1, 1, 1] })!;
    settle();
    s = s.place({ ...s.fresh()!, a: [-0.16, 0.302, 0], b: [0.16, 0.302, 0],
      ra: 0.04, rb: 0.04, cuts: 0, girth: [1, 1, 1, 1] })!;
    settle();
    const span = s.logs[1];
    assert.ok(Math.abs(span.a[1] - span.b[1]) < 0.01);
    wood.layout(s);
    wood.material(span.grain).parts.forEach((p, i) => { p.left = p.capacity * (0.45 + side * (i - 1) * 0.075); });
    s = wood.tend(s, 1);
    settle();
    const { a, b } = s.logs[1];
    assert.ok(side * (a[1] - b[1]) > 0.08);
  }
});

test('cutting unevenly burned wood twice preserves its remaining mass', () => {
  const rng = new Rng(seedOf(53));
  const wood = new Wood(new Life(rng).patches);
  let scene = new Scene(rng.next(), 1440, 900, 0.9);
  wood.layout(scene);
  const fuel = wood.material(-2);
  fuel.parts[0].left *= 0.1;
  fuel.parts[1].left *= 0.55;
  const left = fuel.parts.reduce((n, p) => n + p.left, 0);
  const full = fuel.parts.reduce((n, p) => n + p.capacity, 0);
  const mass = scene.mass(fuel.dry, left / full);
  let grain = fuel.dry.grain;
  for (const [cut, seconds, count] of [[5 / 12, 2, 2], [0.5, 20, 3]]) {
    scene.crack = { grain, cut, ratio: 2 };
    scene = wood.proceed(scene, true, seconds);
    wood.layout(scene);
    const pieces = scene.loads().filter(l => l.log.source === fuel.dry.grain);
    assert.equal(pieces.length, count);
    assert.ok(Math.abs(pieces.reduce((n, p) => n + p.mass, 0) - mass) < 1e-10);
    for (const p of pieces) {
      const { parts } = wood.material(p.log.grain);
      const stock = parts.reduce((n, s) => n + s.left, 0);
      const capacity = parts.reduce((n, s) => n + s.capacity, 0);
      const expected = scene.mass(fuel.dry, stock / capacity) * capacity / full;
      assert.ok(Math.abs(p.mass - expected) < 1e-10);
    }
    grain = pieces.at(-1)!.log.grain;
  }
});

test('the opening span holds a new piece but splits on a fast throw of that same piece', () => {
  for (const thrown of [false, true]) {
    const rng = new Rng(seedOf(17));
    const wood = new Wood(new Life(rng).patches);
    const pile = new Scene(rng.next(), 1440, 900, 0.9);
    wood.layout(pile);
    const log = grip(pile.fresh()!, 0.5, [-0.12, thrown ? 0.72 : 0.37, 0]);
    let scene = thrown ? pile.toss(log, 0, -3, 0.5)! : pile.place(log)!;
    wood.layout(scene);
    for (let i = 0; i < 600 && scene.advance(DT); i++) {
      scene = wood.proceed(scene, true, i * DT);
      wood.layout(scene);
    }
    const halves = scene.logs.filter(l => l.source === 3);
    assert.equal(halves.length, thrown ? 2 : 0);
    if (!thrown) {
      const beam = scene.loads().find(l => l.log.grain === 3)!;
      assert.ok(beam.contacts.some(c => c.other === log.grain && c.force < 0));
      assert.ok(tended(wood, scene, 10).logs.some(l => l.grain === 3));
    }
  }
});
