// The tools as you see them: a stream on its way to the wood, and what it throws there.
// Drawn over the fire only while a tool works or its spray is still in the air.

@group(0) @binding(1) var<storage, read> SOOT: array<vec4f>;
@group(0) @binding(5) var far0: texture_2d<f32>;
@group(0) @binding(8) var lin: sampler;
@group(0) @binding(15) var<storage, read> X: array<f32>;

/** Each tool keeps a ribbon of its own, so one can finish its flight after the hand takes the next. */
const LINKS: u32 = 40u;
/** The first links of the torch are its pipe. */
const PIPE: u32 = 10u;
const HAZY: vec2u = vec2u(0x9e3779b9u, 0x7f4a7c15u);

struct Piece {
  @builtin(position) pos: vec4f,
  /** Across and along a ribbon, or a drop's own two axes, in units of its soft radius. */
  @location(0) q: vec2f,
  /** The light that reaches it, how far along its flight a stream is, how much of it is there, and its age. */
  @location(1) state: vec4f,
  @location(2) @interpolate(flat) kind: vec2f,
}

fn on_screen(p: vec2f) -> vec4f {
  return vec4f(2.0 * p / (V.pitch * vec2f(f32(V.w), f32(V.h))) - vec2f(0.0, 1.0), 0.0, 1.0);
}

fn nowhere() -> Piece {
  var out: Piece;
  out.pos = vec4f(2.0, 2.0, 0.0, 1.0);
  return out;
}

/** The fire's light in the air here, from 0 to 1, half at `knee`. */
fn lamp(p: vec2f, knee: f32) -> f32 {
  let uv = p / (V.cell * vec2f(f32(V.nx), f32(V.ny))) + vec2f(0.5, 0.0);
  let light = max(textureSampleLevel(far0, lin, uv, 0.0).r, 0.0);
  return light / (knee + light);
}

fn sample(age: i32) -> vec4f {
  let k = RING_AT + 4u * ((u32(X[TURN]) + 2u * RING - u32(age)) % RING);
  return vec4f(X[k], X[k + 1u], X[k + 2u], X[k + 3u]);
}

/** Where the press of a sample is aimed at this moment. */
fn target_of(s: vec4f) -> vec2f {
  let k = AIM_AT + 4u * u32(s.w);
  return mix(vec2f(X[k], X[k + 1u]), vec2f(X[k + 2u], X[k + 3u]), V.alpha);
}

/** The torch's pipe, from beyond the bottom of the picture up to where its flame leaves. */
fn pipe(w: Way, aim: vec2f, side: f32, u: f32, shown: f32) -> Piece {
  let d = normalize(aim - w.source);
  let across = vec2f(-d.y, d.x);
  // It bends down toward the hand.
  let back = (1.0 - u) * max(0.12, (w.source.y + 0.08) / 0.8);
  let p = w.source - d * back - vec2f(0.0, 1.1 * back * back);
  let mouth = smoothstep(0.88, 0.90, u);
  let radius = mix(0.0062 + 0.020 * back, 0.0090, mouth);
  return Piece(on_screen(p + across * (side * 1.1 * radius)), vec2f(side * 1.1, back),
    vec4f(lamp(p, 0.03), u, shown, mouth), vec2f(-4.0));
}

