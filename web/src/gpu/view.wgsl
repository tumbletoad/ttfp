struct View {
  w: u32, h: u32, nx: u32, ny: u32,
  pitch: f32, cell: f32, alpha: f32, tick: u32,
  mu: u32, reach: f32, mv: u32, therm_rate: f32,
  gust: u32, heat: u32, dt: f32, light: u32,
  burn: u32, air: u32, emb: u32, near_texel: f32,
  near_du: f32, near_dv: f32, preview: vec2u,
  front: vec3f, layer_height: f32,
  tint: vec3f, layer_depth: f32,
  // Where copper salt falls, how much this step, and which copy of SALT is the newest from 1. Zero for none.
  salt: vec4f,
  held: u32, grip_light: f32, pile_light: f32, arrow_spacing: u32,
}

@group(0) @binding(0) var<uniform> V: View;

// The projected bed, from its scattered front edge to the back, fits
// in a quarter of the grid starting just above the bottom of the picture.
fn ash_row() -> u32 { return V.ny / 32u; }
