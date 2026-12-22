// Stored at entry to a new pose. At the old fixed tick the correction is
// the heat leaving the previous pose minus what the new one sees.
struct Point {
  contact: vec2f, // hot, opening weight
  field: vec2f,   // correction away from the bed, bed difference at entry
  kept: vec2f,    // strongest past visit's bracket and hot (negative if marked)
}

@group(0) @binding(5) var<storage, read> points: array<Point>;
@group(0) @binding(6) var<storage, read> THERM: array<f32>;
@group(0) @binding(11) var<storage, read_write> ledger: array<Point>;

// Match the float32x3 vertex stride. A vec3f in a storage array would take 16 bytes.
struct Position { x: f32, y: f32, z: f32 }
@group(0) @binding(12) var<storage, read> positions: array<Position>;

fn fitted(i: u32) -> vec3f {
  let p = positions[i];
  return vec3f(p.x, p.y, p.z);
}

fn posed(t: Pose, p: vec3f) -> vec3f {
  if (t.moved > 0.0) { return t.rotation * p + t.offset; }
  return p;
}

// The strips cover today's visible wood. Prior points can lie outside them.
fn prior_exposure(p: vec3f, own: u32) -> f32 {
  let bed = max(p.y - bed_base(bed_row(p.x), p.z), 0.0);
  var nearest = min(bed, CONTACT);
  for (var n = 0u; n < log_count(); n++) {
    if (n != own) { nearest = gap_to_wood(p, n, nearest, visits.prior); }
  }
  return contact_heat(bed, nearest);
}

fn heat_grid(p: vec3f) -> vec2f {
  let dims = visits.dims;
  return in_picture(p) * (f32(dims.y) / VIEW_HEIGHT) + vec2f(0.5 * f32(dims.x), 0.0);
}

fn warmth(p: vec3f) -> vec2f {
  let g = heat_grid(p);
  let dims = visits.dims;
  let t = heat_at(g, dims);
  return vec2f(t, heat_at(vec2f(g.x, BED_MIDDLE * (f32(dims.y) / VIEW_HEIGHT)), dims) - t - LOW_GAIN);
}

fn sites() -> u32 { return (2u * cap + body + 1u) * angles; }

@compute @workgroup_size(64)
fn carry(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= sites()) { return; }
  let n = visits.jobs[id.y];
  let visit = visits.piece[log_slot(n)];
  let p = fitted(n * sites() + id.x);
  let old = posed(poses[visits.prior + n], p);
  let h = prior_exposure(old, n);
  let m = marked(old.y, h);
  let a = warmth(old);
  let b = warmth(posed(poses[n], p));
  let i = visit.bank * sites() + id.x;
  let v = ledger[i];
  let w = visit.fade;
  // A pose contributes U on exit less its decayed U at entry. Keep the
  // heaviest visit's height test in the pixel. Fold the lighter one here.
  let left = vec2f(a.y - w * v.field.y, select(h, -h, m));
  let past = vec2f(w * v.kept.x, v.kept.y);
  let swap = visit.mode == 3u;
  let fold = select(left, past, swap);
  let e = w * v.field.x + (a.x - b.x) + select(0.0, fold.x, fold.y < 0.0);
  ledger[i] = Point(mix(influence(h), v.contact, w), vec2f(e, b.y), select(past, left, swap));
}

// Interpolate over the same diagonal as Timber.indices. End faces run
// from the centre to the fitted rim, which may have a split or a bevel.
fn memory(n: u32, visit: Visit, p: vec3f, end: bool, low: bool) -> Point {
  let l = log_at(n);
  let f = timber(l);
  let q = (p - l.a) * f.basis;
  let yz = q.yz - bend(f, q.x);
  let turn = f32(angles) * fract(atan2(yz.y, yz.x) / TAU + 1.0);
  let j = u32(turn) % angles;
  let k = (j + 1u) % angles;
  let t = fract(turn);
  var ring = f32(cap) + f32(body) * clamp(q.x / f.len, 0.0, 1.0);
  if (end) {
    let second = q.x > 0.5 * f.len;
    // Chips shift the radius on the cut. Estimate from the rim, then
    // refine once from the ring actually under this point.
    var u = f32(cap);
    for (var pass_index = 0u; pass_index < 2u; pass_index++) {
      let r = max(1u, u32(round(u)));
      let base = n * sites() + select(r, 2u * cap + body - r, second) * angles;
      let a = (fitted(base + j) - l.a) * f.basis;
      let b = (fitted(base + k) - l.a) * f.basis;
      let ra = length(a.yz - bend(f, a.x));
      let rb = length(b.yz - bend(f, b.x));
      u = min(f32(cap), f32(r) * length(yz) / mix(ra, rb, t));
    }
    ring = select(u, f32(2u * cap + body) - u, second);
  }
  let i = min(u32(ring), 2u * cap + body - 1u);
  let u = ring - f32(i);
  let d = u + t - 1.0;
  let ids = i * angles + vec3u(k, j + angles, select(j, k + angles, d > 0.0));
  let base = visit.bank * sites();
  let a = points[base + ids.x];
  let b = points[base + ids.y];
  let c = points[base + ids.z];
  let w = vec3f(min(t, 1.0 - u), min(u, 1.0 - t), abs(d));
  var field = w.x * a.field + w.y * b.field + w.z * c.field;
  if (!low) {
    // The heat edge above the bed is sharper than a triangle. Blend it
    // with its correction, then subtract the pixel's own reading below.
    let pose = poses[select(n, visits.prior + n, visit.mode == 2u)];
    for (var r = 0u; r < 3u; r++) {
      let site = posed(pose, fitted(n * sites() + ids[r]));
      field.x += w[r] * heat_at(heat_grid(site), visits.dims);
    }
  }
  return Point(w.x * a.contact + w.y * b.contact + w.z * c.contact, field,
    vec2f(dot(w, vec3f(a.kept.x, b.kept.x, c.kept.x)), dot(w, abs(vec3f(a.kept.y, b.kept.y, c.kept.y)))));
}

fn correction(h: Hit, terms: vec3f, visit: Visit, xy: vec2f) -> f32 {
  let n = h.what - 3u;
  let pose = poses[n];
  var p = h.p;
  if (pose.moved > 0.0) { p = (p - pose.offset) * pose.rotation; }
  var hot = terms.x;
  var low = marked(h.p.y, hot);
  let weights = vec2f(HOT_GAIN, terms.y);
  var shift = 0.0;
  var own = 0.0;
  let preview = visit.mode == 2u;
  if (preview) {
    // The picture can move before the solver. Keep the last tick's heat.
    let old = posed(poses[visits.prior + n], p);
    let b = warmth(vec3f(xy, 0.0));
    shift = -b.x - select(0.0, b.y, low) - dot(weights, influence(hot));
    hot = prior_exposure(old, n);
    low = marked(old.y, hot);
    let a = warmth(old);
    own = a.x;
    shift += a.x + select(0.0, a.y, low) + dot(weights, influence(hot));
    if (visit.fade == 0.0) { return shift; }
  } else if (!low) {
    own = heat_at(heat_grid(vec3f(xy, 0.0)), visits.dims);
  }
  let v = memory(n, visit, p, terms.z > 0.0, low);
  let home = marked(dot(visit.home, vec4f(p, 1.0)), v.kept.y);
  let delta = v.field.x + select(0.0, v.kept.x, home) - select(own, v.field.y, low)
    + dot(weights, v.contact - influence(hot));
  return shift + select(1.0, visit.fade, preview) * delta;
}
