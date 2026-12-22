// Chestnuts in an iron pan with holes, held over the coals. The fire is their only light.

struct Nut {
  // Its middle in the pan, with y up from the iron and z toward the viewer, and which way its tip points.
  at: vec3f, yaw: f32,
  // How far it has rolled over, how black its flat and its round cheek are, and how far the cut gapes.
  roll: f32, flat_side: f32, round_side: f32, gape: f32,
}
struct Pan { at: vec2f, rim: vec2f, hand: vec2f, count: f32, iron: f32, nuts: array<Nut, 7> }
@group(0) @binding(20) var<uniform> R: Pan;

const HALF: vec3f = vec3f(0.02, 0.0128, 0.018);
/** The bottom and the rim of the pan, and how high the rim stands, meters. */
const BOTTOM: f32 = 0.084;
const RIM: f32 = 0.098;
const TALL: f32 = 0.020;
const FLARED: f32 = (RIM - BOTTOM) / TALL;
const HOLE: f32 = 0.0042;
/** Half the rod at the pan and the grip at the hand. */
const ROD: f32 = 0.0034;
const GRIP: f32 = 0.0072;
const FAR: f32 = 9.0;

struct Held { @builtin(position) pos: vec4f, @location(0) p: vec2f, @location(1) @interpolate(flat) part: u32 }

@vertex
fn roast_vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) part: u32) -> Held {
  let q = 2.0 * vec2f(f32(vi & 1u), f32(vi >> 1u)) - 1.0;
  var p = R.at + vec2f(0.0, 0.028) + vec2f(0.101, 0.078) * q;
  if (part == 1u) {
    let along = R.hand - R.rim;
    p = R.rim + along * (0.5 + 0.5 * q.x) + normalize(vec2f(-along.y, along.x)) * (0.011 * q.y);
  }
  return Held(vec4f(2.0 * p / (V.pitch * vec2f(f32(V.w), f32(V.h))) - vec2f(0.0, 1.0), 0.0, 1.0), p, part);
}

/** Directions in the level pan, as the viewer sees them. */
fn to_view(v: vec3f) -> vec3f {
  let up = vec3f(0.0, 1.0, SLANT) / length(vec2f(1.0, SLANT));
  return v.x * vec3f(1.0, 0.0, 0.0) + v.y * up + v.z * vec3f(0.0, -up.z, up.y);
}

fn holed(p: vec2f) -> bool {
  let ring = round(length(p) / 0.02);
  if (ring < 1.0 || ring > 3.0) { return length(p) < HOLE; }
  let step = TAU / (6.0 * ring);
  let a = round(atan2(p.y, p.x) / step) * step;
  return length(p - 0.02 * ring * vec2f(cos(a), sin(a))) < HOLE;
}
const TAU: f32 = 6.2831853;

fn iron(p: vec2f, at: vec3f, normal: vec3f) -> vec3f {
  let n = to_view(normal);
  let worn = grain(at * 420.0) * 0.5 + grain(at * 1300.0) * 0.5;
  let edge = smoothstep(TALL - 0.0016, TALL - 0.0006, at.y);
  var open = 1.0;
  for (var i = 0u; i < u32(R.count); i++) {
    let away = (at - R.nuts[i].at) / vec3f(0.02, 0.027, 0.02);
    open *= 1.0 - 0.8 * exp(-dot(away, away));
  }
  let albedo = vec3f(0.030, 0.024, 0.021) * (0.5 + 1.0 * worn) + edge * vec3f(0.07, 0.055, 0.045);
  let sheen = 0.10 * pow(1.0 - max(n.z, 0.0), 2.0);
  return (albedo + sheen) * open * firelight(p, n) + 0.5 * soot_color(R.iron);
}

fn chestnut(p: vec2f, u: vec3f, n: vec3f, nut: Nut, id: f32) -> vec3f {
  let own = u * HALF;
  let spots = grain(own * 270.0 + 17.0 * id) * 0.55 + grain(own * 740.0 + 5.0 * id) * 0.45;
  // Fine dark lines run from the butt to the tip.
  let lines = grain(vec3f(1.6 * u.x + id, 9.0 * atan2(u.z, u.y), id));
  var shell = mix(vec3f(0.150, 0.043, 0.016), vec3f(0.060, 0.016, 0.008), 0.75 * lines);
  shell = mix(shell, vec3f(0.30, 0.19, 0.11), smoothstep(-0.70, -0.80, u.x + 0.05 * spots));
  let burnt = mix(nut.flat_side, nut.round_side, smoothstep(-0.35, 0.35, u.y)) * (0.45 + 1.1 * spots);
  shell = mix(shell, vec3f(0.014, 0.012, 0.011), smoothstep(0.55, 1.9, burnt));
  var gloss = 0.32 * (1.0 - smoothstep(0.3, 1.4, burnt));
  if (u.y > 0.0) {
    // The cross cut into the round cheek gapes as it cooks, and the flesh shows.
    let q = abs(own.xz);
    let cut = max((0.0004 + 0.0045 * nut.gape) * (1.0 - max(q.x, q.y) / 0.0137), 0.0) - min(q.x, q.y);
    let inside = smoothstep(-0.0003, 0.0003, cut);
    let flesh = mix(vec3f(0.80, 0.60, 0.30), vec3f(0.52, 0.27, 0.09), 0.35 * nut.gape + 0.4 * smoothstep(0.4, 1.6, burnt));
    shell = mix(shell * (1.0 - 0.6 * smoothstep(-0.0016, 0.0, cut)), flesh * smoothstep(-0.2, 0.4, cut / 0.001), inside);
    gloss *= 1.0 - inside;
  }
  // The polished shell mirrors the flames behind it, most at its rim.
  let glint = max(textureSampleLevel(flame, lin, uv_at(p + 0.12 * n.xy), 0.0).rgb, vec3f(0.0));
  let mirror = 0.12 + pow(1.0 - max(n.z, 0.0), 3.0);
  return shell * firelight(p, n) + gloss * mirror * glint;
}

