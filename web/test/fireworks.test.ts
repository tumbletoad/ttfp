import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FLOOR, SLANT, VIEW_HEIGHT } from '../src/camera';
import type { Fire } from '../src/fire';
import { COMET, CRUMBLES, type Cue, type Firework, FIREWORKS, Fireworks, GLINT, type Hearth, MAX_EMITS, MAX_GUSTS, MAX_LAMPS, MAX_PIECES, SHAPES, SMOKE, SPARK, spot, STAR } from '../src/fireworks';
import { STEP } from '../src/grid';
import { defaults } from '../src/life';
import { seedOf } from '../src/rng';
import type { V3 } from '../src/scene';
import { MOTES, Show, Slots } from '../src/show';
import { hearth } from './hearth';

/** An empty hearth of flat stone at one temperature. */
function stone(kelvin: number, half = 0.7, seed = 7) {
  const blasts: { at: V3; power: number }[] = [];
  const world: Hearth & { kelvin: number } = { kelvin, half, floor: () => FLOOR, press: () => undefined, heat() { return this.kelvin; }, blast: (at, power) => blasts.push({ at, power }), thud() {} };
  const show = new Fireworks(seedOf(seed));
  const run = (seconds: number, each?: () => void) => {
    for (let i = 0; i < seconds * 60; i++) {
      show.step(world);
      each?.();
    }
  };
  return { world, show, blasts, run };
}
const burn = (fire: Fire, seconds: number, each?: () => void) => {
  const params = defaults();
  for (let i = 0; i < seconds * 60; i++) {
    fire.advance(1 / 60, params, 1);
    each?.();
  }
};
const reach = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

test('no firework lights on a cold hearth, however long it lies there', () => {
  for (const kind of FIREWORKS) {
    const { show, world, run, blasts } = stone(320);
    const piece = show.add(kind, [0, 0.4, 0])!;
    run(600);
    assert.equal(piece.state, 'ready', kind);
    assert.ok(piece.kelvin < 330 && !blasts.length && !show.burning);
    // It is no dud. Heat still lights it.
    world.kelvin = 1100;
    run(4);
    assert.notEqual(piece.state, 'ready', kind);
  }
});

test('a cracker tells how much wood stands around it, and what hides it counts most', () => {
  const heard = (wood: (x: number, y: number, z: number) => boolean) => {
    const { show, world, run } = stone(1200), shut: number[] = [];
    show.add('cracker', [0, 0.2, 0]);
    // Near enough to answer, too far to touch it where it lies.
    world.press = ([x, y, z], r) => r < 0.003 && wood(x, y - FLOOR, z) ? { depth: 0.01, out: [0, 1, 0] } : undefined;
    run(20, () => { for (const c of show.cues) if (c.kind === 'bang') shut.push(c.shut!); });
    assert.equal(shut.length, 1);
    return shut[0];
  };
  const open = heard(() => false), beside = heard((x, y) => x < -0.035 && y < 0.1), before = heard((x, y, z) => z > 0.03 && Math.abs(x) < 0.02);
  assert.equal(open, 0);
  assert.ok(beside > 0 && beside < 0.3 && before >= 0.5 && before < 0.8, `${beside} ${before}`);
  assert.equal(heard((x, y, z) => Math.hypot(x, y, z) > 0.05), 1);
});

test('a fuse needs time in the heat, longer in a weaker one, and cools down between', () => {
  const waits = [1200, 900, 650].map(kelvin => {
    const { show, run } = stone(kelvin);
    const piece = show.add('cracker', [0, 0.2, 0])!;
    let t = 0;
    run(20, () => { if (piece.state === 'ready') t++; });
    return t / 60;
  });
  assert.ok(waits[0] > 0.25 && waits[0] < waits[1] && waits[1] < waits[2] && waits[2] < 8, `${waits}`);
  // Passing through a flame does not light it.
  const { show, world, run } = stone(1200);
  const piece = show.add('cracker', [0, 0.2, 0])!;
  for (let i = 0; i < 20; i++) {
    world.kelvin = 1200;
    run(0.12);
    world.kelvin = 300;
    run(3);
  }
  assert.equal(piece.state, 'ready');
});

test('every kind burns a visible, sounding fuse before its show, then clears up after itself', () => {
  for (const kind of FIREWORKS) {
    const { show, world, run } = stone(1200);
    const piece = show.add(kind, [0, 0.2, 0])!;
    let fuse = 0, first: number | undefined, t = 0;
    run(24, () => {
      t++;
      // The step that lights it only spits. From the next one it burns.
      if (piece.state === 'lit' && fuse++) {
        assert.ok(show.emits.length && show.lamps.length, `${kind}: the fuse shows`);
        assert.ok(show.hums.some(h => h.kind === 'fuse' && h.id === piece.id), `${kind}: the fuse sounds`);
      }
      if (piece.state === 'firing') first ??= t;
      world.kelvin = 300;
      if (t < 120 && piece.state === 'ready') world.kelvin = 1200;
    });
    assert.ok(fuse / 60 > 0.7 * SHAPES[kind].fuse && fuse / 60 < 1.3 * SHAPES[kind].fuse, `${kind}: ${fuse / 60} s of fuse`);
    if (kind !== 'cracker' && kind !== 'bigcracker') assert.ok(first);
    // Its casing crumbles, the last smoke clears and nothing is left to step or draw.
    assert.ok(CRUMBLES < 12 && !show.active && !show.pieces.length && !show.shells.length, kind);
    assert.ok(!show.emits.length && !show.lamps.length && !show.hums.length, kind);
  }
});

test('removing a firing piece releases its remaining shots without disturbing the other show', () => {
  const { show, run } = stone(1200);
  const candle = show.add('candle', [-0.3, 0.2, 0])!, cake = show.add('cake', [0.3, 0.2, 0])!;
  run(3);
  assert.equal(show['programs'].size, 2);
  assert.ok(show.remove(candle.id));
  assert.deepEqual([...show['programs'].keys()], [cake.id]);
  show.clear();
  assert.equal(show['programs'].size, 0);
});

test('water puts out a fuse, and it has to dry before it can catch again', () => {
  const { show, world, run } = stone(1200);
  const piece = show.add('fountain', [0, 0.2, 0])!;
  while (piece.state === 'ready') run(1 / 60);
  assert.equal(piece.state, 'lit');
  run(0.3);
  const [x, y, z] = show.tip(piece);
  for (let i = 0; i < 8; i++) show.douse(x, y - SLANT * z, 0.05);
  assert.equal(piece.state, 'ready');
  let wet = 0;
  while (piece.state === 'ready' && wet < 600) { run(1 / 60); wet++; }
  assert.ok(wet > 90 && wet < 600, `${wet}`);
  world.kelvin = 300;
  run(3);
  assert.equal(piece.state, 'firing');
  const at = show.tip(piece);
  show.douse(at[0], at[1] - SLANT * at[2], 0.2);
  assert.equal(piece.state, 'firing', 'a burning charge does not mind the water');
});

test('a fuse put out is heard once and keeps what is left of it, also after a reload', () => {
  const fire = hearth(14, 1280, 720), show = fire.fireworks, heard: string[] = [];
  Object.assign(fire, { sound: new Proxy({}, { get: (_, what) => what === 'celebrate' ? (cues: Cue[]) => heard.push(...cues.map(c => c.kind)) : what === 'bursts' ? { copy() {}, listen: () => 0 } : () => {} }) });
  fire['world'].heat = () => 300;
  const piece = show.add('cake', [0.72, 0.09, 0.18])!;
  burn(fire, 1);
  const spray = (tool: 'torch' | 'water') => {
    const [x, y, z] = show.tip(piece);
    fire.spray(tool, x, y - SLANT * z);
    burn(fire, 1 / 60);
  };
  for (let i = 0; i < 120 && piece.state !== 'lit'; i++) spray('torch');
  burn(fire, 0.7);
  const tip = show.tip(piece);
  for (let i = 0; i < 90 && piece.state === 'lit'; i++) spray('water');
  const { left } = piece;
  assert.ok(piece.state === 'ready' && left > 0.2 && left < 1.1, `${piece.state} ${left}`);
  assert.ok(reach(show.tip(piece), tip) < 0.012, 'it does not grow back');
  burn(fire, 1);
  assert.equal(heard.filter(kind => kind === 'out').length, 1);
  const again = hearth(14, 1280, 720, JSON.parse(JSON.stringify(fire.save()))), [kept] = again.fireworks.pieces;
  assert.ok(kept.left === left && reach(again.fireworks.tip(kept), show.tip(piece)) < 1e-9);
  again['world'].heat = () => 1500;
  let burned = 0;
  burn(again, 8, () => { burned += Number(kept.state === 'lit'); });
  assert.ok(kept.state === 'firing' && Math.abs(burned / 60 - left) < 0.05, `${burned / 60} s of ${left}`);
});

test('a cracker an older version saved wakes in its new size, where it lay and with what is left of its fuse', () => {
  const { show } = stone(300), way: V3 = [0.6, 0, 0.8], mid: V3 = [0.1, FLOOR + 0.0105, 0.05];
  const [a, b] = [-0.023, 0.023].map(u => mid.map((v, i) => v + u * way[i]) as V3);
  show.restore([{ kind: 'cracker', a, b, wet: 1.5, left: 0.6 }]);
  const [p] = show.pieces;
  assert.ok(Math.abs(reach(p.a, p.b) - SHAPES.cracker.length) < 1e-9 && reach(middle(p), mid) < 1e-9);
  assert.ok(reach(p.b, mid.map((v, i) => v + SHAPES.cracker.length / 2 * way[i]) as V3) < 1e-9, 'it points where it did');
  assert.deepEqual([p.state, p.wet, p.left], ['ready', 1.5, 0.6]);
});

