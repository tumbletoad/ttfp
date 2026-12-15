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
var<workgroup> share: array<f32, 256>;
// About half a gas layer in depth. Wider spans can cross a silhouette.
const FACE_SPAN: f32 = 0.05;

fn foreground(p: vec2i) -> vec4f {
  let front = textureLoad(near_cur, p, 0);
  if (V.alpha >= 1.0) { return front; }
  return mix(textureLoad(near_prev, p, 0), front, V.alpha);
}

// Each group shares two extra rows on each side of its 28 output rows.
// Average the strip a tilted ray crosses in one gas layer after aligning
// the flames, so the boundary stays on the wood as they move.
@compute @workgroup_size(8, 32)
fn blend(@builtin(workgroup_id) g: vec3u, @builtin(local_invocation_id) l: vec3u,
         @builtin(local_invocation_index) i: u32) {
  let y = i32(28u * g.y + l.y) - 2;
  let p = vec2i(i32(8u * g.x + l.x), clamp(y, 0, i32(V.ny) - 1));
  let stop = textureLoad(stops, p, 0);
  let span = stop.x - stop.y;
  let wood = stop.w < 0.0 && stop.y > 0.0 && span < V.layer_depth;
  // Fade both ends of a tap as a gap opens behind the face. A hard
  // cutoff switches a whole strip on or off along a receding edge.
  depth[i] = stop.x;
  share[i] = select(0.0, 1.0 - smoothstep(0.5 * V.layer_depth, V.layer_depth, span), wood);
  if (wood) { rows[i] = foreground(p); }
  else { rows[i] = aligned(p, stop.x == 0.0); }
  workgroupBarrier();
  if (l.y < 2u || l.y >= 30u || y >= i32(V.ny)) { return; }

  var light = rows[i];
  // Match the projected strip's variance. Keep the centre at least as
  // bright as each neighbour for an impulse, up to five equal weights.
  let width = V.layer_height * f32(V.ny);
  let variance = min(width * width / 12.0, 2.0);
  let w2 = max(0.0, 0.15 * variance - 0.1);
  let w1 = 0.5 * variance - 4.0 * w2;
  if (wood) {
    // A tilted ray spans a strip even over a log. Fade the taps out
    // across a depth change so a flame cannot jump to a nearer face.
    let dz = (vec4f(depth[i - 16u], depth[i - 8u], depth[i + 8u], depth[i + 16u]) - depth[i]) / FACE_SPAN;
    let neighbor = vec4f(share[i - 16u], share[i - 8u], share[i + 8u], share[i + 16u]);
    let w = vec4f(w2, w1, w1, w2) * saturate(1.0 - dz * dz) * neighbor * share[i];
    let center = 1.0 - 2.0 * (w1 + w2);
    let front = (center * light + w.x * rows[i - 16u] + w.y * rows[i - 8u]
      + w.z * rows[i + 8u] + w.w * rows[i + 16u]) / (center + dot(w, vec4f(1.0)));
    // The part beyond the near face still belongs to this ray alone.
    let behind = max(aligned(p, false) - light, vec4f(0.0));
    let through = (1.0 - front.a) / max(0.05, 1.0 - light.a);
    textureStore(near_dst, p, front);
    textureStore(dst, p, front + through * behind);
    return;
  }
  if (stop.x + depth[i - 8u] + depth[i + 8u] == 0.0 &&
      (w2 == 0.0 || depth[i - 16u] + depth[i + 16u] == 0.0)) {
    let a = rows[i - 8u] + rows[i + 8u];
    let b = rows[i - 16u] + rows[i + 16u];
    light = (1.0 - 2.0 * (w1 + w2)) * light + w1 * a + w2 * b;
  }
  textureStore(dst, p, light);
  textureStore(near_dst, p, foreground(p));
}
