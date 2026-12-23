// Glowing char and loose ash thrown by the wood and the embers.
// One workgroup holds every slot, one particle per invocation. `X` holds the
// particles, `F` the front view they fly through.

@group(0) @binding(3) var<storage, read_write> X: array<f32>;
@group(0) @binding(4) var gas: texture_2d<f32>;
@group(0) @binding(5) var lin: sampler;

const MOST: u32 = 256u;
const SLOT: u32 = 48u;
const HEAD: u32 = 16u;
const MARKS: u32 = 7u;
const ASH_SLOTS: u32 = 8u;
/** Lone sparks, and groups of sparks from one spot, per second at full sparks and unit flow. */
const SINGLES: f32 = 18.0;
const GROUPS: f32 = 18.0;
/** A group holds two sparks and on average this many more. Each waiting one leaves at a step with this chance. */
const GROUP_EXTRA: f32 = 2.5;
const GROUP_RELEASE: f32 = 0.3;
const GROUP_SPREAD: f32 = 0.015;
const KNOCK_SPREAD: f32 = 0.01;
const POP_RATE: f32 = 0.0675;
const POP_SPARKS: vec2f = vec2f(4.0, 12.0);
const THROW: vec2f = vec2f(0.5, 2.0);
const POP_THROW: vec2f = vec2f(1.5, 4.0);
const SCATTER: f32 = 0.6;
const FROM_EMBERS: f32 = 0.5;
const SIZE: f32 = 0.5e-3;
const SIZE_SPREAD: f32 = 0.6;
const SIZES: vec2f = vec2f(0.12e-3, 2.0e-3);
const POP_SIZE: f32 = 1.6;
/** The share of a pop's sparks that are heavy chips flying out over the hearth, and how they leave. */
const CHIPS: f32 = 0.3;
const CHIP_THROW: vec2f = vec2f(1.2, 2.6);
const CHIP_SIZE: f32 = 3.0;
/** Where chips land in the picture, from near the bottom edge up to the foot of the bed. */
const LANDING: vec2f = vec2f(0.012, 0.085);
/** What a hop keeps of the speed along the stone and off it, and the speed too slow to hop again. */
const HOP: vec2f = vec2f(0.55, 0.4);
const LIE: f32 = 0.12;
/** A chip lying still in sight fades to a duller red than one in flight, kelvin. */
const CHIP_DARK: f32 = 860.0;
const DENSITY: f32 = 300.0;
const HEAT_CAPACITY: f32 = 1400.0;
const EMISSIVITY: f32 = 0.9;
const STEFAN: f32 = 5.67e-8;
const GRAVITY: f32 = 9.81;
const AIR_VISCOSITY: f32 = 1.85e-5;
const AIR_DENSITY: f32 = 1.16;
const AIR_CONDUCTIVITY: f32 = 0.026;
const BIRTH_TEMP: vec2f = vec2f(1300.0, 1500.0);
const BURN_TIME: f32 = 2.0;
const BURN_SPREAD: f32 = 1.5;
const BURNT: f32 = 2000.0;
const DARK: f32 = 1000.0;
const SPIN: vec2f = vec2f(3.0, 15.0);
const FLICKER: vec2f = vec2f(0.3, 0.8);
const TURBULENCE: f32 = 0.3;
const EDDY: f32 = 0.05;
const PARTS: u32 = 2u;
/** How hard the air pushes a tumbling flake sideways, per second, for each m/s of its speed. */
const FLUTTER: f32 = 9.0;
const TAU_S: f32 = 6.2831853;

// The header: the generator; the sparks a group still holds, and where; then x, y and
// a count for each burst the wood threw, which fire.ts writes and this pass clears.
const GROUP_AT: u32 = 1u;
const KNOCK_AT: u32 = 4u;
const KNOCKS: u32 = 4u;
/** A pop and the knocks. */
const THROWS: u32 = KNOCKS + 1u;

// Totals and running sums written by `totals` in fire.wgsl.
const FLOW_AT: u32 = 0u;
const TOTAL_SHARE_AT: u32 = 1u;
const TOTAL_EMBERS_AT: u32 = 2u;

