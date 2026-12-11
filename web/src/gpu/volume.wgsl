// The 3D solver, one kernel per pass: transport, the gas and its burning as `react` in
// solver.wgsl, buoyancy and vorticity confinement, and a multigrid pressure solve. The
// air reaches the fire through the open front and the sides, and leaves through the
// chimney's throat. Faces 0 to 5 of a cell are -x, +x, -y, +y, -z, +z.
//
// The velocity is staggered, as the front view's: texel (i, j, k) of a velocity texture
// holds the flow through the low x, y and z faces of cell (i, j, k), so the texture is a
// texel larger than the grid each way. The gas lives at cell centers.

@group(3) @binding(0) var t_vel: texture_3d<f32>;
@group(3) @binding(1) var t_scal: texture_3d<f32>;
@group(3) @binding(2) var t_a: texture_3d<f32>;
@group(3) @binding(3) var t_b: texture_3d<f32>;
@group(3) @binding(4) var t_geo: texture_3d<f32>;
@group(3) @binding(5) var o_vel: texture_storage_3d<rgba16float, write>;
@group(3) @binding(6) var o_scal: texture_storage_3d<rgba16float, write>;
@group(3) @binding(7) var o_a: texture_storage_3d<rgba16float, write>;
@group(3) @binding(8) var lin3: sampler;

// The gas, its burning and its rise, as solver.wgsl.
const GRAVITY: f32 = 9.81;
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
const EXPANSION: f32 = 0.5;
const ROOT_RELEASE: f32 = 30.0;

// The wood's gas, as fire.wgsl.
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

const OFFS = array<vec3i, 6>(vec3i(-1, 0, 0), vec3i(1, 0, 0), vec3i(0, -1, 0), vec3i(0, 1, 0), vec3i(0, 0, -1), vec3i(0, 0, 1));
const AXES = array<vec3i, 3>(vec3i(1, 0, 0), vec3i(0, 1, 0), vec3i(0, 0, 1));

fn key(n: u32) -> vec2u {
  let v = S.keys[n / 2u];
  if (n % 2u == 0u) { return v.xy; }
  return v.zw;
}

fn dims3() -> vec3u { return vec3u(V3.nx, V3.ny, V3.nz); }
fn ldims() -> vec3u { return vec3u(V3.lnx, V3.lny, V3.lnz); }
fn idx(c: vec3u, d: vec3u) -> u32 { return c.x + d.x * (c.y + d.y * c.z); }
fn cell_of(c: vec3i) -> vec3i { return clamp(c, vec3i(0), vec3i(dims3()) - 1); }

// Whether face `f` of cell `c` lies on the outside of a grid `d` cells large.
fn on_edge(c: vec3i, f: u32, d: vec3u) -> bool {
  let axis = f / 2u;
  if (f % 2u == 0u) { return c[axis] == 0; }
  return c[axis] == i32(d[axis]) - 1;
}

fn open(flags: u32, f: u32) -> bool { return ((flags >> f) & 1u) != 0u; }
fn flags_at(c: vec3i) -> u32 { return u32(B[V3.flags + idx(vec3u(c), dims3())]); }

// The face along `axis` at texel `t` of a velocity texture: whether air passes it, and
// the cells below and above it, clamped into the grid.
struct Face { open: bool, low: vec3i, high: vec3i, outside: i32 }

fn face(axis: u32, t: vec3i) -> Face {
  let n = i32(dims3()[axis]);
  var r: Face;
  r.low = cell_of(t - AXES[axis]);
  r.high = cell_of(t);
  r.outside = 0;
  if (t[axis] <= 0) {
    r.outside = -1;
    r.open = open(flags_at(r.high), 2u * axis);
  } else if (t[axis] >= n) {
    r.outside = 1;
    r.open = open(flags_at(r.low), 2u * axis + 1u);
  } else {
    r.open = open(flags_at(r.low), 2u * axis + 1u);
  }
  return r;
}

// A velocity texel as the face it stands for: inside the grid along its own axis, and
// clamped to the grid's cells along the other two. The texels past the grid's last
// cell hold their neighbour's flow, so a trilinear sample near the edge keeps it.
fn face_texel(axis: u32, t: vec3i) -> vec3i {
  var f = cell_of(t);
  f[axis] = clamp(t[axis], 0, i32(dims3()[axis]));
  return f;
}

