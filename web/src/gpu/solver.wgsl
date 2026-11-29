// The solver of src/fire/sim.rs and src/fire/pressure.rs, one kernel per pass. The same
// kernels step the front view (a batch of one) and the side views (a batch of slices).
// Velocities live on cell faces, everything else at cell centers, row 0 at the floor.

@group(1) @binding(0) var<uniform> L: Level;

const GRAVITY: f32 = 9.81;
const CONFINEMENT: f32 = 8.0;
const WIND_PULL: f32 = 1.5;
const DRAG: f32 = 0.5;
const GAS_HEAT: f32 = 500.0;
const IGNITION: vec2f = vec2f(550.0, 850.0);
const BURN_RATE: f32 = 3.0;
const HEAT_OF_COMBUSTION: f32 = 4000.0;
const FLAME_HEAT: f32 = 1350.0;
const SOOTING: vec2f = vec2f(1100.0, 1500.0);
const SOOT_RATE: f32 = 3.0;
const SOOT_BURNING: vec2f = vec2f(1100.0, 1450.0);
const SOOT_BURN_RATE: f32 = 6.0;
const RADIATION: f32 = 1500.0;
const PLUME_HEAT: f32 = 100.0;
const MAX_HEAT: f32 = 2299.0;
const THINNEST: f32 = 1e-3;
const OMEGA: f32 = 0.8;

const HAS_DRAFT: u32 = 2u;
const SCREENED: u32 = 1u;

fn cell_at(off: u32, z: u32, k: u32) -> u32 { return off + z * G.cells + k; }
fn uface(off: u32, z: u32, k: u32) -> u32 { return off + z * G.uf + k; }
fn vface(off: u32, z: u32, k: u32) -> u32 { return off + z * G.vf + k; }

// Where the air at `p` was one step ago: half a step back at the velocity `vel` at
// the point, then a whole step at the velocity found there.
fn trace(z: u32, p: vec2f, vel: vec2f) -> vec2f {
  let c = G.dt / G.h;
  let mid = p - 0.5 * c * vel;
  let mu = G.mu + z * G.uf;
  let mv = G.mv + z * G.vf;
  return p - c * vec2f(sample_u(mu, mid), sample_v(mv, mid));
}

// Gusts through the open front: the room air the chimney draws in low down comes in
// stronger or weaker along the bed, see `gusts` in fire.wgsl.
fn inflow(i: u32, j: u32) -> f32 {
  let low = max(1.0 - (f32(j) + 0.5) / (0.4 * f32(G.ny)), 0.0);
  return mix(1.0, F[G.gust + G.nx + i], low);
}

// The draft and the gas's own flow together.
@compute @workgroup_size(256)
fn moving(@builtin(global_invocation_id) id: vec3u) {
  let z = id.y;
  let k = id.x;
  let f = S.draft_f;
  let draft = (G.flags & HAS_DRAFT) != 0u;
  if (k < G.uf) {
    var d = 0.0;
    if (draft) { d = mix(F[G.du0 + k], F[G.du1 + k], f) * inflow(min(k % (G.nx + 1u), G.nx - 1u), k / (G.nx + 1u)); }
    F[uface(G.mu, z, k)] = F[uface(G.u, z, k)] + d;
  }
  if (k < G.vf) {
    var d = 0.0;
    if (draft) { d = mix(F[G.dv0 + k], F[G.dv1 + k], f) * inflow(k % G.nx, k / G.nx); }
    F[vface(G.mv, z, k)] = F[vface(G.v, z, k)] + d;
  }
}

// Solid cells next to air take on the gas beside them, so gas that flows along a
// wall does not mix with the empty inside of the wall.
@compute @workgroup_size(8, 8)
fn rim(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  if (i >= G.nx || j >= G.ny) { return; }
  let nx = G.nx;
  let k = j * nx + i;
  if (F[G.air + k] > 0.0) { return; }
  var n = array<u32, 4>(0u, 0u, 0u, 0u);
  var count = 0u;
  if (i > 0u && F[G.air + k - 1u] > 0.0) { n[count] = k - 1u; count++; }
  if (i + 1u < nx && F[G.air + k + 1u] > 0.0) { n[count] = k + 1u; count++; }
  if (j > 0u && F[G.air + k - nx] > 0.0) { n[count] = k - nx; count++; }
  if (j + 1u < G.ny && F[G.air + k + nx] > 0.0) { n[count] = k + nx; count++; }
  if (count == 0u) { return; }
  let offs = array<u32, 4>(G.heat, G.fuel, G.soot, G.thin);
  for (var f = 0u; f < 4u; f++) {
    var sum = 0.0;
    for (var m = 0u; m < count; m++) { sum += F[offs[f] + n[m]]; }
    F[offs[f] + k] = sum / f32(count);
  }
}

