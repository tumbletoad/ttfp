// A marshmallow on a stick, held up in front of the fire. The fire is its only light.

struct Roast {
  at: vec2f, hand: vec2f,
  // Along the stick to the hand and two directions across it, with z toward the viewer.
  axis: vec3f, burning: f32,
  across: vec3f, turn: f32,
  other: vec3f, soft: f32,
  // How far each side has browned. 1 is golden, 2 is dark and 3 is charcoal.
  toast: array<vec4f, 4>,
}
struct BedLight { floor: vec3f, pool: f32, room: vec3f, shadow: f32 }

@group(0) @binding(1) var<storage, read> SOOT: array<vec4f>;
@group(0) @binding(3) var flame: texture_2d<f32>;
@group(0) @binding(4) var near_tex: texture_2d<f32>;
@group(0) @binding(5) var far0: texture_2d<f32>;
@group(0) @binding(6) var far1: texture_2d<f32>;
@group(0) @binding(8) var lin: sampler;
@group(0) @binding(19) var<storage, read> bed: array<BedLight>;
@group(0) @binding(20) var<uniform> R: Roast;

const TAU: f32 = 6.2831853;
/** Half its thickness, half its length and the rounding of its edges, meters. */
const THICK: f32 = 0.026;
const LONG: f32 = 0.027;
const ROUND: f32 = 0.011;
/** Half the stick, at the marshmallow and at the hand. */
const TIP: f32 = 0.0026;
const GRIP: f32 = 0.0056;
const REACH: f32 = 0.05;

struct Held { @builtin(position) pos: vec4f, @location(0) p: vec2f, @location(1) @interpolate(flat) part: u32 }

@vertex
fn roast_vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) part: u32) -> Held {
  let q = 2.0 * vec2f(f32(vi & 1u), f32(vi >> 1u)) - 1.0;
  var p = R.at + REACH * q;
  if (part == 1u) {
    let along = R.hand - R.at;
    let side = normalize(vec2f(-along.y, along.x));
    p = R.at + along * (0.5 + 0.5 * q.x) + side * (0.009 * q.y);
  }
  return Held(vec4f(2.0 * p / (V.pitch * vec2f(f32(V.w), f32(V.h))) - vec2f(0.0, 1.0), 0.0, 1.0), p, part);
}

fn uv_at(p: vec2f) -> vec2f { return p / (V.cell * vec2f(f32(V.nx), f32(V.ny))) + vec2f(0.5, 0.0); }

/** What reaches a small surface from the flames beside and behind it and the coals below. */
fn firelight(p: vec2f, n: vec3f) -> vec3f {
  let near = max(textureSampleLevel(near_tex, lin, uv_at(p + 0.045 * n.xy), 0.0).r, 0.0);
  let broad = max(textureSampleLevel(far0, lin, uv_at(p + 0.11 * n.xy), 0.0).r, 0.0);
  let room = max(textureSampleLevel(far1, lin, uv_at(p), 0.0).r, 0.0);
  // The flames are behind it, so its rim is bright and its front lives on what the room sends back.
  let side = 1.0 - 0.85 * max(n.z, 0.0);
  let b = bed[clamp(i32(p.x / V.pitch + 0.5 * f32(V.w)), 0, i32(V.w) - 1)];
  let above = max(p.y + SLANT * 0.17 - BED_TOP, 0.02);
  let coals = b.room * (1.0 - above / sqrt(above * above + 0.04)) * clamp(0.7 - 0.5 * n.y, 0.0, 1.0);
  let light = V.tint.rgb * (side * (0.8 * near + 0.8 * broad) + 0.5 * room);
  // The eye takes the one white thing in the picture for paler than the fire's own color. Coals alone are so red
  // that golden and dark would look the same.
  return mix(light, dot(light, LUMA) * vec3f(1.5, 1.15, 0.5), 0.6) + 1.1 * mix(coals, coals.r * vec3f(1.0, 0.66, 0.3), 0.7);
}

fn hash(p: vec3i) -> f32 {
  var h = u32(p.x) * 0x8da6b343u + u32(p.y) * 0xd8163841u + u32(p.z) * 0xcb1ab31fu;
  h = (h ^ (h >> 13u)) * 0x5bd1e995u;
  return f32((h ^ (h >> 15u)) & 0xffffu) / 65535.0;
}
fn grain(p: vec3f) -> f32 {
  let i = vec3i(floor(p));
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  var v = array<f32, 4>();
  for (var k = 0; k < 4; k++) {
    let c = i + vec3i(0, k & 1, k >> 1u);
    v[k] = mix(hash(c), hash(c + vec3i(1, 0, 0)), u.x);
  }
  return mix(mix(v[0], v[1], u.y), mix(v[2], v[3], u.y), u.z);
}

