// A photo carries the fire it shows, in a chunk of the PNG that image viewers skip.

import { KNOBS } from './controls';
import type { SavedFire } from './fire';
import type { Params } from './life';
import type { Key } from './rng';
import { MAX_LOGS } from './scene';
import { CONE, WEDGE } from './solid';

/** A fire as plain data, to burn on in another page. */
export interface Held {
  seed: Key;
  params: Params;
  fire: SavedFire;
}

/** Raise this when a saved fire changes so that older photos can no longer burn. */
export const FORMAT = 1;

/** A private chunk that programs may copy without knowing it, by the case of its letters. */
const TYPE = 'fiRe';
/** The bytes around a chunk's data: its length and type before, its checksum after. */
const HEAD = 8;
const TAIL = 4;
/** A PNG opens with its signature and closes with an empty IEND chunk. */
const SIGNATURE = 0x89504e470d0a1a0an;
const START = 8;
const END = HEAD + TAIL;
/** Far more text than the fullest hearth needs. Stop unpacking a stranger's file there. */
const MOST = 1 << 22;

/** The checksum of a PNG chunk, over its type and data. */
function crc(bytes: Uint8Array): number {
  let c = ~0;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}

/** The photo `png` with `text` inside. It looks the same. */
export async function tuck(png: Blob, text: string): Promise<Blob> {
  const packed = new Blob([text]).stream().pipeThrough(new CompressionStream('deflate'));
  const data = new Uint8Array(await new Response(packed).arrayBuffer());
  const chunk = new Uint8Array(HEAD + data.length + TAIL), view = new DataView(chunk.buffer);
  view.setUint32(0, data.length);
  chunk.set(new TextEncoder().encode(TYPE), 4);
  chunk.set(data, HEAD);
  view.setUint32(HEAD + data.length, crc(chunk.subarray(4, HEAD + data.length)));
  return new Blob([png.slice(0, -END), chunk, png.slice(-END)], { type: png.type });
}

/** The text inside a photo, if it holds any and nothing is cut off. */
export async function untuck(photo: Blob): Promise<string | undefined> {
  const at = async (from: number, to: number) => new Uint8Array(await photo.slice(from, to).arrayBuffer());
  const number = (bytes: Uint8Array, from = 0) => new DataView(bytes.buffer).getUint32(from);
  if (photo.size < START || new DataView((await at(0, START)).buffer).getBigUint64(0) !== SIGNATURE) return;
  let found: Uint8Array<ArrayBuffer> | undefined;
  for (let from = START; from + END <= photo.size;) {
    const head = await at(from, from + HEAD), length = number(head), type = new TextDecoder().decode(head.subarray(4));
    const next = from + HEAD + length + TAIL;
    if (next > photo.size) return;
    if (type === TYPE) {
      if (length > MOST) return;
      const body = await at(from + 4, next);
      if (number(body, 4 + length) !== crc(body.subarray(0, 4 + length))) return;
      found = body.slice(4, 4 + length);
    }
    if (type === 'IEND') return found && unpack(found);
    from = next;
  }
}

async function unpack(data: Uint8Array<ArrayBuffer>): Promise<string | undefined> {
  const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate')).pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    text += part.value;
    if (text.length > MOST) {
      void reader.cancel();
      return;
    }
  }
  return text;
}

type Check = (v: unknown) => boolean;
const within = (low: number, high: number): Check => v => typeof v === 'number' && v >= low && v <= high;
const flag: Check = v => typeof v === 'boolean';
const one = (...names: string[]): Check => v => names.includes(v as string);
const maybe = (check: Check): Check => v => v === undefined || check(v);
const list = (check: Check, least: number, most = least): Check =>
  v => Array.isArray(v) && v.length >= least && v.length <= most && v.every(check);
/** An object with these fields and no others. */
const all = (fields: Record<string, Check>): Check => v => !!v && typeof v === 'object' &&
  Object.keys(v).every(k => Object.hasOwn(fields, k)) &&
  Object.entries(fields).every(([k, check]) => check((v as Record<string, unknown>)[k]));

// A cone is round. Shaped as a wedge it has no volume.
const BOTH = CONE | WEDGE;
const amount = within(0, 1e9), grain = within(-1e9, 1e9), end = list(within(-50, 50), 3);
const wood = {
  a: end, b: end, ra: within(1e-4, 0.5), rb: within(1e-4, 0.5), girth: list(within(0, 4), 4), core: flag, cuts: (v: unknown) => within(0, 255)(v) && ((v as number) & BOTH) !== BOTH,
  grain, source: maybe(grain), grainOffset: maybe(within(0, 50)), roll: maybe(grain), kind: maybe(one('log', 'split', 'twig', 'cone')),
};
// An empty section or more than all of its face wet would divide by nothing or run the fire backward.
const share = within(0, 1), stock = within(1e-6, 1e3);
const part = all({ capacity: stock, initial: stock, left: within(0, 1e3), kelvin: within(1, 5000), moisture: amount, damp: share, coat: share });
const held = all({
  format: v => v === FORMAT,
  seed: list(within(0, 2 ** 32 - 1), 2),
  params: all(Object.fromEntries(KNOBS.map(k => [k, maybe(within(0, 1))]))),
  fire: all({
    opening: one('stack', 'embers', 'cabin', 'unlit'),
    steps: amount,
    scene: all({
      width: within(1, 1e5), height: within(1, 1e5), spread: within(0, 1), bedHalf: within(0, 50), nextGrain: amount,
      cleared: flag, emptied: maybe(all({ halfWidth: amount, pitch: amount })), reveal: amount,
      logs: list(all({ ...wood, mass: maybe(amount), thirds: maybe(list(amount, 3)) }), 0, MAX_LOGS),
      rests: list(v => v === null || list(all({ u: within(-1, 2), force: grain, other: maybe(grain) }), 0, 1e3)(v), 0, MAX_LOGS),
    }),
    wood: all({
      nextFeed: amount, cleared: flag, last: amount, coals: amount, ceiling: maybe(amount),
      fuel: list(all({ dry: all(wood), settled: amount, parts: list(part, 3) }), 0, MAX_LOGS),
    }),
    bed: all({ half: within(0, 1e4), outside: amount, undisturbed: flag, heat: list(amount, 3, 1e5) }),
  }),
});

/** Whether a photo's data describes a whole fire. Anyone can hand you a photo. */
export function sound(data: unknown): data is Held {
  if (!held(data)) return false;
  const { scene, wood, bed } = (data as Held).fire;
  const grains = scene.logs.map(l => l.grain);
  return new Set(grains).size === grains.length && scene.rests.length === grains.length &&
    wood.fuel.length === grains.length && wood.fuel.every((f, i) => f.dry.grain === grains[i]) &&
    scene.logs.every(l => Math.hypot(...l.a.map((x, i) => x - l.b[i])) > 1e-3) &&
    bed.heat.length === 3 * (2 * bed.half + 1);
}
