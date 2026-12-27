// The fireworks themselves, small solids found along each pixel's ray. They stand between the
// wood and the flames, take the fire's light and char once they have burned.

struct Body {
  /** Foot and head as fireworks.ts moves them, where the fuse leaves the body and where it ends now. */
  a: vec3f, kind: f32,
  b: vec3f, lit: f32,
  root: vec3f, fuse: f32,
  tip: vec3f, spin: f32,
  /** How far it has charred, how much has crumbled, a number of its own, how hot its mouth is. */
  burnt: f32, eaten: f32, seed: f32, mouth: f32,
}
@group(0) @binding(32) var<uniform> B: array<Body, 20>;

const CRACKER: f32 = 0.0;
const STRING: f32 = 1.0;
const BLOOM: f32 = 2.0;
const FOUNTAIN: f32 = 3.0;
const ROCKET: f32 = 4.0;
const CAKE: f32 = 5.0;
const CANDLE: f32 = 6.0;
const PEACOCK: f32 = 7.0;

struct Solid {
  @builtin(position) pos: vec4f,
  @location(0) at: vec2f,
  @location(1) @interpolate(flat) i: u32,
}

@vertex
fn piece_vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) i: u32) -> Solid {
  let b = B[i];
  let q = 2.0 * vec2f(f32(vi & 1u), f32(vi >> 1u)) - 1.0;
  let along = shown(b.b) - shown(b.a);
  let long = length(along);
  let way = select(vec2f(0.0, 1.0), along / long, long > 1e-4);
  // Room for the shadow around it and for the fuse at the side of a cake.
  let room = select(0.052, 0.072, b.kind == CAKE || b.kind == PEACOCK);
  let p = shown(0.5 * (b.a + b.b)) + way * (q.y * (0.5 * long + room)) + vec2f(way.y, -way.x) * (q.x * room);
  return Solid(clip(p), p, i);
}

fn tube(p: vec3f, half: f32, r: f32, round: f32) -> f32 {
  let d = vec2f(length(p.xz) - r, abs(p.y) - half) + round;
  return min(max(d.x, d.y), 0.0) + length(max(d, vec2f(0.0))) - round;
}

fn cone(p: vec3f, low: f32, high: f32, r0: f32, r1: f32) -> f32 {
  let u = clamp((p.y - low) / (high - low), 0.0, 1.0);
  let side = (length(p.xz) - mix(r0, r1, u)) * (high - low) / length(vec2f(high - low, r0 - r1));
  return max(side, max(low - p.y, p.y - high));
}

fn rod(p: vec3f, a: vec3f, b: vec3f, r: f32) -> f32 {
  let ab = b - a;
  return length(p - a - ab * clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-9), 0.0, 1.0)) - r;
}

/** How far the ray through `at` passes from the line between two points. */
fn passes(at: vec2f, a: vec3f, b: vec3f) -> f32 {
  let level = vec2f(1.0, inverseSqrt(1.0 + SLANT * SLANT));
  let p = level * (shown(a) - at);
  let ab = level * (shown(b) - at) - p;
  return length(p + ab * clamp(-dot(p, ab) / max(dot(ab, ab), 1e-9), 0.0, 1.0));
}

/** No part of a body lies farther than this from the line between its foot and head. */
const GIRTH = array<f32, 8>(0.020, 0.025, 0.018, 0.034, 0.031, 0.059, 0.016, 0.043);

/** The frame of the nearest of a peacock's five feathers, which spread from zero. */
fn plume(c: vec3f) -> vec3f {
  let lean = 0.31 * clamp(round(atan2(c.x, max(c.y, 0.001)) / 0.31), -2.0, 2.0);
  return vec3f(c.x * cos(lean) - c.y * sin(lean), c.x * sin(lean) + c.y * cos(lean), c.z);
}

