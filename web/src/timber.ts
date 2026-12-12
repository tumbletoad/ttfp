import { cameraWgsl, SLANT } from './camera';
import noise from './gpu/noise.wgsl';
import scene from './gpu/scene.wgsl';
import surfaces from './gpu/surfaces.wgsl';
import { compile } from './pipelines';
import type { Scene } from './scene';

const angles = 96;
const cap = 20;
const body = 120;
const count = angles * (2 * cap + body + 1);
const tile_w = 1024;
const tile_h = 512;
export const SURFACE_FORMATS: GPUTextureFormat[] = ['rgba8unorm-srgb', 'rgba8unorm', 'rgba16float'];

type Timer = (name: string) => GPUComputePassTimestampWrites | undefined;

/** Fit the log sections and resolve the four hearth samples at each pixel. */
export class Timber {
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

  private constructor(
    private readonly d: GPUDevice,
    private readonly fit: GPUComputePipeline,
    private readonly project: GPURenderPipeline,
    private readonly shade: GPURenderPipeline,
    private readonly indices: GPUBuffer,
  ) {}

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

  draw(scene: Scene, packed: GPUBuffer, surfaces: GPUTexture[], time?: Timer): void {
    const d = this.d;
    const encoder = d.createCommandEncoder();
    const scn = { binding: 0, resource: { buffer: packed } };
    const vertices = d.createBuffer({ size: count * 16 * Math.max(1, scene.logs.length), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.VERTEX });
    if (scene.logs.length) {
      const fit = encoder.beginComputePass({ timestampWrites: time?.('fit') });
      fit.setPipeline(this.fit);
      fit.setBindGroup(0, d.createBindGroup({
        layout: this.fit.getBindGroupLayout(0), entries: [scn, { binding: 1, resource: { buffer: vertices } }],
      }));
      fit.dispatchWorkgroups(Math.ceil(count / 64), scene.logs.length);
      fit.end();
    }

    // Only IDs and depth need four samples. Reuse one tile even at native 4K.
    const tile = (format: GPUTextureFormat) => d.createTexture({
      size: [tile_w * 2, tile_h * 2], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const ids = tile('r8uint'), depth = tile('depth16unorm');
    const idView = ids.createView(), depthView = depth.createView();
    const mesh = d.createBindGroup({ layout: this.project.getBindGroupLayout(0), entries: [scn] });
    const shade = d.createBindGroup({
      layout: this.shade.getBindGroupLayout(0),
      entries: [scn, { binding: 2, resource: idView }, { binding: 3, resource: depthView }],
    });
    const colors = surfaces.map(t => ({ view: t.createView(), loadOp: 'load' as const, storeOp: 'store' as const }));
    const { width, height, pitch } = scene;
    const boxes = scene.logs.map(l => {
      const r = 1.09 * Math.max(l.ra, l.rb) * Math.max(...l.girth);
      const a = l.a[1] - SLANT * l.a[2], b = l.b[1] - SLANT * l.b[2];
      const ry = r * Math.hypot(1, SLANT);
      return {
        left: width / 2 + (Math.min(l.a[0], l.b[0]) - r) / pitch,
        right: width / 2 + (Math.max(l.a[0], l.b[0]) + r) / pitch,
        top: height - (Math.max(a, b) + ry) / pitch,
        bottom: height - (Math.min(a, b) - ry) / pitch,
      };
    });
    for (let y = 0; y < height; y += tile_h) {
      for (let x = 0; x < width; x += tile_w) {
        const origin = y * 65536 + x;
        const pass = encoder.beginRenderPass({
          colorAttachments: [{ view: idView, loadOp: 'clear', storeOp: 'store' }],
          depthStencilAttachment: { view: depthView, depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'store' },
          timestampWrites: time?.('wood-depth'),
        });
        pass.setPipeline(this.project);
        pass.setBindGroup(0, mesh);
        pass.setVertexBuffer(0, vertices);
        pass.setIndexBuffer(this.indices, 'uint16');
        boxes.forEach((b, i) => {
          if (b.left < x + tile_w && b.right > x && b.top < y + tile_h && b.bottom > y) {
            pass.drawIndexed(this.indices.size / 2, 1, 0, i * count, origin);
          }
        });
        pass.end();
        const color = encoder.beginRenderPass({ colorAttachments: colors, timestampWrites: time?.('surfaces') });
        color.setPipeline(this.shade);
        color.setBindGroup(0, shade);
        color.setScissorRect(x, y, Math.min(tile_w, width - x), Math.min(tile_h, height - y));
        color.draw(3, 1, 0, origin);
        color.end();
      }
    }
    d.queue.submit([encoder.finish()]);
    ids.destroy();
    depth.destroy();
    vertices.destroy();
  }
}
