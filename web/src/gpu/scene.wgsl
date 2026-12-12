// The hearth: the floor, the bed of embers, the logs and the back wall. x runs from the
// middle to the right, y up from the bottom of the picture and z toward the viewer from
// the middle of the fire's depth, in meters. The viewer looks a little down: a point
// `z` toward them shows `SLANT * z` lower. The including module defines `scn(i)`, the
// scene buffer the host lays out in scene.ts.

const WALL: f32 = -0.2;
const LIGHT_HEIGHT: f32 = 0.2;
const BED_FRONT: f32 = 0.095;
const FRONT_JAG: f32 = 0.035;
/** How far apart the bed's lumps and hollows lie, meters. */
const LUMP: f32 = 0.11;
const BED_BACK: f32 = 0.13;
const FRONT_RAMP: f32 = 0.04;
const BACK_RAMP: f32 = 0.05;
const INSET: f32 = 0.005;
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
const ASH: vec3f = vec3f(0.11, 0.1, 0.095);
/** Fine ash and dust between the lumps of charcoal. */
const DUST: vec3f = vec3f(0.17, 0.155, 0.14);
const STONE: vec3f = vec3f(0.18, 0.15, 0.12);
const BRICK: vec3f = vec3f(0.2, 0.11, 0.07);
const MORTAR: vec3f = vec3f(0.14, 0.12, 0.1);
const BRICK_SIZE: vec2f = vec2f(0.23, 0.07);
const JOINT: f32 = 0.008;
const WALL_LIGHT: f32 = 0.8;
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

// ---- The wood ----

// Local x follows the grain. The split faces roll with the section in yz.
struct Timber { basis: mat3x3f, len: f32, seed: u32, split: f32 }

fn timber(l: Log) -> Timber {
  let ab = l.b - l.a;
  let axis = normalize(ab);
  let seed = coal_hash(bitcast<u32>(l.grain) ^ blocks_key().x);
  let roll = 2.4 * (f32(seed & 1023u) / 1024.0 - 0.42);
  let side = normalize(cross(axis, vec3f(0.0, 1.0, 0.0)));
  let across = side * cos(roll) + cross(side, axis) * sin(roll);
  let split = select(0.8, 0.28, l.kind == SPLIT) + 0.17 * f32(seed >> 22u) / 1024.0;
  return Timber(mat3x3f(axis, across, cross(across, axis)), length(ab), seed, split);
}

// Signed distances to the bark, split planes and end, in meters. The same chipped
// section sets the visible outline, contact and the layer of fuel around the wood.
fn section(l: Log, f: Timber, q: vec3f) -> vec3f {
  let r = radius_at(l, q.x / f.len);
  let c = q.yz / r;
  let flank = vec2f(q.x, q.z + 0.34 * q.y);
  let ridge = coal_noise(f.seed, flank / vec2f(0.035, 0.009));
  let chips = coal_noise(f.seed + 1u, flank / vec2f(0.009, 0.004));
  let rough = 0.063 * ridge + 0.031 * chips;
  let bark = length(c) - 0.995 + rough;
  let plane = max(c.x - f.split, dot(c, vec2f(-0.32, 0.95)) - (0.45 + 0.4 * f.split)) + 0.6 * rough;

  let along = min(q.x, f.len - q.x);
  var cut = -along;
  if (along < r) {
    let seed = f.seed + select(3u, 4u, q.x > 0.5 * f.len);
    let jag = coal_noise(seed, c * 2.0);
    let lip = smooth01((c.x + 0.4 * c.y + 0.32 * jag) * 5.0);
    let cleft = lip * max(0.0, fhash(seed, 0, 0) - 0.5);
    let rim = max(length(c) - 0.78, 0.0);
    cut += min(r, 0.35 * f.len) * (0.16 + 0.09 * jag + cleft + 0.55 * rim + 0.07 * coal_noise(seed, 8.0 * c));
  }
  return vec3f(r * bark, r * plane, cut);
}

fn outside(l: Log, f: Timber, q: vec3f) -> f32 {
  let d = section(l, f, q);
  return max(max(d.x, d.y), d.z);
}

// Bark at its full relief reaches 0.995 + 0.063 + 0.031 times the local radius.
fn log_bound(l: Log) -> f32 {
  return 1.09 * max(l.ra, l.rb) * max(max(l.girth.x, l.girth.y), max(l.girth.z, l.girth.w));
}

