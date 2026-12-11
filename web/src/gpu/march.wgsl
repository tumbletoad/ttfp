// The flames of the 3D solver as the viewer sees them, at the front view's cells: a ray
// marched from the front of the volume back to the hearth, the soot glowing by its
// temperature and hiding what lies behind by its density, and the flame front adding
// its faint blue. The result takes the place of the front view's light and cover.

@group(0) @binding(1) var<storage, read> SOOT: array<vec4f>;
@group(0) @binding(2) var flame_out: texture_storage_2d<rgba16float, write>;
@group(0) @binding(3) var near_out: texture_storage_2d<rgba16float, write>;
@group(3) @binding(0) var m_scal: texture_3d<f32>;
@group(3) @binding(1) var m_lin: sampler;
@group(3) @binding(2) var m_stops: texture_2d<f32>;
@group(3) @binding(3) var surf_depth: texture_2d<f32>;
@group(3) @binding(4) var o_stops: texture_storage_2d<rgba16float, write>;

// A cubic B-spline through the gas, from eight trilinear samples, after Sigg and
// Hadwiger, GPU Gems 2, chapter 20. Seen at ten pixels a cell, a trilinear sample shows
// a crease at every cell; the spline has none.
fn smooth_gas(p: vec3f) -> vec4f {
  let d = vec3f(f32(V3.nx), f32(V3.ny), f32(V3.nz));
  let t = p - 0.5;
  let i = floor(t);
  let f = t - i;
  let f2 = f * f;
  let f3 = f2 * f;
  let w0 = (1.0 - 3.0 * f + 3.0 * f2 - f3) / 6.0;
  let w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
  let w2 = (1.0 + 3.0 * f + 3.0 * f2 - 3.0 * f3) / 6.0;
  let w3 = f3 / 6.0;
  let g0 = w0 + w1;
  let g1 = w2 + w3;
  let h0 = (i - 0.5 + w1 / g0) / d;
  let h1 = (i + 1.5 + w3 / g1) / d;
  var sum = vec4f(0.0);
  for (var n = 0u; n < 8u; n++) {
    let pick = vec3<bool>((n & 1u) != 0u, (n & 2u) != 0u, (n & 4u) != 0u);
    let at = select(h0, h1, pick);
    let g = select(g0, g1, pick);
    sum += g.x * g.y * g.z * textureSampleLevel(m_scal, m_lin, at, 0.0);
  }
  return sum;
}

struct Ray { light: vec3f, through: f32 }

// The flames between depths `start` and `to` along the ray through the picture's point
// (x, y), in equal steps no longer than the march's, so the light does not step where
// the hearth behind comes nearer.
fn segment(r: Ray, x: f32, y: f32, start: f32, to: f32) -> Ray {
  var out = r;
  let n = ceil(max(start - to, 0.0) / (V3.march * V3.h));
  if (n <= 0.0) { return out; }
  let dz = (start - to) / n;
  let dl = dz * sqrt(1.0 + VOL_SLANT * VOL_SLANT);
  let top = f32(V3.ny) * V3.h;
  let size = vec3f(f32(V3.nx), f32(V3.ny), f32(V3.nz));
  for (var k = 0.0; k < n && out.through >= 0.003; k += 1.0) {
    let z = start - (k + 0.5) * dz;
    // The volume ends at the picture's height, the gas above it is the gas leaving at its
    // top. Rays that ran out of it near the top of the picture left a straight seam.
    let py = min(y + VOL_SLANT * z, top - 0.5 * V3.h);
    let s = smooth_gas(vol_uvw(vec3f(x, py, z)) * size);
    let a = 1.0 - exp(-V3.absorb * max(s.z, 0.0) * dl);
    out.light += out.through * (a * soot_color(&SOOT, AMBIENT + max(s.x, 0.0)) + (FRONT_LIGHT * max(s.w, 0.0) * dl / VOL_DEPTH) * V.front.rgb);
    out.through *= 1.0 - a;
  }
  return out;
}

@compute @workgroup_size(8, 8)
fn march(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= V3.nx2 || id.y >= V3.ny2) { return; }
  let x = (f32(id.x) + 0.5 - 0.5 * f32(V3.nx2)) * V3.h2;
  let y = (f32(id.y) + 0.5) * V3.h2;
  let st = textureLoad(m_stops, id.xy, 0);
  let front = V3.z0 + f32(V3.nz) * V3.h;
  let near = clamp(st.x, V3.z0, front);
  let far = clamp(st.y, V3.z0, front);
  let to_near = segment(Ray(vec3f(0.0), 1.0), x, y, front, near);
  let to_far = segment(to_near, x, y, near, far);
  // The light as far as the farthest surface the cell's rays meet, and as far as the
  // nearest. Where they differ, at a log's outline, the composite picks by the pixel's own
  // depth. Where a log fills the cell, both end at it.
  textureStore(flame_out, id.xy, vec4f(to_far.light, 1.0 - to_far.through));
  textureStore(near_out, id.xy, vec4f(to_near.light, 1.0 - to_near.through));
}

/** The back wall, where a ray that meets nothing else stops. */
const BACK_WALL: f32 = -0.2;

// Where the rays through each cell of the front view meet the hearth: the nearest and the
// farthest depth among the pixels of the picture the cell covers, the share of them near,
// and what the nearest is (0 the wall, 1 the floor, 2 the bed, 3 and on a log). The
// surfaces drew these depths from the same rays the picture is drawn with.
@compute @workgroup_size(8, 8)
fn stops(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= V.nx || id.y >= V.ny) { return; }
  let x = (f32(id.x) - 0.5 * f32(V.nx)) * V.cell;
  let y = f32(id.y) * V.cell;
  var z: array<f32, 16>;
  var near = -1e9;
  var far = 1e9;
  var what = 0.0;
  for (var n = 0u; n < 16u; n++) {
    let o = (vec2f(f32(n & 3u), f32(n >> 2u)) + 0.5) * 0.25 * V.cell;
    let px = vec2i(i32((x + o.x) / V.pitch + 0.5 * f32(V.w)), i32(f32(V.h) - (y + o.y) / V.pitch));
    var hit = vec2f(BACK_WALL, 0.0);
    if (all(px >= vec2i(0)) && all(px < vec2i(i32(V.w), i32(V.h)))) { hit = textureLoad(surf_depth, px, 0).xy; }
    z[n] = hit.x;
    if (hit.x > near) { what = hit.y; }
    near = max(near, hit.x);
    far = min(far, hit.x);
  }
  var share = 0.0;
  for (var n = 0u; n < 16u; n++) { share += select(0.0, 1.0 / 16.0, z[n] > 0.5 * (near + far)); }
  textureStore(o_stops, id.xy, vec4f(near, far, select(share, 1.0, near - far < 0.005), what));
}