/** The body in its own frame: the foot at zero and the head up along y. */
fn body_at(p: vec3f, kind: f32) -> f32 {
  if (kind == CRACKER) {
    let y = p.y - 0.023;
    // The paper is crimped near both ends.
    let crimp = 0.0021 * exp(-pow((abs(y) - 0.0262) / 0.0022, 2.0));
    return tube(vec3f(p.x, y, p.z), 0.0335, 0.0105 - crimp, 0.0012);
  }
  if (kind == STRING) {
    // Small crackers plaited around a cord, tier on tier.
    let tier = clamp(round((p.y - 0.032) / 0.0165), -2.0, 2.0);
    let y = p.y - 0.032 - 0.0165 * tier;
    let step = 6.2831853 / 5.0;
    let turn = atan2(p.z, p.x) + tier * 0.5 * step;
    let own = turn - step * round(turn / step);
    let r = length(p.xz);
    let q = vec3f(r * cos(own) - 0.0098, y, r * sin(own));
    // Each leans out like a leaf.
    let lean = vec3f(q.x * 0.95 - q.y * 0.31, q.y * 0.95 + q.x * 0.31, q.z);
    return min(tube(lean, 0.0105, 0.0044, 0.0008), rod(p, vec3f(0.0, -0.012, 0.0), vec3f(0.0, 0.078, 0.0), 0.0016)) * 0.85;
  }
  if (kind == BLOOM) { return tube(p - vec3f(0.0, 0.012, 0.0), 0.0195, 0.0135, 0.0025); }
  if (kind == FOUNTAIN) {
    let foot = tube(p + vec3f(0.0, 0.0185, 0.0), 0.0025, 0.0245, 0.001);
    return min(cone(p, -0.018, 0.0725, 0.0205, 0.0072), foot);
  }
  if (kind == ROCKET) {
    let motor = tube(p - vec3f(0.0, 0.1, 0.0), 0.031, 0.0105, 0.001);
    let nose = cone(p, 0.131, 0.155, 0.0118, 0.0006);
    return min(min(motor, nose), rod(p, vec3f(0.0035, 0.0, -0.008), vec3f(0.0035, 0.12, -0.0105), 0.0019));
  }
  if (kind == CANDLE) {
    // A slim tube, open at the top.
    let y = p.y - 0.051;
    return max(tube(vec3f(p.x, y, p.z), 0.0615, 0.0105, 0.0008), -tube(vec3f(p.x, y - 0.0615, p.z), 0.012, 0.0068, 0.0));
  }
  if (kind == PEACOCK) {
    // Five tubes spread from a block, before a paper tail.
    let c = p + vec3f(0.0, 0.012, 0.0);
    let own = plume(c);
    let reed = max(tube(own - vec3f(0.0, 0.027, 0.0), 0.02, 0.0054, 0.0006), -tube(own - vec3f(0.0, 0.047, 0.0), 0.01, 0.0035, 0.0));
    let tail = min(length(own.xy - vec2f(0.0, 0.0525)) - 0.0095, max(own.y - 0.053, max(abs(c.x) * 0.76 - c.y * 0.65, -c.y)));
    let q = abs(c + vec3f(0.0, 0.002, 0.0)) - vec3f(0.027, 0.0085, 0.0125) + 0.0012;
    return min(min(reed, max(tail, abs(c.z + 0.0068) - 0.0009)), length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0) - 0.0012);
  }
  let q = abs(p - vec3f(0.0, 0.006, 0.0)) - vec3f(0.037, 0.036, 0.029) + 0.0015;
  let box = length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0) - 0.0015;
  // Two rows of tubes stand open in the top.
  let cell = vec3f(p.x - 0.0142 * clamp(round(p.x / 0.0142), -2.0, 2.0), p.y - 0.044, abs(p.z) - 0.0125);
  return max(box, -tube(cell, 0.014, 0.0055, 0.0));
}

fn whole(p: vec3f, b: Body, frame: mat3x3f, cs: vec2f) -> vec2f {
  var q = (p - b.a) * frame;
  q = vec3f(cs.x * q.x + cs.y * q.z, q.y, cs.x * q.z - cs.y * q.x);
  let solid = body_at(q, b.kind);
  if (b.fuse <= 0.0) { return vec2f(solid, 0.0); }
  // The cord droops a little between the body and its end.
  let mid = 0.5 * (b.root + b.tip) + vec3f(0.12, 0.22, 0.1) * length(b.tip - b.root);
  let cord = min(rod(p, b.root, mid, 0.00135), rod(p, mid, b.tip, 0.00135));
  return select(vec2f(solid, 0.0), vec2f(cord, 1.0), cord < solid);
}

fn stripes(x: f32, wide: f32) -> f32 { return smoothstep(0.0, 0.0012, abs(x) - wide); }