// Value noise over the bed and its depth, moving in time.
fn noise3(k: vec2u, a: f32, b: f32, ti: i32, tf: f32) -> f32 {
  let fa = floor(a);
  let fb = floor(b);
  let lo = noise_at(k, i32(fa), a - fa, i32(fb) + 7919 * ti, b - fb);
  let hi = noise_at(k, i32(fa), a - fa, i32(fb) + 7919 * (ti + 1), b - fb);
  return mix(lo, hi, fade(tf));
}

// ---- Transport ----

const TRACE_CELLS: f32 = 2.0;
const MOST_PARTS: u32 = 10u;

fn vel_size() -> vec3f { return vec3f(dims3() + 1u); }

// The flow at `p`, in cells from the grid's corner: each component from its own faces.
fn vel_at(p: vec3f) -> vec3f {
  let s = vel_size();
  return vec3f(
    textureSampleLevel(t_vel, lin3, (p + vec3f(0.5, 0.0, 0.0)) / s, 0.0).x,
    textureSampleLevel(t_vel, lin3, (p + vec3f(0.0, 0.5, 0.0)) / s, 0.0).y,
    textureSampleLevel(t_vel, lin3, (p + vec3f(0.0, 0.0, 0.5)) / s, 0.0).z,
  );
}

// The flow at the center of cell `c`: the mean of its faces.
fn cell_vel(c: vec3i) -> vec3f {
  let q = cell_of(c);
  let low = textureLoad(t_vel, q, 0).xyz;
  return 0.5 * (low + vec3f(textureLoad(t_vel, q + AXES[0], 0).x, textureLoad(t_vel, q + AXES[1], 0).y, textureLoad(t_vel, q + AXES[2], 0).z));
}

// The gas beyond the open sides, the front and the top is room air.
fn fresh(tex: texture_3d<f32>, p: vec3f) -> vec4f {
  let d = vec3f(dims3());
  let out = max(max(-p.x, p.x - d.x), max(p.y - d.y, p.z - d.z));
  return clamp(1.0 - out, 0.0, 1.0) * textureSampleLevel(tex, lin3, p / d, 0.0);
}

// Where the air at `p`, in cells, was one step ago (`dir` 1) or will be (`dir` -1),
// traced in parts of at most `TRACE_CELLS` cells so the path bends around the wood, as
// `trace` in solver.wgsl.
fn trace(p: vec3f, start: vec3f, dir: f32) -> vec3f {
  var left = V3.dt / V3.h;
  var q = p;
  var v = start;
  for (var n = 0u; n < MOST_PARTS && left > 0.0; n++) {
    let c = select(min(left, TRACE_CELLS / max(length(v), 1e-6)), left, n + 1u == MOST_PARTS);
    let mid = q - dir * 0.5 * c * v;
    q -= dir * c * vel_at(mid);
    left -= c;
    if (left > 0.0) { v = vel_at(q); }
  }
  return q;
}

// Each cell traced back once: where it departed from, and the gas found there.
@compute @workgroup_size(8, 8, 4)
fn depart(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= dims3())) { return; }
  let c = vec3i(id);
  let p = vec3f(id) + 0.5;
  let back = trace(p, cell_vel(c), 1.0);
  textureStore(o_scal, c, fresh(t_scal, back));
  textureStore(o_a, c, vec4f(back - p, 0.0));
}

// Each face departs from the mean of its two cells' departures, as the terminal's
// transport does, and takes its own component of the flow found there.
@compute @workgroup_size(8, 8, 4)
fn advect_vel(@builtin(global_invocation_id) id: vec3u) {
  if (any(id > dims3())) { return; }
  let t = vec3i(id);
  var out = vec4f(0.0);
  for (var axis = 0u; axis < 3u; axis++) {
    let f = face_texel(axis, t);
    let lo = textureLoad(t_geo, cell_of(f - AXES[axis]), 0).xyz;
    let hi = textureLoad(t_geo, cell_of(f), 0).xyz;
    var at = vec3f(f) + 0.5;
    at[axis] = f32(f[axis]);
    out[axis] = vel_at(at + 0.5 * (lo + hi))[axis];
  }
  textureStore(o_vel, t, out);
}

