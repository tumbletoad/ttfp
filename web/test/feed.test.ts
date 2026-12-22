import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BED_TOP, SLANT } from '../src/camera';
import { choose, gap, goal } from '../src/feed';
import { DT } from '../src/grid';
import { Life } from '../src/life';
import { Rng, seedOf } from '../src/rng';
import { grip, inFrame, type Log, Scene, type WoodKind } from '../src/scene';
import { Wood } from '../src/wood';

// TTFP_SOAK=1 npm test runs the same checks through full cycles of burning and replacement.
const soak = process.env.TTFP_SOAK === '1';

const volume = (l: Log) => Math.PI * Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1], l.b[2] - l.a[2]) * (l.ra * l.ra + l.ra * l.rb + l.rb * l.rb) / 3;

/** A fire stepped as Fire.stepOnce steps it, at the reference supply. */
function fire(seed: number, width: number, height: number, setup: Partial<Wood> = {}) {
  const rng = new Rng(seedOf(seed));
  const wood = Object.assign(new Wood(new Life(rng).patches), setup);
  const it = { wood, scene: new Scene(rng.next(), width, height, 0.9), steps: 0, flow: 0,
    added: [] as { t: number; log: Log; pieces: number }[], gone: [] as number[] };
  wood.layout(it.scene);
  const fill = (g: number) => {
    const rows = wood.remnant(g)!.state;
    const parts = wood.material(g).parts;
    return parts.reduce((s, p, i) => s + p.capacity * (1 - rows[4 * i + 3]), 0) / parts.reduce((s, p) => s + p.capacity, 0);
  };
  const run = (seconds: number, supply = 0.08) => {
    for (let end = it.steps + Math.round(seconds / DT); it.steps < end; it.steps++) {
      const t = it.steps * DT;
      let moving = it.scene.advance(DT);
      let next = wood.proceed(it.scene, moving, t);
      if (next === it.scene && !moving && it.steps % 60 === 0) next = wood.tend(it.scene, t, g => it.gone.push(fill(g)));
      if (next !== it.scene) {
        for (const l of next.logs) if (l.source === undefined && !it.scene.logs.some(o => o.grain === l.grain)) {
          it.added.push({ t, log: l, pieces: next.logs.length });
        }
      }
      moving ||= next !== it.scene;
      it.scene = next;
      if (moving) wood.layout(it.scene, false, t);
      it.flow = wood.step(t, it.scene.reach(0.9), supply, 0);
    }
  };
  const hand = (scene: Scene | undefined) => {
    it.scene = scene ?? it.scene;
    wood.layout(it.scene, false, it.steps * DT);
  };
  const litres = () => it.scene.logs.reduce((s, l) => {
    const { dry, parts } = wood.material(l.grain);
    return s + 1e3 * volume(dry) * parts.reduce((a, p) => a + p.left, 0) / parts.reduce((a, p) => a + p.capacity, 0);
  }, 0);
  return Object.assign(it, { run, hand, litres, goal: () => goal(wood.target, it.scene.reach(0.9), wood.autoKind) });
}

test('a pine cone catches with a twig, flames higher and is gone well before a split', () => {
  const lay = (kind: WoodKind) => {
    const it = fire(9, 1920, 1080, { autoFeed: false });
    it.run(20);
    const log = it.scene.fresh('hand', kind)!;
    it.hand(it.scene.add(log, true));
    let caught = Infinity, peak = 0, half = Infinity;
    for (let s = 0.5; s <= 240; s += 0.5) {
      it.run(0.5);
      const now = it.wood.remnant(log.grain)?.state;
      if (!now) break;
      const gas = now[1] + now[5] + now[9];
      if (gas > 2e-5) caught = Math.min(caught, s);
      if (now[3] + now[7] + now[11] > 1.5) half = Math.min(half, s);
      peak = Math.max(peak, gas);
    }
    return { caught, peak, half };
  };
  const twig = lay('twig'), cone = lay('cone'), split = lay('split');
  assert.ok(cone.caught < twig.caught + 5, `cone ${cone.caught} s, twig ${twig.caught} s`);
  assert.ok(cone.peak > 2 * twig.peak, `cone ${cone.peak}, twig ${twig.peak}`);
  assert.ok(cone.half < 0.6 * split.half, `cone ${cone.half} s, split ${split.half} s`);
});

