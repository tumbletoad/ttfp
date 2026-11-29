// The hashes and noise of src/fire/noise.rs, so one seed lays out the same hearth as
// the terminal version, and a small generator for draws made on the GPU. 64-bit
// integers are vec2u(low, high).

fn mulhi32(a: u32, b: u32) -> u32 {
  let a0 = a & 0xffffu;
  let a1 = a >> 16u;
  let b0 = b & 0xffffu;
  let b1 = b >> 16u;
  let t1 = a1 * b0 + ((a0 * b0) >> 16u);
  let t2 = a0 * b1 + (t1 & 0xffffu);
  return a1 * b1 + (t1 >> 16u) + (t2 >> 16u);
}

fn mul64(a: vec2u, b: vec2u) -> vec2u {
  return vec2u(a.x * b.x, mulhi32(a.x, b.x) + a.x * b.y + a.y * b.x);
}

fn shr64(a: vec2u, s: u32) -> vec2u {
  return vec2u((a.x >> s) | (a.y << (32u - s)), a.y >> s);
}

fn mix64(z0: vec2u) -> vec2u {
  var z = mul64(z0 ^ shr64(z0, 30u), vec2u(0x1CE4E5B9u, 0xBF58476Du));
  z = mul64(z ^ shr64(z, 27u), vec2u(0x133111EBu, 0x94D049BBu));
  return z ^ shr64(z, 31u);
}

fn wide(x: i32) -> vec2u {
  return vec2u(u32(x), select(0u, 0xffffffffu, x < 0));
}

fn lattice(key: vec2u, x: i32, y: i32) -> f32 {
  let h = mix64(key ^ mix64(wide(x) ^ mix64(wide(y))));
  return f32(h.y >> 8u) * (2.0 / 16777216.0) - 1.0;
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

// Cellular noise: distances to the nearest and next nearest of one random point per
// unit cell, and a value that keys the nearest.
fn cells(key: vec2u, x: f32, y: f32) -> vec3f {
  let ix = i32(floor(x));
  let iy = i32(floor(y));
  var near = 3.0e38;
  var next = 3.0e38;
  var k = 0.0;
  for (var cy = iy - 1; cy <= iy + 1; cy++) {
    for (var cx = ix - 1; cx <= ix + 1; cx++) {
      let px = f32(cx) + 0.5 + 0.45 * lattice(key, cx, 2 * cy);
      let py = f32(cy) + 0.5 + 0.45 * lattice(key, cx, 2 * cy + 1);
      let d = length(vec2f(x - px, y - py));
      if (d < near) {
        next = near;
        near = d;
        k = lattice(key, cx ^ 0x5bd1, cy);
      } else if (d < next) {
        next = d;
      }
    }
  }
  return vec3f(near, next, k);
}

fn smooth01(x: f32) -> f32 {
  let t = clamp(x, 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

fn smoothstep2(lo: f32, hi: f32, x: f32) -> f32 {
  return smooth01((x - lo) / (hi - lo));
}

// A small PCG generator for draws on the GPU: sparks, their eddies.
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