test('each kind has its own rhythm of shots', () => {
  const cues = (kind: Firework) => {
    const { show, world, run } = stone(1200), found: Record<string, number> = {};
    show.add(kind, [0, 0.2, 0]);
    run(20, () => {
      for (const cue of show.cues) found[cue.kind] = (found[cue.kind] ?? 0) + 1;
      if (show.burning) world.kelvin = 300;
    });
    return found;
  };
  const [small, big] = [cues('cracker'), cues('bigcracker')];
  assert.ok(small.bang === 1 && !small.boom && big.boom === 1 && !big.bang, 'the two crackers sound different');
  assert.equal(cues('string').snap, 40);
  const rocket = cues('rocket');
  assert.ok(rocket.rise === 1 && rocket.burst === 1 && rocket.crackle >= 1);
  const cake = cues('cake');
  assert.ok(cake.launch >= 15 && cake.burst === cake.launch, JSON.stringify(cake));
  assert.ok(!cues('fountain').bang && !cues('fountain').burst);
  assert.equal(cues('spinner').burst, 1);
  const candle = cues('candle');
  assert.ok(candle.loft === 8 && candle.burst === 1 && !candle.bang && !candle.launch, JSON.stringify(candle));
  const peacock = cues('peacock');
  assert.ok(peacock.rush === 29 && peacock.crackle === 29 && !peacock.bang && !peacock.launch && !peacock.burst, JSON.stringify(peacock));
});

test('a peacock opens its fan from side to side and back, closes it from the edges and shows its whole tail at once', () => {
  for (const [half, x] of [[0.7, 0], [0.7, 0.55], [0.21, -0.1], [0.21, 0.15]]) {
    const { show, run } = stone(1100, half), piece = show.add('peacock', [x, 0.2, 0])!, at = `${x} in a picture ${2 * half} m wide`;
    const feathers: { s: Fireworks['shells'][number]; t: number; from: number; top: number }[] = [];
    let t = 0, was = 0, jump = 0;
    run(16, () => {
      t++;
      for (const s of show.shells) {
        const y = s.at[1] - SLANT * s.at[2];
        let one = feathers.find(q => q.s === s);
        if (!one) feathers.push(one = { s, t, from: y, top: y });
        one.top = Math.max(one.top, y);
        assert.ok(Math.abs(s.at[0]) < half && y < VIEW_HEIGHT, `${at}: a feather leaves the picture`);
      }
      const light = show.lamps.reduce((sum, l) => sum + l.power, 0);
      jump = Math.max(jump, light - was);
      was = light;
    });
    assert.equal(feathers.length, 29, at);
    assert.ok(feathers.every(q => q.top - q.from > 0.15), `${at}: ${feathers.map(q => (q.top - q.from).toFixed(2))} m of climb`);
    // Where each one ends, in the order they left.
    const ends = feathers.map(q => q.s.at[0]), steps = (from: number, to: number) => ends.slice(from + 1, to).map((end, i) => end - ends[from + i]);
    const way = Math.sign(ends[6] - ends[0]), wide = 2 * Math.min(0.42, half - 0.045);
    assert.ok(steps(0, 7).every(d => way * d > 0.02) && steps(7, 14).every(d => way * d < -0.02), `${at}: ${ends}`);
    const pairs = [14, 16, 18].map(i => ends[i + 1] - ends[i]);
    assert.ok(pairs[0] > pairs[1] && pairs[1] > pairs[2] && pairs[2] > 0, `${at}: ${ends}`);
    const tail = feathers.slice(20), spread = tail.map(q => q.s.at[0]);
    assert.ok(tail.every(q => q.t === tail[0].t) && tail[0].t - feathers[19].t > 60, at);
    assert.ok(Math.max(...spread) - Math.min(...spread) > 0.9 * wide, `${at}: a tail ${Math.max(...spread) - Math.min(...spread)} m wide`);
    assert.ok(jump < 0.06, `${at}: the light jumps by ${jump}`);
    assert.ok(piece.state === 'spent' && !show.shells.length && !show.hums.length, at);
  }
});

test('the tail of a peacock opens whole in a crowd too', () => {
  const lots: [Firework[], number][] = [[Array(20).fill('peacock'), 14], [Array.from({ length: 20 }, (_, i) => (['peacock', 'cake', 'candle'] as const)[i % 3]), 10]];
  for (const [lay, longest] of lots) {
    const { show, run } = stone(1500), seen = new Set<Fireworks['shells'][number]>(), peacocks = lay.filter(kind => kind === 'peacock').length;
    for (const [i, kind] of lay.entries()) show.add(kind, [0.06 * (i - 9.5), 0.2, 0]);
    let feathers = 0, eyes = 0, waited = 0, lasts = 0;
    run(30, () => {
      const fresh = show.shells.filter(s => !seen.has(s)), tail = fresh.filter(s => s.burst?.shape === 'eye').length, rushes = show.cues.filter(c => c.kind === 'rush').length;
      for (const s of fresh) seen.add(s);
      assert.equal(tail % 9, 0, `${tail} feathers of a tail`);
      assert.equal(fresh.filter(s => s.feather).length, rushes, 'a sound without its feather');
      assert.ok(show.shells.length <= 40);
      eyes += tail;
      feathers += rushes;
      for (const s of show.shells) waited = Math.max(waited, s.brush.steps, s.dust.steps);
      for (const p of show.pieces) if (p.state === 'firing' && p.kind === 'peacock') lasts = Math.max(lasts, p.age);
    });
    assert.ok(eyes === 9 * peacocks && feathers === 29 * peacocks, `${eyes} eyes, ${feathers} feathers`);
    assert.ok(waited < 9, `a trail waits ${waited} steps`);
    assert.ok(lasts < longest, `a show of ${lasts} s`);
  }
});

test('peacocks in a crowd open every eye in both colors and leave room for the jets and trails of the others', () => {
  // Tapped in turns, wheels that lift off under full tails, tails only, and four kinds at once.
  const turns = (kinds: Firework[], every = 0) => Array.from({ length: 20 }, (_, i): [Firework, number] => [kinds[i % kinds.length], every * i]);
  const lots: [Firework, number][][] = [
    turns(['peacock', 'fountain']), turns(['peacock', 'fountain'], 12), turns(['peacock'], 12), turns(['peacock', 'cake', 'candle', 'fountain']),
    Array.from({ length: 20 }, (_, i) => i < 8 ? ['peacock', 0] : ['spinner', 380]),
  ];
  for (const lay of lots) for (const half of [0.7, 0.21]) {
    const { show, run } = stone(1500, half), dark = new Map<string, number>(), drawn = new Map<object, number>(), spacing = Math.min(0.06, half / 11);
    const scene = `${[...new Set(lay.map(([kind]) => kind))].join(' and ')}, ${lay[1][1]} steps apart, half width ${half}`;
    let t = 0, laid = 0, eyes = 0, darkest = 0, where = '', tails: Fireworks['shells'] = [];
    const lit = (name: string, seen: boolean) => {
      const steps = seen ? 0 : (dark.get(name) ?? 0) + 1;
      dark.set(name, steps);
      if (steps > darkest) [darkest, where] = [steps, name];
    };
    run(36, () => {
      for (; laid < 20 && t >= lay[laid][1]; laid++) show.add(lay[laid][0], [spacing * (laid - 9.5), 0.2, 0]);
      t++;
      // Only what is left after the cut reaches the picture.
      for (const s of tails) if (!show.shells.includes(s)) {
        const own = show.emits.filter(e => e.keep && reach(e.at, s.at) < 1e-6);
        assert.equal(new Set(own.filter(e => e.kind === STAR).map(e => e.color.join())).size, 2, `${scene}: an eye without one of its colors`);
        assert.ok(own.some(e => e.kind === GLINT), `${scene}: an eye that crackles without a glint`);
        eyes++;
      }
      tails = show.shells.filter(s => s.burst?.shape === 'eye');
      for (const p of show.pieces) if (p.state === 'firing') {
        if (p.kind === 'fountain' && p.age > 0.2 && p.age < 8) for (const kind of [STAR, SPARK])
          lit(`jet ${kind} of fountain ${p.id}`, show.emits.some(e => e.kind === kind && !e.track && e.speed[1] > 0.5 && reach(e.at, p.b) < 0.02));
        if (p.kind === 'spinner' && p.age > 0.1)
          lit(`spinner ${p.id}`, show.emits.some(e => e.kind === STAR && reach(middle(p), e.at) < 0.03 && reach([0.7 * p.va[0], 0.7 * p.va[1], 0.5 * p.va[2]], e.drift) < 0.05));
      }
      for (const s of show.shells) for (const { steps } of [s.brush, s.dust]) if (steps > darkest) [darkest, where] = [steps, 'a trail'];
      for (const { track, span } of show.emits) if (track) {
        const last = drawn.get(track);
        if (last !== undefined) assert.equal(Math.round(60 * span), t - last, `${scene}: a trail with a hole in it`);
        drawn.set(track, t);
      }
    });
    assert.equal(eyes, 9 * lay.filter(([kind]) => kind === 'peacock').length, scene);
    assert.ok(darkest < 9, `${scene}: ${where} dark for ${darkest} steps`);
  }
});

test('a Roman candle lofts single stars at an uneven pace, no two of a color in a row, and the last sinks in pieces', () => {
  for (const [half, x] of [[0.7, 0], [0.7, 0.5], [0.21, -0.1]]) {
    const { show, run } = stone(1100, half), piece = show.add('candle', [x, 0.2, 0])!, at = `${x} in a picture ${2 * half} m wide`;
    type Star = Fireworks['shells'][number];
    const stars: { s: Star; t: number; from: number; top: number }[] = [];
    let t = 0, was = 0, jump = 0;
    run(24, () => {
      t++;
      for (const s of show.shells) {
        const y = s.at[1] - SLANT * s.at[2];
        let star = stars.find(q => q.s === s);
        if (!star) stars.push(star = { s, t, from: y, top: y });
        star.top = Math.max(star.top, y);
        assert.ok(Math.abs(s.at[0]) < half && y < VIEW_HEIGHT, `${at}: a star leaves the picture`);
      }
      const light = show.lamps.reduce((sum, l) => sum + l.power, 0);
      jump = Math.max(jump, light - was);
      was = light;
    });
    const lofted = stars.slice(0, 8), rest = stars.slice(8), gaps = lofted.slice(1).map((s, i) => (s.t - lofted[i].t) / 60);
    assert.ok(lofted.every(s => s.top - s.from > 0.15), `${at}: ${lofted.map(s => (s.top - s.from).toFixed(2))} m of climb`);
    assert.ok(lofted.every((s, i) => !i || s.s.trail !== lofted[i - 1].s.trail), at);
    assert.ok(Math.min(...gaps) > 0.25 && Math.max(...gaps) < 2.3 && Math.max(...gaps) > 2 * Math.min(...gaps), `${at}: ${gaps}`);
    assert.ok(rest.length === 6 && rest.every(s => s.s.at[1] - SLANT * s.s.at[2] < s.from - 0.1), at);
    assert.ok(jump < 0.06, `${at}: the light jumps by ${jump}`);
    assert.ok(piece.state === 'spent' && !show.shells.length && !show.hums.length, at);
  }
});

