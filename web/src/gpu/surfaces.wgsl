// What each pixel of the hearth shows before the flames, drawn once for each layout
// at the canvas's own pixels.

@group(0) @binding(0) var<storage, read> SCN: array<f32>;

fn scn(i: u32) -> f32 { return SCN[i]; }

struct Full {
  @builtin(position) pos: vec4f,
  @location(0) @interpolate(flat) origin: vec2u,
}

fn origin(tile: u32) -> vec2u { return vec2u(tile & 65535u, tile >> 16u); }

@vertex
fn full(@builtin(vertex_index) i: u32, @builtin(instance_index) tile: u32) -> Full {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return Full(vec4f(p * 2.0 - 1.0, 0.0, 1.0), origin(tile));
}

struct Out {
  @location(0) a: vec4f,
  @location(1) b: vec4f,
  @location(2) c: vec4f,
}

override angles: u32;
override cap: u32;
override body: u32;

@group(0) @binding(1) var<storage, read_write> vertices: array<Position>;

// Each end closes onto the same ring as the bark. The split planes and chips
// move both the radius and the end cut, so solve for them together.
@compute @workgroup_size(64)
fn fit(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let ring = id.x / angles;
  let last = 2u * cap + body;
  if (ring > last) { return; }
  let piece = select(u32(sweep.pieces[id.y].fit), id.y, groups.y == log_count());
  let l = log_at(piece);
  let f = timber(l);
  let t = f32(id.x % angles) * TAU / f32(angles);
  let v = vec2f(cos(t), sin(t));
  let m = min(1.0, f32(min(ring, last - ring)) / f32(cap));
  let x0 = f.len * clamp((f32(ring) - f32(cap)) / f32(body), 0.0, 1.0);
  let signx = select(1.0, -1.0, x0 > f.len * 0.5);
  var x = x0;
  var lo = 0.0;
  var hi = log_bound(l);
  for (var k = 0; k < 9; k++) {
    let r = 0.5 * (lo + hi);
    // March out from the twig's bowed grain, which is the axis on all other wood.
    let o = bend(f, x);
    let d = section(l, f, vec3f(x, o + r * v));
    if (max(d.x, d.y) > 0.0) { hi = r; } else { lo = r; }
    var cut = d.z;
    if (m < 1.0) { cut = section(l, f, vec3f(x, o + m * r * v)).z; }
    x = x0 + signx * max((x - x0) * signx + cut, 0.0);
  }
  let q = vec3f(x, bend(f, x) + m * 0.5 * (lo + hi) * v);
  let p = l.a + f.basis * q;
  vertices[piece * sites() + id.x] = Position(p.x, p.y, p.z);
}

struct Vertex {
  @builtin(position) pos: vec4f,
  @location(0) @interpolate(flat) piece: u32,
}

override tile_w: f32;
override tile_h: f32;

// Keep the front of the logs even beyond the gas volume. The surface cache
// clamps to that volume only after wood, floor and coals have competed.
const Z_RANGE: f32 = 0.8;

@vertex
fn project(@location(0) q: vec3f, @builtin(vertex_index) i: u32, @builtin(instance_index) tile: u32) -> Vertex {
  // The draw's base vertex is the start of this log's block.
  let piece = i / sites();
  let pose = poses[piece];
  var p = q;
  if (pose.moved > 0.0) { p = pose.rotation * p + pose.offset; }
  let px = vec2f(0.5 * scn(14u), scn(15u)) + in_picture(p) * vec2f(1.0, -1.0) / pitch();
  let uv = (px - vec2f(origin(tile))) / vec2f(tile_w, tile_h);
  return Vertex(vec4f(uv * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), (p.z - WALL) / Z_RANGE, 1.0), piece + 1u);
}

@fragment
fn identify(v: Vertex) -> @location(0) u32 { return v.piece; }

@group(0) @binding(2) var ids: texture_2d<u32>;
@group(0) @binding(3) var depths: texture_depth_2d;

fn footing(p: vec3f, strip: u32) -> f32 {
  let nearest = nearest_wood(p, strip, log_count(), FOOTING);
  return 0.82 * (1.0 - smoothstep(0.0, FOOTING, nearest));
}

