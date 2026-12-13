const AMBIENT: f32 = 300.0;
const MAX_TEMP: f32 = 2600.0;
const SOOT_LEN: f32 = 2048.0;
const FRONT_LIGHT: f32 = 0.0012;
const LUMA: vec3f = vec3f(0.2126, 0.7152, 0.0722);

fn soot_color(kelvin: f32) -> vec3f {
  let t = clamp(kelvin * (SOOT_LEN - 1.0) / MAX_TEMP, 0.0, SOOT_LEN - 1.001);
  let i = u32(t);
  return mix(SOOT[i].rgb, SOOT[i + 1u].rgb, t - f32(i));
}
