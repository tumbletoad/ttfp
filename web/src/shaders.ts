/** Source order for both the page and the shader checker. */
export const modules = {
  plume: ['camera', 'noise', 'grid', 'plume'],
  voxel: ['camera', 'noise', 'scene', 'voxel'],
  fire: ['noise', 'grid', 'fire'],
  sparks: ['noise', 'grid', 'sparks'],
  emit: ['camera', 'noise', 'view', 'light', 'emit'],
  pyramid: ['pyramid'],
  frame: ['view', 'frame'],
  composite: ['camera', 'view', 'light', 'material', 'composite', 'heat-map'],
  surfaces: ['camera', 'noise', 'scene', 'material', 'carry', 'surfaces'],
  tone: ['tone'],
} as const;

export type Shader = keyof typeof modules;