/** The word that holds where a chip lands, in the padding after the trail. Zero for the rest. */
const LAND: u32 = 45u;

fn sx(s: u32, f: u32) -> u32 { return HEAD + s * SLOT + f; }

fn gas_at(p: vec2f) -> vec3f {
  // Heat, and the gas's own flow with the draft, at a point in meters.
  let c = vec2f(p.x / G.h + 0.5 * f32(G.nx), p.y / G.h);
  return textureSampleLevel(gas, lin, c / vec2f(f32(G.nx), f32(G.ny)), 0.0).xyz;
}

// How much the coals glow at a point in cells.
fn embers_at(c: vec2f) -> f32 {
  let g = clamp(c - 0.5, vec2f(0.0), vec2f(f32(G.nx), f32(G.ny)) - 1.001);
  let i = vec2u(g);
  let f = g - vec2f(i);
  let k = G.emb + i.y * G.nx + i.x;
  return mix(mix(F[k], F[k + 1u], f.x), mix(F[k + G.nx], F[k + G.nx + 1u], f.x), f.y);
}

fn exchange(size: f32, temp: f32, gas: f32, slip: f32) -> vec2f {
  let film = 0.5 * (temp + gas) / AMBIENT;
  let viscosity = AIR_VISCOSITY * pow(film, 0.7);
  let density = AIR_DENSITY * AMBIENT / gas;
  let reynolds = density * slip * size / viscosity;
  let nusselt = 2.0 + 0.53 * sqrt(reynolds);
  return vec2f(nusselt * AIR_CONDUCTIVITY * pow(film, 0.8) / size, reynolds);
}

fn radiation(temp: f32) -> f32 {
  return EMISSIVITY * STEFAN * (temp * temp * temp * temp - AMBIENT * AMBIENT * AMBIENT * AMBIENT);
}

fn uniform_in(r: ptr<function, u32>, lo: f32, hi: f32) -> f32 {
  return lo + (hi - lo) * uniform01(r);
}

// A point in a cell picked by the weight of `field` there: a column from the running
// sums, then a row within it.
fn pick(r: ptr<function, u32>, embers: bool) -> vec2f {
  let nx = G.nx;
  let cdf = G.colsum + 2u * nx;
  let o = select(0u, 1u, embers);
  let total = F[G.scalars + select(TOTAL_SHARE_AT, TOTAL_EMBERS_AT, embers)];
  let want = uniform01(r) * total;
  var lo = 0u;
  var hi = nx - 1u;
  while (lo < hi) {
    let mid = (lo + hi) / 2u;
    if (F[cdf + 2u * mid + o] < want) { lo = mid + 1u; } else { hi = mid; }
  }
  let i = lo;
  var left = want;
  if (i > 0u) { left -= F[cdf + 2u * (i - 1u) + o]; }
  var row = 0u;
  for (var j = 0u; j < G.ny; j++) {
    var w: f32;
    if (embers) { w = F[G.emb + j * nx + i]; } else { w = textureLoad(gas, vec2u(i, j), 0).w; }
    if (w > 0.0) {
      row = j;
      left -= w;
      if (left <= 0.0) { break; }
    }
  }
  let half = 0.5 * G.h;
  return vec2f(
    (f32(i) + 0.5 - 0.5 * f32(nx)) * G.h + uniform_in(r, -half, half),
    (f32(row) + 0.5) * G.h + uniform_in(r, -half, half),
  );
}