// Clip the ray to a box along the grain, padded for the fuel layer on the grid.
fn log_span(f: Timber, o: vec3f, d: vec3f, r: f32, pad: f32) -> vec2f {
  let half = vec3f(0.5 * f.len, r, r) + pad;
  let inv = 1.0 / select(d, vec3f(1e-7), abs(d) < vec3f(1e-7));
  let t = (vec3f(0.5 * f.len, 0.0, 0.0) - o) * inv;
  let near = t - half * abs(inv);
  let far = t + half * abs(inv);
  return vec2f(max(max(near.x, near.y), near.z), min(min(far.x, far.y), far.z));
}

// ---- The hearth on the simulation grid ----

// A cell takes the smallest distance along its ray. Only the narrow layer around
// the log contributes fuel, so far away the distance to its envelope suffices.
fn footprint(l: Log, p: vec2f) -> f32 {
  let a = in_picture(l.a);
  let ab = in_picture(l.b) - a;
  let u = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-9), 0.0, 1.0);
  let r = log_bound(l);
  let gap = length(p - a - u * ab) - length(vec2f(1.0, SLANT)) * r;
  if (gap > 3.0 * LAYER) { return gap; }
  let f = timber(l);
  let o = (ray_from(p.x, p.y) - l.a) * f.basis;
  let d = ray_dir() * f.basis;
  let span = log_span(f, o, d, r, 2.0 * LAYER);
  if (span.y < span.x) { return max(gap, 2.0 * LAYER); }
  let step = (span.y - span.x) / 16.0;
  var nearest = 1e9;
  var at = span.x;
  for (var k = 0; k <= 16; k++) {
    let t = span.x + f32(k) * step;
    let dist = outside(l, f, o + t * d);
    if (dist < nearest) {
      nearest = dist;
      at = t;
    }
  }
  let left = outside(l, f, o + (at - 0.5 * step) * d);
  let right = outside(l, f, o + (at + 0.5 * step) * d);
  return min(nearest, min(left, right));
}

fn log_below(l: Log, x: f32, y: f32) -> bool {
  let a = in_picture(l.a);
  let b = in_picture(l.b);
  if (abs(b.x - a.x) < 1e-4) { return abs(x - a.x) < l.ra && y < min(a.y, b.y); }
  if (x < min(a.x, b.x) || x > max(a.x, b.x)) { return false; }
  return y < mix(a.y, b.y, (x - a.x) / (b.x - a.x));
}

struct Ground { solid: bool, gas: f32, heat: f32 }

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
    let raw = footprint(l, vec2f(x, y)) + inset;
    // The gas flows past the front and back rows. Only the middle row forms a wall.
    if (l.solid && raw < 0.0) { return Ground(true, 0.0, 0.0); }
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

fn log_meet(l: Log, ro: vec3f, rd: vec3f) -> f32 {
  let r = log_bound(l);
  let p = in_picture(ro);
  let a = in_picture(l.a);
  let b = in_picture(l.b);
  if (any(abs(p - 0.5 * (a + b)) > 0.5 * abs(b - a) + length(vec2f(1.0, SLANT)) * r)) { return -1.0; }

  let f = timber(l);
  let o = (ro - l.a) * f.basis;
  let d = rd * f.basis;
  let span = log_span(f, o, d, r, 0.0);
  var t = span.x;
  var prev = t;
  // Even a grazing ray must make it through the box. Refine only its first crossing.
  let step = (span.y - span.x) / 64.0;
  for (var k = 0; k <= 64 && t <= span.y; k++) {
    let dist = outside(l, f, o + t * d);
    if (dist <= 0.0) {
      for (var i = 0; i < 4; i++) {
        let mid = 0.5 * (prev + t);
        if (outside(l, f, o + mid * d) > 0.0) { prev = mid; } else { t = mid; }
      }
      return t;
    }
    prev = t;
    t += max(step, 0.6 * dist);
  }
  return -1.0;
}

// PCG hash for the wood and coals.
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

struct BedHit { z: f32, coal: vec3f, normal: vec3f, hit: bool }