fn body(q: vec3f) -> f32 {
  let along = dot(q, R.axis);
  // The heat makes it swell, and a soft one sags on its stick.
  let across = length(q - along * R.axis + vec3f(0.0, 0.004 * R.soft, 0.0));
  let d = vec2f(across - THICK * (1.0 + 0.12 * R.soft), abs(along) - LONG) + ROUND;
  return length(max(d, vec2f(0.0))) + min(max(d.x, d.y), 0.0) - ROUND;
}

fn toast_at(angle: f32) -> f32 {
  let s = 16.0 * fract(angle / TAU);
  let i = u32(s) % 16u;
  let j = (i + 1u) % 16u;
  return mix(R.toast[i / 4u][i % 4u], R.toast[j / 4u][j % 4u], fract(s));
}

fn skin(t: f32) -> vec3f {
  let gold = mix(vec3f(0.88, 0.84, 0.77), vec3f(0.60, 0.32, 0.10), smoothstep(0.05, 1.05, t));
  let dark = mix(gold, vec3f(0.16, 0.055, 0.018), smoothstep(1.0, 2.0, t));
  return mix(dark, vec3f(0.014, 0.012, 0.011), smoothstep(2.0, 2.8, t));
}

@fragment
fn roast_fs(in: Held) -> @location(0) vec4f {
  let p = in.p;
  if (in.part == 1u) {
    let along = R.hand - R.at;
    let l = length(along);
    let t = dot(p - R.at, along) / (l * l);
    let side = vec2f(-along.y, along.x) / l;
    let r = mix(TIP, GRIP, t);
    let s = dot(p - R.at, side) / r;
    // It comes out of the near end.
    let past = t * l - LONG * length(R.axis.xy) * (1.0 - 0.3 * R.soft);
    let cover = clamp((1.0 - abs(s)) * r / V.pitch + 0.5, 0.0, 1.0) * clamp(past / V.pitch + 0.5, 0.0, 1.0);
    if (cover == 0.0) { discard; }
    let c = clamp(s, -1.0, 1.0);
    let n = vec3f(side * c, sqrt(1.0 - c * c));
    let bark = 0.7 + 0.6 * grain(vec3f(t * l * 260.0, c * 3.0, 5.0));
    let wood = mix(vec3f(0.05, 0.034, 0.024), vec3f(0.30, 0.20, 0.115), smoothstep(0.0, 0.07, past));
    // The hand is well away from the fire.
    return vec4f(wood * bark * firelight(p, n) * mix(1.0, 0.3, t), 1.0) * cover;
  }
  var z = REACH;
  var nearest = 1.0;
  var hit = false;
  for (var k = 0; k < 24; k++) {
    let d = body(vec3f(p - R.at, z));
    nearest = min(nearest, d);
    if (d < 0.0001) { hit = true; break; }
    z -= d;
    if (z < -REACH) { break; }
  }
  let cover = select(clamp(1.0 - nearest / V.pitch, 0.0, 1.0), 1.0, hit);
  if (cover == 0.0) { discard; }
  let q = vec3f(p - R.at, z);
  let e = vec2f(0.0006, 0.0);
  var n = normalize(vec3f(body(q + e.xyy) - body(q - e.xyy), body(q + e.yxy) - body(q - e.yxy), body(q + e.yyx) - body(q - e.yyx)));
  // The skin's own pattern turns with the stick.
  let angle = atan2(dot(q, R.other), dot(q, R.across)) - R.turn;
  let out = length(q - dot(q, R.axis) * R.axis);
  let own = vec3f(dot(q, R.axis), out * cos(angle), out * sin(angle));
  let spots = grain(own * 260.0) * 0.6 + grain(own * 800.0) * 0.4;
  var t = toast_at(angle);
  // Its flat ends brown less than the round side.
  t *= mix(0.55, 1.0, smoothstep(0.3 * THICK, 0.8 * THICK, out));
  t = clamp(t * (0.55 + 0.9 * spots), 0.0, 3.0);
  // Browned skin blisters.
  let rough = 0.55 * smoothstep(0.4, 2.2, t);
  n = normalize(n + rough * (vec3f(grain(own * 480.0 + 9.0), grain(own * 480.0 + 31.0), grain(own * 480.0 + 57.0)) - 0.5));
  let albedo = skin(t);
  // Light goes some way into the pale sugar and comes out softer.
  let through = firelight(p, vec3f(0.0, -0.4, 0.0));
  // Melted sugar shines at its rim.
  let gloss = 0.1 * smoothstep(0.4, 1.6, t) * pow(1.0 - max(n.z, 0.0), 2.0);
  var rgb = (albedo + gloss) * mix(firelight(p, n), through, 0.35 * (1.0 - smoothstep(0.5, 2.0, t)));
  if (R.burning > 0.0) {
    // The char glows between its blisters, and its own flame wraps it.
    rgb += R.burning * smoothstep(0.55, 0.8, spots) * 0.6 * soot_color(1050.0 + 250.0 * spots);
    rgb += 0.35 * R.burning * max(textureSampleLevel(flame, lin, uv_at(p), 0.0).rgb, vec3f(0.0));
  }
  return vec4f(rgb, 1.0) * cover;
}