// A long diagonal or two disjoint poses leave much of the scissor empty.
fn changed(p: vec2f, start: vec2i, pos: vec2f) -> bool {
  if (sweep.count.y == 0.0) { return true; }
  // In the plane perpendicular to the ray, the section projects to an
  // ellipse. Its width along the projected grain vanishes in a side view.
  let ray = normalize(vec3f(0.0, SLANT, 1.0));
  let scale = vec2f(1.0, ray.z);
  // Intersect the column and row for each group of 32 swept poses.
  let cell = min(vec2u(31u), vec2u(32.0 * pos / vec2f(scn(14u), scn(15u))));
  for (var base = 0u; base < u32(sweep.count.y); base += 32u) {
    let row = STRIP_WORDS * ((log_count() + 31u) / 32u) + 2u * base;
    var bits = feet[row + cell.x] & feet[row + 32u + cell.y];
    while (bits != 0u) {
      let i = base + firstTrailingBit(bits);
      bits &= bits - 1u;
      let c = sweep.pieces[i];
      let axis = c.b - c.a;
      let delta = (p - in_picture(c.a)) * scale;
      let ab = in_picture(axis) * scale;
      let u = clamp(dot(delta, ab) / max(dot(ab, ab), 1e-12), 0.0, 1.0);
      let d = delta - u * ab;
      let cap = c.radius * abs(dot(normalize(axis), ray));
      let low = min(c.a.y, c.b.y) - c.radius <= FLOOR + CONTACT;
      let z = min(c.a.z, c.b.z) - c.radius - FOOTING;
      let pad = pitch() + select(0.0, FOOTING, low && p.y + SLANT * z < FLOOR + CONTACT);
      if (length(d) <= c.radius + pad && abs(dot(d, ab)) <= length(ab) * (cap + pad)) { return true; }
    }
  }
  // Beyond the footprint only wood can change. The floor gives
  // an upper bound on the bed distance used by exposure.
  for (var k = 0u; k < 4u; k++) {
    let ij = vec2i(i32(k & 1u), i32(k >> 1u));
    let at = start + ij;
    if (textureLoad(ids, at, 0).r == 0u) { continue; }
    let z = WALL + Z_RANGE * textureLoad(depths, at, 0);
    let xy = p + (vec2f(ij) - 0.5) * vec2f(0.5, -0.5) * pitch();
    let q = vec3f(xy.x, xy.y + SLANT * z, z);
    let reach = min(CONTACT, max(0.0, q.y - FLOOR)) + 1e-5;
    for (var i = 0u; i < u32(sweep.count.y); i++) {
      let c = sweep.pieces[i];
      if (clearance(q - c.a, c.b - c.a, c.radius) <= reach) { return true; }
    }
  }
  return false;
}