// MacCormack for the gas, after Selle et al. 2008: the plain step, then the error a
// step back of it shows, half taken off, within the values the plain step drew from.
@compute @workgroup_size(8, 8, 4)
fn mac_fix(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= dims3())) { return; }
  let c = vec3i(id);
  let p = vec3f(id) + 0.5;
  let d = vec3f(dims3());
  let hs = textureLoad(t_b, c, 0);
  let back = p + textureLoad(t_geo, c, 0).xyz;
  let lo = back - 0.5;
  if (any(lo < vec3f(0.0)) || any(lo >= d - 1.0)) {
    textureStore(o_scal, c, hs);
    return;
  }
  let ahead = trace(p, cell_vel(c), -1.0);
  let ts = fresh(t_b, ahead);
  let base = vec3i(floor(lo));
  var smin = vec4f(1e9);
  var smax = vec4f(-1e9);
  for (var n = 0; n < 8; n++) {
    let b = textureLoad(t_scal, base + vec3i(n & 1, (n >> 1) & 1, n >> 2), 0);
    smin = min(smin, b);
    smax = max(smax, b);
  }
  textureStore(o_scal, c, clamp(hs + 0.5 * (textureLoad(t_scal, c, 0) - ts), smin, smax));
}

// ---- The gas ----

var<workgroup> shares: array<vec2f, 256>;

// Heat, fuel and soot spread to the neighbouring air, the wood gives off its gas, and
// the gas burns, as `diffuse` and `react` in solver.wgsl with the gas filling its cell.
// Each workgroup sums the sources' shares for the next step's scale. A solid cell next
// to the air takes on the gas beside it, so the trilinear samples along a wall do not
// draw in the empty inside of the wood.
@compute @workgroup_size(8, 8, 4)
fn react(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) li: u32,
  @builtin(workgroup_id) wid: vec3u, @builtin(num_workgroups) nw: vec3u) {
  var part = vec2f(0.0);
  if (all(id < dims3())) {
    let c = vec3i(id);
    let k = idx(id, dims3());
    let geo = textureLoad(t_geo, c, 0);
    let here = textureLoad(t_scal, c, 0);
    if (geo.x < 0.5) {
      var sum = vec4f(0.0);
      var n = 0.0;
      for (var f = 0u; f < 6u; f++) {
        if (on_edge(c, f, dims3())) { continue; }
        let nb = c + OFFS[f];
        if (textureLoad(t_geo, nb, 0).x > 0.5) {
          sum += textureLoad(t_scal, nb, 0);
          n += 1.0;
        }
      }
      textureStore(o_scal, c, vec4f(select(vec3f(0.0), sum.xyz / max(n, 1.0), n > 0.0), 0.0));
      B[V3.swell + k] = 0.0;
    } else {
      let flags = u32(B[V3.flags + k]);
      var flow = vec3f(0.0);
      for (var f = 0u; f < 6u; f++) {
        if (open(flags, f) && !on_edge(c, f, dims3())) { flow += textureLoad(t_scal, c + OFFS[f], 0).xyz - here.xyz; }
      }
      var th = here.x + V3.rate * flow.x;
      var fu = here.y + V3.rate * flow.y;
      var s = here.z + V3.rate * flow.z;
      let speed = length(cell_vel(c));

      let p = vol_center(id);
      var share = 0.0;
      var embers = 0.0;
      let lit = smooth01((S.reach - abs(p.x)) / FIRE_EDGE);
      if (lit > 0.0 && geo.z > 0.0) { embers = lit * EMBER_RATE * geo.z; }
      if (lit > 0.0 && geo.y > 0.0) {
        // The patterns of the wood's gas slide along the bed and differ through its depth.
        let xs = p.x + VENT_SLANT * p.y + S.wander + WANDER * noise_t(key(5u), p.x / 0.3, S.vent_ti, S.vent_tf);
        let patchy = noise3(key(0u), xs / PATCH_SPACING, p.z / PATCH_SPACING, S.patch_ti, S.patch_tf);
        let vent = noise3(key(1u), xs / VENT_SPACING + S.drift, p.z / VENT_SPACING, S.vent_ti, S.vent_tf);
        let puff = noise3(key(2u), xs / PUFF_SPACING, p.z / PUFF_SPACING, S.puff_ti, S.puff_tf);
        let opened = smooth01((vent + 0.3 * puff + VENT_BIAS) / VENT_RAMP);
        var fed = 1.0;
        if (S.flaming < 1.0) { fed = S.flaming + (1.0 - S.flaming) * speed / (speed + SMOULDERING_AIR); }
        share = lit * opened * exp(PATCH_SWING * patchy) * geo.y * fed;
        part = vec2f(share, lit * geo.y);
      }
      let dt = V3.dt;
      let release = share * B[V3.scale];
      let fresh_gas = release * dt / (1.0 + release * dt);
      fu += fresh_gas * (1.0 - fu);
      s -= fresh_gas * s;
      th += fresh_gas * max(GAS_HEAT - th, 0.0);
      th += min(embers * dt, 1.0) * max(GAS_HEAT - th, 0.0);

      let rate = BURN_RATE * dt * smoothstep2(IGNITION.x, IGNITION.y, AMBIENT + th);
      let burned = fu * rate / (1.0 + rate);
      fu -= burned;
      let near = min(th / FLAME_HEAT, 1.0);
      let heated = HEAT_OF_COMBUSTION * burned * (1.0 - near * near * near);
      th += heated;
      // The wood's gas pushes the air out of its layer no faster than `exit`: pyrolysis
      // gas leaves wood slowly. All of it pushing, at 500 litres a second per meter, the gas
      // burning in the gaps streamed out toward the viewer at the bed and veiled the logs.
      let pushed = min(release, V3.exit / max(V3.layer, 1.5 * V3.h));
      B[V3.swell + k] = pushed + EXPANSION * heated / (dt * (AMBIENT + th));

      let t = AMBIENT + th;
      let formed = fu * min(SOOT_RATE * dt * smoothstep2(SOOTING.x, SOOTING.y, t), 1.0);
      fu -= formed;
      s += formed;
      s -= s * min(SOOT_BURN_RATE * dt * (1.0 - fu) * smoothstep2(SOOT_BURNING.x, SOOT_BURNING.y, t), 1.0);
      let glow = (t * 1e-3) * (t * 1e-3);
      th -= RADIATION * dt * s * (glow * glow - 0.0081);
      let root = min(release / ROOT_RELEASE, 1.0);
      // The gas mixes in room air on scales finer than the cells, faster the faster it
      // moves, as the front view's gas does across the depth. Here the air comes from
      // the neighbouring cells, so it adds no volume.
      let keep = 1.0 - min(V3.entrain * speed * dt, 0.5);
      textureStore(o_scal, c, vec4f(clamp(th * keep, 0.0, MAX_HEAT), clamp(fu * keep, 0.0, 1.0), clamp(s * keep, 0.0, 1.0), burned / dt * root));
    }
  }
  shares[li] = part;
  workgroupBarrier();
  for (var o = 128u; o > 0u; o >>= 1u) {
    if (li < o) { shares[li] += shares[li + o]; }
    workgroupBarrier();
  }
  if (li == 0u) {
    let g = wid.x + nw.x * (wid.y + nw.y * wid.z);
    B[V3.sums + 2u * g] = shares[0].x;
    B[V3.sums + 2u * g + 1u] = shares[0].y;
  }
}