// The velocity at the place a sample lives: exact on its own faces, the mean of the
// nearest faces of the other kind.
fn vel_u(z: u32, i: u32, j: u32) -> vec2f {
  let nx = G.nx;
  let mu = G.mu + z * G.uf;
  let mv = G.mv + z * G.vf;
  let l = select(i - 1u, 0u, i == 0u);
  let r = min(i, nx - 1u);
  return vec2f(
    F[mu + j * (nx + 1u) + i],
    0.25 * (F[mv + j * nx + l] + F[mv + j * nx + r] + F[mv + (j + 1u) * nx + l] + F[mv + (j + 1u) * nx + r]),
  );
}

fn vel_v(z: u32, i: u32, j: u32) -> vec2f {
  let nx = G.nx;
  let mu = G.mu + z * G.uf;
  let mv = G.mv + z * G.vf;
  let low = (j - 1u) * (nx + 1u);
  let high = min(j, G.ny - 1u) * (nx + 1u);
  return vec2f(
    0.25 * (F[mu + low + i] + F[mu + low + i + 1u] + F[mu + high + i] + F[mu + high + i + 1u]),
    F[mv + j * nx + i],
  );
}

fn vel_c(z: u32, i: u32, j: u32) -> vec2f {
  let nx = G.nx;
  let mu = G.mu + z * G.uf;
  let mv = G.mv + z * G.vf;
  return vec2f(
    0.5 * (F[mu + j * (nx + 1u) + i] + F[mu + j * (nx + 1u) + i + 1u]),
    0.5 * (F[mv + j * nx + i] + F[mv + (j + 1u) * nx + i]),
  );
}

// Where the air at `p` will be one step on: the trace back, run forward.
fn trace_on(z: u32, p: vec2f, vel: vec2f) -> vec2f {
  let c = G.dt / G.h;
  let mid = p + 0.5 * c * vel;
  let mu = G.mu + z * G.uf;
  let mv = G.mv + z * G.vf;
  return p + c * vec2f(sample_u(mu, mid), sample_v(mv, mid));
}

// The least and the most of the four points a lookup at (gx, gy) blends, or none when
// the lookup reaches past the grid.
fn spread4(base: u32, gx: f32, gy: f32, w: u32, h: u32) -> vec3f {
  if (gx < 0.0 || gy < 0.0 || gx >= f32(w - 1u) || gy >= f32(h - 1u)) { return vec3f(0.0, 0.0, 0.0); }
  let k = base + u32(gy) * w + u32(gx);
  let a = F[k];
  let b = F[k + 1u];
  let c = F[k + w];
  let d = F[k + w + 1u];
  return vec3f(min(min(a, b), min(c, d)), max(max(a, b), max(c, d)), 1.0);
}

// Transport is semi-Lagrangian, made second order by MacCormack's correction (Selle et
// al. 2008): the step back is run forward again, half its error is taken off, and the
// result is kept within the values it was blended from. First-order transport smears
// a flame by a few cells each step, and that smear, renewed at the same place every
// step, left a chain of beads up the fast flame columns, one per step.
override MAC: bool = true;

@compute @workgroup_size(8, 8)
fn advect_u(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  let z = id.z;
  let nx = G.nx;
  if (i > nx || j >= G.ny) { return; }
  let back = trace(z, vec2f(f32(i), f32(j) + 0.5), vel_u(z, i, j));
  let to = select(G.su, G.tu, MAC);
  F[uface(to, z, j * (nx + 1u) + i)] = sample_u(G.u + z * G.uf, back);
}

@compute @workgroup_size(8, 8)
fn advect_v(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  let z = id.z;
  let nx = G.nx;
  if (i >= nx || j > G.ny) { return; }
  let to = select(G.sv, G.tv, MAC);
  if (j == 0u) {
    F[vface(to, z, i)] = 0.0;
    return;
  }
  let back = trace(z, vec2f(f32(i) + 0.5, f32(j)), vel_v(z, i, j));
  F[vface(to, z, j * nx + i)] = sample_v(G.v + z * G.vf, back);
}

@compute @workgroup_size(8, 8)
fn advect_c(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  let z = id.z;
  let nx = G.nx;
  if (i >= nx || j >= G.ny) { return; }
  let back = trace(z, vec2f(f32(i) + 0.5, f32(j) + 0.5), vel_c(z, i, j));
  let k = j * nx + i;
  let zc = z * G.cells;
  let to = select(vec4u(G.s0, G.s1, G.s2, G.s3), vec4u(G.t0, G.t1, G.t2, G.t3), MAC);
  F[to.x + zc + k] = sample_c(G.heat + zc, back);
  F[to.y + zc + k] = sample_c(G.fuel + zc, back);
  F[to.z + zc + k] = sample_c(G.soot + zc, back);
  F[to.w + zc + k] = sample_c(G.thin + zc, back);
}