fn throw_spark(s: u32, at: vec2f, speed: f32, scale: f32, seed: u32) {
  var r = seed;
  let size = clamp(scale * SIZE * exp(SIZE_SPREAD * normal01(&r)), SIZES.x, SIZES.y);
  let aim = SCATTER * normal01(&r);
  let gas = gas_at(at);
  let temp = uniform_in(&r, BIRTH_TEMP.x, BIRTH_TEMP.y);
  let mm = 1e3 * size;
  let burn_time = BURN_TIME * mm * mm * pow(BURN_SPREAD, uniform_in(&r, -1.0, 1.0));
  let convection = exchange(size, temp, AMBIENT, 0.0).x;
  let burn_heat = convection * (temp - AMBIENT) + radiation(temp);
  let angle = uniform_in(&r, 0.0, TAU_S);
  X[sx(s, 2u)] = gas.y + speed * sin(aim);
  X[sx(s, 3u)] = gas.z + speed * cos(aim);
  X[sx(s, 4u)] = size;
  X[sx(s, 7u)] = burn_time;
  X[sx(s, 8u)] = burn_heat;
  X[sx(s, 9u)] = TAU_S * uniform_in(&r, SPIN.x, SPIN.y);
  X[sx(s, 11u)] = uniform_in(&r, FLICKER.x, FLICKER.y);
  X[sx(s, 14u)] = 1.0;
  launch(s, at, temp, angle, pcg(&r));
}

// The trail carries remaining life in place of temperature for ash.
// Slot 8 holds the height it settles back to in place of combustion heat.
fn throw_ash(s: u32, seed: u32) {
  var r = seed;
  let at = lift.xy + 0.012 * vec2f(normal01(&r), normal01(&r));
  let gas = gas_at(at);
  X[sx(s, 2u)] = gas.y + lift.z + uniform_in(&r, -0.55, 0.55);
  X[sx(s, 3u)] = max(gas.z, 0.0) + uniform_in(&r, 1.7, 3.2);
  X[sx(s, 4u)] = uniform_in(&r, 2.4e-3, 4.1e-3);
  X[sx(s, 7u)] = uniform_in(&r, 0.46, 0.82);
  X[sx(s, 8u)] = at.y;
  X[sx(s, 9u)] = TAU_S * uniform_in(&r, 0.85, 2.1);
  X[sx(s, 11u)] = 0.72;
  X[sx(s, 14u)] = 2.0;
  launch(s, at, 1.0, uniform_in(&r, 0.0, TAU_S), pcg(&r));
}

fn launch(s: u32, at: vec2f, temp: f32, angle: f32, seed: u32) {
  X[sx(s, 0u)] = at.x;
  X[sx(s, 1u)] = at.y;
  X[sx(s, 5u)] = temp;
  X[sx(s, 6u)] = 1.0;
  X[sx(s, 10u)] = angle;
  X[sx(s, 12u)] = 0.0;
  X[sx(s, 13u)] = 0.0;
  X[sx(s, LAND)] = 0.0;
  X[sx(s, 15u)] = bitcast<f32>(seed);
  for (var m = 0u; m < MARKS; m++) {
    X[sx(s, 16u + 4u * m)] = at.x;
    X[sx(s, 17u + 4u * m)] = at.y;
    X[sx(s, 18u + 4u * m)] = temp;
    X[sx(s, 19u + 4u * m)] = angle;
  }
}

