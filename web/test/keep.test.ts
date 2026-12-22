import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EmberBed } from '../src/bed';
import { type Favorite, firstFire, unpack } from '../src/favorite';
import { FORMAT } from '../src/photo';
import { DT } from '../src/grid';
import { defaults, Life } from '../src/life';
import { Rng, seedOf } from '../src/rng';
import { grip, type Log, type Opening, Scene } from '../src/scene';
import { Wood } from '../src/wood';

/** The wood and coals of a fire, stepped as Fire.stepOnce steps them. */
function hearth(seed: number, width = 1440, height = 900, opening: Opening = 'stack') {
  const rng = new Rng(seedOf(seed));
  const patches = new Life(rng).patches, key = rng.next();
  const make = (scene: Scene, steps: number) => {
    const it = { scene, steps, wood: new Wood(patches), bed: new EmberBed(), fed: 0,
      run(seconds: number) {
        for (let end = it.steps + Math.round(seconds / DT); it.steps < end; it.steps++) {
          const t = it.steps * DT, before = it.scene.nextGrain;
          let moving = it.scene.advance(DT);
          let next = it.wood.proceed(it.scene, moving, t);
          if (next === it.scene && !moving && it.steps % 60 === 0) next = it.wood.tend(it.scene, t);
          moving ||= next !== it.scene;
          it.scene = next;
          if (moving) it.wood.layout(it.scene, false, t);
          it.wood.step(t, it.scene.reach(0.9), 0.08, 0);
          it.bed.step(it.scene, it.wood);
          it.fed += Number(next.nextGrain > before);
        }
      },
      use(scene: Scene) {
        it.scene = scene;
        it.wood.layout(scene, false, it.steps * DT);
      },
      /** The same fire in a page opened afterwards. */
      reopen(w = width, h = height) {
        const saved = JSON.parse(JSON.stringify({ steps: it.steps, scene: it.scene.save(), wood: it.wood.save(it.scene.save().logs), bed: it.bed.save() }));
        const again = make(Scene.restore(key, saved.scene).fit(w, h, 0.9), saved.steps);
        again.wood.autoFeed = it.wood.autoFeed;
        again.wood.restore(saved.wood);
        again.bed.restore(saved.bed);
        again.open();
        return again;
      },
      open() {
        it.wood.bedHeat = (x, z) => it.bed.at(x, z);
        it.bed.fit(it.scene.bedHalf);
        it.wood.layout(it.scene, false, it.steps * DT);
      } };
    return it;
  };
  const it = make(new Scene(key, width, height, 0.9, opening), 0);
  it.open();
  return it;
}

const moved = (a: Log, b: Log) => Math.max(...[0, 1, 2].flatMap(i => [Math.abs(a.a[i] - b.a[i]), Math.abs(a.b[i] - b.b[i])]));
type Hearth = ReturnType<typeof hearth>;
const stock = ({ wood, scene }: Hearth) => scene.logs.flatMap(l => wood.material(l.grain).parts.map(p => [p.left, p.kelvin, p.moisture]));

test('a favorite can burn again without changing the saved fuel, wood or airflow', () => {
  const fire = hearth(17, 1440, 900, 'cabin');
  fire.run(8);
  const capture = (): Favorite => {
    const scene = fire.scene.save();
    return { at: Date.now(), seed: seedOf(17), params: { ...defaults(), draft: 0.1 },
      fire: { opening: 'cabin', steps: fire.steps, scene, wood: fire.wood.save(scene.logs), bed: fire.bed.save() } };
  };
  const raw = JSON.stringify(capture());
  const first = unpack(raw)!;
  assert.equal(first.fire.opening, 'cabin');
  assert.ok(first.fire.wood.fuel[0].parts[0].left > 0);
  first.fire.wood.fuel[0].parts[0].left = 0;
  first.fire.scene.logs.pop();
  first.params.draft = 0.9;
  fire.run(4);
  assert.equal(JSON.stringify(unpack(raw)), raw);
  assert.equal(unpack(JSON.stringify(first)), undefined);
  assert.equal(unpack(raw.slice(0, -2)), undefined);
  assert.equal(unpack('{}'), undefined);
  assert.equal(unpack(JSON.stringify({ ...capture(), at: 9e15 })), undefined);
  const saved = capture();
  for (const preview of ['https://example.invalid/fire.jpg', 'data:image/svg+xml,bad', 5]) {
    assert.deepEqual(unpack(JSON.stringify({ ...saved, preview })), JSON.parse(JSON.stringify(saved)));
  }
  const old = JSON.parse(raw);
  delete old.params.burn;
  assert.equal(unpack(JSON.stringify(old))?.params.draft, 0.1);
  old.fire.scene.logs[0].ra = -1;
  assert.equal(unpack(JSON.stringify(old)), undefined);
  for (const field of ['a', 'girth', 'kelvin', 'parts', 'bedHalf', 'heat', 'rests', 'nextGrain']) {
    const incomplete = JSON.stringify(capture(), (k, v) => k === field ? undefined : v);
    assert.equal(unpack(incomplete), undefined, field);
  }
  for (const log of fire.scene.logs.slice()) fire.use(fire.scene.remove(log.grain, 'hand'));
  assert.deepEqual(unpack(JSON.stringify(capture()))?.fire.scene.logs, []);
});

