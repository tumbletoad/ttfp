// Cells store gas (excess K, fuel, soot, active front) at twice the flow
// resolution in x and y. All distances and velocities are in meters and seconds.
@group(0) @binding(3) var vel: texture_3d<f32>;
@group(0) @binding(4) var gas: texture_3d<f32>;
// Open air, half the wood's gas, half the surface's heat, distance from it.
@group(0) @binding(5) var geo: texture_3d<f32>;
@group(0) @binding(6) var extra: texture_3d<f32>;
@group(0) @binding(7) var out_a: texture_storage_3d<rgba16float, write>;
@group(0) @binding(9) var lin: sampler;
@group(0) @binding(10) var<storage, read_write> source: array<u32>;
@group(0) @binding(11) var<storage, read_write> sums: array<atomic<u32>>;
@group(0) @binding(12) var<storage, read_write> p_in: array<f32>;
@group(0) @binding(13) var<storage, read_write> p_out: array<f32>;
@group(0) @binding(14) var<storage, read_write> rhs: array<f32>;
struct Section { kelvin: f32, rate: f32, vents: u32, spent: f32 }
@group(0) @binding(15) var<storage, read> wood: array<Section>;

fn span() -> vec3f { return vec3f(f32(G.nx) * G.h, VIEW_HEIGHT, SPAN_Z); }
fn index3(q: vec3u, d: vec3u) -> u32 { return q.x + d.x * (q.y + d.y * q.z); }
fn velocity(uv: vec3f) -> vec3f { return textureSampleLevel(vel, lin, uv, 0.0).xyz; }
fn center(id: vec3u, dims: vec3u) -> vec3f { return (vec3f(id) + 0.5) / vec3f(dims); }

fn noise3(k: vec2u, a: f32, b: f32, ti: i32, tf: f32) -> f32 {
  let fa = floor(a);
  let fb = floor(b);
  let lo = noise_at(k, i32(fa), a - fa, i32(fb) + 7919 * ti, b - fb);
  let hi = noise_at(k, i32(fa), a - fa, i32(fb) + 7919 * (ti + 1), b - fb);
  return mix(lo, hi, fade(tf));
}

// Only the thin shell of air against wood contributes. The high half of
// source belongs to the layout, the low half to this step's moving vents.
@compute @workgroup_size(16, 8)
fn feed(@builtin(global_invocation_id) id: vec3u) {
  let d = textureDimensions(geo);
  let k = index3(id, d);
  let owner = source[k] >> 16u;
  if (owner == 0u) { return; }
  let p = center(id, d) * span() + vec3f(-0.5 * span().x, 0.0, WALL);
  let material = textureLoad(geo, id, 0);
  // Kindling already controls the section's rate. A second cutoff would
  // squeeze a hot log's entire release into its last few lit vents.
  let x = p.x + 0.55 * p.y + S.wander + 0.045 * noise_t(key(5u), p.x / 0.3, S.vent_ti, S.vent_tf);
  let patchy = noise3(key(0u), x / 0.12, p.z / 0.12, S.patch_ti, S.patch_tf);
  let vent = noise3(key(1u), x / 0.055 + S.drift, p.z / 0.065, S.vent_ti, S.vent_tf);
  let puff = noise3(key(2u), x / 0.035, p.z / 0.045, S.puff_ti, S.puff_tf);
  let opening = 0.04 + 0.96 * smooth01((vent + 0.54 * puff + 0.38) / 0.54);
  // A smouldering log can keep only its hottest pockets alight.
  let share = 2.0 * material.y * opening * exp(0.72 * patchy);
  let amount = mix(share * share * share, share, smoothstep(4.0, 30.0, S.release));
  // Even if all cells belonged to the same section its sum must fit in a u32.
  let cap = min(65535u, 0xffffffffu / arrayLength(&source));
  let weight = min(cap, u32(round(1024.0 * amount)));
  source[k] = (owner << 16u) | weight;
  if (weight > 0u) { atomicAdd(&sums[4u * owner + 2u], weight); }
}

fn trace(uv: vec3f, dt: f32) -> vec3f {
  let t = dt / span();
  let v0 = velocity(uv);
  let vm = velocity(uv - 0.5 * t * v0);
  return uv - t * vm;
}

@compute @workgroup_size(4, 4, 4)
fn predict(@builtin(global_invocation_id) id: vec3u) {
  let uv = center(id, textureDimensions(gas));
  let prev = trace(uv, DT);
  let s = textureSampleLevel(gas, lin, prev, 0.0);
  let air = clamp((1.0 - prev.z) * f32(S.slices) + 0.5, 0.0, 1.0);
  textureStore(out_a, id, air * s);
}