test('the goal grows with the bed and the size, and a narrow fire never gets a piece of more than 60% of it', () => {
  const [narrow, wide] = [0.2, 0.7].map(r => goal('medium', r));
  assert.ok(wide.volume > 3 * narrow.volume && wide.pieces > narrow.pieces);
  assert.ok(goal('small', 0.5).volume < goal('medium', 0.5).volume && goal('medium', 0.5).volume < goal('large', 0.5).volume);
  const sizes = { log: 1.5e-3, split: 0.6e-3, twig: 0.07e-3 };
  const pick = (heat: number, roll: number, room = 8e-3) => choose('mixed', heat, roll, room, k => sizes[k]);
  assert.equal(pick(0.1, 0.9), 'twig');
  assert.equal(pick(0.3, 0.9), 'split');
  assert.equal(pick(1, 0.9), 'log');
  assert.equal(pick(1, 0.1), 'split');
  assert.equal(pick(1, 0.9, 2.4e-3), 'split');
  assert.equal(pick(1, 0.9, 0.9e-3), 'twig');
  assert.equal(choose('log', 0, 0, 1e-4, k => sizes[k]), 'log');
});

test('a widening bed takes long rounds more often and builds its reserve gradually', () => {
  for (const size of ['medium', 'large'] as const) {
    // Widen the lit bed a centimetre at a time.
    const goals = Array.from({ length: 71 }, (_, i) => goal(size, (80 + i) / 200));
    for (const [i, next] of goals.slice(1).entries()) {
      const prev = goals[i];
      assert.ok(next.volume > prev.volume && next.volume < 1.04 * prev.volume);
      assert.ok(next.interval <= prev.interval && next.interval > 0.98 * prev.interval);
    }
    assert.equal(goals[0].longShare, 0);
    assert.equal(goals.at(-1)!.longShare, 1);
    assert.ok(goals.slice(1).every((g, i) => g.longShare >= goals[i].longShare && g.longShare - goals[i].longShare < 0.04));
  }
});

test('a larger fire feeds sooner, as does a depleted one, with time between drops', () => {
  const [small, medium, large] = (['small', 'medium', 'large'] as const).map(size => {
    const want = goal(size, 0.75);
    return gap('log', 0.5, want.volume / 2, want);
  });
  assert.ok(small > medium && medium > large);
  const want = goal('medium', 0.75);
  assert.ok(gap('log', 0.5, 0, want) < medium);
  assert.ok(gap('split', 0, 0, want) >= 38);
});

test('a wide twig fire slows down over the opening logs and catches up on low stock', () => {
  const want = goal('large', 1.46, 'twig');
  const wait = (fraction: number) => gap('branch', 0.5, fraction * want.volume, want);
  assert.ok(wait(0.8) > wait(0.2) && wait(0.2) > wait(0.05));
});

test('a depleted wide twig fire gets distinct loads even with spent wood left in place', () => {
  const amounts = (['small', 'medium', 'large'] as const).map(target => {
    const f = fire(7, 2520, 1080, { autoKind: 'twig', target, clearSpent: false });
    f.wood.step(0, 1, 1e6, 0);
    f.run(240);
    assert.ok(f.flow > 0 && f.added.every(a => a.log.kind === 'twig' && a.pieces <= f.goal().pieces));
    return f.added.reduce((sum, a) => sum + volume(a.log), 0);
  });
  const [small, medium, large] = amounts;
  assert.ok(small > 0 && medium > 1.15 * small && large > 1.15 * medium, amounts.join(', '));
});