var<workgroup> totals_part: array<vec2f, 256>;

// The scale that makes the wood give off the weather's gas over the bed: the same
// litres a second per meter of bed as the front view's.
@compute @workgroup_size(256)
fn totals(@builtin(local_invocation_id) lid: vec3u) {
  var s = vec2f(0.0);
  for (var g = lid.x; g < V3.groups; g += 256u) { s += vec2f(B[V3.sums + 2u * g], B[V3.sums + 2u * g + 1u]); }
  totals_part[lid.x] = s;
  workgroupBarrier();
  for (var o = 128u; o > 0u; o >>= 1u) {
    if (lid.x < o) { totals_part[lid.x] += totals_part[lid.x + o]; }
    workgroupBarrier();
  }
  if (lid.x == 0u) {
    let t = totals_part[0];
    let gas = S.release * S.vents * V3.h2 * V3.h2 * VOL_DEPTH;
    B[V3.scale] = gas / (V3.h * V3.h * V3.h * max(max(t.x, t.y / MOST_GATHERED), 1e-9));
  }
}

// ---- Forces ----

@compute @workgroup_size(8, 8, 4)
fn curl(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= dims3())) { return; }
  let c = vec3i(id);
  let dx = cell_vel(c + OFFS[1]) - cell_vel(c + OFFS[0]);
  let dy = cell_vel(c + OFFS[3]) - cell_vel(c + OFFS[2]);
  let dz = cell_vel(c + OFFS[5]) - cell_vel(c + OFFS[4]);
  let w = vec3f(dy.z - dz.y, dz.x - dx.z, dx.y - dy.x) * (0.5 / V3.h);
  textureStore(o_a, c, vec4f(w, length(w)));
}