fn beside(x: f32, source: f32) -> f32 { return 1.0 - smoothstep(0.14, 0.28, abs(x - source)); }

@compute @workgroup_size(4, 4, 4)
fn burn(@builtin(global_invocation_id) id: vec3u) {
  let d = textureDimensions(gas);
  let uv = center(id, d);
  let material = textureLoad(geo, id, 0);
  if (material.x < 0.5) {
    textureStore(out_a, id, vec4f(0.0));
    return;
  }
  // Estimate transport loss by moving the prediction back. Bound the
  // correction where a foot of the trace straddles a flame front.
  let predicted = textureLoad(extra, id, 0).xyz;
  let ahead = trace(uv, -DT);
  let error = textureLoad(gas, id, 0).xyz - textureSampleLevel(extra, lin, ahead, 0.0).xyz;
  let bound = min(0.25 * predicted, vec3f(85.0, 0.055, 0.025));
  let c = vec3i(id);
  let edge = vec3i(d) - 1;
  let lateral = textureLoad(extra, max(c - X3, vec3i(0)), 0).xyz + textureLoad(extra, min(c + X3, edge), 0).xyz;
  let vertical = textureLoad(extra, max(c - Y3, vec3i(0)), 0).xyz + textureLoad(extra, min(c + Y3, edge), 0).xyz;
  // A fast trace covers several cells. Returning its full error leaves
  // horizontal ripples in the wake of a thin rising tongue.
  let speed = length(velocity(uv));
  // The plume of poured fuel is fast and wide, and even a small share leaves it banded.
  let x = (uv.x - 0.5) * span().x;
  var fed = select(0.0, beside(x, S.aim.x), S.tool == FEED);
  for (var i = 0u; i < S.burning; i++) { fed = max(fed, beside(x, S.flares[i].x) * min(1.0, 3.0 * S.flares[i].w)); }
  let correction = mix(0.38, 0.23, smoothstep(0.6, 2.1, speed)) * (1.0 - fed);
  let a = predicted + clamp(correction * error, -bound, bound) + 0.027 * (lateral + vertical - 4.0 * predicted);
  var th = a.x;
  var fu = a.y;
  var soot = a.z;
  var hot = 0.0;
  var release = 0.0;
  let vent = source[index3(id, d)];
  if (vent != 0u) {
    let s = wood[vent >> 16u];
    let cell = 4.0 * G.h * G.h * SPAN_Z / f32(S.slices);
    release = s.rate * f32(vent & 65535u) / (cell * f32(max(s.vents, 1u)));
    hot = min(700.0, s.kelvin - AMBIENT);
  } else if (material.z > 0.0) {
    let i = G.bank + 2u * id.x;
    hot = 350.0 * (F[i] + F[i + 1u]) * smooth01((S.reach - abs(x)) / 0.08);
  }
  let fresh = release * DT / (1.0 + release * DT);
  fu += fresh * (1.0 - fu);
  soot *= 1.0 - fresh;
  th += fresh * max(700.0 - th, 0.0);
  th += 50.0 * material.z * DT * max(hot - th, 0.0);
  // Follow the same slanted ray as the picked face. Water clears the
  // plume through its depth. The two warm tools work near the open front.
  if (S.tool != 0u && abs(x - S.aim.x) < 0.18) {
    let z = WALL + uv.z * SPAN_Z;
    let p = vec2f(x, uv.y * VIEW_HEIGHT - SLANT * z);
    // A splash takes no larger share of a narrow picture.
    let wide = min(1.0, S.half / 0.4);
    let radius = select(select(0.125, 0.042, S.tool == TORCH), 0.17, S.tool == WATER) * select(wide, 1.0, S.tool == TORCH);
    let offset = p - select(S.aim, along_jet(p), S.tool == TORCH);
    let rim = 1.0 - dot(offset, offset) / (radius * radius);
    if (rim > 0.0) {
      let weight = rim * rim;
      if (S.tool == WATER) {
        th *= 1.0 - 0.86 * weight;
        fu *= 1.0 - 0.50 * weight;
        soot *= 1.0 - 0.68 * weight;
      } else {
        let fleck = noise_t(key(2u), x * 65.0 + z * 23.0, S.gust0_i, S.gust0_f);
        let dose = weight * smoothstep(-0.09, 0.06, z) * (0.75 + 0.25 * fleck);
        // Feed mixes with the gas and needs heat to catch. Only the brush supplies its own.
        if (S.tool == TORCH) { th += dose * max(1330.0 - th, 0.0); }
        let add = select(34.0, 9.0, S.tool == TORCH) * dose;
        fu += add * DT * (1.0 - fu);
        release += add;
      }
    }
  }
  // Fuel that clings to wood or lies on the coals burns where it is. Where flares overlap they share the air.
  var flare = 0.0;
  for (var i = 0u; i < S.burning; i++) {
    let f = S.flares[i];
    let offset = vec3f(x, uv.y * VIEW_HEIGHT, WALL + uv.z * SPAN_Z) - f.xyz - vec3f(0.0, 0.02, 0.01);
    flare = max(flare, f.w * (1.0 - dot(offset, offset) / 0.0072));
  }
  if (flare > 0.0) {
    let add = 30.0 * flare * (0.75 + 0.25 * noise_t(key(2u), x * 65.0, S.gust0_i, S.gust0_f)) * (1.0 - fu);
    th += min(1.0, 0.5 * add * DT) * max(620.0 - th, 0.0);
    fu += add * DT;
    release += add;
  }
  if (S.gusts[0].w > 0.0) {
    let p = vec3f(x, uv.y * VIEW_HEIGHT, WALL + uv.z * SPAN_Z);
    for (var i = 0u; i < 4u; i++) {
      let away = p - S.gusts[i].xyz;
      let puff = S.gusts[i].w * exp(-dot(away, away) / 0.0011);
      th += puff * max(1250.0 - th, 0.0);
      fu += 0.30 * puff * (1.0 - fu);
      release += 40.0 * puff;
    }
  }
  let rate = 5.9 * (1.0 - 0.58 * fu) * DT * smoothstep(530.0, 820.0, AMBIENT + th);
  let burned = fu * rate / (1.0 + rate);
  fu -= burned;
  let near = min(th / 1390.0, 1.0);
  let heat = 4000.0 * burned * (1.0 - near * near * near);
  th += heat;
  let temp = AMBIENT + th;
  let formed = fu * 3.0 * DT * smoothstep(1100.0, 1500.0, temp);
  fu -= formed;
  soot += formed;
  soot -= soot * 6.0 * DT * (1.0 - fu) * smoothstep(1100.0, 1450.0, temp);
  let glow = (temp * 0.001) * (temp * 0.001);
  th -= 1500.0 * DT * soot * (glow * glow - 0.0081);
  let keep = 1.0 - min((1.19 * speed + 0.20) * DT, 0.5);
  let result = clamp(mix(0.945, 1.0, material.w) * keep * vec3f(th, fu, soot), vec3f(0.0), vec3f(1390.0, 1.0, 1.0));
  textureStore(out_a, id, vec4f(result, burned / DT * min(release / 30.0, 1.0)));
}

