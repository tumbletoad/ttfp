// The bindings every compute kernel takes: the grid it steps, the step's inputs, and
// an optional second grid and buffer for kernels that join two of them.

struct Grid {
  nx: u32, ny: u32, batch: u32, flags: u32,
  h: f32, leak: f32, entrainment: f32, expansion: f32,
  cells: u32, uf: u32, vf: u32, pf: u32,
  heat: u32, fuel: u32, soot: u32, thin: u32,
  burn: u32, rel: u32, emb: u32, air: u32,
  puff: u32, swell: u32, s0: u32, s1: u32,
  s2: u32, s3: u32, u: u32, v: u32,
  mu: u32, mv: u32, su: u32, sv: u32,
  open_u: u32, open_v: u32, du0: u32, dv0: u32,
  du1: u32, dv1: u32, psi: u32, scalars: u32,
  diff_rate: f32, eddy_top: u32, src_gas: u32, src_heat: u32,
  was_gas: u32, was_heat: u32, solid: u32, laying: u32,
  colsum: u32, stats: u32, band: u32, visc_rate: f32,
  t0: u32, t1: u32, t2: u32, t3: u32,
  tu: u32, tv: u32, dt: f32, gust: u32,
}

// What changes from one step to the next. The sides take a still copy.
struct Step {
  wind0: f32, wind1: f32, draft_f: f32, eddy_amp: f32,
  eddy_left: f32, eddy_step: f32, eddy_ti: i32, eddy_tf: f32,
  eddy_reach: f32, release: f32, flaming: f32, reach: f32,
  handover: f32, drift: f32, vents: f32, quench: f32,
  patch_ti: i32, patch_tf: f32, vent_ti: i32, vent_tf: f32,
  puff_ti: i32, puff_tf: f32, sparks: f32, step: u32,
  slices: u32, first: i32, frame_half: f32, seed: u32,
  gust0_i: i32, gust0_f: f32, gust1_i: i32, gust1_f: f32,
  gust2_i: i32, gust2_f: f32, wander: f32, gust_amp: f32,
  keys: array<vec4u, 4>,
}

struct Level {
  nx: u32, ny: u32, stride: u32, pc: u32,
  w: u32, e: u32, s: u32, n: u32,
  diag: u32, inv: u32, q: u32, b: u32,
  scr: u32, r: u32, leak: f32, coarse: u32,
  cnx: u32, cny: u32, cstride: u32, cpc: u32,
  cq: u32, cb: u32, cw: u32, ce: u32,
  cs: u32, cn: u32, u: u32, v: u32,
  swell: u32, open_u: u32, open_v: u32, sweeps: u32,
}

@group(0) @binding(0) var<uniform> G: Grid;
@group(0) @binding(1) var<storage, read_write> F: array<f32>;
@group(0) @binding(2) var<uniform> S: Step;
@group(2) @binding(0) var<uniform> G2: Grid;
@group(2) @binding(1) var<storage, read_write> F2: array<f32>;
@group(2) @binding(2) var<storage, read_write> X: array<f32>;

const DT: f32 = 1.0 / 60.0;
const AMBIENT: f32 = 300.0;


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

fn sample_u(base: u32, p: vec2f) -> f32 { return taps(base, p.x, p.y - 0.5, G.nx + 1u, G.ny); }
fn sample_v(base: u32, p: vec2f) -> f32 { return taps(base, p.x - 0.5, p.y, G.nx, G.ny + 1u); }
fn sample_c(base: u32, p: vec2f) -> f32 { return taps(base, p.x - 0.5, p.y - 0.5, G.nx, G.ny); }

