// The hearth: the floor, the bed of embers, the logs and the back wall. x runs from the
// middle to the right, y up from the bottom of the picture and z toward the viewer from
// the middle of the fire's depth, in meters. The viewer looks a little down: a point
// `z` toward them shows `SLANT * z` lower. The including module defines `scn(i)`, the
// scene buffer the host lays out in scene.ts.

const FLOOR: f32 = 0.06;
const SLANT: f32 = 0.25;
const WALL: f32 = -0.2;
const LIGHT_HEIGHT: f32 = 0.2;
const BED_DEPTH: f32 = 0.035;
const BED_TOP: f32 = FLOOR + BED_DEPTH;
const BED_FRONT: f32 = 0.095;
const FRONT_JAG: f32 = 0.035;
/** How far apart the bed's lumps and hollows lie, meters. */
const LUMP: f32 = 0.11;
const BED_BACK: f32 = 0.13;
const FRONT_RAMP: f32 = 0.04;
const BACK_RAMP: f32 = 0.05;
const INSET: f32 = 0.005;
const BLOCK: vec2f = vec2f(0.022, 0.017);
const CRACK: f32 = 0.0025;
const RING: f32 = 0.004;
const GAP: f32 = 0.04;
const WARMTH: f32 = 0.045;
const LAYER: f32 = 0.03;
const GAP_GAS: f32 = 1.6;
const WOOD_GAS: f32 = 0.02;
const BED_GAS: f32 = 0.05;
const EMBER_REACH: f32 = 0.025;
const WOOD_HEAT: f32 = 0.0;
const EMISSIVITY: f32 = 0.8;
const CHAR: vec3f = vec3f(0.028, 0.026, 0.025);
const END_GRAIN: vec3f = vec3f(0.075, 0.055, 0.04);
const ASHEN: f32 = 0.35;
const ASH: vec3f = vec3f(0.11, 0.1, 0.095);
/** Fine ash and dust between the lumps of charcoal. */
const DUST: vec3f = vec3f(0.17, 0.155, 0.14);
const STONE: vec3f = vec3f(0.18, 0.15, 0.12);
const BRICK: vec3f = vec3f(0.2, 0.11, 0.07);
const MORTAR: vec3f = vec3f(0.14, 0.12, 0.1);
const BRICK_SIZE: vec2f = vec2f(0.23, 0.07);
const JOINT: f32 = 0.008;
const WALL_LIGHT: f32 = 0.8;
const LOG_FAR_LIGHT: f32 = 0.4;
const PI: f32 = 3.14159265;
const TAU: f32 = 6.2831853;

const LOGS_AT: u32 = 16u;
const LOG_LEN: u32 = 16u;

fn scn_key(i: u32) -> vec2u { return vec2u(bitcast<u32>(scn(i)), bitcast<u32>(scn(i + 1u))); }
fn bed_half() -> f32 { return scn(0u); }
fn bed_slope() -> f32 { return scn(1u); }
fn log_count() -> u32 { return u32(scn(2u)); }
fn pitch() -> f32 { return scn(3u); }
fn lumps_key() -> vec2u { return scn_key(4u); }
fn pieces_key() -> vec2u { return scn_key(6u); }
fn blocks_key() -> vec2u { return scn_key(8u); }
fn bricks_key() -> vec2u { return scn_key(10u); }

struct Log { a: vec3f, b: vec3f, ra: f32, rb: f32, girth: vec4f, kind: u32, grain: i32, solid: bool }

const SPLIT: u32 = 2u;

fn log_at(n: u32) -> Log {
  let o = LOGS_AT + n * LOG_LEN;
  return Log(
    vec3f(scn(o), scn(o + 1u), scn(o + 2u)), vec3f(scn(o + 3u), scn(o + 4u), scn(o + 5u)), scn(o + 6u), scn(o + 7u),
    vec4f(scn(o + 8u), scn(o + 9u), scn(o + 10u), scn(o + 11u)), u32(scn(o + 12u)), i32(scn(o + 13u)), scn(o + 14u) > 0.5,
  );
}

/** The log's radius `u` of the way from `a` to `b`: its taper, and a girth that swells and narrows in three parts. */
fn radius_at(l: Log, u: f32) -> f32 {
  let t = 3.0 * clamp(u, 0.0, 1.0);
  let i = min(u32(t), 2u);
  return mix(l.ra, l.rb, clamp(u, 0.0, 1.0)) * mix(l.girth[i], l.girth[i + 1u], t - f32(i));
}

// Where a point shows in the picture.
fn in_picture(p: vec3f) -> vec2f { return vec2f(p.x, p.y - SLANT * p.z); }

// ---- The bed of embers ----

fn bed_edge(x: f32) -> f32 {
  return smooth01((bed_half() - abs(x)) / max(bed_slope(), 1e-6));
}

// What the bed is at `x`: how thick its lumps make it, how far the bed reaches there
// across the hearth, and where its front and back edges lie. As `bedBase` in scene.ts.
struct BedRow { lumps: f32, edge: f32, front: f32, back: f32, outer: f32 }

fn bed_row(x: f32) -> BedRow {
  return BedRow(
    0.7 + 0.3 * noise(lumps_key(), x / LUMP, 0.5), bed_edge(x),
    BED_FRONT + FRONT_JAG * (0.7 * noise(lumps_key(), x / 0.09, 2.5) + 0.3 * noise(lumps_key(), x / 0.03, 3.5)),
    -BED_BACK + 0.02 * noise(lumps_key(), x / 0.09, 4.5),
    smooth01((bed_half() + END_SPILL - abs(x)) / END_SPILL),
  );
}

fn bed_base(b: BedRow, z: f32) -> f32 {
  return FLOOR + BED_DEPTH * b.lumps * b.edge * smooth01((b.front - z) / FRONT_RAMP) * smooth01((z - b.back) / BACK_RAMP);
}

// The bed's top where the flames rise from it, in the middle of the fire's depth.
fn bed_top(x: f32) -> f32 { return bed_base(bed_row(x), 0.0); }

// ---- The hearth on the simulation grid ----

