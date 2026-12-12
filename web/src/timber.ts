import { cameraWgsl, FLOOR, SLANT } from './camera';
import noise from './gpu/noise.wgsl';
import scene from './gpu/scene.wgsl';
import surfaces from './gpu/surfaces.wgsl';
import { compile } from './pipelines';
import { MAX_LOGS, type Scene } from './scene';
import { bound, type Poses } from './poses';

const angles = 96;
const cap = 20;
const body = 120;
const count = angles * (2 * cap + body + 1);
const tile_w = 1024;
const tile_h = 512;
export const SURFACE_FORMATS: GPUTextureFormat[] = ['rgba8unorm-srgb', 'rgba8unorm', 'rgba16float'];

type Box = { left: number; top: number; right: number; bottom: number };

function project(box: Box, scene: Scene, ax: number, ay: number, az: number, bx: number, by: number, bz: number, r: number): void {
  const { width, height, pitch } = scene;
  const a = ay - SLANT * az, b = by - SLANT * bz;
  const ry = r * Math.hypot(1, SLANT);
  box.left = width / 2 + (Math.min(ax, bx) - r) / pitch;
  box.right = width / 2 + (Math.max(ax, bx) + r) / pitch;
  box.top = height - (Math.max(a, b) + ry) / pitch;
  box.bottom = height - (Math.min(a, b) - ry) / pitch;
}

type Timer = (name: string) => GPUComputePassTimestampWrites | undefined;

/** Fit the log sections and resolve the four hearth samples at each pixel. */
export class Timber {
  private readonly idView: GPUTextureView;
  private readonly depthView: GPUTextureView;
  private readonly depthPass: GPURenderPassDescriptor;
  private colorPass!: GPURenderPassDescriptor;
  private vertices!: GPUBuffer;
  private mesh!: GPUBindGroup;
  private material!: GPUBindGroup;
  private readonly boxes: Box[] = [];
  private readonly box: Box = { left: 0, top: 0, right: 0, bottom: 0 };

  static async create(d: GPUDevice): Promise<Timber> {
    const module = d.createShaderModule({ code: cameraWgsl + noise + scene + surfaces });
    const pipes = compile(d, {
      shade: {
        layout: 'auto',
        vertex: { module, entryPoint: 'full' },
        fragment: { module, entryPoint: 'surfaces', targets: SURFACE_FORMATS.map(format => ({ format })) },
      },
      fit: { layout: 'auto', compute: { module, entryPoint: 'fit', constants: { angles, cap, body } } },
      project: {
        layout: 'auto',
        vertex: {
          module, entryPoint: 'project', constants: { tile_w, tile_h },
          buffers: [{ arrayStride: 16, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }] }],
        },
        fragment: { module, entryPoint: 'identify', targets: [{ format: 'r8uint' }] },
        depthStencil: { format: 'depth16unorm', depthWriteEnabled: true, depthCompare: 'greater' },
      },
    });
    const [p, indices] = await Promise.all([pipes, Promise.resolve().then(() => Timber.indices(d))]);
    return new Timber(d, p.fit, p.project, p.shade, indices);
  }

  private static indices(d: GPUDevice): GPUBuffer {
    const buffer = d.createBuffer({ size: (count - angles) * 12, usage: GPUBufferUsage.INDEX, mappedAtCreation: true });
    const indices = new Uint16Array(buffer.getMappedRange());
    for (let i = 0; i < count - angles; i++) {
      const j = (i + 1) % angles === 0 ? i + 1 - angles : i + 1;
      indices.set([i, j, i + angles, j, j + angles, i + angles], i * 6);
    }
    buffer.unmap();
    return buffer;
  }

  private constructor(
    private readonly d: GPUDevice,
    private readonly fit: GPUComputePipeline,
    private readonly project: GPURenderPipeline,
    private readonly shade: GPURenderPipeline,
    private readonly indices: GPUBuffer,
  ) {
    const tile = (format: GPUTextureFormat) => d.createTexture({
      size: [tile_w * 2, tile_h * 2], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    }).createView();
    this.idView = tile('r8uint');
    this.depthView = tile('depth16unorm');
    this.depthPass = {
      colorAttachments: [{ view: this.idView, loadOp: 'clear', storeOp: 'store' }],
      depthStencilAttachment: { view: this.depthView, depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'store' },
    };
  }

  layout(scene: Scene, poses: Poses, surfaces: GPUTexture[], time?: Timer): void {
    const d = this.d;
    const scn = { binding: 0, resource: { buffer: poses.scene } };
    const transform = { binding: 9, resource: { buffer: poses.transforms } };
    this.mesh = d.createBindGroup({ layout: this.project.getBindGroupLayout(0), entries: [scn, transform] });
    this.material = d.createBindGroup({
      layout: this.shade.getBindGroupLayout(0),
      entries: [scn, transform, { binding: 2, resource: this.idView }, { binding: 3, resource: this.depthView },
        { binding: 7, resource: { buffer: poses.sweep } }],
    });
    this.colorPass = {
      colorAttachments: surfaces.map(t => ({ view: t.createView(), loadOp: 'load' as const, storeOp: 'store' as const })),
    };
    const encoder = d.createCommandEncoder();
    this.draw(encoder, scene, poses, time);
    d.queue.submit([encoder.finish()]);
  }

  draw(encoder: GPUCommandEncoder, scene: Scene, poses: Poses, time?: Timer): void {
    const logs = poses.logs;
    const grow = !this.vertices || this.vertices.size < 16 * count * logs.length;
    if (grow) {
      // Grow by four pieces at a time so arrivals and splits share the reserve.
      const size = 16 * count * Math.min(MAX_LOGS, logs.length + 4);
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

    const { width, height } = scene;
    let left = 0, top = 0, right = width, bottom = height;
    const b = poses.bounds;
    if (b[1]) {
      left = width; top = height; right = bottom = 0;
      for (let i = 4; i < 4 + 8 * b[1]; i += 8) {
        project(this.box, scene, b[i], b[i + 1], b[i + 2], b[i + 4], b[i + 5], b[i + 6], b[i + 3]);
        left = Math.min(left, Math.floor(this.box.left));
        top = Math.min(top, Math.floor(this.box.top));
        right = Math.max(right, Math.ceil(this.box.right));
        bottom = Math.max(bottom, Math.ceil(this.box.bottom));
      }
    }
    const x0 = left, y0 = top, x1 = right, y1 = bottom;
    for (let i = 0; i < logs.length; i++) {
      const l = logs[i];
      const box = this.boxes[i] ??= { left: 0, top: 0, right: 0, bottom: 0 };
      const r = bound(l);
      project(box, scene, ...l.a, ...l.b, r);
      if (!b[1]) continue;
      // The floor bounds the distance at which a neighbour can change this log's exposure.
      const reach = 1 + Math.max(0, Math.max(l.a[1], l.b[1]) + r - FLOOR) / scene.pitch;
      const rise = reach * Math.hypot(1, SLANT);
      if (box.left >= x1 + reach || box.right <= x0 - reach || box.top >= y1 + rise || box.bottom <= y0 - rise) continue;
      left = Math.min(left, Math.max(box.left, x0 - reach));
      right = Math.max(right, Math.min(box.right, x1 + reach));
      top = Math.min(top, Math.max(box.top, y0 - rise));
      bottom = Math.max(bottom, Math.min(box.bottom, y1 + rise));
    }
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
        color.setBindGroup(0, this.material);
        color.setScissorRect(x0, y0, w, h);
        color.draw(3, 1, 0, origin);
        color.end();
      }
    }
  }
}