@compute @workgroup_size(8, 8)
fn mac_u(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  let z = id.z;
  let nx = G.nx;
  if (i > nx || j >= G.ny) { return; }
  let here = vec2f(f32(i), f32(j) + 0.5);
  let vel = vel_u(z, i, j);
  let k = uface(0u, z, j * (nx + 1u) + i);
  let hat = F[G.tu + k];
  let back = trace(z, here, vel);
  let r = spread4(G.u + z * G.uf, back.x, back.y - 0.5, nx + 1u, G.ny);
  var out = hat;
  if (r.z > 0.0) {
    let again = sample_u(G.tu + z * G.uf, trace_on(z, here, vel));
    out = clamp(hat + 0.5 * (F[G.u + k] - again), r.x, r.y);
  }
  F[G.su + k] = out;
}

@compute @workgroup_size(8, 8)
fn mac_v(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  let z = id.z;
  let nx = G.nx;
  if (i >= nx || j > G.ny) { return; }
  let k = vface(0u, z, j * nx + i);
  if (j == 0u) {
    F[G.sv + k] = 0.0;
    return;
  }
  let here = vec2f(f32(i) + 0.5, f32(j));
  let vel = vel_v(z, i, j);
  let hat = F[G.tv + k];
  let back = trace(z, here, vel);
  let r = spread4(G.v + z * G.vf, back.x - 0.5, back.y, nx, G.ny + 1u);
  var out = hat;
  if (r.z > 0.0) {
    let again = sample_v(G.tv + z * G.vf, trace_on(z, here, vel));
    out = clamp(hat + 0.5 * (F[G.v + k] - again), r.x, r.y);
  }
  F[G.sv + k] = out;
}

@compute @workgroup_size(8, 8)
fn mac_c(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  let z = id.z;
  let nx = G.nx;
  if (i >= nx || j >= G.ny) { return; }
  let here = vec2f(f32(i) + 0.5, f32(j) + 0.5);
  let vel = vel_c(z, i, j);
  let back = trace(z, here, vel);
  let on = trace_on(z, here, vel);
  let k = j * nx + i;
  let zc = z * G.cells;
  let src = array<u32, 4>(G.heat, G.fuel, G.soot, G.thin);
  let hats = array<u32, 4>(G.t0, G.t1, G.t2, G.t3);
  let outs = array<u32, 4>(G.s0, G.s1, G.s2, G.s3);
  for (var f = 0u; f < 4u; f++) {
    let hat = F[hats[f] + zc + k];
    let r = spread4(src[f] + zc, back.x - 0.5, back.y - 0.5, nx, G.ny);
    var out = hat;
    if (r.z > 0.0) {
      let again = sample_c(hats[f] + zc, on);
      out = clamp(hat + 0.5 * (F[src[f] + zc + k] - again), r.x, r.y);
    }
    F[outs[f] + zc + k] = out;
  }
}

// Heat, fuel and soot spread to the neighbouring cells of air at the thermal
// diffusivity of hot air. Pass 0 runs from the scratch fields into the fields and
// brings the thinning along, pass 1 back, pass 2 forth again.
override PASS: u32 = 0u;

@compute @workgroup_size(8, 8)
fn diffuse(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  let z = id.z;
  let nx = G.nx;
  if (i >= nx || j >= G.ny) { return; }
  let k = j * nx + i;
  let zc = z * G.cells;
  let air = G.air + zc;
  var src = array<u32, 3>(G.s0, G.s1, G.s2);
  var dst = array<u32, 3>(G.heat, G.fuel, G.soot);
  if (PASS == 1u) {
    src = array<u32, 3>(G.heat, G.fuel, G.soot);
    dst = array<u32, 3>(G.s0, G.s1, G.s2);
  }
  if (PASS == 0u) {
    F[G.thin + zc + k] = F[G.s3 + zc + k];
  }
  let a = F[air + k];
  for (var f = 0u; f < 3u; f++) {
    let b = src[f] + zc;
    let c = F[b + k];
    var flow = 0.0;
    if (i > 0u) { flow += F[air + k - 1u] * (F[b + k - 1u] - c); }
    if (i + 1u < nx) { flow += F[air + k + 1u] * (F[b + k + 1u] - c); }
    if (j > 0u) { flow += F[air + k - nx] * (F[b + k - nx] - c); }
    if (j + 1u < G.ny) { flow += F[air + k + nx] * (F[b + k + nx] - c); }
    F[dst[f] + zc + k] = c + G.diff_rate * a * flow;
  }
}

