// The hearth of src/fire/scene.rs: the floor, the bed of embers, the logs and the back
// wall, in meters, x from the middle and y up from the bottom of the picture. The
// including module defines `scn(i)`, the scene buffer the host lays out in scene.ts.

const FLOOR: f32 = 0.06;
const FORESHORTEN: f32 = 0.2;
const LIGHT_HEIGHT: f32 = 0.2;
const FRONT_HEIGHT: f32 = 0.05;
const SPILL: f32 = 0.012;
const BED_DEPTH: f32 = 0.035;
const BED_TOP: f32 = FLOOR + BED_DEPTH;
const CHUNK: f32 = 0.03;
const INSET: f32 = 0.005;
const BLOCK: vec2f = vec2f(0.032, 0.022);
const CRACK: f32 = 0.0025;
const CORNER: f32 = 0.7;
const RING: f32 = 0.004;
const GAP: f32 = 0.04;
const WARMTH: f32 = 0.07;
const LAYER: f32 = 0.03;
const GAP_GAS: f32 = 1.6;
const WOOD_GAS: f32 = 0.02;
const BED_GAS: f32 = 0.05;
const EMBER_REACH: f32 = 0.025;
const WOOD_HEAT: f32 = 0.0;
const VEIN_HEAT: f32 = 90.0;
const PIECE_HEAT: f32 = 45.0;
const ASH_COOL: f32 = 110.0;
const CHAR_COOL: f32 = 480.0;
const EMISSIVITY: f32 = 0.8;
const CHAR: vec3f = vec3f(0.05, 0.042, 0.036);
const END_GRAIN: vec3f = vec3f(0.075, 0.055, 0.04);
const ASHEN: f32 = 0.35;
const ASH: vec3f = vec3f(0.12, 0.11, 0.1);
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

struct Log {
  a: vec2f, axis: vec2f, length: f32, radius: f32, girth: vec4f, end_on: bool, grain: i32,
}

fn log_at(n: u32) -> Log {
  let b = LOGS_AT + n * LOG_LEN;
  return Log(
    vec2f(scn(b), scn(b + 1u)), vec2f(scn(b + 2u), scn(b + 3u)), scn(b + 4u), scn(b + 5u),
    vec4f(scn(b + 6u), scn(b + 7u), scn(b + 8u), scn(b + 9u)), scn(b + 10u) > 0.5, i32(scn(b + 11u)),
  );
}

fn girth_at(l: Log, along: f32) -> f32 {
  let t = 3.0 * clamp(along / l.length, 0.0, 1.0);
  let i = min(u32(t), 2u);
  let f = smooth01(t - f32(i));
  return l.radius * (l.girth[i] + (l.girth[i + 1u] - l.girth[i]) * f);
}

// Along the axis from `a`, across it (positive on the upper side), and outside the
// surface.
fn log_local(l: Log, p: vec2f) -> vec3f {
  let d = p - l.a;
  let along = dot(d, l.axis);
  let across = d.y * l.axis.x - d.x * l.axis.y;
  let r = girth_at(l, along);
  if (l.end_on) {
    return vec3f(along, across, length(vec2f(along, across)) - r);
  }
  let c = CORNER * r;
  let ex = abs(along - 0.5 * l.length) - 0.5 * l.length + c;
  let ey = abs(across) - r + c;
  let outside = length(vec2f(max(ex, 0.0), max(ey, 0.0))) + min(max(ex, ey), 0.0) - c;
  return vec3f(along, across, outside);
}

fn log_below(l: Log, x: f32, y: f32) -> bool {
  if (l.end_on) {
    return abs(x - l.a.x) < l.radius && y < l.a.y;
  }
  let b = l.a.x + l.axis.x * l.length;
  if (x < min(l.a.x, b) || x > max(l.a.x, b)) { return false; }
  let t = (x - l.a.x) / (l.axis.x * l.length);
  return y < l.a.y + t * l.axis.y * l.length;
}

fn bed_edge(x: f32) -> f32 {
  return smooth01((bed_half() - abs(x)) / max(bed_slope(), 1e-6));
}

fn full_top(x: f32) -> f32 {
  let lumps = 0.75 + 0.25 * noise(lumps_key(), x / (1.5 * CHUNK), 0.5);
  return FLOOR + BED_DEPTH * lumps;
}

fn bed_depth(x: f32) -> f32 { return bed_edge(x) * (full_top(x) - FLOOR); }
fn bed_top(x: f32) -> f32 { return FLOOR + bed_depth(x); }

// ---- The hearth on the simulation grid ----

struct Ground { solid: bool, gas: f32, heat: f32 }

