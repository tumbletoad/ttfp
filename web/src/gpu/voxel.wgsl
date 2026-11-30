// The hearth laid into the volume, once per layout: the logs as the picture draws them
// and the bed of embers are solid, and the air near their surfaces holds the wood's gas
// and the embers' heat, as `ground_at` in scene.wgsl does for the front view. Also the
// depth at which the viewer's ray through each cell of the front view meets the hearth,
// where the march through the flames stops.

@group(0) @binding(0) var<storage, read> SCN: array<f32>;
@group(3) @binding(0) var o_geo: texture_storage_3d<rgba16float, write>;
@group(3) @binding(1) var o_stops: texture_storage_2d<rgba16float, write>;

fn scn(i: u32) -> f32 { return SCN[i]; }

// How far `p` lies outside the log, meters: its taper and girth, with flat cut ends.
fn log_distance(l: Log, p: vec3f) -> f32 {
  let ab = l.b - l.a;
  let len = length(ab);
  let dir = ab / len;
  let ap = p - l.a;
  let along = dot(ap, dir);
  let r = radius_at(l, along / len);
  let radial = length(ap - dir * along);
  var beyond = 0.0;
  if (along < 0.0) { beyond = -along; }
  if (along > len) { beyond = along - len; }
  if (beyond == 0.0) { return radial - r; }
  return length(vec2f(beyond, max(radial - r, 0.0)));
}

fn in_wood(p: vec3f) -> bool {
  if (p.y < bed_base(bed_row(p.x), p.z)) { return true; }
  for (var n = 0u; n < log_count(); n++) {
    if (log_distance(log_at(n), p) < 0.0) { return true; }
  }
  return false;
}

/** How far toward the room the wood looks before other wood or the bed stops its view, meters. */
const OPEN_VIEW: f32 = 0.08;

// How open the view from `p` toward the room is, 0 to 1: wood that faces the open room
// radiates its heat away and burns slower than wood that faces other burning wood, as
// `facing` has it along the picture.
fn room_view(p: vec3f) -> f32 {
  let toward = normalize(vec3f(0.0, VOL_SLANT, 1.0));
  for (var n = 1; n <= 5; n++) {
    let d = f32(n) * OPEN_VIEW / 5.0;
    if (in_wood(p + d * toward)) { return (d - OPEN_VIEW / 5.0) / OPEN_VIEW; }
  }
  return 1.0;
}

@compute @workgroup_size(8, 8, 4)
fn voxelize(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= vec3u(V3.nx, V3.ny, V3.nz))) { return; }
  let p = vol_center(id);
  let h = V3.h;
  let layer = max(V3.layer, 1.5 * h);
  let reach = max(EMBER_REACH, 1.5 * h);
  let base = bed_base(bed_row(p.x), p.z);
  var solid = p.y < base;
  // The nearest and next nearest surface: distance, weight, whether wood.
  var first = vec3f(1e30, 0.0, 0.0);
  var second = vec3f(1e30, 0.0, 0.0);
  if (base > FLOOR + 1e-4) { first = vec3f(max(p.y - base, 0.0), clamp((base - FLOOR) / (0.5 * BED_DEPTH), 0.0, 1.0), 0.0); }
  for (var n = 0u; n < log_count(); n++) {
    let d = log_distance(log_at(n), p);
    solid = solid || d < 0.0;
    let dd = max(d, 0.0);
    if (dd < first.x) {
      second = first;
      first = vec3f(dd, 1.0, 1.0);
    } else if (dd < second.x) {
      second = vec3f(dd, 1.0, 1.0);
    }
  }
  if (solid) {
    textureStore(o_geo, vec3i(id), vec4f(0.0));
    return;
  }
  let wood = first.z > 0.5;
  let facing = second.y * exp(-second.x / GAP);
  var gas = max(1.0 - first.x / layer, 0.0) * (V3.layer / layer) * first.y * min(select(BED_GAS, WOOD_GAS, wood) + GAP_GAS * facing, 1.0);
  if (gas > 0.0) { gas *= 1.0 - (1.0 - V3.exposed) * room_view(p); }
  let hot = select(first.y, min(WOOD_HEAT + (1.0 - WOOD_HEAT) * facing, 1.0), wood);
  let heat = max(1.0 - first.x / reach, 0.0) * hot;
  textureStore(o_geo, vec3i(id), vec4f(1.0, gas, heat, 0.0));
}

// Four rays through each cell of the front view: the nearest and the farthest depth
// they meet the hearth at, and the share that meets it near. Where a log's outline
// crosses the cell, the march blends the two, so the outline does not step from cell
// to cell.
@compute @workgroup_size(8, 8)
fn stops(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= V3.nx2 || id.y >= V3.ny2) { return; }
  var z: array<f32, 4>;
  var near = -1e9;
  var far = 1e9;
  var what = 0u;
  for (var n = 0u; n < 4u; n++) {
    let o = (vec2f(f32(n & 1u), f32(n >> 1u)) - 0.5) * 0.5;
    let x = (f32(id.x) + 0.5 + o.x - 0.5 * f32(V3.nx2)) * V3.h2;
    let y = (f32(id.y) + 0.5 + o.y) * V3.h2;
    let hit = first_hit(x, y, bed_row(x));
    z[n] = hit.p.z;
    if (z[n] > near) { what = hit.what; }
    near = max(near, z[n]);
    far = min(far, z[n]);
  }
  var share = 0.0;
  for (var n = 0u; n < 4u; n++) { share += select(0.0, 0.25, z[n] > 0.5 * (near + far)); }
  let k = V3.stop + 4u * (id.y * V3.nx2 + id.x);
  B[k] = near;
  B[k + 1u] = far;
  B[k + 2u] = select(share, 1.0, near - far < 0.005);
  B[k + 3u] = f32(what);
  textureStore(o_stops, id.xy, vec4f(B[k], far, B[k + 2u], f32(what)));
}
