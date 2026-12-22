import { cameraWgsl, CONTACT, FLOOR, FOOTING, SLANT } from './camera';
import noise from './gpu/noise.wgsl';
import scene from './gpu/scene.wgsl';
import surfaces from './gpu/surfaces.wgsl';
import material from './gpu/material.wgsl';
import carry from './gpu/carry.wgsl';
import { Material } from './material';
import { compile } from './pipelines';
import { type Log, MAX_LOGS, type Scene } from './scene';
import { bound, type Poses } from './poses';

const angles = 96;
const cap = 20;
const body = 120;
const count = angles * (2 * cap + body + 1);
const stride = 12;
const tile_w = 1024;
const tile_h = 512;
const stripWords = 3 * 64;
export const SURFACE_FORMATS: GPUTextureFormat[] = ['rgba8unorm-srgb', 'rgba8unorm', 'rgba16float'];

class Box {
  log?: Log;
  left = 0;
  right = 0;
  top = 0;
  bottom = 0;
  low = 0;
  high = 0;
  back = 0;
  front = 0;
}

function project(box: Box, scene: Scene, ax: number, ay: number, az: number, bx: number, by: number, bz: number, r: number): void {
  const { width, height, pitch } = scene;
  const a = ay - SLANT * az, b = by - SLANT * bz;
  // Widths of a circular end on screen and in the hearth.
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  const k = r / Math.sqrt(dx * dx + dy * dy + dz * dz);
  const rx = k * Math.sqrt(dy * dy + dz * dz);
  const ry = k * Math.sqrt((1 + SLANT * SLANT) * dx * dx + (dz + SLANT * dy) ** 2);
  box.low = Math.min(ay, by) - r;
  box.high = Math.max(ay, by) + r;
  box.back = Math.min(az, bz) - r;
  box.front = Math.max(az, bz) + r;
  box.left = width / 2 + (Math.min(ax, bx) - rx) / pitch;
  box.right = width / 2 + (Math.max(ax, bx) + rx) / pitch;
  box.top = height - (Math.max(a, b) + ry) / pitch;
  box.bottom = height - (Math.min(a, b) - ry) / pitch;
}

/** The canvas pixels a piece can cover, clipped to the canvas: left, top, width and height. */
export function footprint(scene: Scene, l: Log): [number, number, number, number] | undefined {
  const box = new Box();
  project(box, scene, ...l.a, ...l.b, bound(l));
  const left = Math.max(0, Math.floor(box.left)), top = Math.max(0, Math.floor(box.top));
  const right = Math.min(scene.width, Math.ceil(box.right)), bottom = Math.min(scene.height, Math.ceil(box.bottom));
  return right > left && bottom > top ? [left, top, right - left, bottom - top] : undefined;
}

type Timer = (name: string) => GPUComputePassTimestampWrites | undefined;

/** Fit the log sections and resolve the four hearth samples at each pixel. */
export class Timber {
  private readonly low = new Uint32Array(stripWords * Math.ceil(MAX_LOGS / 32) + 64 * Math.ceil(3 * MAX_LOGS / 32));
  private readonly feet: GPUBuffer;
  private readonly idView: GPUTextureView;
  private readonly depthView: GPUTextureView;
  private readonly depthPass: GPURenderPassDescriptor;
  private colorPass!: GPURenderPassDescriptor;
  private vertices!: GPUBuffer;
  private mesh!: GPUBindGroup;
  readonly heat: Material;
  private material?: GPUBindGroup;
  private key: GPUBuffer[] = [];
  private readonly boxes: Box[] = [];
  private readonly box = new Box();

