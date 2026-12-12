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