/** The nearest point of the torch's jet to `p`. */
fn along_jet(p: vec2f) -> vec2f {
  let start = way(TORCH, S.aim, S.half).source;
  let jet = S.aim - start;
  return start + jet * clamp(dot(p - start, jet) / dot(jet, jet), 0.35, 1.0);
}

/** What a stream makes of the air it passes: a jet drives it on, a splash throws it aside. */
fn driven(v: vec3f, p: vec2f, z: f32) -> vec3f {
  let at = select(S.aim, along_jet(p), S.tool == TORCH);
  let offset = p - at;
  let reach = select(select(0.10, 0.055, S.tool == TORCH), 0.19, S.tool == WATER) * select(min(1.0, S.half / 0.4), 1.0, S.tool == TORCH);
  let rim = 1.0 - dot(offset, offset) / (reach * reach);
  if (rim <= 0.0) { return v; }
  let onward = landing(way(S.tool, S.aim, S.half), S.aim);
  let front = smoothstep(-0.16, 0.02, z);
  if (S.tool == TORCH) { return mix(v, vec3f(2.6 * onward, -0.6), 0.75 * rim * front); }
  let aside = offset / (length(offset) + 0.02);
  if (S.tool == WATER) { return mix(v, vec3f(0.7 * onward + 1.35 * aside + vec2f(0.0, 0.15), -0.45), 0.5 * rim); }
  // A cord of fuel only stirs what it falls through.
  return mix(v, vec3f(0.5 * onward, -0.2), 0.10 * rim * front);
}