// Gas leaves the bed, ignites, burns, makes soot, glows, and cools.
@compute @workgroup_size(8, 8)
fn react(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  let z = id.z;
  let nx = G.nx;
  if (i >= nx || j >= G.ny) { return; }
  let k = j * nx + i;
  let zc = z * G.cells;
  let uo = G.u + z * G.uf;
  let vo = G.v + z * G.vf;
  let su = 0.5 * (F[uo + j * (nx + 1u) + i] + F[uo + j * (nx + 1u) + i + 1u]);
  let sv = 0.5 * (F[vo + j * nx + i] + F[vo + (j + 1u) * nx + i]);
  let speed = sqrt(su * su + sv * sv);

  var th = F[G.heat + zc + k];
  var f = F[G.fuel + zc + k];
  var s = F[G.soot + zc + k];
  var d = 1.0 - F[G.thin + zc + k];
  let release = F[G.rel + zc + k] * F[G.scalars];
  let embers = F[G.emb + zc + k];
  let air = F[G.air + zc + k];
  let puffing = F[G.puff + zc + k];

  let fresh = release * G.dt / (1.0 + release * G.dt);
  f += fresh * (1.0 - f);
  s -= fresh * s;
  d += fresh * (1.0 - d);
  th += fresh * max(GAS_HEAT - th, 0.0);
  th += min(embers * G.dt, 1.0) * max(GAS_HEAT - th, 0.0);

  let rate = BURN_RATE * G.dt * smoothstep2(IGNITION.x, IGNITION.y, AMBIENT + th);
  let burned = f * rate / (1.0 + rate);
  f -= burned;
  let near = min(th / FLAME_HEAT, 1.0);
  let heated = HEAT_OF_COMBUSTION * burned * (1.0 - near * near * near);
  th += heated;
  let plume = th / (th + PLUME_HEAT);
  var gust = 1.0;
  if ((G.flags & SCREENED) != 0u) { gust = F[G.gust + i]; }
  let entrained = max(G.entrainment * speed + puffing, 0.0) * gust;
  F[G.swell + zc + k] = air * (release + d * G.expansion * heated / (G.dt * (AMBIENT + th)) + entrained * plume);

  let t = AMBIENT + th;
  let formed = f * min(SOOT_RATE * G.dt * smoothstep2(SOOTING.x, SOOTING.y, t), 1.0);
  f -= formed;
  s += d * formed;
  s -= s * min(SOOT_BURN_RATE * G.dt * (1.0 - f) * smoothstep2(SOOT_BURNING.x, SOOT_BURNING.y, t), 1.0);

  let glow = (t * 1e-3) * (t * 1e-3);
  th -= RADIATION * G.dt * s / d * (glow * glow - 0.0081);

  let keep = (1.0 - min(entrained * G.dt, 0.5)) * air;
  F[G.heat + zc + k] = clamp(th * keep, 0.0, MAX_HEAT);
  F[G.fuel + zc + k] = clamp(f * keep, 0.0, 1.0);
  F[G.soot + zc + k] = clamp(s * keep, 0.0, 1.0);
  F[G.thin + zc + k] = 1.0 - d;
  F[G.burn + zc + k] = air * d * burned / G.dt;
}

// Hot gas rises at gravity times (T - T_room) / T_room, as far as it fills the depth.
@compute @workgroup_size(8, 8)
fn lift(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  let z = id.z;
  let nx = G.nx;
  if (i >= nx || j == 0u || j > G.ny) { return; }
  let zc = z * G.cells;
  let low = (j - 1u) * nx + i;
  let high = min(j, G.ny - 1u) * nx + i;
  let a = F[G.heat + zc + low] * (1.0 - F[G.thin + zc + low]);
  let b = F[G.heat + zc + high] * (1.0 - F[G.thin + zc + high]);
  let k = vface(G.v, z, j * nx + i);
  F[k] += G.dt * GRAVITY * 0.5 * (a + b) / AMBIENT;
}

fn cell_u(z: u32, i: u32, j: u32) -> f32 {
  let b = G.u + z * G.uf + j * (G.nx + 1u) + i;
  return 0.5 * (F[b] + F[b + 1u]);
}

fn cell_v(z: u32, i: u32, j: u32) -> f32 {
  let b = G.v + z * G.vf + j * G.nx + i;
  return 0.5 * (F[b] + F[b + G.nx]);
}

