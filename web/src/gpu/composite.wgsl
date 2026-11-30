// The picture at the canvas's own pixels, in linear light: the hearth lit by the fire
// and glowing by its own heat, the flames in front of it, and the sparks in front of
// all. Then the eye's glow, and the camera's tone curve to the display.

@group(0) @binding(1) var<storage, read> SOOT: array<vec4f>;
@group(0) @binding(2) var<storage, read> THERM: array<f32>;
@group(0) @binding(3) var flame: texture_2d<f32>;
@group(0) @binding(4) var near_tex: texture_2d<f32>;
@group(0) @binding(5) var far0: texture_2d<f32>;
@group(0) @binding(6) var far1: texture_2d<f32>;
@group(0) @binding(7) var far2: texture_2d<f32>;
@group(0) @binding(8) var lin: sampler;
@group(0) @binding(9) var surf_a: texture_2d<f32>;
@group(0) @binding(10) var surf_b: texture_2d<f32>;
@group(0) @binding(11) var surf_c: texture_2d<f32>;
@group(0) @binding(12) var old_a: texture_2d<f32>;
@group(0) @binding(13) var old_b: texture_2d<f32>;
@group(0) @binding(14) var old_c: texture_2d<f32>;
@group(0) @binding(15) var<storage, read> SPARKS: array<f32>;
@group(0) @binding(16) var flame_near: texture_2d<f32>;
@group(0) @binding(17) var stops: texture_2d<f32>;
@group(0) @binding(18) var surf_depth: texture_2d<f32>;

const HAZE: f32 = 0.12;
const NEAR_LIGHT: f32 = 1.5;
const FAR_LIGHT: f32 = 1.5;
const FAR_SHARE: vec3f = vec3f(0.38, 0.33, 0.18);
const LIGHT_SPAN: f32 = 0.05;
/** Height of the middle of the bed of embers, meters: the floor sees its front face glow. */
const BED_MIDDLE: f32 = 0.075;
/** How far along the bed the coals read its heat, meters, so neighbours glow out of step. */
const COAL_SPREAD: f32 = 0.08;
/** The bed's top, how deep the strip of embers lies, meters, and how much of their heat's light its surface gives. */
const BED_TOP: f32 = 0.095;
const BED_SPAN: f32 = 0.2;
const BED_EMISSIVITY: f32 = 0.5;
/** Where along the bed the light on a surface is gathered from, meters apart. */
const ROOM_STEP: f32 = 0.05;

struct Full { @builtin(position) pos: vec4f }

@vertex
fn full(@builtin(vertex_index) i: u32) -> Full {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return Full(vec4f(p * 2.0 - 1.0, 0.0, 1.0));
}

fn cubic(t: f32) -> vec4f {
  let t2 = t * t;
  let t3 = t2 * t;
  return 0.5 * vec4f(-t3 + 2.0 * t2 - t, 3.0 * t3 - 5.0 * t2 + 2.0, -3.0 * t3 + 4.0 * t2 + t, t3 - t2);
}

// The flames between the cells: a Catmull-Rom cubic, kept between the two nearest
// cells along each axis so it neither rings nor overshoots.
fn flame_at(g: vec2f) -> vec4f {
  let a = g - 0.5;
  let base = floor(a);
  let wx = cubic(a.x - base.x);
  let wy = cubic(a.y - base.y);
  let last = vec2i(i32(V.nx) - 1, i32(V.ny) - 1);
  var rows: array<vec4f, 4>;
  for (var r = 0; r < 4; r++) {
    let y = clamp(i32(base.y) + r - 1, 0, last.y);
    let c0 = textureLoad(flame, vec2i(clamp(i32(base.x) - 1, 0, last.x), y), 0);
    let c1 = textureLoad(flame, vec2i(clamp(i32(base.x), 0, last.x), y), 0);
    let c2 = textureLoad(flame, vec2i(clamp(i32(base.x) + 1, 0, last.x), y), 0);
    let c3 = textureLoad(flame, vec2i(clamp(i32(base.x) + 2, 0, last.x), y), 0);
    let v = wx.x * c0 + wx.y * c1 + wx.z * c2 + wx.w * c3;
    rows[r] = clamp(v, min(c1, c2), max(c1, c2));
  }
  let v = wy.x * rows[0] + wy.y * rows[1] + wy.z * rows[2] + wy.w * rows[3];
  return clamp(v, min(rows[1], rows[2]), max(rows[1], rows[2]));
}

