import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BED_TOP, SLANT } from '../src/camera';
import type { Fire } from '../src/fire';
import { FLIGHT, SPURT } from '../src/flight';
import { DT, STEP } from '../src/grid';
import { defaults } from '../src/life';
import { below } from '../src/runoff';
import { grip, type Log } from '../src/scene';
import type { Tool } from '../src/wood';
import { hearth } from './hearth';

const params = defaults();
const run = (fire: Fire, steps: number, each?: (n: number) => void) => {
  for (let n = 0; n < steps; n++) {
    fire.advance(DT, params, 1);
    each?.(n);
  }
};
/** A press this many steps long that starts now, and what it does for `after` steps more. */
const press = (fire: Fire, tool: Tool, x: number, y: number, steps: number, after: number, each?: (n: number) => void) => {
  for (let n = 0; n < steps + after; n++) {
    if (n < steps) fire.spray(tool, x, y);
    fire.advance(DT, params, 1);
    each?.(n);
  }
};
const quench = (fire: Fire) => fire['bed']['heat'].fill(0);
const bare = () => {
  const fire = hearth();
  fire.tending = { ...fire.tending, autoFeed: false };
  let scene = fire.scene;
  for (const log of scene.logs) scene = scene.remove(log.grain, 'hand');
  fire.tend(scene);
  return fire;
};
const lay = (fire: Fire, at: [number, number, number], yaw = 0): Log => {
  const log = fire.scene.fresh('hand', 'log')!;
  fire.tend(fire.scene.place(grip(log, 0.5, at, yaw))!);
  run(fire, 1.5 / DT);
  return fire.scene.logs.find(l => l.grain === log.grain)!;
};
const film = (fire: Fire, log: Log) => fire['wood'].films.get(log.grain);
const sum = (cells?: Float32Array) => cells?.reduce((a, b) => a + b, 0) ?? 0;
const height = ({ a, b }: Log) => (a[1] + b[1] - SLANT * (a[2] + b[2])) / 2;

test('each tap lands where it was aimed, also when the next one follows it into the air', () => {
  const fire = hearth(37, 960, 440), { step, stepUint } = fire.volume.grid;
  const landed: [number, number][] = [];
  const watch = () => { if (stepUint[STEP.tool]) landed.push([stepUint[STEP.tool], step[STEP.aim]]); };
  fire.spray('fuel', -0.5, 0.3, true);
  run(fire, 8, watch);
  fire.spray('fuel', 0.4, 0.3, true);
  run(fire, 1);
  assert.equal(stepUint[STEP.sent], 2);
  const second = stepUint[STEP.spurt];
  run(fire, 40, watch);
  const left = landed.filter(([, x]) => x < 0), right = landed.filter(([, x]) => x > 0);
  assert.equal(left.length, SPURT);
  assert.equal(right.length, SPURT);
  assert.ok(left.every(([, x]) => x === -0.5) && right.every(([, x]) => x === Math.fround(0.4)));
  fire.spray('fuel', 0, 0.3, true);
  run(fire, 1);
  assert.notEqual(stepUint[STEP.spurt], second, 'the picture keeps the two arcs apart');
});

test('a tool that leaves the wood meets air at once, and nothing lands behind it', () => {
  for (const tool of ['torch', 'water', 'fuel'] as const) {
    const fire = hearth(), { step, stepUint } = fire.volume.grid;
    const seen: number[] = [];
    const hold = (x: number, y: number) => {
      fire.spray(tool, x, y);
      run(fire, 1);
      if (!stepUint[STEP.tool]) return;
      // Contact and aim describe the same landing.
      const touches = !!fire.scene.pick(step[STEP.aim], step[STEP.aim + 1]);
      if (!touches) assert.equal(step[STEP.contact], 0);
      else seen.push(step[STEP.contact]);
    };
    for (let n = 0; n < 30; n++) hold(0.033, 0.244);
    assert.ok(seen.length && seen.every(c => c === 1));
    seen.length = 0;
    for (let n = 0; n < 30; n++) hold(0.5, 0.75);
    assert.equal(seen.length, 0, tool);
  }
});

test('a change of tool lands each at its own aim, and a cancelled press sends nothing more', () => {
  const fire = hearth(), { step, stepUint } = fire.volume.grid;
  const landed = new Map<number, Set<number>>();
  const watch = () => {
    const tool = stepUint[STEP.tool];
    if (tool) landed.set(tool, (landed.get(tool) ?? new Set()).add(step[STEP.aim]));
  };
  press(fire, 'fuel', -0.25, 0.25, 1, 5, watch);
  press(fire, 'water', 0.25, 0.25, 1, 40, watch);
  assert.deepEqual([...landed].map(([tool, xs]) => [tool, ...xs]), [[1, 0.25], [2, -0.25]]);
  fire.spray('water', 0.25, 0.25);
  run(fire, 1);
  assert.equal(stepUint[STEP.sent], 1);
  fire.cease();
  let drops = 0;
  run(fire, 40, () => {
    assert.equal(stepUint[STEP.sent], 0);
    if (stepUint[STEP.tool]) drops++;
  });
  assert.equal(drops, 1, 'only what had left the nozzle');
});