// One step through the flow. A spark burns and cools, ash settles or disperses.
fn fly(s: u32) -> bool {
  let dt = DT / f32(PARTS);
  let ash = X[sx(s, 14u)] == 2.0;
  var r = bitcast<u32>(X[sx(s, 15u)]);
  var at = vec2f(X[sx(s, 0u)], X[sx(s, 1u)]);
  var vel = vec2f(X[sx(s, 2u)], X[sx(s, 3u)]);
  let size = X[sx(s, 4u)];
  var temp = X[sx(s, 5u)];
  var remaining = X[sx(s, 6u)];
  let lifetime = X[sx(s, 7u)];
  let spin = X[sx(s, 9u)];
  var land = X[sx(s, LAND)];
  var angle = X[sx(s, 10u)];
  var eddy = vec2f(X[sx(s, 12u)], X[sx(s, 13u)]);
  var alive = true;
  for (var part = 0u; part < PARTS; part++) {
    // A chip flies out toward you, through the room's still air in front of the fire.
    let g = select(gas_at(at), vec3f(0.0), land > 0.0);
    let heat = g.x;
    let air_temp = AMBIENT + heat;
    var gas = g.yz;
    let spread = TURBULENCE * length(gas);
    let keep = exp(-dt * spread / EDDY);
    let kick = spread * sqrt(1.0 - keep * keep);
    eddy = eddy * keep + kick * vec2f(normal01(&r), normal01(&r));
    gas += eddy;
    let slip = length(gas - vel);
    var relax: f32;
    if (ash) {
      // A thin skin catches up to the air quickly and rolls faster in a gust.
      relax = 0.075 / (1.0 + 0.55 * slip);
      remaining -= dt / lifetime;
    } else {
      let ex = exchange(size, temp, air_temp, slip);
      let viscosity = AIR_VISCOSITY * pow(air_temp / AMBIENT, 0.7);
      let drag = 1.0 + 0.15 * pow(ex.y, 0.687);
      relax = DENSITY * size * size / (18.0 * viscosity * drag);
      let oxygen = clamp(1.0 - heat / BURNT, 0.0, 1.0);
      let burn_heat = X[sx(s, 8u)];
      let burning = burn_heat * remaining * oxygen;
      let capacity = DENSITY * HEAT_CAPACITY * size / (6.0 * dt);
      let t = temp;
      let glow = EMISSIVITY * STEFAN * t * t * t;
      temp = (capacity * t + burning + ex.x * air_temp + 3.0 * glow * t
        + EMISSIVITY * STEFAN * AMBIENT * AMBIENT * AMBIENT * AMBIENT) / (capacity + ex.x + 4.0 * glow);
      remaining = max(remaining - dt * oxygen / lifetime, 0.0);
    }
    let goal = vec2f(gas.x, gas.y - GRAVITY * relax);
    let k2 = exp(-dt / relax);
    let carried = relax * (1.0 - k2);
    at += goal * dt + (vel - goal) * carried;
    vel = goal + (vel - goal) * k2;
    // A flake tumbles, and the air pushes it sideways one way and then the other as it
    // turns: it flutters and its path curves. Larger flakes flutter more.
    let speed = length(vel);
    if (speed > 1e-3 && land == 0.0) {
      let side = vec2f(-vel.y, vel.x) / speed;
      vel += side * FLUTTER * speed * sin(2.0 * angle) * min(size / SIZE, 2.0) * dt;
    }

    let ci = at.x / G.h + 0.5 * f32(G.nx);
    let cj = at.y / G.h;
    let inside = ci >= 0.0 && ci < f32(G.nx) && cj >= 0.0 && cj < f32(G.ny);
    let open = inside && F[G.light + u32(cj) * G.nx + u32(ci)] >= 0.0;
    if (land > 0.0 && at.y <= land && vel.y <= 0.0) {
      if (open) {
        // Wood lies here. Fall on, to the stone in front of it.
        land = at.y - G.h;
      } else {
        at.y = land;
        vel = select(vec2f(HOP.x * vel.x, -HOP.y * vel.y), vec2f(0.0), HOP.y * -vel.y < LIE);
      }
    }

    let rate = select(spin, spin * (0.65 + 0.5 * slip), ash) * select(1.0, 0.0, land > 0.0 && at.y == land);
    angle += rate * dt;
    for (var m = 0u; m + 1u < MARKS; m++) {
      for (var f = 0u; f < 4u; f++) {
        X[sx(s, 16u + 4u * m + f)] = X[sx(s, 20u + 4u * m + f)];
      }
    }
    let last = 16u + 4u * (MARKS - 1u);
    X[sx(s, last)] = at.x;
    X[sx(s, last + 1u)] = at.y;
    X[sx(s, last + 2u)] = select(temp, remaining, ash);
    X[sx(s, last + 3u)] = angle;

    if (!inside) { alive = false; break; }
    if (ash) {
      if (remaining <= 0.0 || at.y <= X[sx(s, 8u)]) { alive = false; break; }
    } else if (land > 0.0) {
      if (!(temp >= CHIP_DARK)) { alive = false; break; }
    } else if (!(temp >= DARK) || !open) { alive = false; break; }
  }
  X[sx(s, 0u)] = at.x;
  X[sx(s, 1u)] = at.y;
  X[sx(s, 2u)] = vel.x;
  X[sx(s, 3u)] = vel.y;
  X[sx(s, 5u)] = temp;
  X[sx(s, 6u)] = remaining;
  X[sx(s, 10u)] = angle;
  X[sx(s, 12u)] = eddy.x;
  X[sx(s, 13u)] = eddy.y;
  X[sx(s, 15u)] = bitcast<f32>(r);
  X[sx(s, LAND)] = land;
  return alive;
}