test('unattended, the fire keeps its goal with occasional pieces and never fills the bed', () => {
  const f = fire(21, 900, 900);
  const warmup = soak ? 300 : 60, minutes = soak ? 20 : 4;
  f.run(warmup);
  const want = f.goal();
  for (let m = 0; m < minutes; m++) {
    f.run(60);
    assert.ok(f.flow > 0);
    assert.ok(f.litres() > 0.5e3 * want.volume && f.litres() < 1.5e3 * want.volume, `${f.litres()} litres`);
    assert.ok(f.scene.logs.length <= want.pieces + 2);
  }
  const late = f.added.filter(a => a.t >= warmup);
  assert.ok(late.length >= 2 && late.length <= Math.ceil(0.6 * minutes), `${late.length} pieces in ${minutes} minutes`);
  assert.ok(late.slice(1).every((a, i) => a.t - late[i].t >= 38));
});

if (soak) test('a wide mixed fire keeps burning on both sides after the opening wood is spent', () => {
  const f = fire(1, 1280, 720);
  f.run(900);
  let full = 0;
  for (let i = 0; i < 60; i++) {
    f.run(10);
    const parts = f.scene.logs.flatMap(l => f.wood.material(l.grain).parts);
    const burning = (side: number) => parts.some(p => side * p.x > 0.4 && f.wood.data[4 * p.owner + 1] > 0.002);
    if (f.flow > 0.06 && burning(-1) && burning(1)) full++;
  }
  assert.ok(full >= 45, `${full} of 60 samples`);
  assert.ok(f.added.slice(1).every((a, i) => a.t - f.added[i].t >= 38));
});

test('a narrow hearth and a twig-only tender keep burning without overfilling', () => {
  const narrow = fire(53, 390, 844, { target: 'small' });
  narrow.run(soak ? 900 : 180);
  assert.ok(narrow.flow > 0);
  assert.ok(narrow.added.length > 0);
  assert.ok(narrow.added.every(a => volume(a.log) <= 0.6 * narrow.goal().volume));

  const twigs = fire(7, 390, 844, { autoKind: 'twig', target: 'large' });
  twigs.run(soak ? 900 : 300);
  for (let m = 0; m < (soak ? 10 : 2); m++) {
    twigs.run(60);
    assert.ok(twigs.flow > 0);
  }
  // Several twigs can snap between drops. Count every arrival, including fragments already there.
  assert.ok(twigs.added.every(a => a.pieces <= twigs.goal().pieces));
  assert.ok(twigs.added.some(a => a.pieces === twigs.goal().pieces));
  assert.ok(twigs.added.length > (soak ? 10 : 4) && twigs.added.every(a => a.log.kind === 'twig'));
});

test('after rotation the tender aims at the current bed even while the old pile is hot', () => {
  const f = fire(3, 844, 390, { autoKind: 'twig', target: 'large' });
  f.hand(f.scene.fit(390, 844));
  f.run(180);
  assert.ok(f.added.length > 0);
  assert.ok(f.added.every(({ log }) => Math.abs(log.a[0] + log.b[0]) / 2 < f.scene.halfWidth));
});

test('an oversized next log can restart a small fire after the opening pile burns out', () => {
  const f = fire(18, 390, 844, { target: 'small', autoKind: 'log' });
  const next = f.scene.fresh('tender')!;
  assert.ok(0.6 * volume(next) > f.goal().volume);
  f.wood.step(0, 1, 1e6, 0);
  f.run(60);
  assert.deepEqual(f.added.map(a => a.log.grain), [next.grain]);
  assert.equal(f.added[0].log.kind, 'log');
});

test('sweeping a spent piece pauses a due log without restarting recovery', () => {
  for (const fill of [0.05, 0.25]) {
    const f = fire(7, 390, 844, { target: 'small', autoKind: 'log', clearSpent: false });
    const [first, ...rest] = f.scene.logs;
    assert.ok(rest.length);
    for (const log of f.scene.logs) for (const p of f.wood.material(log.grain).parts) {
      p.left = p.capacity * (log === first ? fill : 0.06);
    }
    f.hand(f.scene.remove(first.grain, 'hand'));
    f.run(60, 0);
    assert.ok(f.added.every(a => a.t >= 38));
    assert.equal(f.added.length, fill === 0.05 ? 1 : 0);
  }
});