  static async create(d: GPUDevice): Promise<Timber> {
    const module = d.createShaderModule({ code: cameraWgsl + noise + scene + material + carry + surfaces });
    const pipes = compile(d, {
      shade: {
        layout: 'auto',
        vertex: { module, entryPoint: 'full' },
        fragment: { module, entryPoint: 'surfaces', constants: { angles, cap, body }, targets: SURFACE_FORMATS.map(format => ({ format })) },
      },
      carry: { layout: 'auto', compute: { module, entryPoint: 'carry', constants: { angles, cap, body } } },
      fit: { layout: 'auto', compute: { module, entryPoint: 'fit', constants: { angles, cap, body } } },
      project: {
        layout: 'auto',
        primitive: { topology: 'triangle-strip', stripIndexFormat: 'uint16' },
        vertex: {
          module, entryPoint: 'project', constants: { tile_w, tile_h, angles, cap, body },
          buffers: [{ arrayStride: stride, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }],
        },
        fragment: { module, entryPoint: 'identify', targets: [{ format: 'r8uint' }] },
        depthStencil: { format: 'depth16unorm', depthWriteEnabled: true, depthCompare: 'greater' },
      },
    });
    const [p, indices] = await Promise.all([pipes, Promise.resolve().then(() => Timber.indices(d))]);
    return new Timber(d, p.fit, p.project, p.shade, p.carry, indices);
  }

  private static indices(d: GPUDevice): GPUBuffer {
    // One strip along the grain per pair of neighbours, with a restart between strips.
    const size = (2 * count + angles) * Uint16Array.BYTES_PER_ELEMENT;
    const buffer = d.createBuffer({ size, usage: GPUBufferUsage.INDEX, mappedAtCreation: true });
    const indices = new Uint16Array(buffer.getMappedRange());
    let k = 0;
    for (let i = 0; i < angles; i++) {
      const j = (i + 1) % angles;
      for (let ring = 0; ring < count; ring += angles) {
        indices[k++] = ring + i;
        indices[k++] = ring + j;
      }
      indices[k++] = 0xffff;
    }
    buffer.unmap();
    return buffer;
  }

