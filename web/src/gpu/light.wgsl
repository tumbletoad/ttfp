// Light at the resolution of the simulation, as src/fire/render.rs: what the hot gas
// gives off and how much of the hearth it hides, the fire light that reaches the
// hearth, and the blend between two steps for displays faster than the solver.

struct View {
  w: u32, h: u32, nx: u32, ny: u32,
  pitch: f32, cell: f32, alpha: f32, fading: f32,
  mu: u32, reach: f32, mv: u32, therm_rate: f32,
  gust: u32, heat: u32, soot: u32, rel: u32,
  burn: u32, air: u32, scalars: u32, near_texel: f32,
  near_du: f32, near_dv: f32, spark_light: f32, glow_sigma: f32,
  front: vec4f,
  tint: vec4f,
  // x is 1 where the flames are the 3D solver's march, which stops at the hearth itself.
  mode: vec4u,
}

@group(0) @binding(0) var<uniform> V: View;

const AMBIENT: f32 = 300.0;
const MAX_TEMP: f32 = 2600.0;
const SOOT_LEN: f32 = 2048.0;
const OPACITY: f32 = 20.0;
const FRONT_LIGHT: f32 = 0.0012;
const ROOT_RELEASE: f32 = 30.0;
const LUMA: vec3f = vec3f(0.2126, 0.7152, 0.0722);

fn soot_color(table: ptr<storage, array<vec4f>, read>, kelvin: f32) -> vec3f {
  let t = clamp(kelvin * (SOOT_LEN - 1.0) / MAX_TEMP, 0.0, SOOT_LEN - 1.001);
  let i = u32(t);
  return mix((*table)[i].rgb, (*table)[i + 1u].rgb, t - f32(i));
}
