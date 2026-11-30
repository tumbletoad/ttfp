// The parts of src/fire/ around the solver: the wood's gas and the embers' heat
// (life.rs), the side views that puff the fire (side.rs), the hearth laid into the
// grid, the chimney's draft, and a resize that keeps the fire burning.

struct Lay {
  throat0: u32, throat1: u32, seal_from: u32, mode: u32,
  draw_top: f32, slices: u32, first: i32, draw: f32,
}

@group(1) @binding(0) var<uniform> Y: Lay;

fn scn(i: u32) -> f32 { return X[i]; }

const FIRE_EDGE: f32 = 0.08;
const WANDER: f32 = 0.05;
const VENT_SLANT: f32 = 0.6;
const VENT_SPACING: f32 = 0.06;
const PATCH_SPACING: f32 = 0.12;
const PATCH_SWING: f32 = 1.5;
const PUFF_SPACING: f32 = 0.04;
const VENT_BIAS: f32 = 0.5;
const VENT_RAMP: f32 = 0.4;
const SMOULDERING_AIR: f32 = 1.0;
const EMBER_RATE: f32 = 12.0;
const MOST_GATHERED: f32 = 20.0;
const DEPTH: f32 = 0.25;

// The side views, as side.rs.
const CELL: f32 = 0.0125;
const ACROSS: u32 = 40u;
const UP: u32 = 36u;
const SIDE_VENTS: u32 = 4u;
const FRONT: u32 = 10u;
const BACK: u32 = 30u;
const STRETCH: f32 = 0.25;
const MEMORY: f32 = 2.0;
const SHARE: f32 = 0.2;
const STEADY: f32 = 0.125;
const FULL: f32 = 0.25;
const COLD: f32 = 1.0;
const STAT_LEN: u32 = 80u;
const MOST_SLICES: u32 = 32u;

// Where the totals keep their numbers.
const SCALE: u32 = 0u;
const SHARES: u32 = 1u;
const WHOLE: u32 = 2u;
const FLOW: u32 = 3u;
const INFLOW: u32 = 4u;
const TOTAL_SHARE: u32 = 8u;
const TOTAL_EMBERS: u32 = 9u;
const STRETCHES: u32 = 16u;

fn key(n: u32) -> vec2u {
  let v = S.keys[n / 2u];
  if (n % 2u == 0u) { return v.xy; }
  return v.zw;
}

fn draft_speed(i: u32, j: u32) -> f32 {
  let nx = G.nx;
  let a = j * (nx + 1u) + i;
  let b = j * nx + i;
  let f = S.draft_f;
  let u = 0.5 * (mix(F[G.du0 + a], F[G.du1 + a], f) + mix(F[G.du0 + a + 1u], F[G.du1 + a + 1u], f));
  let v = 0.5 * (mix(F[G.dv0 + b], F[G.dv1 + b], f) + mix(F[G.dv0 + b + nx], F[G.dv1 + b + nx], f));
  return sqrt(u * u + v * v);
}

// The stream function of the eddies of restless air near the bed.
@compute @workgroup_size(8, 8)
fn eddies(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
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
  let rise = min(f32(j) * G.h / 0.4, 1.0);
  let sway = SWAY * S.gust_amp * noise_t(key(4u), xm / 0.4 + 31.0, S.gust1_i, S.gust1_f) * sin(3.14159265 * rise);
  F[G.psi + j * (G.nx + 1u) + i] = gain * n + sway;
}

// The room air the chimney draws in through the open front is never steady: gusts of
// a few tenths of a second to a few seconds, of every size along the bed, that come
// and go in strength. Each column keeps how much more or less air its gas mixes in,
// and how much more or less of the draft comes in low down.
const SWAY: f32 = 0.015;
const GUST_MIX: f32 = 0.6;
const GUST_INFLOW: f32 = 0.8;

@compute @workgroup_size(64)
fn gusts(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= G.nx) { return; }
  let x = (f32(i) + 0.5 - 0.5 * f32(G.nx)) * G.h;
  let g = 0.35 * noise_t(key(4u), x / 0.15, S.gust0_i, S.gust0_f)
    + 0.45 * noise_t(key(4u), x / 0.4 + 31.0, S.gust1_i, S.gust1_f)
    + 0.6 * noise_t(key(4u), x / 1.0 + 77.0, S.gust2_i, S.gust2_f);
  let e = S.gust_amp * g;
  F[G.gust + i] = exp(GUST_MIX * e);
  F[G.gust + G.nx + i] = max(1.0 + GUST_INFLOW * e, 0.2);
}

