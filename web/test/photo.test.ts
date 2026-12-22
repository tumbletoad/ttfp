import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { EmberBed } from '../src/bed';
import { defaults } from '../src/life';
import { Fire } from '../src/fire';
import { FORMAT, sound, tuck, untuck } from '../src/photo';
import type { Renderer } from '../src/render';
import { seedOf } from '../src/rng';
import { type Opening, Scene } from '../src/scene';
import type { Passes } from '../src/timing';
import type { Kernels } from '../src/volume';
import { Wood } from '../src/wood';

const chunk = (type: string, data: Buffer): Buffer => {
  const body = Buffer.concat([Buffer.from(type), data]), size = Buffer.alloc(4), check = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  check.writeUInt32BE(crc32(body));
  return Buffer.concat([size, body, check]);
};
/** A PNG of 1 by 1, with its picture in as many chunks as a browser might use. */
const png = (): Blob => {
  const head = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
  const picture = deflateSync(Buffer.from([0, 255, 120, 20]));
  return new Blob([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', picture.subarray(0, 5)),
    chunk('IDAT', picture.subarray(5)), chunk('IEND', Buffer.alloc(0))], { type: 'image/png' });
};
const chunks = async (photo: Blob) => {
  const bytes = Buffer.from(await photo.arrayBuffer()), found: { type: string; data: Buffer }[] = [];
  for (let at = 8; at < bytes.length;) {
    const size = bytes.readUInt32BE(at), body = bytes.subarray(at + 4, at + 8 + size);
    assert.equal(bytes.readUInt32BE(at + 8 + size), crc32(body));
    found.push({ type: body.subarray(0, 4).toString(), data: body.subarray(4) });
    at += 12 + size;
  }
  return found;
};

test('a photo gives back the fire put in it and stays a valid picture', async () => {
  const fire = JSON.stringify({ logs: Array.from({ length: 400 }, (_, i) => [i / 7, 'schürhaken']) });
  const plain = png(), photo = await tuck(plain, fire);
  assert.equal(photo.type, 'image/png');
  assert.equal(await untuck(photo), fire);
  const parts = await chunks(photo);
  assert.deepEqual(parts.map(p => p.type), ['IHDR', 'IDAT', 'IDAT', 'fiRe', 'IEND']);
  assert.deepEqual(parts.filter(p => p.type !== 'fiRe'), await chunks(plain));
  assert.ok(parts[3].data.length < fire.length / 3);
});

test('a picture without a fire, a damaged photo and other files hold nothing', async () => {
  const photo = await tuck(png(), 'x'.repeat(1000)), bytes = Buffer.from(await photo.arrayBuffer());
  for (const other of [png(), new Blob([]), new Blob(['not a picture at all'])]) assert.equal(await untuck(other), undefined);
  for (let size = 0; size < bytes.length; size++) assert.equal(await untuck(photo.slice(0, size)), undefined, `cut off at ${size}`);
  const start = bytes.indexOf('fiRe') - 4, end = start + 12 + bytes.readUInt32BE(start);
  for (let at = start; at < end; at++) {
    const bad = Buffer.from(bytes);
    bad[at] ^= 0x10;
    assert.equal(await untuck(new Blob([bad])), undefined, `changed at ${at - start}`);
  }
});

test('a file made to unpack without end is dropped', async () => {
  const bomb = await tuck(png(), ' '.repeat(1 << 23));
  assert.ok(bomb.size < 20_000);
  assert.equal(inflateSync((await chunks(bomb))[3].data).length, 1 << 23);
  assert.equal(await untuck(bomb), undefined);
});

/** What the page puts in a photo of this fire, after a trip through JSON. */
function held(start: Opening, cleared = false) {
  const wood = new Wood(seedOf(3)), bed = new EmberBed();
  let scene = new Scene(seedOf(4), 1440, 900, 0.9, start);
  if (cleared) for (const l of scene.logs.slice()) scene = scene.remove(l.grain, 'hand');
  bed.fit(scene.bedHalf);
  wood.layout(scene, false, 0);
  for (let i = 1; i < 300; i++) {
    scene.advance(1 / 60);
    wood.layout(scene, false, i / 60);
    wood.step(i / 60, scene.reach(0.9), 0.08, 0);
    bed.step(scene, wood);
  }
  const pile = scene.save();
  const fire = { opening: start, steps: 300, scene: pile, wood: wood.save(pile.logs), bed: bed.save() };
  return JSON.parse(JSON.stringify({ format: FORMAT, seed: seedOf(17), params: defaults(), fire }));
}

test('the page takes its own fires and refuses one with anything missing, wrong or added', () => {
  // If a saved fire gains or loses a field this fails. Give the field to the check, and raise FORMAT if older photos cannot burn.
  for (const fire of [held('stack'), held('cabin'), held('embers'), held('stack', true)]) assert.ok(sound(fire));
  const whole = held('cabin');
  const optional = /params\.\w+$|\.(source|grainOffset|roll|kind|mass|thirds|other|ceiling|emptied)$|rests\.\d+\.\d+$/;
  const damage = (path: string[]): void => {
    const at = path.slice(0, -1).reduce((o, k) => o[k], whole), key = path.at(-1)!, was = at[key];
    for (const wrong of ['x', 1e12, -1e12, { a: 1 }, [[1]]]) {
      at[key] = wrong;
      assert.ok(!sound(whole), `${path.join('.')} as ${JSON.stringify(wrong)}`);
    }
    if (Array.isArray(at)) at.splice(Number(key), 1);
    else delete at[key];
    if (!optional.test(path.join('.'))) assert.ok(!sound(whole), `no ${path.join('.')}`);
    if (Array.isArray(at)) at.splice(Number(key), 0, was);
    else at[key] = was;
    if (was && typeof was === 'object') for (const k of Object.keys(was)) if (!(Number(k) > 1)) damage([...path, k]);
  };
  for (const k of Object.keys(whole)) damage([k]);
  // Each of these once stopped the gas for good.
  const [part] = whole.fire.wood.fuel[0].parts, [log] = whole.fire.scene.logs;
  for (const [at, key, wrong] of [[part, 'capacity', 0], [part, 'initial', 0], [part, 'damp', 255], [log, 'cuts', 144]] as const) {
    const was = at[key];
    at[key] = wrong;
    assert.ok(!sound(whole), `${key} of ${wrong}`);
    at[key] = was;
  }
  assert.ok(sound(whole));
  for (const [a, b] of [[whole.fire.scene.logs, 'grain'], [whole.fire.wood.fuel.map((f: { dry: object }) => f.dry), 'grain']]) {
    const was = a[0][b];
    a[0][b] = a[1][b];
    assert.ok(!sound(whole));
    a[0][b] = was;
  }
});

test('a saved fire that cannot come back takes nothing from the device or the picture', () => {
  const taken: string[] = [];
  const watch = (name: string, given: object) => new Proxy(given, { get(o, k) {
    if (k in o) return o[k as keyof typeof o];
    taken.push(`${name}.${String(k)}`);
    return () => ({});
  } });
  const device = watch('device', { limits: { maxStorageBufferBindingSize: 1 << 27, maxBufferSize: 1 << 27, maxTextureDimension3D: 2048 } });
  const { fire } = held('stack');
  delete fire.scene.logs;
  assert.throws(() => new Fire({ device } as Kernels, watch('renderer', { w: 1440, h: 900 }) as Renderer, {} as Passes, seedOf(1), 128, defaults(), fire));
  assert.deepEqual(taken, []);
});
