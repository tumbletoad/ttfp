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
const PETAL: f32 = 7.0;
const PER_STEP: u32 = 12u;
/** Every ring of slots comes round in this many steps. */
const ROUND: u32 = 192u;

fn gas_at(p: vec2f) -> vec3f {
  let c = vec2f(p.x / G.h + 0.5 * f32(G.nx), p.y / G.h);
  return textureSampleLevel(gas, lin, c / vec2f(f32(G.nx), f32(G.ny)), 0.0).xyz;
}

fn between(r: ptr<function, u32>, lo: f32, hi: f32) -> f32 { return lo + (hi - lo) * uniform01(r); }

/** Take what leaves the hand in this step: where to, which tool and which press. */
@compute @workgroup_size(1)
fn lead() {
  var r = bitcast<u32>(X[0]);
  _ = pcg(&r);
  X[0] = bitcast<f32>(r);
  let turn = (u32(X[TURN]) + 1u) % ROUND;
  X[TURN] = f32(turn);
  X[COUNT] = (X[COUNT] + 1.0) % 65536.0;
  for (var p = 0u; p < PRESSES; p++) {
    X[AIM_AT + 4u * p] = X[AIM_AT + 4u * p + 2u];
    X[AIM_AT + 4u * p + 1u] = X[AIM_AT + 4u * p + 3u];
  }
  if (S.sent != 0u) {
    let at = AIM_AT + 4u * S.spurt;
    let fresh = X[SENT] != f32(S.spurt + 1u);
    for (var i = 0u; i < 2u; i++) {
      X[at + 2u + i] = S.hand[i];
      if (fresh) { X[at + i] = S.hand[i]; }
    }
  }
  X[SENT] = select(0.0, f32(S.spurt + 1u), S.sent != 0u);
  let now = vec4f(S.hand, f32(S.sent), f32(S.spurt));
  for (var i = 0u; i < 4u; i++) { X[RING_AT + 4u * (turn % RING) + i] = now[i]; }
}

struct Drop { p: vec2f, v: vec2f, size: f32, left: f32, rate: f32, kind: f32 }

fn puff(r: ptr<function, u32>) -> Drop {
  if (S.tool == WATER) {
    // Hot wood or coals make steam. Hot gas around the stream boils some of it too.
    let steam = S.steam;
    let turn = between(r, 0.0, 3.1416);
    let edge = S.aim + 0.13 * vec2f(cos(turn), sin(turn));
    let boiled = 0.8 * smoothstep(200.0, 900.0, gas_at(edge).x);
    if (boiled > steam) { return Drop(mix(S.aim, edge, between(r, 0.3, 1.0)), vec2f(between(r, -0.3, 0.3), 0.4), boiled, 1.0, DT / between(r, 0.7, 1.3), BILLOW); }
    if (steam > 0.02) {
      let v = vec2f(between(r, -0.75, 0.45), between(r, 0.15, 1.0)) * (0.35 + 0.65 * steam);
      return Drop(S.aim + 0.030 * vec2f(normal01(r), normal01(r)), v, steam, 1.0, DT / between(r, 0.75, 1.45), BILLOW);
    }
  } else if (S.tool == 0u && S.steam > 0.0) {
    let v = vec2f(-0.04, 0.32) + 0.44 * vec2f(between(r, -0.38, 0.60), between(r, 0.14, 0.77));
    return Drop(S.aim + 0.002 * vec2f(normal01(r), normal01(r)), v, S.steam, 1.0, DT / 0.40, WISP);
  }
  return Drop();
}

/** Where the runoff boils. */
fn hiss(r: ptr<function, u32>) -> Drop {
  let v = vec2f(between(r, -0.16, 0.16), between(r, 0.15, 0.45));
  return Drop(S.hiss.xy + vec2f(0.034, 0.012) * vec2f(normal01(r), normal01(r)), v, S.hiss.z, 1.0, DT / between(r, 0.7, 1.4), BILLOW);
}