fn poisson(r: ptr<function, u32>, mean: f32) -> u32 {
  let floor_p = exp(-mean);
  var count = 0u;
  var p = uniform01(r);
  while (p > floor_p && count < MOST) {
    count++;
    p *= uniform01(r);
  }
  return count;
}

var<workgroup> singles: u32;
var<workgroup> grouped: u32;
var<workgroup> group_at: vec2f;
var<workgroup> ends: array<u32, THROWS>;
var<workgroup> spots: array<vec2f, THROWS>;
// Origin, sideways push and count. Only the strongest warm knock lifts ash.
var<workgroup> lift: vec4f;
var<workgroup> base: u32;
var<workgroup> free_scan: array<u32, MOST>;

// Three splashes per tick. The ring takes longer to turn than the longest
// wisp lives. The last 32 slots carry the incoming strokes (see composite).
const DROPS: u32 = 128u;
const SPLASHES: u32 = 96u;
const DROP_AT: u32 = HEAD + MOST * SLOT;
const MIST: u32 = 4u;
var<workgroup> batch: u32;

// Keep the incoming arc attached to the pick as the hand moves. On release
// the last drops finish their flight. A negative kind marks this tail so a
// second tap with the same tool starts a fresh arc.
fn incoming(k: u32, s: u32, kind: f32) {
  var age = X[k + 4u] + 1.0;
  if (S.tool == 0u) {
    X[k + 7u] = select(-abs(kind), 0.0, age >= 8.0);
  } else {
    let start = kind != f32(S.tool);
    // Fill the arc even on a tap. Stagger the two central strands by
    // half a tick so a gap never opens across both at once.
    if (start || age >= 8.0) {
      var r = base ^ ((s + SPLASHES + 1u) * 0x85ebca6bu);
      age = select(0.0, f32(s % 8u), start) + uniform_in(&r, 0.01, 0.49) + 0.5 * f32((s / 8u) % 2u);
      X[k + 5u] = uniform_in(&r, -1.0, 1.0);
      X[k + 6u] = uniform01(&r);
    }
    X[k] = S.aim.x;
    X[k + 1u] = S.aim.y;
    X[k + 7u] = f32(S.tool);
  }
  X[k + 4u] = age;
}

