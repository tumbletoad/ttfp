// What the tools throw where they land: water, fuel, torch sparks and steam. One slot per
// invocation. It runs only while a tool works or steam rises, and apart from the fire's own
// sparks, so a hand never takes a slot or a random draw from them.

@group(0) @binding(3) var<storage, read_write> X: array<f32>;
@group(0) @binding(4) var gas: texture_2d<f32>;
@group(0) @binding(5) var lin: sampler;

const BEAD: f32 = 1.0;
const AMBER: f32 = 2.0;
const CHIP: f32 = 3.0;
const WISP: f32 = 4.0;
const BILLOW: f32 = 5.0;
const FLARE: f32 = 6.0;
/** Even a tap sends off a stream this many steps long. */
const SPURT: f32 = 5.0;
const PER_STEP: u32 = 8u;
/** Every ring of slots comes round in this many steps. */
const ROUND: u32 = 480u;

fn gas_at(p: vec2f) -> vec3f {
  let c = vec2f(p.x / G.h + 0.5 * f32(G.nx), p.y / G.h);
  return textureSampleLevel(gas, lin, c / vec2f(f32(G.nx), f32(G.ny)), 0.0).xyz;
}

fn embers_at(p: vec2f) -> f32 {
  let c = vec2i(floor(p / G.h + vec2f(0.5 * f32(G.nx), 0.0)));
  let i = vec2u(clamp(c, vec2i(0), vec2i(i32(G.nx), i32(G.ny)) - 1));
  return F[G.emb + i.y * G.nx + i.x];
}

fn between(r: ptr<function, u32>, lo: f32, hi: f32) -> f32 { return lo + (hi - lo) * uniform01(r); }

/** Take the hand's sample for this step: where, which tool plus a half where it meets fuel, and the steam. */
@compute @workgroup_size(1)
fn lead() {
  var r = bitcast<u32>(X[0]);
  _ = pcg(&r);
  X[0] = bitcast<f32>(r);
  let turn = (u32(X[TURN]) + 1u) % ROUND;
  X[TURN] = f32(turn);
  X[COUNT] = (X[COUNT] + 1.0) % 65536.0;
  var now = vec4f(0.0);
  if (S.tool != 0u) {
    now = vec4f(S.aim, f32(S.tool) + 0.5 * S.contact, S.steam);
    X[2] = select(max(X[2] - 1.0, 0.0), SPURT, u32(X[LAST + 2u]) != S.tool);
  } else if (X[2] > 1.0) {
    now = vec4f(X[LAST], X[LAST + 1u], X[LAST + 2u], X[LAST + 3u]);
    X[2] -= 1.0;
  } else { X[2] = 0.0; }
  for (var i = 0u; i < 4u; i++) {
    X[RING_AT + 4u * (turn % RING) + i] = now[i];
    X[LAST + i] = now[i];
  }
}

/** The sample that lands in this step, if any. A stream still held lands where the hand is now. */
fn landed(turn: u32) -> vec4f {
  for (var tool = 1u; tool <= 3u; tool++) {
    let k = RING_AT + 4u * ((turn + RING - u32(flight(tool))) % RING);
    if (u32(X[k + 2u]) != tool) { continue; }
    let held = u32(X[LAST + 2u]) == tool;
    return vec4f(select(vec2f(X[k], X[k + 1u]), vec2f(X[LAST], X[LAST + 1u]), held), X[k + 2u], X[k + 3u]);
  }
  return vec4f(0.0);
}

struct Drop { p: vec2f, v: vec2f, size: f32, left: f32, rate: f32, kind: f32 }

fn puff(r: ptr<function, u32>, hit: vec4f) -> Drop {
  if (u32(hit.z) == WATER) {
    // The bank cools faster than its glow. Require both at the pick. Hot gas boils some of the stream too.
    var steam = hit.w;
    if (steam < 0.0) { steam = -steam * smoothstep(0.0, 0.007, embers_at(hit.xy)); }
    let turn = between(r, 0.0, 3.1416);
    let edge = hit.xy + 0.13 * vec2f(cos(turn), sin(turn));
    let boiled = 0.8 * smoothstep(200.0, 900.0, gas_at(edge).x);
    if (boiled > steam) { return Drop(mix(hit.xy, edge, between(r, 0.3, 1.0)), vec2f(between(r, -0.3, 0.3), 0.4), boiled, 1.0, DT / between(r, 0.7, 1.3), BILLOW); }
    if (steam > 0.02) {
      let v = vec2f(between(r, -0.75, 0.45), between(r, 0.15, 1.0)) * (0.35 + 0.65 * steam);
      return Drop(hit.xy + 0.016 * vec2f(normal01(r), normal01(r)), v, steam, 1.0, DT / between(r, 0.75, 1.45), BILLOW);
    }
  } else if (S.tool == 0u && S.steam > 0.0) {
    let v = vec2f(-0.04, 0.32) + 0.44 * vec2f(between(r, -0.38, 0.60), between(r, 0.14, 0.77));
    return Drop(S.aim + 0.002 * vec2f(normal01(r), normal01(r)), v, S.steam, 1.0, DT / 0.40, WISP);
  }
  return Drop();
}

