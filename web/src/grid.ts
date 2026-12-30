// The projection carries light, heat and motion to the hearth, sparks and readback.

import type { EmberBed } from './bed';
import { VIEW_HEIGHT } from './camera';

export const DT = 1 / 60;
export const DEPTH_CELLS = 12;
export const SPARKS = 256;
/** After the header and trails, counts and positions of the sparks and pops for sound. */
export const BURSTS = 16 + SPARKS * 48;
export const SPARK_FLOATS = BURSTS + 4;
/** What the tools throw, in jet.wgsl: the slots, the links of the three streams, and their buffer with its header. */
export const SPRAY = 960;
export const STREAMS = 3 * 40;
export const SPRAY_FLOATS = 16 + 4 * 16 + 4 * 32 + 8 * SPRAY;
/** Steps until the last of the spray has gone once the tools rest. */
export const SPRAY_LASTS = Math.ceil(1.7 / DT);
/** The fire's own sparks, and apart from them what the tools throw. */
export interface Particles { sparks: GPUBuffer; spray: GPUBuffer }

/** Round the time of each flame reading, so fractional steps don't accumulate. */
export function* sampleSteps(seconds: number, every: number): Generator<number> {
  const end = Math.round(seconds / DT);
  if (!(seconds > 0 && Number.isSafeInteger(end) && every > 0 && Number.isFinite(every))) {
    throw new RangeError('Expected positive sample times');
  }
  const stride = Math.max(1, every / DT);
  let step = 0;
  let reading = 1;
  do {
    const next = Math.min(end, Math.round(reading * stride));
    yield next - step;
    reading++;
    step = next;
  } while (step < end);
}

/** The Step uniform in grid.wgsl. */
const STEP_FLOATS = 108;
export const STEP = {
  wind0: 0, wind1: 1, chimney: 2, eddyAmp: 3, eddyLeft: 4, eddyStep: 5, eddyTi: 6, eddyTf: 7,
  eddyReach: 8, release: 9, reach: 10, drift: 11, flow: 12, slices: 13, sparks: 14, tool: 15,
  patchTi: 16, patchTf: 17, ventTi: 18, ventTf: 19, puffTi: 20, puffTf: 21, gust0i: 22, gust0f: 23,
  gust1i: 24, gust1f: 25, gust2i: 26, gust2f: 27, wander: 28, gustAmp: 29, aim: 30, keys: 32,
  stroke: 44, steam: 48, contact: 49, breath: 50, half: 52,
  sent: 53, hand: 54, spurt: 56, burning: 57, listen: 58, bigGusts: 59, hiss: 60, drip: 64, flares: 68, gusts: 92,
} as const;

function layout(nx: number, ny: number) {
  let top = 0;
  const alloc = (n: number) => {
    const at = top;
    top += n;
    return at;
  };
  const n = nx * ny;
  // Offsets in floats, in the order of the Grid uniform in grid.wgsl.
  const at = {
    light: alloc(n), emb: alloc(n),
    psi: alloc((nx + 1) * (ny / 4)), scalars: alloc(3), colsum: alloc(4 * nx), gust: alloc(nx), bank: alloc(nx),
  };
  return { at, bytes: 4 * top };
}

async function download(device: GPUDevice, size: number, copy: (encoder: GPUCommandEncoder, buffer: GPUBuffer) => void): Promise<ArrayBuffer> {
  const buffer = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  try {
    const encoder = device.createCommandEncoder();
    copy(encoder, buffer);
    device.queue.submit([encoder.finish()]);
    await buffer.mapAsync(GPUMapMode.READ);
    return buffer.getMappedRange().slice(0);
  } finally {
    buffer.destroy();
  }
}

export class Grid {
  readonly at;
  readonly bytes: number;
  readonly h: number;
  readonly buffer: GPUBuffer;
  /** The gas each cell's ray crosses: its peak heat, its flow and how much of it burns. */
  readonly gas: GPUTexture;
  readonly bank: Float32Array<ArrayBuffer>;
  readonly gridUniform: GPUBuffer;
  readonly stepUniform: GPUBuffer;
  readonly step = new Float32Array(STEP_FLOATS);
  readonly stepInt = new Int32Array(this.step.buffer);
  readonly stepUint = new Uint32Array(this.step.buffer);

  constructor(device: GPUDevice, readonly nx: number, readonly ny: number) {
    const { at, bytes } = layout(nx, ny);
    this.at = at;
    this.bytes = bytes + 8 * nx * ny;
    this.h = VIEW_HEIGHT / ny;
    this.bank = new Float32Array(nx);
    this.buffer = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    this.gas = device.createTexture({
      size: [nx, ny], format: 'rgba16float', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
    });
    const data = new Uint32Array([nx, ny, 0, ny / 2, ...Object.values(at)]);
    new Float32Array(data.buffer)[2] = this.h;
    this.gridUniform = device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.gridUniform, 0, data);
    this.stepUniform = device.createBuffer({ size: this.step.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.stepUint[STEP.slices] = DEPTH_CELLS;
  }

  updateBank(device: GPUDevice, bed: EmberBed): void {
    bed.project(this.bank, this.h);
    device.queue.writeBuffer(this.buffer, 4 * this.at.bank, this.bank);
  }

  /** Read just the fields of `buffer` a measurement needs. Offsets and lengths are in floats. */
  async read(device: GPUDevice, start = 0, count = this.buffer.size / 4 - start): Promise<Float32Array> {
    return new Float32Array(await download(device, 4 * count, (encoder, buffer) =>
      encoder.copyBufferToBuffer(this.buffer, 4 * start, buffer, 0, 4 * count)));
  }

  /** The four half floats of `gas` for every cell. */
  async readGas(device: GPUDevice): Promise<Uint16Array<ArrayBuffer>> {
    const bytesPerRow = 8 * this.nx;
    return new Uint16Array(await download(device, bytesPerRow * this.ny, (encoder, buffer) =>
      encoder.copyTextureToBuffer({ texture: this.gas }, { buffer, bytesPerRow }, [this.nx, this.ny])));
  }

  destroy(): void {
    this.buffer.destroy();
    this.gas.destroy();
    this.gridUniform.destroy();
    this.stepUniform.destroy();
  }
}
