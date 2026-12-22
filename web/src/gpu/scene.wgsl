// The hearth: the floor, the bed of embers, the logs and the back wall. x runs from the
// middle to the right, y up from the bottom of the picture and z toward the viewer from
// the middle of the fire's depth, in meters. The viewer looks a little down: a point
// `z` toward them shows `SLANT * z` lower. The including module defines `scn(i)`, the
// scene buffer the host lays out in scene.ts.

const LIGHT_HEIGHT: f32 = 0.2;
const BED_FRONT: f32 = 0.095;
const FRONT_JAG: f32 = 0.035;
/** How far apart the bed's lumps and hollows lie, meters. */
const LUMP: f32 = 0.11;
const BED_BACK: f32 = 0.13;
const FRONT_RAMP: f32 = 0.04;
const BACK_RAMP: f32 = 0.05;
const WARMTH: f32 = 0.045;
const EMISSIVITY: f32 = 0.8;
const CHAR: vec3f = vec3f(0.028, 0.026, 0.025);
/** Fine ash and dust between the lumps of charcoal. */
const DUST: vec3f = vec3f(0.17, 0.155, 0.14);
const STONE: vec3f = vec3f(0.164, 0.222, 0.155);
const WALL_LIGHT: f32 = 1.24;
const TAU: f32 = 6.2831853;

const LOGS_AT: u32 = 16u;
const LOG_LEN: u32 = 16u;

fn scn_key(i: u32) -> vec2u { return vec2u(bitcast<u32>(scn(i)), bitcast<u32>(scn(i + 1u))); }
fn bed_half() -> f32 { return scn(0u); }
fn bed_slope() -> f32 { return scn(1u); }
fn log_count() -> u32 { return u32(scn(2u)); }
fn log_slot(n: u32) -> u32 { return u32(scn(LOGS_AT + n * LOG_LEN + 14u)); }
fn pitch() -> f32 { return scn(3u); }
fn pieces_key() -> vec2u { return scn_key(6u); }
fn blocks_key() -> vec2u { return scn_key(8u); }
fn bricks_key() -> vec2u { return scn_key(10u); }

struct Log { a: vec3f, b: vec3f, ra: f32, rb: f32, girth: vec4f, kind: u32, grain: i32, offset: f32 }

struct Pose { rotation: mat3x3f, offset: vec3f, moved: f32 }
struct Capsule { a: vec3f, radius: f32, b: vec3f, fit: f32 }
struct Sweep { count: vec4f, pieces: array<Capsule> }
@group(0) @binding(7) var<storage, read> sweep: Sweep;
@group(0) @binding(9) var<storage, read> poses: array<Pose>;
@group(0) @binding(10) var<storage, read> feet: array<u32>;

const BARK_ON: u32 = 1u;
const SPLIT: u32 = 2u;
const BROKEN_A: u32 = 4u;
const BROKEN_B: u32 = 8u;
const WEDGE: u32 = 16u;
const BENT: u32 = 32u;
const CONE: u32 = 128u;
const BOW: f32 = 0.45;