fn spray(s: u32) {
  let k = DROP_AT + 8u * s;
  let slot = X[k + 7u];
  let drying = S.tool == 0u && S.steam > 0.0 && s < SPLASHES && s % 3u == 0u;
  if (S.tool == 0u && !drying && slot == 0.0) { return; }
  if (s >= SPLASHES) {
    incoming(k, s - SPLASHES, slot);
    return;
  }
  var kind = u32(slot);
  var p: vec2f;
  var v: vec2f;
  var left: f32;
  if ((drying || S.tool != 0u) && s / 3u == batch) {
    var r = base ^ ((s + 1u) * 0x85ebca6bu);
    kind = S.tool;
    p = S.aim + 0.002 * vec2f(normal01(&r), normal01(&r));
    v = vec2f(uniform_in(&r, -0.38, 0.60), uniform_in(&r, 0.14, 0.77));
    var size = uniform_in(&r, 0.00045, 0.0010);
    var life = uniform_in(&r, 0.10, 0.28);
    if (drying || (kind == WATER && s % 3u == 0u)) {
      // The bank cools faster than its glow. Require both at the pick.
      var steam = S.steam;
      if (steam < 0.0) {
        let c = S.aim / G.h + vec2f(0.5 * f32(G.nx), 0.0);
        steam = -steam * smoothstep(0.0, 0.007, embers_at(c));
      }
      if (steam <= 0.0) { X[k + 7u] = 0.0; return; }
      kind = MIST;
      size = steam;
      life = 0.40;
      v = vec2f(-0.04, 0.32) + 0.44 * v;
    } else if (kind == WATER) {
      // Fine spray kicks up higher. Heavy beads fall close to the hit.
      v *= 1.8 - 1000.0 * size;
      life *= 0.75;
    } else if (kind == TORCH) {
      v *= 0.7;
      life *= 0.42;
    } else if (kind == FEED) {
      v *= 0.65;
    }
    X[k + 4u] = size;
    X[k + 6u] = DT / life;
    left = 1.0;
  } else {
    if (kind == 0u) { return; }
    p = vec2f(X[k], X[k + 1u]);
    v = vec2f(X[k + 2u], X[k + 3u]);
    left = X[k + 5u] - X[k + 6u];
    if (left <= 0.0 || p.y < 0.0) { X[k + 7u] = 0.0; return; }
  }
  let gas = gas_at(p);
  if (kind == FEED && gas.x > 290.0) {
    kind = TORCH;
    // A fresh drop catches with a wider glow in hotter gas.
    X[k + 4u] += 0.0015 * left * smoothstep(290.0, 760.0, gas.x);
    X[k + 6u] *= 2.0;
  }
  if (kind == MIST) {
    v = mix(v, vec2f(0.0, 0.42) + 0.56 * gas.yz, 6.0 * DT);
  } else if (kind == TORCH) {
    v = mix(v, vec2f(0.0, 0.34) + 0.35 * gas.yz, 6.0 * DT);
  } else {
    let gravity = select(5.8, GRAVITY, kind == WATER);
    v += DT * (0.8 * (gas.yz - v) - vec2f(0.0, gravity));
  }
  p += DT * v;
  X[k] = p.x;
  X[k + 1u] = p.y;
  X[k + 2u] = v.x;
  X[k + 3u] = v.y;
  X[k + 5u] = left;
  X[k + 7u] = f32(kind);
}

