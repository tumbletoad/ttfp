// The volume of the 3D solver: a grid of cubic cells over the firebox, x along the bed
// from the left edge of the front view, y up from the floor, z toward the viewer from
// the back wall. Velocity and the gas live at cell centers in textures, so the trace
// and the samples are the GPU's own trilinear filtering. One uniform per level of the
// multigrid; level 0 is the grid itself.

struct Vol {
  nx: u32, ny: u32, nz: u32, cells: u32,
  h: f32, x0: f32, z0: f32, dt: f32,
  h2: f32, nx2: u32, ny2: u32, rate: f32,
  throat0: u32, throat1: u32, inflow: f32, layer: f32,
  conf: f32, swell: u32, parts: u32, sums: u32,
  groups: u32, scale: u32, flags: u32, stop: u32,
  level: u32, lnx: u32, lny: u32, lnz: u32,
  q: u32, b: u32, w: u32, sweeps: u32,
  cnx: u32, cny: u32, cnz: u32, cq: u32,
  cb: u32, cw: u32, absorb: f32, march: f32,
  entrain: f32, exposed: f32, exit: f32, low: f32,
  sides: f32, _d: f32, _e: f32, _f: f32,
}

@group(1) @binding(0) var<uniform> V3: Vol;
@group(1) @binding(1) var<storage, read_write> B: array<f32>;

const VOL_SLANT: f32 = 0.25;
const VOL_DEPTH: f32 = 0.25;

fn vol_dims() -> vec3f { return vec3f(f32(V3.nx), f32(V3.ny), f32(V3.nz)); }

// A point in meters as texture coordinates of the volume.
fn vol_uvw(p: vec3f) -> vec3f {
  return vec3f((p.x - V3.x0) / V3.h, p.y / V3.h, (p.z - V3.z0) / V3.h) / vol_dims();
}

fn vol_center(c: vec3u) -> vec3f {
  return vec3f(V3.x0 + (f32(c.x) + 0.5) * V3.h, (f32(c.y) + 0.5) * V3.h, V3.z0 + (f32(c.z) + 0.5) * V3.h);
}