fn ribbon(vi: u32, tool: u32, link: u32) -> Piece {
  let steps = flight(tool);
  var newest = -1;
  for (var age = 0; age < i32(steps) + 2; age++) {
    if (u32(sample(age).z) == tool) { newest = age; break; }
  }
  if (newest < 0) { return nowhere(); }

  let half = 0.5 * f32(V.w) * V.pitch;
  let side = 2.0 * f32(vi & 1u) - 1.0;
  var step = link;
  var links = LINKS;
  // Once the hand lets go, the torch's flame shrinks back into its pipe.
  let burning = select(1.0, saturate(1.0 - (f32(newest) + V.alpha - 1.0) / steps), newest > 0);
  if (tool == 3u) {
    if (link < PIPE) {
      let aim = target_of(sample(newest));
      return pipe(way(tool, aim, half), aim, side, (f32(link) + f32(vi >> 1u)) / f32(PIPE), min(1.0, 2.0 * burning));
    }
    step -= PIPE;
    links -= PIPE;
  }
  let t = (f32(step) + f32(vi >> 1u)) / f32(links);
  let age = t * steps + 1.0 - V.alpha;
  let lo = sample(i32(age));
  let hi = sample(i32(age) + 1);
  // Both ends of a link must belong to one press. Each press keeps its own target.
  let head = sample(i32(f32(step) / f32(links) * steps + 1.0 - V.alpha));
  let tail = sample(i32(f32(step + 1u) / f32(links) * steps + 1.0 - V.alpha));
  var there = select(0.0, 1.0, u32(head.z) == tool && u32(tail.z) == tool && head.w == tail.w);
  var mine = head;
  if (tool == 3u && newest > 0) {
    there = 1.0 - smoothstep(burning - 0.25, burning, t);
    mine = sample(newest);
  }
  if (there == 0.0 && u32(head.z) != tool) { return nowhere(); }
  // The target follows the hand. On its way to it, the stream still flies where it was sent.
  let aim = target_of(mine);
  let w = way(tool, aim, half);
  var sent = aim;
  if (all(lo.zw == mine.zw)) { sent = select(lo.xy, mix(lo.xy, hi.xy, fract(age)), all(hi.zw == mine.zw)); }

  let s = receding(t, w.depth);
  let near = receding(t - 0.01, w.depth);
  let far = receding(t + 0.01, w.depth);
  var lag = 2.6 * s * (1.0 - s) * (sent - aim);
  // A flame this short whips round with its pipe instead of trailing far behind it.
  if (tool == 3u) { lag *= min(1.0, 0.02 / max(length(lag), 1e-4)); }
  // Material moves with the stream, so the pattern on it does too.
  let spot = X[COUNT] - age;
  var p = along_way(w, aim, s) + lag;
  if (tool == 2u) { p += 0.011 * s * (1.0 - s * s) * vec2f(noise(HAZY, spot * 0.55, 41.0), noise(HAZY, spot * 0.7, 47.0)); }
  let ahead = normalize(along_way(w, aim, far) - along_way(w, aim, near) + 1e-6);
  let closer = w.depth / (1.0 + (w.depth - 1.0) * t);
  var radius = 0.0046 * closer;
  if (tool == 2u) { radius = 0.0068 * pow(closer, 0.72); }
  if (tool == 3u) { radius = 0.012 * (0.70 + 0.9 * t); }
  radius = max(radius, 1.3 * V.pitch);
  let reach = 1.5;
  return Piece(on_screen(p + vec2f(-ahead.y, ahead.x) * (side * reach * radius)), vec2f(side * reach, spot),
    vec4f(lamp(p, 0.03), t, there, X[COUNT] + V.alpha), vec2f(-f32(tool), f32(tool)));
}