@compute @workgroup_size(256)
fn sparks(@builtin(local_invocation_id) lid: vec3u) {
  let s = lid.x;
  if (s == 0u) {
    var r = bitcast<u32>(X[0]);
    let amount = clamp(S.sparks, 0.0, 1.0);
    let flow = F[G.scalars + FLOW_AT];
    let lit = amount > 0.0 && flow > 0.0 && F[G.scalars + TOTAL_SHARE_AT] > 0.0;
    singles = 0u;
    grouped = 0u;
    group_at = vec2f(X[GROUP_AT + 1u], X[GROUP_AT + 2u]);
    var held = select(0u, u32(X[GROUP_AT]), lit);
    var count = 0u;
    var shed = false;
    if (lit) {
      let rate = amount * amount * flow * DT;
      singles = poisson(&r, SINGLES * rate);
      // Most sparks leave in small groups from one spot, a few at a time over a moment.
      // A new group takes over the last one's few stragglers.
      if (uniform01(&r) < GROUPS * rate) {
        held += 1u + poisson(&r, GROUP_EXTRA);
        shed = uniform01(&r) < FROM_EMBERS && F[G.scalars + TOTAL_EMBERS_AT] > 0.0;
        group_at = pick(&r, shed);
        grouped = 1u;
      }
      let waiting = held;
      for (var i = 0u; i < waiting; i++) {
        if (uniform01(&r) < GROUP_RELEASE) { grouped++; held--; }
      }
      if (uniform01(&r) < POP_RATE * amount * flow * DT) {
        spots[0] = pick(&r, false);
        count = u32(uniform_in(&r, POP_SPARKS.x, POP_SPARKS.y + 1.0));
      }
    }
    X[GROUP_AT] = f32(held);
    X[GROUP_AT + 1u] = group_at.x;
    X[GROUP_AT + 2u] = group_at.y;
    ends[0] = count;
    for (var k = 0u; k < KNOCKS; k++) {
      let at = KNOCK_AT + 3u * k;
      let spot = vec2f(X[at], X[at + 1u]);
      // The wood can shelter either the strike or the air just above it.
      if (X[at + 2u] > 0.0 && amount > 0.0 &&
          (gas_at(spot).x > 80.0 || gas_at(spot + vec2f(0.0, 0.04)).x > 80.0)) {
        count += u32(X[at + 2u]);
        spots[k + 1u] = spot;
        if (lift.w == 0.0) { lift = vec4f(spot, 0.0, ceil(0.25 * X[at + 2u])); }
      }
      ends[k + 1u] = count;
      X[at + 2u] = 0.0;
    }
    base = pcg(&r);
    X[0] = bitcast<f32>(r);
    if (S.tool != 0u || S.steam > 0.0) {
      // The spark trail ends at word 43. Keep the drop cursor in its padding.
      batch = u32(X[sx(0u, 44u)]);
      X[sx(0u, 44u)] = f32((batch + 1u) % (SPLASHES / 3u));
    }
    // Sample by distance swept across exposed embers, using a separate draw.
    let stroke = S.stroke.zw;
    var stir = base;
    if (lift.w == 0.0 && amount > 0.0 && uniform01(&stir) < 8.0 * length(stroke)) {
      let p = S.stroke.xy + 0.5 * stroke;
      let c = p / G.h + vec2f(0.5 * f32(G.nx), 0.0);
      if (embers_at(c) > 0.0) { lift = vec4f(p, clamp(stroke.x * 18.0, -0.7, 0.7), 1.0); }
    }
    // A group of sparks leaving the bed can take a flake of ash with it.
    if (shed && lift.w == 0.0 && uniform01(&stir) < 0.5) { lift = vec4f(group_at, 0.0, 1.0); }
  }
  // Ash borrows the last few slots. Sparks can always reclaim them, so
  // their scan and their random sequence stay the same even at capacity.
  let kind = X[sx(s, 14u)];
  let free = kind != 1.0;
  free_scan[s] = select(0u, 1u, free);
  workgroupBarrier();
  for (var off = 1u; off < MOST; off <<= 1u) {
    var add = 0u;
    if (s >= off) { add = free_scan[s - off]; }
    workgroupBarrier();
    free_scan[s] += add;
    workgroupBarrier();
  }
  let n = free_scan[s] - select(0u, 1u, free);
  let lone = workgroupUniformLoad(&singles);
  let group = lone + workgroupUniformLoad(&grouped);
  if (free && n < group + ends[THROWS - 1u]) {
    var r = base ^ (n * 0x9E3779B9u + 0x7F4A7C15u);
    _ = pcg(&r);
    if (n < lone) {
      let at = pick(&r, uniform01(&r) < FROM_EMBERS && F[G.scalars + TOTAL_EMBERS_AT] > 0.0);
      throw_spark(s, at, uniform_in(&r, THROW.x, THROW.y), 1.0, pcg(&r));
    } else if (n < group) {
      let at = group_at + GROUP_SPREAD * vec2f(normal01(&r), normal01(&r));
      throw_spark(s, at, uniform_in(&r, THROW.x, THROW.y), 1.0, pcg(&r));
    } else {
      var k = 0u;
      while (n - group >= ends[k]) { k++; }
      let at = spots[k] + KNOCK_SPREAD * vec2f(normal01(&r), normal01(&r));
      if (uniform01(&r) < CHIPS) {
        throw_spark(s, at, uniform_in(&r, CHIP_THROW.x, CHIP_THROW.y), CHIP_SIZE, pcg(&r));
        X[sx(s, LAND)] = uniform_in(&r, LANDING.x, LANDING.y);
      } else {
        throw_spark(s, at, uniform_in(&r, POP_THROW.x, POP_THROW.y), POP_SIZE, pcg(&r));
      }
    }
  } else if (kind == 0.0 && s >= MOST - ASH_SLOTS && (s + base) % ASH_SLOTS < u32(lift.w)) {
    throw_ash(s, base ^ (s * 0x9E3779B9u));
  }
  if (X[sx(s, 14u)] > 0.5) {
    if (!fly(s)) { X[sx(s, 14u)] = 0.0; }
  }
  if (s < DROPS) { spray(s); }
}