// Vorticity confinement on the hot gas of cell `c`, as Fedkiw et al. 2001.
fn confine(c: vec3i) -> vec3f {
  if (any(c < vec3i(1)) || any(c >= vec3i(dims3()) - 1)) { return vec3f(0.0); }
  let w = textureLoad(t_a, c, 0).xyz;
  let g = vec3f(
    textureLoad(t_a, c + OFFS[1], 0).w - textureLoad(t_a, c + OFFS[0], 0).w,
    textureLoad(t_a, c + OFFS[3], 0).w - textureLoad(t_a, c + OFFS[2], 0).w,
    textureLoad(t_a, c + OFFS[5], 0).w - textureLoad(t_a, c + OFFS[4], 0).w,
  );
  let th = textureLoad(t_scal, c, 0).x;
  let hot = th / (th + PLUME_HEAT);
  return V3.conf * V3.h * hot * cross(g / (length(g) + 1e-6), w);
}

fn eddy_psi(i: i32, j: i32) -> f32 {
  if (i < 0 || j < 0 || u32(i) > G.nx || u32(j) >= G.eddy_top) { return 0.0; }
  return F[G.psi + u32(j) * (G.nx + 1u) + u32(i)];
}

// Buoyancy, vorticity confinement, the restless room air of the front view's eddies,
// and drag, on each face. No air passes a face of the wood.
@compute @workgroup_size(8, 8, 4)
fn force(@builtin(global_invocation_id) id: vec3u) {
  if (any(id > dims3())) { return; }
  let t = vec3i(id);
  let dt = V3.dt;
  let gain = dt / G.h;
  var out = vec4f(0.0);
  for (var axis = 0u; axis < 3u; axis++) {
    let f = face_texel(axis, t);
    let fc = face(axis, f);
    if (axis == 2u && fc.outside == 1 && !fc.open) {
      out[axis] = select(0.0, inflow_at(fc.low), flags_at(fc.low) != 0u);
      continue;
    }
    if (!fc.open) { continue; }
    var v = textureLoad(t_vel, f, 0)[axis];
    if (fc.outside == 0) {
      v += dt * 0.5 * (confine(fc.low) + confine(fc.high))[axis];
    }
    var at = vol_center(vec3u(f));
    at[axis] -= 0.5 * V3.h;
    let i2 = i32(round((at.x + 0.5 * f32(G.nx) * G.h) / G.h));
    let j2 = i32(round(at.y / G.h));
    if (axis == 0u) { v += gain * (eddy_psi(i2, j2 + 1) - eddy_psi(i2, j2)); }
    if (axis == 1u) {
      let th = 0.5 * (textureLoad(t_scal, fc.low, 0).x + textureLoad(t_scal, fc.high, 0).x);
      v += dt * GRAVITY * th / AMBIENT;
      v -= gain * (eddy_psi(i2 + 1, j2) - eddy_psi(i2, j2));
    }
    out[axis] = v * (1.0 - DRAG * dt);
  }
  textureStore(o_vel, t, out);
}

// ---- Pressure: multigrid V-cycles with red-black Gauss-Seidel ----

// The firebox has walls at the back and the sides. Its front is open to the room's
// pressure up to `low`, where the fire draws in the air it burns with and that air pushes
// the flames back onto the wood. Above it room air comes in as the chimney draws, the
// lower the more, stronger or weaker along the bed with the gusts, as the front view's
// draft. The gas leaves through the throat. With open sides and the whole front drawn
// in by the chimney, the gas burning at the bed's front swelled out toward the viewer.
fn inflow_at(c: vec3i) -> f32 {
  let p = vol_center(vec3u(c));
  let i2 = u32(clamp((p.x + 0.5 * f32(G.nx) * G.h) / G.h, 0.0, f32(G.nx) - 1.0));
  return -2.0 * V3.inflow * (1.0 - (f32(c.y) + 0.5) / f32(V3.ny)) * F[G.gust + G.nx + i2];
}