test('water on bare glowing coals steams for a tap, a click and a hold, and not on cold ones', () => {
  const y = BED_TOP - 0.05 * SLANT;
  const steam = (steps: number, cold = false) => {
    const fire = bare(), { step } = fire.volume.grid;
    if (cold) quench(fire);
    let puffs = 0;
    press(fire, 'water', 0, y, steps, 30, () => { if (step[STEP.steam] > 0.02) puffs++; });
    return puffs;
  };
  assert.equal(steam(1), SPURT);
  assert.ok(steam(6) >= 6);
  const held = steam(60);
  assert.ok(held >= 24, `${held}`);
  assert.equal(steam(60, true), 0, 'a bed that went out');
});

test('a breath never leaves the spot of a torch', () => {
  const fire = hearth(37, 960, 440);
  for (let n = 0; n < 8 / DT; n++) {
    fire.blow(-0.2);
    run(fire, 1);
  }
  assert.ok(!fire['wood'].films.any);
  fire.spray('torch', 0.033, 0.244);
  run(fire, SPURT);
  assert.ok([...fire['wood'].films.live.values()].some(f => sum(f.torched) > 0));
});

test('water runs off the wood and drips on the first thing below it', () => {
  const fire = bare();
  const low = lay(fire, [0, 0.12, 0]), high = lay(fire, [0, 0.42, 0]);
  const under = (x: number, y: number) => below(fire.scene, x, y, (low.a[2] + low.b[2]) / 2).hit?.log.grain;
  assert.equal(under(0, 0.9), high.grain);
  assert.equal(under(0, (high.a[1] + high.b[1]) / 2), low.grain, 'nothing soaks through to the coals');
  assert.equal(under(0.5, 0.9), undefined);
  const front = fire.scene.pick(0, height(high))!;
  assert.equal(front.log.grain, high.grain);
  const poured = new Set<Log>();
  let last = 0, damp = 0;
  press(fire, 'water', 0, height(high), 18, 6 / DT, n => {
    if (film(fire, low)) poured.add(low);
    if (fire['runoff'].drip) last = n;
    if (n === Math.round(5 / DT)) damp = sum(film(fire, high)?.water);
  });
  assert.ok(last > 18 + FLIGHT.water + 0.5 / DT, 'it still drips well after the hand lets go');
  assert.ok(damp > 5, 'the wood is still wet five seconds later');
  assert.ok(poured.has(low), 'the lower log takes the drops');
});

test('fuel on cold wood waits for a flame, then burns off its trail and is gone', () => {
  const fire = bare();
  quench(fire);
  const log = lay(fire, [0, 0.3, 0]), y = height(log);
  const burns = () => film(fire, log)?.flares.some(f => f.amount > 0) ?? false;
  press(fire, 'fuel', 0, y, 18, 3 / DT, () => assert.ok(!burns()));
  const coat = sum(film(fire, log)?.fuel);
  assert.ok(coat > 5);
  fire.spray('torch', 0, y);
  let burning = 0;
  run(fire, 40 / DT, () => { burning += Number(burns()); });
  assert.ok(burning > 3 / DT && burning < 25 / DT, `${burning * DT} s`);
  assert.equal(sum(film(fire, log)?.fuel), 0);
});

test('a saved fire keeps its wet and coated wood', () => {
  const fire = hearth();
  press(fire, 'water', 0.033, 0.244, 12, 20);
  const films = fire['wood'].films.live;
  assert.ok(films.size);
  const again = hearth(17, 1440, 900, structuredClone(fire.save()));
  for (const [grain, film] of films) {
    const kept = again['wood'].films.get(grain)!;
    assert.ok(Math.abs(sum(kept.water) - sum(film.water)) < 0.01 * film.water.length);
    assert.ok(Math.abs(sum(film.water)) > 0);
  }
});

test('a dried hearth keeps no liquid, runoff or flare', () => {
  const fire = hearth();
  const { stepUint } = fire.volume.grid;
  press(fire, 'water', 0.033, 0.244, 12, 60);
  press(fire, 'fuel', 0.2, 0.244, 12, 120 / DT);
  assert.ok(!fire['wood'].films.any && !fire['runoff'].active);
  assert.equal(stepUint[STEP.burning], 0);
});
