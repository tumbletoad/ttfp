// The hearth laid into the volume: the logs as the picture draws them
// and the bed of embers are solid, and the air near their surfaces holds the wood's gas
// and the embers' heat.

const GAP: f32 = 0.04;
const LAYER: f32 = 0.03;
const EMBER_REACH: f32 = 0.025;

@group(0) @binding(0) var<storage, read> SCN: array<f32>;
@group(0) @binding(1) var o_geo: texture_storage_3d<rgba8unorm, write>;
@group(0) @binding(2) var<storage, read_write> source: array<u32>;
@group(0) @binding(3) var<storage, read_write> halo: array<f32>;
@group(0) @binding(4) var current_gas: texture_storage_3d<rgba16float, write>;
@group(0) @binding(5) var<storage, read_write> tiles: array<u32>;
@group(0) @binding(6) var<storage, read_write> dispatch: array<atomic<u32>>;
@group(0) @binding(8) var<storage, read_write> heights: array<vec2f>;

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

// The stationary bed has only two heights per column. Preserve the same
// transition to the plain bed above the layer of charcoal.
@compute @workgroup_size(64)
fn columns(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(o_geo);
  let k = id.x;
  if (k >= dims.x * dims.z) { return; }
  let h = VIEW_HEIGHT / f32(dims.y);
  let x = (f32(k % dims.x) + 0.5 - 0.5 * f32(dims.x)) * h;
  let z = WALL + (f32(k / dims.x) + 0.5) * SPAN_Z / f32(dims.z);
  let bed = bed_row(x);
  let base = bed_base(bed, z);
  var top = base;
  if (base > FLOOR) { top += coal_at(x, z, bed).x; }
  heights[k] = vec2f(base, top);
}

// The next move can change a source through its second-nearest surface,
// even beyond the direct fuel layer. Keep its reach per 8 x 8 tile.
var<workgroup> furthest: atomic<u32>;

fn material(id: vec3u, owner: ptr<function, u32>) -> vec4f {
  let dims = vec3f(textureDimensions(o_geo));
  let h = VIEW_HEIGHT / dims.y;
  let p = vec3f((f32(id.x) + 0.5 - 0.5 * dims.x) * h, (f32(id.y) + 0.5) * h, WALL + (f32(id.z) + 0.5) * SPAN_Z / dims.z);
  let layer = max(LAYER, 1.5 * h);
  let reach = max(EMBER_REACH, 1.5 * h);
  let bed = heights[id.x + id.z * u32(dims.x)];
  let base = select(bed.x, bed.y, p.y < bed.x + COAL_HIGH + layer);
  if (p.y < base) { return vec4f(0.0); }
  // The nearest and next nearest surface: distance, weight, whether wood.
  var first = vec3f(1e30, 0.0, 0.0);
  var second = vec3f(1e30, 0.0, 0.0);
  if (base > FLOOR + 1e-4) { first = vec3f(max(p.y - base, 0.0), clamp((base - FLOOR) / (0.5 * BED_DEPTH), 0.0, 1.0), 0.0); }
  var end = 0.0;
  for (var n = 0u; n < log_count(); n++) {
    let l = log_at(n);
    var local = p;
    if (poses[n].moved > 0.0) { local = (p - poses[n].offset) * poses[n].rotation; }
    let d = log_distance(l, local);
    if (d < 0.0) { return vec4f(0.0); }
    if (d < first.x) {
      second = first;
      first = vec3f(d, 1.0, 1.0);
      let axis = l.b - l.a;
      let u = dot(local - l.a, axis) / dot(axis, axis);
      *owner = 1u + 3u * log_slot(n) + min(2u, u32(3.0 * clamp(u, 0.0, 1.0)));
      end = 1.0 - smoothstep(0.0, 0.14, min(u, 1.0 - u));
    } else if (d < second.x) {
      second = vec3f(d, 1.0, 1.0);
    }
  }
  if (first.x < layer) { atomicMax(&furthest, bitcast<u32>(second.x)); }
  let wood = first.z > 0.5;
  let facing = second.y * exp(-second.x / GAP);
  // Split ends and facing wood heat the gap. A lone face also feeds a
  // thin flame as fresh air reaches the hot grain.
  let charge = 0.29 + 0.37 * end;
  let air = mix(0.75, 1.38, smoothstep(-0.09, 0.11, p.z));
  let gas = max(1.0 - first.x / layer, 0.0) * (LAYER / layer) * first.z * (charge + 0.69 * facing) * air;
  let hot = select(first.y, 0.79 + 0.46 * facing + 0.23 * end, wood);
  let heat = max(1.0 - first.x / reach, 0.0) * hot;
  // Both shares can pass 1, and each channel ends there.
  return vec4f(1.0, 0.5 * gas, 0.5 * heat, smoothstep(0.0, 0.013, first.x));
}

fn tile_size() -> vec3u { return textureDimensions(o_geo) / vec3u(8, 8, 1); }

fn tile_at(k: u32) -> vec3u {
  let d = tile_size();
  return vec3u(k % d.x, (k / d.x) % d.y, k / (d.x * d.y));
}

fn write_tile(k: u32, local: vec3u) {
  let id = tile_at(k) * vec3u(8, 8, 1) + local;
  var owner = 0u;
  let cell = material(id, &owner);
  let dims = textureDimensions(o_geo);
  source[id.x + dims.x * (id.y + dims.y * id.z)] = select(0u, owner << 16u, cell.y > 0.0);
  textureStore(o_geo, id, cell);
  // Prediction samples the previous gas. Burn clears the other half.
  if (cell.x == 0.0) { textureStore(current_gas, id, vec4f(0.0)); }
  workgroupBarrier();
  if (all(local == vec3u(0))) {
    // At a cut, radial and axial distances can both reach d. Outside
    // the exact section check, log_distance uses the capsule directly.
    let d = max(LAYER, bitcast<f32>(atomicLoad(&furthest)));
    halo[k] = min(1.415 * d, max(3.0 * GAP, d));
  }
}

@compute @workgroup_size(8, 8)
fn voxelize(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_id) local: vec3u) {
  let d = tile_size();
  write_tile(group.x + d.x * (group.y + d.y * group.z), local);
}

// Compact the union of the old and new footprints without visiting the
// empty space between them or writing a tile twice where they overlap.
@compute @workgroup_size(64)
fn affected(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x;
  if (k >= arrayLength(&halo)) { return; }
  let dims = vec3f(textureDimensions(o_geo));
  let h = VIEW_HEIGHT / dims.y;
  let c = vec3f(tile_at(k));
  if ((c.y + 1.0) * 8.0 * h < FLOOR) { return; }
  let p = vec3f(((c.x + 0.5) * 8.0 - 0.5 * dims.x) * h, (c.y + 0.5) * 8.0 * h, WALL + (c.z + 0.5) * SPAN_Z / dims.z);
  let margin = halo[k] + 5.0 * h;
  for (var i = 0u; i < u32(sweep.count.x); i++) {
    let l = sweep.pieces[i];
    let ab = l.b - l.a;
    let u = clamp(dot(p - l.a, ab) / dot(ab, ab), 0.0, 1.0);
    if (length(p - l.a - u * ab) <= l.radius + margin) {
      tiles[atomicAdd(&dispatch[0], 1u)] = k;
      return;
    }
  }
}

@compute @workgroup_size(8, 8)
fn refresh(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_id) local: vec3u) {
  write_tile(tiles[group.x], local);
}