const X3 = vec3i(1, 0, 0);
const Y3 = vec3i(0, 1, 0);
const Z3 = vec3i(0, 0, 1);

fn strength(q: vec3i) -> f32 { return textureLoad(extra, clamp(q, vec3i(0), vec3i(textureDimensions(extra)) - 1), 0).w; }
fn psi(i: u32, j: u32) -> f32 {
  if (i > G.nx || j >= G.eddy_top) { return 0.0; }
  return F[G.psi + j / 2u * (G.nx + 1u) + i];
}

// The wider flow grid carries momentum, buoyancy and expansion. Its z
// spacing is shared with the gas, and enters the pressure stencil separately.
@compute @workgroup_size(4, 4, 4)
fn transport(@builtin(global_invocation_id) id: vec3u) {
  let d = textureDimensions(vel);
  let uv = center(id, d);
  let h = span() / vec3f(d);
  let c = vec3i(id);
  let p = trace(uv, DT);
  var v = velocity(p);
  let mat = textureSampleLevel(geo, lin, uv, 0.0);
  let air = mat.x * (0.8 + 0.2 * mat.w);
  let s = textureSampleLevel(gas, lin, uv, 0.0);
  let hot = s.x / (s.x + 190.0);
  let omega = textureLoad(extra, c, 0).xyz;
  let grad = vec3f(strength(c + X3) - strength(c - X3), strength(c + Y3) - strength(c - Y3), strength(c + Z3) - strength(c - Z3)) / h;
  let vort = cross(grad / (length(grad) + 1e-5), omega);
  // Confine the edges of a roll without amplifying unresolved shear.
  v += DT * 19.0 * h.x * hot * vort / (1.0 + 0.006 * length(omega));
  let xy = id.xy * 4u + vec2u((3u * id.z) % 17u, 0u);
  let wind = mix(S.wind0, S.wind1, uv.y);
  // Air on either side of a rising plume is drawn inward. Sample across a
  // few flow cells, so a hot filament pulls fresh air into the larger fold.
  let side = vec3f(2.0 / f32(d.x), 0.0, 0.0);
  let pull = textureSampleLevel(gas, lin, uv + side, 0.0).x - textureSampleLevel(gas, lin, uv - side, 0.0).x;
  v.x += DT * 0.0045 * pull;
  let gust = F[G.gust + id.x * 4u + 2u];
  let draw = 1.0 - S.chimney;
  let to_center = clamp((0.5 - uv.x) * span().x, -0.5, 0.5);
  v.x += DT * (1.65 * wind + 3.0 * draw * uv.y * to_center);
  v.y += DT * (9.81 * s.x / (570.0 + 0.49 * s.x) + 0.23 + 0.8 * draw);
  v.z -= DT * gust * (0.115 + draw * 0.11) * (1.0 - uv.y);
  v += 3.65 * DT / h.x * vec3f(psi(xy.x + 2u, xy.y + 4u) - psi(xy.x + 2u, xy.y),
    psi(xy.x, xy.y + 2u) - psi(xy.x + 4u, xy.y + 2u), 0.0);
  let delta = S.stroke.zw;
  if (any(delta != vec2f(0.0))) {
    let z = WALL + uv.z * SPAN_Z;
    let offset = vec2f((uv.x - 0.5) * span().x, uv.y * VIEW_HEIGHT - SLANT * z) - S.stroke.xy;
    let nearest = delta * clamp(dot(offset, delta) / dot(delta, delta), 0.0, 1.0);
    let wake = 1.0 - smoothstep(0.0, 0.065, length(offset - nearest));
    let push = delta * min(11.0, 0.32 / length(delta));
    v += vec3f(push * wake * hot, 0.0);
  }
  // A blast throws the air aside, and the flames with it.
  if (S.gusts[0].w > 0.0) {
    let p = vec3f((uv.x - 0.5) * span().x, uv.y * VIEW_HEIGHT, WALL + uv.z * SPAN_Z);
    for (var i = 0u; i < 4u; i++) {
      let away = p - S.gusts[i].xyz;
      let far = length(away);
      // Four times the push at twice the distance. Keep the hot puff above local.
      let scale = select(1.0, 4.0, (S.big_gusts & (1u << i)) != 0u);
      v += 2.6 * S.gusts[i].w * scale * exp(-far * far / (0.0072 * scale)) * away / (far + 0.01);
    }
  }
  if (S.tool != 0u) {
    let z = WALL + uv.z * SPAN_Z;
    v = driven(v, vec2f((uv.x - 0.5) * span().x, uv.y * VIEW_HEIGHT - SLANT * z), z);
  }
  v /= 1.0 + DT * (0.75 + 0.91 * length(v));
  if (id.z == 0u) { v.z = max(0.0, v.z); }
  if (id.z + 1u == d.z) { v.z = -gust * (0.085 + 0.11 * draw) * (1.0 - uv.y); }
  if (id.x == 0u || id.x + 1u == d.x) { v.x = 0.0; }
  let expansion = air * h.x * (2.85 * s.w + 2.1 * s.y * hot);
  textureStore(out_a, id, vec4f(air * v, expansion));
}