test('after a sweep the next log can start drying before the last hot remnant disappears', () => {
  const f = fire(31, 390, 844, { target: 'small', autoKind: 'log', clearSpent: false });
  const [first, ...rest] = f.scene.logs;
  for (const log of rest) for (const p of f.wood.material(log.grain).parts) p.left = 0.05 * p.capacity;
  f.hand(f.scene.remove(first.grain, 'hand'));
  f.run(60, 0);
  assert.equal(f.added.length, 0);
  f.run(90, 0);
  assert.ok(f.scene.logs.some(l => rest.some(r => r.grain === l.grain)));
  assert.deepEqual(f.added.map(a => a.log.kind), ['log']);
});

function nextLog(seed: number, kind: 'twig' | 'split', target: Wood['target']) {
  const f = fire(seed, 390, 844, { autoKind: 'log', target });
  let empty = f.scene;
  for (const log of empty.logs) empty = empty.remove(log.grain, 'hand');
  f.hand(empty);
  f.hand(empty.add(empty.fresh('hand', kind)!));
  f.run(180);
  return f.added[0];
}

test('after a single twig, increasing the fire size never delays the next log', () => {
  const [small, medium, large] = (['small', 'medium', 'large'] as const).map(size => nextLog(17, 'twig', size));
  assert.equal(large.log.grain, medium.log.grain);
  assert.equal(medium.log.grain, small.log.grain);
  assert.ok(large.t <= medium.t && medium.t <= small.t, [small.t, medium.t, large.t].join(', '));
});

test('a delivery can catch while leaving the twig within reach', () => {
  for (const [seed, kind] of [[23, 'split'], [100, 'log']] as const) {
    const f = fire(seed, 390, 844);
    let empty = f.scene;
    for (const log of empty.logs) empty = empty.remove(log.grain, 'hand');
    f.hand(empty);
    f.hand(empty.add(empty.fresh('hand', 'twig')!));
    f.run(75);
    const delivery = f.added[0].log;
    assert.equal(delivery.kind, kind);
    assert.ok(f.wood.material(delivery.grain).parts.some(p => f.wood.data[4 * p.owner + 1] > 0));
    const { a, b, grain } = f.scene.logs.find(l => l.kind === 'twig')!;
    const hit = f.scene.pick((a[0] + b[0]) / 2, (a[1] + b[1] - SLANT * (a[2] + b[2])) / 2);
    assert.equal(hit?.log.grain, grain);
  }
});

test('a log catches within two minutes after six twigs crowd a narrow bed', () => {
  const f = fire(1, 390, 844, { autoKind: 'log' });
  f.run(10);
  let empty = f.scene;
  for (const log of empty.logs) empty = empty.remove(log.grain, 'hand');
  f.hand(empty);
  f.run(1);
  for (let i = 0; i < 6; i++) {
    f.run(1);
    f.hand(f.scene.add(f.scene.fresh('hand', 'twig')!));
  }
  assert.equal(f.scene.logs.length, 6);
  f.run(120);
  const log = f.added[0]?.log;
  assert.equal(log?.kind, 'log');
  assert.ok(f.wood.material(log.grain).parts.some(p => f.wood.data[4 * p.owner + 1] > 0));
});

test('after a hand-laid split, Large takes the same next log sooner than Medium', () => {
  const medium = nextLog(4, 'split', 'medium'), large = nextLog(4, 'split', 'large');
  assert.equal(large.log.grain, medium.log.grain);
  assert.ok(large.t < medium.t);
});

test('after removing all but one piece, a twig fits the first minute of recovery but a log does not', () => {
  for (const kind of ['twig', 'log'] as const) {
    const f = fire(7, 900, 900);
    f.run(5);
    f.wood.autoKind = kind;
    let s = f.scene;
    for (const log of s.logs.slice(1)) s = s.remove(log.grain, 'hand');
    f.hand(s);
    f.run(60);
    assert.ok(f.added.every(a => a.t >= 5 + 38));
    assert.equal(f.added.length > 0, kind === 'twig');
  }
});

