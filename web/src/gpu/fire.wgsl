// Room air and the distribution of spark origins in the projected view.

@group(0) @binding(4) var gas: texture_2d<f32>;

// The stream function of the eddies of restless air near the bed. Transport reads
// only its even rows, so only those are stored.
@compute @workgroup_size(8, 8)
fn eddies(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = 2u * id.y;
  if (i > G.nx || j >= G.eddy_top) { return; }
  let up = f32(j) / S.eddy_reach;
  let gain = S.eddy_amp * (1.0 - up) * min(8.0 * up, 1.0);
  let y = f32(j) * S.eddy_step - S.eddy_tf;
  let fy = floor(y);
  let x = S.eddy_left + f32(i) * S.eddy_step;
  let fx = floor(x);
  let n = noise_at(key(3u), i32(fx), x - fx, i32(fy) - S.eddy_ti, y - fy);
  // A gust sways the air near the bed as a whole, a few tenths of a meter at a time.
  let xm = (f32(i) - 0.5 * f32(G.nx)) * G.h;
  let rise = min(up, 1.0);
  let sway = SWAY * S.gust_amp * noise_t(key(4u), xm / 0.4 + 31.0, S.gust1_i, S.gust1_f) * sin(3.14159265 * rise);
  let fine = noise(key(3u), x * 2.3 + 73.0, y * 2.3 - 2.3 * f32(S.eddy_ti));
  F[G.psi + id.y * (G.nx + 1u) + i] = gain * (n + 0.21 * fine) + sway;
}

// The room air the chimney draws in through the open front is never steady: gusts of
// a few tenths of a second to a few seconds, of every size along the bed, that come
// and go in strength. Each column keeps the strength of the inflow low down.
const SWAY: f32 = 0.015;
const GUST_INFLOW: f32 = 0.8;
const BREATH: f32 = 5.0;

@compute @workgroup_size(64)
fn gusts(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= G.nx) { return; }
  let x = (f32(i) + 0.5 - 0.5 * f32(G.nx)) * G.h;
  let g = 0.35 * noise_t(key(4u), x / 0.15, S.gust0_i, S.gust0_f)
    + 0.45 * noise_t(key(4u), x / 0.4 + 31.0, S.gust1_i, S.gust1_f)
    + 0.6 * noise_t(key(4u), x / 1.0 + 77.0, S.gust2_i, S.gust2_f);
  let e = S.gust_amp * g;
  // A breath on the coals is one strong gust. It feeds their glow and clears their ash.
  let off = (x - S.breath.x) / 0.12;
  F[G.gust + i] = max(1.0 + GUST_INFLOW * e, 0.2) + BREATH * S.breath.y * exp(-off * off);
}

var<workgroup> sums: array<vec2f, 256>;

// Projected reaction and exposed coals determine where sparks are born.
// Read four neighbouring columns together. A stride of four keeps the
// same order of addition within each column, including the final pair.
@compute @workgroup_size(4, 64)
fn sources(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) at: u32) {
  var sum = vec2f(0.0);
  for (var j = id.y; j < G.ny; j += 64u) {
    let k = j * G.nx + id.x;
    sum += vec2f(textureLoad(gas, vec2u(id.x, j), 0).w, F[G.emb + k]);
  }
  sums[at] = sum;
  workgroupBarrier();
  for (var s = 128u; s >= 4u; s >>= 1u) {
    if (at < s) { sums[at] += sums[at + s]; }
    workgroupBarrier();
  }
  if (id.y == 0u) {
    let c = G.colsum + 2u * id.x;
    F[c] = sums[at].x;
    F[c + 1u] = sums[at].y;
  }
}

var<workgroup> part: array<vec2f, 256>;

// The running sums over the columns that sparks are picked by.
@compute @workgroup_size(256)
fn totals(@builtin(local_invocation_id) lid: vec3u) {
  let nx = G.nx;
  let t = lid.x;
  let chunk = (nx + 255u) / 256u;
  let lo = min(t * chunk, nx);
  let hi = min(lo + chunk, nx);
  var mine = vec2f(0.0);
  for (var i = lo; i < hi; i++) {
    let c = G.colsum + 2u * i;
    mine += vec2f(F[c], F[c + 1u]);
  }
  part[t] = mine;
  workgroupBarrier();
  // An inclusive scan of the chunks, Hillis and Steele.
  for (var off = 1u; off < 256u; off <<= 1u) {
    var add = vec2f(0.0);
    if (t >= off) { add = part[t - off]; }
    workgroupBarrier();
    part[t] += add;
    workgroupBarrier();
  }
  let total = part[255];
  var run = vec2f(0.0);
  if (t > 0u) { run = part[t - 1u]; }
  let cdf = G.colsum + 2u * nx;
  for (var i = lo; i < hi; i++) {
    let c = G.colsum + 2u * i;
    run += vec2f(F[c], F[c + 1u]);
    F[cdf + 2u * i] = run.x;
    F[cdf + 2u * i + 1u] = run.y;
  }
  if (t == 0u) {
    F[G.scalars] = S.flow;
    F[G.scalars + 1u] = total.x;
    F[G.scalars + 2u] = total.y;
  }
}