/** A loose drop that flies beside the last of the stream. */
fn stray(r: ptr<function, u32>, hit: vec4f, speed: f32, kind: f32) -> Drop {
  let w = way(u32(hit.z), hit.xy, S.half);
  let s = between(r, 0.45, 0.92);
  let d = normalize(hit.xy - w.source + w.bow * (4.0 - 8.0 * s));
  let p = along_way(w, hit.xy, s) + 0.009 * vec2f(normal01(r), normal01(r));
  return Drop(p, speed * d + 0.1 * speed * vec2f(normal01(r), normal01(r)), between(r, 0.0014, 0.0034), 1.0, DT / between(r, 0.08, 0.22), kind);
}

fn splash(r: ptr<function, u32>, hit: vec4f) -> Drop {
  let tool = u32(hit.z);
  if (tool == 0u) { return Drop(); }
  let from_left = landing(way(tool, hit.xy, S.half), hit.xy).x;
  let at = hit.xy + 0.004 * vec2f(normal01(r), normal01(r));
  let u = uniform01(r);
  if (tool == WATER) {
    // A crown: fine drops fly far, heavy beads fall close to the hit.
    if (u > 0.78) { return stray(r, hit, 3.4, BEAD); }
    let turn = between(r, 0.15, 2.99);
    let speed = mix(0.35, 2.4, 1.6 * u * u);
    let v = speed * vec2f(cos(turn) + 0.45 * from_left, sin(turn));
    return Drop(at, v, mix(0.0052, 0.0016, sqrt(u)), 1.0, DT / between(r, 0.28, 0.75), BEAD);
  }
  if (tool == FEED) {
    if (u > 0.6) {
      if (u > 0.72) { return Drop(); }
      return stray(r, hit, 1.5, AMBER);
    }
    let turn = between(r, -0.3, 3.4);
    let v = mix(0.12, 0.8, 2.5 * u * u) * vec2f(cos(turn) + 0.5 * from_left, sin(turn));
    return Drop(at, v, between(r, 0.0018, 0.0042), 1.0, DT / between(r, 0.35, 0.85), AMBER);
  }
  // Only fuel gives the torch something to throw.
  if (fract(hit.z) < 0.25 || S.sparks <= 0.0 || u > 0.35) { return Drop(); }
  let turn = between(r, 0.2, 2.94);
  let v = between(r, 0.5, 2.6) * vec2f(cos(turn) + 0.7 * from_left, sin(turn));
  return Drop(at, v, between(r, 0.00045, 0.0010), 1.0, DT / between(r, 0.12, 0.5), CHIP);
}

fn move_on(old: Drop, r: ptr<function, u32>) -> Drop {
  var d = old;
  let gas = gas_at(d.p);
  if (d.kind == AMBER && gas.x > 290.0) {
    // A fresh drop catches with a wider glow in hotter gas.
    d.kind = FLARE;
    d.size += 0.0028 * d.left * smoothstep(290.0, 760.0, gas.x);
    d.rate *= 1.6;
  }
  if (d.kind == WISP) {
    d.v = mix(d.v, vec2f(0.0, 0.42) + 0.56 * gas.yz, 6.0 * DT);
  } else if (d.kind == BILLOW) {
    // Steam slows as it swells, then the draft takes it.
    d.v = mix(d.v, vec2f(0.0, 0.34) + 0.62 * gas.yz, 3.4 * DT);
    d.v += 0.045 * vec2f(normal01(r), normal01(r));
  } else if (d.kind == FLARE) {
    d.v = mix(d.v, vec2f(0.0, 0.10) + 0.35 * gas.yz, 4.0 * DT);
  } else {
    let fall = select(GRAVITY, 7.0, d.kind == AMBER);
    d.v += DT * (select(0.8, 2.2, d.kind == CHIP) * (gas.yz - d.v) - vec2f(0.0, fall));
    if (d.kind == BEAD) { d.left -= 2.5 * d.rate * smoothstep(400.0, 1000.0, gas.x); }
  }
  d.p += DT * d.v;
  return d;
}

const GRAVITY: f32 = 9.81;

@compute @workgroup_size(64)
fn fly(@builtin(global_invocation_id) id: vec3u) {
  let s = id.x;
  let k = SPRAY_AT + 8u * s;
  let turn = u32(X[TURN]);
  var r = bitcast<u32>(X[0]) ^ ((s + 1u) * 0x85ebca6bu);
  _ = pcg(&r);
  var d = Drop(vec2f(X[k], X[k + 1u]), vec2f(X[k + 2u], X[k + 3u]), X[k + 4u], X[k + 5u], X[k + 6u], X[k + 7u]);
  var fresh = Drop();
  if (s < PUFFS) {
    if (s == turn % PUFFS) { fresh = puff(&r, landed(turn)); }
  } else if ((s - PUFFS) / PER_STEP == turn % (BEADS / PER_STEP)) { fresh = splash(&r, landed(turn)); }
  if (fresh.kind != 0.0) {
    d = fresh;
  } else if (d.kind == 0.0) {
    return;
  } else {
    d.left -= d.rate;
    if (d.left <= 0.0 || d.p.y < 0.0) { X[k + 7u] = 0.0; return; }
  }
  d = move_on(d, &r);
  X[k] = d.p.x;
  X[k + 1u] = d.p.y;
  X[k + 2u] = d.v.x;
  X[k + 3u] = d.v.y;
  X[k + 4u] = d.size;
  X[k + 5u] = d.left;
  X[k + 6u] = d.rate;
  X[k + 7u] = d.kind;
}