// A log as the picture shows it: along its axis from `a`, across it, and outside its
// outline, meters. Its side shows as a band as wide as the log, and each cut end as an
// ellipse, rounder the more it faces the viewer.
fn footprint(l: Log, p: vec2f) -> vec3f {
  let a = in_picture(l.a);
  let b = in_picture(l.b);
  let ab = b - a;
  let len = length(ab);
  let dir = select(vec2f(1.0, 0.0), ab / len, len > 1e-5);
  let d = p - a;
  let along = dot(d, dir);
  let across = d.y * dir.x - d.x * dir.y;
  let u = clamp(along / max(len, 1e-5), 0.0, 1.0);
  let r = radius_at(l, u);
  let band = max(max(-along, along - len), abs(across) - r);
  let axis = normalize(l.b - l.a);
  let face = max(abs(dot(axis, normalize(vec3f(0.0, -SLANT, -1.0)))), 0.05);
  let ea = (length(vec2f(along / (face * l.ra * l.girth.x), across / (l.ra * l.girth.x))) - 1.0) * face * l.ra;
  let eb = (length(vec2f((along - len) / (face * l.rb * l.girth.w), across / (l.rb * l.girth.w))) - 1.0) * face * l.rb;
  return vec3f(along, across, min(band, min(ea, eb)));
}

fn log_below(l: Log, x: f32, y: f32) -> bool {
  let a = in_picture(l.a);
  let b = in_picture(l.b);
  if (abs(b.x - a.x) < 1e-4) { return abs(x - a.x) < l.ra && y < min(a.y, b.y); }
  if (x < min(a.x, b.x) || x > max(a.x, b.x)) { return false; }
  return y < mix(a.y, b.y, (x - a.x) / (b.x - a.x));
}

struct Ground { solid: bool, gas: f32, heat: f32 }

// Whether the log shows at the picture's point (x, y), as its cylinder: the flow does not
// need the shape of its broken ends, which the picture hides the flames behind anyway,
// and marching them here made the flow's shader slow to build.
fn covers(l: Log, x: f32, y: f32) -> bool { return log_hit(l, ray_from(x, y), ray_dir()).x > 0.0; }

fn ground_at(x: f32, y: f32, h: f32) -> Ground {
  let layer = max(LAYER, 1.5 * h);
  let reach = max(EMBER_REACH, 1.5 * h);
  let inset = max(INSET, h);
  let top = bed_top(x);
  let above_bed = y - top;
  if (above_bed < 0.0) { return Ground(true, 0.0, 0.0); }
  var first = vec3f(1e30, 0.0, 0.0);
  var second = vec3f(1e30, 0.0, 0.0);
  if (top > FLOOR) { first = vec3f(above_bed, bed_edge(x), 0.0); }
  var under = false;
  for (var n = 0u; n < log_count(); n++) {
    let l = log_at(n);
    let raw = footprint(l, vec2f(x, y)).z + inset;
    // Only the middle row stands across the fire's depth. The gas passes in front of
    // the logs before it and behind those behind it, and takes their gas along. The
    // wall is the log as the picture shows it, shrunk by the inset, so the flames meet
    // the wood where it is drawn.
    if (l.solid && raw < 0.02 && covers(l, x, y) && covers(l, x - inset, y) && covers(l, x + inset, y)
      && covers(l, x, y - inset) && covers(l, x, y + inset)) {
      return Ground(true, 0.0, 0.0);
    }
    let d = max(raw, 0.0);
    if (d < first.x) {
      second = first;
      first = vec3f(d, 1.0, 1.0);
    } else if (d < second.x) {
      second = vec3f(d, 1.0, 1.0);
    }
    if (l.solid) { under = under || log_below(l, x, y); }
  }
  let wood = first.z > 0.5;
  let facing = second.y * exp(-second.x / GAP);
  let base = select(BED_GAS, WOOD_GAS, wood);
  let gas = select(1.0, 0.0, under) * max(1.0 - first.x / layer, 0.0) * (LAYER / layer)
    * first.y * min(base + GAP_GAS * facing, 1.0);
  let hot = select(first.y, min(WOOD_HEAT + (1.0 - WOOD_HEAT) * facing, 1.0), wood);
  let heat = max(1.0 - first.x / reach, 0.0) * hot;
  return Ground(false, gas, heat);
}

// ---- Rays from the viewer ----

// The ray through the picture's point (x, y): it starts in front of everything and runs
// down and back, so `t` along it is distance from that start.
const RAY_START: f32 = 0.6;
fn ray_dir() -> vec3f { return normalize(vec3f(0.0, -SLANT, -1.0)); }
fn ray_from(x: f32, y: f32) -> vec3f { return vec3f(x, y + SLANT * RAY_START, RAY_START); }

// Where a ray first meets a capped cone from `pa`, radius `ra`, to `pb`, radius `rb`:
// the distance and the outward normal, and a negative distance for none. After Inigo
// Quilez's capped cone intersection.
fn cone_hit(ro: vec3f, rd: vec3f, pa: vec3f, pb: vec3f, ra: f32, rb: f32) -> vec4f {
  let ba = pb - pa;
  let oa = ro - pa;
  let ob = ro - pb;
  let m0 = dot(ba, ba);
  let m1 = dot(oa, ba);
  let m2 = dot(rd, ba);
  let m3 = dot(rd, oa);
  let m5 = dot(oa, oa);
  let m9 = dot(ob, ba);
  if (m1 < 0.0) {
    let q = oa * m2 - rd * m1;
    if (dot(q, q) < ra * ra * m2 * m2) { return vec4f(-m1 / m2, -ba * inverseSqrt(m0)); }
  } else if (m9 > 0.0) {
    let t = -m9 / m2;
    let q = ob + rd * t;
    if (dot(q, q) < rb * rb) { return vec4f(t, ba * inverseSqrt(m0)); }
  }
  let rr = ra - rb;
  let hy = m0 + rr * rr;
  let k2 = m0 * m0 - m2 * m2 * hy;
  let k1 = m0 * m0 * m3 - m1 * m2 * hy + m0 * ra * rr * m2;
  let k0 = m0 * m0 * m5 - m1 * m1 * hy + m0 * ra * (rr * m1 * 2.0 - m0 * ra);
  let h = k1 * k1 - k2 * k0;
  if (h < 0.0) { return vec4f(-1.0); }
  let t = (-k1 - sqrt(h)) / k2;
  let y = m1 + t * m2;
  if (y < 0.0 || y > m0) { return vec4f(-1.0); }
  return vec4f(t, normalize(m0 * (m0 * (oa + t * rd) + rr * ba * ra) - ba * hy * y));
}

