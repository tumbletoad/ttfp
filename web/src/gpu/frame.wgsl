// Per displayed frame at the simulation's resolution: the flames between the last two
// steps, and the embers' temperature under each column of the canvas.

@group(0) @binding(1) var prev: texture_2d<f32>;
@group(0) @binding(2) var cur: texture_2d<f32>;
@group(0) @binding(3) var dst: texture_storage_2d<rgba16float, write>;
@group(0) @binding(4) var<storage, read_write> EMBERS: array<f32>;

const EMBER_TEMP: f32 = 1230.0;
const BREATH: f32 = 45.0;
const BREATH_SIZE: f32 = 0.3;
const CHAR_COOL_E: f32 = 480.0;
const FIRE_EDGE_E: f32 = 0.08;

@compute @workgroup_size(8, 8)
fn blend(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= V.nx || id.y >= V.ny) { return; }
  let p = vec2i(id.xy);
  textureStore(dst, id.xy, mix(textureLoad(prev, p, 0), textureLoad(cur, p, 0), V.alpha));
}

// The embers breathe with the air drawn through the bed, which follows how restless
// the room's air is. Embers past the fire's reach have gone cold.
@compute @workgroup_size(64)
fn embers(@builtin(global_invocation_id) id: vec3u) {
  let col = id.x;
  if (col >= V.w) { return; }
  let x = (f32(col) + 0.5 - 0.5 * f32(V.w)) * V.pitch;
  let local = noise_t(V.breath.xy, x / BREATH_SIZE, V.breath_ti, V.breath_tf);
  let lit = smooth01((V.reach - abs(x)) / FIRE_EDGE_E);
  EMBERS[col] = EMBER_TEMP + BREATH * V.unrest * (0.6 * local + 0.4 * V.whole) - CHAR_COOL_E * (1.0 - lit);
}