test('taking wood out holds the tender back, then it fills back up to the goal', () => {
  const f = fire(7, 900, 900);
  f.run(soak ? 600 : 5);
  const t0 = f.steps * DT, before = f.litres();
  let s = f.scene;
  for (const l of s.logs.slice(0, 3)) s = s.remove(l.grain, 'hand');
  f.hand(s);
  const after = f.litres();
  f.run(120);
  const fed = () => f.added.filter(a => a.t > t0).map(a => a.t - t0);
  assert.ok(fed().every(t => t >= 38), `${fed()}`);
  // Two minutes refill at most a fifth of the goal, give or take the last piece.
  assert.ok(f.litres() < after + 0.2e3 * f.goal().volume + 1.6, `${after} ${f.litres()}`);
  // Isolate the tender's clock from further fuel loss. The soak burns through the whole recovery.
  if (!soak) f.steps += Math.round(775 / DT);
  f.run(soak ? 780 : 5);
  assert.ok(fed().some(t => t >= 120));
  assert.ok(f.litres() > 0.8 * Math.min(before, 1e3 * f.goal().volume), `${before} ${f.litres()}`);
});

test('an emptied hearth waits for the visitor, and switching automatic on again hands it back', () => {
  const f = fire(21, 1440, 900);
  f.run(soak ? 120 : 5);
  let s = f.scene;
  for (const l of s.logs.slice()) s = s.remove(l.grain, 'hand');
  f.hand(s);
  f.run(1200);
  assert.equal(f.scene.logs.length, 0);
  f.wood.autoFeed = false;
  f.run(5);
  f.wood.autoFeed = true;
  f.run(soak ? 120 : 5);
  assert.ok(f.scene.logs.length > 0);
});

test('a log follows the last twig to burn out even with wood outside the picture', () => {
  for (const crop of [false, true]) {
    const f = fire(2, 1440, 900, { target: 'small', autoKind: 'log', clearSpent: false });
    let empty = f.scene.fit(390, 844);
    for (const log of empty.logs) if (!crop || inFrame(log, empty.halfWidth)) empty = empty.remove(log.grain, 'hand');
    f.hand(empty);
    f.run(180);
    assert.equal(f.added.length, 0);
    assert.equal(f.scene.logs.length > 0, crop);
    f.hand(f.scene.add(f.scene.fresh('hand', 'twig')!));
    f.run(60);
    assert.equal(f.added.length, 0);
    f.run(240);
    const log = f.added[0]?.log;
    assert.equal(log?.kind, 'log');
    assert.ok(f.wood.material(log.grain).parts.some(p => f.wood.data[4 * p.owner + 1] > 0));
  }
});

test('moving an existing log delays the next automatic delivery', () => {
  const f = fire(17, 1280, 720, { target: 'large' });
  const log = f.scene.logs[0], held = f.scene.hold(log, 0.5);
  f.wood.layout(held, true);
  f.wood.proceed(held, true, 0, true);
  f.steps++;
  f.hand(held.place(log));
  f.run(60);
  assert.ok(f.added[0]?.t >= 38, `first addition at ${f.added[0]?.t}`);
});

