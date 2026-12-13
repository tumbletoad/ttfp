struct Visit { tick: u32, mode: u32, fade: f32, bank: u32, home: vec4f }
// The header is 12 words, so each Visit starts 16-byte aligned. Jobs hold the moved pieces with a bank, at most BANKS (8).
struct Visits { dims: vec2u, prior: u32, span: u32, jobs: array<u32, 8>, piece: array<Visit> }
@group(0) @binding(21) var<storage, read> visits: Visits;

/** Height of the middle of the bed of embers, meters: the floor sees its front face glow. */
const BED_MIDDLE: f32 = FLOOR + 0.015;

// The surface's heat between the cells, see `thermal` in emit.wgsl.
fn heat_at(g: vec2f, dims: vec2u) -> f32 {
  let a = clamp(g - 0.5, vec2f(0.0), vec2f(f32(dims.x) - 1.001, f32(dims.y) - 1.001));
  let i = u32(a.x);
  let j = u32(a.y);
  let f = a - vec2f(f32(i), f32(j));
  let k = j * dims.x + i;
  let low = mix(THERM[k], THERM[k + 1u], f.x);
  let high = mix(THERM[k + dims.x], THERM[k + dims.x + 1u], f.x);
  return mix(low, high, f.y);
}