// The 3D solver's flames between the cells. Where the depth at which its rays met the
// hearth jumps among the four cells around the pixel, at a log's outline, each cell gives
// the light that ends nearest this pixel's own surface, weighed by how near, so the
// outline follows the hearth's pixels rather than the cells. Depths closer than
// `SAME_SURFACE` count as one surface: a log's top, seen at a slant, changes its depth
// by a centimeter a cell, and finer weights drew the cells on it.
const DEPTH_JUMP: f32 = 0.03;
const SAME_SURFACE: f32 = 0.02;

fn flame_deep(g: vec2f, px: vec2i) -> vec4f {
  let a = g - 0.5;
  let base = vec2i(floor(a));
  let f = a - floor(a);
  let last = vec2i(i32(V.nx) - 1, i32(V.ny) - 1);
  var st: array<vec4f, 4>;
  var cell: array<vec2i, 4>;
  var nearest = -1e9;
  var farthest = 1e9;
  for (var k = 0; k < 4; k++) {
    cell[k] = clamp(base + vec2i(k & 1, k >> 1), vec2i(0), last);
    st[k] = textureLoad(stops, cell[k], 0);
    nearest = max(nearest, st[k].x);
    farthest = min(farthest, st[k].y);
  }
  if (nearest - farthest < DEPTH_JUMP) { return flame_at(g); }
  let z = textureLoad(surf_depth, px, 0).r;
  var sum = vec4f(0.0);
  var total = 0.0;
  for (var k = 0; k < 4; k++) {
    let wx = select(1.0 - f.x, f.x, (k & 1) == 1);
    let wy = select(1.0 - f.y, f.y, (k >> 1) == 1);
    let dn = abs(z - st[k].x);
    let df = abs(z - st[k].y);
    let l = select(textureLoad(flame, cell[k], 0), textureLoad(flame_near, cell[k], 0), dn < df);
    let w = wx * wy * min(SAME_SURFACE / max(min(dn, df), 1e-4), 1.0);
    sum += w * l;
    total += w;
  }
  return sum / total;
}

struct Surf { albedo: vec3f, normal: vec3f, front: f32, ember_light: f32, near: f32, far: f32, glow: f32, heat: f32, gas: f32 }

fn decode(a: vec4f, b: vec4f, c: vec4f) -> Surf {
  let n = b.xy * 2.0 - 1.0;
  return Surf(a.rgb, vec3f(n, sqrt(max(1.0 - dot(n, n), 0.0))), b.z, b.w, c.x, c.y, c.z, c.w, a.a);
}

fn surface_at(p: vec2i) -> Surf {
  let now = decode(textureLoad(surf_a, p, 0), textureLoad(surf_b, p, 0), textureLoad(surf_c, p, 0));
  if (V.fading >= 1.0) { return now; }
  let was = decode(textureLoad(old_a, p, 0), textureLoad(old_b, p, 0), textureLoad(old_c, p, 0));
  let t = V.fading;
  return Surf(mix(was.albedo, now.albedo, t), mix(was.normal, now.normal, t), mix(was.front, now.front, t),
    mix(was.ember_light, now.ember_light, t), mix(was.near, now.near, t), mix(was.far, now.far, t),
    mix(was.glow, now.glow, t), mix(was.heat, now.heat, t), mix(was.gas, now.gas, t));
}

// The surface's heat between the cells, see `thermal` in emit.wgsl.
fn therm_at(g: vec2f) -> f32 {
  let a = clamp(g - 0.5, vec2f(0.0), vec2f(f32(V.nx) - 1.001, f32(V.ny) - 1.001));
  let i = u32(a.x);
  let j = u32(a.y);
  let f = a - vec2f(f32(i), f32(j));
  let k = j * V.nx + i;
  let low = mix(THERM[k], THERM[k + 1u], f.x);
  let high = mix(THERM[k + V.nx], THERM[k + V.nx + 1u], f.x);
  return mix(low, high, f.y);
}

fn light_at(t: texture_2d<f32>, uv: vec2f) -> f32 {
  return max(textureSampleLevel(t, lin, uv, 0.0).r, 0.0);
}