// The pixel at (x, y), `px` meters wide: four rays through it, each surface they meet
// shaded once and weighed by how many of them met it. The rays share one bed sample.
@fragment
fn surfaces(f: Full) -> Out {
  let px = pitch();
  let x = (f.pos.x - 0.5 * scn(14u)) * px;
  let y = (scn(15u) - f.pos.y) * px;
  let start = 2 * (vec2i(f.pos.xy) - vec2i(f.origin));
  if (!changed(vec2f(x, y), start, f.pos.xy)) { discard; }
  let b = bed_row(x);
  let bed = bed_hit(x, y, b);
  var hits: array<Hit, 4>;
  for (var k = 0u; k < 4u; k++) {
    let o = (vec2f(f32(k & 1u), f32(k >> 1u)) - 0.5) * 0.5 * px;
    let at = start + vec2i(i32(k & 1u), 1 - i32(k >> 1u));
    let piece = textureLoad(ids, at, 0).r;
    let z = WALL + Z_RANGE * textureLoad(depths, at, 0);
    hits[k] = first_hit(x + o.x, y + o.y, bed, piece, z);
  }
  var sum = Surface(vec3f(0.0), vec3f(0.0), 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
  var done = 0u;
  // The embers mark themselves in `ember_light`, which does not blend: the pixel takes
  // the mark of the surface most of its rays met.
  var mark = 0.0;
  var slot = 0.0;
  var axial = 0.0;
  var fringe = vec3f(0.0);
  var wall_rays = 0.0;
  var wood_rays = 0.0;
  var front_rays = 0.0;
  var wood_z = WALL;
  var depth = WALL;
  var most = 0.0;
  var winner = 0u;
  var terms: vec4f;
  for (var k = 0u; k < 4u; k++) {
    if (((done >> k) & 1u) != 0u) { continue; }
    var count = 0.0;
    for (var m = k; m < 4u; m++) {
      if (hits[m].what == hits[k].what) {
        count += 1.0;
        done |= 1u << m;
      }
    }
    if (hits[k].what == 0u) { wall_rays = count; }
    var grain: vec4f;
    var s = shade(hits[k], b, &grain);
    if (hits[k].what == 1u || hits[k].what == 2u) {
      fringe -= 0.25 * count * s.albedo * footing(hits[k].p, u32(32.0 * f.pos.x / scn(14u)));
    }
    if (count > most) {
      most = count;
      depth = hits[k].p.z;
      mark = s.ember_light;
      slot = 0.0;
      if (hits[k].what >= 3u) {
        slot = -f32(1u + log_slot(hits[k].what - 3u));
        axial = s.front;
        winner = k;
        terms = grain;
      }
    }
    if (hits[k].what >= 3u) {
      wood_rays += count;
      if (hits[k].p.z > wood_z) {
        wood_z = hits[k].p.z;
        front_rays = count;
      }
      s.front = 0.47;
      // When the room wins, the last sliver of wood contributes its
      // crust colour, never the material thresholds as RGB.
      fringe += 0.25 * count * (s.albedo.ggg - s.albedo);
    }
    sum = surface_add(sum, s, 0.25 * count);
  }
  sum.normal = select(vec3f(0.0, 0.0, 1.0), sum.normal, dot(sum.normal, sum.normal) > 1e-8);
  if (slot < 0.0) {
    sum.far = slot;
    sum.front = axial;
    // Each level of ash shortens the largest component by one unorm byte.
    // Its direction still lights the grain, including the backs of ridges.
    let m = abs(sum.normal);
    let peak = 1.0 - round(ASH_STEPS * terms.w) * (2.0 / 255.0);
    sum.normal *= peak / max(m.x, max(m.y, m.z));
    sum.near = sum.normal.z * 0.5 + 0.5;
  } else {
    sum.normal = normalize(sum.normal);
    sum.albedo += fringe;
  }
  // Depth and ember position both follow the dominant ray.
  sum.depth = clamp((depth - WALL) / SPAN_Z, 0.0, 1.0);
  sum.ember_light = select(sum.ember_light, mark, mark < 0.0 || sum.ember_light < 0.0);
  if (slot < 0.0) {
    let owner = u32(-slot - 1.0);
    let visit = visits.piece[owner];
    if (visit.mode != 0u) {
      // Negative normal half-floats above -1 are unused. Fit the slot and
      // the floor light there, leaving the full first channel for the correction.
      let floor_code = select(u32(round(clamp(sum.ember_light, 0.0, 0.51) * (30.0 / 0.51))), 31u, sum.ember_light < 0.0);
      sum.far = unpack2x16float(0x8400u + owner * 32u + floor_code).x;
      sum.ember_light = correction(hits[winner], terms.xyz, visit, vec2f(x, y));
    }
  }
  // A silhouette needs both flame depths. Heat offsets stay between
  // -600 and 200 K, so each ray count can have its own 1024 K band.
  if (wall_rays > 0.0 && wood_rays > 0.0 && wall_rays + wood_rays == 4.0) {
    sum.heat += 1024.0 * wall_rays;
    // When the wall wins, its share also tells us the near light factor.
    // Keep the depth of the wood there, behind any nearer log in the cell.
    if (slot == 0.0) { sum.near = clamp((wood_z - WALL) / SPAN_Z, 0.0, 1.0); }
  } else if (wood_rays == 4.0 && front_rays < 4.0) {
    // At a crossing, negative bands count rays reaching the farther log.
    // Leave the dominant depth in place for light and heat.
    sum.heat -= 1024.0 * (4.0 - front_rays);
  }
  // Only c can hold the negative bed markers and temperature offsets.
  return Out(
    vec4f(sum.albedo, sum.depth),
    vec4f(sum.normal.xy * 0.5 + 0.5, sum.front, sum.near),
    vec4f(sum.ember_light, sum.far, sum.glow, sum.heat),
  );
}