test('a star of a Roman candle glances off wood in its way', () => {
  const { show, world, run } = stone(1100), beam: V3 = [0.03, 0.55, 0], thick = 0.05;
  world.press = (p, r) => {
    const d = Math.hypot(p[0] - beam[0], p[1] - beam[1]);
    return d < thick + r ? { depth: thick + r - d, out: [(p[0] - beam[0]) / d, (p[1] - beam[1]) / d, 0] } : undefined;
  };
  show.add('candle', [0, 0.2, 0]);
  let near = 1, aside = 0;
  run(10, () => {
    for (const s of show.shells) {
      near = Math.min(near, Math.hypot(s.at[0] - beam[0], s.at[1] - beam[1]));
      aside = Math.max(aside, Math.abs(s.at[0]));
    }
  });
  assert.ok(near > thick && near < thick + 0.02 && aside > 0.08, `${near} from its axis, ${aside} m aside`);
});

test('one step hands the picture, the light and the gas a bounded amount, however much goes off', () => {
  const { show, world, run, blasts } = stone(1500);
  let most = 0;
  for (let i = 0; i < 3 * MAX_PIECES; i++) show.add(FIREWORKS[i % FIREWORKS.length], [0.4 * Math.sin(i), 0.3, 0.05 * Math.cos(i)]);
  assert.equal(show.pieces.length, MAX_PIECES);
  run(30, () => {
    assert.ok(show.emits.length <= MAX_EMITS && show.lamps.length <= MAX_LAMPS && show.gusts.length <= MAX_GUSTS);
    assert.ok(show.shells.length <= 40);
    for (const e of show.emits) assert.ok([...e.at, ...e.drift, ...e.dir, e.count, e.size].every(Number.isFinite));
    for (const p of show.pieces) {
      assert.ok([...p.a, ...p.b].every(Number.isFinite) && Math.abs(p.a[0]) <= world.half && p.a[1] > FLOOR - 0.02, p.kind);
      assert.ok(p.a[1] < 1.5, p.kind);
    }
    most = Math.max(most, show.lamps.reduce((sum, l) => sum + l.power, 0));
  });
  assert.ok(!show.active && blasts.length > 100);
  // All of it together gives no more light than two crackers, so the hearth does not turn white.
  assert.ok(most > 0.14 && most <= 0.28, `${most}`);
  assert.ok(show.exposure > 0.9, 'and once it is over a new one looks as bright as the first');
});

test('in a crowd every shot leaves with its sound, every finale has its lanterns and no trail breaks off', () => {
  // Thrown one after another, and all lit at once.
  const lots: [Firework[], number][] = [
    [Array(20).fill('candle'), 18],
    [Array.from({ length: 20 }, (_, i) => i % 2 ? 'candle' : 'cake'), 0],
    [Array.from({ length: 20 }, (_, i) => i % 5 < 3 ? 'spinner' : 'candle'), 0],
  ];
  for (const [lay, every] of lots) {
    const { show, run } = stone(1500), seen = new Set<Fireworks['shells'][number]>();
    const drawn = new Map<object, { at: V3; from: number }>();
    let t = 0, laid = 0, shots = 0, finales = 0, sinking = 0, waited = 0, gap = 0;
    run(40, () => {
      for (; laid < lay.length && t >= every * laid; laid++) show.add(lay[laid], [0.06 * (laid - 9.5), 0.2, 0]);
      t++;
      const fresh = show.shells.filter(s => !seen.has(s)), lanterns = fresh.filter(s => s.sways !== undefined).length;
      for (const s of fresh) seen.add(s);
      const cues = show.cues.filter(c => c.kind === 'loft' || c.kind === 'launch').length;
      assert.equal(fresh.length - lanterns, cues, 'a sound without its shot');
      shots += cues;
      const opened = show.cues.filter(c => c.kind === 'burst' && c.power === 0.3).length;
      assert.ok(lanterns >= 3 * opened, `${lanterns} lanterns for ${opened} finales`);
      finales += opened;
      sinking += lanterns;
      for (const s of show.shells) waited = Math.max(waited, s.brush.steps, s.dust.steps);
      for (const p of show.pieces) waited = Math.max(waited, p.spit.steps);
      // Where it could not be drawn for a while, the next stretch starts where the last one ended.
      for (const { track, at, back, span } of show.emits) if (track) {
        const last = drawn.get(track), steps = Math.round(60 * span);
        waited = Math.max(waited, steps);
        if (last) assert.equal(t - last.from, steps, 'a trail with a hole in it');
        if (last && show.shells.some(s => s.dust === track)) gap = Math.max(gap, reach(last.at, [at[0] + back[0], at[1] + back[1], at[2] + back[2]]));
        drawn.set(track, { at, from: t });
      }
    });
    assert.equal(shots, lay.reduce((sum, kind) => sum + (kind === 'cake' ? 19 : kind === 'candle' ? 8 : 0), 0));
    assert.equal(finales, lay.filter(kind => kind === 'candle').length);
    assert.ok(waited > 1 && waited < 9, `a trail waits ${waited} steps`);
    assert.ok(gap < 0.045, `${gap} m between two stretches`);
    assert.ok(sinking > (every ? 0.85 : 0.6) * 6 * finales, `${sinking} lanterns of ${finales} finales`);
  }
});

test('the finale of a candle opens in full view while cakes fill the sky', () => {
  type Shell = Fireworks['shells'][number];
  // The cakes catch as the last stars leave, or everything catches at once.
  for (const [candles, cakes, later] of [[4, 16, 210], [8, 12, 210], [4, 12, 210], [20, 0, 0]]) for (const seed of [1, 2, 3]) {
    const { show, run } = stone(1500, 0.7, seed), flown = new Set<Shell>(), finales = new Map<Shell, Shell[]>(), drawn = new Map<Shell, number>();
    let shots = 0, late = 0;
    const lay = (kind: Firework, from: number, n: number) => { for (let i = from; i < from + n; i++) show.add(kind, [0.06 * (i - 9.5), 0.2, 0]); };
    const watch = () => {
      for (const p of show.pieces) if (p.state === 'firing') late = Math.max(late, p.age - (show['programs'].get(p.id)?.[p.shots]?.at ?? p.age));
      shots += show.cues.filter(c => c.kind === 'loft' || c.kind === 'launch').length;
      // Lanterns start where their star came apart.
      const ended = [...flown].filter(s => s.burst?.shape === 'weep' && !finales.has(s) && !show.shells.includes(s));
      for (const star of ended) finales.set(star, []);
      for (const s of show.shells) {
        if (s.sways !== undefined && !flown.has(s)) finales.get(ended.reduce((a, b) => reach(b.at, s.at) < reach(a.at, s.at) ? b : a))!.push(s);
        flown.add(s);
        if (show.emits.some(e => e.kind === COMET && e.at === s.at)) drawn.set(s, (drawn.get(s) ?? 0) + 1);
      }
      // Whatever flies that nothing displaces fits, with the lanterns still to come.
      assert.ok(show.shells.reduce((n, s) => n + (s.spare ? 0 : s.burst?.shape === 'weep' ? 3 : 1), 0) <= 40);
    };
    lay('candle', 0, candles);
    run(later / 60, watch);
    lay('cake', candles, cakes);
    run(20, watch);
    const scene = `${candles} candles, ${cakes} cakes, seed ${seed}`, least = Math.min(...[...finales.values()].map(own => own.filter(s => (drawn.get(s) ?? 0) >= 30).length));
    assert.equal(finales.size, candles, scene);
    assert.ok(least >= 3, `${scene}: a finale with ${least} lanterns that last half a second`);
    assert.equal(shots, 8 * candles + 19 * cakes, scene);
    assert.ok(late < 1.8, `${scene}: a shot waits ${late} s`);
  }
});

test('a fuse put out in a crowd, moved and lit again spits from its new place only', () => {
  const { show, world, run } = stone(1100);
  for (let i = 0; i < 19; i++) show.add('candle', [0.06 * (i - 9.5), 0.2, 0]);
  run(4.5);
  const p = show.add('cake', [0.3, 0.2, 0])!;
  // Its sparks wait their turn at this moment.
  for (let i = 0; i < 600 && !(p.state === 'lit' && p.spit.steps); i++) show.step(world);
  assert.ok(p.state === 'lit' && p.spit.steps);
  const [x, y, z] = show.tip(p);
  show.douse(x, y - SLANT * z, 0.03);
  assert.equal(p.state, 'ready');
  world.kelvin = 300;
  run(0.5);
  world.kelvin = 1500;
  [p.a, p.b] = [p.a, p.b].map(([x, y, z]): V3 => [x - 0.6, y, z]) as [V3, V3];
  let first: Fireworks['emits'][number] | undefined, steps = 0;
  for (let i = 0; i < 600 && !first; i++) {
    show.step(world);
    if (p.state === 'lit') steps++;
    first = show.emits.find(e => e.track === p.spit);
  }
  assert.ok(first);
  assert.ok(Math.round(60 * first.span) <= steps, `${first.span} s in one go`);
  assert.ok(reach(first.back, [0, 0, 0]) < 0.05, `sparks up to ${reach(first.back, [0, 0, 0])} m away`);
});

test('a show with room to spare draws every trail in every step', () => {
  const { show, run } = stone(1100);
  for (const [i, kind] of (['candle', 'cake', 'candle'] as const).entries()) show.add(kind, [0.2 * i - 0.2, 0.2, 0]);
  run(16, () => { for (const { span, back } of show.emits) assert.ok(span === 1 / 60 && back.every(x => x === 0)); });
});