// A log as three cones joined end to end, for its girth.
fn log_hit(l: Log, ro: vec3f, rd: vec3f) -> vec4f {
  var best = vec4f(-1.0);
  for (var k = 0u; k < 3u; k++) {
    let u0 = f32(k) / 3.0;
    let u1 = f32(k + 1u) / 3.0;
    let h = cone_hit(ro, rd, mix(l.a, l.b, u0), mix(l.a, l.b, u1), radius_at(l, u0), radius_at(l, u1));
    if (h.x > 0.0 && (best.x < 0.0 || h.x < best.x)) { best = h; }
  }
  return best;
}

/** How far back from where it was cut a log's end may be broken or split, meters. */
const END_DEPTH: f32 = 0.05;

// The log's own directions: its axis, and two square to it, the first toward the viewer
// for a log lying across, the second up.
struct Axes { axis: vec3f, e1: vec3f, e2: vec3f, len: f32 }

fn axes_of(l: Log) -> Axes {
  let ab = l.b - l.a;
  let len = length(ab);
  let axis = ab / len;
  var e1 = cross(axis, vec3f(0.0, 1.0, 0.0));
  if (dot(e1, e1) < 1e-6) { e1 = vec3f(0.0, 0.0, 1.0); }
  e1 = normalize(e1);
  return Axes(axis, e1, cross(e1, axis), len);
}

// How far the end of log `l` at `side`, 0 for the end at `a` and 1 for the end at `b`, is
// gone back along the axis at `c`, a point of its section in units of the radius `r`, and
// which kind of end it is. Most ends are not clean cuts: a cut charred to a rounded rim, a
// break with jagged splinters, or a split with one side gone, as the log's number has it.
struct End { back: f32, kind: u32 }

fn end_of(l: Log, side: u32, c: vec2f, r: f32) -> End {
  let h = coal_hash(bitcast<u32>(l.grain) * 7919u + side * 104729u + 17u);
  let pick = f32(h & 1023u) / 1024.0;
  let out = min(length(c), 1.0);
  let rim = 0.1 * r * pow(out, 4.0);
  if (pick < 0.3) {
    return End(rim + 0.0025 * (1.0 + coal_noise(h, 3.0 * c)), 0u);
  }
  if (pick < 0.7) {
    let jag = 0.5 + 0.5 * coal_noise(h, 2.2 * c);
    let splinter = 0.5 + 0.5 * coal_noise(h + 5u, 6.0 * c + 0.8 * coal_noise(h + 6u, 3.0 * c));
    return End(0.6 * rim + END_DEPTH * (0.15 + 0.55 * jag) * (0.65 + 0.35 * splinter), 1u);
  }
  let way = TAU * f32((h >> 10u) & 1023u) / 1024.0;
  let across = dot(c, vec2f(cos(way), sin(way))) + 0.18 * coal_noise(h + 9u, 3.5 * c);
  let gone = smooth01((across + 0.1) / 0.1);
  return End(0.6 * rim + END_DEPTH * (0.08 + 0.85 * gone) + 0.004 * coal_noise(h + 3u, 7.0 * c), 2u);
}

// How far `p` lies outside log `l`, meters: past its side, or past an end gone back.
fn log_outside(l: Log, f: Axes, p: vec3f) -> f32 {
  let d = p - l.a;
  let along = dot(d, f.axis);
  let radial = d - f.axis * along;
  let r = radius_at(l, along / f.len);
  let c = vec2f(dot(radial, f.e1), dot(radial, f.e2)) / r;
  let s0 = end_of(l, 0u, c, r).back;
  let s1 = end_of(l, 1u, c, r).back;
  return max(length(radial) - r, max(s0 - along, along - (f.len - s1)));
}

// Where a ray first meets log `l`, and the normal there. Along its middle, where no end
// reaches, the cones answer. Near an end the ray goes on through the log in short steps
// to where its wood begins, then halves onto it; the normal is the slope of how far
// outside the wood a point lies.
fn log_meet(l: Log, ro: vec3f, rd: vec3f) -> vec4f {
  let h = log_hit(l, ro, rd);
  if (h.x < 0.0) { return h; }
  let f = axes_of(l);
  let along = dot(ro + h.x * rd - l.a, f.axis);
  if (along > END_DEPTH && along < f.len - END_DEPTH) { return h; }
  let far = h.x + 2.0 * (f.len + 3.0 * max(l.ra, l.rb));
  let back = log_hit(l, ro + far * rd, -rd);
  let t1 = select(h.x + 0.1, far - back.x, back.x > 0.0);
  let steps = 48;
  let dt = (t1 - h.x) / f32(steps);
  var prev = h.x;
  for (var k = 0; k <= steps; k++) {
    let t = h.x + f32(k) * dt;
    if (log_outside(l, f, ro + t * rd) <= 0.0) {
      var lo = prev;
      var hi = t;
      for (var m = 0; m < 7; m++) {
        let mid = 0.5 * (lo + hi);
        if (log_outside(l, f, ro + mid * rd) <= 0.0) { hi = mid; } else { lo = mid; }
      }
      let p = ro + hi * rd;
      let e = 0.002;
      let g = vec3f(
        log_outside(l, f, p + vec3f(e, 0.0, 0.0)) - log_outside(l, f, p - vec3f(e, 0.0, 0.0)),
        log_outside(l, f, p + vec3f(0.0, e, 0.0)) - log_outside(l, f, p - vec3f(0.0, e, 0.0)),
        log_outside(l, f, p + vec3f(0.0, 0.0, e)) - log_outside(l, f, p - vec3f(0.0, 0.0, e)),
      );
      return vec4f(hi, select(-rd, normalize(g), dot(g, g) > 1e-12));
    }
    prev = t;
  }
  return vec4f(-1.0);
}

// A cheap hash for the coals, which the bed's march asks for many times a pixel.
fn coal_hash(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}

fn fhash(seed: u32, x: i32, y: i32) -> f32 {
  return f32(coal_hash(seed ^ coal_hash(bitcast<u32>(x) ^ coal_hash(bitcast<u32>(y) + 0x9e3779b9u)))) * (1.0 / 4294967296.0);
}

// Smooth noise in octaves on the cheap hash, in [-1, 1], for the bed's fine texture.
fn coal_noise(seed: u32, p: vec2f) -> f32 {
  let i = vec2i(floor(p));
  let f = p - floor(p);
  let u = f * f * (3.0 - 2.0 * f);
  let a = fhash(seed, i.x, i.y);
  let b = fhash(seed, i.x + 1, i.y);
  let c = fhash(seed, i.x, i.y + 1);
  let d = fhash(seed, i.x + 1, i.y + 1);
  return 2.0 * mix(mix(a, b, u.x), mix(c, d, u.x), u.y) - 1.0;
}

