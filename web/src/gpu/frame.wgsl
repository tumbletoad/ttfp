// Per displayed frame at the simulation's resolution: the flames between the last two
// steps.

@group(0) @binding(1) var prev: texture_2d<f32>;
@group(0) @binding(2) var cur: texture_2d<f32>;
@group(0) @binding(3) var dst: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8)
fn blend(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= V.nx || id.y >= V.ny) { return; }
  let p = vec2i(id.xy);
  textureStore(dst, id.xy, mix(textureLoad(prev, p, 0), textureLoad(cur, p, 0), V.alpha));
}
