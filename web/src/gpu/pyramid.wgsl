// The fire light that reaches the hearth is the flames' brightness spread wide: a near
// light about as wide as a tongue of flame and a far light with a long tail. Each is a
// Gaussian, run on a level of a pyramid where it spans a few texels, and the
// composite samples it smoothly. Light beyond the edge of the grid is dark.

struct Blur { sigma: f32, horizontal: u32, w: u32, h: u32 }

@group(0) @binding(0) var<uniform> B: Blur;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var dst: texture_storage_2d<rgba16float, write>;
@group(0) @binding(3) var embers: texture_2d<f32>;

const LUMA: vec3f = vec3f(0.2126, 0.7152, 0.0722);

// The first level: the light of the flames and of the glowing embers and char, two by
// two cells to a texel.
@compute @workgroup_size(8, 8)
fn luminance(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= B.w || id.y >= B.h) { return; }
  let p = 2u * id.xy;
  var l = 0.0;
  for (var n = 0u; n < 4u; n++) {
    let q = p + vec2u(n & 1u, n >> 1u);
    l += dot(textureLoad(src, q, 0).rgb, LUMA) + textureLoad(embers, q, 0).w;
  }
  textureStore(dst, id.xy, vec4f(0.25 * l, 0.0, 0.0, 0.0));
}

@compute @workgroup_size(8, 8)
fn halve(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= B.w || id.y >= B.h) { return; }
  let p = 2u * id.xy;
  let s = textureLoad(src, p, 0) + textureLoad(src, p + vec2u(1u, 0u), 0)
    + textureLoad(src, p + vec2u(0u, 1u), 0) + textureLoad(src, p + vec2u(1u, 1u), 0);
  textureStore(dst, id.xy, 0.25 * s);
}

@compute @workgroup_size(8, 8)
fn blur(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= B.w || id.y >= B.h) { return; }
  let r = i32(ceil(3.0 * B.sigma));
  let step = select(vec2i(0, 1), vec2i(1, 0), B.horizontal == 1u);
  let size = vec2i(i32(B.w), i32(B.h));
  var sum = vec4f(0.0);
  var total = 0.0;
  for (var d = -r; d <= r; d++) {
    let w = exp(-0.5 * f32(d * d) / (B.sigma * B.sigma));
    total += w;
    let p = vec2i(id.xy) + d * step;
    if (all(p >= vec2i(0)) && all(p < size)) {
      sum += w * textureLoad(src, p, 0);
    }
  }
  textureStore(dst, id.xy, sum / total);
}
