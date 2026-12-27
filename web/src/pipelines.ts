import { cameraWgsl as camera } from './camera';
import carry from './gpu/carry.wgsl';
import composite from './gpu/composite.wgsl';
import emit from './gpu/emit.wgsl';
import fire from './gpu/fire.wgsl';
import frame from './gpu/frame.wgsl';
import grid from './gpu/grid.wgsl';
import heatMap from './gpu/heat-map.wgsl';
import jet from './gpu/jet.wgsl';
import light from './gpu/light.wgsl';
import material from './gpu/material.wgsl';
import mote from './gpu/mote.wgsl';
import noise from './gpu/noise.wgsl';
import pieces from './gpu/pieces.wgsl';
import plume from './gpu/plume.wgsl';
import pyramid from './gpu/pyramid.wgsl';
import scene from './gpu/scene.wgsl';
import show from './gpu/show.wgsl';
import shower from './gpu/shower.wgsl';
import sparks from './gpu/sparks.wgsl';
import spray from './gpu/spray.wgsl';
import stream from './gpu/stream.wgsl';
import surfaces from './gpu/surfaces.wgsl';
import tone from './gpu/tone.wgsl';
import view from './gpu/view.wgsl';
import voxel from './gpu/voxel.wgsl';
import { modules, type Shader } from './shaders';

const source = {
  camera, carry, composite, emit, fire, frame, grid, 'heat-map': heatMap, jet, light, material,
  mote, noise, pieces, plume, pyramid, scene, show, shower, sparks, spray, stream, surfaces, tone, view, voxel,
};

export function shader(device: GPUDevice, name: Shader): GPUShaderModule {
  const code = modules[name].map(part => source[part]).join('');
  return device.createShaderModule({ label: name, code });
}

type Descriptor = GPUComputePipelineDescriptor | GPURenderPipelineDescriptor;

/** Queue the whole set before waiting for any one pipeline. */
export async function compile<T extends Record<string, Descriptor>>(device: GPUDevice, descriptors: T) {
  const entries = await Promise.all(Object.entries(descriptors).map(async ([name, d]) => {
    const pipe = 'compute' in d ? await device.createComputePipelineAsync(d) : await device.createRenderPipelineAsync(d);
    return [name, pipe] as const;
  }));
  return Object.fromEntries(entries) as {
    [K in keyof T]: T[K] extends GPUComputePipelineDescriptor ? GPUComputePipeline : GPURenderPipeline;
  };
}

export type Resource = GPUBuffer | GPUBufferBinding | GPUTexture | GPUTextureView | GPUSampler;

/** The bind group `index` for `pipe`: each resource under the number of its binding. */
export function bind(
  device: GPUDevice, pipe: GPUComputePipeline | GPURenderPipeline, resources: Record<number, Resource>, index = 0,
): GPUBindGroup {
  const entries = Object.entries(resources).map(([id, r]) => ({
    binding: Number(id), resource: r instanceof GPUBuffer ? { buffer: r } : r instanceof GPUTexture ? r.createView() : r,
  }));
  return device.createBindGroup({ layout: pipe.getBindGroupLayout(index), entries });
}
