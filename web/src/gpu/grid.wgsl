struct Grid {
  nx: u32, ny: u32, h: f32, eddy_top: u32,
  light: u32, emb: u32, psi: u32, scalars: u32,
  colsum: u32, gust: u32, bank: u32,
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
  // How squarely the tool meets wood or coals.
  contact: f32,
  // Where a breath lands along the bed, meters, and how hard it blows.
  breath: vec2f,
  // Half the width of the picture, meters.
  half: f32,
  // The tool that sends in this step, where to, and which press it belongs to. `tool` and `aim` are what lands.
  sent: u32, hand: vec2f,
  spurt: u32,
  // How many of the flares burn.
  burning: u32,
  // Accumulate spark bursts for sound. 2 starts a fresh interval.
  listen: u32,
  // One bit per gust. A big cracker moves more air without adding more heat.
  big_gusts: u32,
  // Where runoff boils in the picture, and how much. Where a drop lets go there, the steps it falls and what it is.
  hiss: vec4f,
  drip: vec4f,
  // Fuel that burns on wood or coals: where in the hearth, and how hard.
  flares: array<vec4f, 6>,
  // Blasts of the fireworks: where in the hearth, and how hard. The first is empty when there are none.
  gusts: array<vec4f, 4>,
}

@group(0) @binding(0) var<uniform> G: Grid;
@group(0) @binding(1) var<storage, read_write> F: array<f32>;
@group(0) @binding(2) var<uniform> S: Step;

const DT: f32 = 1.0 / 60.0;
const AMBIENT: f32 = 300.0;
const WATER: u32 = 1u;
const FEED: u32 = 2u;
const TORCH: u32 = 3u;

// The same seed pairs drive the vents, eddies and gusts at both resolutions.
fn key(n: u32) -> vec2u {
  let v = S.keys[n / 2u];
  return select(v.xy, v.zw, n % 2u != 0u);
}