fn coal_fbm(seed: u32, p: vec2f, octaves: i32) -> f32 {
  var sum = 0.0;
  var weight = 0.5;
  var total = 0.0;
  var q = p;
  for (var o = 0; o < octaves; o++) {
    sum += weight * coal_noise(seed + u32(o) * 101u, q);
    total += weight;
    weight *= 0.5;
    q *= 2.03;
  }
  return sum / total;
}

// Cellular noise on the cheap hash: the distances to the nearest and next nearest
// point, the nearest point's own number, and where it lies.
struct Chunk { near: f32, next: f32, id: f32, at: vec2f }

fn chunks(seed: u32, p: vec2f) -> Chunk {
  let i = vec2i(floor(p));
  var near = 9.0;
  var next = 9.0;
  var id = 0.0;
  var at = vec2f(0.0);
  for (var cy = -1; cy <= 1; cy++) {
    for (var cx = -1; cx <= 1; cx++) {
      let c = i + vec2i(cx, cy);
      let q = vec2f(c) + vec2f(0.15 + 0.7 * fhash(seed, c.x, c.y), 0.15 + 0.7 * fhash(seed + 1u, c.x, c.y));
      let d = length(p - q);
      if (d < near) {
        next = near;
        near = d;
        id = fhash(seed + 2u, c.x, c.y);
        at = q;
      } else if (d < next) {
        next = d;
      }
    }
  }
  return Chunk(near, next, id, at);
}

/** Lumps of charcoal of three sizes, meters across, and how high the largest stand. */
const BIG_COAL: f32 = 0.026;
const MID_COAL: f32 = 0.015;
const SMALL_COAL: f32 = 0.008;
const COAL_HIGH: f32 = 0.01;
/** How far beyond the bed's front edge and its ends loose coals lie on the floor, meters. */
const SPILL: f32 = 0.05;
const END_SPILL: f32 = 0.06;
/** The march's step through the layer the coals stand in, meters. */
const FINE_STEP: f32 = 0.001;

// Where coals lie: 1 in the bed, fewer and fewer on the floor in front of it.
fn coal_cover(b: BedRow, z: f32) -> f32 {
  let inside = smooth01((b.front + 0.01 - z) / 0.02) * smooth01((z - b.back) / BACK_RAMP);
  let loose = 0.35 * smooth01((b.front + SPILL - z) / SPILL) * smooth01((z - b.front + 0.02) / 0.02);
  // Past the bed's ends, too, a few loose coals lie on the floor.
  return max(b.edge * max(inside, loose), 0.3 * b.outer * (1.0 - b.edge) * inside);
}

// One size of charcoal at a plan point: how high its lump stands there as a share of the
// most, which lump it is, and how far inside the lump's outline the point lies, in cells.
// A lump is broken charcoal: its cell of the cellular noise pulled in from its neighbours
// by a gap of its own, so lumps are angular and lie unevenly apart, and its top is broken
// off at a slant of its own. Whether a lump lies there is decided where its middle lies,
// so the bed's edges take or leave whole lumps and never cut one.
fn lump(seed: u32, x: f32, z: f32, size: f32, shift: f32, b: BedRow, more: f32) -> vec3f {
  let p = vec2f(x, z) / size + shift;
  let c = chunks(seed, p);
  if (c.id >= more * coal_cover(b, (c.at.y - shift) * size)) { return vec3f(0.0, c.id, 0.0); }
  let gap = 0.05 + 0.25 * fract(13.1 * c.id);
  let inside = c.next - c.near - gap;
  let way = TAU * fract(3.3 * c.id);
  let slant = 0.6 * fract(5.7 * c.id) * dot(p - c.at, vec2f(cos(way), sin(way)));
  let h = smooth01(inside / 0.25) * clamp(0.55 + 0.45 * fract(7.1 * c.id) + slant, 0.25, 1.15);
  return vec3f(h, c.id, inside);
}

// The charcoal at a plan point: how high it stands above the bed's base, which lump it is
// (the middle size from 2 on, the small from 4), and how far inside the lump's outline.
fn coal_at(x: f32, z: f32, b: BedRow) -> vec3f {
  let seed = pieces_key().x;
  let big = lump(seed, x, z, BIG_COAL, 0.0, b, 0.6);
  let mid = lump(seed ^ 0x51ed27u, x, z, MID_COAL, 0.37, b, 0.7);
  let small = lump(seed ^ 0x2c1b3c6du, x, z, SMALL_COAL, 0.71, b, 0.85);
  let hm = 0.65 * mid.x;
  let hs = 0.4 * small.x;
  if (big.x >= hm && big.x >= hs) { return vec3f(COAL_HIGH * big.x, big.y, big.z); }
  if (hm >= hs) { return vec3f(COAL_HIGH * hm, 2.0 + mid.y, mid.z); }
  return vec3f(COAL_HIGH * hs, 4.0 + small.y, small.z);
}

struct BedHit { z: f32, coal: vec3f, hit: bool }

// Marches the ray at (x, y) back through the bed, from where it could first meet a coal
// to where it meets the floor: steps of a few millimeters over the bed's top plus its
// highest coal, then within that layer steps as long as the ray's height above the
// coals allows without passing over a coal's top, whose sides rise no steeper than
// `STEEPEST_COAL`, then halving onto the surface. A ray that grazes a coal's top is
// still caught, so the coals' outlines do not break into pixels.
const STEEPEST_COAL: f32 = 6.0;