test('every spinner keeps throwing its sparks, however full the show is', () => {
  // One by itself, all at once, tapped one after another, and lifting off as candles open their finales.
  for (const [candles, wheels, later, every] of [[0, 1, 0, 0], [4, 16, 0, 0], [0, 20, 0, 0], [0, 20, 0, 12], [8, 12, 420, 0]]) {
    const { show, run } = stone(1500), wheel = new Map<number, { sparks: number; steps: number; dark: number; darkest: number; colors: Set<string> }>();
    let t = 0, laid = 0;
    run(20, () => {
      for (; laid < candles + wheels && t >= (laid < candles ? 0 : later) + every * laid; laid++) show.add(laid < candles ? 'candle' : 'spinner', [0.06 * (laid - 9.5), 0.2, 0]);
      t++;
      for (const p of show.pieces) if (p.kind === 'spinner' && p.state === 'firing' && p.age > 0.1) {
        const w = wheel.get(p.id) ?? { sparks: 0, steps: 0, dark: 0, darkest: 0, colors: new Set() };
        wheel.set(p.id, w);
        // Its jets leave at the wheel and move along with it.
        const own = show.emits.filter(e => e.kind === STAR && reach(middle(p), e.at) < 0.03 && reach([0.7 * p.va[0], 0.7 * p.va[1], 0.5 * p.va[2]], e.drift) < 0.05);
        const sparks = own.reduce((sum, e) => sum + e.count, 0);
        for (const e of own) w.colors.add(e.color.join());
        w.sparks += sparks;
        w.steps++;
        w.dark = sparks ? 0 : w.dark + 1;
        w.darkest = Math.max(w.darkest, w.dark);
      }
    });
    const all = [...wheel.values()], scene = `${wheels} spinners and ${candles} candles, ${every} steps apart`;
    assert.equal(all.length, wheels, scene);
    for (const { sparks, steps, darkest, colors } of all) {
      assert.ok(darkest < 6, `${scene}: a wheel without sparks for ${darkest} steps`);
      assert.ok(sparks / steps > 10, `${scene}: ${sparks / steps} sparks a step`);
      assert.ok(colors.size >= 3, `${scene}: ${colors.size} colors`);
    }
  }
});

test('a spinner with room winds up with two opposite jets that sweep round', () => {
  const { show, run } = stone(1500);
  show.add('spinner', [0, 0.2, 0]);
  let last: V3 | undefined, steps = 0;
  run(6, () => {
    if (!show.pieces.some(p => p.state === 'firing' && p.age < 0.6)) return;
    const jets = show.emits.filter(e => e.kind === STAR).map(e => e.dir);
    for (const d of jets) assert.ok(jets.some(o => reach(o, [-d[0], -d[1], -d[2]]) < 1e-6), 'a jet without its opposite');
    if (last) assert.ok(reach(jets[0], last) > 1e-3, 'a jet that stands still');
    last = jets[0];
    steps++;
  });
  assert.ok(steps > 30, `${steps} steps`);
});

test('spinners in the air together do not hide each other for long', () => {
  for (const [wheels, half] of [[8, 0.7], [20, 0.7], [20, 0.2]]) for (const seed of [1, 2, 3]) {
    const { show, run } = stone(1500, half, seed), hidden = new Map<number, number>();
    let longest = 0, moved = 0, steps = 0;
    for (let i = 0; i < wheels; i++) show.add('spinner', [half * (1.4 * (i + 0.5) / wheels - 0.7), 0.2, 0]);
    run(9, () => {
      const seen = show.pieces.filter(p => p.state === 'firing' && p.age > 1).map(p => ({ id: p.id, v: p.va, x: middle(p)[0], y: middle(p)[1] - SLANT * middle(p)[2] }));
      for (const a of seen) {
        const covered = seen.some(b => b !== a && Math.hypot(a.x - b.x, a.y - b.y) < 0.03) ? (hidden.get(a.id) ?? 0) + 1 : 0;
        hidden.set(a.id, covered);
        longest = Math.max(longest, covered);
        moved += Math.hypot(a.v[0], a.v[1]);
        steps++;
      }
    });
    assert.ok(longest < 40, `${wheels} spinners, seed ${seed}: one hidden for ${longest} steps`);
    // They still loop over the flames, also in a narrow hearth.
    assert.ok(moved / steps > 0.25, `${wheels} spinners, seed ${seed}: ${moved / steps} m/s`);
  }
});

test('a spinner under wood slides round it and flies, without a kick and without sinking in', () => {
  const RADIUS = 0.035;
  // One log from side to side right above it, or two from front to back that it lies across, with a gap it only fits through upright.
  for (const [half, side, high, gap] of [[0.7, 1, 0.03, 0], [0.2, 1, 0.03, 0], [0.7, 0, 0.02, 0.03]]) for (const seed of [1, 2, 3]) for (const at of [-0.05, 0.02]) {
    const { world, show, run } = stone(1500, half, seed), what = `half ${half}, gap ${gap}, seed ${seed}, at ${at}`, level = FLOOR + high + RADIUS;
    world.press = ([x, y, z], r) => {
      const off = side ? z - at : x - (Math.sign(x) || 1) * (RADIUS + gap / 2), d = Math.hypot(off, y - level) || 1, depth = RADIUS + r - d;
      return depth > 0 ? { depth, out: [side ? 0 : off / d, (y - level) / d, side ? off / d : 0] } : undefined;
    };
    const p = show.add('spinner', [0, FLOOR + 0.015, at])!;
    [p.a, p.b] = [[-0.012, FLOOR + 0.014, at], [0.012, FLOOR + 0.014, at]];
    let last: V3 | undefined, speed: V3 | undefined, free = Infinity;
    run(6, () => {
      if (p.state !== 'firing' || !show.pieces.length) return;
      const now = middle(p);
      const next = last && now.map((v, i) => 60 * (v - last![i])) as V3;
      if (next && speed) assert.ok(reach(next, speed) < 0.4, `${what}: kicked by ${reach(next, speed)} m/s in one step`);
      speed = next;
      assert.ok((world.press(now, SHAPES.spinner.foot)?.depth ?? 0) < 0.002, `${what}: it sinks into the wood`);
      last = now;
      if (now[1] > level + RADIUS) free = Math.min(free, p.age);
    });
    assert.ok(free < 1.25, `${what}: above the wood after ${free} s`);
  }
});

test('spinners laid on one spot all leave the pile, and none hangs still', () => {
  let flown = 0, low = 0;
  for (const [w, h, u, seeds] of [[1280, 720, 0.5, [5, 9, 10, 28, 30, 54]], [390, 844, 0.3, [6, 19, 38]]] as const) for (const seed of seeds) {
    const fire = hearth(seed, w, h), { fireworks } = fire, seen = new Map<number, { low: number; still: number; at: V3 }>();
    burn(fire, 1);
    for (let i = 0; i < 6; i++) fireworks.add('spinner', [u * fire.scene.halfWidth, 0.4, 0.05]);
    burn(fire, 9, () => {
      for (const p of fireworks.pieces) {
        if (p.state === 'ready') p.kelvin = 900;
        if (p.state !== 'firing' || p.age < 1) continue;
        const at = middle(p), o = seen.get(p.id) ?? { low: 0, still: 0, at: [0, 0, 0] };
        o.still = reach(at, o.at) < 1e-7 ? o.still + 1 : 0;
        o.at = at;
        if (at[1] - SLANT * at[2] < 0.25) o.low++;
        seen.set(p.id, o);
        assert.ok(o.still < 20, `${w}x${h}, seed ${seed}: spinner ${p.id} hangs still at ${at}`);
      }
    });
    flown += seen.size;
    low += [...seen.values()].filter(o => o.low > 60).length;
  }
  assert.equal(flown, 54);
  assert.ok(low < 3, `${low} of ${flown} stay in the pile for a second`);
});

/** Read the orders as shower.wgsl receives them and the places drawn, stopping at the GPU. */
async function shower(rows = 128) {
  const fire = hearth(), device = fire['k'].device, passes = fire['passes'];
  const noop = () => {};
  Object.assign(device, {
    createShaderModule: noop, createSampler: noop, createRenderPipelineAsync: () => ({ getBindGroupLayout: noop }),
    createComputePipelineAsync: () => ({ getBindGroupLayout: noop }),
  });
  const pass = { setPipeline: noop, setBindGroup: noop, dispatchWorkgroups: noop, end: noop };
  Object.assign(passes, { compute: () => pass });
  const gpu = await Show.create(device, 'rgba8unorm');
  gpu.bind({});
  const volume = { ...fire.volume, grid: { ny: rows } } as Fire['volume'], empty = new Uint32Array();
  let words: Uint32Array = empty;
  device.queue.writeBuffer = (buffer, offset, data, start, count) => {
    if (buffer !== gpu['orders']) return;
    assert.equal(offset, 0);
    assert.ok(data instanceof Float32Array);
    words = new Uint32Array(data.buffer, data.byteOffset + 4 * (start ?? 0), count);
  };
  return {
    clear: () => gpu.clear(),
    starts(show: Fireworks): number[] {
      words = empty;
      gpu.step(device.createCommandEncoder(), passes, volume, show, 17);
      assert.ok(words[0] >= show.emits.length && words[0] <= MAX_EMITS);
      assert.equal(words.length, 4 + 32 * words[0]);
      return show.emits.map((e, i) => {
        const k = 4 + 32 * i;
        assert.equal(words[k + 7], e.count);
        assert.ok(words[k + 3] < MOTES);
        return words[k + 3];
      });
    },
    /** What the show did not ask for itself: the first place, the count and the longest life of each. */
    extras: (show: Fireworks) => Array.from({ length: words[0] - show.emits.length }, (_, i) => {
      const k = 4 + 32 * (show.emits.length + i);
      return [words[k + 3], words[k + 7], new Float32Array(words.buffer, words.byteOffset)[k + 15]];
    }),
    /** How often each place is drawn, and with how many corners in all. */
    drawn() {
      const times = new Uint8Array(MOTES);
      let corners = 0, layers = 0;
      const draw = (vertices: number, count: number, _ = 0, first = 0) => {
        corners += vertices * count;
        if (vertices === 14) for (let i = 0; i < count; i++) times[first + i]++;
        else layers++;
      };
      gpu.draw({ setPipeline: noop, setBindGroup: noop, draw } as unknown as GPURenderPassEncoder);
      return { times, corners, layers };
    },
  };
}

