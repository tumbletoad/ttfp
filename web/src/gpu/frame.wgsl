@group(0) @binding(1) var prev: texture_2d<f32>;
@group(0) @binding(2) var cur: texture_2d<f32>;
@group(0) @binding(3) var dst: texture_storage_2d<rgba16float, write>;
@group(0) @binding(4) var near_prev: texture_2d<f32>;
@group(0) @binding(5) var near_cur: texture_2d<f32>;
@group(0) @binding(6) var near_dst: texture_storage_2d<rgba16float, write>;
@group(0) @binding(7) var lin: sampler;
@group(0) @binding(8) var<storage, read> F: array<f32>;
@group(0) @binding(9) var stops: texture_2d<f32>;

// Align both steps with the moving gas. At a solid silhouette the light
// stops at the wood, so interpolate there without moving the boundary.
fn aligned(p: vec2i, open: bool) -> vec4f {
  if (V.alpha >= 1.0) { return textureLoad(cur, p, 0); }
  let size = vec2f(f32(V.nx), f32(V.ny));
  let uv = (vec2f(p) + 0.5) / size;
  var d = vec2f(0.0);
  if (open) {
    let k = u32(p.y) * V.nx + u32(p.x);
    let v = vec2f(F[V.mu + k], F[V.mv + k]);
    let free = 1.0 / (1.0 + 2.0 * F[V.burn + k]);
    let shift = v * free * V.dt / (V.cell * size);
    let back = textureSampleLevel(stops, lin, uv - 0.5 * shift, 0.0).x;
    let ahead = textureSampleLevel(stops, lin, uv + 0.5 * shift, 0.0).x;
    if (max(back, ahead) == 0.0) {
      // The fainter tap travels farther. If it would reach wood,
      // limit it to the clear midpoint without a jump in time.
      let far = textureSampleLevel(stops, lin, uv + sign(0.5 - V.alpha) * shift, 0.0).x;
      d = shift * select(1.0, 0.5 / max(V.alpha, 1.0 - V.alpha), far > 0.0);
    }
  }
  let a = uv - V.alpha * d;
  let b = uv + (1.0 - V.alpha) * d;
  return mix(textureSampleLevel(prev, lin, a, 0.0), textureSampleLevel(cur, lin, b, 0.0), V.alpha);
}

var<workgroup> rows: array<vec4f, 256>;
var<workgroup> depth: array<f32, 256>;

// Each group shares two extra rows on each side of its 28 output rows.
// Average the strip a tilted ray crosses in one gas layer after aligning
// the flames, so the boundary stays on the wood as they move.
@compute @workgroup_size(8, 32)
fn blend(@builtin(workgroup_id) g: vec3u, @builtin(local_invocation_id) l: vec3u,
         @builtin(local_invocation_index) i: u32) {
  let y = i32(28u * g.y + l.y) - 2;
  let p = vec2i(i32(8u * g.x + l.x), clamp(y, 0, i32(V.ny) - 1));
  let z = textureLoad(stops, p, 0).x;
  depth[i] = z;
  rows[i] = aligned(p, z == 0.0);
  workgroupBarrier();
  if (l.y < 2u || l.y >= 30u || y >= i32(V.ny)) { return; }

  var light = rows[i];
  // Match the projected strip's variance. Keep the centre at least as
  // bright as each neighbour for an impulse, up to five equal weights.
  let width = V.layer_height * f32(V.ny);
  let variance = min(width * width / 12.0, 2.0);
  let w2 = max(0.0, 0.15 * variance - 0.1);
  if (z + depth[i - 8u] + depth[i + 8u] == 0.0 &&
      (w2 == 0.0 || depth[i - 16u] + depth[i + 16u] == 0.0)) {
    let a = rows[i - 8u] + rows[i + 8u];
    let b = rows[i - 16u] + rows[i + 16u];
    let w1 = 0.5 * variance - 4.0 * w2;
    light = (1.0 - 2.0 * (w1 + w2)) * light + w1 * a + w2 * b;
  }
  textureStore(dst, p, light);
  var front = textureLoad(near_cur, p, 0);
  if (V.alpha < 1.0) { front = mix(textureLoad(near_prev, p, 0), front, V.alpha); }
  textureStore(near_dst, p, front);
}