@compute @workgroup_size(8, 8)
fn curl(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  let z = id.z;
  if (i >= G.nx || j >= G.ny) { return; }
  var c = 0.0;
  if (i >= 1u && i + 1u < G.nx && j >= 1u && j + 1u < G.ny) {
    c = ((cell_v(z, i + 1u, j) - cell_v(z, i - 1u, j)) - (cell_u(z, i, j + 1u) - cell_u(z, i, j - 1u))) * (0.5 / G.h);
  }
  F[cell_at(G.s0, z, j * G.nx + i)] = c;
}

// Vorticity confinement's force on cell (i, j): spins up the eddies of the hot gas to
// make up for the grid's damping.
fn confine(z: u32, i: u32, j: u32) -> vec2f {
  if (i < 2u || i + 2u >= G.nx || j < 2u || j + 2u >= G.ny) { return vec2f(0.0); }
  let nx = G.nx;
  let b = G.s0 + z * G.cells + j * nx + i;
  let gx = abs(F[b + 1u]) - abs(F[b - 1u]);
  let gy = abs(F[b + nx]) - abs(F[b - nx]);
  let len = sqrt(gx * gx + gy * gy) + 1e-6;
  let th = F[G.heat + z * G.cells + j * nx + i];
  let hot = th / (th + PLUME_HEAT);
  let gain = CONFINEMENT * G.h * hot * F[b] / len;
  return vec2f(gain * gy, -gain * gx);
}

fn psi(i: u32, j: u32) -> f32 {
  if (j >= G.eddy_top) { return 0.0; }
  return F[G.psi + j * (G.nx + 1u) + i];
}

var<workgroup> row_sum: array<f32, 256>;

// The horizontal faces of one row: confinement, the room's wind on the row as a whole,
// drag, the stirring of restless air, and the walls.
@compute @workgroup_size(256)
fn finish_u(@builtin(local_invocation_id) lid: vec3u, @builtin(workgroup_id) wid: vec3u) {
  let j = wid.x;
  let z = wid.y;
  let nx = G.nx;
  let row = G.u + z * G.uf + j * (nx + 1u);
  var sum = 0.0;
  for (var i = lid.x; i <= nx; i += 256u) {
    var u = F[row + i];
    if (i >= 1u && i < nx) {
      u += G.dt * 0.5 * (confine(z, i - 1u, j).x + confine(z, i, j).x);
    }
    F[row + i] = u;
    sum += u;
  }
  row_sum[lid.x] = sum;
  workgroupBarrier();
  for (var s = 128u; s > 0u; s >>= 1u) {
    if (lid.x < s) { row_sum[lid.x] += row_sum[lid.x + s]; }
    workgroupBarrier();
  }
  let mean = row_sum[0] / f32(nx + 1u);
  let height = (f32(j) + 0.5) / f32(G.ny);
  let target_speed = S.wind0 + (S.wind1 - S.wind0) * height;
  let push = G.dt * WIND_PULL * (target_speed - mean);
  let keep = 1.0 - DRAG * G.dt;
  let gain = G.dt / G.h;
  for (var i = lid.x; i <= nx; i += 256u) {
    var u = (F[row + i] + push) * keep;
    u += gain * (psi(i, j + 1u) - psi(i, j));
    F[row + i] = u * F[G.open_u + z * G.uf + j * (nx + 1u) + i];
  }
}

@compute @workgroup_size(8, 8)
fn finish_v(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  let z = id.z;
  let nx = G.nx;
  if (i >= nx || j > G.ny) { return; }
  let k = vface(G.v, z, j * nx + i);
  var v = F[k];
  if (j >= 1u && j < G.ny) {
    v += G.dt * 0.5 * (confine(z, i, j - 1u).y + confine(z, i, j).y);
  }
  v *= 1.0 - DRAG * G.dt;
  if (j >= 1u && j < G.ny) {
    v -= (G.dt / G.h) * (psi(i + 1u, j) - psi(i, j));
  }
  F[k] = v * F[vface(G.open_v, z, j * nx + i)];
}

// ---- Pressure: multigrid V-cycles on padded levels, as pressure.rs. ----

fn lv(off: u32, z: u32, k: u32) -> u32 { return off + z * L.pc + k; }

fn mirror(w: f32) -> f32 { return 1.0 - 2.0 * w; }

// The pressure at padded (pi, pj) of a level, with the ghost cells set so an open
// outer face sees ambient pressure and a wall sees no gradient.
fn ghosted(q: u32, w: u32, e: u32, s: u32, n: u32, nx: u32, ny: u32, stride: u32, pi: u32, pj: u32) -> f32 {
  let ci = clamp(pi, 1u, nx);
  let cj = clamp(pj, 1u, ny);
  var x = F[q + cj * stride + ci];
  if (pi == 0u) { x *= mirror(F[w + cj * stride + 1u]); }
  if (pi == nx + 1u) { x *= mirror(F[e + cj * stride + nx]); }
  if (pj == 0u) { x *= mirror(F[s + stride + ci]); }
  if (pj == ny + 1u) { x *= mirror(F[n + ny * stride + ci]); }
  return x;
}

