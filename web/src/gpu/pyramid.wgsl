// The fire light that reaches the hearth is the flames' brightness spread wide: a near
// light about as wide as a tongue of flame and a far light with a long tail. Each is a
// Gaussian, run on a level of a pyramid where it spans a few texels, and the
// composite samples it smoothly. Light beyond the edge of the grid is dark.

struct Blur { sigma: f32, horizontal: u32, w: u32, h: u32 }

@group(0) @binding(0) var<uniform> B: Blur;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var dst: texture_storage_2d<rgba16float, write>;
@group(0) @binding(3) var embers: texture_2d<f32>;
@group(0) @binding(5) var lin: sampler;

const LUMA: vec3f = vec3f(0.2126, 0.7152, 0.0722);

// The first level: the light of the flames and of the glowing embers and char, two by
// two cells to a texel.
@compute @workgroup_size(8, 8)
fn luminance(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= B.w || id.y >= B.h) { return; }
  let p = 2u * id.xy;
  var l = 0.0;
  var gas = 0.0;
  var moment = 0.0;
  var opacity = 0.0;
  for (var n = 0u; n < 4u; n++) {
    let q = p + vec2u(n & 1u, n >> 1u);
    let ray = textureLoad(src, q, 0);
    let flame = dot(ray.rgb, LUMA);
    let aux = textureLoad(embers, q, 0);
    l += flame + aux.w;
    gas += flame;
    moment += aux.z;
    opacity += ray.a;
  }
  // Filter the first moment with the flame light. Their ratio gives
  // the depth of the source even where only one bright tongue is near.
  textureStore(dst, id.xy, 0.25 * vec4f(l, gas, moment, opacity));
}

@compute @workgroup_size(8, 8)
fn halve(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= B.w || id.y >= B.h) { return; }
  let p = 2u * id.xy;
  let s = textureLoad(src, p, 0) + textureLoad(src, p + vec2u(1u, 0u), 0)
    + textureLoad(src, p + vec2u(0u, 1u), 0) + textureLoad(src, p + vec2u(1u, 1u), 0);
  textureStore(dst, id.xy, 0.25 * s);
}

// Bloom alone can skip the half-size image. Sample the center of each 2x2
// box in source pixels, so an odd last row or column stays outside the box.
@compute @workgroup_size(8, 8)
fn downsample(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= B.w || id.y >= B.h) { return; }
  let size = textureDimensions(src);
  let inv = 1.0 / vec2f(size);
  if (all(size >= 4u * vec2u(B.w, B.h))) {
    let p = vec2f(4u * id.xy);
    let sum = textureSampleLevel(src, lin, (p + vec2f(1, 1)) * inv, 0.0)
      + textureSampleLevel(src, lin, (p + vec2f(3, 1)) * inv, 0.0)
      + textureSampleLevel(src, lin, (p + vec2f(1, 3)) * inv, 0.0)
      + textureSampleLevel(src, lin, (p + vec2f(3, 3)) * inv, 0.0);
    textureStore(dst, id.xy, 0.25 * sum);
  } else {
    textureStore(dst, id.xy, textureSampleLevel(src, lin, (vec2f(2u * id.xy) + 1.0) * inv, 0.0));
  }
}

// Outside the image is dark. A clamped sampler would extend the edge.
@compute @workgroup_size(8, 8)
fn blur(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= B.w || id.y >= B.h) { return; }
  let horizontal = B.horizontal == 1u;
  let pos = i32(select(id.y, id.x, horizontal));
  let end = i32(select(B.h, B.w, horizontal));
  let axis = select(vec2i(0, 1), vec2i(1, 0), horizontal);
  // The source can be a larger scratch image, with the level in its corner.
  let inv = 1.0 / vec2f(textureDimensions(src));
  let radius = i32(ceil(3.0 * B.sigma));
  let p = vec2i(id.xy);
  var sum = textureLoad(src, p, 0);
  var total = 1.0;
  // Pair adjacent taps in a linear sample. Each successive Gaussian weight
  // ratio is the previous ratio times exp(-1 / sigma²).
  var w = exp(-0.5 / (B.sigma * B.sigma));
  let decay = w * w;
  var ratio = w * decay;
  for (var d = 1; d <= radius; d += 2) {
    let next = select(0.0, w * ratio, d < radius);
    let pair = w + next;
    let offset = f32(d) + next / pair;
    for (var side = -1; side <= 1; side += 2) {
      let last = pos + side * (d + 1);
      if (last >= 0 && last < end) {
        sum += pair * textureSampleLevel(src, lin, (vec2f(p) + 0.5 + f32(side) * offset * vec2f(axis)) * inv, 0.0);
      } else if (last == -1 || last == end) {
        sum += w * textureLoad(src, p + side * d * axis, 0);
      }
    }
    total += 2.0 * pair;
    ratio *= decay;
    w = next * ratio;
    ratio *= decay;
  }
  textureStore(dst, id.xy, sum / total);
}