test('a fresh hearth starts with every slot free, however full the sky was', async () => {
  for (const rows of [128, 384]) {
    const gpu = await shower(rows), { show, run } = stone(1500);
    for (let i = 0; i < 12; i++) show.add(i % 2 ? 'fountain' : 'cake', [0.1 * i - 0.55, 0.2, 0]);
    let t = 0, checked = false;
    run(10, () => {
      if (checked || !show.flying) return;
      gpu.starts(show);
      if (++t < 200 || !show.emits.some(e => e.keep && e.count >= 30)) return;
      const fresh = () => {
        gpu.clear();
        return [gpu.starts(show), gpu.extras(show)];
      };
      const first = fresh();
      assert.equal(first[0][0], 0);
      assert.equal(first[1].length > 0, rows === 384);
      assert.deepEqual(fresh(), first);
      checked = true;
    });
    assert.ok(checked);
  }
});

test('every flower and every glint burns to its end, however much else leaves', async () => {
  // Cakes that near their finale as others lift off, and all at once.
  for (const [cakes, other, later, half] of [
    [10, 'spinner', 240, 0.7], [10, 'fountain', 200, 0.7], [20, 'cake', 0, 0.7], [20, 'cake', 0, 0.21],
  ] as const) {
    const { show, run } = stone(1500, half), gpu = await shower(), ends = new Float64Array(MOTES);
    const spacing = Math.min(0.06, half / 11);
    let t = 0, laid = 0, kept = 0, cut = 0, all = 0;
    run(20, () => {
      for (; laid < 20 && t >= (laid < cakes ? 0 : later); laid++) show.add(laid < cakes ? 'cake' : other, [spacing * (laid - 9.5), 0.2, 0]);
      t++;
      if (!show.emits.length) return;
      const starts = gpu.starts(show);
      for (const [j, e] of show.emits.entries()) {
        const steps = Math.ceil(60 * e.life[1]), first = starts[j];
        // A spinner ring has twelve stars. A narrow flower can have just thirteen.
        const lasts = e.kind === GLINT || e.kind === STAR && e.count > 12 && !e.track;
        for (let i = 0; i < e.count; i++) {
          const place = (first + i) % MOTES;
          if (ends[place] > t) cut++;
          ends[place] = lasts ? t + steps : 0;
        }
        all += e.count;
        if (lasts) kept += e.count;
      }
    });
    const scene = `${cakes} cakes and ${20 - cakes} times a ${other}, half width ${half}`;
    assert.ok(all > 5 * MOTES && kept > MOTES, scene);
    assert.equal(cut, 0, `${scene}: ${cut} of ${kept} stars gone before their end`);
  }
});

test('everything that still burns is drawn once, and a small show draws little', async () => {
  for (const [kinds, rows] of [[['cracker'], 384], [['cake', 'fountain', 'fountain', 'peacock'], 384], [Array(20).fill('cake'), 384], [Array(20).fill('fountain'), 192]] as [Firework[], number][]) {
    const { show, run } = stone(1500), gpu = await shower(rows), ends = new Float64Array(MOTES);
    kinds.forEach((kind, i) => show.add(kind, [0.06 * (i - kinds.length / 2), 0.2, 0]));
    let t = 0, wrapped = 0, last = 0, most = 0;
    run(16, () => {
      t++;
      if (!show.flying) return;
      const starts = gpu.starts(show), orders = [...show.emits.map((e, i) => [starts[i], e.count, e.life[1]]), ...gpu.extras(show)];
      for (const [first, count, life] of orders) for (let i = 0; i < count; i++) ends[(first + i) % MOTES] = t + Math.ceil(60 * life - 1e-3);
      const { times, corners } = gpu.drawn();
      assert.ok(times.every((n, i) => n === 1 || n === 0 && ends[i] <= t), `${kinds[0]}, step ${t}`);
      if (times[0] && times[MOTES - 1] && times.includes(0)) wrapped++;
      most = Math.max(most, corners);
      last = corners;
    });
    if (kinds.length === 1) assert.ok(most < 0.3 * 14 * MOTES, `${most} corners for one cracker`);
    if (kinds.length === 4) assert.ok(wrapped, 'never ran past the last place');
    if (!show.flying) assert.equal(last, 0);
  }
});

test('a fine picture gets more sparks and grit, but never at the cost of what a show asks for', async () => {
  const added = new Map<number, number>(), grit = new Map<number, number>();
  for (const rows of [128, 192, 256, 384]) {
    const { show, run } = stone(1500), gpu = await shower(rows);
    show.add('cracker', [0, 0.2, 0]);
    let extra = 0, layers = 0;
    run(6, () => {
      if (!show.flying) return;
      gpu.starts(show);
      for (const [, count] of gpu.extras(show)) extra += count;
      layers += gpu.drawn().layers;
    });
    added.set(rows, extra);
    grit.set(rows, layers);
  }
  assert.ok(added.get(384)! > 60 && !added.get(256) && !added.get(128), `${[...added]}`);
  assert.ok(grit.get(192) && !grit.get(128), `${[...grit]}`);

  for (const [kind, half] of [['cake', 0.7], ['fountain', 0.7], ['cracker', 0.21], ['rocket', 0.21]] as const) {
    // The same show, once with and once without: the extras may not shorten any other spark.
    const lost = await Promise.all([128, 384].map(async rows => {
      const { show, run } = stone(1500, half), gpu = await shower(rows), ends = new Float64Array(MOTES);
      for (let i = 0; i < 20; i++) show.add(kind, [half / 11 * (i - 9.5), 0.2, 0]);
      let t = 0, cut = 0, extra = 0;
      run(16, () => {
        t++;
        if (!show.flying) return;
        const starts = gpu.starts(show), orders = [...show.emits.map((e, i) => [starts[i], e.count, e.life[0]]), ...gpu.extras(show).map(([at, n]) => [at, n, 0])];
        orders.forEach(([first, count, life], j) => {
          if (j >= show.emits.length) extra += count;
          for (let i = 0; i < count; i++) {
            const place = (first + i) % MOTES;
            if (ends[place] > t) cut++;
            ends[place] = t + 60 * life;
          }
        });
      });
      return { cut, extra };
    }));
    assert.equal(lost[0].extra, 0);
    assert.ok(lost[1].cut <= lost[0].cut, `${kind}: ${lost[1].cut} cut short with ${lost[1].extra} extras, ${lost[0].cut} without`);
  }
});

test('particles get their places in turn while a show fits, and when nothing is free the oldest go', () => {
  const { show, run } = stone(1500), slots = new Slots();
  for (const [i, kind] of (['cake', 'spinner', 'rocket', 'candle'] as const).entries()) show.add(kind, [0.2 * i - 0.3, 0.2, 0]);
  let t = 0, next = 0;
  run(16, () => {
    t++;
    for (const e of show.emits) {
      assert.equal(slots.take(e.count, t, e.keep ? t + Math.ceil(60 * e.life[1]) : undefined), next % MOTES);
      next += e.count;
    }
  });
  assert.ok(next > MOTES, `${next} particles`);
  const full = new Slots();
  for (let i = 0; i < 64; i++) full.take(MOTES / 64, 0, 100);
  assert.deepEqual([full.take(50, 1, 101), full.take(50, 1, 101)], [0, 50]);
});

test('a run of flashes glows instead of blinking, more so in a narrow picture', () => {
  for (const half of [0.7, 0.21]) for (const kinds of [['cake'], Array(8).fill('cracker'), Array(8).fill('bigcracker'), Array.from({ length: 12 }, (_, i) => i % 3 ? 'cracker' : 'bigcracker'), Array(3).fill('string')] as Firework[][]) {
    const { show, run } = stone(1100, half), light: number[] = [];
    kinds.forEach((kind, i) => show.add(kind, [0.04 * (i - kinds.length / 2), 0.2, 0]));
    run(14, () => light.push(show.lamps.reduce((sum, l) => sum + l.power, 0)));
    // A flash is a jump of over half of what one cracker gives, with the light down again before it.
    const jumps: number[] = [];
    let low = light[0];
    light.forEach((v, t) => {
      low = Math.min(low, v);
      if (v - low > 0.065) { jumps.push(t); low = v; }
    });
    const most = Math.max(0, ...jumps.map(t => jumps.filter(u => u > t - 60 && u <= t).length));
    assert.ok(most <= 3, `${kinds.length} ${kinds[0]} in a picture ${2 * half} m wide: ${most} in a second`);
  }
});

test('a light fades when others come and go, it never goes out from one step to the next', () => {
  for (const half of [0.7, 0.21]) {
    const { show, run } = stone(1100, half);
    let was = 0, least = 1, lights = 0;
    for (let i = 0; i < 12; i++) {
      show.add(i % 2 ? 'cake' : 'string', [0.03 * (i % 7 - 3), 0.2, 0]);
      run(i < 11 ? 0.3 : 12, () => {
        const now = show.lamps.reduce((sum, l) => sum + l.power, 0);
        if (was > 0.01) least = Math.min(least, now / was);
        was = now;
        lights = Math.max(lights, show.lamps.length);
      });
    }
    assert.equal(lights, MAX_LAMPS);
    assert.ok(least > 0.6, `in a picture ${2 * half} m wide a step leaves ${least} of the light`);
  }
});