fn bed_hit(x: f32, y: f32, b: BedRow) -> BedHit {
  var miss = BedHit(0.0, vec3f(0.0), false);
  let floor_z = (FLOOR - y) / SLANT;
  var z = min(b.front + SPILL, (FLOOR + BED_DEPTH + COAL_HIGH - y) / SLANT);
  let stop = max(floor_z, max(b.back, WALL));
  if (z <= stop) { return miss; }
  let step = 0.003;
  var last = z;
  for (var n = 0; n < 400 && z > stop; n++) {
    let ry = y + SLANT * z;
    let base = bed_base(b, z);
    let coals = COAL_HIGH * select(0.0, 1.0, b.outer > 0.0 && z < b.front + SPILL + BIG_COAL);
    var next = step;
    if (ry <= base + coals) {
      let c = coal_at(x, z, b);
      let top = base + c.x;
      // Bare floor between loose coals is the floor's, not the bed's.
      if (ry <= top && top > FLOOR + 2e-4) {
        var hi = last;
        var lo = z;
        for (var k = 0; k < 8; k++) {
          let m = 0.5 * (hi + lo);
          let cm = coal_at(x, m, b);
          if (y + SLANT * m <= bed_base(b, m) + cm.x) { lo = m; } else { hi = m; }
        }
        let zc = 0.5 * (hi + lo);
        return BedHit(zc, coal_at(x, zc, b), true);
      }
      next = clamp((ry - top) / (SLANT + STEEPEST_COAL), 1.5e-4, FINE_STEP);
    }
    last = z;
    z -= next;
  }
  return miss;
}

fn bed_normal(x: f32, z: f32, b: BedRow) -> vec3f {
  let e = 0.0015;
  let hz = bed_base(b, z) + coal_at(x, z, b).x;
  let hx = bed_base(b, z) + coal_at(x + e, z, b).x;
  let hz2 = bed_base(b, z + e) + coal_at(x, z + e, b).x;
  return normalize(vec3f(-(hx - hz) / e, 1.0, -(hz2 - hz) / e));
}

// ---- What each pixel of the hearth shows, before the flames ----

struct Surface {
  albedo: vec3f, normal: vec3f, near: f32, far: f32, front: f32,
  glow: f32, heat: f32, ember_light: f32, gas: f32,
}

fn surface_add(a: Surface, b: Surface, w: f32) -> Surface {
  return Surface(
    a.albedo + w * b.albedo, a.normal + w * b.normal, a.near + w * b.near, a.far + w * b.far,
    a.front + w * b.front, a.glow + w * b.glow, a.heat + w * b.heat, a.ember_light + w * b.ember_light, a.gas + w * b.gas,
  );
}

fn fill(d: f32) -> f32 { return clamp(d / pitch() + 0.5, 0.0, 1.0); }

// How near a point lies to wood or embers other than log `own`, as 1 at a touch.
fn exposure(p: vec3f, own: u32) -> f32 {
  var nearest = max(p.y - bed_base(bed_row(p.x), p.z), 0.0);
  for (var n = 0u; n < log_count(); n++) {
    if (n == own) { continue; }
    let l = log_at(n);
    let ab = l.b - l.a;
    let u = clamp(dot(p - l.a, ab) / dot(ab, ab), 0.0, 1.0);
    nearest = min(nearest, max(length(p - l.a - u * ab) - radius_at(l, u), 0.0));
  }
  return exp(-nearest / WARMTH);
}

// Smooth noise in octaves, each half the size and half the weight of the last.
fn fbm2(key: vec2u, p: vec2f, octaves: i32) -> f32 {
  var sum = 0.0;
  var weight = 0.5;
  var total = 0.0;
  var q = p;
  for (var o = 0; o < octaves; o++) {
    sum += weight * noise(key, q.x, q.y + f32(o) * 31.7);
    total += weight;
    weight *= 0.5;
    q *= 2.03;
  }
  return sum / total;
}

// How far a point lies inside its cell of cellular noise, 0 at the cell's edge, and
// which way that grows: the relief of a convex block, as a slope.
fn relief(key: vec2u, p: vec2f) -> vec3f {
  let d = 0.05;
  let c = cells(key, p.x, p.y);
  let cx = cells(key, p.x + d, p.y);
  let cy = cells(key, p.x, p.y + d);
  let e = c.y - c.x;
  return vec3f(e, ((cx.y - cx.x) - e) / d, ((cy.y - cy.x) - e) / d);
}

// The back wall at height `y` above the floor's level, seen from `x`.
fn wall(x: f32, y: f32) -> Surface {
  let v = (y - FLOOR) / BRICK_SIZE.y;
  let course = floor(v);
  let u = x / BRICK_SIZE.x + 0.5 * (course - 2.0 * floor(course / 2.0));
  let brick = floor(u);
  let fu = u - brick;
  let fv = v - course;
  let edge = min(min(fu, 1.0 - fu) * BRICK_SIZE.x, min(fv, 1.0 - fv) * BRICK_SIZE.y);
  let worn = 0.0015 * fbm2(bricks_key(), vec2f(x, y) / 0.01, 2);
  let joint = clamp(1.0 - (edge + worn - 0.5 * JOINT) / pitch(), 0.0, 1.0);
  let grain = fbm2(bricks_key(), vec2f(x, y) / 0.012 + 40.0, 3);
  let tone = (0.82 + 0.14 * lattice(bricks_key(), i32(brick), i32(course))) * (0.88 + 0.24 * grain);
  let q = x / max(bed_half(), 0.05);
  let soot = 1.0 - 0.6 * exp(-q * q) * (0.8 + 0.4 * fbm2(bricks_key(), vec2f(x / 0.08, y / 0.2), 2));
  let albedo = soot * (BRICK * tone + (MORTAR * (0.9 + 0.2 * grain) - BRICK * tone) * joint);
  return Surface(albedo, vec3f(0.0, 0.0, 1.0), 0.0, WALL_LIGHT, 1.0, 0.0, 0.0, 0.0, 1.0);
}

const SLAB: f32 = 0.3;
const SLAB_EDGE: f32 = 0.17;
// The viewer stands this far from the bed, meters: the hearth stones' joints spread
// toward the bottom edge as the floor comes nearer.
const VIEWER: f32 = 1.5;

// The hearth's floor at `x`, `z`: stone slabs, lit less the farther they lie from the
// fire, and the front face of the bed glowing onto them.
fn floor_surface(x: f32, z: f32) -> Surface {
  let d = max(z, 0.0);
  let near = VIEWER / (VIEWER - d);
  let u = x / near / SLAB;
  let slab = lattice(bricks_key(), i32(floor(u)), select(-7, -8, z > SLAB_EDGE));
  let edge = min(min(fract(u), 1.0 - fract(u)) * SLAB * near, abs(z - SLAB_EDGE) * SLANT);
  let joint = clamp(1.0 - (edge - 0.4 * JOINT * near) / pitch(), 0.0, 1.0);
  let out = max(z - BED_FRONT, 0.0);
  let lit = LIGHT_HEIGHT * LIGHT_HEIGHT / (LIGHT_HEIGHT * LIGHT_HEIGHT + out * out);
  let beyond = max(abs(x) - bed_half(), 0.0);
  let seen = 0.4 * BED_DEPTH / (BED_DEPTH + out) * smooth01(z / 0.03) * LIGHT_HEIGHT * LIGHT_HEIGHT / (LIGHT_HEIGHT * LIGHT_HEIGHT + beyond * beyond);
  let stone = 0.8 + 0.3 * fbm2(bricks_key(), vec2f(x / near / 0.02, z / 0.02) + 90.0, 4);
  let albedo = mix(STONE * (0.85 + 0.15 * slab) * stone, MORTAR * 0.6, joint);
  return Surface(albedo, vec3f(0.0, 1.0, 0.0), lit, lit, 0.5, 0.0, 0.0,
    EMISSIVITY * seen, 1.0);
}