/** Printed paper, in linear light. */
fn paint(q: vec3f, n: vec3f, kind: f32, seed: f32) -> vec3f {
  let turn = atan2(q.z, q.x);
  let red = vec3f(0.52, 0.022, 0.018);
  let gold = vec3f(0.72, 0.42, 0.10);
  let cream = vec3f(0.70, 0.62, 0.46);
  if (kind == CRACKER) {
    if (abs(n.y) > 0.75) { return vec3f(0.30, 0.22, 0.13); }
    let y = q.y - 0.023;
    let band = 1.0 - stripes(abs(y) - 0.0215, 0.0016);
    // A gold diamond on the label.
    let mark = smoothstep(0.0012, 0.0, abs(turn * 0.0105 - 0.016) + 0.7 * abs(y) - 0.0085) - smoothstep(0.0012, 0.0, abs(turn * 0.0105 - 0.016) + 0.7 * abs(y) - 0.0055);
    return mix(red, gold, max(band, mark));
  }
  if (kind == STRING) { return mix(red, gold, smoothstep(0.35, 0.8, abs(n.y))); }
  if (kind == BLOOM) {
    if (abs(n.y) > 0.75) { return vec3f(0.28, 0.21, 0.13); }
    let swirl = 0.5 + 0.5 * sin(3.0 * turn + 260.0 * q.y);
    return mix(vec3f(0.04, 0.34, 0.22), vec3f(0.80, 0.66, 0.12), smoothstep(0.42, 0.58, swirl));
  }
  if (kind == FOUNTAIN) {
    if (q.y < -0.0155) { return vec3f(0.10, 0.055, 0.03); }
    if (n.y > 0.85) { return vec3f(0.12, 0.09, 0.07); }
    let ring = 1.0 - stripes(abs(q.y - 0.028) - 0.034, 0.0022);
    let swirl = 0.5 + 0.5 * sin(4.0 * turn + 150.0 * q.y);
    return mix(mix(vec3f(0.05, 0.10, 0.52), cream, smoothstep(0.55, 0.68, swirl)), gold, ring);
  }
  if (kind == ROCKET) {
    if (length(q.xz - vec2f(0.0035, -0.009)) < 0.0028 && q.y < 0.067) { return vec3f(0.46, 0.29, 0.13); }
    if (q.y > 0.1305) { return red; }
    if (q.y < 0.0695) { return vec3f(0.10, 0.07, 0.05); }
    let star = 1.0 - stripes(abs(q.y - 0.1) - 0.0225, 0.0022);
    return mix(mix(vec3f(0.045, 0.16, 0.50), cream, smoothstep(0.62, 0.72, 0.5 + 0.5 * sin(6.0 * turn))), gold, star);
  }
  if (kind == CANDLE) {
    if (n.y > 0.8 || length(q.xz) < 0.0085) { return vec3f(0.16, 0.11, 0.07); }
    // Cream paper with rings in the colors of its stars.
    let ring = clamp(round((q.y - 0.051) / 0.0165), -2.0, 2.0);
    let hue = array<vec3f, 5>(vec3f(0.60, 0.02, 0.03), vec3f(0.03, 0.30, 0.06), vec3f(0.62, 0.03, 0.22), vec3f(0.02, 0.26, 0.34), vec3f(0.20, 0.03, 0.40));
    let on = 1.0 - stripes(q.y - 0.051 - 0.0165 * ring, 0.0045);
    let band = 1.0 - stripes(abs(q.y - 0.051) - 0.0575, 0.0026);
    return mix(mix(cream, hue[u32(ring + 2.0)], on), gold, band);
  }
  if (kind == PEACOCK) {
    let c = q + vec3f(0.0, 0.012, 0.0);
    let own = plume(c);
    if (c.y < 0.0068) { return mix(vec3f(0.03, 0.05, 0.26), gold, 1.0 - stripes(abs(c.y + 0.002) - 0.0055, 0.0011)); }
    if (c.z > -0.0056) { return mix(select(vec3f(0.03, 0.09, 0.42), vec3f(0.05, 0.04, 0.03), own.y > 0.0462), gold, 1.0 - stripes(abs(own.y - 0.034) - 0.009, 0.0014)); }
    // An eye on every feather.
    let eye = length(own.xy - vec2f(0.0, 0.0545));
    let barbs = mix(vec3f(0.02, 0.17, 0.07), vec3f(0.07, 0.40, 0.14), smoothstep(-0.4, 0.8, sin(1900.0 * (own.y + abs(own.x)))));
    return mix(mix(mix(barbs, gold, smoothstep(0.0064, 0.0055, eye)), vec3f(0.02, 0.42, 0.46), smoothstep(0.0048, 0.0040, eye)), vec3f(0.04, 0.03, 0.42), smoothstep(0.0027, 0.0020, eye));
  }
  if (n.y > 0.7 || q.y > 0.0415) {
    // Paper over the mouths of the tubes.
    let mouth = length(vec2f(q.x - 0.0142 * clamp(round(q.x / 0.0142), -2.0, 2.0), abs(q.z) - 0.0125));
    return mix(vec3f(0.05, 0.035, 0.03), vec3f(0.62, 0.10, 0.09), smoothstep(0.0055, 0.0066, mouth));
  }
  // A burst printed on a violet night.
  let wall = select(q.x, q.z, abs(n.x) > 0.7);
  let star = vec2f(wall - 0.004, q.y - 0.013);
  let r = length(star);
  let ray = 0.5 + 0.5 * cos(12.0 * atan2(star.y, star.x));
  let burst = smoothstep(0.55, 0.95, ray * smoothstep(0.026, 0.004, r) + smoothstep(0.004, 0.002, r)) * smoothstep(0.029, 0.022, r);
  let edge = 1.0 - stripes(abs(q.y - 0.006) - 0.032, 0.0022);
  let rim = mix(vec3f(0.80, 0.10, 0.30), vec3f(0.95, 0.66, 0.16), smoothstep(0.022, 0.006, r));
  return mix(mix(vec3f(0.085, 0.018, 0.24), rim, burst), gold, edge);
}