test('many at once do not make the whole hearth heave, and a bang still jumps out', () => {
  for (const half of [0.7, 0.21]) {
    const most = (rockets: number): number => {
      let top = 0;
      for (let i = 0; i < 8; i++) {
        const { show, run } = stone(1100, half);
        for (let k = 0; k < rockets; k++) show.add('rocket', [0.05 * (k - i / 4), 0.2, 0]);
        run(8, () => { top = Math.max(top, show.lamps.reduce((sum, l) => sum + l.power, 0)); });
      }
      return top;
    };
    const one = most(1), three = most(3);
    assert.ok(three < 1.2 * one, `in a picture ${2 * half} m wide three rockets give ${three}, one ${one}`);
  }
  const bang = (fountains: number): { jump: number; shove: number } => {
    const { show, run } = stone(1100);
    let was = 0, jump = 0, shove = 0;
    for (let i = 0; i < fountains; i++) show.add('fountain', [0.1 * (i - 1), 0.2, 0]);
    run(3.3);
    show.add('cracker', [0, 0.2, 0]);
    run(3, () => {
      const now = show.lamps.reduce((sum, l) => sum + l.power, 0);
      if (show.cues.some(c => c.kind === 'bang')) [jump, shove] = [now - was, Math.max(...show.gusts.map(g => g.power))];
      was = now;
    });
    return { jump, shove };
  };
  const [alone, beside, among] = [0, 1, 3].map(bang);
  assert.equal(alone.shove, 1, 'one alone shoves the flames as hard as it can');
  assert.ok(among.shove > 0.2 && among.shove < 0.4, `among many ${among.shove}`);
  assert.ok(beside.jump > 0.75 * alone.jump, `beside a fountain the hearth lights up by ${beside.jump}, alone by ${alone.jump}`);
});

test('bangs right after each other push the wood less, and one by itself pushes it in full', () => {
  for (const half of [0.7, 0.21]) for (const [kind, full, least] of [['cracker', 1, 0.5], ['bigcracker', 12.88, 2]] as const) {
    const { show, run, blasts } = stone(1100, half);
    for (let i = 0; i < 2; i++) {
      show.add(kind, [0, 0.2, 0]);
      run(6);
    }
    assert.equal(blasts.length, 2);
    assert.ok(blasts.every(b => Math.abs(b.power / full - 1) < 0.01), `${kind}: ${blasts.map(b => b.power)}`);
    blasts.length = 0;
    for (let i = 0; i < 6; i++) show.add(kind, [0.06 * (i - 2.5), 0.2, 0]);
    run(8);
    assert.equal(blasts.length, 6);
    const [first, ...rest] = blasts.map(b => b.power);
    assert.ok(first > 0.99 * full && Math.min(...rest) < 0.7 * full && Math.min(...rest) >= least, `${kind}: ${first} then ${rest}`);
  }
});

test('two small crackers going off together keep the original push on the logs', () => {
  const { show, run, blasts } = stone(1100);
  for (const x of [-0.1, 0.1]) show.add('cracker', [x, 0.2, 0])!.left = 0.1;
  run(1);
  assert.equal(blasts.length, 2);
  assert.equal(blasts[0].power, 1);
  assert.ok(Math.abs(blasts[1].power - 0.75625) < 0.001);
});

test('a small cracker throws its sparks out on one side, another one every time and never at the ground', () => {
  const turns: number[] = [], counts: number[] = [];
  for (let seed = 1; seed <= 60; seed++) {
    const { show, run } = stone(1100, 0.7, seed);
    show.add('cracker', [0, 0.2, 0]);
    run(6, () => {
      if (!show.cues.some(c => c.kind === 'bang')) return;
      // The way they leave on average, as the picture shows it. Even all round would be nought.
      let x = 0, y = 0, count = 0;
      for (const e of show.emits) if (e.kind === SPARK) {
        const share = e.count * (1 + e.cone) / 2;
        x += share * e.dir[0];
        y += share * (e.dir[1] - SLANT * e.dir[2]);
        count += e.count;
      }
      assert.ok(Math.hypot(x, y) > 0.4 * count, `seed ${seed}: ${Math.hypot(x, y) / count} to one side`);
      assert.ok(y > 0, `seed ${seed}: down`);
      turns.push(Math.atan2(x, y));
      counts.push(count);
    });
  }
  assert.equal(turns.length, 60);
  assert.ok(turns.filter(t => t < -0.4).length > 12 && turns.filter(t => t > 0.4).length > 12, 'to the left and to the right');
  assert.ok(Math.max(...counts) > 1.4 * Math.min(...counts), 'some throw many more than others');
});

test('a heap of small crackers takes no turn from what else burns', () => {
  const { show, run } = stone(1100), gone = { fountain: 0, spinner: 0 };
  for (const kind of ['fountain', 'spinner'] as const) show.add(kind, [kind === 'fountain' ? -0.3 : 0.3, 0.2, 0]);
  run(2.6);
  for (let i = 0; i < MAX_PIECES - 2; i++) show.add('cracker', [0.03 * (i - 9), 0.2, 0]);
  let bangs = 0, full = 0;
  run(5, () => {
    bangs += show.cues.filter(c => c.kind === 'bang').length;
    full = Math.max(full, show.emits.length);
    for (const kind of ['fountain', 'spinner'] as const) {
      const p = show.pieces.find(p => p.kind === kind && p.state === 'firing');
      if (!p) continue;
      const at = kind === 'fountain' ? p.b : p.a;
      gone[kind] = show.emits.some(e => e.kind !== SMOKE && reach(e.at, at) < 0.05) ? 0 : gone[kind] + 1;
      assert.ok(gone[kind] < 6, `the ${kind} throws nothing for ${gone[kind]} steps`);
    }
  });
  assert.ok(bangs === MAX_PIECES - 2 && full > 20, `${bangs} bangs, ${full} orders in a step`);
});

test('the same throws give the same show', () => {
  const show = () => {
    const { show, run } = stone(1100), log: unknown[] = [];
    for (const kind of FIREWORKS) show.add(kind, [0.1, 0.3, 0], [0.3, 0.2, 0]);
    run(12, () => log.push(show.cues.map(c => ({ ...c })), show.emits.length, show.pieces.map(p => [...p.a])));
    return log;
  };
  assert.deepEqual(show(), show());
});

test('a firework thrown at the fire settles in the hearth and catches from the flames', () => {
  for (const [w, h] of [[1280, 720], [390, 844], [844, 390]]) {
    let caught = 0, all = 0;
    for (const x of [-0.12, 0, 0.12]) for (const kind of FIREWORKS) {
      const fire = hearth(3, w, h);
      burn(fire, 6);
      const id = fire.offer(kind, x, 0.42)!;
      fire.fireworks.release(id, [0, 0, 0]);
      const piece = fire.fireworks.pieces[0];
      let since = 0;
      burn(fire, 10, () => { if (piece.state === 'ready') since++; });
      assert.ok(since > 6, `${kind} never catches as it lands`);
      all++;
      if (piece.state !== 'ready') caught++;
    }
    assert.ok(caught >= 0.6 * all, `${w}x${h}: ${caught} of ${all}`);
  }
});

test('one that lands on the cool stone in front waits for the torch', () => {
  const fire = hearth(1, 1280, 720), params = defaults();
  burn(fire, 6);
  const id = fire.offer('cake', 0.76, 0.16)!;
  fire.fireworks.release(id, [0, 0, 0]);
  const [piece] = fire.fireworks.pieces;
  burn(fire, 40);
  assert.equal(piece.state, 'ready');
  const [x, y, z] = fire.fireworks.tip(piece);
  for (let i = 0; i < 90 && piece.state === 'ready'; i++) {
    fire.spray('torch', x, y - SLANT * z);
    fire.advance(1 / 60, params, 1);
  }
  assert.notEqual(piece.state, 'ready');
});

const middle = (p: { a: V3; b: V3 }) => p.a.map((v, i) => (v + p.b[i]) / 2) as V3;

test('pieces laid on one spot come to rest beside each other, and the first hardly moves', () => {
  for (const [w, h] of [[1280, 720], [390, 844]]) for (const [seed, u, y] of [[1, 0.8, 0.12], [2, 0.05, 0.34]]) for (const kind of ['cake', 'fountain', 'cracker'] as const) {
    const fire = hearth(seed, w, h), { pieces } = fire.fireworks, what = `${w}x${h} ${kind} at ${u}`;
    burn(fire, 1);
    fire['world'].heat = () => 300;
    const lay = () => fire.fireworks.release(fire.offer(kind, u * fire.scene.halfWidth, y)!, [0, 0, 0]);
    lay();
    burn(fire, 2);
    const first = middle(pieces[0]);
    for (let i = 0; i < 5; i++) { lay(); burn(fire, 0.2); }
    burn(fire, 4);
    assert.ok(reach(first, middle(pieces[0])) < (w > h && y < 0.2 ? 0.05 : 0.1), `${what}: the first moved ${reach(first, middle(pieces[0]))}`);
    const rest = pieces.map(middle), { foot, head } = SHAPES[kind];
    rest.forEach((p, i) => rest.slice(0, i).forEach(q => assert.ok(reach(p, q) > 1.4 * Math.max(foot, head), `${what}: ${reach(p, q)} apart`)));
    burn(fire, 1);
    pieces.forEach((p, i) => assert.ok(reach(middle(p), rest[i]) < 0.01, `${what}: it lies still`));
  }
});

test('pieces that lie together set each other off, one after another', () => {
  const { show, run } = stone(300), when = new Map<number, number>();
  for (let i = 0; i < 6; i++) { show.add('cracker', [0, FLOOR + 0.06, 0.05]); run(0.4); }
  const [first] = show.pieces;
  run(2);
  first.kelvin = 900;
  let t = 0;
  run(12, () => { t++; for (const p of show.pieces) if (p.state === 'lit' && !when.has(p.id)) when.set(p.id, t); });
  assert.ok(when.size > 2 && Math.max(...when.values()) > 90, `${[...when.values()]}`);
});

test('a thrown piece knocks one that waits, farther when it is heavy, fast or hits a light one', () => {
  // How far the one that waits gives way, in cm.
  const knocked = (thrown: Firework, waits: Firework, speed: number): number => {
    const { show, run } = stone(300), high = (k: Firework) => FLOOR + SHAPES[k].foot + (SHAPES[k].stands ? SHAPES[k].length / 2 : 0) + 0.004;
    const q = show.add(waits, [0, high(waits), 0.03])!;
    run(1.5);
    const from = middle(q);
    show.add(thrown, [from[0] - 0.13, high(thrown), from[2]], [speed, 0.25, 0]);
    run(4);
    return 100 * reach(middle(q), from);
  };
  const [light, heavy] = [knocked('cake', 'fountain', 3), knocked('cake', 'cake', 3)];
  assert.ok(heavy > 4 && light > heavy && light < 60, `a cake moves a cake ${heavy} cm and a fountain ${light}`);
  assert.ok(knocked('cake', 'cake', 5) > 1.5 * heavy, 'a faster one more');
  assert.ok(knocked('cracker', 'cake', 3) < 0.25 * heavy, 'a cracker hardly moves a cake');
  for (const kind of FIREWORKS) assert.ok(knocked(kind, 'fountain', 0.9) < 0.5, `${kind} laid against one that waits leaves it there`);
});

