// The hearth laid into the volume, once per layout: the logs as the picture draws them
// and the bed of embers are solid, and the air near their surfaces holds the wood's gas
// and the embers' heat.

const GAP: f32 = 0.04;
const LAYER: f32 = 0.03;
const EMBER_REACH: f32 = 0.025;

@group(0) @binding(0) var<storage, read> SCN: array<f32>;
@group(0) @binding(1) var o_geo: texture_storage_3d<rgba16float, write>;

fn scn(i: u32) -> f32 { return SCN[i]; }

// How far `p` lies outside the log, meters: including the split ends.
fn log_distance(l: Log, p: vec3f) -> f32 {
  let ab = l.b - l.a;
  let u = clamp(dot(p - l.a, ab) / dot(ab, ab), 0.0, 1.0);
  let gap = length(p - l.a - u * ab) - log_bound(l);
  if (gap > 3.0 * GAP) { return gap; }
  let f = timber(l);
  return outside(l, f, (p - l.a) * f.basis);
}

@compute @workgroup_size(8, 8, 1)
fn voxelize(@builtin(global_invocation_id) id: vec3u) {
  let dims = vec3f(textureDimensions(o_geo));
  let h = VIEW_HEIGHT / dims.y;
  let p = vec3f((f32(id.x) + 0.5 - 0.5 * dims.x) * h, (f32(id.y) + 0.5) * h, WALL + (f32(id.z) + 0.5) * SPAN_Z / dims.z);
  let layer = max(LAYER, 1.5 * h);
  let reach = max(EMBER_REACH, 1.5 * h);
  let bed = bed_row(p.x);
  var base = bed_base(bed, p.z);
  if (p.y < base + COAL_HIGH + layer && base > FLOOR) {
    base += coal_at(p.x, p.z, bed).x;
  }
  var solid = p.y < base;
  // The nearest and next nearest surface: distance, weight, whether wood.
  var first = vec3f(1e30, 0.0, 0.0);
  var second = vec3f(1e30, 0.0, 0.0);
  if (base > FLOOR + 1e-4) { first = vec3f(max(p.y - base, 0.0), clamp((base - FLOOR) / (0.5 * BED_DEPTH), 0.0, 1.0), 0.0); }
  var end = 0.0;
  for (var n = 0u; n < log_count(); n++) {
    let l = log_at(n);
    let d = log_distance(l, p);
    solid = solid || d < 0.0;
    let dd = max(d, 0.0);
    if (dd < first.x) {
      second = first;
      first = vec3f(dd, 1.0, 1.0);
      let axis = l.b - l.a;
      let u = dot(p - l.a, axis) / dot(axis, axis);
      end = 1.0 - smoothstep(0.0, 0.14, min(u, 1.0 - u));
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
  // Split ends and facing wood heat the gap. A lone face also feeds a
  // thin flame as fresh air reaches the hot grain.
  let charge = select(0.12, 0.29 + 0.37 * end, wood);
  let air = mix(0.75, 1.38, smoothstep(-0.09, 0.11, p.z));
  let gas = max(1.0 - first.x / layer, 0.0) * (LAYER / layer) * first.y * (charge + 0.69 * facing) * air;
  let hot = select(first.y, 0.79 + 0.46 * facing + 0.23 * end, wood);
  let heat = max(1.0 - first.x / reach, 0.0) * hot;
  textureStore(o_geo, vec3i(id), vec4f(1.0, gas, heat, smoothstep(0.0, 0.013, first.x)));
}
