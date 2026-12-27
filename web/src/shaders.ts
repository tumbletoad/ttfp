/** Source order for both the page and the shader checker. */
export const modules = {
  plume: ['camera', 'noise', 'grid', 'jet', 'plume'],
  voxel: ['camera', 'noise', 'scene', 'voxel'],
  fire: ['noise', 'grid', 'fire'],
  sparks: ['noise', 'grid', 'sparks'],
  spray: ['noise', 'grid', 'jet', 'spray'],
  emit: ['camera', 'noise', 'view', 'light', 'emit'],
  pyramid: ['pyramid'],
  frame: ['view', 'frame'],
  composite: ['camera', 'noise', 'view', 'light', 'material', 'composite', 'heat-map'],
  shower: ['camera', 'noise', 'grid', 'mote', 'shower'],
  show: ['camera', 'noise', 'view', 'light', 'material', 'composite', 'mote', 'show', 'pieces'],
  stream: ['noise', 'view', 'light', 'jet', 'stream'],
  surfaces: ['camera', 'noise', 'scene', 'material', 'carry', 'surfaces'],
  tone: ['tone'],
} as const;

export type Shader = keyof typeof modules;
