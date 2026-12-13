// Mix the row first to avoid diagonal repeats as the wind travels.
fn lattice(key: vec2u, x: i32, y: i32) -> f32 {
  var row = key.y + u32(y);
  var cell = (key.x ^ pcg(&row)) + u32(x) * 0x9e3779b9u;
  return 2.0 * uniform01(&cell) - 1.0;
}

fn fade(t: f32) -> f32 {
  return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
}

// Value noise at (ix + fx, iy + fy): the integer and fractional parts apart, so a
// coordinate that grows with time keeps its precision.
fn noise_at(key: vec2u, ix: i32, fx: f32, iy: i32, fy: f32) -> f32 {
  let sx = fade(fx);
  let low = mix(lattice(key, ix, iy), lattice(key, ix + 1, iy), sx);
  let high = mix(lattice(key, ix, iy + 1), lattice(key, ix + 1, iy + 1), sx);
  return mix(low, high, fade(fy));
}

fn noise(key: vec2u, x: f32, y: f32) -> f32 {
  let fx = floor(x);
  let fy = floor(y);
  return noise_at(key, i32(fx), x - fx, i32(fy), y - fy);
}

// Noise at x and at a time coordinate given as an integer and a fraction.
fn noise_t(key: vec2u, x: f32, ti: i32, tf: f32) -> f32 {
  let fx = floor(x);
  return noise_at(key, i32(fx), x - fx, ti, tf);
}

fn smooth01(x: f32) -> f32 {
  let t = clamp(x, 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

// PCG for air, flame and sparks.
fn pcg(state: ptr<function, u32>) -> u32 {
  let s = *state * 747796405u + 2891336453u;
  *state = s;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}

fn uniform01(state: ptr<function, u32>) -> f32 {
  return f32(pcg(state) >> 8u) / 16777216.0;
}

fn normal01(state: ptr<function, u32>) -> f32 {
  let u = max(uniform01(state), 1e-7);
  let turn = uniform01(state) * 6.2831853;
  return sqrt(-2.0 * log(u)) * cos(turn);
}