var<workgroup> sums: array<vec4f, 64>;

// The gas the wood gives off and the embers' heat, column by column, with each
// column's totals. The whole fire heats the wood, so `totals` scales the gas of all
// sources together to the weather's, and only its share among them wanders.
@compute @workgroup_size(64)
fn sources(@builtin(local_invocation_id) lid: vec3u, @builtin(workgroup_id) wid: vec3u) {
  let i = wid.x;
  let nx = G.nx;
  let h = G.h;
  let x = (f32(i) + 0.5 - 0.5 * f32(nx)) * h;
  let lit = smooth01((S.reach - abs(x)) / FIRE_EDGE);
  var sum = vec4f(0.0);
  for (var j = lid.x; j < G.band; j += 64u) {
    let k = j * nx + i;
    let gas = mix(F[G.was_gas + k], F[G.src_gas + k], S.handover);
    let warm = mix(F[G.was_heat + k], F[G.src_heat + k], S.handover);
    if (F[G.air + k] == 0.0 || (gas == 0.0 && warm == 0.0)) {
      F[G.rel + k] = 0.0;
      F[G.emb + k] = 0.0;
      continue;
    }
    // The patterns of the wood's gas slide slowly along the bed and stretch, so the hot
    // spots wander over the logs and no spot replays itself.
    let xs = x + VENT_SLANT * (f32(j) + 0.5) * h + S.wander + WANDER * noise_t(key(5u), x / 0.3, S.vent_ti, S.vent_tf);
    let patchy = noise_t(key(0u), xs / PATCH_SPACING, S.patch_ti, S.patch_tf);
    let vent = noise_t(key(1u), xs / VENT_SPACING + S.drift, S.vent_ti, S.vent_tf);
    let puff = noise_t(key(2u), xs / PUFF_SPACING, S.puff_ti, S.puff_tf);
    let open = smooth01((vent + 0.3 * puff + VENT_BIAS) / VENT_RAMP);
    var fed = 1.0;
    if (S.flaming < 1.0) {
      let a = draft_speed(i, j);
      fed = S.flaming + (1.0 - S.flaming) * a / (a + SMOULDERING_AIR);
    }
    let share = lit * open * exp(PATCH_SWING * patchy) * gas * fed;
    let embers = lit * EMBER_RATE * warm;
    F[G.rel + k] = share;
    F[G.emb + k] = embers;
    sum += vec4f(share, lit * gas, max(embers, 0.0), select(0.0, 1.0, embers > 0.0));
  }
  sums[lid.x] = sum;
  workgroupBarrier();
  for (var s = 32u; s > 0u; s >>= 1u) {
    if (lid.x < s) { sums[lid.x] += sums[lid.x + s]; }
    workgroupBarrier();
  }
  if (lid.x == 0u) {
    let c = G.colsum + 4u * i;
    F[c] = sums[0].x;
    F[c + 1u] = sums[0].y;
    F[c + 2u] = sums[0].z;
    F[c + 3u] = sums[0].w;
  }
}

var<workgroup> part: array<vec4f, 256>;