@compute @workgroup_size(8, 8)
fn divergence(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  let z = id.z;
  let nx = L.nx;
  if (i >= nx || j >= L.ny) { return; }
  let u = L.u + z * G.uf + j * (nx + 1u);
  let v = L.v + z * G.vf;
  let out = F[u + i + 1u] - F[u + i] + F[v + (j + 1u) * nx + i] - F[v + j * nx + i];
  F[lv(L.b, z, (j + 1u) * L.stride + i + 1u)] = out - F[L.swell + z * G.cells + j * nx + i] * G.h;
}

override PING: bool = true;

@compute @workgroup_size(8, 8)
fn smooth_q(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  let z = id.z;
  if (i >= L.nx || j >= L.ny) { return; }
  let s = L.stride;
  let k = (j + 1u) * s + i + 1u;
  var src = L.q;
  var dst = L.scr;
  if (!PING) { src = L.scr; dst = L.q; }
  let q = src + z * L.pc;
  let jac = (F[lv(L.w, z, k)] * F[q + k - 1u] + F[lv(L.e, z, k)] * F[q + k + 1u]
    + F[lv(L.s, z, k)] * F[q + k - s] + F[lv(L.n, z, k)] * F[q + k + s] - F[lv(L.b, z, k)]) * F[lv(L.inv, z, k)];
  let c = F[q + k];
  F[dst + z * L.pc + k] = c + OMEGA * (jac - c);
}

fn residual_at(z: u32, i: u32, j: u32) -> f32 {
  let s = L.stride;
  let k = (j + 1u) * s + i + 1u;
  let q = L.q + z * L.pc;
  let lap = F[lv(L.w, z, k)] * F[q + k - 1u] + F[lv(L.e, z, k)] * F[q + k + 1u]
    + F[lv(L.s, z, k)] * F[q + k - s] + F[lv(L.n, z, k)] * F[q + k + s] - F[lv(L.diag, z, k)] * F[q + k];
  return F[lv(L.b, z, k)] - lap;
}

// The coarse right-hand side is the sum of the four fine residuals it covers.
@compute @workgroup_size(8, 8)
fn restrict_q(@builtin(global_invocation_id) id: vec3u) {
  let ic = id.x;
  let jc = id.y;
  let z = id.z;
  if (ic >= L.cnx || jc >= L.cny) { return; }
  let sum = residual_at(z, 2u * ic, 2u * jc) + residual_at(z, 2u * ic + 1u, 2u * jc)
    + residual_at(z, 2u * ic, 2u * jc + 1u) + residual_at(z, 2u * ic + 1u, 2u * jc + 1u);
  let k = (jc + 1u) * L.cstride + ic + 1u;
  F[L.cb + z * L.cpc + k] = sum;
  F[L.cq + z * L.cpc + k] = 0.0;
}

// Each fine cell takes the error of the coarse cell it lies in and of the three
// nearest beside it.
@compute @workgroup_size(8, 8)
fn prolong(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  let z = id.z;
  if (i >= L.nx || j >= L.ny) { return; }
  let zc = z * L.cpc;
  let row = j / 2u + 1u;
  let beside = select(row + 1u, row - 1u, j % 2u == 0u);
  let c = i / 2u + 1u;
  let o = select(c + 1u, c - 1u, i % 2u == 0u);
  let q = L.cq + zc;
  let w = L.cw + zc;
  let e = L.ce + zc;
  let s = L.cs + zc;
  let n = L.cn + zc;
  let near_c = ghosted(q, w, e, s, n, L.cnx, L.cny, L.cstride, c, row);
  let near_o = ghosted(q, w, e, s, n, L.cnx, L.cny, L.cstride, o, row);
  let far_c = ghosted(q, w, e, s, n, L.cnx, L.cny, L.cstride, c, beside);
  let far_o = ghosted(q, w, e, s, n, L.cnx, L.cny, L.cstride, o, beside);
  let k = lv(L.q, z, (j + 1u) * L.stride + i + 1u);
  F[k] += 0.5625 * near_c + 0.1875 * (near_o + far_c) + 0.0625 * far_o;
}

// The coarsest level, small enough for one workgroup: `sweeps` Jacobi sweeps in
// workgroup memory.
const COARSE_MOST: u32 = 1600u;
var<workgroup> cq0: array<f32, COARSE_MOST>;
var<workgroup> cq1: array<f32, COARSE_MOST>;