test('a bang throws the light pieces beside it, nudges a heavy one and leaves those farther off', () => {
  const thrown = (kind: Firework, gap: number, by: 'cracker' | 'bigcracker' = 'cracker'): number => {
    const { show, run } = stone(300), q = show.add(kind, [0, FLOOR + 0.06, 0.03])!, c = show.add(by, [0.3, FLOOR + 0.02, 0.03])!;
    const { foot, length } = SHAPES[by];
    run(2);
    const from = middle(q), x = from[0] + 1.2 * (SHAPES[kind].foot + foot) + gap;
    [c.a, c.b, c.state, c.left] = [[x, FLOOR + foot, 0.03 - length / 2], [x, FLOOR + foot, 0.03 + length / 2], 'lit', 0.01];
    q.wet = 9;
    let far = 0;
    run(3, () => { far = Math.max(far, reach(middle(q), from)); });
    return 100 * far;
  };
  const [near, apart, off, cake] = [thrown('cracker', 0.02), thrown('cracker', 0.06), thrown('cracker', 0.16), thrown('cake', 0.02)];
  assert.ok(near > 6 && near < 35 && apart > 1 && apart < 0.7 * near && off < 0.3, `a cracker ${near}, ${apart} and ${off} cm`);
  assert.ok(cake > 0.5 && cake < 0.35 * near, `a cake ${cake} cm`);
  const heavy = [thrown('fountain', 0.02), thrown('fountain', 0.02, 'bigcracker')];
  assert.ok(heavy[1] > 1.4 * heavy[0], `a big one throws a fountain ${heavy[1]} cm, a small one ${heavy[0]}`);
  assert.ok(thrown('cracker', 0.32, 'bigcracker') > 0.5);
  assert.ok(thrown('cracker', 0.61, 'bigcracker') < 0.3);
});

test('a big cracker gives wood four times the push at twice the distance, up to the speed limit', () => {
  const { scene } = hearth(2, 1280, 720), p = scene['pile'][0];
  const lift = (gap: number, big: boolean) => {
    const r = gap + p.width;
    const below: V3 = [p.cx + p.dx * p.sin * r, p.cy - p.cos * r, p.cz + p.dz * p.sin * r];
    return scene.blast(below, big ? 12.88 : 3.22, big)['pile'][0].vy - p.vy;
  };
  const before = lift(0.18, false);
  assert.ok(before > 0 && Math.abs(lift(0.36, true) - 4 * before) < 1e-6);
  assert.equal(lift(0.61, true), 0);
});

test('only the big cracker moves the wider patch of air, and only on the step it goes off', () => {
  const fire = hearth(), { grid } = fire.volume;
  for (const [kind, x] of [['cracker', -0.2], ['bigcracker', 0.2]] as const) {
    const piece = fire.fireworks.add(kind, [x, 0.3, 0])!;
    piece.state = 'lit';
    piece.left = 0.01;
  }
  fire.advance(1 / 60, defaults(), 1);
  assert.equal(grid.stepUint[STEP.bigGusts], 2);
  assert.ok(Math.abs(grid.step[STEP.gusts + 7] / grid.step[STEP.gusts + 3] - 2.1) < 1e-5, 'hot puff keeps its original strength');
  fire.advance(1 / 60, defaults(), 1);
  assert.equal(grid.stepUint[STEP.bigGusts], 0);
});

test('a log that pushes a standing rocket against the side never sinks into its stick', () => {
  const RADIUS = 0.035, HALF = 0.2, face = HALF - 0.012 - 2 * SHAPES.rocket.head - 0.002;
  let deepest = 0;
  for (let high = 0.03; high < 0.13; high += 0.005) {
    const { world, show, run } = stone(300, HALF);
    // A round log from front to back comes in from the left and stops where a rocket still fits.
    let x = 0;
    world.press = (at, r) => {
      const off: V3 = [at[0] - x, at[1] - FLOOR - high, 0], d = Math.hypot(...off) || 1, depth = RADIUS + r - d;
      return depth > 0 ? { depth, out: [off[0] / d, off[1] / d, 0] } : undefined;
    };
    const p = show.add('rocket', [0.12, FLOOR + 0.03, 0])!;
    run(2);
    assert.ok(p.b[1] - p.a[1] > 0.12, 'it stands');
    run(3, () => { x = Math.min(face - RADIUS, x + 0.002); });
    for (let u = 0; u <= 1; u += 0.05) deepest = Math.max(deepest, RADIUS - Math.hypot(p.a[0] + u * (p.b[0] - p.a[0]) - x, p.a[1] + u * (p.b[1] - p.a[1]) - FLOOR - high));
  }
  assert.ok(deepest < 0.001, `${1000 * deepest} mm of wood in the stick`);
});

test('a rocket and a Roman candle stand on the hearth but not on the head of another', () => {
  for (const kind of ['rocket', 'candle'] as const) {
    const { show, run } = stone(300);
    const first = show.add(kind, [0, FLOOR + 0.02, 0])!;
    run(3);
    const nose = first.b, high = SHAPES[kind].length;
    const next = show.add(kind, nose)!;
    next.a = [nose[0], nose[1] + 0.02, nose[2]];
    next.b = [nose[0], nose[1] + 0.02 + high, nose[2]];
    run(8);
    for (const p of [first, next]) assert.ok(p.a[1] < FLOOR + 0.02 && p.b[1] - p.a[1] > 0.9 * high, `${kind} ${p.id} stands at ${p.a[1] - FLOOR}`);
  }
});

test('a piece squeezed between logs lies still, and moves again when they make room', () => {
  const RADIUS = 0.04, HIGH = FLOOR + 0.05;
  for (const kind of FIREWORKS) for (const gap of [0.3, 0.6]) {
    const { world, show, run } = stone(300), wide = 2 * SHAPES[kind].foot;
    // Two round logs from front to back close in on it.
    let apart = 0.2;
    world.press = ([x, y], r) => {
      const side = Math.sign(x) || 1, off: V3 = [x - side * (apart / 2 + RADIUS), y - HIGH, 0], d = Math.hypot(...off) || 1, depth = RADIUS + r - d;
      return depth > 0 ? { depth, out: [off[0] / d, off[1] / d, 0] } : undefined;
    };
    const p = show.add(kind, [0.004, FLOOR + 0.03, 0])!;
    run(3);
    run(3, () => { apart = Math.max(gap * wide, apart - 0.002); });
    let path = 0, last = middle(p);
    run(5, () => { path += reach(middle(p), last); last = middle(p); });
    assert.ok(path < 0.003, `a ${kind} in a gap of ${gap} of its width travels ${1000 * path} mm`);
    run(4, () => { apart = Math.min(0.2, apart + 0.002); });
    assert.equal(p.pin, undefined, `a ${kind} is free again`);
    assert.ok(middle(p)[1] < FLOOR + 0.07, `a ${kind} hangs at ${middle(p)[1] - FLOOR}`);
  }
});

test('a tall piece with three logs around its head lies still', () => {
  const RADIUS = 0.04;
  for (const [kind, room] of [['rocket', 0.6], ['rocket', 0.7], ['fountain', 0.6], ['fountain', 0.8], ['fountain', 0.9]] as const) for (const turn of [0.3, 0.9, 1.5]) {
    const { world, show, run } = stone(300), { length, head } = SHAPES[kind];
    // Three upright logs close in on it, clear of its foot. As in the hearth, only the one it is deepest in answers.
    let open = 0.1;
    world.press = ([x, y, z], r) => {
      let best: { depth: number; out: V3 } | undefined;
      if (y > FLOOR + 0.6 * length) for (let i = 0; i < 3; i++) {
        const angle = turn + i * 2 * Math.PI / 3, dx = x - (open + RADIUS) * Math.cos(angle), dz = z - (open + RADIUS) * Math.sin(angle), d = Math.hypot(dx, dz) || 1, depth = RADIUS + r - d;
        if (depth > (best?.depth ?? 0)) best = { depth, out: [dx / d, 0, dz / d] };
      }
      return best;
    };
    const p = show.add(kind, [0, FLOOR + 0.02, 0])!;
    run(3);
    run(3, () => { open = Math.max(room * head, open - 0.001); });
    let path = 0, last = p.b;
    run(5, () => { path += reach(p.b, last); last = p.b; });
    assert.ok(path < 0.01, `a ${kind} with ${room} of the room it needs, turned ${turn}, travels ${1000 * path} mm`);
  }
});

test('a heap that goes off scatters inside the hearth, and what is left comes to rest', () => {
  for (const [w, h] of [[1280, 720], [390, 844]]) {
    const fire = hearth(2, w, h), { fireworks } = fire;
    burn(fire, 3);
    fire['world'].heat = () => 300;
    for (let i = 0; i < 14; i++) { fireworks.release(fire.offer(i % 3 ? 'cracker' : 'cake', 0.04 * Math.sin(i), 0.33)!, [0, 0, 0]); burn(fire, 0.15); }
    burn(fire, 2);
    const from = new Map(fireworks.pieces.map(p => [p.id, middle(p)]));
    for (const p of fireworks.pieces.slice(0, 3)) p.kelvin = 900;
    let far = 0;
    burn(fire, 25, () => {
      for (const p of fireworks.pieces) {
        const at = middle(p);
        far = Math.max(far, reach(at, from.get(p.id)!));
        assert.ok(Math.abs(at[0]) <= fire.scene.halfWidth && Math.abs(at[2]) < 0.2 && at[1] > FLOOR - 0.01 && at[1] < 0.9, `${p.kind} at ${at}`);
        assert.ok(Math.max(Math.hypot(...p.va), Math.hypot(...p.vb)) < 4, `${p.kind} at a sane speed`);
      }
    });
    assert.ok(far > 0.08, `${w}x${h}: the farthest goes ${far} m`);
    const left = fireworks.pieces.map(middle);
    burn(fire, 1);
    fireworks.pieces.forEach((p, i) => assert.ok(reach(middle(p), left[i]) < 0.004, `${p.kind} lies still`));
  }
});

