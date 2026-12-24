struct View {
  w: u32, h: u32, nx: u32, ny: u32,
  pitch: f32, cell: f32, alpha: f32, tick: u32,
  reach: f32, therm_rate: f32, gust: u32, dt: f32,
  light: u32, emb: u32, near_texel: f32, near_du: f32,
  near_dv: f32, preview: vec2u,
  front: vec3f, layer_height: f32,
  tint: vec3f, layer_depth: f32,
  // Where a torch meets wood or coals in this step, and whether one does.
  touch: vec3f,
  // Whether any wood holds water or fuel or glows from a torch.
  film: u32,
}

@group(0) @binding(0) var<uniform> V: View;

// The projected bed, from its scattered front edge to the back, fits
// in a quarter of the grid starting just above the bottom of the picture.
fn ash_row() -> u32 { return V.ny / 32u; }
