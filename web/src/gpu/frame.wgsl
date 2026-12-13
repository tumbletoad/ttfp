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
@compute @workgroup_size(8, 8)
fn blend(@builtin(global_invocation_id) id: vec3u) {
  let k = id.y * V.nx + id.x;
  let p = vec2i(id.xy);
  let stop = textureLoad(stops, p, 0).xy;
  if (V.alpha >= 1.0) {
    textureStore(dst, id.xy, textureLoad(cur, p, 0));
    textureStore(near_dst, id.xy, textureLoad(near_cur, p, 0));
    return;
  }
  let size = vec2f(f32(V.nx), f32(V.ny));
  let uv = (vec2f(p) + 0.5) / size;
  var d = vec2f(0.0);
  if (stop.x == 0.0) {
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
  let far = mix(textureSampleLevel(prev, lin, a, 0.0), textureSampleLevel(cur, lin, b, 0.0), V.alpha);
  textureStore(dst, id.xy, far);
  textureStore(near_dst, id.xy, mix(textureLoad(near_prev, p, 0), textureLoad(near_cur, p, 0), V.alpha));
}