@compute @workgroup_size(256)
fn coarse_solve(@builtin(local_invocation_id) lid: vec3u, @builtin(workgroup_id) wid: vec3u) {
  let z = wid.z;
  let s = L.stride;
  for (var k = lid.x; k < L.pc; k += 256u) {
    cq0[k] = F[lv(L.q, z, k)];
    cq1[k] = 0.0;
  }
  workgroupBarrier();
  let cells = L.nx * L.ny;
  for (var sweep = 0u; sweep < L.sweeps; sweep += 2u) {
    for (var c = lid.x; c < cells; c += 256u) {
      let k = (c / L.nx + 1u) * s + c % L.nx + 1u;
      let jac = (F[lv(L.w, z, k)] * cq0[k - 1u] + F[lv(L.e, z, k)] * cq0[k + 1u]
        + F[lv(L.s, z, k)] * cq0[k - s] + F[lv(L.n, z, k)] * cq0[k + s] - F[lv(L.b, z, k)]) * F[lv(L.inv, z, k)];
      cq1[k] = cq0[k] + OMEGA * (jac - cq0[k]);
    }
    workgroupBarrier();
    for (var c = lid.x; c < cells; c += 256u) {
      let k = (c / L.nx + 1u) * s + c % L.nx + 1u;
      let jac = (F[lv(L.w, z, k)] * cq1[k - 1u] + F[lv(L.e, z, k)] * cq1[k + 1u]
        + F[lv(L.s, z, k)] * cq1[k - s] + F[lv(L.n, z, k)] * cq1[k + s] - F[lv(L.b, z, k)]) * F[lv(L.inv, z, k)];
      cq0[k] = cq1[k] + OMEGA * (jac - cq1[k]);
    }
    workgroupBarrier();
  }
  for (var k = lid.x; k < L.pc; k += 256u) {
    F[lv(L.q, z, k)] = cq0[k];
  }
}

fn q0(z: u32, pi: u32, pj: u32) -> f32 {
  let b = z * L.pc;
  return ghosted(L.q + b, L.w + b, L.e + b, L.s + b, L.n + b, L.nx, L.ny, L.stride, pi, pj);
}

// Removes the pressure gradient from the flow, through the open faces.
@compute @workgroup_size(8, 8)
fn gradient_u(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  let z = id.z;
  let nx = L.nx;
  if (i > nx || j >= L.ny) { return; }
  let k = j * (nx + 1u) + i;
  let open = F[L.open_u + z * G.uf + k];
  F[L.u + z * G.uf + k] -= open * (q0(z, i + 1u, j + 1u) - q0(z, i, j + 1u));
}

@compute @workgroup_size(8, 8)
fn gradient_v(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  let z = id.z;
  let nx = L.nx;
  if (i >= nx || j > L.ny) { return; }
  let close_top = (L.coarse & 2u) != 0u;
  if (close_top && j == L.ny) { return; }
  let k = j * nx + i;
  let open = F[L.open_v + z * G.vf + k];
  F[L.v + z * G.vf + k] -= open * (q0(z, i + 1u, j + 1u) - q0(z, i + 1u, j));
}

// The gas narrows across the depth where the pressure draws room air in from in front
// and behind, and widens where it pushes gas out there. It keeps its own heat and fuel.
@compute @workgroup_size(8, 8)
fn neck(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  if (i >= G.nx || j >= G.ny) { return; }
  let k = j * G.nx + i;
  let pk = (j + 1u) * L.stride + i + 1u;
  var drawn = 0.0;
  if (F[L.diag + pk] > 0.0) { drawn = -L.leak * F[L.q + pk] / G.h; }
  let th = F[G.heat + k];
  let x = th / (th + PLUME_HEAT) * drawn * G.dt;
  let d = 1.0 - F[G.thin + k];
  var r = select(1.0 - x, 1.0 / (1.0 + x), x > 0.0);
  r = min(r, 1.0 / d);
  F[G.thin + k] = 1.0 - max(d * r, THINNEST);
  F[G.soot + k] *= r;
}

// Face weights of a level: the finest from the open faces, each coarser one from the
// level below, then the diagonal with the ambient pressure past the open outer faces.
@compute @workgroup_size(8, 8)
fn weights0(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  let z = id.z;
  let nx = L.nx;
  if (i >= nx || j >= L.ny) { return; }
  let k = (j + 1u) * L.stride + i + 1u;
  let ou = L.open_u + z * G.uf + j * (nx + 1u);
  let ov = L.open_v + z * G.vf;
  F[lv(L.w, z, k)] = F[ou + i];
  F[lv(L.e, z, k)] = F[ou + i + 1u];
  F[lv(L.s, z, k)] = F[ov + j * nx + i];
  var north = F[ov + (j + 1u) * nx + i];
  if ((L.coarse & 2u) != 0u && j + 1u == L.ny) { north = 0.0; }
  F[lv(L.n, z, k)] = north;
}