fn drop(vi: u32, s: u32) -> Piece {
  let k = SPRAY_AT + 8u * s;
  let kind = X[k + 7u];
  if (kind == 0.0) { return nowhere(); }
  let v = vec2f(X[k + 2u], X[k + 3u]);
  let p = vec2f(X[k], X[k + 1u]) - (1.0 - V.alpha) * V.dt * v;
  // Fade on the same display fraction as the travel, also after release.
  let left = saturate(X[k + 5u] + (1.0 - V.alpha) * X[k + 6u]);
  let size = X[k + 4u];
  let speed = length(v);
  let axis = select(vec2f(1.0, 0.0), v / max(speed, 1e-4), speed > 1e-4);
  var radius = max(0.55 * V.pitch, 0.5 * size);
  var along = radius + select(0.0042, 0.0018, kind == 1.0) * speed;
  if (kind == 3.0) { along = radius + 0.0075 * speed; }
  if (kind == 4.0) {
    radius = (0.004 + 0.0035 * size) * (1.0 + 2.4 * (1.0 - left));
    along = sqrt(radius * radius + 0.027 * 0.027 * speed * speed);
  } else if (kind == 5.0) {
    let grown = 1.0 - left;
    radius = (0.016 + 0.062 * sqrt(grown)) * (0.55 + 0.45 * size);
    along = radius;
  } else if (kind == 7.0) {
    // A petal of the crown widens and thins as it leaves the hit.
    radius = size * (0.45 + 0.75 * (1.0 - left));
    along = radius * 1.2 + 0.006 * speed;
  } else if (kind == 6.0) { along = radius * (1.0 + 1.6 * left) + 0.004 * speed; }
  let q = select(2.6, 3.2, kind == 4.0) * (2.0 * vec2f(f32(vi & 1u), f32(vi >> 1u)) - 1.0);
  // Thin what a fast or tiny drop spreads over more of the picture than it covers.
  var share = select(1.0, min(1.0, 0.5 * size / radius) * mix(1.0, radius / along, 0.45), kind < 4.0);
  if (kind == 4.0) { share = size * radius / along; }
  if (kind == 5.0) { share = size; }
  return Piece(on_screen(p + axis * (along * q.x) + vec2f(-axis.y, axis.x) * (radius * q.y)), q,
    vec4f(lamp(p, select(0.03, 0.002, kind == 4.0)), left, share, smoothstep(0.0, 0.3, speed)), vec2f(kind, f32(s)));
}

@vertex
fn stream_vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) i: u32) -> Piece {
  // Steam hangs behind the stream and the bright drops.
  if (i < SPRAY) { return drop(vi, i); }
  let link = i - SPRAY;
  return ribbon(vi, link / LINKS + 1u, link % LINKS);
}

fn bell(x: f32) -> f32 { return exp(-x * x); }

fn water(in: Piece) -> vec4f {
  let c = in.q.x;
  let t = in.state.y;
  let spot = in.q.y;
  // It leaves the nozzle as glass, ruffles, then tears into beads.
  let torn = smoothstep(0.35, 1.0, t);
  let swell = noise(HAZY, spot * 1.3, 3.0);
  // It outruns the eye, so what shows is long strands, not ripples.
  let ruffle = noise(HAZY, spot * 2.4, c * 3.8 + 9.0) + 0.45 * noise(HAZY, spot * 6.0, c * 8.0 + 20.0);
  let edge = 0.86 + 0.22 * swell + (0.10 + 0.30 * torn) * ruffle;
  let gaps = smoothstep(-0.25, 0.15, noise(HAZY, spot * 3.1, c * 1.1 + 31.0) + mix(1.2, 0.12, torn));
  let body = (1.0 - smoothstep(edge - 0.22, edge + 0.08, abs(c))) * gaps * in.state.z;
  // Two long glints slide along the round of it, and the fire breaks up in the ruffles.
  let glint = (0.45 + 0.55 * swell) * bell((c - 0.38 - 0.16 * swell) / 0.11) + 0.4 * bell((c + 0.55 + 0.12 * swell) / 0.09);
  let broken = smoothstep(0.10, 0.75, ruffle) * (0.55 + 0.45 * torn);
  // Clear in the middle, dark at the rim. The glints take the fire's color where it is near.
  let warm = saturate(0.25 + 0.75 * in.state.x + 0.9 * noise(HAZY, spot * 1.7, c * 2.2 + 60.0));
  let shine = mix(vec3f(0.040, 0.085, 0.110), vec3f(0.62, 0.33, 0.125), warm);
  let light = vec3f(0.002, 0.005, 0.007) + shine * (0.05 + 1.25 * glint + 0.62 * broken * broken);
  return body * vec4f(light, 0.20 + 0.50 * smoothstep(0.45, 0.95, abs(c)));
}

