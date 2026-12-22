// The smallest MP4 file that holds one silent H.264 video. Its index comes first, so a player can start at once.

/** One encoded frame, with its time from the start in microseconds. */
export interface Shot {
  at: number;
  key: boolean;
  data: Uint8Array<ArrayBuffer>;
}

/** Ticks per second, the usual clock of video. */
const CLOCK = 90_000;
/** The names a browser gives its colors, as numbers of ISO 23091-2. The same number holds for each of the three fields. */
const COLORS: Record<string, number> = { bt709: 1, bt470bg: 5, smpte170m: 6, 'iec61966-2-1': 13 };

const u16 = (...values: number[]): number[] => values.flatMap(v => [v >>> 8 & 255, v & 255]);
const u32 = (...values: number[]): number[] => values.flatMap(v => [...u16(v >>> 16), ...u16(v)]);
const text = (s: string): number[] => Array.from(s, c => c.charCodeAt(0));
const box = (type: string, ...parts: ArrayLike<number>[]): number[] => {
  const body = parts.flatMap(p => Array.from(p));
  return [...u32(8 + body.length), ...text(type), ...body];
};
/** A table opens with its version and the number of its rows. */
const table = (type: string, rows: number, values: number[], version = 0): number[] => box(type, u32(version << 24, rows, ...values));
/** No turn, no scale. */
const UPRIGHT = u32(1 << 16, 0, 0, 0, 1 << 16, 0, 0, 0, 1 << 30);

/** The video of `shots`, in the order they were encoded. The last one stays until `length`, in microseconds. */
export function mp4(shots: Shot[], length: number, width: number, height: number, config: VideoDecoderConfig): Blob {
  const tick = (at: number) => Math.round(at * CLOCK / 1e6);
  const starts = shots.map(s => tick(s.at)).sort((a, b) => a - b), end = tick(length);
  // An encoder may send a frame before one it shows earlier.
  const ahead = shots.map((s, i) => tick(s.at) - starts[i]);
  const setup = config.description!, view = ArrayBuffer.isView(setup) ? setup : new Uint8Array(setup);
  const { primaries, transfer, matrix, fullRange } = config.colorSpace ?? {};
  const color = [primaries, transfer, matrix].map(name => COLORS[name ?? '']);
  const picture = box('avc1', u32(0), u16(0, 1), u32(0, 0, 0, 0), u16(width, height), u32(72 << 16, 72 << 16, 0), u16(1), new Uint8Array(32), u16(24, 0xffff),
    box('avcC', new Uint8Array(view.buffer, view.byteOffset, view.byteLength)),
    color.every(Boolean) ? box('colr', text('nclx'), u16(...color), [fullRange ? 128 : 0]) : []);
  const index = (first: number) => box('moov',
    box('mvhd', u32(0, 0, 0, CLOCK, end, 1 << 16, 0, 0, 0), UPRIGHT, u32(0, 0, 0, 0, 0, 0, 2)),
    box('trak',
      box('tkhd', u32(3, 0, 0, 1, 0, end, 0, 0, 0, 0), UPRIGHT, u32(width << 16, height << 16)),
      box('mdia',
        box('mdhd', u32(0, 0, 0, CLOCK, end), u16(0x55c4, 0)),
        box('hdlr', u32(0, 0), text('vide'), u32(0, 0, 0), [0]),
        box('minf',
          box('vmhd', u32(1, 0, 0)),
          box('dinf', box('dref', u32(0, 1), box('url ', u32(1)))),
          box('stbl',
            box('stsd', u32(0, 1), picture),
            table('stts', starts.length, starts.flatMap((s, i) => [1, (starts[i + 1] ?? end) - s])),
            ahead.some(Boolean) ? table('ctts', ahead.length, ahead.flatMap(a => [1, a]), 1) : [],
            table('stss', shots.filter(s => s.key).length, shots.flatMap((s, i) => s.key ? [i + 1] : [])),
            table('stsc', 1, [1, shots.length, 1]),
            box('stsz', u32(0, 0, shots.length, ...shots.map(s => s.data.length))),
            table('stco', 1, [first]))))));
  const type = box('ftyp', text('isom'), u32(512), text('isomiso2avc1mp41'));
  const size = shots.reduce((sum, s) => sum + s.data.length, 0);
  const head = [...type, ...index(type.length + index(0).length + 8), ...u32(8 + size), ...text('mdat')];
  return new Blob([new Uint8Array(head), ...shots.map(s => s.data)], { type: 'video/mp4' });
}