test('a cracker pushed between logs works its way out of the wood', () => {
  const fire = hearth(31676, 844, 390), { fireworks } = fire;
  fire.tending = { ...fire.tending, autoFeed: false };
  burn(fire, 2.5);
  fire['world'].heat = () => 300;
  for (let i = 0; i < 14; i++) {
    fireworks.release(fire.offer('cracker', 0.02 * Math.sin(3 * i), 0.32)!, [0, 0, 0]);
    burn(fire, 10 / 60);
  }
  burn(fire, 1);
  fireworks.pieces[0].kelvin = fireworks.pieces[5].kelvin = 900;
  burn(fire, 18);
  assert.ok(fireworks.pieces.length > 0 && fireworks.pieces.length < 14, 'some went off and some stayed');
  for (const p of fireworks.pieces) assert.ok(!fire.scene.press(middle(p), 0), 'no casing buried in a log');
});

test('a piece that wakes inside the wood of another window comes out without a throw', () => {
  const small = hearth(3, 390, 844);
  burn(small, 3);
  for (let i = 0; i < 20; i++) small.fireworks.release(small.offer(FIREWORKS[i % FIREWORKS.length], 0.95 * small.scene.halfWidth * Math.sin(2.1 * i), 0.3)!, [0, 0, 0]);
  burn(small, 0.5);
  const fire = hearth(3, 1280, 720, JSON.parse(JSON.stringify(small.save()))), { pieces } = fire.fireworks;
  fire['world'].heat = () => 300;
  assert.ok(pieces.some(p => fire['world'].press(p.a, 0.004)), 'some lie in the wood now');
  let step = 0;
  burn(fire, 0.25, () => {
    step++;
    // Nothing but its own weight speeds it up.
    for (const p of pieces) assert.ok(Math.max(Math.hypot(...p.va), Math.hypot(...p.vb)) < 0.4 + 9.81 * step / 60, `${p.kind} at ${Math.hypot(...p.va)} m/s in step ${step}`);
  });
  burn(fire, 3);
  for (const p of pieces) assert.ok(!fire['world'].press(middle(p), 0), 'none stays inside');
});

test('a blast shoves the wood beside it, spares the far end of the pile and throws nothing out', () => {
  for (const seed of [1, 2, 3]) {
    const fire = hearth(seed, 1280, 720), still = hearth(seed, 1280, 720);
    burn(fire, 6);
    burn(still, 6);
    const at: V3 = [0.02 * seed - 0.05, fire.scene.bedBase(0, 0.02) + 0.03, 0.02], before = fire.scene.logs;
    fire['blast'](at, 1);
    burn(fire, 4);
    burn(still, 4);
    const moves = before.map(log => {
      const now = fire.scene.logs.find(l => l.grain === log.grain), calm = still.scene.logs.find(l => l.grain === log.grain);
      assert.ok(now && calm, 'every piece stays in the hearth');
      let near = Infinity;
      for (let u = 0; u <= 1; u += 0.05) near = Math.min(near, reach(log.a.map((a, i) => a + u * (log.b[i] - a)) as V3, at));
      return { near, moved: Math.max(reach(now.a, calm.a), reach(now.b, calm.b)) };
    }).sort((a, b) => a.near - b.near);
    assert.ok(moves[0].moved > 0.008 && moves[0].moved < 0.12, `beside it ${moves[0].moved}`);
    for (const m of moves) if (m.near > 0.45) assert.ok(m.moved < 0.006, `${m.near} away ${m.moved}`);
  }
});

test('one cracker leaves the pile in the hearth in a wide and in a tall window, and a big one moves it farther', () => {
  const far = { cracker: 0, bigcracker: 0 };
  for (const kind of ['cracker', 'bigcracker'] as const) for (const [w, h] of [[1280, 720], [390, 844]]) for (const [seed, at] of [[1, -0.6], [2, 0], [3, 0.6]]) {
    const fire = hearth(seed, w, h), half = fire.scene.halfWidth, what = `${kind} at ${w}x${h}, seed ${seed}`;
    burn(fire, 3);
    const id = fire.offer(kind, at * half, 0.3)!;
    fire.fireworks.release(id, [0, 0, 0]);
    burn(fire, 0.8);
    const before = fire.scene.logs;
    fire.fireworks.pieces[0].kelvin = 900;
    burn(fire, 5);
    assert.ok(!fire.fireworks.pieces.length, 'it went off');
    let most = 0;
    for (const log of before) {
      const now = fire.scene.logs.find(l => l.grain === log.grain);
      assert.ok(now, `${what}: every piece stays`);
      assert.ok(Math.min(Math.abs(now.a[0]), Math.abs(now.b[0])) < half, 'in sight');
      most = Math.max(most, reach(now.a, log.a), reach(now.b, log.b));
    }
    assert.ok(most > 0.005 && most < (kind === 'cracker' ? 0.16 : 0.3), `${what}: moved ${most}`);
    far[kind] += most;
  }
  assert.ok(far.bigcracker > 1.5 * far.cracker, `${far.bigcracker} against ${far.cracker} m`);
});

test('no number of blasts drives wood past the limit', () => {
  let { scene } = hearth(2, 1280, 720);
  const [log] = scene.logs, under: V3 = [(log.a[0] + log.b[0]) / 2, Math.min(log.a[1], log.b[1]) - 0.06, (log.a[2] + log.b[2]) / 2];
  for (let i = 0; i < 12; i++) scene = scene.blast(under, 1);
  const speeds = scene['pile'].map(p => Math.hypot(p.vx, p.vy, p.vz));
  assert.ok(Math.max(...speeds) > 1 && Math.max(...speeds) <= 1.2501, `${Math.max(...speeds)} m/s`);
});

test('a storm of blasts keeps the wood in the hearth at a sane speed', () => {
  const fire = hearth(2, 1280, 720), count = fire.scene.logs.length;
  burn(fire, 5);
  let i = 0, was = fire.scene.logs;
  burn(fire, 5, () => {
    if (i < 160 && i % 4 === 0) fire['blast']([0.12 * Math.sin(i), 0.2, 0.06 * Math.cos(i)], 1);
    i++;
    for (const log of fire.scene.logs) {
      const old = was.find(l => l.grain === log.grain);
      assert.ok([...log.a, ...log.b].every(Number.isFinite));
      if (old) assert.ok(60 * reach(log.a, old.a) < 4, `${60 * reach(log.a, old.a)} m/s`);
    }
    was = fire.scene.logs;
  });
  assert.ok(fire.scene.logs.length >= count - 1);
});

test('a rehearsal sets every kind off and leaves the fire and its own fireworks as they were', () => {
  const run = (rehearses: boolean) => {
    const fire = hearth(11, 390, 844), { fireworks } = fire;
    burn(fire, 2);
    fireworks.add('cracker', [0, 0.4, 0]);
    const work = fire.rehearse(), cues = new Set<Cue['kind']>(), { step } = Fireworks.prototype;
    Fireworks.prototype.step = function (...args) {
      step.apply(this, args);
      if (this !== fireworks) for (const { kind } of this.cues) cues.add(kind);
    };
    try {
      let steps = 0;
      burn(fire, 5, () => { if (rehearses && !work.next().done) steps++; });
      return { cues, steps, after: JSON.stringify([fire.save(), fireworks.pieces, fire.scene.logs]) };
    } finally { Fireworks.prototype.step = step; }
  };
  const rehearsed = run(true), plain = run(false);
  assert.ok(rehearsed.steps > 60 && rehearsed.steps < 300, `${rehearsed.steps} steps`);
  for (const kind of ['land', 'light', 'bang', 'boom', 'snap', 'launch', 'loft', 'rise', 'burst', 'crackle'] as const) assert.ok(rehearsed.cues.has(kind), `no ${kind}`);
  assert.equal(plain.cues.size, 0);
  assert.equal(rehearsed.after, plain.after);
});

test('unlit fireworks survive a reload where they lay, and a fire without them saves as before', () => {
  const fire = hearth(4, 1280, 720);
  burn(fire, 3);
  assert.ok(!('fireworks' in fire.save()));
  for (const kind of ['cake', 'rocket'] as const) fire.fireworks.release(fire.offer(kind, -0.74, 0.1)!, [0, 0, 0]);
  burn(fire, 2);
  const kept = JSON.parse(JSON.stringify(fire.save())), again = hearth(4, 1280, 720, kept);
  const lie = (f: Fire) => f.fireworks.pieces.map(p => [p.kind, p.state, ...[...p.a, ...p.b].map(v => +v.toFixed(6))]);
  assert.equal(lie(fire).length, 2);
  assert.deepEqual(lie(again), lie(fire));
  // Until the picture is ready they neither move nor warm, so none burns unseen.
  const { renderer, world } = again as unknown as { renderer: { show?: unknown }; world: Hearth }, { show } = renderer, [cake] = again.fireworks.pieces;
  renderer.show = undefined;
  world.heat = () => 1200;
  burn(again, 6);
  assert.deepEqual(lie(again), lie(fire));
  assert.ok(cake.kelvin === 300 && cake.age === 0);
  renderer.show = show;
  burn(again, 6);
  assert.notEqual(cake.state, 'ready');
});

test('the pointer lands a firework in the hearth wherever it points', () => {
  const fire = hearth(1, 390, 844), world = fire['world'], half = fire.scene.halfWidth;
  world.half = half;
  for (let x = -1.2 * half; x <= 1.2 * half; x += half / 7) for (let y = 0; y <= VIEW_HEIGHT; y += 0.05) {
    const at = spot(x, y, world, fire.scene.pick(x, y)?.point);
    assert.ok(Math.abs(at[0]) < half && at[1] >= FLOOR && at[2] > -0.17 && at[2] < 0.17, `${x}, ${y}: ${at}`);
    if (fire.scene.pick(x, y)) assert.ok(!world.press(at, 0.004), 'never inside the wood');
  }
});
