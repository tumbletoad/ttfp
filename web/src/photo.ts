// A photo carries the fire it shows, in a chunk of the PNG that image viewers skip.

/** A private chunk that programs may copy without knowing it, by the case of its letters. */
const TYPE = 'fiRe';
/** The bytes around a chunk's data: its length and type before, its checksum after. */
const HEAD = 8;
const TAIL = 4;
/** A PNG opens with its signature and closes with an empty IEND chunk. */
const SIGNATURE = 0x89504e47;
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

/** The text inside a photo, if it holds any. */
export async function untuck(photo: Blob): Promise<string | undefined> {
  const at = async (from: number, to: number) => new DataView(await photo.slice(from, to).arrayBuffer());
  if (photo.size < START || (await at(0, START)).getUint32(0) !== SIGNATURE) return;
  for (let from = START; from + END <= photo.size;) {
    const head = await at(from, from + HEAD), length = head.getUint32(0);
    if (new TextDecoder().decode(new Uint8Array(head.buffer, 4)) === TYPE) {
      const data = photo.slice(from + HEAD, from + HEAD + length);
      const reader = data.stream().pipeThrough(new DecompressionStream('deflate')).pipeThrough(new TextDecoderStream()).getReader();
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
    from += HEAD + length + TAIL;
  }
}
