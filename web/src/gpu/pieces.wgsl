// The fireworks themselves, small solids found along each pixel's ray. They stand between the
// wood and the flames. Printed paper over cardboard, lit by the same flames and coals as the wood.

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
const BIG: f32 = 1.0;
const STRING: f32 = 2.0;
const BLOOM: f32 = 3.0;
const FOUNTAIN: f32 = 4.0;
const ROCKET: f32 = 5.0;
const CAKE: f32 = 6.0;
const CANDLE: f32 = 7.0;
const PEACOCK: f32 = 8.0;

/** Gold print is foil: it mirrors the fire. */
const GOLD = vec3f(0.72, 0.42, 0.10);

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
  let room = select(0.052, 0.072, b.kind == BIG || b.kind == FOUNTAIN || b.kind == CAKE || b.kind == PEACOCK);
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
const GIRTH = array<f32, 9>(0.017, 0.028, 0.025, 0.018, 0.034, 0.031, 0.059, 0.016, 0.043);

/** The frame of the nearest of a peacock's five feathers, which spread from zero. */
fn plume(c: vec3f) -> vec3f {
  let lean = 0.31 * clamp(round(atan2(c.x, max(c.y, 0.001)) / 0.31), -2.0, 2.0);
  return vec3f(c.x * cos(lean) - c.y * sin(lean), c.x * sin(lean) + c.y * cos(lean), c.z);
}