// The fire's totals: the scale of the gas, the gas and the heat of each stretch for
// the side views, and the running sums over the columns that sparks are picked by.
@compute @workgroup_size(256)
fn totals(@builtin(local_invocation_id) lid: vec3u) {
  let nx = G.nx;
  let t = lid.x;
  let chunk = (nx + 255u) / 256u;
  let lo = min(t * chunk, nx);
  let hi = min(lo + chunk, nx);
  var mine = vec4f(0.0);
  for (var i = lo; i < hi; i++) {
    let c = G.colsum + 4u * i;
    mine += vec4f(F[c], F[c + 1u], F[c + 2u], 0.0);
  }
  part[t] = mine;
  workgroupBarrier();
  // An inclusive scan of the chunks, Hillis and Steele.
  for (var off = 1u; off < 256u; off <<= 1u) {
    var add = vec4f(0.0);
    if (t >= off) { add = part[t - off]; }
    workgroupBarrier();
    part[t] += add;
    workgroupBarrier();
  }
  let total = part[255];
  var run = vec4f(0.0);
  if (t > 0u) { run = part[t - 1u]; }
  let cdf = G.colsum + 4u * nx;
  for (var i = lo; i < hi; i++) {
    let c = G.colsum + 4u * i;
    run += vec4f(F[c], 0.0, F[c + 2u], 0.0);
    F[cdf + 2u * i] = run.x;
    F[cdf + 2u * i + 1u] = run.z;
  }
  let scale = S.release * S.vents / max(max(total.x, total.y / MOST_GATHERED), 1e-9);
  if (t == 0u) {
    F[G.scalars + SCALE] = scale;
    F[G.scalars + SHARES] = total.x;
    F[G.scalars + WHOLE] = total.y;
    F[G.scalars + FLOW] = scale * total.x * G.h * G.h;
    F[G.scalars + TOTAL_SHARE] = total.x;
    F[G.scalars + TOTAL_EMBERS] = total.z;
  }
  // Each stretch of bed as long as the fire is deep, for its side view.
  if (t < S.slices) {
    let n = f32(i32(t) + S.first);
    let x0 = (n - 0.5) * STRETCH;
    let x1 = (n + 0.5) * STRETCH;
    let h = G.h;
    let c0 = u32(clamp(ceil(x0 / h + 0.5 * f32(nx) - 0.5), 0.0, f32(nx)));
    let c1 = u32(clamp(ceil(x1 / h + 0.5 * f32(nx) - 0.5), 0.0, f32(nx)));
    var s = vec3f(0.0);
    for (var i = c0; i < c1; i++) {
      let c = G.colsum + 4u * i;
      s += vec3f(F[c], F[c + 2u], F[c + 3u]);
    }
    let o = G.scalars + STRETCHES + 4u * t;
    F[o] = s.x * scale;
    F[o + 1u] = s.y;
    F[o + 2u] = s.z;
  }
}

var<workgroup> relit: u32;

// Each side view burns on the gas its stretch gives off. A side view that has gone
// cold starts again from still air when its stretch is lit again.
@compute @workgroup_size(64)
fn feed_sides(@builtin(local_invocation_id) lid: vec3u, @builtin(workgroup_id) wid: vec3u) {
  let z = wid.x;
  let o = G2.scalars + STRETCHES + 4u * z;
  let gas = F2[o] * G2.h * G2.h * DEPTH;
  let heat = F2[o + 1u] / max(F2[o + 2u], 1.0);
  let st = G.stats + z * STAT_LEN;
  let burning = gas > 0.0;
  if (lid.x == 0u) { relit = select(0u, 1u, F[st + 2u * UP + 2u] > 0.5 && burning); }
  if (workgroupUniformLoad(&relit) == 1u) {
    for (var k = lid.x; k < G.uf; k += 64u) { F[G.u + z * G.uf + k] = 0.0; }
    for (var k = lid.x; k < G.vf; k += 64u) { F[G.v + z * G.vf + k] = 0.0; }
    let zc = z * G.cells;
    for (var k = lid.x; k < G.cells; k += 64u) {
      F[G.heat + zc + k] = 0.0;
      F[G.fuel + zc + k] = 0.0;
      F[G.soot + zc + k] = 0.0;
      F[G.thin + zc + k] = 0.0;
      F[G.burn + zc + k] = 0.0;
    }
    for (var k = lid.x; k < 2u * UP; k += 64u) { F[st + k] = 0.0; }
    if (lid.x == 0u) {
      F[st + 2u * UP + 1u] = 0.0;
      F[st + 2u * UP + 2u] = 0.0;
    }
  }
  if (lid.x == 0u) {
    F[st + 2u * UP] = gas;
    F[st + 2u * UP + 3u] = select(0.0, 1.0, burning);
  }
  let release = gas / (f32(SIDE_VENTS * (BACK - FRONT)) * CELL * CELL * STRETCH);
  let embers = select(0.0, heat, burning);
  for (var c = lid.x; c < SIDE_VENTS * (BACK - FRONT); c += 64u) {
    let k = z * G.cells + (c / (BACK - FRONT)) * ACROSS + FRONT + c % (BACK - FRONT);
    F[G.rel + k] = release;
    F[G.emb + k] = embers;
  }
}

var<workgroup> hottest: array<f32, 64>;

