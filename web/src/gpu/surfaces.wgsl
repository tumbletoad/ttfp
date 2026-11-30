// What each pixel of the hearth shows before the flames, drawn once for each layout
// at the canvas's own pixels.

@group(0) @binding(0) var<storage, read> SCN: array<f32>;

fn scn(i: u32) -> f32 { return SCN[i]; }

struct Full { @builtin(position) pos: vec4f }

@vertex
fn full(@builtin(vertex_index) i: u32) -> Full {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return Full(vec4f(p * 2.0 - 1.0, 0.0, 1.0));
}

struct Out {
  @location(0) a: vec4f,
  @location(1) b: vec4f,
  @location(2) c: vec4f,
  @location(3) depth: vec4f,
}

// Whether to draw the depth the hearth lies at, which only the 3D solver's flames need.
override WITH_DEPTH: bool = false;

@fragment
fn surfaces(@builtin(position) pos: vec4f) -> Out {
  let w = scn(14u);
  let h = scn(15u);
  let x = (pos.x - 0.5 * w) * pitch();
  let y = (h - pos.y) * pitch();
  let s = surface(x, y, pitch());
  var depth = 0.0;
  if (WITH_DEPTH) { depth = first_hit(x, y, bed_row(x)).p.z; }
  return Out(
    vec4f(s.albedo, s.gas),
    vec4f(s.normal.xy * 0.5 + 0.5, s.front, s.ember_light),
    vec4f(s.near, s.far, s.glow, s.heat),
    vec4f(depth, 0.0, 0.0, 0.0),
  );
}
