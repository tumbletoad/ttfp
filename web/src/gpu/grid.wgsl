struct Grid {
  nx: u32, ny: u32, h: f32, eddy_top: u32,
  heat: u32, burn: u32, light: u32, emb: u32,
  air: u32, mu: u32, mv: u32, psi: u32,
  scalars: u32, colsum: u32, gust: u32, bank: u32,
}

struct Step {
  wind0: f32, wind1: f32, chimney: f32, eddy_amp: f32,
  eddy_left: f32, eddy_step: f32, eddy_ti: i32, eddy_tf: f32,
  eddy_reach: f32, release: f32, reach: f32, drift: f32,
  flow: f32, slices: u32, sparks: f32, tool: u32,
  patch_ti: i32, patch_tf: f32, vent_ti: i32, vent_tf: f32,
  puff_ti: i32, puff_tf: f32, gust0_i: i32, gust0_f: f32,
  gust1_i: i32, gust1_f: f32, gust2_i: i32, gust2_f: f32,
  wander: f32, gust_amp: f32, aim: vec2f,
  keys: array<vec4u, 3>,
  stroke: vec4f,
  steam: f32,
  // Where a breath lands along the bed, meters, and how hard it blows.
  breath: vec2f,
  // The way hot gas rises in the picture, a unit vector.
  up: vec2f,
  // Something small that burns in front, where it is in the picture, meters. Zero for none.
  flare: vec2f,
  // How far its flame reaches, meters, and how hard it burns.
  blaze: vec2f,
}

@group(0) @binding(0) var<uniform> G: Grid;
@group(0) @binding(1) var<storage, read_write> F: array<f32>;
@group(0) @binding(2) var<uniform> S: Step;

const DT: f32 = 1.0 / 60.0;
const AMBIENT: f32 = 300.0;
const WATER: u32 = 1u;
const FEED: u32 = 2u;
const TORCH: u32 = 3u;
const COPPER: u32 = 5u;

// The same seed pairs drive the vents, eddies and gusts at both resolutions.
fn key(n: u32) -> vec2u {
  let v = S.keys[n / 2u];
  return select(v.xy, v.zw, n % 2u != 0u);
}

// Bilinear lookup of a field of `w` by `h` points at (gx, gy) in point units, as
// `Taps` in sim.rs: beyond the sides and the top every field is 0, below the floor it
// keeps its value there.
fn taps(base: u32, gx: f32, gy: f32, w: u32, h: u32) -> f32 {
  if (gx >= 0.0 && gy >= 0.0 && gx < f32(w - 1u) && gy < f32(h - 1u)) {
    let i0 = u32(gx);
    let j0 = u32(gy);
    let fx = gx - f32(i0);
    let fy = gy - f32(j0);
    let k = base + j0 * w + i0;
    return (1.0 - fx) * (1.0 - fy) * F[k] + fx * (1.0 - fy) * F[k + 1u]
      + (1.0 - fx) * fy * F[k + w] + fx * fy * F[k + w + 1u];
  }
  let cx = clamp(gx, -1.0, f32(w));
  let cy = clamp(gy, 0.0, f32(h));
  let i0 = i32(cx + 1.0) - 1;
  let j0 = i32(cy);
  let fx = cx - f32(i0);
  let fy = cy - f32(j0);
  let wx0 = (1.0 - fx) * select(0.0, 1.0, u32(i0) < w);
  let wx1 = fx * select(0.0, 1.0, u32(i0 + 1) < w);
  let wy0 = (1.0 - fy) * select(0.0, 1.0, u32(j0) < h);
  let wy1 = fy * select(0.0, 1.0, u32(j0 + 1) < h);
  let c0 = u32(clamp(i0, 0, i32(w) - 1));
  let c1 = u32(clamp(i0 + 1, 0, i32(w) - 1));
  let r0 = u32(min(j0, i32(h) - 1)) * w;
  let r1 = u32(min(j0 + 1, i32(h) - 1)) * w;
  return wx0 * wy0 * F[base + r0 + c0] + wx1 * wy0 * F[base + r0 + c1]
    + wx0 * wy1 * F[base + r1 + c0] + wx1 * wy1 * F[base + r1 + c1];
}

fn sample_c(base: u32, p: vec2f) -> f32 { return taps(base, p.x - 0.5, p.y - 0.5, G.nx, G.ny); }