/** A loose drop that flies beside the last of the stream. */
fn stray(r: ptr<function, u32>, speed: f32, kind: f32) -> Drop {
  let w = way(S.tool, S.aim, S.half);
  let s = between(r, 0.45, 0.92);
  let d = normalize(S.aim - w.source + w.bow * (4.0 - 8.0 * s));
  let p = along_way(w, S.aim, s) + 0.009 * vec2f(normal01(r), normal01(r));
  return Drop(p, speed * d + 0.1 * speed * vec2f(normal01(r), normal01(r)), between(r, 0.0014, 0.0034), 1.0, DT / between(r, 0.08, 0.22), kind);
}

fn splash(r: ptr<function, u32>) -> Drop {
  if (S.tool == 0u) { return Drop(); }
  let from_left = landing(way(S.tool, S.aim, S.half), S.aim).x;
  let at = S.aim + 0.004 * vec2f(normal01(r), normal01(r));
  let u = uniform01(r);
  // Through open air a stream only sheds a few drops.
  let hits = S.contact > 0.25;
  // A narrow picture keeps the splash in proportion.
  let wide = min(1.0, S.half / 0.4);
  if (S.tool == WATER) {
    if (u > 0.90) { return stray(r, 3.4, BEAD); }
    if (!hits) { return Drop(); }
    let turn = between(r, 0.12, 3.02);
    let out = vec2f(cos(turn) + 0.40 * from_left, sin(turn));
    // A thin crown stands up from the hit and tears into beads. Fine ones fly far, heavy ones fall close.
    if (u < 0.32) { return Drop(at, wide * between(r, 0.7, 1.5) * out, between(r, 0.012, 0.022), 1.0, DT / between(r, 0.10, 0.18), PETAL); }
    let far = (u - 0.32) / 0.58;
    return Drop(at, wide * mix(0.40, 2.8, far * far) * out, mix(0.0088, 0.0026, sqrt(far)) * between(r, 0.7, 1.15), 1.0, DT / between(r, 0.35, 0.90), BEAD);
  }
  if (S.tool == FEED) {
    if (u > 0.90) { return stray(r, 1.5, AMBER); }
    if (!hits || u > 0.72) { return Drop(); }
    // Thick gobs flop outward and a few reach far.
    let turn = between(r, -0.2, 3.3);
    let far = u / 0.72;
    let v = wide * mix(0.20, 1.30, far * far) * vec2f(cos(turn) + 0.45 * from_left, sin(turn));
    return Drop(at, v, mix(0.0078, 0.0026, sqrt(far)), 1.0, DT / between(r, 0.40, 0.95), AMBER);
  }
  // Only fuel gives the torch something to throw.
  if (!hits || S.sparks <= 0.0 || u > 0.24) { return Drop(); }
  let turn = between(r, 0.2, 2.94);
  let v = between(r, 0.5, 2.6) * vec2f(cos(turn) + 0.7 * from_left, sin(turn));
  return Drop(at, v, between(r, 0.00045, 0.0010), 1.0, DT / between(r, 0.12, 0.5), CHIP);
}

fn move_on(old: Drop, r: ptr<function, u32>) -> Drop {
  var d = old;
  let gas = gas_at(d.p);
  // Only the heavy gobs burn in the air. The rest stay whole until they land.
  if (d.kind == AMBER && gas.x > 290.0 && d.size > 0.0054) {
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
    d.v = mix(d.v, vec2f(0.0, 0.10) + 0.35 * gas.yz, 4.0 * DT) - vec2f(0.0, 3.0 * DT);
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
    if (s == turn % (PUFFS / 2u)) { fresh = puff(&r); }
    else if (S.hiss.z > 0.0 && s == PUFFS / 2u + turn % (PUFFS / 2u)) { fresh = hiss(&r); }
  } else if ((s - PUFFS) / PER_STEP == turn % (BEADS / PER_STEP)) {
    if (S.drip.w != 0.0 && (s - PUFFS) % PER_STEP == 0u) {
      fresh = Drop(S.drip.xy, vec2f(0.0), 0.0052, 1.0, 1.0 / S.drip.z, select(AMBER, BEAD, S.drip.w == 1.0));
    } else { fresh = splash(&r); }
  }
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
