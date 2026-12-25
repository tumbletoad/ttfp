import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BANKS, Material, SPAN, SURFACE_TAU } from '../src/material';
import type { Poses } from '../src/poses';
import { DT } from '../src/grid';
import type { Log } from '../src/scene';

Object.assign(globalThis, { GPUBuffer: Object, GPUBufferUsage: { STORAGE: 128, COPY_DST: 8, COPY_SRC: 4 } });

// The table as material.wgsl reads it: a header, then one Visit per owner.
const HEADER = 4 + BANKS, WORDS = 8, TAU = SURFACE_TAU / DT;

// Just enough of the device and the poses for the ledger. Each piece's fuel is its own object.
function hearth(pieces: number) {
  const jobs: number[] = [];
  let bytes = 0;
  let table: Uint32Array;
  const d = {
    createBuffer: ({ size }: { size: number }) => {
      bytes += size;
      return { size, destroy() { bytes -= size; } };
    },
    createBindGroup: () => ({}),
    queue: { writeBuffer(b: unknown, offset: number, data: Uint32Array, start = 0, size = data.length) {
      if (b === heat.table) (table ??= new Uint32Array(data.length)).set(data.subarray(start, start + size), offset / 4);
    } },
  };
  const pipe = { getBindGroupLayout: () => ({}) }, vertices = {} as GPUBuffer;
  const encoder = {
    beginComputePass: () => ({
      setPipeline() {},
      setBindGroup(_: number, group: unknown) { assert.ok(group); },
      dispatchWorkgroups: (_: number, n: number) => jobs.push(n),
      end() {},
    }),
  };
  const heat = new Material(d as unknown as GPUDevice, pipe as unknown as GPUComputePipeline, 64);
  heat.grid({} as GPUBuffer, 8, 8, true);
  type Piece = { id: object; owner: number; before: Log; now: Log };
  const slots = new Map<number, Piece>();
  const pose = (grain: number) => ({ grain }) as unknown as Log;
  const poses = {
    scene: {}, transforms: {}, logs: [] as Log[], tick: 0, shown: undefined as Map<number, Log> | undefined, picked: undefined as number | undefined, carried: false,
    material: (l: Log) => slots.get(l.grain)!,
    remember() {}, uploadPrior() {},
  };
  for (let g = 0; g < pieces; g++) {
    const l = pose(g);
    slots.set(g, { id: { dry: l }, owner: g, before: l, now: l });
    poses.logs.push(l);
  }
  const prepare = () => {
    jobs.length = 0;
    heat.bind(poses as unknown as Poses, vertices);
    heat.prepare(encoder as unknown as GPUCommandEncoder, poses as unknown as Poses);
  };
  // One fixed step in which `moved` changed pose, as Poses.update leaves them for timber.draw.
  const step = (moved: number[] = [], picked?: number) => {
    poses.tick++;
    poses.picked = picked;
    for (const [g, s] of slots) {
      s.before = s.now;
      if (moved.includes(g)) s.now = poses.logs[g] = pose(g);
    }
    prepare();
    return [...jobs];
  };
  const preview = (...grains: number[]) => {
    poses.shown = new Map(grains.map(g => [g, pose(g)]));
    for (const s of slots.values()) s.before = s.now;
    prepare();
    poses.shown = undefined;
    return [...jobs];
  };
  const row = (owner: number) => {
    const j = HEADER + WORDS * owner;
    return { tick: table[j], mode: table[j + 1], fade: new Float32Array(table.buffer)[j + 2], bank: table[j + 3] };
  };
  const wait = (ticks: number) => { poses.tick += ticks; };
  return { heat, poses, slots, step, preview, row, wait, dims: () => Array.from(table.subarray(0, 2)), tick: () => poses.tick, bytes: () => bytes };
}

test('a hand or a tap starts a moved piece\'s memory; wood that only arrives (Add) or settles has none', () => {
  const h = hearth(3);
  assert.deepEqual(h.step([1]), []);
  assert.equal(h.bytes(), h.heat.table.size, 'settling alone needs no bank for remembered wood');
  assert.deepEqual(h.step([0], 0), [1]);
  assert.ok(h.bytes() > h.heat.table.size, 'the first pickup has storage for the heat it carries');
  assert.deepEqual(h.row(0), { tick: h.tick(), mode: 3, fade: 0, bank: 0 });
  assert.equal(h.row(1).mode, 0);
  // Once remembered, the piece keeps its memory while it falls or flies without the hand.
  assert.deepEqual(h.step([0]), [1]);
  assert.equal(h.row(0).mode, 1);
  // At rest it still paints from its bank.
  h.step([2]);
  assert.equal(h.row(0).mode, 1);
  assert.equal(h.row(0).tick, h.tick() - 1);
});

test('a drawn preview reads the last tick\'s memory and leaves the ledger to the fixed clock', () => {
  const h = hearth(3);
  h.step([1], 1);
  h.step([0], 0);
  const stamped = h.tick();
  h.wait(30);
  assert.deepEqual(h.preview(0, 1, 2), []);
  assert.equal(h.row(1).mode, 2);
  assert.equal(h.row(2).mode, 0);
  const shown = h.row(0);
  assert.equal(shown.mode, 2);
  assert.equal(shown.tick, h.tick());
  assert.ok(Math.abs(shown.fade - Math.exp((stamped - h.tick()) / TAU)) < 1e-6);
  // The next step still decays from the stamp the clock wrote.
  h.step([1]);
  assert.equal(h.row(0).tick, stamped);
});

