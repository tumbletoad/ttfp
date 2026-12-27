import { Fire, type SavedFire } from '../src/fire';
import { defaults } from '../src/life';
import { Renderer } from '../src/render';
import { seedOf } from '../src/rng';
import type { Opening, Scene } from '../src/scene';
import type { Passes } from '../src/timing';
import type { Kernels } from '../src/volume';

// Exercise the real Fire clock, picking, ledger and step packing. Stop at GPU dispatch.
export function hearth(seed = 17, w = 1440, h = 900, start?: SavedFire | Opening) {
  Object.assign(globalThis, { GPUBuffer: Object, GPUTexture: Object, GPUBufferUsage: {}, GPUTextureUsage: {} });
  const noop = () => {};
  const pass = { end: noop };
  const device = {
    limits: { maxStorageBufferBindingSize: 1 << 27, maxBufferSize: 1 << 27, maxTextureDimension3D: 2048 },
    createBuffer: ({ size }: { size: number }) => ({ size, getMappedRange: () => new ArrayBuffer(size), unmap: noop, destroy: noop }),
    createTexture: ({ size }: { size: number[] }) => ({ width: size[0], height: size[1], depthOrArrayLayers: size[2], destroy: noop }),
    createCommandEncoder: () => ({ beginComputePass: () => pass, finish: noop }),
    createBindGroup: noop,
    queue: { writeBuffer: noop, submit: noop },
  };
  const kernels = { device, pipes: {}, bind: () => noop } as unknown as Kernels;
  const renderer = {
    w, h, setGrid: noop, move: noop, project: noop, bindFrame: noop, show: { step: noop, clear: noop },
    device, surfaces: [], pipes: { remnant: { getBindGroupLayout: noop } }, timber: { heat: { left: noop } },
    setScene(_scene: Scene, poses: unknown) { Object.assign(this, { poses }); },
    ticks: 0, fades: [], fade: Renderer.prototype.fade, disturb: Renderer.prototype.disturb,
    spent: Renderer.prototype.spent, spentAt: Renderer.prototype['spentAt'], landed: Renderer.prototype.landed, drop: Renderer.prototype['drop'], alpha: 0,
  } as unknown as Renderer;
  const passes = { compute: () => pass, stage: () => pass } as unknown as Passes;
  return new Fire(kernels, renderer, passes, seedOf(seed), 128, defaults(), start);
}