for (const mode of ['manual', 'restart', 'regrip', 'cancel']) test(`automatic delivery after a long drag (${mode})`, () => {
  const f = fire(21, 900, 900, { autoFeed: false });
  let empty = f.scene;
  for (const log of empty.logs) empty = empty.remove(log.grain, 'hand');
  f.hand(empty);
  f.run(5);
  if (mode !== 'manual') {
    f.wood.autoFeed = true;
    f.run(DT); // Interrupt the first automatic delivery.
  }
  const log = empty.fresh()!;
  if (mode === 'regrip') f.hand(empty.place(log));
  const held = f.scene.hold(log, 0.5);
  f.wood.layout(held, true, f.steps * DT);
  for (let end = f.steps + 45 * 60; f.steps < end; f.steps++) {
    const t = f.steps * DT;
    f.wood.proceed(held, true, t, true);
    f.wood.step(t, held.reach(0.9), 0.08, 0);
  }
  const released = f.steps * DT;
  const next = mode === 'cancel' ? empty.resume(held, log.grain) : held.place(log)!;
  f.wood.release(next, released);
  f.hand(next);
  if (mode === 'cancel') {
    assert.equal(f.wood.remnant(log.grain), undefined);
    f.run(5 * DT);
    assert.equal(f.added.length, 1);
    return;
  }
  f.wood.autoFeed = true;
  f.run(60);
  assert.ok(f.added[0]?.t >= released + 38, `first addition at ${f.added[0]?.t}`);
});

test('the visitor can lay wood past the goal in automatic, and the tender waits it out', () => {
  const f = fire(53, 900, 900, { target: 'small' });
  // On weak coals even a large pile looks short of live fuel. The soak starts with a hot pile.
  if (!soak) {
    f.wood.bedHeat = () => 0.1;
    f.wood.step(0, 1, 1e6, 0);
  }
  f.run(soak ? 300 : 8);
  let s = f.scene;
  for (let i = 0; i < 8; i++) s = s.add(s.fresh()!) ?? s;
  assert.equal(s.logs.length, f.scene.logs.length + 8);
  f.hand(s);
  assert.ok(f.litres() > 1e3 * f.goal().volume);
  const mine = s.logs.slice(-8).map(l => l.grain), t0 = f.steps * DT;
  f.run(soak ? 300 : 60);
  assert.ok(mine.every(g => f.scene.logs.some(l => l.grain === g || l.source === g)));
  assert.ok(!f.added.some(a => a.t > t0));
});

test('cold wood along the edges leaves room for a fire on the coals', () => {
  const f = fire(7, 1200, 900, { target: 'small', autoKind: 'log', autoFeed: false });
  let s = f.scene;
  for (const l of f.scene.logs) s = s.remove(l.grain, 'hand');
  for (const z of [-0.17, 0.18]) for (const x of [-0.39, 0, 0.39]) {
    const l = s.fresh()!;
    const yaw = Math.atan2(l.b[2] - l.a[2], l.b[0] - l.a[0]);
    s = s.place(grip(l, 0.5, [x, 0.21, z], -yaw))!;
  }
  f.hand(s);
  f.run(60);
  assert.ok(f.litres() > 1.5e3 * f.goal().volume);
  assert.equal(f.flow, 0);
  f.wood.autoFeed = true;
  f.run(60);
  assert.equal(f.added.length, 1);
  assert.ok(f.flow > 0);
});

test('tidying takes a spent, cool piece early only when another piece glows', () => {
  const removed = (fill: number, clearSpent: boolean, glowing = true) => {
    const f = fire(53, 390, 844, { clearSpent });
    const [first, ...others] = f.scene.logs;
    assert.ok(others.length);
    for (const p of f.wood.material(first.grain).parts) {
      p.left = fill * p.capacity;
      p.kelvin = 300;
    }
    if (!glowing) for (const log of others) for (const p of f.wood.material(log.grain).parts) p.kelvin = 300;
    const next = f.wood.tend(f.scene, 1);
    return !next.logs.some(l => l.grain === first.grain);
  };
  assert.ok(removed(0.03, false));
  assert.ok(!removed(0.05, false));
  assert.ok(removed(0.11, true));
  assert.ok(!removed(0.13, true));
  assert.ok(!removed(0.11, true, false));
});

test('tidying takes a spent piece in front of the coals while it still glows, and leaves one at the back', () => {
  const removed = (front: boolean, fill: number) => {
    const f = fire(53, 1440, 900);
    const deep = [...f.scene.logs].sort((a, b) => a.a[2] + a.b[2] - b.a[2] - b.b[2]);
    const piece = deep.at(front ? -1 : 0)!;
    for (const p of f.wood.material(piece.grain).parts) {
      p.left = fill * p.capacity;
      p.kelvin = 900;
    }
    return !f.wood.tend(f.scene, 1).logs.some(l => l.grain === piece.grain);
  };
  assert.ok(removed(true, 0.11));
  assert.ok(!removed(true, 0.13));
  assert.ok(!removed(false, 0.11));
});

