// The fireworks as you see them: the light they throw on the hearth, the pieces themselves,
// then sparks, stars and smoke. Each pass runs only while there is something to draw.

struct Lamp { p: vec3f, reach: f32, color: vec3f, soft: f32 }
struct Lamps { count: u32, exposure: f32, pad: vec2f, list: array<Lamp, 8> }
@group(0) @binding(30) var<uniform> L: Lamps;
@group(0) @binding(31) var<storage, read> M: array<Mote>;

/** Where a point in the hearth shows, meters in the picture. */
fn shown(p: vec3f) -> vec2f { return vec2f(p.x, p.y - SLANT * p.z); }
fn clip(p: vec2f) -> vec4f {
  return vec4f(2.0 * p / (V.pitch * vec2f(f32(V.w), f32(V.h))) - vec2f(0.0, 1.0), 0.0, 1.0);
}
fn picture(pos: vec4f) -> vec2f {
  return vec2f(pos.x - 0.5 * f32(V.w), f32(V.h) - pos.y) * V.pitch;
}
fn cells(p: vec2f) -> vec2f { return p / (V.cell * vec2f(f32(V.nx), f32(V.ny))) + vec2f(0.5, 0.0); }

/** The light of the fireworks at a point that faces `n`. Round bodies take some from every side. */
fn lamplight(p: vec3f, n: vec3f, wrap: f32) -> vec3f {
  var sum = vec3f(0.0);
  for (var i = 0u; i < L.count; i++) {
    let l = L.list[i];
    let way = l.p - p;
    let d2 = dot(way, way);
    let edge = max(0.0, 1.0 - d2 / (l.reach * l.reach));
    let facing = max(0.0, (dot(n, way) * inverseSqrt(d2 + 1e-6) + wrap) / (1.0 + wrap));
    sum += l.color * (facing * edge * edge / (d2 + l.soft));
  }
  return sum;
}

// ---- Light on the hearth ----

@fragment
fn lit(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let g = grid_at(pos);
  let s = decode(vec2i(pos.xy), g);
  let y = (f32(V.h) - pos.y) * V.pitch;
  let z = select(max(WALL, (FLOOR - y) / SLANT), WALL + SPAN_Z * s.depth, s.timber > 0.0);
  let p = vec3f((g.x - 0.5 * f32(V.nx)) * V.cell, y + SLANT * z, z);
  // The flames between hide what lies behind them.
  let cover = clamp(textureSampleLevel(flame, lin, g / vec2f(f32(V.nx), f32(V.ny)), 0.0).a, 0.0, 1.0);
  let light = lamplight(p, s.normal, 0.22);
  // Char swallows nearly everything. Lift it a little so a colored burst still finds the grain.
  return vec4f((1.0 - 0.8 * cover) * (s.albedo + vec3f(0.012)) * light, 0.0);
}

// ---- Sparks, stars and smoke ----

struct Trail {
  @builtin(position) pos: vec4f,
  /** Across and along, in units of the radius or of the tail. Depth, and how much of the mote remains. */
  @location(0) q: vec4f,
  @location(1) @interpolate(flat) color: vec4f,
  @location(2) @interpolate(flat) tint: vec4f,
  /** Kind, a number of its own, how far the tail is drawn out, coverage. */
  @location(3) @interpolate(flat) own: vec4f,
  /** Of a spark or star: how bright it burns, seconds of tail, and seconds since it left. */
  @location(4) @interpolate(flat) burn: vec3f,
}

/** A number of its own for the whole life of a mote. The next one in the same place gets another. */
fn name_of(m: Mote, i: u32) -> u32 { return bitcast<u32>(m.life) ^ (i * 0x9e3779b9u); }
fn luck(name: u32, n: u32) -> f32 {
  var s = name + n * 0x7f4a7c15u;
  return uniform01(&s);
}
/** A few burn big. Most are fine. */
fn might(name: u32) -> f32 {
  let u = luck(name, 1u);
  return 0.4 + 2.2 * u * u * u;
}

const LINKS: u32 = 7u;