  private constructor(
    private readonly d: GPUDevice,
    private readonly fit: GPUComputePipeline,
    private readonly project: GPURenderPipeline,
    private readonly shade: GPURenderPipeline,
    carry: GPUComputePipeline,
    private readonly indices: GPUBuffer,
  ) {
    this.heat = new Material(d, carry, count);
    const tile = (format: GPUTextureFormat) => d.createTexture({
      size: [tile_w * 2, tile_h * 2], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    }).createView();
    this.feet = d.createBuffer({ size: this.low.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.idView = tile('r8uint');
    this.depthView = tile('depth16unorm');
    this.depthPass = {
      colorAttachments: [{ view: this.idView, loadOp: 'clear', storeOp: 'store' }],
      depthStencilAttachment: { view: this.depthView, depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'store' },
    };
  }

  layout(scene: Scene, poses: Poses, surfaces: GPUTexture[], time?: Timer): void {
    // A removed piece can return after a resize. Drop its old projection too.
    this.boxes.length = poses.logs.length;
    const d = this.d;
    const scn = { binding: 0, resource: { buffer: poses.scene } };
    const transform = { binding: 9, resource: { buffer: poses.transforms } };
    this.mesh = d.createBindGroup({ layout: this.project.getBindGroupLayout(0), entries: [scn, transform] });
    this.colorPass = {
      colorAttachments: surfaces.map(t => ({ view: t.createView(), loadOp: 'load' as const, storeOp: 'store' as const })),
    };
    const encoder = d.createCommandEncoder();
    this.draw(encoder, scene, poses, time);
    d.queue.submit([encoder.finish()]);
  }

  draw(encoder: GPUCommandEncoder, scene: Scene, poses: Poses, time?: Timer): Box | undefined {
    const logs = poses.logs;
    const grow = !this.vertices || this.vertices.size < stride * count * logs.length;
    if (grow) {
      // Grow by four pieces at a time so arrivals and splits share the reserve.
      const size = stride * count * Math.min(MAX_LOGS, logs.length + 4);
      this.vertices?.destroy();
      this.vertices = this.d.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.VERTEX });
    }
    const pieces = grow ? logs.length : poses.refit;
    if (pieces) {
      const fitGroup = this.d.createBindGroup({
        layout: this.fit.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: poses.scene } }, { binding: 1, resource: { buffer: this.vertices } },
          { binding: 7, resource: { buffer: poses.sweep } },
        ],
      });
      const fit = encoder.beginComputePass({ timestampWrites: time?.('fit') });
      fit.setPipeline(this.fit);
      fit.setBindGroup(0, fitGroup);
      fit.dispatchWorkgroups(Math.ceil(count / 64), pieces);
      fit.end();
    }

    // A larger bed, a new grid or more pieces can replace these buffers independently.
    const key = [poses.scene, this.heat.field, this.vertices];
    if (key.some((b, k) => b !== this.key[k])) {
      this.key = key;
      this.material = this.d.createBindGroup({
        layout: this.shade.getBindGroupLayout(0),
        entries: [...this.heat.bind(poses, this.vertices), { binding: 2, resource: this.idView }, { binding: 3, resource: this.depthView },
          { binding: 10, resource: { buffer: this.feet } }, { binding: 7, resource: { buffer: poses.sweep } }],
      });
    }
    const material = this.material!;
    this.heat.prepare(encoder, poses, time);
    const { width, height } = scene;
    let left = 0, top = 0, right = width, bottom = height;
    const b = poses.bounds;
    for (let i = 0; i < logs.length; i++) {
      const l = poses.shown?.get(logs[i].grain) ?? logs[i];
      const box = this.boxes[i] ??= new Box();
      // Only a new layout changes the projection of an unchanged log.
      if (b[1] && box.log === l) continue;
      box.log = l;
      project(box, scene, ...l.a, ...l.b, bound(l));
    }
    const pad = 1 + FOOTING / scene.pitch;
    const reach = CONTACT + scene.pitch;
    const margin = reach / scene.pitch;
    const scale = Math.sqrt(1 + SLANT * SLANT);
    const rise = margin * scale;
    const sweepStart = stripWords * Math.ceil(logs.length / 32);
    const words = sweepStart + 64 * Math.ceil(b[1] / 32);
    this.low.fill(0, 0, words);
    const fill = (row: number, bit: number, from: number, to: number) => {
      for (let j = from; j < to; j++) this.low[row + j] |= bit;
    };
    const mark = (row: number, bit: number, a: number, b: number, radius: number, size: number) => {
      const from = Math.max(0, Math.floor(32 * (Math.min(a, b) - radius) / size));
      const to = Math.min(32, Math.ceil(32 * (Math.max(a, b) + radius) / size));
      fill(row, bit, from, to);
    };
    // The outer height and depth bins extend beyond the usual view.
    const bin = (u: number) => Math.min(31, Math.max(0, Math.floor(32 * u)));
    for (let i = 0; i < logs.length; i++) {
      const box = this.boxes[i];
      const base = (i >> 5) * stripWords, bit = 1 << (i & 31);
      const contact = (row: number, pixels: number, meters: number) => {
        mark(row, bit, box.left, box.right, pixels, width);
        fill(row + 64, bit, bin(box.low - meters), 1 + bin(box.high + meters));
        fill(row + 128, bit, bin(0.5 + 2 * (box.back - meters)), 1 + bin(0.5 + 2 * (box.front + meters)));
      };
      if (box.low <= FLOOR + CONTACT) contact(base, pad, FOOTING + scene.pitch);
      contact(base + 32, margin, reach);
    }
    if (b[1]) { left = width; top = height; right = bottom = 0; }
    for (let n = 0, i = 4; n < b[1]; n++, i += 8) {
      // changed() tests a round capsule before clipping its ends. Enclose
      // that whole projection, including the floor shadow and rounding.
      const r = b[i + 3] / scene.pitch + pad + 1;
      const ax = width / 2 + b[i] / scene.pitch, bx = width / 2 + b[i + 4] / scene.pitch;
      const ay = height - (b[i + 1] - SLANT * b[i + 2]) / scene.pitch;
      const by = height - (b[i + 5] - SLANT * b[i + 6]) / scene.pitch;
      const row = sweepStart + (n >> 5) * 64, bit = 1 << (n & 31);
      mark(row, bit, ax, bx, r, width);
      mark(row + 32, bit, ay, by, r * scale, height);
      project(this.box, scene, b[i], b[i + 1], b[i + 2], b[i + 4], b[i + 5], b[i + 6], b[i + 3]);
      const dx = this.box.low <= FLOOR + CONTACT ? pad : 0;
      const dy = dx * scale;
      left = Math.min(left, this.box.left - dx); top = Math.min(top, this.box.top - dy);
      right = Math.max(right, this.box.right + dx); bottom = Math.max(bottom, this.box.bottom + dy);
      // Separation in height leaves less reach along the hearth.
      const y0 = this.box.top - rise, y1 = this.box.bottom + rise;
      for (let j = 0; j < logs.length; j++) {
        const box = this.boxes[j];
        if (box.top >= y1 || box.bottom <= y0) continue;
        const dy = Math.max(0, box.low - this.box.high, this.box.low - box.high);
        if (dy >= reach) continue;
        const radius = dy ? Math.sqrt(reach * reach - dy * dy) / scene.pitch : margin;
        const x0 = this.box.left - radius, x1 = this.box.right + radius;
        if (box.left >= x1 || box.right <= x0) continue;
        left = Math.min(left, Math.max(box.left, x0)); right = Math.max(right, Math.min(box.right, x1));
        top = Math.min(top, Math.max(box.top, y0)); bottom = Math.max(bottom, Math.min(box.bottom, y1));
      }
    }
    this.d.queue.writeBuffer(this.feet, 0, this.low, 0, words);
    left = Math.max(0, Math.floor(left)); top = Math.max(0, Math.floor(top));
    right = Math.min(width, Math.ceil(right)); bottom = Math.min(height, Math.ceil(bottom));
    if (right <= left || bottom <= top) return;
    // Keep the subpixel origin fixed when a log crosses a tile boundary.
    for (let y = Math.floor(top / tile_h) * tile_h; y < bottom; y += tile_h) {
      for (let x = Math.floor(left / tile_w) * tile_w; x < right; x += tile_w) {
        const origin = y * 65536 + x;
        const x0 = Math.max(x, left), y0 = Math.max(y, top);
        const w = Math.min(x + tile_w, right) - x0, h = Math.min(y + tile_h, bottom) - y0;
        this.depthPass.timestampWrites = time?.('wood-depth');
        const pass = encoder.beginRenderPass(this.depthPass);
        pass.setScissorRect(2 * (x0 - x), 2 * (y0 - y), 2 * w, 2 * h);
        pass.setPipeline(this.project);
        pass.setBindGroup(0, this.mesh);
        pass.setVertexBuffer(0, this.vertices);
        pass.setIndexBuffer(this.indices, 'uint16');
        for (let i = 0; i < logs.length; i++) {
          const box = this.boxes[i];
          if (box.left < x0 + w && box.right > x0 && box.top < y0 + h && box.bottom > y0) {
            pass.drawIndexed(this.indices.size / 2, 1, 0, i * count, origin);
          }
        }
        pass.end();
        this.colorPass.timestampWrites = time?.(b[0] ? 'wood' : 'surfaces');
        const color = encoder.beginRenderPass(this.colorPass);
        color.setPipeline(this.shade);
        color.setBindGroup(0, material);
        color.setScissorRect(x0, y0, w, h);
        color.draw(3, 1, 0, origin);
        color.end();
      }
    }
    this.box.left = left;
    this.box.top = top;
    this.box.right = right;
    this.box.bottom = bottom;
    return this.box;
  }
}
