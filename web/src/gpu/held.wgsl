// The light on what a hand holds up in front of the fire, and a grain for its surface.

struct BedLight { floor: vec3f, pool: f32, room: vec3f, shadow: f32 }

@group(0) @binding(1) var<storage, read> SOOT: array<vec4f>;
@group(0) @binding(3) var flame: texture_2d<f32>;
@group(0) @binding(4) var near_tex: texture_2d<f32>;
@group(0) @binding(5) var far0: texture_2d<f32>;
@group(0) @binding(6) var far1: texture_2d<f32>;
@group(0) @binding(8) var lin: sampler;
@group(0) @binding(19) var<storage, read> bed: array<BedLight>;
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