if (soak) test('an automatic fire keeps the coals in sight', () => {
  const shares = [1, 2].map(seed => {
    const f = fire(seed, 1920, 1080);
    f.run(600);
    let open = 0, all = 0;
    for (let minute = 0; minute < 20; minute++) {
      f.run(60);
      for (let x = -0.6; x <= 0.6; x += 0.02) for (const z of [0, 0.03, 0.06, 0.09]) {
        all++;
        if (!f.scene.pick(x, BED_TOP - SLANT * z)) open++;
      }
    }
    return open / all;
  });
  assert.ok(Math.min(...shares) > 0.27, `${shares}`);
});

if (soak) test('tidying takes nearly burned wood to the coals early, never sooner and never without it', () => {
  const fills = (clearSpent: boolean) => {
    const f = fire(53, 390, 844, { clearSpent });
    // Burn three times as fast, so pieces come to their end within the test.
    f.run(1200, 0.24);
    return f.gone;
  };
  const kept = fills(false), tidied = fills(true);
  assert.ok(kept.length && kept.every(v => v < 0.04));
  assert.ok(tidied.some(v => v >= 0.04) && tidied.every(v => v < 0.12));
});

test('cold coals get no wood, weak coals get kindling and a hot bed gets logs or splits', () => {
  const kinds = (heat: number) => {
    const f = fire(21, 1440, 900, { bedHeat: () => heat });
    // Burn the opening pile out at once: the hearth empties by itself, not by hand.
    f.wood.step(0, 1, 1e6, 0);
    f.run(soak ? 300 : 30);
    return f.added.map(a => a.log.kind);
  };
  assert.deepEqual(kinds(0), []);
  assert.equal(kinds(0.1)[0], 'twig');
  assert.ok(['log', 'split'].includes(kinds(1)[0]!));
});

test('the same seed lays the same wood at the same moments', () => {
  const lay = () => {
    const f = fire(soak ? 21 : 53, 900, 900);
    f.run(soak ? 600 : 100);
    assert.ok(f.added.length >= 2);
    return f.added.map(a => `${a.log.grain}:${a.log.kind}:${a.t.toFixed(4)}`).join();
  };
  assert.equal(lay(), lay());
});

test('after a late sweep the replacement catches while the last wood still burns', () => {
  const f = fire(31, 390, 844, { target: 'small', autoKind: 'log', clearSpent: false });
  f.run(750);
  const [last, top] = f.scene.logs;
  f.hand(f.scene.remove(top.grain, 'hand'));
  f.run(60);
  const flow = (l: Log) => f.wood.material(l.grain).parts.reduce((sum, p) => sum + f.wood.data[4 * p.owner + 1], 0);
  assert.ok(flow(last) > 0);
  assert.ok(f.scene.logs.some(l => l.grain !== last.grain && l.source === undefined && flow(l) > 0.002));
});

test('after narrowing the hearth, wood outside the picture does not delay a late replacement', () => {
  const f = fire(26, 1920, 1080, { target: 'small', autoKind: 'log' });
  f.run(860);
  const crop = f.scene.fit(390, 844);
  const top = crop.logs.find(l => inFrame(l, crop.halfWidth) === 1)!;
  f.hand(crop.remove(top.grain, 'hand'));
  const before = f.added.length;
  f.run(60);
  const delivery = f.added[before];
  assert.ok(delivery && delivery.t >= 860 + 38);
  assert.ok(f.scene.logs.some(l => l.grain === delivery.log.grain && inFrame(l, crop.halfWidth)));
  assert.ok(f.wood.material(delivery.log.grain).parts.some(p => f.wood.data[4 * p.owner + 1] > 0));
});