/** Embers at the bed's front edge meet the room's air and lie under no flame: this much cooler, K. */
const FRONT_COOL: f32 = 260.0;
const BACK_COOL: f32 = 90.0;
/** The share of lumps that glow all over, and of the rest those whose cracks glow. */
const HOT_COALS: f32 = 0.07;
const CRACKED_COALS: f32 = 0.22;

// The bed of embers: broken charcoal of three sizes, heaped thicker in the middle, with
// loose lumps on the floor before it and fine ash and dust between. Most lumps are black,
// cracked across, and wear grey ash on their tops where they lie cooler, toward the front.
// Some glow along their cracks, and a few all over. How brightly comes from the bed's
// heat, see `thermal` in emit.wgsl, which composite.wgsl reads at the bed for these
// pixels, a little along it for each lump, so they pulse unevenly.
fn bed_surface(x: f32, y: f32, z: f32, coal: vec3f, normal: vec3f, b: BedRow) -> Surface {
  let id = fract(coal.y);
  let small = coal.y >= 4.0;
  let front = smooth01((z - (b.front - 0.03)) / 0.05);
  let loose = smooth01((z - b.front) / 0.01);
  // Fine texture lies on the lumps' faces, which look at the viewer: in the picture's
  // own plane, so it does not streak where the bed recedes.
  let q = vec2f(x, y - SLANT * z) + 3.0 * id;
  let seed = pieces_key().y;
  let speck = coal_fbm(seed, q / 0.002, 2);
  let dust = coal_fbm(seed + 7u, q / 0.0035, 3);
  let cool = -FRONT_COOL * front - 0.6 * FRONT_COOL * loose - BACK_COOL * smooth01((-0.06 - z) / 0.05);
  // Where along the bed the lump reads the bed's heat: a few centimeters either way.
  let along = fract(13.7 * id);
  if (coal.x < 2e-4) {
    // Ash and dust between the lumps, with a little glow where the bed is hot beneath.
    let albedo = DUST * (0.6 + 0.5 * dust) * (0.8 + 0.4 * speck);
    return Surface(albedo, normal, 1.0, 1.0, 0.5, EMISSIVITY * 0.1 * (1.0 - front) * (0.5 + 0.5 * dust),
      -200.0 + cool, -1.0 - along, 0.0);
  }
  // Cracks across each lump: wandering lines, open along part of their length.
  let line = coal_fbm(seed + 11u, q / 0.007, 2);
  let open = smooth01(2.0 * coal_noise(seed + 13u, q / 0.012) - 0.1);
  let crack = (1.0 - smooth01(abs(line) / 0.07)) * open;
  let pick = fract(5.9 * id);
  let hot = pick < HOT_COALS * (1.0 - 0.8 * front);
  let cracked = pick < (HOT_COALS + CRACKED_COALS) * (1.0 - 0.5 * front);
  let ashy = 0.8 * smooth01(1.8 * (front + 0.35 * normal.y + 0.4 * dust - 0.5));
  let albedo = mix(CHAR * (0.7 + 0.6 * speck) * (1.0 - 0.5 * crack), ASH * (0.8 + 0.4 * dust), ashy);
  var glows = 0.08 * crack * (1.0 - front);
  var heat = -160.0;
  if (hot) {
    glows = (0.6 + 0.4 * crack) * (1.0 - 0.7 * ashy);
    heat = -70.0 + 60.0 * crack;
  } else if (cracked) {
    glows = 0.9 * crack * (1.0 - 0.5 * ashy) + 0.05;
    heat = -20.0 + 50.0 * crack;
  }
  heat += 100.0 * (fract(9.1 * id) - 0.5) + cool - select(0.0, 30.0, small);
  return Surface(albedo, normal, 1.0, 1.0, 0.5, EMISSIVITY * glows, heat, -1.0 - along, 0.0);
}

// A log's end: charred black where it was cut, with its rings faint and checks across
// it that glow when hot. A broken or split end shows its wood where it broke deepest,
// fibrous and lighter, charred back toward its rim and splinters.
fn end_grain(n: u32, l: Log, p: vec3f, r: f32, dx: f32, dy: f32, normal: vec3f, end: End) -> Surface {
  let out = min(length(vec2f(dx, dy)) / r, 1.0);
  let angle = atan2(dy, dx);
  let lane = l.grain;
  let wobble = 0.4 * noise(blocks_key(), 2.0 * cos(angle) + 7.0 * f32(lane), 2.0 * sin(angle));
  let ring = abs(2.0 * (fract(out * r / RING + wobble) - 0.5));
  var check = 0.0;
  for (var k = 0; k < 4; k++) {
    let at = TAU * fract(0.5 + 0.5 * lattice(blocks_key(), lane, 9000 + k) + 0.25 * f32(k));
    let t = angle - at + PI;
    let turn = t - TAU * floor(t / TAU) - PI;
    let width = CRACK * (0.3 + 1.5 * out) * (0.6 + 0.4 * lattice(blocks_key(), lane, 9050 + k));
    let open = max(1.0 - abs(turn) * out * r / max(pitch(), width), 0.0) * min(2.0 * width / pitch(), 1.0);
    let start = 0.3 + 0.3 * fract(7.3 * lattice(blocks_key(), lane, 9070 + k));
    check = max(check, open * smooth01((out - start) / 0.12));
  }
  let hot = exposure(p, n);
  let fibre = 0.5 + 0.5 * coal_noise(coal_hash(bitcast<u32>(lane) + 3u), 7.0 * vec2f(dx, dy) / r);
  let tone = (0.85 + 0.08 * ring + 0.2 * fibre) * (1.0 - 0.6 * check);
  // A clean cut chars all over; a break or split shows fresh wood where it went deepest.
  var fresh = 0.0;
  if (end.kind != 0u) { fresh = 0.75 * smooth01(end.back / 0.035 - 0.3) * (1.0 - smooth01((out - 0.7) / 0.25)) * (1.0 - hot); }
  return Surface(
    // An end turned to the viewer looks away from the flames behind it: little of
    // their light falls on it from the front.
    tone * mix(CHAR, END_GRAIN, fresh), normal,
    1.0, LOG_FAR_LIGHT, 0.15,
    EMISSIVITY * max(check, 0.3 * (1.0 - fresh) * smooth01((out - 0.75) / 0.2)) * hot,
    -CHAR_COOL * (1.0 - hot) - 100.0 * (1.0 - check), 0.0, 1.0,
  );
}