fn fuel(in: Piece) -> vec4f {
  let c = in.q.x;
  let t = in.state.y;
  let spot = in.q.y;
  // It glugs out as a slack cord, necks as it climbs and comes down as separate gobs.
  let falling = smoothstep(0.22, 0.72, t);
  let gob = sin(spot * 2.3 + 2.2 * noise(HAZY, spot * 0.8, 5.0)) + 0.5 * noise(HAZY, spot * 2.6, 15.0);
  let edge = 0.66 + 0.24 * gob * (1.0 - falling) + falling * (0.62 * gob - 0.18);
  let soft = 0.10 + 0.10 * falling;
  let body = (1.0 - smoothstep(edge - soft, edge + soft, abs(c))) * smoothstep(0.02, 0.22, edge) * in.state.z;
  // Clear amber: dark through the middle, lit where the fire comes through the far side.
  let round = c / max(edge, 0.15);
  let glint = bell((round - 0.42) / 0.16) * smoothstep(0.0, 0.9, gob);
  let through = smoothstep(-0.2, -0.9, round);
  let light = vec3f(0.012, 0.0032, 0.0003) + in.state.x * (vec3f(0.085, 0.017, 0.001) + vec3f(0.46, 0.115, 0.006) * through + vec3f(0.55, 0.27, 0.075) * glint);
  return body * vec4f(light, 0.60 + 0.25 * falling);
}

fn torch(in: Piece) -> vec4f {
  let c = in.q.x;
  let t = in.state.y;
  let now = in.state.w;
  // A steady blue cone with standing diamonds in a paler, shivering sheath.
  let shiver = noise(HAZY, now * 0.45, 2.0) + 0.6 * noise(HAZY, in.q.y * 2.0, c * 1.5);
  let cone = 1.0 - t / (0.60 + 0.05 * shiver);
  let wide = 0.50 * max(cone, 0.0) + 0.02;
  let core = (1.0 - smoothstep(0.55 * wide, 1.15 * wide, abs(c))) * smoothstep(0.0, 0.12, cone);
  let beat = 0.5 + 0.5 * cos(t * 48.0 + 0.4 * shiver);
  let spent = 1.0 - smoothstep(0.70, 1.0, t);
  let sheath = bell(c * (2.1 - 0.5 * t)) * (0.75 + 0.25 * shiver) * smoothstep(0.0, 0.08, t) * spent;
  let hot = smoothstep(0.45, 0.80, t) * bell(c * 1.9) * spent;
  let light = core * (vec3f(0.35, 0.85, 2.3) + beat * beat * vec3f(1.6, 1.8, 1.7))
    + sheath * vec3f(0.035, 0.115, 0.42) + hot * vec3f(0.55, 0.34, 0.24);
  return in.state.z * vec4f(light, 0.0);
}

fn metal(in: Piece) -> vec4f {
  let c = in.q.x;
  let body = (1.0 - smoothstep(0.90, 1.05, abs(c))) * in.state.z;
  // The fire lights one side. Its own flame turns the mouth blue.
  let round = sqrt(max(1.0 - c * c, 0.0));
  let lit = saturate(0.75 * c + 0.30 * round);
  let steel = mix(vec3f(0.55, 0.52, 0.50), vec3f(0.80, 0.46, 0.22), in.state.w);
  let light = steel * (vec3f(0.006) + in.state.x * V.tint.rgb * (0.045 * lit + 0.30 * bell((c - 0.55) / 0.13)))
    + vec3f(0.02, 0.05, 0.16) * smoothstep(0.80, 1.0, in.state.y) * round;
  return body * vec4f(light, 1.0);
}

fn billow(in: Piece) -> vec4f {
  let left = in.state.y;
  let r2 = dot(in.q, in.q);
  if (r2 > 6.7) { return vec4f(0.0); }
  // Fold a soft ball into lobes. The folds open as it swells and fades.
  let at = in.q * 0.75 + vec2f(7.3 * in.kind.y, 3.1 * in.kind.y);
  let fold = noise(HAZY, at.x + 0.8 * (1.0 - left), at.y - 1.3 * (1.0 - left)) + 0.5 * noise(HAZY, 2.3 * at.x, 2.3 * at.y - 2.0 * (1.0 - left)) + 0.28 * noise(HAZY, 5.1 * at.x + 4.0, 5.1 * at.y - 3.0 * (1.0 - left));
  let dense = max(0.0, exp(-0.62 * r2) * (0.55 + 0.75 * fold));
  let shown = smoothstep(0.0, 0.10, 1.0 - left) * smoothstep(0.0, 0.62, left);
  let alpha = 0.50 * in.state.z * dense * shown;
  // The fire below lights the underside.
  let light = (0.022 + 0.15 * in.state.x * (1.0 - 0.25 * in.q.y)) * mix(vec3f(1.0), vec3f(1.0, 0.66, 0.40), 0.35 + 0.65 * in.state.x);
  return alpha * vec4f(light, 1.0);
}

