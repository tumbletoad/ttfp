import { cameraWgsl as camera } from './camera';
import carry from './gpu/carry.wgsl';
import composite from './gpu/composite.wgsl';
import emit from './gpu/emit.wgsl';
import fire from './gpu/fire.wgsl';
import frame from './gpu/frame.wgsl';
import grid from './gpu/grid.wgsl';
import heatMap from './gpu/heat-map.wgsl';
import light from './gpu/light.wgsl';
import material from './gpu/material.wgsl';
import noise from './gpu/noise.wgsl';
import plume from './gpu/plume.wgsl';
import pyramid from './gpu/pyramid.wgsl';
import scene from './gpu/scene.wgsl';
import sparks from './gpu/sparks.wgsl';
import surfaces from './gpu/surfaces.wgsl';
import tone from './gpu/tone.wgsl';
import view from './gpu/view.wgsl';
import voxel from './gpu/voxel.wgsl';
import { modules, type Shader } from './shaders';

const source = {
  camera, carry, composite, emit, fire, frame, grid, 'heat-map': heatMap, light, material,
  noise, plume, pyramid, scene, sparks, surfaces, tone, view, voxel,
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
