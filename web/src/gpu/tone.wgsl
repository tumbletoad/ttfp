// Bright light scatters in the eye: a small share spreads into a glow about a
// centimeter wide and a wider one. Then exposure, a nudge of each channel toward the
// luminance so the brightest flame runs to white as on film, a filmic curve, sRGB, and
// a fixed dither that hides banding and leaves black black.

// The picture can be larger than the window. `corner` is the part of it at the window's top left, `step` a pixel.
struct Tone { glow_near: f32, glow_wide: f32, exposure: f32, inset: f32, corner: vec2f, step: vec2f }

@group(0) @binding(0) var<uniform> T: Tone;
@group(0) @binding(1) var hdr: texture_2d<f32>;
@group(0) @binding(2) var glow_near: texture_2d<f32>;
@group(0) @binding(3) var glow_wide: texture_2d<f32>;
@group(0) @binding(4) var lin: sampler;

struct Full { @builtin(position) pos: vec4f }

@vertex
fn full(@builtin(vertex_index) i: u32) -> Full {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return Full(vec4f(p * 2.0 - 1.0, 0.0, 1.0));
}

fn filmic(x: f32) -> f32 {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

fn srgb(c: f32) -> f32 {
  if (c <= 0.0031308) { return 12.92 * c; }
  return 1.055 * pow(c, 1.0 / 2.4) - 0.055;
}

@fragment
fn tone(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let uv = T.corner + pos.xy * T.step;
  var c = textureSampleLevel(hdr, lin, uv, 0.0).rgb
    + T.glow_near * textureSampleLevel(glow_near, lin, uv, 0.0).rgb
    + T.glow_wide * textureSampleLevel(glow_wide, lin, uv, 0.0).rgb;
  c = max(c, vec3f(0.0)) * T.exposure;
  let luma = dot(c, vec3f(0.2126, 0.7152, 0.0722));
  c += T.inset * (luma - c);
  let f = floor(pos.xy);
  let dither = fract(52.982918 * fract(0.06711056 * f.x + 0.00583715 * f.y));
  let code = vec3f(srgb(filmic(c.r)), srgb(filmic(c.g)), srgb(filmic(c.b))) * 255.0;
  return vec4f(min(floor(code + dither), vec3f(255.0)) / 255.0, 1.0);
}