const BARK: vec3f = vec3f(0.085, 0.066, 0.052);
const SPLIT_WOOD: vec3f = vec3f(0.13, 0.085, 0.05);
/** How much cooler than the bed char is where nothing else is near it, K. */
const CHAR_COOL: f32 = 280.0;
/** Fissures in the char glow this much cooler than the faces around them are hot, K. */
const FISSURE_COOL: f32 = 60.0;

// Wood that the fire has not charred yet: bark in long ridges with fissures between,
// lighter on their crests.
fn bark_ridge(l: Log, along: f32, around: f32) -> f32 {
  let lane = f32(l.grain) * 37.0;
  let wander = 1.2 * noise(blocks_key(), along / 0.06 + lane, around / 0.015);
  let spacing = 0.007 + 0.005 * fract(0.37 * lane);
  let ridge = smooth01(2.5 * abs(fract(around / spacing + wander) - 0.5) - 0.2);
  // Ridges break off along their length into plates.
  let plates = smooth01(2.5 * noise(blocks_key(), along / 0.035 + lane, around / 0.012 + 3.0) + 0.4);
  return ridge * plates;
}

fn bark(l: Log, along: f32, around: f32) -> vec3f {
  let lane = f32(l.grain) * 37.0;
  let tone = (0.8 + 0.3 * noise(blocks_key(), along / 0.03 + lane, around / 0.01 + 7.0)) * (0.35 + 0.65 * bark_ridge(l, along, around));
  return BARK * tone;
}

// The face of a split log: long grain, a few darker lines of late wood.
fn split_face(l: Log, along: f32, around: f32) -> vec3f {
  let lane = f32(l.grain) * 37.0;
  let lines = fbm2(blocks_key(), vec2f(along / 0.09 + lane, around / 0.0022), 3);
  let late = smooth01(abs(fract(around / 0.006 + 0.3 * lines) - 0.5) * 6.0 - 1.5);
  return SPLIT_WOOD * (0.7 + 0.35 * lines) * (1.0 - 0.35 * late);
}

// Wood: bark where the fire has not reached, black char where it has, split into blocks
// by fissures. A fissure is a fine crack of uneven width that opens and closes along the
// block's edge, so the net breaks into pieces rather than outlining every block. The
// fissures and the faces near the embers glow, only as hot as the char there is: the
// bed's heat, less where nothing else burns near. A log's cut ends show its end grain.
fn wood(n: u32, l: Log, p: vec3f, normal_in: vec3f) -> Surface {
  let f = axes_of(l);
  let axis = f.axis;
  let len = f.len;
  let along = dot(p - l.a, axis);
  let radial = p - l.a - axis * along;
  let e1 = f.e1;
  let e2 = f.e2;
  let r = radius_at(l, along / len);
  let c = vec2f(dot(radial, e1), dot(radial, e2));
  // The end's own faces, broken ones included, turn more along the log than across it.
  if (abs(dot(normal_in, axis)) > 0.55 && (along < END_DEPTH + 0.01 || along > len - END_DEPTH - 0.01)) {
    let side = select(0u, 1u, along > 0.5 * len);
    return end_grain(n, l, p, r, c.x, c.y, normal_in, end_of(l, side, c / r, r));
  }
  var normal = normal_in;
  let around = atan2(dot(radial, e2), dot(radial, e1)) * r;
  if (l.kind == SPLIT) {
    // The split face looks at the viewer; only its edges turn away.
    let facing = smooth01((normal.z - 0.55) / 0.2);
    normal = normalize(mix(normal, vec3f(0.0, 0.2, 1.0), facing));
  }

  let lane = f32(l.grain) * 37.0;
  let q = vec2f(along / BLOCK.x + lane, around / BLOCK.y);
  let cl = cells(blocks_key(), q.x, q.y);
  let apart = 0.5 * (cl.y - cl.x) * BLOCK.y;
  // A fissure opens along part of a block's edge and closes along the rest.
  let open = smooth01(2.2 * noise(blocks_key(), q.x * 2.3 + 40.0, q.y * 2.3) - 0.35);
  let width = CRACK * open * (0.4 + 0.9 * smooth01(noise(blocks_key(), q.x * 5.0, q.y * 5.0 + 9.0) + 0.5));
  let crack = max(1.0 - apart / max(pitch(), width), 0.0) * min(2.0 * width / pitch(), 1.0);

  let hot = exposure(p, n);
  let grain = fbm2(blocks_key(), vec2f(along / 0.012, around / 0.003) + lane, 3);
  let below = smooth01(0.5 - 2.0 * normal.y);
  // A log in the fire is charred nearly all over. Bark is left in ragged patches only
  // on its top, away from the embers and the other logs.
  let top_side = smooth01(2.0 * normal.y - 0.4);
  let charred = smooth01(0.9 + 2.0 * hot + below - 1.9 * top_side + 0.9 * grain);
  // The bark's ridges stand out from its fissures and catch the light.
  let round = cross(axis, normal);
  if (charred < 1.0 && l.kind != SPLIT && dot(round, round) > 1e-6) {
    let slope = (bark_ridge(l, along, around + 0.0008) - bark_ridge(l, along, around - 0.0008)) / 0.0016;
    normal = normalize(normal - normalize(round) * 0.0025 * slope * (1.0 - charred));
  }
  let ash = ASHEN * smooth01(2.0 * normal.y) * smooth01(2.0 * cl.z + 1.4 * grain + 0.2) * (1.0 - hot);
  let tone = (0.82 + 0.1 * cl.z + 0.1 * grain) * (1.0 - 0.8 * crack);
  let char_albedo = tone * (CHAR * 0.85 + (ASH - CHAR * 0.85) * ash);
  var raw = bark(l, along, around);
  if (l.kind == SPLIT) { raw = split_face(l, along, around); }
  // The faces themselves glow faintly where they face the embers, the fissures more.
  // Where a log lies in the coals its underside is as hot as they are, and reads the
  // bed's heat, as the coals do.
  let faces = 0.5 * below * hot * (0.6 + 0.4 * grain);
  let in_bed = below * (1.0 - smooth01((p.y - bed_base(bed_row(p.x), p.z)) / 0.035));
  var s = Surface(
    mix(raw, char_albedo, charred), normal, 1.0, LOG_FAR_LIGHT, 0.4,
    EMISSIVITY * charred * max(crack, faces),
    -CHAR_COOL * (1.0 - hot) + 50.0 * (cl.z + grain) - FISSURE_COOL * (1.0 - crack), 0.0, 1.0,
  );
  if (in_bed > 0.25) {
    s.glow = EMISSIVITY * charred * max(max(crack, 0.6 * in_bed), faces);
    s.heat = -120.0 - 260.0 * (1.0 - in_bed) - FISSURE_COOL * (1.0 - crack);
    s.ember_light = -1.5;
  } else if (crack > 0.3 && below * hot > 0.3) {
    // A fissure low on a log near the embers glows with their heat, even when the fire rests.
    s.glow = EMISSIVITY * charred * crack;
    s.heat = -180.0 - 250.0 * (1.0 - below * hot);
    s.ember_light = -1.5;
  }
  return s;
}