// Until the projection the flow fills only a corner of its texture.
fn at(q: vec3i, d: vec3u) -> vec3f { return textureLoad(vel, clamp(q, vec3i(0), vec3i(d) - 1), 0).xyz; }

@compute @workgroup_size(8, 8)
fn divergence(@builtin(global_invocation_id) id: vec3u) {
  let d = textureDimensions(out_a);
  let h = span() / vec3f(d);
  let c = vec3i(id);
  let dx = 0.5 * (at(c + X3, d) - at(c - X3, d));
  let dy = 0.5 * (at(c + Y3, d) - at(c - Y3, d));
  let dz = 0.5 * h.x / h.z * (at(c + Z3, d) - at(c - Z3, d));
  let w = vec3f(dy.z - dz.y, dz.x - dx.z, dx.y - dy.x) / h.x;
  textureStore(out_a, id, vec4f(w, length(w)));
  rhs[index3(id, d)] = textureLoad(vel, c, 0).w - (dx.x + dy.y + dz.z);
}

fn pressure(c: vec3i, d: vec3u) -> f32 {
  return p_in[index3(vec3u(clamp(c, vec3i(0), vec3i(d) - 1)), d)];
}

@compute @workgroup_size(8, 8)
fn relax(@builtin(global_invocation_id) id: vec3u) {
  let d = vec3u(G.nx / 4u, G.ny / 4u, S.slices);
  let h = span() / vec3f(d);
  let wz = h.x * h.x / (h.z * h.z);
  let c = vec3i(id);
  let k = index3(id, d);
  let xy = pressure(c - X3, d) + pressure(c + X3, d) + pressure(c - Y3, d) + pressure(c + Y3, d);
  let z = pressure(c - Z3, d) + pressure(c + Z3, d);
  let p = (rhs[k] + xy + wz * z) / (4.003 + 2.0 * wz);
  p_out[k] = mix(p_in[k], p, 0.87);
}

@compute @workgroup_size(4, 4, 4)
fn project(@builtin(global_invocation_id) id: vec3u) {
  let d = textureDimensions(out_a);
  let h = span() / vec3f(d);
  let c = vec3i(id);
  let grad = 0.5 * vec3f(pressure(c + X3, d) - pressure(c - X3, d), pressure(c + Y3, d) - pressure(c - Y3, d),
    h.x / h.z * (pressure(c + Z3, d) - pressure(c - Z3, d)));
  let open = textureSampleLevel(geo, lin, center(id, d), 0.0).x;
  let v = textureLoad(vel, c, 0).xyz - grad;
  textureStore(out_a, id, vec4f(clamp(v * open, vec3f(-1.8, -1.6, -0.75), vec3f(1.8, 3.5, 0.75)), 0.0));
}

@compute @workgroup_size(8, 8)
fn adopt(@builtin(global_invocation_id) id: vec3u) {
  let d = textureDimensions(out_a);
  let prev = textureDimensions(gas);
  var uv = center(id, d);
  let ratio = f32(d.x * prev.y) / f32(d.y * prev.x);
  uv.x = 0.5 + (uv.x - 0.5) * ratio;
  // A new cell can fall inside wood even when its old neighbors held gas.
  let open = textureSampleLevel(geo, lin, center(id, d), 0.0).x;
  let edge = 0.5 - abs(uv.x - 0.5);
  var present = select(0.0, open, edge > 0.0);
  // gridFor rounds up by less than 32 gas cells. Fade the old hidden margin
  // only when the picture has grown beyond that rounding allowance.
  let grid = textureDimensions(geo);
  if ((grid.x - 32u) * prev.y >= grid.y * prev.x) {
    present *= smoothstep(0.0, 0.1, edge * VIEW_HEIGHT * f32(prev.x) / f32(prev.y));
  }
  textureStore(out_a, id, present * textureSampleLevel(gas, lin, uv, 0.0));
}