struct Shown { rgb: vec3f, cover: f32 }

fn look_in(p: vec2f) -> Shown {
  // The ray in the pan's own directions.
  let c = 1.0 / length(vec2f(1.0, SLANT));
  let s = SLANT * c;
  let q = p - R.at;
  let o = vec3f(q.x, q.y * c, -q.y * s);
  let d = vec3f(0.0, -s, -c);
  var near = FAR;
  var out = Shown(vec3f(0.0), 0.0);
  var best = 0u;
  for (var i = 0u; i < u32(R.count); i++) {
    let nut = R.nuts[i];
    let along = vec3f(cos(nut.yaw), 0.0, sin(nut.yaw));
    let side = vec3f(-along.z, 0.0, along.x);
    let up = cos(nut.roll) * vec3f(0.0, 1.0, 0.0) + sin(nut.roll) * side;
    let across = cross(along, up);
    let axes = mat3x3f(along, up, across);
    let start = ((o - nut.at) * axes) / HALF;
    let to = (d * axes) / HALF;
    let a = dot(to, to);
    let b = dot(start, to);
    let e = b * b - a * (dot(start, start) - 1.0);
    if (e <= 0.0) { continue; }
    let t = (-b - sqrt(e)) / a;
    if (t >= near) { continue; }
    near = t;
    let u = start + t * to;
    out = Shown(u, 1.0);
    best = i + 1u;
  }
  var wall = FAR;
  var normal = vec3f(0.0, 1.0, 0.0);
  let floor_t = o.y / s;
  let ground = o + floor_t * d;
  if (length(ground.xz) < BOTTOM && !holed(ground.xz)) { wall = floor_t; }
  // The flared wall is a slice of a cone. The near side shows from outside and the far side from within.
  let base = BOTTOM + FLARED * o.y;
  let a = c * c - FLARED * FLARED * s * s;
  let b = -c * o.z + FLARED * s * base;
  let e = b * b - a * (o.x * o.x + o.z * o.z - base * base);
  if (e > 0.0) {
    for (var k = 0; k < 2; k++) {
      let t = (-b + select(1.0, -1.0, k == 0) * sqrt(e)) / a;
      let h = o.y + t * d.y;
      if (h < 0.0 || h > TALL || t >= wall) { continue; }
      wall = t;
      let at = o + t * d;
      normal = normalize(vec3f(at.x, -FLARED * length(at.xz), at.z));
      normal *= -sign(dot(normal, d));
    }
  }
  if (wall < near) { return Shown(iron(p, o + wall * d, normal), 1.0); }
  if (best == 0u) { return out; }
  let nut = R.nuts[best - 1u];
  let u = out.rgb;
  let along = vec3f(cos(nut.yaw), 0.0, sin(nut.yaw));
  let side = vec3f(-along.z, 0.0, along.x);
  let up = cos(nut.roll) * vec3f(0.0, 1.0, 0.0) + sin(nut.roll) * side;
  let axes = mat3x3f(along, up, cross(along, up));
  return Shown(chestnut(p, u, to_view(normalize(axes * (u / HALF))), nut, f32(best)), 1.0);
}

@fragment
fn roast_fs(in: Held) -> @location(0) vec4f {
  let p = in.p;
  if (in.part == 1u) {
    let along = R.hand - R.rim;
    let l = length(along);
    let t = dot(p - R.rim, along) / (l * l);
    let side = vec2f(-along.y, along.x) / l;
    let grip = smoothstep(0.42, 0.45, t);
    let r = mix(ROD, GRIP, grip);
    let s = dot(p - R.rim, side) / r;
    let cover = clamp((1.0 - abs(s)) * r / V.pitch + 0.5, 0.0, 1.0);
    if (cover == 0.0) { discard; }
    let c = clamp(s, -1.0, 1.0);
    let n = vec3f(side * c, sqrt(1.0 - c * c));
    let rough = grain(vec3f(t * l * 260.0, c * 3.0, 5.0));
    let albedo = mix(vec3f(0.075, 0.068, 0.062), vec3f(0.24, 0.13, 0.065), grip) * (0.7 + 0.6 * rough);
    // The hand is well away from the fire.
    return vec4f(albedo * firelight(p, n) * mix(1.0, 0.35, t), 1.0) * cover;
  }
  var sum = vec4f(0.0);
  for (var k = 0u; k < 4u; k++) {
    let shown = look_in(p + (vec2f(f32(k & 1u), f32(k >> 1u)) - 0.5) * 0.5 * V.pitch);
    sum += 0.25 * vec4f(shown.rgb * shown.cover, shown.cover);
  }
  if (sum.a == 0.0) { discard; }
  return sum;
}
