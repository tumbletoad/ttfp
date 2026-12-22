// A letter that burns. Its folds, its heat and its char come from letter.ts, the light from the fire.

const COLS: u32 = 10u;
const ROWS: u32 = 14u;
const DUST: f32 = 0.3;

// Two floats of picture and three of normal for each point, then the squares from back to front.
@group(0) @binding(20) var<storage, read> points: array<f32>;
// What is left of the paper and of its char, the heat above 600 K and its own flame.
@group(0) @binding(21) var cells: texture_2d<f32>;
@group(0) @binding(22) var ink: texture_2d<f32>;

struct Sheet { @builtin(position) pos: vec4f, @location(0) p: vec2f, @location(1) uv: vec2f, @location(2) n: vec3f }

@vertex
fn letter_vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) order: u32) -> Sheet {
  let square = u32(points[5u * (COLS + 1u) * (ROWS + 1u) + order]);
  let at = vec2u(square % COLS, square / COLS) + vec2u(vi & 1u, vi >> 1u);
  let k = 5u * (at.y * (COLS + 1u) + at.x);
  let p = vec2f(points[k], points[k + 1u]);
  let uv = vec2f(at) / vec2f(f32(COLS), f32(ROWS));
  return Sheet(vec4f(2.0 * p / (V.pitch * vec2f(f32(V.w), f32(V.h))) - vec2f(0.0, 1.0), 0.0, 1.0), p, uv,
    vec3f(points[k + 2u], points[k + 3u], points[k + 4u]));
}

@fragment
fn letter_fs(in: Sheet) -> @location(0) vec4f {
  let texel = fwidth(in.uv);
  let rim = min(in.uv, 1.0 - in.uv) / texel;
  let own = vec3f(in.uv * vec2f(150.0, 210.0), 3.0);
  let fine = 0.6 * grain(0.4 * own) + 0.4 * grain(1.3 * own);
  let cell = textureSampleLevel(cells, lin, in.uv, 0.0);
  // The cells are coarser than the ragged edge of burnt paper.
  let char = cell.g + 0.35 * (fine - 0.5) * smoothstep(1.0, 0.9, cell.g);
  let cover = smoothstep(DUST - 0.02, DUST + 0.02, char) * clamp(min(rim.x, rim.y), 0.0, 1.0);
  if (cover == 0.0) { discard; }
  let burnt = clamp(1.0 - cell.r + (0.5 * (grain(0.12 * own) - 0.5) + 0.2 * (fine - 0.5)) * smoothstep(0.0, 0.15, 1.0 - cell.r), 0.0, 1.0);
  let fresh = 1.0 - smoothstep(0.2, 0.6, burnt);
  let written = textureSampleLevel(ink, lin, in.uv, 0.0).r;
  var paper = mix(vec3f(0.80, 0.71, 0.56), vec3f(0.24, 0.085, 0.022), smoothstep(0.0, 0.25, burnt));
  paper = mix(vec3f(0.016, 0.014, 0.013), paper, fresh);
  paper = mix(paper, vec3f(0.13, 0.12, 0.115), 0.8 * smoothstep(0.75, 0.4, char));
  paper = mix(vec3f(0.03, 0.028, 0.04), paper, 1.0 - 0.88 * fresh * (1.0 - written));
  // Both sides show, and thin paper lets the fire behind it shine through.
  let n = normalize(in.n) * select(-1.0, 1.0, in.n.z >= 0.0);
  let behind = max(textureSampleLevel(near_tex, lin, uv_at(in.p), 0.0).rgb, vec3f(0.0));
  let through = V.tint.rgb * behind.r * vec3f(1.0, 0.72, 0.42) * fresh * mix(0.35, 1.0, written);
  var rgb = paper * (firelight(in.p, n) + 0.5 * through);
  let kelvin = 600.0 + 800.0 * cell.b;
  rgb += smoothstep(0.35, 0.6, burnt) * (0.4 + 1.2 * fine) * 1.4 * soot_color(kelvin);
  // A bright line runs where the paper turns to gas.
  rgb += cell.a * smoothstep(0.3, 0.5, burnt) * smoothstep(0.85, 0.6, burnt) * fine * soot_color(1250.0);
  // Its own flame stands in front of it.
  rgb += 0.6 * cell.a * max(textureSampleLevel(flame, lin, uv_at(in.p), 0.0).rgb, vec3f(0.0));
  return vec4f(rgb, 1.0) * cover;
}
