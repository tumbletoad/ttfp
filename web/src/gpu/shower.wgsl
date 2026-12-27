// What the fireworks throw: sparks, stars, smoke and torn paper, one per slot. They fly through
// the fire's own air and bounce off its wood and stone. It runs only while some are in the air.

struct Order {
  at: vec3f, first: u32,
  drift: vec3f, count: u32,
  dir: vec3f, cone: f32,
  speed: vec2f, life: vec2f,
  color: vec3f, size: f32,
  tint: vec3f, kind: f32,
  drag: f32, weight: f32, tail: f32, spread: f32,
  back: vec3f, span: f32,
}
struct Orders { count: u32, seed: u32, pad: vec2u, list: array<Order> }

@group(0) @binding(3) var<storage, read_write> M: array<Mote>;
@group(0) @binding(4) var vel: texture_3d<f32>;
// Open air in x, as voxel.wgsl lays the hearth.
@group(0) @binding(5) var geo: texture_3d<f32>;
@group(0) @binding(6) var lin: sampler;
@group(0) @binding(7) var<storage, read> O: Orders;

fn between(r: ptr<function, u32>, lo: f32, hi: f32) -> f32 { return lo + (hi - lo) * uniform01(r); }

fn room() -> vec3f { return vec3f(f32(G.nx) * G.h, VIEW_HEIGHT, SPAN_Z); }
fn cell_of(p: vec3f) -> vec3f { return (p + vec3f(0.5 * room().x, 0.0, -WALL)) / room(); }
fn open_at(p: vec3f) -> f32 { return textureSampleLevel(geo, lin, cell_of(p), 0.0).x; }

fn born(o: Order, r: ptr<function, u32>) -> Mote {
  let turn = 6.2831853 * uniform01(r);
  // A cone past 1 asks for a ring around the direction, flat at 2 and thicker above.
  let ring = o.cone > 1.0;
  let c = between(r, select(o.cone, 2.0 - o.cone, ring), select(1.0, o.cone - 2.0, ring));
  let s = sqrt(max(0.0, 1.0 - c * c));
  let side = normalize(cross(o.dir, select(vec3f(0.0, 0.0, 1.0), vec3f(1.0, 0.0, 0.0), abs(o.dir.z) > 0.8)));
  let dir = c * o.dir + s * (cos(turn) * side + sin(turn) * cross(o.dir, side));
  let v = o.drift + dir * between(r, o.speed.x, o.speed.y);
  let jitter = o.spread * vec3f(normal01(r), normal01(r), normal01(r));
  let life = between(r, o.life.x, o.life.y);
  // Leave at some moment since the last ones, from where the source was then, so a steady jet has no beats.
  let p = o.at + jitter + (v * o.span + o.back) * uniform01(r);
  return Mote(p, life, v, life, o.color, o.size * between(r, 0.72, 1.28), o.tint, o.kind, o.drag * between(r, 0.88, 1.12), o.weight, o.tail, 0.0);
}

@compute @workgroup_size(64)
fn fly(@builtin(global_invocation_id) id: vec3u) {
  let n = arrayLength(&M);
  if (id.x >= n) { return; }
  var r = O.seed ^ (id.x * 0x9e3779b9u);
  _ = pcg(&r);
  for (var i = 0u; i < O.count; i++) {
    let o = O.list[i];
    if ((id.x + n - o.first) % n < o.count) {
      M[id.x] = born(o, &r);
      return;
    }
  }
  var m = M[id.x];
  if (m.kind == 0.0) { return; }
  m.left -= DT;
  if (m.left <= 0.0) {
    M[id.x].kind = 0.0;
    return;
  }
  m.since += DT;
  let uv = cell_of(m.p);
  let inside = all(uv > vec3f(0.0)) && all(uv < vec3f(1.0));
  // Fine sparks ride the draft. A star is heavy enough to keep the shape of its flower.
  var air = vec3f(0.0);
  if (inside) { air = textureSampleLevel(vel, lin, uv, 0.0).xyz * select(select(0.75, 0.22, m.kind == STAR || m.kind == GLINT), 1.0, m.kind == SMOKE); }
  if (m.kind == SMOKE) { air += vec3f(between(&r, -0.12, 0.12), 0.10, between(&r, -0.08, 0.08)); }
  if (m.kind == PAPER) { air += vec3f(between(&r, -0.6, 0.6), between(&r, -0.2, 0.3), between(&r, -0.4, 0.4)); }
  m.v = air + (m.v - air) * exp(-m.drag * DT);
  m.v.y -= 9.81 * m.weight * DT;
  let next = m.p + m.v * DT;
  if (m.kind != SMOKE && m.kind != FLASH && m.kind != COMET && m.life - m.left > 0.035) {
    var out = vec3f(0.0);
    if (inside && open_at(next) < 0.5) {
      let e = 1.5 / vec3f(textureDimensions(geo)) * room();
      out = vec3f(open_at(next + vec3f(e.x, 0.0, 0.0)) - open_at(next - vec3f(e.x, 0.0, 0.0)),
        open_at(next + vec3f(0.0, e.y, 0.0)) - open_at(next - vec3f(0.0, e.y, 0.0)),
        0.3 * (open_at(next + vec3f(0.0, 0.0, e.z)) - open_at(next - vec3f(0.0, 0.0, e.z))));
      out = select(vec3f(0.0, 1.0, 0.0), normalize(out), dot(out, out) > 1e-6);
    } else if (next.y < FLOOR) { out = vec3f(0.0, 1.0, 0.0); }
    let into = dot(m.v, out);
    if (into < 0.0) {
      // It keeps less of the speed into the wood than along it, scatters a little and cools at every hop.
      m.v = 0.62 * (m.v - into * out) - between(&r, 0.18, 0.45) * into * out;
      m.v += 0.12 * abs(into) * vec3f(normal01(&r), 0.0, normal01(&r));
      m.left *= select(0.82, 1.0, m.kind == PAPER);
      m.since = 0.0;
    } else { m.p = next; }
  } else { m.p = next; }
  m.p.y = max(m.p.y, FLOOR + 0.0005);
  M[id.x] = m;
}