@fragment
fn composite(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let px = vec2i(pos.xy);
  let x = (pos.x - 0.5 * f32(V.w)) * V.pitch;
  let y = (f32(V.h) - pos.y) * V.pitch;
  let g = vec2f(x / V.cell + 0.5 * f32(V.nx), y / V.cell);
  let uv = g / vec2f(f32(V.nx), f32(V.ny));
  let s = surface_at(px);

  let i_near = light_at(near_tex, uv);
  let i_far = FAR_SHARE.x * light_at(far0, uv) + FAR_SHARE.y * light_at(far1, uv) + FAR_SHARE.z * light_at(far2, uv);
  var fl: vec4f;
  if (V.mode.x == 1u) {
    fl = flame_deep(g, px);
  } else {
    fl = flame_at(g);
  }
  let gas = select(s.gas, 1.0, V.mode.x == 1u);
  let cover = gas * clamp(fl.a, 0.0, 1.0);
  var rgb = gas * (fl.rgb + HAZE * V.tint.rgb * fl.a * i_far);

  // The near light's gradient, per meter, points to where it comes from.
  let gx = (light_at(near_tex, uv + vec2f(V.near_du, 0.0)) - light_at(near_tex, uv - vec2f(V.near_du, 0.0))) / (2.0 * V.near_texel);
  let gy = (light_at(near_tex, uv + vec2f(0.0, V.near_dv)) - light_at(near_tex, uv - vec2f(0.0, V.near_dv))) / (2.0 * V.near_texel);
  let n = s.normal;
  let span = max(length(vec2f(gx, gy)), i_near / LIGHT_SPAN) + 1e-9;
  let toward = max(n.x * gx + n.y * gy, 0.0) / span;
  let lit = s.near * NEAR_LIGHT * i_near * (s.front * n.z + toward) + s.far * FAR_LIGHT * i_far * (s.front * n.z + max(n.y, 0.0));
  var ember = vec3f(0.0);
  if (s.ember_light > 0.0) {
    ember = soot_color(&SOOT, therm_at(vec2f(g.x, BED_MIDDLE / V.cell))) * s.ember_light;
  }
  // The embers read the bed's heat, each coal a little along the bed from where it shows
  // (`bed_surface` in scene.wgsl marks them), and the wood the heat where it shows.
  var at = g;
  if (s.ember_light < 0.0) {
    at = vec2f(g.x + (fract(-s.ember_light) - 0.5) * COAL_SPREAD / V.cell, BED_MIDDLE / V.cell);
  }
  var glow = vec3f(0.0);
  if (s.glow > 0.0) {
    glow = soot_color(&SOOT, max(therm_at(at) + s.heat, 0.0)) * s.glow;
  }
  // The bed's own glow lights what stands over it and the wall behind: a strip of embers
  // as deep as the bed, seen from `h` above it, fills this share of the view below.
  let h = max(y - BED_TOP, 0.0);
  let seen = 0.5 * (1.0 - h / sqrt(h * h + BED_SPAN * BED_SPAN));
  let facing = clamp(0.6 - 0.6 * s.normal.y, 0.0, 1.0);
  if (facing > 0.0 && s.ember_light >= 0.0) {
    var bed = vec3f(0.0);
    for (var k = -4; k <= 4; k++) {
      let w = exp(-0.5 * f32(k * k) / 4.0) / 5.01;
      bed += w * soot_color(&SOOT, therm_at(vec2f(g.x + f32(k) * ROOM_STEP / V.cell, BED_MIDDLE / V.cell)));
    }
    ember += BED_EMISSIVITY * 2.5 * bed * seen * facing;
  }
  rgb += (1.0 - cover) * (s.albedo * (V.tint.rgb * lit + ember) + glow);
  return vec4f(rgb, 1.0);
}

// ---- Sparks: each a few segments of its path over the frame's exposure ----

const MARKS: u32 = 7u;
const SLOT: u32 = 48u;
const HEAD: u32 = 16u;
const TRAIL: f32 = 1.2;
const PART: f32 = 1.0 / 120.0;
const AFTERGLOW: f32 = 0.006;
const SPARK_GLOW: f32 = 0.08;
const SPARK_SIZE: f32 = 0.5e-3;