@compute @workgroup_size(8, 8, 4)
fn flags(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= dims3())) { return; }
  let c = vec3i(id);
  let k = idx(id, dims3());
  if (textureLoad(t_geo, c, 0).x < 0.5) {
    B[V3.flags + k] = 0.0;
    return;
  }
  var bits = 0u;
  for (var f = 0u; f < 6u; f++) {
    var o: bool;
    if (on_edge(c, f, dims3())) {
      o = ((f == 0u || f == 1u) && V3.sides > 0.5) || (f == 3u && id.x >= V3.throat0 && id.x < V3.throat1)
        || (f == 5u && (f32(id.y) + 0.5) * V3.h < V3.low);
    } else {
      o = textureLoad(t_geo, c + OFFS[f], 0).x > 0.5;
    }
    if (o) { bits |= 1u << f; }
  }
  B[V3.flags + k] = f32(bits);
}

@compute @workgroup_size(8, 8, 4)
fn divergence(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= dims3())) { return; }
  let c = vec3i(id);
  let k = idx(id, dims3());
  let bits = u32(B[V3.flags + k]);
  if (bits == 0u) {
    B[V3.b + k] = 0.0;
    return;
  }
  var out = 0.0;
  for (var f = 0u; f < 6u; f++) {
    if (!open(bits, f)) { continue; }
    let axis = f / 2u;
    let up = f % 2u == 1u;
    let v = textureLoad(t_vel, select(c, c + AXES[axis], up), 0)[axis];
    out += select(-v, v, up);
  }
  if (c.z == i32(V3.nz) - 1 && !open(bits, 5u)) { out += inflow_at(c); }
  B[V3.b + k] = out - B[V3.swell + k] * V3.h;
}

struct Weights { w: array<f32, 6>, diag: f32 }

// The faces of a cell of this level and the sum they make, an open face of the outside
// twice: the ambient pressure lies half a cell beyond it.
fn weights(c: vec3u, k: u32) -> Weights {
  var r: Weights;
  if (V3.level == 0u) {
    let bits = u32(B[V3.flags + k]);
    r.diag = 0.0;
    for (var f = 0u; f < 6u; f++) {
      r.w[f] = select(0.0, 1.0, open(bits, f));
      r.diag += r.w[f] * select(1.0, 2.0, on_edge(vec3i(c), f, ldims()));
    }
  } else {
    for (var f = 0u; f < 6u; f++) { r.w[f] = B[V3.w + 7u * k + f]; }
    r.diag = B[V3.w + 7u * k + 6u];
  }
  return r;
}

fn neighbours(c: vec3u, r: Weights) -> f32 {
  var sum = 0.0;
  for (var f = 0u; f < 6u; f++) {
    if (r.w[f] > 0.0 && !on_edge(vec3i(c), f, ldims())) {
      sum += r.w[f] * B[V3.q + idx(vec3u(vec3i(c) + OFFS[f]), ldims())];
    }
  }
  return sum;
}

override COLOR: u32 = 0u;

@compute @workgroup_size(8, 8, 4)
fn relax(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= ldims()) || (id.x + id.y + id.z) % 2u != COLOR) { return; }
  let k = idx(id, ldims());
  let r = weights(id, k);
  if (r.diag <= 0.0) { return; }
  B[V3.q + k] = (neighbours(id, r) - B[V3.b + k]) / r.diag;
}

fn residual(c: vec3u) -> f32 {
  let k = idx(c, ldims());
  let r = weights(c, k);
  if (r.diag <= 0.0) { return 0.0; }
  return B[V3.b + k] - (neighbours(c, r) - r.diag * B[V3.q + k]);
}

// The coarse right-hand side is the sum of the eight fine residuals it covers.
@compute @workgroup_size(8, 8, 4)
fn restrict_q(@builtin(global_invocation_id) id: vec3u) {
  let cd = vec3u(V3.cnx, V3.cny, V3.cnz);
  if (any(id >= cd)) { return; }
  var sum = 0.0;
  for (var n = 0u; n < 8u; n++) { sum += residual(2u * id + vec3u(n & 1u, (n >> 1u) & 1u, n >> 2u)); }
  let k = idx(id, cd);
  B[V3.cb + k] = sum;
  B[V3.cq + k] = 0.0;
}