/** Where it was `t` seconds ago. Drag and weight have an exact path, so a long tail bends as it flew. */
fn earlier(m: Mote, t: f32) -> vec3f {
  let fall = vec3f(0.0, -9.81 * m.weight / max(m.drag, 0.01), 0.0);
  let k = max(m.drag, 0.01);
  return m.p - (fall * t + (m.v - fall) * (exp(k * t) - 1.0) / k);
}

fn gone() -> Trail {
  var out: Trail;
  out.pos = vec4f(2.0, 2.0, 0.0, 1.0);
  return out;
}

@vertex
fn motes_vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) i: u32) -> Trail {
  var m = M[i];
  if (m.kind == 0.0) { return gone(); }
  m.p -= (1.0 - V.alpha) * V.dt * m.v;
  let left = saturate((m.left + (1.0 - V.alpha) * V.dt) / m.life);
  let seed = fract(f32(i) * 0.61803399);
  let name = name_of(m, i);
  let side = 2.0 * f32(vi & 1u) - 1.0;
  var out: Trail;
  out.own = vec4f(m.kind, seed, 0.0, 1.0);
  out.tint = vec4f(m.tint, left);
  if (m.kind == SPARK || m.kind == STAR) {
    let link = vi >> 1u;
    let since = max(0.0, m.since - (1.0 - V.alpha) * V.dt);
    // The stars of a flower are more alike, so it keeps its shape.
    let star = m.kind == STAR;
    let big = select(might(name), 0.45 + 0.75 * might(name), star);
    let t = min(m.tail * mix(select(0.4, 0.65, star), 1.0, luck(name, 2u)), since + 0.004);
    let least = 0.62 * V.pitch;
    // A star burns down as it goes.
    let full = m.size * (0.42 + 0.22 * big) * select(1.0, 0.45 + 0.55 * smoothstep(0.0, 0.5, left), star);
    let radius = max(least, 0.5 * full);
    let share = saturate(0.5 * full / least);
    let along = f32(max(link, 1u) - 1u) / f32(LINKS - 2u);
    let at = shown(earlier(m, along * t));
    let near = shown(earlier(m, max(0.0, along * t - 0.004)));
    let far = shown(earlier(m, along * t + 0.004));
    var ahead = near - far;
    let speed = length(ahead);
    ahead = select(vec2f(0.0, 1.0), ahead / speed, speed > 1e-6);
    let path = length(shown(m.p) - shown(earlier(m, t)));
    let drawn = saturate(path / (4.0 * radius));
    let reach = 2.6;
    // The first link runs ahead of the head and rounds it. The last keeps a slow one round behind.
    var p = at - ahead * (reach * radius * along * (1.0 - drawn));
    if (link == 0u) { p = at + ahead * (reach * radius); }
    let wide = reach * max(least, radius * mix(1.0, 0.5, along * drawn));
    p += vec2f(-ahead.y, ahead.x) * (side * wide);
    out.pos = clip(p);
    out.q = vec4f(side * reach, select(along, -1.0, link == 0u), earlier(m, along * t).z, left);
    out.own = vec4f(m.kind, f32(name >> 8u), drawn, share);
    out.color = vec4f(m.color, 1.0);
    let shiver = 0.8 + 0.45 * noise(vec2u(name >> 8u, 0x2545f491u), 38.0 * since, 9.5);
    out.burn = vec3f(big * shiver, t, since);
    return out;
  }
  // The rest are single squares, so the later links fold onto one corner.
  let corner = min(vi, 3u);
  var q = 2.0 * vec2f(f32(corner & 1u), f32(corner >> 1u)) - 1.0;
  var radius = m.size;
  var axis = vec2f(1.0, 0.0);
  var light = m.color;
  if (m.kind == SMOKE) {
    radius = m.size * (0.7 + 2.3 * sqrt(1.0 - left));
    let turn = 6.28 * seed;
    axis = vec2f(cos(turn), sin(turn));
    let uv = cells(shown(m.p));
    let fire = max(textureSampleLevel(far0, lin, uv, 0.0).r, 0.0);
    light = lamplight(m.p, vec3f(0.0, 0.0, 1.0), 3.0) * 0.032 + V.tint.rgb * (0.30 * fire / (0.05 + fire)) * 0.12 + vec3f(0.0015);
    out.own.w = m.color.r;
    q *= 2.2;
  } else if (m.kind == GLINT) {
    radius = 0.55 * m.size;
    q *= 3.0;
  } else if (m.kind == PAPER) {
    let turn = 40.0 * seed + (8.0 + 14.0 * seed) * (m.life - m.left);
    axis = vec2f(cos(turn), sin(turn));
    radius = 0.5 * m.size;
    let uv = cells(shown(m.p));
    let fire = max(textureSampleLevel(far0, lin, uv, 0.0).r, 0.0);
    light = m.color * (lamplight(m.p, vec3f(0.0, 0.0, 1.0), 2.0) * 0.5 + V.tint.rgb * (1.6 * fire / (0.4 + fire)) + vec3f(0.01));
    out.own.z = cos(1.7 * turn);
  } else {
    q *= 3.2;
    radius *= select(0.55, 0.30 + 0.30 * sqrt(1.0 - left), m.kind == FLASH);
  }
  let r = max(radius, 0.8 * V.pitch);
  var p = shown(m.p) + r * (axis * q.x + vec2f(-axis.y, axis.x) * q.y * select(1.0, 0.25 + 0.75 * abs(out.own.z), m.kind == PAPER));
  out.pos = clip(p);
  out.q = vec4f(q, m.p.z, left);
  out.color = vec4f(light, 1.0);
  return out;
}