@fragment
fn stream_fs(in: Piece) -> @location(0) vec4f {
  if (in.kind.x == -1.0) { return water(in); }
  if (in.kind.x == -2.0) { return fuel(in); }
  if (in.kind.x == -3.0) { return torch(in); }
  if (in.kind.x == -4.0) { return metal(in); }
  if (in.kind.x == 5.0) { return billow(in); }
  let left = in.state.y;
  let fire = in.state.x;
  let soft = exp(-0.5 * dot(in.q, in.q) * 1.7) * in.state.z;
  if (in.kind.x == 1.0) {
    // Clear in the middle with a dark rim. The fire behind comes through one side, upside down,
    // and only a few turn a bright point to the eye.
    let turned = fract(0.618 * in.kind.y);
    let q = in.q / 1.25;
    let body = 1.0 - smoothstep(0.45, 1.15, length(q));
    let rim = smoothstep(0.35, 0.90, length(q));
    let tint = mix(vec3f(0.05, 0.10, 0.13), vec3f(0.60, 0.25, 0.07), saturate(1.4 * fire + 0.3 * turned));
    let lens = smoothstep(0.6, -0.9, q.y + 0.4 * q.x) * (0.06 + 0.22 * fire);
    let glint = bell(length(q - vec2f(-0.30, 0.34)) / 0.30) * (0.16 + 0.80 * smoothstep(0.78, 0.98, turned));
    return in.state.z * smoothstep(0.0, 0.3, left) * body * vec4f(tint * lens + glint * mix(tint, vec3f(0.70, 0.55, 0.40), 0.5), 0.14 + 0.30 * rim);
  }
  if (in.kind.x == 7.0) {
    // Thin glass, torn at the far edge, bright only where it folds.
    let fold = noise(HAZY, in.q.y * 2.2 + 5.3 * in.kind.y, in.q.x * 0.7 + 3.0 * (1.0 - left));
    let torn = smoothstep(-0.5, 0.5, fold + 0.9 * left - 0.3 * in.q.x);
    let shine = mix(vec3f(0.07, 0.12, 0.15), vec3f(0.72, 0.42, 0.18), saturate(0.2 + fire + 0.4 * fold));
    let fade = left * sqrt(left) * torn * exp(-0.8 * dot(in.q, in.q));
    return fade * vec4f(shine * (0.07 + 0.16 * bell((fold - 0.12) / 0.17)), 0.20);
  }
  if (in.kind.x == 2.0) { return soft * smoothstep(0.0, 0.3, left) * vec4f(vec3f(0.05, 0.013, 0.001) + fire * vec3f(0.48, 0.13, 0.010), 0.9); }
  if (in.kind.x == 3.0) { return vec4f(soft * soot_color(1250.0 + 750.0 * left) * 1.6, 0.0); }
  if (in.kind.x == 6.0) { return vec4f(soft * left * vec3f(1.5, 0.36, 0.02), 0.0); }
  // Vary the fold by slot and let it turn as the wisp spreads. Ease it out as the air
  // stalls, when the travel axis can reverse in one step.
  var q = in.q;
  let pull = in.state.w;
  let turn = 0.43 * in.kind.y * in.kind.y + 2.4 * (1.0 - left);
  q.y = (1.0 + 1.4 * pull) * q.y - pull * q.x * (q.x * 3.4 * sin(turn) + 2.9 * cos(turn)) / (1.0 + q.x * q.x);
  let scattered = vec3f(0.015, 0.014, 0.013) * fire;
  return in.state.z * 4.0 * left * (1.0 - left) * smoothstep(0.0, 0.5, left) * exp(-0.5 * dot(q, q)) * vec4f(scattered, 0.063);
}