fn coarse_q(c: vec3i) -> f32 {
  let cd = vec3u(V3.cnx, V3.cny, V3.cnz);
  return B[V3.cq + idx(vec3u(clamp(c, vec3i(0), vec3i(cd) - 1)), cd)];
}

// Each fine cell takes the coarse error trilinearly from the coarse cell it lies in and
// the nearest beside it.
@compute @workgroup_size(8, 8, 4)
fn prolong(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= ldims())) { return; }
  let k = idx(id, ldims());
  if (weights(id, k).diag <= 0.0) { return; }
  let pc = vec3i(id / 2u);
  let o = select(vec3i(-1), vec3i(1), (id % 2u) == vec3u(1u));
  let ox = vec3i(o.x, 0, 0);
  let oy = vec3i(0, o.y, 0);
  let oz = vec3i(0, 0, o.z);
  let e = 27.0 * coarse_q(pc)
    + 9.0 * (coarse_q(pc + ox) + coarse_q(pc + oy) + coarse_q(pc + oz))
    + 3.0 * (coarse_q(pc + ox + oy) + coarse_q(pc + ox + oz) + coarse_q(pc + oy + oz))
    + coarse_q(pc + o);
  B[V3.q + k] += e / 64.0;
}

// The faces of the next level: each half the sum of the four fine faces it covers, so
// the coarse flux matches the fine one at twice the spacing.
@compute @workgroup_size(8, 8, 4)
fn coarsen(@builtin(global_invocation_id) id: vec3u) {
  let cd = vec3u(V3.cnx, V3.cny, V3.cnz);
  if (any(id >= cd)) { return; }
  var diag = 0.0;
  let kc = idx(id, cd);
  for (var f = 0u; f < 6u; f++) {
    let axis = f / 2u;
    var sum = 0.0;
    for (var n = 0u; n < 4u; n++) {
      var off = vec3u(0u);
      off[axis] = f % 2u;
      off[(axis + 1u) % 3u] = n & 1u;
      off[(axis + 2u) % 3u] = n >> 1u;
      let fc = 2u * id + off;
      let r = weights(fc, idx(fc, ldims()));
      sum += r.w[f];
    }
    let w = 0.5 * sum;
    B[V3.cw + 7u * kc + f] = w;
    diag += w * select(1.0, 2.0, on_edge(vec3i(id), f, cd));
  }
  B[V3.cw + 7u * kc + 6u] = diag;
}

const COARSE_MOST: u32 = 4096u;
var<workgroup> cq: array<f32, COARSE_MOST>;

// The coarsest level, small enough for one workgroup: `sweeps` red-black sweeps in
// workgroup memory.
@compute @workgroup_size(256)
fn coarse_solve(@builtin(local_invocation_id) lid: vec3u) {
  let d = ldims();
  let n = d.x * d.y * d.z;
  for (var k = lid.x; k < n; k += 256u) { cq[k] = B[V3.q + k]; }
  workgroupBarrier();
  for (var sweep = 0u; sweep < 2u * V3.sweeps; sweep++) {
    let color = sweep % 2u;
    for (var k = lid.x; k < n; k += 256u) {
      let c = vec3u(k % d.x, (k / d.x) % d.y, k / (d.x * d.y));
      if ((c.x + c.y + c.z) % 2u != color) { continue; }
      let diag = B[V3.w + 7u * k + 6u];
      if (diag <= 0.0) { continue; }
      var sum = 0.0;
      for (var f = 0u; f < 6u; f++) {
        let w = B[V3.w + 7u * k + f];
        if (w > 0.0 && !on_edge(vec3i(c), f, d)) { sum += w * cq[idx(vec3u(vec3i(c) + OFFS[f]), d)]; }
      }
      cq[k] = (sum - B[V3.b + k]) / diag;
    }
    workgroupBarrier();
  }
  for (var k = lid.x; k < n; k += 256u) { B[V3.q + k] = cq[k]; }
}

fn q_at(c: vec3i) -> f32 { return B[V3.q + idx(vec3u(c), dims3())]; }