// What the ray at the picture's point (x, y) meets first: 0 the wall, 1 the floor, 2 the
// bed, 3 and on a log; where, and its normal.
struct Hit { what: u32, p: vec3f, normal: vec3f, coal: vec3f }

fn first_hit(x: f32, y: f32, b: BedRow) -> Hit {
  let ro = ray_from(x, y);
  let rd = ray_dir();
  var best = 1e9;
  var hit = Hit(0u, vec3f(x, y + SLANT * WALL, WALL), vec3f(0.0, 0.0, 1.0), vec3f(0.0));
  let floor_z = (FLOOR - y) / SLANT;
  if (floor_z > WALL) {
    hit = Hit(1u, vec3f(x, FLOOR, floor_z), vec3f(0.0, 1.0, 0.0), vec3f(0.0));
  }
  best = (RAY_START - hit.p.z) * length(vec3f(0.0, SLANT, 1.0));
  if (b.outer > 0.0) {
    let bh = bed_hit(x, y, b);
    if (bh.hit) {
      let p = vec3f(x, y + SLANT * bh.z, bh.z);
      hit = Hit(2u, p, bed_normal(x, bh.z, b), bh.coal);
      best = (RAY_START - bh.z) * length(vec3f(0.0, SLANT, 1.0));
    }
  }
  for (var n = 0u; n < log_count(); n++) {
    let h = log_meet(log_at(n), ro, rd);
    if (h.x > 0.0 && h.x < best) {
      best = h.x;
      hit = Hit(3u + n, ro + h.x * rd, h.yzw, vec3f(0.0));
    }
  }
  return hit;
}

fn shade(h: Hit, b: BedRow) -> Surface {
  var s: Surface;
  if (h.what == 0u) {
    s = wall(h.p.x, h.p.y);
  } else if (h.what == 1u) {
    s = floor_surface(h.p.x, h.p.z);
  } else if (h.what == 2u) {
    s = bed_surface(h.p.x, h.p.y, h.p.z, h.coal, h.normal, b);
    // Where the bed thins out to nothing it goes over into the floor it lies on.
    let thin = smooth01((h.p.y - FLOOR) / 0.004);
    if (thin < 1.0) {
      let f = floor_surface(h.p.x, h.p.z);
      let mark = select(s.ember_light, f.ember_light, thin < 0.5);
      s = surface_add(surface_add(Surface(vec3f(0.0), vec3f(0.0), 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0), s, thin), f, 1.0 - thin);
      s.normal = normalize(s.normal);
      s.ember_light = mark;
    }
  } else {
    let n = h.what - 3u;
    s = wood(n, log_at(n), h.p, h.normal);
  }
  // The flames burn in the middle of the fire's depth: what lies in front hides them,
  // and so does all of a log the flow meets as a wall.
  s.gas = 1.0 - smooth01((h.p.z + 0.02) / 0.04);
  if (h.what >= 3u && log_at(h.what - 3u).solid) { s.gas = 0.0; }
  return s;
}

// The pixel at (x, y), `px` meters wide: four rays through it, each surface they meet
// shaded once and weighed by how many of them met it. The bed is shaded at every ray:
// the rays graze it, and those through one pixel may meet different coals.
// The depth and the kind of the surface most of the last pixel's rays met, for the 3D
// solver's flames, which stop at the hearth.
var<private> surface_hit: vec2f;

fn surface(x: f32, y: f32, px: f32) -> Surface {
  let b = bed_row(x);
  var hits: array<Hit, 4>;
  for (var k = 0u; k < 4u; k++) {
    let o = (vec2f(f32(k & 1u), f32(k >> 1u)) - 0.5) * 0.5 * px;
    hits[k] = first_hit(x + o.x, y + o.y, b);
  }
  var sum = Surface(vec3f(0.0), vec3f(0.0), 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
  var done = 0u;
  // The embers mark themselves in `ember_light`, which does not blend: the pixel takes
  // the mark of the surface most of its rays met.
  var mark = 0.0;
  var most = 0.0;
  for (var k = 0u; k < 4u; k++) {
    if (((done >> k) & 1u) != 0u) { continue; }
    var count = 0.0;
    for (var m = k; m < 4u; m++) {
      if (hits[m].what == hits[k].what && (m == k || hits[k].what != 2u)) {
        count += 1.0;
        done |= 1u << m;
      }
    }
    let s = shade(hits[k], b);
    sum = surface_add(sum, s, 0.25 * count);
    if (count > most) {
      most = count;
      mark = s.ember_light;
      surface_hit = vec2f(hits[k].p.z, f32(hits[k].what));
    }
  }
  sum.ember_light = select(sum.ember_light, mark, mark < 0.0 || sum.ember_light < 0.0);
  sum.normal = select(vec3f(0.0, 0.0, 1.0), normalize(sum.normal), dot(sum.normal, sum.normal) > 1e-8);
  return sum;
}