/** The body in its own frame: the foot at zero and the head up along y. */
fn body_at(p: vec3f, kind: f32) -> f32 {
  if (kind == CRACKER) {
    let y = p.y - 0.0245;
    // Thin paper, wound by hand: a little uneven, and pinched in folds around the ends.
    let turn = atan2(p.z, p.x);
    let pinch = smoothstep(0.0255, 0.0325, abs(y));
    let folds = 0.00022 * sin(2.0 * turn + 90.0 * y) + pinch * (0.0016 + 0.0005 * sin(9.0 * turn + 3.0 * sign(y)));
    return tube(vec3f(p.x, y, p.z), 0.0335, 0.0088 - folds, 0.0014) * 0.92;
  }
  if (kind == BIG) {
    // A thick tube of wound card. The plugs sit well inside its rims.
    let y = p.y - 0.0265;
    let wall = tube(vec3f(p.x, y, p.z), 0.044, 0.0175, 0.0009);
    return max(wall, -tube(vec3f(p.x, abs(y) - 0.044, p.z), 0.0055, 0.0138, 0.0006));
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

/** Nothing rolled or folded from paper comes out quite straight. This far off, meters. */
const DENT: f32 = 0.0005;

/** From the hearth to the body's own frame, and back. */
fn inward(v: vec3f, frame: mat3x3f, cs: vec2f) -> vec3f {
  let q = v * frame;
  return vec3f(cs.x * q.x + cs.y * q.z, q.y, cs.x * q.z - cs.y * q.x);
}
fn outward(q: vec3f, frame: mat3x3f, cs: vec2f) -> vec3f {
  return frame * vec3f(cs.x * q.x - cs.y * q.z, q.y, cs.x * q.z + cs.y * q.x);
}

fn shell(q: vec3f, kind: f32, seed: f32) -> f32 {
  let dent = q * vec3f(130.0, 95.0, 150.0) + vec3f(40.0, 23.0, 31.0) * seed;
  return body_at(q, kind) + DENT * sin(dent.x + dent.y) * sin(dent.z - 0.6 * dent.y);
}

/** The cord droops a little between the body and its end. */
fn cord(p: vec3f, b: Body) -> f32 {
  let mid = 0.5 * (b.root + b.tip) + vec3f(0.12, 0.22, 0.1) * length(b.tip - b.root);
  return min(rod(p, b.root, mid, 0.00135), rod(p, mid, b.tip, 0.00135));
}

fn whole(p: vec3f, b: Body, frame: mat3x3f, cs: vec2f) -> vec2f {
  let solid = shell(inward(p - b.a, frame, cs), b.kind, b.seed);
  if (b.fuse <= 0.0) { return vec2f(solid, 0.0); }
  let line = cord(p, b);
  return select(vec2f(solid, 0.0), vec2f(line, 1.0), line < solid);
}

fn stripes(x: f32, wide: f32) -> f32 { return smoothstep(0.0, 0.0012, abs(x) - wide); }

/** A printed burst of `rays` lines out to `reach`: how much of it covers the point, and how near its bright heart that is. */
fn bloom(at: vec2f, reach: f32, rays: f32, seed: f32) -> vec2f {
  let r = length(at);
  let turn = (atan2(at.y, at.x) / 6.2831853 + seed) * rays;
  let own = fract(43.7 * sin(12.9 * floor(turn) + 78.2 * seed));
  let far = reach * (0.72 + 0.28 * own);
  let across = abs(fract(turn) - 0.5) / rays * 6.2831853 * r;
  // Thin at the heart, breaking up into beads.
  let wide = 0.00025 + 0.0004 * smoothstep(0.2, 0.9, r / far);
  let soft = 0.0003 + 0.6 * V.pitch;
  let beads = mix(1.0, smoothstep(-0.5, 0.4, sin(3100.0 * r + 40.0 * own)), smoothstep(0.45, 0.6, r / far) * smoothstep(0.0011, 0.0006, V.pitch));
  let line = beads * smoothstep(wide + soft, wide - soft, across) * smoothstep(far + soft, far - soft, r) * smoothstep(0.12, 0.2, r / far);
  return vec2f(max(line, smoothstep(0.10 * reach + soft, 0.10 * reach - soft, r)), smoothstep(0.75, 0.15, r / far));
}

/** Printed paper, in linear light. */
fn paint(q: vec3f, n: vec3f, kind: f32, seed: f32) -> vec3f {
  let turn = atan2(q.z, q.x);
  let red = vec3f(0.52, 0.022, 0.018);
  let gold = GOLD;
  let cream = vec3f(0.70, 0.62, 0.46);
  if (kind == CRACKER) {
    let y = q.y - 0.0245;
    // Clay shows at the ends. The dye rubbed off the folds, and the paper overlaps along one side.
    if (abs(n.y) > 0.75) { return mix(vec3f(0.21, 0.16, 0.11), vec3f(0.36, 0.03, 0.022), smoothstep(0.0045, 0.0062, length(q.xz))); }
    let worn = smoothstep(0.026, 0.0325, abs(y)) * (0.5 + 0.5 * sin(9.0 * turn + 3.0 * sign(y)));
    let seam = smoothstep(0.0009, 0.0002, abs(turn - 0.9 - 5.0 * y) * 0.0088);
    return mix(vec3f(0.44, 0.02, 0.016), vec3f(0.50, 0.12, 0.075), 0.7 * worn) * (1.0 - 0.45 * seam);
  }
  if (kind == BIG) {
    let y = q.y - 0.0265;
    let r = length(q.xz);
    let card = vec3f(0.36, 0.23, 0.115);
    if (abs(n.y) > 0.6 || r < 0.0150) {
      // Thick card around a gray plug.
      return select(card, vec3f(0.15, 0.135, 0.12), r < 0.0141);
    }
    // A printed sleeve that leaves the card bare at both ends.
    let edge = 0.0335 + 0.0005 * sin(3.0 * turn + 40.0 * seed);
    if (abs(y) > edge) { return card * (1.0 - 0.3 * smoothstep(0.0007, 0.0, abs(fract(turn / 6.2831853 + y / 0.021) - 0.5) * 0.021)); }
    let ochre = vec3f(0.50, 0.27, 0.05);
    let ink = vec3f(0.028, 0.024, 0.024);
    return mix(ochre, ink, max(1.0 - stripes(y, 0.012), 1.0 - stripes(abs(y) - 0.0265, 0.0011)));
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
    if (c.z > -0.0050) { return mix(select(vec3f(0.03, 0.09, 0.42), vec3f(0.05, 0.04, 0.03), own.y > 0.0462), gold, 1.0 - stripes(abs(own.y - 0.034) - 0.009, 0.0014)); }
    // An eye on every feather.
    let eye = length(own.xy - vec2f(0.0, 0.0545));
    let barbs = mix(vec3f(0.02, 0.17, 0.07), vec3f(0.07, 0.40, 0.14), smoothstep(-0.4, 0.8, sin(1900.0 * (own.y + abs(own.x)))));
    return mix(mix(mix(barbs, gold, smoothstep(0.0064, 0.0055, eye)), vec3f(0.02, 0.42, 0.46), smoothstep(0.0048, 0.0040, eye)), vec3f(0.04, 0.03, 0.42), smoothstep(0.0027, 0.0020, eye));
  }
  // Tissue over the top, burst open where the tubes stand.
  let mouth = length(vec2f(q.x - 0.0142 * clamp(round(q.x / 0.0142), -2.0, 2.0), abs(q.z) - 0.0125));
  let lid = smoothstep(0.0405, 0.0412, q.y);
  if (mouth < 0.0062 && q.y > 0.02 && lid < 1.0) { return vec3f(0.07, 0.045, 0.03); }
  // Bursts printed on a violet night, others on every side.
  let along = select(q.x, q.z, abs(n.x) > 0.7);
  let other = select(0.0, 1.0, abs(n.x) > 0.7) + select(0.0, 2.0, n.x + n.z < 0.0);
  let at = vec2f(along, q.y - 0.006);
  let big = bloom(at - vec2f(0.007 - 0.004 * other, 0.006), 0.026, 19.0, seed + other);
  let small = bloom(at - vec2f(-0.0165 + 0.008 * other, -0.016 + 0.003 * other), 0.0145, 13.0, seed - other);
  let night = mix(vec3f(0.075, 0.018, 0.21), vec3f(0.19, 0.022, 0.16), smoothstep(0.02, -0.03, at.y));
  let art = mix(mix(night, mix(vec3f(0.62, 0.06, 0.19), vec3f(0.80, 0.50, 0.13), big.y), big.x), mix(vec3f(0.05, 0.30, 0.24), vec3f(0.62, 0.60, 0.34), small.y), small.x);
  let edge = 1.0 - stripes(abs(at.y + 0.0005) - 0.0325, 0.0024);
  return mix(mix(art, gold, max(edge, smoothstep(0.036, 0.0365, q.y))), mix(vec3f(0.06, 0.04, 0.03), vec3f(0.36, 0.022, 0.017), smoothstep(0.0052, 0.0068, mouth)), lid);
}

/** How the sheet lies on a body: its own coordinates in meters, and the two ways along it. */
struct Sheet { at: vec2f, u: vec3f, v: vec3f }

fn sheet(q: vec3f, n: vec3f, flat_sided: bool, wound: f32, seed: f32) -> Sheet {
  if (abs(n.y) > 0.75) { return Sheet(q.xz + 0.07, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 0.0, 1.0)); }
  if (flat_sided) {
    if (abs(n.x) > abs(n.z)) { return Sheet(q.zy + vec2f(0.21 * sign(n.x), 0.0), vec3f(0.0, 0.0, 1.0), vec3f(0.0, 1.0, 0.0)); }
    return Sheet(q.xy + vec2f(0.13 * sign(n.z) + 0.4, 0.0), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0));
  }
  // Rolled up, with the lap somewhere of its own. A long tube is wound from a strip.
  let r = length(q.xz);
  let turn = fract(atan2(q.z, q.x) / 6.2831853 + seed + wound * q.y);
  return Sheet(vec2f(6.2831853 * r * turn, q.y), vec3f(-q.z, 0.0, q.x) / max(r, 1e-4), vec3f(0.0, 1.0, 0.0));
}