// Removes the pressure gradient from the flow through each open face. Past an open face
// of the outside the pressure is the one that face holds.
@compute @workgroup_size(8, 8, 4)
fn project(@builtin(global_invocation_id) id: vec3u) {
  if (any(id > dims3())) { return; }
  let t = vec3i(id);
  var out = vec4f(0.0);
  for (var axis = 0u; axis < 3u; axis++) {
    let f = face_texel(axis, t);
    let fc = face(axis, f);
    if (axis == 2u && fc.outside == 1 && !fc.open) {
      out[axis] = textureLoad(t_vel, f, 0)[axis];
      continue;
    }
    if (!fc.open) { continue; }
    var dq: f32;
    if (fc.outside == -1) {
      dq = 2.0 * q_at(fc.high);
    } else if (fc.outside == 1) {
      dq = -2.0 * q_at(fc.low);
    } else {
      dq = q_at(fc.high) - q_at(fc.low);
    }
    out[axis] = textureLoad(t_vel, f, 0)[axis] - dq;
  }
  textureStore(o_vel, t, out);
}

// ---- A volume of another size ----

// The same fire on this volume, from one of another size in `t_vel` and `t_scal`: the
// flow through each face and the gas in each cell sampled at the same place in meters.
// Both volumes span the picture's height and share their back wall and middle.
@compute @workgroup_size(8, 8, 4)
fn resample(@builtin(global_invocation_id) id: vec3u) {
  if (any(id > dims3())) { return; }
  let od = vec3f(textureDimensions(t_scal));
  let oh = f32(V3.ny) * V3.h / od.y;
  let ox0 = -0.5 * od.x * oh;
  let old_cells = (vol_center(id) - vec3f(ox0, 0.0, V3.z0)) / oh;
  let size = vec3f(textureDimensions(t_vel));
  if (all(id < dims3())) {
    textureStore(o_scal, vec3i(id), textureSampleLevel(t_scal, lin3, old_cells / od, 0.0));
  }
  var out = vec4f(0.0);
  for (var axis = 0u; axis < 3u; axis++) {
    var at = old_cells;
    at[axis] -= 0.5 * V3.h / oh;
    var shift = vec3f(0.0);
    shift[axis] = 0.5;
    out[axis] = textureSampleLevel(t_vel, lin3, (at + shift) / size, 0.0)[axis];
  }
  textureStore(o_vel, vec3i(id), out);
}

// ---- The front view's fields, for the sparks, the wood's heat and the measures ----

const LOOK: array<f32, 5> = array<f32, 5>(-0.12, -0.07, -0.02, 0.03, 0.08);

fn cells_at(x: f32, y: f32, z: f32) -> vec3f {
  return vol_uvw(vec3f(x, y + VOL_SLANT * z, z)) * vec3f(dims3());
}

// The mean along the viewer's ray through the picture's point (x, y), over the bed's depth.
fn gas_along(x: f32, y: f32) -> vec4f {
  var sum = vec4f(0.0);
  for (var n = 0u; n < 5u; n++) { sum += fresh(t_scal, cells_at(x, y, LOOK[n])); }
  return 0.2 * sum;
}

fn flow_along(x: f32, y: f32) -> vec3f {
  var sum = vec3f(0.0);
  for (var n = 0u; n < 5u; n++) { sum += vel_at(cells_at(x, y, LOOK[n])); }
  return 0.2 * sum;
}

@compute @workgroup_size(8, 8)
fn to_front(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  let nx = G.nx;
  let ny = G.ny;
  let h = G.h;
  let x0 = -0.5 * f32(nx) * h;
  let f = S.draft_f;
  if (i <= nx && j < ny) {
    let a = j * (nx + 1u) + i;
    let u = flow_along(x0 + f32(i) * h, (f32(j) + 0.5) * h).x;
    F[G.mu + a] = u;
    F[G.u + a] = u - mix(F[G.du0 + a], F[G.du1 + a], f);
  }
  if (i < nx && j <= ny) {
    let a = j * nx + i;
    let v = flow_along(x0 + (f32(i) + 0.5) * h, f32(j) * h).y;
    F[G.mv + a] = v;
    F[G.v + a] = v - mix(F[G.dv0 + a], F[G.dv1 + a], f);
  }
  if (i < nx && j < ny) {
    let k = j * nx + i;
    let s = gas_along(x0 + (f32(i) + 0.5) * h, (f32(j) + 0.5) * h);
    F[G.heat + k] = s.x;
    F[G.fuel + k] = s.y;
    F[G.soot + k] = s.z;
    F[G.burn + k] = s.w;
    F[G.thin + k] = 0.0;
  }
}