struct Streak {
  @builtin(position) pos: vec4f,
  @location(0) a: vec2f,
  @location(1) b: vec2f,
  @location(2) temp: vec2f,
  @location(3) angle: vec2f,
  @location(4) age: vec2f,
  @location(5) light: vec2f,
}

fn mark(s: u32, p: f32) -> vec4f {
  let m = clamp(p, 0.0, f32(MARKS - 1u));
  let i = min(u32(m), MARKS - 2u);
  let f = m - f32(i);
  let at = HEAD + s * SLOT + 16u;
  let lo = vec4f(SPARKS[at + 4u * i], SPARKS[at + 4u * i + 1u], SPARKS[at + 4u * i + 2u], SPARKS[at + 4u * i + 3u]);
  let hi = vec4f(SPARKS[at + 4u * i + 4u], SPARKS[at + 4u * i + 5u], SPARKS[at + 4u * i + 6u], SPARKS[at + 4u * i + 7u]);
  return mix(lo, hi, f);
}

fn to_pixel(p: vec2f) -> vec2f {
  return vec2f(p.x / V.pitch + 0.5 * f32(V.w), f32(V.h) - p.y / V.pitch);
}

@vertex
fn streak_vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> Streak {
  let s = ii / 2u;
  let seg = f32(ii % 2u);
  var out: Streak;
  if (SPARKS[HEAD + s * SLOT + 14u] < 0.5) {
    out.pos = vec4f(2.0, 2.0, 0.0, 1.0);
    return out;
  }
  // The trail ends a step behind the newest place, as far as the display has come
  // toward the next step, so sparks move smoothly at any frame rate.
  let head = f32(MARKS - 1u) - 2.0 * (1.0 - V.alpha);
  let p0 = head - TRAIL + seg;
  let m0 = mark(s, p0);
  let m1 = mark(s, p0 + 1.0);
  let a = to_pixel(m0.xy);
  let b = to_pixel(m1.xy);
  let size = SPARKS[HEAD + s * SLOT + 4u];
  let area = (size / SPARK_SIZE) * (size / SPARK_SIZE);
  let flicker = SPARKS[HEAD + s * SLOT + 11u];
  let reach = max(1.5, 3.0 * V.glow_sigma);
  let d = b - a;
  let len = length(d);
  let dir = select(vec2f(1.0, 0.0), d / len, len > 1e-4);
  let side = vec2f(-dir.y, dir.x);
  let corner = vec2f(f32(vi & 1u) * 2.0 - 1.0, f32((vi >> 1u) & 1u) * 2.0 - 1.0);
  let ends = select(a - dir * reach, b + dir * reach, corner.x > 0.0);
  let p = ends + side * reach * corner.y;
  out.pos = vec4f(p.x / f32(V.w) * 2.0 - 1.0, 1.0 - p.y / f32(V.h) * 2.0, 0.0, 1.0);
  out.a = a;
  out.b = b;
  out.temp = vec2f(m0.z, m1.z);
  out.angle = vec2f(m0.w, m1.w);
  out.age = vec2f(TRAIL - seg, TRAIL - seg - 1.0) * PART;
  out.light = vec2f(V.spark_light * area, flicker);
  return out;
}

@fragment
fn streak_fs(in: Streak) -> @location(0) vec4f {
  let p = in.pos.xy;
  let d = in.b - in.a;
  let len2 = dot(d, d);
  var t = 0.0;
  if (len2 > 1e-8) { t = clamp(dot(p - in.a, d) / len2, 0.0, 1.0); }
  let dist = length(p - (in.a + t * d));
  let len = sqrt(len2);
  let angle = mix(in.angle.x, in.angle.y, t);
  let flicker = in.light.y;
  let turn = 1.0 - flicker + flicker * 1.5707963 * abs(cos(angle));
  let shine = turn * exp(-mix(in.age.x, in.age.y, t) / AFTERGLOW) * in.light.x;
  let c = soot_color(&SOOT, mix(in.temp.x, in.temp.y, t)) * shine;
  let core = max(1.0 - dist, 0.0) / max(len, 1.047);
  let sg = max(V.glow_sigma, 0.7);
  let wide = 2.5066283 * sg;
  let halo = SPARK_GLOW * exp(-0.5 * dist * dist / (sg * sg)) / (wide * max(len, wide));
  return vec4f(c * (core + halo), 0.0);
}