/** How far the paper stands up, meters: straight folds that come and go, and the step where it laps over. */
fn relief(at: vec2f, warp: f32, seed: f32, rolled: f32) -> f32 {
  let folds = abs(fract(vec2f(dot(at, vec2f(47.0, 31.0)) + 0.35 * warp, dot(at, vec2f(-26.0, 58.0)) - 0.4 * warp) + 3.0 * seed) - 0.5);
  let press = vec2f(smoothstep(-0.25, 0.5, warp), smoothstep(-0.4, 0.45, -warp));
  return 0.0034 * dot(folds * folds * press, vec2f(1.0)) + rolled * 0.0003 * smoothstep(0.0, 0.0008, at.x - 0.0004);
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
  let long = length(b.b - b.a);
  let span = 0.5 * long + 0.062;
  let origin = vec3f(in.at, 0.0);
  let center = dot(mid - origin, eye);
  let girth = GIRTH[u32(b.kind)] + DENT;
  let px = vec2i(in.pos.xy);
  let g = grid_at(in.pos);
  let uv = g / vec2f(f32(V.nx), f32(V.ny));
  let fl = textureSampleLevel(flame, lin, uv, 0.0);
  let mark = textureLoad(surf_c, px, 0).xy;
  let wood = mark.y < 0.0;
  let depth = WALL + SPAN_Z * textureLoad(surf_a, px, 0).a;
  var t = center + span;
  let far = select(center - span, max(center - span, depth / eye.z - 0.002), wood);
  var closest = vec2f(1e3, t);
  var part = 0.0;
  // Most of the square only holds the shadow, so march where the ray comes close, and not into the wood.
  let close = passes(in.at, b.a, b.b) < girth + V.pitch || (b.fuse > 0.0 && passes(in.at, b.root, b.tip) < 0.012 + V.pitch);
  for (var i = select(48, 0, close); i < 48; i++) {
    let d = whole(origin + eye * t, b, frame, cs);
    if (d.x < closest.x) { closest = vec2f(d.x, t); part = d.y; }
    if (d.x < 0.00012) { break; }
    t -= max(d.x * 0.9, 0.00015);
    if (t < far) { break; }
  }
  // A ray that just misses still belongs to the edge for a share of its pixel.
  let cover = saturate(1.0 - (closest.x - 0.00012) / V.pitch);
  let p = origin + eye * closest.y;
  let behind = select(0.0, smoothstep(0.0, 0.004, depth - p.z), wood);
  let seen = cover * (1.0 - behind);
  var shadow = 0.0;
  if (seen < 1.0) {
    // Where it touches wood, coals or stone it keeps their light away. The flames behind draw its shadow out toward you.
    let solid = wood || mark.x < 0.0;
    let floor_z = (FLOOR - in.at.y) / SLANT;
    let ground = select(vec3f(in.at.x, FLOOR, floor_z), vec3f(in.at.x, in.at.y + SLANT * depth, depth), solid);
    let r = min(0.55 * girth, 0.02);
    // Pieces rest on a little air, so look from as far above the ground.
    let touch = max(0.0, rod(ground + vec3f(0.0, 0.006, 0.0), b.a, b.b, r)) / 0.007;
    let fall = max(0.0, rod(ground + vec3f(0.0, 0.015, -0.018), b.a, b.b, r)) / 0.016;
    shadow = (1.0 - b.eaten) * (1.0 - clamp(fl.a, 0.0, 1.0)) * (1.0 - (1.0 - 0.72 * exp(-touch * touch)) * (1.0 - 0.55 * exp(-fall * fall)));
  }
  if (seen <= 0.004) { return vec4f(0.0, 0.0, 0.0, shadow); }

  // The four taps give the normal, and how sharp the edge is they stand on.
  let h = max(0.0006, 0.6 * V.pitch);
  let q = inward(p - b.a, frame, cs);
  var slope = vec3f(0.0);
  for (var i = 0u; i < 4u; i++) {
    let e = h * (2.0 * vec3f(f32(((i + 3u) >> 1u) & 1u), f32((i >> 1u) & 1u), f32(i & 1u)) - 1.0);
    if (part > 0.5) { slope += e * cord(p + e, b); } else { slope += e * shell(q + e, b.kind, b.seed); }
  }
  slope /= 4.0 * h * h;
  let edge = saturate(1.6 * (1.0 - length(slope)));
  var nq = normalize(slope);
  var n = nq;
  var open = 1.0;
  if (part > 0.5) { nq = inward(n, frame, cs); } else { open = saturate(body_at(q + nq * 0.005, b.kind) / 0.005); }

  // The paper: folds catch the light, the print rubs off along them and along every edge.
  let boxy = b.kind == CAKE || b.kind == PEACOCK;
  let on = sheet(q, nq, boxy, select(0.0, 17.0, b.kind == CANDLE), b.seed);
  let rolled = select(1.0, 0.0, boxy || abs(nq.y) > 0.75);
  let dust = noise(TRAIL, on.at.x * 36.0 - 21.0 * on.at.y - 23.0 * b.seed, on.at.y * 36.0 + 21.0 * on.at.x + 3.0);
  let high = relief(on.at, dust, b.seed, rolled);
  let lean = vec2f(relief(on.at + vec2f(h, 0.0), dust, b.seed, rolled), relief(on.at + vec2f(0.0, h), dust, b.seed, rolled)) - high;
  let fiber = noise(TRAIL, on.at.x * 1100.0 + 60.0 * b.seed, on.at.y * 700.0) * smoothstep(0.0014, 0.0006, V.pitch);
  let blotch = noise(TRAIL, on.at.x * 95.0 + 31.0 * b.seed, on.at.y * 95.0 + 5.0);
  var albedo = vec3f(0.0);
  var foil = 0.0;
  if (part > 0.5) {
    // A twist of cotton around the powder.
    let strand = p - b.root;
    let twist = 0.5 + 0.5 * sin(2400.0 * (strand.y + 0.7 * strand.x - 0.4 * strand.z));
    albedo = mix(vec3f(0.075, 0.085, 0.045), vec3f(0.24, 0.24, 0.15), mix(0.4, twist, smoothstep(0.0011, 0.0005, V.pitch)));
    if (b.lit > 0.0) { albedo *= 0.1 + 0.9 * smoothstep(0.002, 0.009, length(p - b.tip)); }
  } else {
    nq = normalize(nq - (on.u * lean.x + on.v * lean.y) / h);
    let bled = 0.00022 * vec3f(fiber, blotch, -fiber);
    albedo = paint(q + bled, nq, b.kind, b.seed);
    foil = saturate(1.0 - 5.0 * distance(albedo, GOLD));
    let worn = smoothstep(0.35, 0.95, edge + 0.32 * fiber + 0.25 * blotch + 0.45 * smoothstep(0.0006, 0.00085, high)) * 0.7;
    albedo = mix(albedo * (0.90 + 0.14 * blotch + 0.10 * fiber), vec3f(0.40, 0.31, 0.21), worn);
    foil *= 1.0 - worn;
    if (!boxy && abs(nq.y) > 0.75) {
      // The end of a roll shows its layers.
      albedo *= 1.0 - 0.35 * (0.5 + 0.5 * sin(5600.0 * length(q.xz) + 2.0 * blotch)) * smoothstep(0.0009, 0.0004, V.pitch);
    }
    // Handled, and dusty from the hearth it lies in.
    albedo *= 1.0 - 0.55 * smoothstep(-0.25, 0.8, dust + 0.35 * fiber + 0.6 * (1.0 - open));
    n = outward(nq, frame, cs);
  }

  // It chars from the mouth down, brown at first and then black with flecks of ash.
  let rough = 0.6 * blotch + 0.4 * fiber;
  let down = 1.0 - saturate((q.y + 0.6 * girth) / (long + 1.2 * girth));
  let burn = 1.5 * b.burnt - 0.75 * down - 0.22 + 0.10 * blotch + 0.08 * dust + 0.02 * fiber;
  let gone = saturate(20.0 * b.burnt);
  let scorch = gone * smoothstep(-0.26, 0.04, burn);
  let coal = gone * smoothstep(-0.02, 0.10, burn);
  albedo *= mix(vec3f(1.0), vec3f(0.30, 0.17, 0.08), scorch);
  albedo = mix(albedo, mix(vec3f(0.028, 0.023, 0.020), vec3f(0.17, 0.155, 0.14), smoothstep(0.15, 0.75, rough + 0.6 * edge)), coal);
  let left = 1.0 - coal;
  let crumb = 2.1 * b.eaten - 0.58 - 0.55 * down + 0.30 * blotch + 0.22 * dust + 0.05 * fiber;
  if (crumb > 0.0) { return vec4f(0.0, 0.0, 0.0, shadow); }
  var glow = vec3f(1.0, 0.17, 0.012) * 0.40 * smoothstep(-0.07, 0.0, crumb) * step(0.001, b.eaten);
  // A red line eats its way along. Behind it a few spots go on glowing until it crumbles.
  let line = (burn - 0.05) / 0.016;
  let spots = smoothstep(0.25, 0.8, 0.8 * dust - 0.4 * blotch) * (0.75 + 0.25 * fiber);
  glow += vec3f(1.0, 0.11, 0.006) * gone * (1.0 - part) * (0.11 * exp(-line * line) + 0.055 * coal * (1.0 - b.eaten) * spots);

  // The flames and coals that light the wood light this too. Pale paper throws back far more than bark, so it takes less.
  let broad = textureSampleLevel(far0, lin, uv, 0.0).rg;
  let room = max(textureSampleLevel(far1, lin, uv, 0.0).r, 0.0);
  var direct = 0.0;
  for (var i = -1; i <= 1; i++) { direct += incident(uv, n, vec2f(0.055 * f32(i), 0.056 - 0.024 * abs(f32(i))), p.z, broad.g); }
  let flames = direct * inverseSqrt(1.0 + 36.0 * direct * direct);
  let height = max(p.y - BED_TOP, 0.0);
  let low = BED_SPAN * BED_SPAN / (BED_SPAN * BED_SPAN + height * height);
  let coals = 0.9 * bed[clamp(px.x, 0, i32(V.w) - 1)].room * low;
  // The fire burns in the middle of the hearth. What lies before it turns its dark side to you, with light around the rim.
  let aside = vec2f(0.05 / (V.cell * f32(V.nx)), 0.05 / VIEW_HEIGHT);
  let east = light_at(far0, uv + vec2f(aside.x, 0.0)) - light_at(far0, uv - vec2f(aside.x, 0.0));
  let north = light_at(far0, uv + vec2f(0.0, aside.y)) - light_at(far0, uv - vec2f(0.0, aside.y));
  let depthward = -0.75 * clamp(p.z / 0.09, -1.0, 1.0);
  let above = 0.5 + 0.5 * dot(n, normalize(vec3f(4.0 * vec2f(east, north) / (max(broad.r, 0.0) + 0.01) + vec2f(0.0, 0.45), depthward)));
  let below = 0.5 + 0.5 * dot(n, normalize(vec3f(0.0, -0.8, depthward)));
  // What lies under it takes the light from its lower side.
  let rests = exp(-max(p.y - min(b.a.y, b.b.y) + 0.6 * girth, 0.0) / 0.012);
  let touch = select(0.0, exp(-max(p.z - depth, 0.0) / 0.008), wood);
  let sky = (0.25 + 0.75 * open) * (1.0 - 0.6 * max(rests * saturate(0.6 - 0.6 * n.y), touch));
  let around = 0.9 * max(broad.r, 0.0) + 0.3 * room;
  let warm = mix(V.tint.rgb, vec3f(1.0), 0.1);
  let fire = (warm * (around / (1.0 + 1.1 * around) * (0.20 + 4.6 * above * above * above)) + coals / (1.0 + 1.3 * coals) * (0.05 + 2.2 * below * below * below)) * sky
    + vec3f(5.2, 2.6, 0.8) * flames * (0.4 + 0.6 * open);
  // A touch of the room, so a dark hearth still shows what waits in it.
  let ambient = vec3f(0.024, 0.021, 0.019) * (0.45 + 0.55 * saturate(0.4 + 0.6 * n.y)) * (0.5 + 0.5 * n.z) * sky;
  var color = albedo * (fire + ambient + 0.75 * lamplight(p + n * 0.002, n, 0.35));
  // Waxed paper and foil mirror the flames, most where you look along them.
  let mirror = uv + vec2f(0.13 * n.x, 0.10 * n.y + 0.02) * vec2f(f32(V.ny) / f32(V.nx), 1.0);
  let shine = light_at(near_tex, mirror);
  let graze = 1.0 - saturate(dot(n, eye));
  let gloss = mix(vec3f(0.62, 0.34, 0.12) * graze * graze * graze, vec3f(0.60, 0.29, 0.06) * (0.25 + graze), foil);
  color += (1.0 - part) * left * open * sky * shine / (1.0 + 1.2 * shine) * gloss;
  if (b.lit > 0.0 && part > 0.5) { glow += vec3f(1.0, 0.34, 0.05) * 2.2 * exp(-pow(length(p - b.tip) / 0.0035, 2.0)); }
  // It burns inside. Little of that comes through the wall.
  let inside = max(1.0 - open, select(0.5 * smoothstep(0.5, 0.9, nq.y), 0.0, boxy));
  glow += vec3f(1.0, 0.40, 0.10) * b.mouth * (0.10 + 0.90 * inside) * exp(-pow(length(p - b.b) / 0.018, 2.0));
  color += glow;
  // Part of the flames stands in front of it: more the farther back it lies.
  let front = 1.0 - 0.9 * smoothstep(-0.16, 0.13, p.z);
  color = color * (1.0 - front * clamp(fl.a, 0.0, 1.0)) + front * fl.rgb;
  let kept = seen * smoothstep(0.0, -0.015, crumb);
  return vec4f(kept * color, kept + (1.0 - kept) * shadow);
}