// The air each side view draws in through the fire's front and back at each height,
// and its mean over a few puffs. A side view with no gas that has cooled is cold.
@compute @workgroup_size(64)
fn side_stats(@builtin(local_invocation_id) lid: vec3u, @builtin(workgroup_id) wid: vec3u) {
  let z = wid.x;
  let st = G.stats + z * STAT_LEN;
  let steps = F[st + 2u * UP + 1u] + 1.0;
  let keep = max(DT / MEMORY, 1.0 / steps);
  for (var j = lid.x; j < UP; j += 64u) {
    let row = G.u + z * G.uf + j * (ACROSS + 1u);
    let drawn = (F[row + FRONT] - F[row + BACK]) / DEPTH;
    F[st + j] = drawn;
    F[st + UP + j] += keep * (drawn - F[st + UP + j]);
  }
  var most = 0.0;
  for (var k = lid.x; k < G.cells; k += 64u) {
    most = max(most, F[G.heat + z * G.cells + k]);
  }
  hottest[lid.x] = most;
  workgroupBarrier();
  for (var s = 32u; s > 0u; s >>= 1u) {
    if (lid.x < s) { hottest[lid.x] = max(hottest[lid.x], hottest[lid.x + s]); }
    workgroupBarrier();
  }
  if (lid.x == 0u) {
    F[st + 2u * UP + 1u] = steps;
    let burning = F[st + 2u * UP + 3u] > 0.5;
    if (!burning && hottest[0] < COLD) { F[st + 2u * UP + 2u] = 1.0; }
  }
}

fn shown(above: f32) -> f32 {
  let top = f32(UP) * CELL;
  let rise = (above - STEADY) / (FULL - STEADY);
  let fade = (top - above) / (0.25 * top);
  return clamp(min(rise, fade), 0.0, 1.0);
}

fn swing(z: u32, r: f32) -> f32 {
  let st = G2.stats + z * STAT_LEN;
  if (F2[st + 2u * UP + 3u] < 0.5) { return 0.0; }
  let low = min(u32(r), UP - 2u);
  let a = F2[st + low] - F2[st + UP + low];
  let b = F2[st + low + 1u] - F2[st + UP + low + 1u];
  return a + (r - f32(low)) * (b - a);
}

// The air the fire's puffing adds to the front view from in front and behind.
@compute @workgroup_size(8, 8)
fn puffing(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  if (i >= G.nx || j >= G.ny) { return; }
  let h = G.h;
  let above = (f32(j) + 0.5) * h - BED_TOP;
  let share = SHARE * shown(above);
  var p = 0.0;
  if (share > 0.0) {
    let r = clamp(above / CELL - 0.5, 0.0, f32(UP - 1u));
    let x = (f32(i) + 0.5 - 0.5 * f32(G.nx)) * h;
    let at = clamp(x / STRETCH - f32(S.first), 0.0, f32(S.slices - 1u));
    let left = min(u32(at), S.slices - 2u);
    let f = at - f32(left);
    let a = swing(left, r);
    let b = swing(left + 1u, r);
    p = share * (a + f * (b - a));
  }
  F[G.puff + j * G.nx + i] = p;
}

// ---- The hearth laid into the grid ----

@compute @workgroup_size(8, 8)
fn ground(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  if (i >= G.nx || j >= G.ny) { return; }
  let k = j * G.nx + i;
  let x = (f32(i) + 0.5 - 0.5 * f32(G.nx)) * G.h;
  let y = (f32(j) + 0.5) * G.h;
  let g = ground_at(x, y, G.h);
  if ((Y.mode & 1u) != 0u) { F[G.solid + k] = select(0.0, 1.0, g.solid); }
  if ((Y.mode & 2u) != 0u) {
    F[G.src_gas + k] = g.gas;
    F[G.src_heat + k] = g.heat;
  }
}

// Air that solids cut off from the top counts as solid: a flood from the open rows
// above the wood, run until it has reached every pocket it can.
@compute @workgroup_size(8, 8)
fn seal_init(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  if (i >= G.nx || j >= G.ny) { return; }
  let k = j * G.nx + i;
  let open = j >= Y.seal_from && F[G.solid + k] == 0.0;
  F[G.s1 + k] = select(0.0, 1.0, open);
  F[G.s2 + k] = select(0.0, 1.0, open);
}

// One sweep of the flood, from one mask into the other, so no cell reads a neighbour
// that another invocation of the same sweep is writing.
override PING: bool = true;

@compute @workgroup_size(8, 8)
fn seal_spread(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  if (i >= G.nx || j >= Y.seal_from) { return; }
  let nx = G.nx;
  let k = j * nx + i;
  var src = G.s1;
  var dst = G.s2;
  if (!PING) {
    src = G.s2;
    dst = G.s1;
  }
  var reached = F[src + k] > 0.0 || F[src + k + nx] > 0.0;
  if (i > 0u) { reached = reached || F[src + k - 1u] > 0.0; }
  if (i + 1u < nx) { reached = reached || F[src + k + 1u] > 0.0; }
  if (j > 0u) { reached = reached || F[src + k - nx] > 0.0; }
  F[dst + k] = select(0.0, 1.0, reached && F[G.solid + k] == 0.0);
}