// Overlapping tilted faces with clipped corners. Keep the height, seed and
// local coordinates of the highest face.
fn flakes(seed: u32, p: vec2f, scale: f32) -> vec4f {
  var best = vec4f(0.0, 0.5, 0.0, 0.0);
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let cell = vec2i(floor(p)) + vec2i(i, j);
      let h = coal_hash(seed ^ (u32(cell.x) * 0x9e3779b9u) ^ (u32(cell.y) * 0x85ebca6bu));
      let r = unpack4x8unorm(h);
      let d = p - vec2f(cell) - 0.1 - 0.8 * r.xy;
      let v = d.y + (r.z - 0.5) * 1.75 * d.x;
      let u = d.x + (r.w - 0.5) * 0.85 * v;
      let edge = max(max(abs(u) + 0.21 * v, abs(v) - 0.24 * u), 0.68 * (abs(u) + abs(v)));
      let side = (0.29 + 0.35 * fract(7.21 * r.z) - edge) * 4.75;
      let rise = scale * min(side, 0.59 + 0.37 * fract(3.83 * r.w) - 0.28 * v + 0.25 * u);
      if (rise > best.x) { best = vec4f(rise, r.w, u, v + 0.24 * (r.z - 0.5)); }
    }
  }
  return best;
}

// With a fixed camera we can shape the broken faces in projection. Only the
// voxelizer needs coal_at in plan.
fn bed_hit(x: f32, y: f32, b: BedRow) -> BedHit {
  var miss: BedHit;
  let rim = y + SLANT * b.front - FLOOR;
  let rear = FLOOR + BED_DEPTH * b.lumps - SLANT * (b.back + BACK_RAMP);
  if (b.outer <= 0.0 || rim < -SLANT * SPILL || y > rear + 0.016) { return miss; }

  let seed = pieces_key().x;
  let q = vec2f(x, y);
  let warp = coal_noise(seed, q / 0.026);
  let grit = coal_noise(seed + 2u, (q + vec2f(0.44 * y, -0.44 * x)) / 0.0034);
  let p = q + vec2f(0.004 * warp + 0.001 * grit, 0.005 * warp + 0.0012 * grit);
  let big = flakes(seed, p / vec2f(0.064, 0.043), smoothstep(-0.006, 0.015, rim + 0.009 * warp) * b.edge);
  let scatter = smooth01(0.64 + rim / (SLANT * SPILL) + 0.42 * warp) * b.outer * (0.56 + 0.44 * b.edge);
  let chip = flakes(seed + 1u, p / vec2f(0.016, 0.0095), 0.55 * scatter);
  let c = select(chip, big, big.x > chip.x);
  let h = COAL_HIGH * c.x + 0.0018 * scatter * smoothstep(0.23, 0.69, grit + 0.25 * warp);

  // Invert the projected front as a straight ramp, then correct for its
  // rounded profile. The same expression reaches the plateau and bare floor.
  let ramp = SLANT * FRONT_RAMP;
  let bank = BED_DEPTH * b.lumps * bed_edge(x + 0.028 * warp);
  let t = clamp((rim - h) / (bank + ramp), 0.0, 1.0);
  let base = bank * mix(t, smooth01(t), ramp / (bank + ramp));
  let z = (FLOOR + base + h - y) / SLANT;
  if (base + h < 0.00025 || z < b.back + BACK_RAMP - 0.006) { return miss; }
  let up = smoothstep(0.01, 0.17, c.w + 0.06 * grit);
  let n = normalize(vec3f(1.25 * c.z + c.y - 0.5, 0.14 + c.w + 0.57 * up + 0.13 * grit, 0.78));
  return BedHit(z, vec3f(c.x, c.y, grit), n, true);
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

// How near a point lies to wood or embers other than log `own`, as 1 at a touch.
fn exposure(p: vec3f, own: u32) -> f32 {
  var nearest = max(p.y - bed_base(bed_row(p.x), p.z), 0.0);
  for (var n = 0u; n < log_count(); n++) {
    if (n == own) { continue; }
    let l = log_at(n);
    let ab = l.b - l.a;
    let u = clamp(dot(p - l.a, ab) / dot(ab, ab), 0.0, 1.0);
    if (length(p - l.a - u * ab) > nearest + log_bound(l)) { continue; }
    let f = timber(l);
    nearest = min(nearest, max(outside(l, f, (p - l.a) * f.basis), 0.0));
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

// The low gaps and splits see the hot interior. Upward faces collect ash.
fn bed_surface(x: f32, y: f32, z: f32, coal: vec3f, normal: vec3f, b: BedRow) -> Surface {
  let q = vec2f(x, y - SLANT * z);
  let seed = pieces_key().y;
  let dust = coal_noise(seed, (q + vec2f(0.38 * q.y, -0.38 * q.x)) / 0.00097);
  let pocket = coal_noise(seed + 1u, q / vec2f(0.053, 0.033));
  let p = vec2f(q.x, q.y + 0.4 * (coal.y - 0.5) * q.x) + 0.0012 * coal.z;
  let flake = coal_noise(seed + 2u, p / vec2f(0.018, 0.007)) + 0.06 * dust;
  let split = coal_noise(seed + 3u, p / vec2f(0.009, 0.024)) + 0.19 * flake;
  let crack = 1.0 - smoothstep(0.005, 0.092, min(abs(flake), abs(split)));
  let deep = smoothstep(-0.009, 0.032, b.front - z + 0.014 * pocket) * b.edge;
  let hot = smoothstep(-0.49, 0.7, pocket + 0.55 * flake - 0.27 * split);
  let gap = 1.0 - smoothstep(0.025, 0.51, coal.x + 0.14 * flake - 0.04 * dust);
  let core = smoothstep(0.68, 0.9, coal.y) * smoothstep(-0.28, 0.58, flake - normal.y + 0.3);
  let raw = max(0.87 * gap, max(core * 0.87, crack * smoothstep(-0.71, 0.06, flake - split)));
  let ash = smoothstep(0.28, 0.92, normal.y + 0.34 * flake + 0.22 * coal.y + 0.095 * dust);
  let tone = (0.72 + 0.19 * dust + 0.18 * coal.z) * (1.0 - 0.71 * max(gap, crack));
  let albedo = mix(CHAR * 0.64, DUST, 0.81 * ash) * tone;
  let glow = deep * (0.014 + 0.7 * raw) * (0.21 + 0.79 * hot);
  let heat = mix(-356.0, -168.0, deep) + 58.0 * pocket + 131.0 * raw + 39.0 * flake + 24.0 * coal.z;
  return Surface(albedo, normal, 1.0, 1.0, 0.5, EMISSIVITY * glow, heat, -1.0 - coal.y, 0.0);
}

const BARK: vec3f = vec3f(0.077, 0.06, 0.046);
const SPLIT_WOOD: vec3f = vec3f(0.125, 0.08, 0.042);

// Long rifts follow the fibres. Shorter checks break the char across them.
fn char_relief(seed: u32, uv: vec2f) -> vec3f {
  let fibre = coal_noise(seed + 6u, uv / vec2f(0.012, 0.002));
  let rift = coal_noise(seed + 7u, uv / vec2f(0.042, 0.009)) + 0.14 * fibre;
  let check = coal_noise(seed + 8u, uv / vec2f(0.018, 0.032)) + 0.1 * fibre;
  let edge = min(abs(rift), 1.8 * abs(check));
  return vec3f(smoothstep(0.0, 0.32, edge) + 0.23 * fibre, edge, fibre);
}

fn wood(n: u32, l: Log, p: vec3f) -> Surface {
  let f = timber(l);
  let seed = f.seed;
  let q = (p - l.a) * f.basis;
  let d = section(l, f, q);
  var slope: vec3f;
  for (var i = 0; i < 3; i++) {
    var offset = vec3f(0.0);
    offset[i] = 0.001;
    slope[i] = outside(l, f, q + offset) - outside(l, f, q - offset);
  }
  let face = f.basis * normalize(slope);
  let hot = exposure(p, n);
  let end = d.z >= max(d.x, d.y);
  let rim = smoothstep(-0.012, 0.0, min(d.z, max(d.x, d.y)));
  // Keep the seam under the log whichever way the grain runs.
  let up = vec2f(f.basis[1].y, f.basis[2].y);
  let angle = atan2(up.x * q.z - up.y * q.y, dot(up, q.yz));
  let uv = select(vec2f(q.x, angle * 0.5 * (l.ra + l.rb)), q.yz, end);
  let dust = coal_fbm(seed + 2u, uv / 0.00185, 2);
  var normal = face;
  var depth = 0.0;
  var tone: f32;
  var weathering: f32;
  var raw: vec3f;
  if (end) {
    let r = radius_at(l, q.x / f.len);
    let grain = q.yz - 0.68 * (vec2f(fhash(seed, 1, 0), fhash(seed, 2, 0)) - 0.5) * r;
    let dir = grain / max(length(grain), 1e-6);
    let wobble = coal_noise(seed + 3u, grain / 0.012);
    let ring = length(grain) / mix(0.0028, 0.0048, fhash(seed, 3, 0)) + 0.85 * wobble + 0.19 * dust;
    let late = smoothstep(0.2, 0.48, abs(fract(ring) - 0.5));
    let out = length(grain) / r;
    for (var k = 0; k < 6; k++) {
      let turn = TAU * fhash(seed, k, 1);
      let way = vec2f(cos(turn), sin(turn));
      let side = dot(grain, vec2f(-way.y, way.x)) + 0.0026 * wobble + 0.0012 * dust;
      let start = fhash(seed, k, 2) * 0.75;
      let open = smoothstep(start, start + 0.22, dot(grain, way) / r);
      depth = max(depth, open * (1.0 - smoothstep(0.0, 0.0009 + 0.0021 * out, abs(side))));
    }
    normal = normalize(normal + f.basis * vec3f(0.0, dir * (0.19 * late + 0.27 * dust)));
    weathering = wobble;
    tone = 0.9 - 0.26 * late + 0.42 * wobble;
    raw = SPLIT_WOOD * (0.85 - 0.45 * rim);
  } else {
    let warp = coal_fbm(seed + 4u, uv / vec2f(0.052, 0.021), 3);
    let curl = coal_fbm(seed + 9u, uv / vec2f(0.018, 0.008), 2);
    let grain_uv = uv + vec2f(0.0026 * curl + 0.00052 * dust, 0.0045 * warp + 0.0008 * curl + 0.00026 * dust);
    weathering = coal_noise(seed + 5u, grain_uv / vec2f(0.05, 0.029));
    let h = char_relief(seed, grain_uv);
    let e = vec2f(0.0008, 0.0);
    let sx = char_relief(seed, grain_uv + e.xy).x - h.x;
    let sy = char_relief(seed, grain_uv + e.yx).x - h.x;
    let tangent = cross(normal, f.basis[0]);
    // Only the most charred patches break into separate scales.
    let scale = grain_uv / vec2f(0.024, 0.012);
    let c = chunks(seed + 10u, scale);
    let ridge = smoothstep(0.0, 0.23, c.next - c.near);
    let broken = smoothstep(-0.25, 0.65, weathering + hot + 0.18 * curl);
    let tilt = (scale - c.at) * broken * (0.78 - 0.53 * ridge);
    let relief = tilt - 0.85 * vec2f(sx, sy);
    normal = normalize(face + relief.x * f.basis[0] + relief.y * tangent);
    let crack = 1.0 - smoothstep(0.0, 0.19, h.y);
    let open = smoothstep(-0.42, 0.5, curl + 0.34 * h.z + 0.25 * dust);
    depth = max(crack * smoothstep(-0.46, 0.49, warp), broken * (1.0 - ridge) * open);
    tone = (0.41 + 0.67 * h.x) * (1.0 + 0.33 * h.z) * mix(1.0, (0.52 + 0.56 * ridge) * (0.55 + 0.94 * c.id), broken);
    let fibres = coal_noise(seed + 13u, grain_uv / vec2f(0.055, 0.0017));
    raw = select(BARK * (0.65 + 0.48 * h.x), SPLIT_WOOD * (0.92 + 0.47 * fibres), d.y > d.x);
  }

  let below = smoothstep(-0.2, 0.8, -face.y);
  let charred = smooth01(0.75 + hot + 0.3 * below + 0.3 * rim - 0.39 * face.y + 0.54 * weathering);
  let ash = smoothstep(0.45, 1.05, 0.56 * normal.y + 0.8 * weathering + 0.4 * dust) * (1.0 - hot);
  let albedo = mix(raw, mix(1.4 * CHAR, 1.4 * ASH, ash), charred);
  let shadow = (1.0 - 0.68 * pow(hot, 4.0)) * (1.0 - 0.8 * depth);
  let core = max(depth, rim * smoothstep(0.0, 0.8, weathering + 0.45 * dust) * 0.7);
  let glow = charred * (core * core + 0.055 * below * hot);
  // Low wood reads the hotter bed through the same marker as a coal.
  let low = p.y < BED_TOP + 0.03 && hot > 0.47;
  let heat = 138.0 * core + 88.0 * weathering - 70.0 * (1.0 - hot) - select(65.0, 244.0, low);
  return Surface(albedo * max(0.0, tone + 0.33 * dust) * shadow, normal, 0.87, 1.25, 0.47,
    EMISSIVITY * glow, heat, select(0.25 * hot + 0.26 * below, -1.5, low), 1.0);
}

// What the ray at the picture's point (x, y) meets first: 0 the wall, 1 the floor, 2 the
// bed, 3 and on a log; where, and its normal.
struct Hit { what: u32, p: vec3f, normal: vec3f, coal: vec3f }

fn first_hit(x: f32, y: f32, bh: BedHit) -> Hit {
  let ro = ray_from(x, y);
  let rd = ray_dir();
  var hit = Hit(0u, vec3f(x, y + SLANT * WALL, WALL), vec3f(0.0, 0.0, 1.0), vec3f(0.0));
  let floor_z = (FLOOR - y) / SLANT;
  if (floor_z > WALL) {
    hit = Hit(1u, vec3f(x, FLOOR, floor_z), vec3f(0.0, 1.0, 0.0), vec3f(0.0));
  }
  if (bh.hit) {
    let p = vec3f(x, y + SLANT * bh.z, bh.z);
    hit = Hit(2u, p, bh.normal, bh.coal);
  }
  var best = (RAY_START - hit.p.z) * length(vec3f(0.0, SLANT, 1.0));
  for (var n = 0u; n < log_count(); n++) {
    let t = log_meet(log_at(n), ro, rd);
    if (t > 0.0 && t < best) {
      best = t;
      hit = Hit(3u + n, ro + t * rd, vec3f(0.0), vec3f(0.0));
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
      var f = floor_surface(h.p.x, h.p.z);
      // Contact shadow extends into the thin fringe of each fragment.
      f.albedo *= 1.0 - 0.78 * smoothstep(0.0, 0.5, thin);
      let mark = select(s.ember_light, f.ember_light, thin < 0.5);
      s = surface_add(surface_add(Surface(vec3f(0.0), vec3f(0.0), 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0), s, thin), f, 1.0 - thin);
      s.normal = normalize(s.normal);
      s.ember_light = mark;
    }
  } else {
    let n = h.what - 3u;
    s = wood(n, log_at(n), h.p);
  }
  // The flames burn in the middle of the fire's depth: what lies in front hides them,
  // and so does all of a log the flow meets as a wall.
  s.gas = 1.0 - smooth01((h.p.z + 0.02) / 0.04);
  if (h.what >= 3u && log_at(h.what - 3u).solid) { s.gas = 0.0; }
  return s;
}

// The pixel at (x, y), `px` meters wide: four rays through it, each surface they meet
// shaded once and weighed by how many of them met it. The rays share one bed sample.
fn surface(x: f32, y: f32, px: f32) -> Surface {
  let b = bed_row(x);
  let bed = bed_hit(x, y, b);
  var hits: array<Hit, 4>;
  for (var k = 0u; k < 4u; k++) {
    let o = (vec2f(f32(k & 1u), f32(k >> 1u)) - 0.5) * 0.5 * px;
    hits[k] = first_hit(x + o.x, y + o.y, bed);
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
      if (hits[m].what == hits[k].what) {
        count += 1.0;
        done |= 1u << m;
      }
    }
    let s = shade(hits[k], b);
    sum = surface_add(sum, s, 0.25 * count);
    if (count > most) {
      most = count;
      mark = s.ember_light;
    }
  }
  sum.ember_light = select(sum.ember_light, mark, mark < 0.0 || sum.ember_light < 0.0);
  sum.normal = select(vec3f(0.0, 0.0, 1.0), normalize(sum.normal), dot(sum.normal, sum.normal) > 1e-8);
  return sum;
}