/** Whether wood stands in front of a point at depth `z`. */
fn hidden(pos: vec4f, z: f32) -> f32 {
  let at = vec2i(pos.xy);
  if (textureLoad(surf_c, at, 0).y >= 0.0) { return 0.0; }
  let front = WALL + SPAN_Z * textureLoad(surf_a, at, 0).a;
  return smoothstep(0.002, 0.014, front - z);
}

@fragment
fn motes_fs(in: Trail) -> @location(0) vec4f {
  let kind = in.own.x;
  let left = in.q.w;
  let open = 1.0 - hidden(in.pos, in.q.z);
  if (open <= 0.0) { return vec4f(0.0); }
  if (kind == SPARK || kind == STAR) {
    let ahead = max(-in.q.y, 0.0);
    let along = saturate(in.q.y);
    let round = 2.6 * mix(ahead, max(ahead, along), 1.0 - in.own.z);
    let across = in.q.x;
    let core = exp(-1.35 * (across * across + round * round));
    // The head runs hot and short. What it leaves behind glows on in grains that stay where they were shed.
    let behind = along * in.burn.y;
    let shed = in.burn.z - behind;
    let own = vec2u(u32(in.own.y), 0x2545f491u);
    let grit = saturate(0.5 + 0.8 * noise(own, 105.0 * shed, 0.5) + 0.6 * noise(own, 260.0 * shed, 4.5));
    let run = exp(-behind / 0.007);
    let after = (1.0 - along) * (1.0 - along) * (0.12 + 0.88 * grit * grit);
    let glow = in.burn.x * mix(1.0, max(run, select(0.42, 0.62, kind == STAR) * after), in.own.z);
    if (kind == SPARK) {
      // Glowing metal cools from gold to a dull ember. Its head runs white, except on grains too dark to burn that hot.
      let heat = left * (1.0 - 0.5 * along);
      let white = saturate(2.0 * (dot(in.color.rgb, vec3f(1.0)) - 0.35));
      let color = mix(in.tint.rgb, in.color.rgb, smoothstep(0.12, 0.7, heat)) + vec3f(0.12, 0.10, 0.07) * (white * run * heat);
      let light = 5.6 * pow(heat, 1.35) * glow;
      return open * in.own.w * core * vec4f(L.exposure * color * light, 0.2 * heat * glow);
    }
    let fresh = smoothstep(0.0, 0.05, 1.0 - left);
    let burn = smoothstep(0.0, 0.42, left);
    let color = mix(in.color.rgb, in.tint.rgb, smoothstep(0.05, 0.5, along));
    // The burning core is nearly white. Its color lives in the rim and the tail.
    let white = 0.45 * run * burn * exp(-3.0 * across * across);
    let light = (color * (3.4 * burn + 0.8 * left) + vec3f(0.75, 0.70, 0.66) * white) * glow;
    return open * in.own.w * fresh * core * vec4f(L.exposure * light, min(0.5, 0.35 * burn * glow));
  }
  let r2 = dot(in.q.xy, in.q.xy);
  if (kind == SMOKE) {
    if (r2 > 4.84) { return vec4f(0.0); }
    let at = in.q.xy * 0.8 + vec2f(37.0 * in.own.y, 91.0 * in.own.y);
    let fold = noise(TRAIL, at.x + 0.6 * (1.0 - left), at.y) + 0.5 * noise(TRAIL, 2.2 * at.x, 2.2 * at.y - 1.4 * (1.0 - left));
    let dense = max(0.0, exp(-0.85 * r2) * (0.62 + 0.7 * fold)) * smoothstep(4.84, 3.0, r2);
    let there = smoothstep(0.0, 0.08, 1.0 - left) * left * left;
    let cover = 0.40 * in.own.w * dense * there * open;
    return cover * vec4f(in.color.rgb, 1.0);
  }
  if (kind == PAPER) {
    let shade = 0.55 + 0.45 * in.own.z;
    return open * smoothstep(0.0, 0.25, left) * vec4f(in.color.rgb * shade, 0.92);
  }
  if (kind == GLINT) {
    // It drifts out as a dull ember and snaps alight once, just before it goes. Its grains fly off then.
    let snap = smoothstep(0.16, 0.12, left) * smoothstep(0.0, 0.11, left);
    let ember = vec3f(0.5, 0.12, 0.015) * (0.35 * exp(-2.6 * r2));
    return open * vec4f(L.exposure * (ember + in.color.rgb * (snap * snap * 5.5 * exp(-2.2 * r2))), 0.0);
  }
  if (kind == COMET) {
    // Burning grain, never quite round. A small heart, and a thin glow that the lens spreads further.
    let lean = in.q.xy * (1.0 + 0.5 * noise(TRAIL, 1.1 * in.q.x + 57.0 * in.own.y, 1.1 * in.q.y + 19.0 * in.own.y));
    let round = dot(lean, lean);
    let heart = exp(-7.0 * round);
    let glow = 0.16 * exp(-2.2 * round) + 0.045 * exp(-0.55 * r2) * smoothstep(10.2, 5.0, r2);
    return open * vec4f(L.exposure * (in.color.rgb * 5.0 * heart + in.tint.rgb * glow), 0.3 * heart);
  }
  // A flash tears open: a small white heart in a ragged cloud of hot gas, longer in some directions than in others.
  let way = in.q.xy / sqrt(r2 + 0.02);
  let torn = 1.0 + 0.40 * noise(TRAIL, 2.1 * way.x + 57.0 * in.own.y, 2.1 * way.y + 31.0) + 0.28 * noise(TRAIL, 6.5 * way.x + 11.0, 6.5 * way.y + 91.0 * in.own.y);
  let r = r2 / (torn * torn);
  let folds = 0.65 + 0.6 * noise(TRAIL, 1.5 * in.q.x + 23.0 * in.own.y, 1.5 * in.q.y + 2.0 * left);
  let bright = max(in.color.r, max(in.color.g, in.color.b));
  let heart = exp(-4.2 * r);
  let gas = (max(0.0, folds) * exp(-1.35 * r) + 0.10 * exp(-0.55 * r2)) * smoothstep(10.2, 5.0, r2);
  return open * left * vec4f(L.exposure * (in.color.rgb * gas * 1.5 + mix(in.color.rgb, vec3f(bright), 0.6) * heart * 4.5), 0.5 * heart);
}