@compute @workgroup_size(8, 8)
fn coarsen(@builtin(global_invocation_id) id: vec3u) {
  let ic = id.x;
  let jc = id.y;
  let z = id.z;
  if (ic >= L.cnx || jc >= L.cny) { return; }
  let s = L.stride;
  let i0 = 2u * ic;
  let i1 = min(2u * ic + 1u, L.nx - 1u);
  let j0 = 2u * jc;
  let j1 = min(2u * jc + 1u, L.ny - 1u);
  let at = vec4u((j0 + 1u) * s + i0 + 1u, (j1 + 1u) * s + i0 + 1u, (j0 + 1u) * s + i1 + 1u, (j1 + 1u) * s + i1 + 1u);
  let k = (jc + 1u) * L.cstride + ic + 1u;
  let zc = z * L.cpc;
  F[L.cw + zc + k] = 0.5 * (F[lv(L.w, z, at.x)] + F[lv(L.w, z, at.y)]);
  F[L.ce + zc + k] = 0.5 * (F[lv(L.e, z, at.z)] + F[lv(L.e, z, at.w)]);
  F[L.cs + zc + k] = 0.5 * (F[lv(L.s, z, at.x)] + F[lv(L.s, z, at.z)]);
  F[L.cn + zc + k] = 0.5 * (F[lv(L.n, z, at.y)] + F[lv(L.n, z, at.w)]);
}

@compute @workgroup_size(8, 8)
fn finish_weights(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  let z = id.z;
  if (i >= L.nx || j >= L.ny) { return; }
  let k = (j + 1u) * L.stride + i + 1u;
  let w = F[lv(L.w, z, k)];
  let e = F[lv(L.e, z, k)];
  let s = F[lv(L.s, z, k)];
  let n = F[lv(L.n, z, k)];
  var diag = w + e + s + n;
  if (i == 0u) { diag += w; }
  if (i == L.nx - 1u) { diag += e; }
  if (j == 0u) { diag += s; }
  if (j == L.ny - 1u) { diag += n; }
  if (diag > 0.0) { diag += L.leak; }
  F[lv(L.diag, z, k)] = diag;
  F[lv(L.inv, z, k)] = select(0.0, 1.0 / diag, diag > 0.0);
}

// A fresh pressure, as a new solver starts from.
@compute @workgroup_size(256)
fn zero_q(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= L.pc) { return; }
  F[lv(L.q, id.y, id.x)] = 0.0;
  F[lv(L.scr, id.y, id.x)] = 0.0;
}

// Momentum diffuses through the gas as heat does. The terminal's coarse grid got this
// much damping from its own numerical diffusion; a finer grid gets too little, and the
// eddies it then holds spin up under confinement. Pass 0 takes the transported flow
// from the scratch faces, and the passes go back and forth from there, as `diffuse`.
@compute @workgroup_size(8, 8)
fn viscous(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  let z = id.z;
  let nx = G.nx;
  let ny = G.ny;
  var su = G.su;
  var du = G.u;
  var sv = G.sv;
  var dv = G.v;
  if (PASS == 1u) {
    su = G.u;
    du = G.su;
    sv = G.v;
    dv = G.sv;
  }
  let r = G.visc_rate;
  if (i <= nx && j < ny) {
    let w = nx + 1u;
    let k = j * w + i;
    let b = su + z * G.uf;
    let o = G.open_u + z * G.uf;
    let c = F[b + k];
    var flow = 0.0;
    if (i > 0u) { flow += F[o + k - 1u] * (F[b + k - 1u] - c); }
    if (i < nx) { flow += F[o + k + 1u] * (F[b + k + 1u] - c); }
    if (j > 0u) { flow += F[o + k - w] * (F[b + k - w] - c); }
    if (j + 1u < ny) { flow += F[o + k + w] * (F[b + k + w] - c); }
    F[du + z * G.uf + k] = c + r * F[o + k] * flow;
  }
  if (i < nx && j <= ny) {
    let k = j * nx + i;
    let b = sv + z * G.vf;
    let o = G.open_v + z * G.vf;
    let c = F[b + k];
    var flow = 0.0;
    if (i > 0u) { flow += F[o + k - 1u] * (F[b + k - 1u] - c); }
    if (i + 1u < nx) { flow += F[o + k + 1u] * (F[b + k + 1u] - c); }
    if (j > 0u) { flow += F[o + k - nx] * (F[b + k - nx] - c); }
    if (j < ny) { flow += F[o + k + nx] * (F[b + k + nx] - c); }
    F[dv + z * G.vf + k] = c + r * F[o + k] * flow;
  }
}