fn ground_at(x: f32, y: f32, h: f32) -> Ground {
  let layer = max(LAYER, 1.5 * h);
  let reach = max(EMBER_REACH, 1.5 * h);
  let inset = max(INSET, h);
  let above_bed = y - FLOOR - bed_depth(x);
  if (above_bed < 0.0) { return Ground(true, 0.0, 0.0); }
  var first = vec3f(1e30, 0.0, 0.0);
  var second = vec3f(1e30, 0.0, 0.0);
  if (bed_depth(x) > 0.0) { first = vec3f(above_bed, bed_edge(x), 0.0); }
  var under = false;
  for (var n = 0u; n < log_count(); n++) {
    let l = log_at(n);
    let d = log_local(l, vec2f(x, y)).z + inset;
    if (d < 0.0) { return Ground(true, 0.0, 0.0); }
    if (d < first.x) {
      second = first;
      first = vec3f(d, 1.0, 1.0);
    } else if (d < second.x) {
      second = vec3f(d, 1.0, 1.0);
    }
    under = under || log_below(l, x, y);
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

// ---- What each pixel of the hearth shows, before the flames ----

struct Surface {
  albedo: vec3f, normal: vec3f, near: f32, far: f32, front: f32,
  glow: f32, heat: f32, ember_light: f32, gas: f32,
}

fn surface_mix(a: Surface, b: Surface, t: f32) -> Surface {
  return Surface(
    mix(a.albedo, b.albedo, t), mix(a.normal, b.normal, t), mix(a.near, b.near, t),
    mix(a.far, b.far, t), mix(a.front, b.front, t), mix(a.glow, b.glow, t),
    mix(a.heat, b.heat, t), mix(a.ember_light, b.ember_light, t), mix(a.gas, b.gas, t),
  );
}

fn fill(d: f32) -> f32 { return clamp(d / pitch() + 0.5, 0.0, 1.0); }

fn spilled(x: f32, y: f32) -> f32 {
  let out = (FLOOR - y) / max(SPILL * bed_edge(x), 1e-6);
  if (out < 0.0 || out >= 1.0) { return 0.0; }
  let c = cells(pieces_key(), x / CHUNK, (y - FLOOR) / (0.5 * CHUNK));
  // Some pieces lie out on the floor as rounded lumps, fewer the farther out.
  let lies = fract(4.0 * (c.z + 1.0));
  if (lies < 0.45) { return 0.0; }
  let lump = clamp((0.42 - c.x) * 0.4 * CHUNK / pitch() + 0.5, 0.0, 1.0);
  return lump * (1.0 - smooth01((out - lies + 0.3) / 0.3));
}

fn exposure(x: f32, y: f32, own: u32) -> f32 {
  var nearest = 1e30;
  if (bed_depth(x) > 0.0) { nearest = max(y - bed_top(x), 0.0); }
  for (var n = 0u; n < log_count(); n++) {
    if (n == own) { continue; }
    nearest = min(nearest, max(log_local(log_at(n), vec2f(x, y)).z, 0.0));
  }
  return exp(-nearest / WARMTH);
}

fn log_exposure(x: f32, y: f32) -> f32 {
  var nearest = 1e30;
  for (var n = 0u; n < log_count(); n++) {
    nearest = min(nearest, max(log_local(log_at(n), vec2f(x, y)).z, 0.0));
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
// which way that grows: the relief of a convex block or a coal, as a slope.
fn relief(key: vec2u, p: vec2f) -> vec3f {
  let d = 0.05;
  let c = cells(key, p.x, p.y);
  let cx = cells(key, p.x + d, p.y);
  let cy = cells(key, p.x, p.y + d);
  let e = c.y - c.x;
  return vec3f(e, ((cx.y - cx.x) - e) / d, ((cy.y - cy.x) - e) / d);
}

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
// The viewer stands this far from the bed, meters: the hearth stones' joints spread
// toward the bottom edge as the floor comes nearer.
const VIEWER: f32 = 1.5;

fn floor_surface(x: f32, y: f32) -> Surface {
  let d = max(FLOOR - y, 0.0) / FORESHORTEN;
  let near = VIEWER / (VIEWER - d);
  let u = x / near / SLAB;
  let slab = lattice(bricks_key(), i32(floor(u)), select(-7, -8, d > 0.2));
  let edge = min(min(fract(u), 1.0 - fract(u)) * SLAB * near, abs(d - 0.2) * FORESHORTEN);
  let joint = clamp(1.0 - (edge - 0.4 * JOINT * near) / pitch(), 0.0, 1.0);
  let lit = LIGHT_HEIGHT * LIGHT_HEIGHT / (LIGHT_HEIGHT * LIGHT_HEIGHT + d * d);
  let seen = 0.5 * (1.0 - d / sqrt(d * d + FRONT_HEIGHT * FRONT_HEIGHT));
  let stone = 0.8 + 0.3 * fbm2(bricks_key(), vec2f(x / near / 0.02, d / 0.02) + 90.0, 4);
  let albedo = mix(STONE * (0.85 + 0.15 * slab) * stone, MORTAR * 0.6, joint);
  return Surface(albedo, vec3f(0.0, 0.8, 0.6), lit, lit, 0.5, 0.0, 0.0,
    EMISSIVITY * seen * bed_edge(x), 1.0);
}

// Pieces of charcoal heaped in the bed, each a rounded lump, under patches of grey ash
// that lie thicker away from the logs. Seams between them glow where the bed is hot.
fn bed_surface(x: f32, y: f32) -> Surface {
  let p = vec2f(x / CHUNK, (y - FLOOR) / (0.5 * CHUNK));
  let c = cells(pieces_key(), p.x, p.y);
  let r = relief(pieces_key(), p);
  let small = cells(pieces_key(), 2.7 * p.x + 17.0, 2.7 * p.y);
  let apart = 0.25 * (c.y - c.x) * CHUNK;
  let fine = 0.25 * (small.y - small.x) * CHUNK / 2.7;
  let near_logs = log_exposure(x, y);
  let open = 1.0 - smooth01((y - FLOOR + SPILL) / (2.0 * SPILL));
  let hot = smooth01(1.6 * near_logs - 0.1);
  let width = CRACK * (0.5 + 0.8 * hot);
  let seam = max(1.0 - apart / max(pitch(), width), 0.0) * min(2.0 * width / pitch(), 1.0);
  let check = max(1.0 - fine / max(pitch(), 0.4 * CRACK), 0.0) * min(0.8 * CRACK / pitch(), 1.0) * smooth01(small.z + 0.3);
  let ashy = fbm2(pieces_key(), vec2f(x / 0.025, (y - FLOOR) / 0.01) + 70.0, 3);
  let crust = max(smooth01(3.0 * (ashy + 0.35 * c.z + 0.15 - 0.9 * near_logs)), open) * (1.0 - seam);
  let dome = vec2f(r.y / CHUNK, r.z / (0.5 * CHUNK)) * 0.004 * select(0.0, 1.0, r.x < 0.35);
  let normal = normalize(vec3f(-dome.x, 0.6 - dome.y, 0.8));
  let speck = fbm2(pieces_key(), vec2f(x, y) / 0.003, 2);
  return Surface(
    mix(CHAR * (0.8 + 0.4 * speck), ASH * (1.1 + 0.5 * ashy), crust), normal, 1.0, 1.0, 0.5,
    EMISSIVITY * (1.0 - 0.92 * crust) * (0.75 + 0.25 * speck),
    VEIN_HEAT * max(seam * hot, 0.6 * check * hot) + PIECE_HEAT * c.z + 30.0 * speck - ASH_COOL * crust
      - CHAR_COOL * (1.0 - bed_edge(x)) - 0.4 * CHAR_COOL * (1.0 - near_logs + open),
    0.0, 1.0,
  );
}

fn end_grain(n: u32, l: Log, x: f32, y: f32, dx: f32, dy: f32) -> Surface {
  let r = l.radius;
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
  let bark = smooth01((out - 0.8) / 0.12);
  let hot = exposure(x, y, n);
  let key = lattice(blocks_key(), lane, 9100);
  let grain = fbm2(blocks_key(), vec2f(dx, dy) / 0.004 + f32(lane), 3);
  let tone = (0.75 + 0.25 * ring + 0.2 * grain) * (1.0 - 0.6 * check);
  let dome = 0.25 / r;
  let len = sqrt(1.0 + dome * dome * (dx * dx + dy * dy));
  return Surface(
    tone * (END_GRAIN + (CHAR - END_GRAIN) * max(bark, 0.5)), vec3f(dome * dx / len, dome * dy / len, 1.0 / len),
    1.0, LOG_FAR_LIGHT, 0.3,
    EMISSIVITY * max(max(check * hot, bark * hot * (0.6 + 0.4 * grain)), 0.12 * hot * hot),
    PIECE_HEAT * key - CHAR_COOL * (1.0 - hot), 0.0, 1.0,
  );
}

// Charred wood: near black, cracked into blocks that bulge between their cracks, and a
// finer net of shallow checks. Cracks glow where hot faces are near, and so do the
// edges of the blocks that face the embers.
fn wood(n: u32, l: Log, x: f32, y: f32, along: f32, across: f32) -> Surface {
  if (l.end_on) { return end_grain(n, l, x, y, along, across); }
  let r = girth_at(l, along);
  let c = CORNER * r;
  let middle = along - 0.5 * l.length;
  let a = min(max(abs(middle) - 0.5 * l.length + c, 0.0) / c, 1.0) * sign(middle);
  let b = clamp(across / r, -1.0, 1.0);
  let flat = min(a * a + b * b, 1.0);
  let up = vec2f(-l.axis.y, l.axis.x);
  var normal = vec3f(a * l.axis.x + b * up.x, a * l.axis.y + b * up.y, sqrt(1.0 - flat));

  let around = asin(b) * r;
  let lane = f32(l.grain) * 37.0;
  let p = vec2f(along / BLOCK.x + lane, around / BLOCK.y);
  let cl = cells(blocks_key(), p.x, p.y);
  let rel = relief(blocks_key(), p);
  let small = cells(blocks_key(), 2.4 * p.x + 11.0, 2.4 * p.y);
  let apart = 0.5 * (cl.y - cl.x) * BLOCK.y * max(normal.z, 0.3);
  let deep = smooth01(1.5 * noise(blocks_key(), along / (2.0 * BLOCK.x) + lane, around / (2.0 * BLOCK.y) + 50.0) + 0.5);
  let width = CRACK * (0.3 + 1.1 * deep) * (0.7 + 0.6 * noise(blocks_key(), p.x * 3.0, p.y * 3.0));
  let crack = max(1.0 - apart / max(pitch(), width), 0.0) * min(2.0 * width / pitch(), 1.0);
  let fine_apart = 0.5 * (small.y - small.x) * BLOCK.y / 2.4 * max(normal.z, 0.3);
  let check = max(1.0 - fine_apart / max(pitch(), 0.35 * CRACK), 0.0) * min(0.7 * CRACK / pitch(), 1.0)
    * smooth01(2.0 * small.z + 0.6);

  // Each block bulges between its cracks, so it catches the light at its rounded edges.
  let slope = select(vec2f(0.0), vec2f(rel.y / BLOCK.x, rel.z / BLOCK.y), rel.x < 0.3) * 0.0035;
  let bump = l.axis * slope.x + up * slope.y * normal.z;
  normal = normalize(vec3f(normal.xy - bump, normal.z));

  let hot = exposure(x, y, n);
  let grain = fbm2(blocks_key(), vec2f(along / 0.012, around / 0.003) + lane, 3);
  let below = smooth01(0.5 - 2.0 * normal.y);
  let rim = 1.0 - smooth01(rel.x * 3.0);
  let blocks = below * hot * (0.35 + 0.45 * rim + 0.2 * grain);
  let ash = ASHEN * smooth01(2.0 * normal.y) * smooth01(2.0 * cl.z + 1.4 * grain + 0.2) * (1.0 - hot);
  let tone = (0.7 + 0.15 * cl.z + 0.3 * grain) * (1.0 - 0.6 * max(crack, 0.6 * check));
  return Surface(
    tone * (CHAR * 0.85 + (ASH - CHAR * 0.85) * ash), normal, 1.0, LOG_FAR_LIGHT, 0.2,
    EMISSIVITY * max(max(crack * deep * (0.25 + 0.75 * hot), 0.5 * check * hot * hot), blocks),
    PIECE_HEAT * cl.z + 40.0 * grain - CHAR_COOL * (1.0 - sqrt(hot)), 0.0, 1.0,
  );
}

fn surface(x: f32, y: f32) -> Surface {
  var s: Surface;
  if (y < FLOOR) { s = floor_surface(x, y); } else { s = wall(x, y); }
  let lumps = 0.004 * bed_edge(x) * noise(pieces_key(), x / (0.6 * CHUNK), 3.3);
  let bed = fill(bed_top(x) + lumps - y) * max(fill(y - FLOOR), spilled(x, y));
  if (bed > 0.0 && bed_depth(x) > 0.0) {
    s = surface_mix(s, bed_surface(x, y), bed);
  }
  var gas = fill(y - bed_top(x) - lumps);
  for (var n = 0u; n < log_count(); n++) {
    let l = log_at(n);
    var loc = log_local(l, vec2f(x, y));
    if (!l.end_on) {
      loc.z += 0.0025 * noise(blocks_key(), loc.x / 0.014 + f32(l.grain) * 13.0, sign(loc.y) * 5.0);
    }
    let cover = fill(-loc.z);
    if (cover > 0.0) {
      s = surface_mix(s, wood(n, l, x, y, loc.x, loc.y), cover);
    }
    gas *= fill(loc.z + INSET);
  }
  s.gas = gas;
  return s;
}