// ---- Grains ----

// Fine grit that sparks and stars shed on their way, and the last burst of a glint. It needs no
// places of its own: each grain follows from the flight of its mote. A finer picture draws more.

struct Grain {
  @builtin(position) pos: vec4f,
  @location(0) q: vec3f,
  @location(1) @interpolate(flat) light: vec3f,
}

fn around(name: u32) -> vec3f {
  let y = 2.0 * luck(name, 11u) - 1.0;
  let turn = 6.2831853 * luck(name, 12u);
  let c = sqrt(1.0 - y * y);
  return vec3f(c * cos(turn), y, c * sin(turn));
}

@vertex
fn grains_vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) i: u32) -> Grain {
  var out: Grain;
  out.pos = vec4f(2.0, 2.0, 0.0, 1.0);
  var m = M[i];
  if (m.kind != SPARK && m.kind != STAR && m.kind != GLINT) { return out; }
  let late = (1.0 - V.alpha) * V.dt;
  m.p -= late * m.v;
  let left = (m.left + late) / m.life;
  let name = name_of(m, i);
  let lane = vi / 3u;
  var grain = name + 977u * lane;
  // Where it starts, how fast and how long ago, how the air holds it, and how long it glows.
  var p = m.p;
  var v = vec3f(0.0);
  var old = 0.0;
  var lasts = 0.0;
  var drag = 7.0;
  var light = m.color;
  if (m.kind == GLINT) {
    old = (0.13 - left) * m.life;
    lasts = mix(0.04, 0.18, luck(grain, 3u));
    v = around(grain) * mix(0.1, 0.9, luck(grain, 4u));
    drag = 14.0;
    light *= 3.0;
  } else {
    let since = max(0.0, m.since - late);
    // Each lane sheds one grain after another, the next once the last has burned out.
    lasts = select(0.32, 0.15, m.kind == SPARK) * mix(0.6, 1.4, luck(name, 20u + lane));
    let turn = since / lasts + luck(name, 40u + lane);
    grain += 131071u * u32(turn);
    old = fract(turn) * lasts;
    if (old >= since) { return out; }
    let k = max(m.drag, 0.01);
    let fall = vec3f(0.0, -9.81 * m.weight / k, 0.0);
    // It keeps some of the speed it left with and drifts off to a side.
    let went = fall + (m.v - fall) * exp(k * old);
    p = earlier(m, old);
    v = 0.45 * luck(grain, 5u) * went + 0.09 * around(grain);
    // Whatever its color, the last of it is an ember.
    light = mix(m.color, mix(m.tint, vec3f(0.8, 0.25, 0.04), 0.6), old / lasts) * (3.0 * saturate(2.0 * left));
  }
  if (old < 0.0 || old >= lasts) { return out; }
  let slowed = exp(-drag * old);
  p += v * ((1.0 - slowed) / drag) - vec3f(0.0, 0.4 * old * old, 0.0);
  v = v * slowed - vec3f(0.0, 0.8 * old, 0.0);
  let u = luck(grain, 1u);
  let faded = 1.0 - old / lasts;
  light *= (0.12 + 2.4 * u * u * u) * faded * faded * (0.6 + 0.8 * luck(grain, 6u + u32(old * 40.0)));
  // As long as it moves while a shutter is open.
  let way = shown(v) * 0.009;
  let travel = length(way);
  let ahead = select(vec2f(1.0, 0.0), way / travel, travel > 1e-6);
  let size = 0.0007;
  let radius = max(size, 0.6 * V.pitch);
  let long = radius + 0.5 * travel;
  let corner = vi % 3u;
  // One triangle around the whole of it.
  let q = 2.3 * select(select(vec2f(-1.7320508, -1.0), vec2f(1.7320508, -1.0), corner == 1u), vec2f(0.0, 2.0), corner == 2u);
  out.pos = clip(shown(p) + ahead * (long * q.x) + vec2f(-ahead.y, ahead.x) * (radius * q.y));
  out.q = vec3f(q, p.z);
  out.light = L.exposure * light * (0.35 + 0.65 * size / radius) * sqrt(radius / long);
  return out;
}

@fragment
fn grains_fs(in: Grain) -> @location(0) vec4f {
  let open = 1.0 - hidden(in.pos, in.q.z);
  return vec4f(open * exp(-1.35 * dot(in.q.xy, in.q.xy)) * in.light, 0.0);
}