fn log_at(n: u32) -> Log {
  let o = LOGS_AT + n * LOG_LEN;
  return Log(
    vec3f(scn(o), scn(o + 1u), scn(o + 2u)), vec3f(scn(o + 3u), scn(o + 4u), scn(o + 5u)), scn(o + 6u), scn(o + 7u),
    vec4f(scn(o + 8u), scn(o + 9u), scn(o + 10u), scn(o + 11u)), u32(scn(o + 12u)), i32(scn(o + 13u)), scn(o + 15u),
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

// All four slices lie halfway between rows. Interpolate x first, as in noise_at.
fn bed_noise(x: f32, row: u32) -> f32 {
  let stride = u32(scn(13u));
  let i = u32(i32(scn(12u)) + i32(floor(x))) + row * stride;
  let t = fade(x - floor(x));
  let low = mix(scn(i), scn(i + 1u), t);
  let high = mix(scn(i + stride), scn(i + stride + 1u), t);
  return mix(low, high, 0.5);
}

fn bed_row(x: f32) -> BedRow {
  return BedRow(
    0.7 + 0.3 * bed_noise(x / LUMP, 0u), bed_edge(x),
    BED_FRONT + FRONT_JAG * (0.7 * bed_noise(x / 0.09, 2u) + 0.3 * bed_noise(x / 0.03, 3u)),
    -BED_BACK + 0.02 * bed_noise(x / 0.09, 4u),
    smooth01((bed_half() + END_SPILL - abs(x)) / END_SPILL),
  );
}

fn bed_base(b: BedRow, z: f32) -> f32 {
  return FLOOR + BED_DEPTH * b.lumps * b.edge * smooth01((b.front - z) / FRONT_RAMP) * smooth01((z - b.back) / BACK_RAMP);
}

// ---- The wood ----

// Local x follows the grain. The split faces roll with the section in yz. As timber in solid.ts.
struct Timber { basis: mat3x3f, len: f32, seed: u32, split: f32, bow: vec2f, crook: f32 }

fn timber(l: Log) -> Timber {
  let ab = l.b - l.a;
  let axis = normalize(ab);
  let seed = coal_hash(bitcast<u32>(l.grain) ^ blocks_key().x);
  let roll = 2.4 * (f32(seed & 1023u) / 1024.0 - 0.42);
  let side = normalize(cross(axis, vec3f(0.0, 1.0, 0.0)));
  let across = side * cos(roll) + cross(side, axis) * sin(roll);
  let rand = f32(seed >> 22u) / 1024.0;
  let split = select(select(0.8, 0.28, (l.kind & SPLIT) != 0u) + 0.17 * rand, 0.02 + 0.08 * rand, (l.kind & WEDGE) != 0u);
  var bow = vec2f(0.0);
  var crook = 0.0;
  if ((l.kind & BENT) != 0u) {
    let lean = roll + 0.8 * (f32((seed >> 10u) & 1023u) / 1024.0 - 0.5);
    bow = BOW * 0.5 * (l.ra + l.rb) * vec2f(sin(lean), cos(lean));
    crook = 0.5 * (f32((seed >> 20u) & 1023u) / 1024.0 - 0.5);
  }
  return Timber(mat3x3f(axis, across, cross(across, axis)), length(ab), seed, split, bow, crook);
}

// Where a twig's grain lies in the section at `x` along it. The ends stay on the axis.
fn bend(f: Timber, x: f32) -> vec2f {
  // Every section test calls this. Skip the sines on straight wood.
  if (f.bow.x == 0.0 && f.bow.y == 0.0) { return vec2f(0.0); }
  let u = clamp(x / f.len, 0.0, 1.0);
  return f.bow * (sin(0.5 * TAU * u) + f.crook * sin(TAU * u));
}

// Round the join in max(a, b) within the relief of the bark.
// The correction peaks at two percent of the radius where a == b.
fn edge_wear(delta: f32) -> f32 {
  const width = 0.08;
  let h = max(width - abs(delta), 0.0);
  return (0.25 / width) * h * h;
}

// Signed distances to the bark, split planes and end, in meters. The same chipped
// section sets the visible outline, contact and the layer of fuel around the wood.
fn section(l: Log, f: Timber, q: vec3f) -> vec3f {
  if ((l.kind & CONE) != 0u) { return cone_section(l, f, q); }
  let r = radius_at(l, q.x / f.len);
  let yz = q.yz - bend(f, q.x);
  let c = yz / r;
  let flank = vec2f(q.x + l.offset, yz.y + 0.34 * yz.x);
  let ridge = coal_noise(f.seed, flank / vec2f(0.035, 0.009));
  let chips = coal_noise(f.seed + 1u, flank / vec2f(0.009, 0.004));
  let rough = 0.063 * ridge + 0.031 * chips;
  let bark = length(c) - 0.995 + rough;
  let side = c.x - f.split;
  let top = dot(c, vec2f(-0.32, 0.95)) - (0.45 + 0.4 * f.split);
  let plane = max(side, top) + edge_wear(side - top) + 0.6 * rough;
  // Keep the bark-to-split material boundary where the two faces meet.
  let wear = edge_wear(bark - plane);

  let along = min(q.x, f.len - q.x);
  var cut = -along;
  if (along < r) {
    let b = q.x > 0.5 * f.len;
    let radial = length(c);
    var relief: f32;
    if ((l.kind & select(BROKEN_A, BROKEN_B, b)) != 0u) {
      // The halves share torn fibres. Leave the rim close to the bevel it rests on.
      let fibres = coal_noise(f.seed + 5u, q.yz / 0.010);
      let tooth = (2.0 * smoothstep(-0.3, 0.3, fibres) - 1.0) * min(0.12, 0.003 / r);
      relief = select(tooth, -tooth, b) * (1.0 - smoothstep(0.0, 0.65, radial));
    } else {
      relief = 0.07 * coal_noise(f.seed + select(3u, 4u, b), 8.0 * c);
    }
    let lip = radial - 0.78;
    cut += min(r, 0.35 * f.len) * (0.16 + 0.55 * (max(lip, 0.0) + edge_wear(lip)) + relief);
  }
  return vec3f(r * (bark + wear), r * (plane + wear), cut);
}

// The scales of a pine cone sit where five spirals one way cross eight the other. Each step
// along a spiral turns by the first number, in turns, and climbs by the second, in SCALE_STEP.
const FIVE: vec2f = vec2f(-0.0901699, 5.0 / 13.0);
const EIGHT: vec2f = vec2f(0.0557281, 8.0 / 13.0);
const SCALE_STEP: f32 = 0.013;

// The scale on top at a point: its height as a share of the radius, its own number, how far
// its tip still lies ahead and how far the boss on its back lies, in meters.
struct Scale { height: f32, id: f32, tip: f32, boss: f32 }

fn cone_scale(seed: u32, q: vec3f) -> Scale {
  let at = vec2f(atan2(q.z, q.y + 1e-9) / TAU, q.x / SCALE_STEP);
  // Whole numbers here are scales, and once around the cone leads back to the same one.
  let grid = 13.0 * vec2f(EIGHT.x * at.y - EIGHT.y * at.x, FIVE.y * at.x - FIVE.x * at.y);
  let cell = floor(grid);
  var top = Scale(-9.0, 0.0, 0.0, 0.0);
  for (var k = 0u; k < 4u; k++) {
    let n = cell + vec2f(f32(k & 1u), f32(k >> 1u));
    let off = (grid.x - n.x) * FIVE + (grid.y - n.y) * EIGHT;
    let across = 22.6 * abs(off.x);
    let ahead = SCALE_STEP * off.y;
    let id = fhash(seed + 30u, i32(5.0 * n.x + 8.0 * n.y), 0);
    // It rises toward a rounded tip and drops to the next scale there.
    let tip = 0.0068 - 0.005 * across * across + 0.0013 * (id - 0.5) - ahead;
    let height = 0.785 + 0.2 * saturate((ahead + 0.011) / 0.0178) - 0.1 * across * across
      - 0.42 * smoothstep(-0.0006, 0.001, -tip) + 0.03 * id;
    if (height > top.height) { top = Scale(height, id, tip, length(vec2f(ahead - 0.0024, 0.0105 * across))); }
  }
  return top;
}

fn cone_section(l: Log, f: Timber, q: vec3f) -> vec3f {
  let u = q.x / f.len;
  let r = radius_at(l, u);
  // Both ends close in a dome.
  let e = 1.0 - clamp(min(u / 0.1, (1.0 - u) / 0.16), 0.0, 1.0);
  return vec3f(length(q.yz) - r * sqrt(1.0 - e * e) * cone_scale(f.seed, q).height, -r, -min(q.x, f.len - q.x));
}

fn outside(l: Log, f: Timber, q: vec3f) -> f32 {
  let d = section(l, f, q);
  return max(max(d.x, d.y), d.z);
}

// Bark at its full relief reaches 0.995 + 0.063 + 0.031 times the local radius.
// A twig's bow adds up to 1.25 times its size, as bound in poses.ts.
fn log_bound(l: Log) -> f32 {
  let bow = select(0.0, 0.625 * BOW * (l.ra + l.rb), (l.kind & BENT) != 0u);
  return 1.09 * max(l.ra, l.rb) * max(max(l.girth.x, l.girth.y), max(l.girth.z, l.girth.w)) + bow;
}

// PCG hash for the wood and coals.
fn coal_hash(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}

fn cell_hash(seed: u32, x: i32, y: i32) -> u32 {
  return coal_hash(seed + u32(x) * 0x9e3779b9u + u32(y) * 0x85ebca6bu);
}

fn fhash(seed: u32, x: i32, y: i32) -> f32 {
  return f32(cell_hash(seed, x, y)) * (1.0 / 4294967296.0);
}

// Value and slope in lattice units.
fn grain_sample(seed: u32, p: vec2f) -> vec3f {
  let i = vec2i(floor(p));
  let f = p - floor(p);
  let u = f * f * (3.0 - 2.0 * f);
  let a = fhash(seed, i.x, i.y);
  let b = fhash(seed, i.x + 1, i.y);
  let c = fhash(seed, i.x, i.y + 1);
  let d = fhash(seed, i.x + 1, i.y + 1);
  let lo = mix(a, b, u.x);
  let hi = mix(c, d, u.x);
  let slope = vec2f(mix(b - a, d - c, u.y), hi - lo);
  return vec3f(2.0 * mix(lo, hi, u.y) - 1.0, 12.0 * f * (1.0 - f) * slope);
}

fn coal_noise(seed: u32, p: vec2f) -> f32 {
  return grain_sample(seed, p).x;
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
      let h = cell_hash(seed, cell.x, cell.y);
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
  if (b.outer <= 0.0 || rim < -SLANT * SPILL || y > rear + 0.023) { return miss; }

  let seed = pieces_key().x;
  let q = vec2f(x, y);
  let warp = coal_noise(seed, q / 0.026);
  let grit = coal_noise(seed + 2u, (q + vec2f(0.44 * y, -0.44 * x)) / 0.0034);
  let p = q + vec2f(0.004 * warp + 0.001 * grit, 0.005 * warp + 0.0012 * grit);
  let big = flakes(seed, p / vec2f(0.064, 0.043), smoothstep(-0.006, 0.015, rim + 0.009 * warp) * b.edge);
  let scatter = smooth01(0.64 + rim / (SLANT * SPILL) + 0.42 * warp) * b.outer * (0.56 + 0.44 * b.edge);
  let chip = flakes(seed + 1u, p / vec2f(0.018, 0.011), 0.54 * scatter);
  let c = select(chip, big, big.x > chip.x);
  let h = COAL_HIGH * c.x * (1.0 + 0.22 * c.y) + 0.0018 * scatter * smoothstep(0.23, 0.69, grit + 0.25 * warp);

  // Invert the projected front as a straight ramp, then correct for its
  // rounded profile. The same expression reaches the plateau and bare floor.
  let ramp = SLANT * FRONT_RAMP;
  let bank = BED_DEPTH * b.lumps * bed_edge(x + 0.028 * warp);
  let t = clamp((rim - h) / (bank + ramp), 0.0, 1.0);
  let base = bank * mix(t, smooth01(t), ramp / (bank + ramp));
  let z = (FLOOR + base + h - y) / SLANT;
  if (base + h < 0.00025 || z < b.back + BACK_RAMP - 0.006 + 0.008 * warp) { return miss; }
  let up = smoothstep(-0.05, 0.24, c.w + 0.04 * grit);
  let n = normalize(vec3f(1.25 * c.z + c.y - 0.5, 0.02 + 0.8 * c.w + 0.4 * up + 0.08 * grit, 0.93));
  return BedHit(z, vec3f(c.x, c.y, grit), n, true);
}

// ---- What each pixel of the hearth shows, before the flames ----

struct Surface {
  albedo: vec3f, normal: vec3f, near: f32, far: f32, front: f32,
  glow: f32, heat: f32, ember_light: f32, depth: f32,
}

fn surface_add(a: Surface, b: Surface, w: f32) -> Surface {
  return Surface(
    a.albedo + w * b.albedo, a.normal + w * b.normal, a.near + w * b.near, a.far + w * b.far,
    a.front + w * b.front, a.glow + w * b.glow, a.heat + w * b.heat, a.ember_light + w * b.ember_light, a.depth + w * b.depth,
  );
}

// Distance to the solid cylinder containing a log, including its flat ends.
fn clearance(q: vec3f, ab: vec3f, r: f32) -> f32 {
  let span = length(ab);
  let axis = ab / span;
  let x = dot(q, axis);
  let d = vec2f(length(q - x * axis) - r, max(-x, x - span));
  return length(max(d, vec2f(0.0)));
}

fn gap_to_wood(p: vec3f, n: u32, limit: f32, start: u32) -> f32 {
  let l = log_at(n);
  let pose = poses[start + n];
  var point = p;
  if (pose.moved > 0.0) { point = (p - pose.offset) * pose.rotation; }
  let gap = clearance(point - l.a, l.b - l.a, log_bound(l));
  if (gap > limit) { return limit; }
  let f = timber(l);
  return min(limit, max(outside(l, f, (point - l.a) * f.basis), gap));
}

// Each axis has 32 strips for footing and 32 for exposure per group of logs.
const STRIP_WORDS = 192u;

fn nearest_wood(p: vec3f, list: u32, own: u32, limit: f32) -> f32 {
  var nearest = limit;
  let yz = vec2u(clamp(32.0 * vec2f(p.y, 0.5 + 2.0 * p.z), vec2f(0.0), vec2f(31.0)));
  for (var j = 0u; j < log_count(); j += 32u) {
    let base = STRIP_WORDS * (j / 32u);
    let row = base + (list & 32u);
    var bits = feet[base + list] & feet[row + 64u + yz.x] & feet[row + 128u + yz.y];
    while (bits != 0u) {
      let n = j + firstTrailingBit(bits);
      if (n != own) { nearest = gap_to_wood(p, n, nearest, 0u); }
      bits &= bits - 1u;
    }
  }
  return nearest;
}

// How what wood touches sets its heat. A moved piece carries the same terms in carry.wgsl.
// Hot wood gains HOT_GAIN and opens its vents; low hot wood reads the bed LOW_GAIN hotter.
const HOT_EDGE: f32 = 0.47;
const HOT_GAIN: f32 = 40.0;
const LOW_GAIN: f32 = 190.0;
fn influence(hot: f32) -> vec2f { return vec2f(hot, smoothstep(0.0, HOT_EDGE, hot)); }
fn marked(y: f32, hot: f32) -> bool { return y < BED_TOP + 0.03 && hot > HOT_EDGE; }

// Close contact shields the grain. Across a gap the bed dominates again.
fn contact_heat(bed: f32, nearest: f32) -> f32 {
  return mix(exp(-nearest / WARMTH), exp(-bed / WARMTH), smoothstep(WARMTH, CONTACT, nearest));
}

// How near a point lies to wood or embers other than log `own`, as 1 at a touch.
fn exposure(p: vec3f, own: u32) -> f32 {
  let bed = max(p.y - bed_base(bed_row(p.x), p.z), 0.0);
  let strip = u32(clamp(32.0 * (0.5 + p.x / (pitch() * scn(14u))), 0.0, 31.0));
  return contact_heat(bed, nearest_wood(p, 32u + strip, own, min(bed, CONTACT)));
}

// Each joint moves within its own interval. Either side therefore finds the
// same broken edge without searching the neighbouring stones.
struct Joint { distance: f32, stone: i32 }

fn joint(seed: u32, p: f32, span: f32) -> Joint {
  let k = floor(p / span + 0.5);
  let d = p - span * (k + 0.54 * (fhash(seed, i32(k), 0) - 0.5));
  return Joint(d, i32(k) - select(0, 1, d < 0.0));
}

// The same cleaved rock stands upright on the wall and lies flat under the
// fire. A rise along the second axis tilts the face toward the bed.
struct Rock { wear: f32, chip: f32, grit: f32, slope: f32 }

fn rock(seed: u32, p: vec2f, pixel: f32) -> Rock {
  let wear = grain_sample(seed, (p + vec2f(-p.y, p.x) * 0.18) / vec2f(0.052, 0.026));
  let chip = grain_sample(seed + 1u, vec2f(p.x, p.y - 0.12 * p.x + 0.006 * wear.x) / vec2f(0.012, 0.006));
  let grit = coal_noise(seed + 2u, (p + vec2f(p.y, -p.x) * 0.53) / 0.0021) * (1.0 - smoothstep(0.001, 0.003, pixel));
  return Rock(wear.x, chip.x, grit, 0.068 * wear.z + 0.085 * chip.z);
}

// Each stone splits at a different layer, so a ledge ends at the joint.
fn cleft(r: Rock, face: f32) -> f32 {
  let split = r.wear + 0.31 * r.chip + 0.12 * r.grit + 0.78 * (face - 0.5);
  let ledge = 1.0 - smoothstep(0.0, 0.13 + 36.0 * pitch(), abs(split));
  return clamp(r.slope * (1.0 + 2.4 * ledge), -0.75, 0.75);
}

fn wall(x: f32, y: f32) -> Surface {
  let seed = bricks_key().x;
  let p = vec2f(x, y - FLOOR);
  let plume = coal_noise(seed, (p + vec2f(0.13 * p.y, 0.0)) / vec2f(0.118, 0.245));
  let r = rock(seed + 1u, p, pitch());
  // Only the broad grain bends the joints. Fine grit changes with pixel size.
  let worn = 0.0025 * r.wear + 0.011 * plume;
  const height = 0.22;
  let level = p.y + worn;
  let k = floor(level / height);
  let seam = level - height * (k + 0.5) - 0.058 * (fhash(seed + 4u, i32(k), 0) - 0.5);
  let course = i32(k) + select(0, 1, seam >= 0.0);
  let key = cell_hash(seed, course, 1);
  let span = 0.315 + 0.115 * f32(key & 65535u) / 65536.0;
  let stagger = span * f32(key >> 16u) / 65536.0;
  let block = joint(key, x + worn + stagger, span);
  // Fit two shallower stones where the ends close in. Use both end joints
  // so the split stays put whichever end is nearer.
  let left = fhash(key, block.stone, 0);
  let right = fhash(key, block.stone + 1, 0);
  let pair = course > 0 && left - right > 0.1;
  let mid = level - height * f32(course) - 0.015 * (left + right - 1.0);
  let row = Joint(select(seam, mid, pair && abs(mid) < abs(seam)),
                  2 * course + select(0, 1, pair && mid >= 0.0));
  let face = fhash(seed + 6u, block.stone, row.stone);
  let edge = abs(vec2f(block.distance, row.distance));
  let corner = 0.7 * (edge.x + edge.y - (0.008 + 0.011 * face));
  let d = min(min(edge.x, edge.y), corner) - 0.006 * max(0.0, r.chip + 0.34 * r.grit - 0.23);
  let stone = smoothstep(0.0004, 0.005 + pitch(), d);
  let lip = stone * (1.0 - smoothstep(0.005, 0.016, d)) * smoothstep(-0.01, 0.01, edge.x - edge.y);
  // A chipped lower edge catches the light in short facets.
  let broken = smoothstep(-0.15, 0.40, r.wear + 0.55 * r.chip + 0.30 * (face - 0.5));
  let slope = cleft(r, face) + sign(row.distance) * lip * (0.09 + 0.72 * broken);
  let soot = smoothstep(0.055, 0.50, p.y + 0.24 * plume + 0.073 * r.wear + 0.024 * r.chip);
  let tone = (0.69 + 0.28 * face + 0.135 * r.wear + 0.084 * r.chip + 0.087 * r.grit) * (0.68 + 0.32 * stone);
  // The higher the course, the more obliquely the flames light it from below.
  let n = normalize(vec3f(0.0, -slope, 1.0));
  let relief = 1.0 - n.y * (0.32 + 0.62 * smoothstep(0.0, 0.26, p.y));
  let albedo = mix(vec3f(0.142, 0.118, 0.092), CHAR, 0.72 * soot) * tone * relief * smoothstep(-0.006, 0.074, p.y + 0.015 * r.wear + 0.014 * plume);
  return Surface(albedo, n, 0.0, WALL_LIGHT, 1.0 - max(n.y, 0.0), 0.0, 0.0, 0.0, 1.0);
}

// Loose ash drifts over the inner flags from the broken edge of the bed.
fn floor_surface(x: f32, z: f32, b: BedRow) -> Surface {
  let seed = bricks_key().y;
  let p = vec2f(x * (1.0 - z / 1.5), 0.65 * z);
  let r = rock(seed, p, pitch() * 0.65 / SLANT);
  let worn = 0.004 * r.wear + 0.002 * r.chip + 0.001 * r.grit;
  // The flags run into the hearth. Each ends at a different depth.
  let seam = joint(seed + 3u, p.x + 0.13 + worn, 0.325);
  let end = 0.19 * fhash(seed + 5u, seam.stone, 0);
  let course = joint(cell_hash(seed, seam.stone, 3), z + end + 1.8 * worn, 0.326);
  let slab = fhash(seed + 4u, seam.stone, course.stone);
  let corner = 0.7 * (abs(seam.distance) + abs(course.distance) - 0.012);
  let d = min(corner, min(abs(seam.distance), abs(course.distance))) - 0.005 * max(r.chip + 0.36 * r.grit - 0.2, 0.0);
  let joint_shade = 0.52 + 0.48 * smoothstep(0.0006, 0.005 + pitch(), d);
  let stone = 0.59 + 0.23 * slab + 0.15 * r.wear + 0.14 * r.chip + 0.14 * r.grit;
  let drift = b.outer * smoothstep(-0.145, 0.038, b.front - z + 0.071 * r.wear + 0.038 * r.chip) * smoothstep(0.0, 0.09, z);
  let ash = drift * smoothstep(0.09, 0.79, 0.32 * r.wear + 0.44 * r.chip + 0.58 * r.grit);
  let dusted = mix(STONE * stone, DUST * (1.04 + 0.31 * r.grit), ash);
  let albedo = dusted * joint_shade * smoothstep(WALL - 0.02, WALL + 0.074, z + 0.018 * r.wear);
  let out = max(z - b.front, 0.0);
  // The upright normal identifies the floor in the cache. Put the response
  // of the shallow facets in the two light weights, strongest at grazing angles.
  let lip = sign(course.distance) * (1.0 - smoothstep(0.002, 0.012, d)) * smoothstep(0.0, 0.01, abs(seam.distance));
  let slope = (cleft(r, slab) + 0.26 * lip) * (1.0 - 0.7 * ash);
  let lit = LIGHT_HEIGHT * LIGHT_HEIGHT / (LIGHT_HEIGHT * LIGHT_HEIGHT + 1.65 * out * out);
  let beyond = max(abs(x) - bed_half(), 0.0);
  let seen = 0.4 * BED_DEPTH / (BED_DEPTH + out) * smooth01(z / 0.03) * LIGHT_HEIGHT * LIGHT_HEIGHT / (LIGHT_HEIGHT * LIGHT_HEIGHT + beyond * beyond);
  let facing = max(0.15, 1.0 + slope * z / LIGHT_HEIGHT);
  return Surface(albedo, vec3f(0.0, 1.0, 0.0), lit, lit * facing, 0.5, 0.0, 0.0,
    EMISSIVITY * seen * (1.0 + 0.75 * slope), 1.0);
}

fn bed_surface(x: f32, y: f32, z: f32, coal: vec3f, normal: vec3f, b: BedRow) -> Surface {
  let q = vec2f(x, y - SLANT * z);
  let seed = pieces_key().y;
  let dust = coal_noise(seed, (q + vec2f(0.38 * q.y, -0.38 * q.x)) / 0.0011);
  let pocket = coal_noise(seed + 1u, q / vec2f(0.063, 0.04));
  let p = vec2f(q.x, q.y + 0.4 * (coal.y - 0.5) * q.x) + 0.0009 * coal.z;
  let flake = coal_noise(seed + 2u, p / vec2f(0.02, 0.0085)) + 0.07 * dust;
  let split = coal_noise(seed + 3u, p / vec2f(0.01, 0.024)) + 0.21 * flake;
  let crack = (1.0 - smoothstep(0.009, 0.1, min(abs(split), 1.25 * abs(flake)))) * smoothstep(-0.42, 0.25, flake - 0.45 * split);
  let edge = min(b.front - z, z - b.back - BACK_RAMP);
  let deep = smoothstep(-0.016, 0.041, edge + 0.022 * flake + 0.011 * pocket) * b.edge;
  let hot = smoothstep(-0.39, 0.64, pocket + 0.21 * flake + 0.17 * coal.z);
  let gap = 1.0 - smoothstep(0.045, 0.47, coal.x + 0.11 * flake - 0.03 * dust);
  let core = smoothstep(0.69, 0.95, coal.y) * smoothstep(0.04, 0.81, flake - normal.y + 0.3);
  let raw = max(0.84 * gap, max(core, crack));
  let ash = smoothstep(0.15, 0.83, normal.y + 0.28 * flake + 0.21 * coal.y + 0.078 * dust);
  let tone = (0.74 + 0.17 * dust + 0.18 * coal.z) * (1.0 - 0.75 * max(gap, crack));
  let albedo = mix(CHAR * 0.52, 1.3 * DUST, ash) * tone;
  let glow = deep * (0.033 + 0.74 * raw) * (0.25 + 0.75 * hot);
  // A split exposes more char. Only a gap looks into the hotter interior.
  let heat = 45.0 * gap - 110.0 * (1.0 - hot) - 180.0 * (1.0 - deep) - 120.0 * ash;
  return Surface(albedo, normal, 1.0, 1.0, 0.5, EMISSIVITY * glow, heat, -1.0 - coal.y, 0.0);
}

fn grain(seed: u32, uv: vec2f, cell: vec2f) -> vec3f {
  return grain_sample(seed, uv / cell) * vec3f(1.0, 0.0006 / cell);
}

// Average the normal across 1.2 mm. The nearer crack can swap at a junction.
fn char_relief(seed: u32, uv: vec2f, slope: ptr<function, vec2f>) -> vec4f {
  let fibre = grain(seed + 6u, uv, vec2f(0.012, 0.002));
  let rift = grain(seed + 7u, uv, vec2f(0.042, 0.009)) + 0.14 * fibre;
  let check = grain(seed + 8u, uv, vec2f(0.018, 0.032)) + 0.1 * fibre;
  let r = rift.x + vec4f(rift.yz, -rift.yz);
  let c = check.x + vec4f(check.yz, -check.yz);
  let h = smoothstep(vec4f(0.0), vec4f(0.32), min(abs(r), 1.8 * abs(c)));
  *slope = (h.xy - h.zw + 0.46 * fibre.yz) * (0.0008 / 0.0012);
  let edge = min(abs(rift.x), 1.8 * abs(check.x));
  // Fresh bark follows the long rifts. Cross-grain checks darken as it chars.
  let bark = smoothstep(0.0, 0.32, abs(rift.x)) + 0.23 * fibre.x;
  return vec4f(smoothstep(0.0, 0.32, edge) + 0.23 * fibre.x, edge, fibre.x, bark);
}

fn wood(n: u32, l: Log, p: vec3f, view: vec3f, world: vec3f, terms: ptr<function, vec4f>) -> Surface {
  let f = timber(l);
  let seed = f.seed;
  var q = (p - l.a) * f.basis;
  var slope: vec3f;
  for (var i = 0; i < 3; i++) {
    var offset = vec3f(0.0);
    offset[i] = 0.001;
    slope[i] = outside(l, f, q + offset) - outside(l, f, q - offset);
  }
  // Correct the triangle's small error on the chipped surface. Limit
  // the step at grazing angles where the slope along the ray vanishes.
  let ray = view * f.basis;
  q -= ray * clamp(0.002 * outside(l, f, q) / max(dot(slope, ray), 0.0004), -0.0015, 0.0015);
  let d = section(l, f, q);
  // A twig's bow moves its section off the axis.
  let yz = q.yz - bend(f, q.x);
  let face = f.basis * normalize(slope);
  let hot = exposure(world, n);
  let cone = (l.kind & CONE) != 0u;
  let end = !cone && d.z >= max(d.x, d.y);
  let intact = (l.kind & BARK_ON) != 0u;
  var rim = smoothstep(-0.012, 0.0, min(d.z, max(d.x, d.y)));
  // Keep the seam under the log whichever way the grain runs.
  let up = normalize(vec2f(f.basis[1].y, f.basis[2].y));
  let angle = atan2(up.x * yz.y - up.y * yz.x, dot(up, yz));
  let along = q.x + l.offset;
  let uv = select(vec2f(along, angle * 0.045), yz, end);
  let r = radius_at(l, q.x / f.len);
  let crown = dot(up, yz) / r;
  let dust = coal_fbm(seed + 2u, uv / 0.00185, 2);
  var normal = face;
  var depth = 0.0;
  var aperture = 1.0;
  var tone: f32;
  var weathering: f32;
  var vent = 0.0;
  var raw: f32;
  if (end) {
    // A wedge was cleft from a larger round. Its rings centre beyond the ridge, where the pith was.
    let wedge = (l.kind & WEDGE) != 0u;
    let pith = select(0.68 * (vec2f(fhash(seed, 1, 0), fhash(seed, 2, 0)) - 0.5),
      vec2f(f.split, (0.45 + 0.72 * f.split) / 0.95) + (0.3 + 0.2 * fhash(seed, 1, 0)) * vec2f(0.58, 0.81), wedge) * r;
    let grain = yz - pith;
    let dir = grain / max(length(grain), 1e-6);
    let wobble = coal_noise(seed + 3u, grain / 0.012);
    let ring = length(grain) / mix(0.0032, 0.0048, fhash(seed, 3, 0)) + 0.17 * wobble + 0.028 * dust;
    let late = smoothstep(0.25, 0.48, abs(fract(ring) - 0.5));
    let out = length(grain) / (r + select(0.0, length(pith), wedge));
    for (var k = 0; k < 6; k++) {
      let turn = TAU * fhash(seed, k, 1);
      let way = vec2f(cos(turn), sin(turn));
      let side = dot(grain, vec2f(-way.y, way.x)) + 0.0026 * wobble + 0.0012 * dust;
      let start = fhash(seed, k, 2) * 0.75;
      let open = smoothstep(start, start + 0.22, dot(grain, way) / r);
      depth = max(depth, open * (1.0 - smoothstep(0.0, 0.0009 + 0.0021 * out, abs(side))));
    }
    normal = normalize(normal + f.basis * vec3f(0.0, dir * (0.09 * late + 0.15 * dust)));
    weathering = wobble;
    let sap = smoothstep(0.52, 0.84, out + 0.14 * wobble);
    let bark = smoothstep(0.84, 0.98, length(yz) / r + 0.04 * dust);
    // The bark stops where the cleave crosses the growth rings.
    let shell = select(bark * smoothstep(-0.003, 0.005, d.x - d.y),
      smoothstep(-0.15, -0.02, max(d.x, d.y) / r + 0.04 * dust), intact);
    let early = (1.0 - late) * smoothstep(-0.52, 0.18, wobble);
    tone = 0.68 + 0.25 * wobble + (1.0 - shell) * early * (0.40 + 0.65 * sap);
    raw = (0.508 + 0.14 * sap - 0.23 * late + 0.073 * dust + 0.068 * wobble) * (1.0 - 0.72 * shell) * (1.0 - 0.85 * depth);
  } else if (cone) {
    let s = cone_scale(seed, q);
    // The gaps between the scales look into the hot core, and thin tips burn first.
    depth = 1.0 - smoothstep(0.8, 0.88, s.height);
    vent = depth;
    let lip = 1.0 - smoothstep(0.0, 0.0024, s.tip);
    rim = 0.7 * lip;
    weathering = 1.5 * s.id - 0.75;
    tone = 0.5 + 0.45 * s.id + 0.5 * lip;
    raw = mix(0.34, 0.07, depth) * (0.85 + 0.3 * s.id) * (1.0 + 0.35 * lip)
      * (1.0 - 0.45 * (1.0 - smoothstep(0.0013, 0.0027, s.boss))) * (1.0 + 0.2 * dust);
  } else {
    let warp = coal_fbm(seed + 4u, uv / vec2f(0.052, 0.021), 3);
    let curl = coal_fbm(seed + 9u, uv / vec2f(0.018, 0.008), 2);
    let grain_uv = uv + vec2f(0.0026 * curl + 0.00052 * dust, 0.0045 * warp + 0.0008 * curl + 0.00026 * dust);
    weathering = coal_noise(seed + 5u, grain_uv / vec2f(0.05, 0.029));
    var grain_slope: vec2f;
    let h = char_relief(seed, grain_uv, &grain_slope);
    // Only the most charred patches break into separate scales.
    let scale = grain_uv / vec2f(0.024, 0.012);
    let c = chunks(seed + 10u, scale);
    let ridge = smoothstep(0.0, 0.23, c.next - c.near);
    let broken = smoothstep(-0.42, 0.46, weathering + 0.18 * curl - 0.27 * crown);
    let tilt = (scale - c.at) * broken * (0.78 - 0.53 * ridge);
    let relief = tilt - 0.68 * grain_slope;
    // On unsplit stock the shallow flats are still covered in bark.
    // Let the ridges follow the curve across those flats.
    let radial = f.basis * vec3f(0.0, yz / r);
    let flank = select(face, mix(face, radial, 0.65), intact);
    let tangent = cross(flank, f.basis[0]);
    normal = normalize(flank + relief.x * f.basis[0] + relief.y * tangent);
    let crack = 1.0 - smoothstep(0.0, 0.19, h.y);
    let open = smoothstep(-0.42, 0.5, curl + 0.34 * h.z + 0.25 * dust);
    // The lip of each scale screens a different stretch of the rift.
    vent = open - c.id;
    depth = max(crack * smoothstep(-0.52, 0.38, warp), broken * (1.0 - ridge) * open * 0.78);
    // Cross-grain checks stay dark under raised bark. The long rifts expose the core.
    aperture = 1.0 - 0.6 * saturate(h.w);
    tone = (0.41 + 0.67 * h.x) * (1.0 + 0.33 * h.z) * mix(1.0, (0.52 + 0.56 * ridge) * (0.55 + 0.94 * c.id), broken);
    let fibres = coal_noise(seed + 13u, vec2f(along, uv.y + 0.0024 * warp + 0.0004 * curl) / vec2f(0.055, 0.0016));
    let bark = (0.205 + 0.1 * curl + 0.084 * fibres + 0.079 * dust) * (0.36 + 0.67 * h.w);
    let split = (0.49 + 0.21 * fibres + 0.22 * warp + 0.09 * dust) * (0.82 + 0.18 * h.x);
    let peel = d.y - d.x + 0.013 * warp + 0.006 * curl + 0.002 * fibres;
    let cut = smoothstep(-0.008, 0.009, peel);
    let exposed = smoothstep(0.0, 0.26, warp + 0.36 * curl + 0.16 * fibres);
    tone *= 0.68 + cut * (0.18 + 0.34 * exposed);
    raw = select(mix(bark, split, cut), bark * (0.8 + 0.32 * warp), intact) * (1.0 - 0.28 * rim);
    weathering += 0.24 * fibres + 0.21 * curl;
  }

  let below = smoothstep(-0.2, 0.8, -face.y);
  let ash = smoothstep(0.45, 1.05, 0.56 * normal.y + 0.8 * weathering + 0.4 * dust) * (1.0 - hot);
  let crumb = 1.0 - smoothstep(0.16, 0.48, r / mix(l.ra, l.rb, q.x / f.len));
  // A piece can pass well in front of the fire. Its cached depth will clamp at the near plane.
  let beyond = max(world.z - (WALL + SPAN_Z), 0.0) / LIGHT_HEIGHT;
  let shadow = (1.0 - 0.86 * hot * hot) / (1.0 + beyond * beyond);
  let crust = mix(0.043, 0.165, ash) * (tone + 0.33 * dust) * (1.0 - 0.84 * depth);
  // Two reflectances and a fixed threshold in the grain. The fire advances
  // across this field in decode(), without painting the surface again.
  let threshold = clamp(0.35 + 0.14 * crown - 0.42 * weathering - 0.19 * rim - 0.13 * depth + 0.05 * dust, 0.07, 0.84);
  let albedo = vec3f(raw * shadow * (1.0 - 0.37 * below), crust * shadow * (1.0 - 0.58 * crumb), threshold);
  let core = max(depth * aperture, rim * smoothstep(0.0, 0.8, weathering + 0.45 * dust) * 0.7);
  let torn = end && (l.kind & select(BROKEN_A, BROKEN_B, q.x > 0.5 * f.len)) != 0u;
  let glow = (core * core + 0.026 * below * hot + select(0.0, 0.22 * rim, torn)) * (1.0 - 0.66 * crumb);
  // Low wood reads the hotter bed through the same marker as a coal.
  let low = marked(world.y, hot);
  // The powder stays on the same scales as the log rolls. A break exposes fresh char.
  let upper = dot(up, (normal * f.basis).yz);
  let hold = select(smoothstep(0.04, 0.68, upper), 0.0, torn);
  // Close to the bed, only exposed gaps catch its full heat.
  *terms = vec4f(hot, select(126.0 * (vent - core), 0.0, torn), select(0.0, 1.0, end), hold);
  let opening = mix(core, vent, influence(hot).y);
  let heat = 126.0 * select(opening, core, torn) + 94.0 * weathering - HOT_GAIN * (1.0 - hot) - select(86.0, 86.0 + LOW_GAIN, low);
  return Surface(albedo, normal, 0.87, 1.25, clamp(q.x / f.len, 0.0, 1.0),
    EMISSIVITY * glow, heat, select(0.25 * hot + 0.26 * below, -1.5, low), 1.0);
}

// What the ray at the picture's point (x, y) meets first: 0 the wall, 1 the floor, 2 the
// bed, 3 and on a log; where, and its normal.
struct Hit { what: u32, p: vec3f, normal: vec3f, coal: vec3f }

fn first_hit(x: f32, y: f32, bh: BedHit, piece: u32, z: f32) -> Hit {
  var hit = Hit(0u, vec3f(x, y + SLANT * WALL, WALL), vec3f(0.0, 0.0, 1.0), vec3f(0.0));
  let floor_z = (FLOOR - y) / SLANT;
  if (floor_z > WALL) {
    hit = Hit(1u, vec3f(x, FLOOR, floor_z), vec3f(0.0, 1.0, 0.0), vec3f(0.0));
  }
  if (bh.hit) {
    let p = vec3f(x, y + SLANT * bh.z, bh.z);
    hit = Hit(2u, p, bh.normal, bh.coal);
  }
  if (piece > 0u && z > hit.p.z) {
    hit = Hit(2u + piece, vec3f(x, y + SLANT * z, z), vec3f(0.0), vec3f(0.0));
  }
  return hit;
}

fn shade(h: Hit, b: BedRow, terms: ptr<function, vec4f>) -> Surface {
  var s: Surface;
  if (h.what == 0u) {
    s = wall(h.p.x, h.p.y);
  } else if (h.what == 1u) {
    s = floor_surface(h.p.x, h.p.z, b);
  } else if (h.what == 2u) {
    s = bed_surface(h.p.x, h.p.y, h.p.z, h.coal, h.normal, b);
    // Where the bed thins out to nothing it goes over into the floor it lies on.
    let thin = smooth01((h.p.y - FLOOR) / 0.004);
    if (thin < 1.0) {
      var f = floor_surface(h.p.x, h.p.z, b);
      // Contact shadow extends into the thin fringe of each fragment.
      f.albedo *= 1.0 - 0.78 * smoothstep(0.0, 0.5, thin);
      let mark = select(s.ember_light, f.ember_light, thin < 0.5);
      s = surface_add(surface_add(Surface(vec3f(0.0), vec3f(0.0), 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0), s, thin), f, 1.0 - thin);
      s.normal = normalize(s.normal);
      s.ember_light = mark;
    }
  } else {
    let n = h.what - 3u;
    let pose = poses[n];
    var p = h.p;
    var view = vec3f(0.0, SLANT, 1.0);
    if (pose.moved > 0.0) {
      p = (p - pose.offset) * pose.rotation;
      view = view * pose.rotation;
    }
    s = wood(n, log_at(n), p, view, h.p, terms);
    if (pose.moved > 0.0) { s.normal = pose.rotation * s.normal; }
  }
  return s;
}