// Cells the new wood will fill that hold air now: their flame dies down first.
@compute @workgroup_size(8, 8)
fn mark_laying(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  if (i >= G.nx || j >= G.ny) { return; }
  let k = j * G.nx + i;
  F[G.laying + k] = select(0.0, 1.0, F[G.s1 + k] == 0.0 && F[G.air + k] > 0.0);
}

@compute @workgroup_size(8, 8)
fn quench(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  if (i >= G.nx || j >= G.ny) { return; }
  let k = j * G.nx + i;
  if (F[G.laying + k] > 0.0) {
    F[G.heat + k] *= S.quench;
    F[G.fuel + k] *= S.quench;
    F[G.soot + k] *= S.quench;
  }
}

// The fuel passes from the sources it came from to the new ones: what feeds the flow
// now becomes where it passes from.
@compute @workgroup_size(8, 8)
fn snapshot_fuel(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  if (i >= G.nx || j >= G.ny) { return; }
  let k = j * G.nx + i;
  let air = select(0.0, 1.0, F[G.air + k] > 0.0);
  F[G.was_gas + k] = air * mix(F[G.was_gas + k], F[G.src_gas + k], S.handover);
  F[G.was_heat + k] = air * mix(F[G.was_heat + k], F[G.src_heat + k], S.handover);
}

// Lays the sealed cells into the flow: no air passes their faces and no gas stays in
// them. The top is open over the chimney's throat.
@compute @workgroup_size(8, 8)
fn apply_solid(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  let nx = G.nx;
  let ny = G.ny;
  if (i > nx || j > ny) { return; }
  if (i < nx && j < ny) {
    let k = j * nx + i;
    let a = F[G.s1 + k];
    F[G.air + k] = a;
    F[G.heat + k] *= a;
    F[G.fuel + k] *= a;
    F[G.soot + k] *= a;
    F[G.burn + k] *= a;
    F[G.rel + k] = 0.0;
    F[G.emb + k] = 0.0;
  }
  if (j < ny) {
    var west = 0.0;
    var east = 0.0;
    if (i > 0u) { west = F[G.s1 + j * nx + i - 1u]; }
    if (i < nx) { east = F[G.s1 + j * nx + i]; }
    F[G.open_u + j * (nx + 1u) + i] = west * east;
  }
  if (i < nx) {
    var open = 0.0;
    if (j == ny) {
      if (i >= Y.throat0 && i < Y.throat1) { open = F[G.s1 + (ny - 1u) * nx + i]; }
    } else if (j > 0u) {
      open = F[G.s1 + (j - 1u) * nx + i] * F[G.s1 + j * nx + i];
    }
    F[G.open_v + j * nx + i] = open;
  }
}

@compute @workgroup_size(8, 8)
fn close_walls(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  let nx = G.nx;
  if (i <= nx && j < G.ny) {
    let k = j * (nx + 1u) + i;
    F[G.u + k] *= F[G.open_u + k];
  }
  if (i < nx && j <= G.ny) {
    let k = j * nx + i;
    F[G.v + k] *= F[G.open_v + k];
  }
}

var<workgroup> inflow_part: array<f32, 256>;

@compute @workgroup_size(256)
fn inflow_sum(@builtin(local_invocation_id) lid: vec3u) {
  var s = 0.0;
  for (var k = lid.x; k < G.cells; k += 256u) {
    let j = k / G.nx;
    s += F[G.air + k] * (1.0 - (f32(j) + 0.5) / f32(G.ny));
  }
  inflow_part[lid.x] = s;
  workgroupBarrier();
  for (var o = 128u; o > 0u; o >>= 1u) {
    if (lid.x < o) { inflow_part[lid.x] += inflow_part[lid.x + o]; }
    workgroupBarrier();
  }
  if (lid.x == 0u) { F[G.scalars + INFLOW] = inflow_part[0]; }
}