test('the first lift can show the old heat before a fixed step starts its memory', () => {
  const h = hearth(2);
  h.step([], 0);
  assert.deepEqual(h.preview(0, 1), []);
  assert.deepEqual(h.row(0), { tick: h.tick(), mode: 2, fade: 0, bank: 0 });
  assert.equal(h.row(1).mode, 0);
  // Cancelling before the tick leaves no visit behind.
  h.step();
  assert.equal(h.row(0).mode, 0);
  h.poses.picked = 1;
  h.preview(1);
  assert.deepEqual(h.step([1], 1), [1]);
  assert.deepEqual(h.row(1), { tick: h.tick(), mode: 3, fade: 0, bank: 0 });
});

test('the poses know while any piece carries heat', () => {
  const h = hearth(2);
  h.step([0]);
  assert.ok(!h.poses.carried);
  h.step([0], 0);
  assert.ok(h.poses.carried);
  h.wait(SPAN - 2);
  h.step([1]);
  assert.ok(h.poses.carried);
  h.step([1]);
  assert.ok(!h.poses.carried);
});

test('a new grid keeps carried heat but a fresh fire frees it until the next pickup', () => {
  const h = hearth(1);
  h.step([0], 0);
  const old = h.row(0);
  const held = h.bytes();
  h.heat.grid({} as GPUBuffer, 32, 16, false);
  assert.deepEqual(h.dims(), [32, 16]);
  assert.deepEqual(h.row(0), old);
  assert.equal(h.bytes(), held);
  h.heat.grid({} as GPUBuffer, 32, 16, true);
  assert.deepEqual(h.step(), []);
  assert.equal(h.row(0).mode, 0);
  assert.equal(h.bytes(), h.heat.table.size);
  assert.deepEqual(h.step([0], 0), [1]);
  assert.equal(h.row(0).fade, 0);
  assert.equal(h.bytes(), held);
});

test('a ninth piece keeps its ordinary light even in a preview when the banks are full', () => {
  const h = hearth(BANKS + 1);
  for (let g = 0; g < BANKS; g++) assert.deepEqual(h.step([g], g), [1]);
  assert.deepEqual([...Array(BANKS).keys()].map(g => h.row(g).bank), [...Array(BANKS).keys()]);
  assert.deepEqual(h.step([BANKS], BANKS), []);
  assert.deepEqual(h.row(BANKS), { tick: 0, mode: 0, fade: 0, bank: 0 });
  assert.deepEqual(h.preview(BANKS), []);
  assert.equal(h.row(BANKS).mode, 0);
  // A remembered piece keeps its bank in a full pool, also moved together with the ninth.
  assert.deepEqual(h.step([0, BANKS], BANKS), [1]);
  assert.deepEqual(h.row(0), { tick: h.tick(), mode: 1, fade: h.row(0).fade, bank: 0 });
  assert.equal(h.row(BANKS).mode, 0);
});

test('a replacement can reuse a full bank without inheriting the old glow', () => {
  const h = hearth(BANKS);
  for (let g = 0; g < BANKS; g++) h.step([g], g);
  h.slots.get(0)!.id = { dry: h.poses.logs[0] };
  assert.deepEqual(h.step([0]), []);
  assert.equal(h.row(0).mode, 0);
  assert.deepEqual(h.step([0], 0), [1]);
  assert.equal(h.row(0).fade, 0);
  assert.equal(h.row(0).bank, 0);
});

test('a bank frees when its heat is gone and the next moved piece takes it', () => {
  const h = hearth(BANKS + 1);
  for (let g = 0; g < BANKS; g++) h.step([g], g);
  h.step([1], 1);
  h.wait(SPAN - 2);
  // At the next step every piece but 1 is past SPAN: bank 0 is free again and piece 0's pixels have no heat left.
  assert.deepEqual(h.step([BANKS], BANKS), [1]);
  assert.equal(h.row(BANKS).bank, 0);
  assert.equal(h.row(BANKS).mode, 3);
  assert.equal(h.row(0).mode, 0);
  assert.equal(h.heat.left(0, h.tick()), 0);
  assert.equal(h.row(1).mode, 1);
});

test('carried heat fades as the composite fades it and is gone at SPAN, eight time constants', () => {
  const h = hearth(1);
  h.step([0], 0);
  const t = h.tick();
  assert.equal(h.heat.left(0, t), 1);
  assert.ok(Math.abs(h.heat.left(0, t + TAU) - Math.exp(-1)) < 1e-12);
  assert.equal(SPAN, 8 * TAU);
  assert.ok(h.heat.left(0, t + SPAN - 1) > 0);
  assert.equal(h.heat.left(0, t + SPAN), 0);
  // A later visit stamp cannot make old pixels hotter.
  assert.equal(h.heat.left(0, t - 1), 0);
});
