// The fire light that reaches the hearth is the flames' brightness spread wide: a near
// light about as wide as a tongue of flame and a far light with a long tail. Each is a
// Gaussian, run on a level of a pyramid where it spans a few texels, and the
// composite samples it smoothly. Light beyond the edge of the grid is dark.

struct Blur { sigma: f32, horizontal: u32, w: u32, h: u32 }

@group(0) @binding(0) var<uniform> B: Blur;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var dst: texture_storage_2d<rgba16float, write>;
@group(0) @binding(3) var embers: texture_2d<f32>;
@group(0) @binding(4) var<storage, read_write> ADAPT: array<f32>;
@group(0) @binding(5) var lin: sampler;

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

fn box(p: vec2u) -> vec4f {
  let s = textureLoad(src, p, 0) + textureLoad(src, p + vec2u(1u, 0u), 0)
    + textureLoad(src, p + vec2u(0u, 1u), 0) + textureLoad(src, p + vec2u(1u, 1u), 0);
  return 0.25 * s;
}

@compute @workgroup_size(8, 8)
fn halve(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= B.w || id.y >= B.h) { return; }
  textureStore(dst, id.xy, box(2u * id.xy));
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
  } else if (any(size < vec2u(2))) {
    textureStore(dst, id.xy, box(2u * id.xy));
  } else {
    textureStore(dst, id.xy, textureSampleLevel(src, lin, (vec2f(2u * id.xy) + 1.0) * inv, 0.0));
  }
}

fn gaussian(id: vec2u) {
  let r = i32(ceil(3.0 * B.sigma));
  let step = select(vec2i(0, 1), vec2i(1, 0), B.horizontal == 1u);
  let size = vec2i(i32(B.w), i32(B.h));
  var sum = vec4f(0.0);
  var total = 0.0;
  for (var d = -r; d <= r; d++) {
    let w = exp(-0.5 * f32(d * d) / (B.sigma * B.sigma));
    total += w;
    let p = vec2i(id) + d * step;
    if (all(p >= vec2i(0)) && all(p < size)) {
      sum += w * textureLoad(src, p, 0);
    }
  }
  textureStore(dst, id, sum / total);
}

@compute @workgroup_size(8, 8)
fn blur(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= B.w || id.y >= B.h) { return; }
  gaussian(id.xy);
}

@compute @workgroup_size(8, 8)
fn glow(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= B.w || id.y >= B.h) { return; }
  let horizontal = B.horizontal == 1u;
  let pos = select(id.y, id.x, horizontal);
  let length = select(B.h, B.w, horizontal);
  let radius = u32(ceil(3.0 * B.sigma));
  // Outside the image is dark. A clamped sampler would extend the edge.
  if (pos < radius || pos + radius >= length) {
    gaussian(id.xy);
    return;
  }
  let inv = 1.0 / vec2f(f32(B.w), f32(B.h));
  let uv = (vec2f(id.xy) + 0.5) * inv;
  let step = select(vec2f(0.0, inv.y), vec2f(inv.x, 0.0), horizontal);
  var sum = textureLoad(src, id.xy, 0);
  var total = 1.0;
  // Pair adjacent taps in a linear sample. Each successive Gaussian weight
  // ratio is the previous ratio times exp(-1 / sigma²).
  var w = exp(-0.5 / (B.sigma * B.sigma));
  let decay = w * w;
  var ratio = w * decay;
  for (var d = 1u; d <= radius; d += 2u) {
    let next = select(0.0, w * ratio, d < radius);
    let pair = w + next;
    let offset = (f32(d) + next / pair) * step;
    sum += pair * (textureSampleLevel(src, lin, uv + offset, 0.0) + textureSampleLevel(src, lin, uv - offset, 0.0));
    total += 2.0 * pair;
    ratio *= decay;
    w = next * ratio;
    ratio *= decay;
  }
  textureStore(dst, id.xy, sum / total);
}

// The eye adapts to a dark scene, slowly and only partly: when the whole picture is
// much dimmer than a burning fire, as with embers alone, the exposure climbs up to
// `MOST_ADAPT` times. The mean comes from the smallest level of the glow's pyramid,
// and `B.sigma` is how far the exposure moves toward its aim in one frame.
const BRIGHT: f32 = 0.08;
const MOST_ADAPT: f32 = 8.0;
var<workgroup> sums: array<f32, 256>;

@compute @workgroup_size(256)
fn adapt(@builtin(local_invocation_id) lid: vec3u) {
  var s = 0.0;
  for (var k = lid.x; k < B.w * B.h; k += 256u) {
    s += dot(textureLoad(src, vec2u(k % B.w, k / B.w), 0).rgb, LUMA);
  }
  sums[lid.x] = s;
  workgroupBarrier();
  for (var o = 128u; o > 0u; o >>= 1u) {
    if (lid.x < o) { sums[lid.x] += sums[lid.x + o]; }
    workgroupBarrier();
  }
  if (lid.x == 0u) {
    let mean = sums[0] / f32(B.w * B.h);
    let aim = clamp(pow(BRIGHT / max(mean, 1e-5), 0.4), 1.0, MOST_ADAPT);
    let now = select(ADAPT[0], 1.0, ADAPT[0] < 1.0);
    ADAPT[0] = now + (aim - now) * B.sigma;
  }
}