// The chimney's draft before its pressure is solved: room air comes in under the hot
// gas, the lower the more, and leaves through the throat evenly over its width.
@compute @workgroup_size(8, 8)
fn draft_setup(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  let nx = G.nx;
  let ny = G.ny;
  if (i > nx || j > ny) { return; }
  if (i < nx && j < ny) {
    let k = j * nx + i;
    let scale = Y.draw * f32(nx) / (G.h * F[G.scalars + INFLOW]);
    F[G.s0 + k] = F[G.air + k] * (1.0 - (f32(j) + 0.5) / f32(ny)) * scale;
  }
  if (j < ny) { F[G.du1 + j * (nx + 1u) + i] = 0.0; }
  if (i < nx) {
    var v = 0.0;
    if (j == ny && i >= Y.throat0 && i < Y.throat1) { v = Y.draw_top; }
    F[G.dv1 + j * nx + i] = v;
  }
}

// Holds the draft where it has eased to, as the start of the next change.
@compute @workgroup_size(256)
fn draft_snapshot(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x;
  let f = S.draft_f;
  if (k < G.uf) { F[G.du0 + k] = mix(F[G.du0 + k], F[G.du1 + k], f); }
  if (k < G.vf) { F[G.dv0 + k] = mix(F[G.dv0 + k], F[G.dv1 + k], f); }
}

fn taps2(base: u32, gx: f32, gy: f32, w: u32, h: u32) -> f32 {
  let cx = clamp(gx, -1.0, f32(w));
  let cy = clamp(gy, 0.0, f32(h));
  let i0 = i32(cx + 1.0) - 1;
  let j0 = i32(cy);
  let fx = cx - f32(i0);
  let fy = cy - f32(j0);
  let wx0 = (1.0 - fx) * select(0.0, 1.0, u32(i0) < w);
  let wx1 = fx * select(0.0, 1.0, u32(i0 + 1) < w);
  let wy0 = (1.0 - fy) * select(0.0, 1.0, u32(j0) < h);
  let wy1 = fy * select(0.0, 1.0, u32(j0 + 1) < h);
  let c0 = u32(clamp(i0, 0, i32(w) - 1));
  let c1 = u32(clamp(i0 + 1, 0, i32(w) - 1));
  let r0 = u32(min(j0, i32(h) - 1)) * w;
  let r1 = u32(min(j0 + 1, i32(h) - 1)) * w;
  return wx0 * wy0 * F2[base + r0 + c0] + wx1 * wy0 * F2[base + r0 + c1]
    + wx0 * wy1 * F2[base + r1 + c0] + wx1 * wy1 * F2[base + r1 + c1];
}

// The same fire on a grid of another size: each field sampled at the same place in
// meters, from the middle of the floor. `G2` and `F2` hold the old grid.
@compute @workgroup_size(8, 8)
fn resample(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  let nx = G.nx;
  let ny = G.ny;
  if (i > nx || j > ny) { return; }
  let scale = G.h / G2.h;
  let shift = 0.5 * f32(G2.nx) - 0.5 * f32(nx) * scale;
  if (j < ny) {
    let x = shift + f32(i) * scale;
    let y = (f32(j) + 0.5) * scale;
    F[G.u + j * (nx + 1u) + i] = taps2(G2.u, x, y - 0.5, G2.nx + 1u, G2.ny);
  }
  if (i < nx && j >= 1u) {
    let x = shift + (f32(i) + 0.5) * scale;
    let y = f32(j) * scale;
    F[G.v + j * nx + i] = taps2(G2.v, x - 0.5, y, G2.nx, G2.ny + 1u);
  }
  if (i < nx && j < ny) {
    let x = shift + (f32(i) + 0.5) * scale - 0.5;
    let y = (f32(j) + 0.5) * scale - 0.5;
    let k = j * nx + i;
    F[G.heat + k] = taps2(G2.heat, x, y, G2.nx, G2.ny);
    F[G.fuel + k] = taps2(G2.fuel, x, y, G2.nx, G2.ny);
    F[G.soot + k] = taps2(G2.soot, x, y, G2.nx, G2.ny);
    F[G.thin + k] = taps2(G2.thin, x, y, G2.nx, G2.ny);
    F[G.burn + k] = taps2(G2.burn, x, y, G2.nx, G2.ny);
  }
}

// Opens the top of the picture over the chimney's throat and closes it elsewhere.
@compute @workgroup_size(64)
fn open_top(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let nx = G.nx;
  let ny = G.ny;
  if (i >= nx) { return; }
  var open = 0.0;
  if (i >= Y.throat0 && i < Y.throat1) { open = F[G.air + (ny - 1u) * nx + i]; }
  F[G.open_v + ny * nx + i] = open;
  F[G.v + ny * nx + i] *= open;
}