test('a visit starts with the chosen fire only while that same save is still there', () => {
  const { scene, wood, bed } = hearth(17, 960, 600, 'cabin');
  const fire = { opening: 'cabin', steps: 0, scene: scene.save(), wood: wood.save(scene.logs), bed: bed.save() };
  const raw = JSON.stringify({ at: 123, seed: seedOf(17), params: defaults(), fire });
  const store = 'ttfp-web-favorite-' + FORMAT, start = store + '-start';
  const saved = new Map([[store, raw], [store + '-3', raw]]);
  const visit = () => firstFire(k => saved.get(k) ?? null);
  assert.equal(visit(), undefined);
  for (const n of [1, 3]) {
    saved.set(start, n + ':123');
    assert.equal(JSON.stringify(visit()), raw);
  }
  saved.set(store + '-3', JSON.stringify({ ...JSON.parse(raw), at: 456 }));
  assert.equal(visit(), undefined);
  saved.set(store + '-3', '{');
  assert.equal(visit(), undefined);
  saved.delete(store + '-3');
  assert.equal(visit(), undefined);
  assert.equal(firstFire(() => { throw new Error('blocked'); }), undefined);
});

test('a tower built by hand stands and burns on in a reopened page', () => {
  const fire = hearth(17);
  fire.wood.autoFeed = false;
  for (const l of fire.scene.logs.slice()) fire.use(fire.scene.remove(l.grain, 'hand'));
  for (let i = 0; i < 6; i++) {
    const log = fire.scene.fresh('hand', i % 3 ? 'split' : 'log')!;
    const yaw = Math.atan2(log.b[2] - log.a[2], log.b[0] - log.a[0]);
    const top = fire.scene.logs.reduce((y, l) => Math.max(y, l.a[1], l.b[1]), 0.1);
    fire.use(fire.scene.place(grip(log, 0.5, [0, top + 0.09, 0.015], -yaw))!);
    fire.run(6);
  }
  fire.run(40);
  const again = fire.reopen();
  assert.deepEqual(stock(again), stock(fire));
  assert.equal(again.bed.at(0, 0), fire.bed.at(0, 0));
  const laid = fire.scene.logs.slice();
  fire.run(10);
  again.run(10);
  assert.deepEqual(again.scene.logs.map(l => l.grain), fire.scene.logs.map(l => l.grain));
  again.scene.logs.forEach((l, i) => assert.ok(moved(l, laid[i]) < 0.004, `${l.grain} moved ${moved(l, laid[i])} m`));
  stock(again).forEach((s, i) => s.forEach((v, j) => {
    const was = stock(fire)[i][j];
    assert.ok(Math.abs(v - was) <= 0.02 * Math.abs(was) + 1e-9, `${v} for ${was}`);
  }));
});

test('an automatic fire keeps its pile and its schedule, also in another window', () => {
  const fire = hearth(4);
  fire.run(150);
  assert.ok(fire.fed > 0);
  for (const [w, h] of [[1440, 900], [390, 844], [2400, 900]]) {
    const again = fire.reopen(w, h);
    const grains = again.scene.logs.map(l => l.grain);
    assert.ok(fire.scene.logs.every(l => grains.includes(l.grain)), `${w}x${h}`);
    again.run(5);
    assert.equal(again.fed, 0, 'reopening does not bring wood by itself');
    again.run(400);
    assert.ok(again.fed > 0, `the tender goes on at ${w}x${h}`);
  }
});

test('a pile at rest does not stir when the page reopens', () => {
  for (const seed of [6, 10, 17]) {
    const fire = hearth(seed, 960, 600);
    fire.run(6);
    const laid = fire.scene.logs.slice(), again = fire.reopen();
    again.run(2);
    again.scene.logs.forEach((l, i) => assert.ok(moved(l, laid[i]) < 1e-6, `seed ${seed}, ${l.grain} moved ${moved(l, laid[i])} m`));
  }
});

test('a piece on its way in lands where it was going', () => {
  const fire = hearth(4);
  while (!fire.fed) fire.run(DT);
  fire.run(0.3);
  const grain = fire.scene.logs.at(-1)!.grain;
  const again = fire.reopen();
  fire.run(6);
  again.run(6);
  const at = (f: Hearth) => f.scene.logs.find(l => l.grain === grain)!;
  assert.ok(moved(at(again), at(fire)) < 0.06, `${moved(at(again), at(fire))} m apart`);
});

test('a hearth cleared by hand stays clear and lets its coals cool', () => {
  const fire = hearth(9);
  fire.run(5);
  for (const l of fire.scene.logs.slice()) fire.use(fire.scene.remove(l.grain, 'hand'));
  fire.run(60);
  const again = fire.reopen();
  again.run(120);
  assert.equal(again.scene.logs.length, 0);
  assert.ok(again.bed.at(0.5, 0) < fire.bed.at(0.5, 0));
  again.use(again.scene.add(again.scene.fresh()!)!);
  assert.equal(again.scene.logs.length, 1);
});

test('a wide fire reopened in a narrow window widens again without new or doubled wood', () => {
  for (const seed of [4, 17, 65]) {
    for (const clear of [false, true]) {
      const fire = hearth(seed);
      fire.wood.autoFeed = false;
      fire.run(5);
      fire.use(fire.scene.fit(390, 844));
      fire.run(1);
      if (clear) for (const l of fire.scene.logs.slice()) if (Math.min(Math.abs(l.a[0]), Math.abs(l.b[0])) < 0.25) fire.use(fire.scene.remove(l.grain, 'hand'));
      const again = fire.reopen(390, 844);
      for (let x = -fire.scene.bedHalf; x < fire.scene.bedHalf; x += 0.01) {
        assert.equal(again.scene.bedBase(x, 0.07), fire.scene.bedBase(x, 0.07), `seed ${seed}, coals at ${x}`);
      }
      const wide = (f: Hearth) => f.scene.fit(1440, 900).logs.map(l => l.grain);
      const grains = wide(again);
      assert.deepEqual(grains, wide(fire), `seed ${seed}${clear ? ', cleared' : ''}`);
      assert.equal(new Set(grains).size, grains.length);
    }
  }
});