@fragment
fn piece_fs(in: Solid) -> @location(0) vec4f {
  let b = B[in.i];
  let up = normalize(b.b - b.a);
  let side = normalize(cross(up, select(vec3f(0.0, 0.0, 1.0), vec3f(1.0, 0.0, 0.0), abs(up.z) > 0.9)));
  let frame = mat3x3f(side, up, cross(side, up));
  let cs = vec2f(cos(b.spin), sin(b.spin));
  let eye = normalize(vec3f(0.0, SLANT, 1.0));
  let mid = 0.5 * (b.a + b.b);
  let span = 0.5 * length(b.b - b.a) + 0.062;
  let origin = vec3f(in.at, 0.0);
  let center = dot(mid - origin, eye);
  var t = center + span;
  var closest = vec2f(1e3, t);
  var part = 0.0;
  var hit = false;
  // Most of the square only holds the shadow, so march where the ray comes close.
  let close = passes(in.at, b.a, b.b) < GIRTH[u32(b.kind)] + V.pitch || (b.fuse > 0.0 && passes(in.at, b.root, b.tip) < 0.012 + V.pitch);
  for (var i = select(48, 0, close); i < 48; i++) {
    let d = whole(origin + eye * t, b, frame, cs);
    if (d.x < closest.x) { closest = vec2f(d.x, t); part = d.y; }
    if (d.x < 0.00012) { hit = true; break; }
    t -= max(d.x * 0.9, 0.00015);
    if (t < center - span) { break; }
  }
  let px = vec2i(in.pos.xy);
  let g = grid_at(in.pos);
  let uv = g / vec2f(f32(V.nx), f32(V.ny));
  let fl = textureSampleLevel(flame, lin, uv, 0.0);
  let wood = textureLoad(surf_c, px, 0).y < 0.0;
  let depth = WALL + SPAN_Z * textureLoad(surf_a, px, 0).a;
  // The edge of the body covers the share of the pixel it passes through.
  let cover = saturate(0.5 + select(-closest.x, 0.0001, hit) / (1.1 * V.pitch) + select(0.0, 0.5, hit));
  let p = origin + eye * closest.y;
  let behind = select(0.0, smoothstep(0.0, 0.004, depth - p.z), wood);
  if (cover * (1.0 - behind) <= 0.004) {
    // Where it touches wood or coals it keeps their light away.
    let floor_z = (BED_SURFACE - in.at.y) / SLANT;
    let ground = select(vec3f(in.at.x, BED_SURFACE, floor_z), vec3f(in.at.x, in.at.y + SLANT * depth, depth), wood);
    let gap = max(0.0, rod(ground, b.a, b.b, 0.011));
    return vec4f(0.0, 0.0, 0.0, 0.55 * (1.0 - b.eaten) * exp(-gap * gap / 0.00022) * (1.0 - clamp(fl.a, 0.0, 1.0)));
  }
  let e = vec2f(0.0007, -0.0007);
  let n = normalize(e.xyy * whole(p + e.xyy, b, frame, cs).x + e.yyx * whole(p + e.yyx, b, frame, cs).x
    + e.yxy * whole(p + e.yxy, b, frame, cs).x + e.xxx * whole(p + e.xxx, b, frame, cs).x);
  var q = (p - b.a) * frame;
  q = vec3f(cs.x * q.x + cs.y * q.z, q.y, cs.x * q.z - cs.y * q.x);
  var nq = n * frame;
  nq = vec3f(cs.x * nq.x + cs.y * nq.z, nq.y, cs.x * nq.z - cs.y * nq.x);
  let grain = noise(TRAIL, q.x * 420.0 + 60.0 * b.seed, q.y * 420.0 + q.z * 300.0);
  var albedo = paint(q, nq, b.kind, b.seed) * (0.93 + 0.10 * grain);
  if (part > 0.5) { albedo = mix(vec3f(0.10, 0.17, 0.09), vec3f(0.30, 0.34, 0.22), step(0.0, sin(5200.0 * (p.y + 0.6 * p.x)))); }
  // It chars from the mouth down and then all over.
  let coal = saturate(1.5 * b.burnt - 0.35 + 0.35 * grain);
  albedo = mix(albedo, vec3f(0.017, 0.014, 0.012), coal);
  let crumb = b.eaten * 1.5 - 0.25 - 0.5 * (0.5 + 0.5 * grain);
  if (crumb > 0.0) { return vec4f(0.0); }
  var glow = vec3f(1.0, 0.17, 0.012) * 0.55 * smoothstep(-0.10, 0.0, crumb) * step(0.001, b.eaten);

  // The fire lights the faces turned toward it: take its blurred light a little way out along the normal.
  let out = uv + vec2f(n.x, n.y + 0.25 * n.z) * vec2f(f32(V.ny) / f32(V.nx), 1.0) * 0.035;
  let near = light_at(near_tex, out);
  let wide = light_at(far0, out);
  let room_light = light_at(far1, uv);
  let coals = bed[clamp(px.x, 0, i32(V.w) - 1)].room;
  let low = saturate(0.55 - 0.45 * n.y) * BED_SPAN * BED_SPAN / (BED_SPAN * BED_SPAN + pow(max(p.y - BED_TOP, 0.0), 2.0));
  let fire = V.tint.rgb * (1.1 * near + 0.75 * wide + 0.3 * room_light) + 0.9 * coals * low;
  let sheen = pow(saturate(dot(n, normalize(eye + vec3f(0.35, 0.75, 0.0)))), 18.0) * 0.10 * (1.0 - coal);
  // A touch of the room, so a dark hearth still shows what waits in it.
  let ambient = vec3f(0.024, 0.021, 0.019) * (0.45 + 0.55 * saturate(0.4 + 0.6 * n.y)) * (0.5 + 0.5 * n.z);
  var color = albedo * (0.55 * fire / (1.0 + 0.9 * fire) + ambient + 0.75 * lamplight(p + n * 0.002, n, 0.35)) + sheen * (0.4 * fire / (1.0 + fire) + 0.004);
  if (b.lit > 0.0 && part > 0.5) { glow += vec3f(1.0, 0.34, 0.05) * 2.2 * exp(-pow(length(p - b.tip) / 0.0035, 2.0)); }
  glow += vec3f(1.0, 0.42, 0.12) * b.mouth * exp(-pow(length(p - b.b) / 0.016, 2.0));
  color += glow;
  // Part of the flames stands in front of it: more the farther back it lies.
  let front = 1.0 - 0.9 * smoothstep(-0.16, 0.13, p.z);
  color = color * (1.0 - front * clamp(fl.a, 0.0, 1.0)) + front * fl.rgb;
  return cover * (1.0 - behind) * vec4f(color, 1.0);
}
