// The picture at the canvas's own pixels, in linear light: the hearth lit by the fire
// and glowing by its own heat, the flames in front of it, and the sparks in front of
// all. Then the eye's glow, and the camera's tone curve to the display.

@group(0) @binding(1) var<storage, read> SOOT: array<vec4f>;
@group(0) @binding(2) var<storage, read> THERM: array<f32>;
@group(0) @binding(3) var flame: texture_2d<f32>;
@group(0) @binding(4) var near_tex: texture_2d<f32>;
@group(0) @binding(5) var far0: texture_2d<f32>;
@group(0) @binding(6) var far1: texture_2d<f32>;
@group(0) @binding(7) var far2: texture_2d<f32>;
@group(0) @binding(8) var lin: sampler;
@group(0) @binding(9) var surf_a: texture_2d<f32>;
@group(0) @binding(10) var surf_b: texture_2d<f32>;
@group(0) @binding(11) var surf_c: texture_2d<f32>;
@group(0) @binding(12) var air_out: texture_storage_2d<rgba16float, write>;
@group(0) @binding(13) var air: texture_2d<f32>;
@group(0) @binding(15) var<storage, read> SPARKS: array<f32>;

@group(0) @binding(16) var flame_near: texture_2d<f32>;
@group(0) @binding(17) var stops: texture_2d<f32>;

struct BedLight { floor: vec3f, pool: f32, room: vec3f, shadow: f32 }
@group(0) @binding(18) var<storage, read_write> bed_out: array<BedLight>;
@group(0) @binding(19) var<storage, read> bed: array<BedLight>;
@group(0) @binding(20) var<storage, read> wood: array<vec4f>;
@group(0) @binding(22) var spill: texture_2d<f32>;

const HAZE: f32 = 0.12;
const NEAR_LIGHT: f32 = 1.5;
const FAR_LIGHT: f32 = 1.5;
const FAR_SHARE: vec3f = vec3f(0.38, 0.33, 0.18);
const LIGHT_SPAN: f32 = 0.05;
/** How far along the bed the coals read its heat, meters, so neighbours glow out of step. */
const COAL_SPREAD: f32 = 0.08;
/** How deep the strip of embers lies, meters, and how much of their heat's light its surface gives. */
const BED_SPAN: f32 = 0.2;
const BED_EMISSIVITY: f32 = 0.5;
/** Where along the bed the light on a surface is gathered from, meters apart. */
const ROOM_STEP: f32 = 0.01;

struct Full { @builtin(position) pos: vec4f }

@vertex
fn full(@builtin(vertex_index) i: u32) -> Full {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return Full(vec4f(p * 2.0 - 1.0, 0.0, 1.0));
}

fn cubic(t: f32) -> vec4f {
  let t2 = t * t;
  let t3 = t2 * t;
  return 0.5 * vec4f(-t3 + 2.0 * t2 - t, 3.0 * t3 - 5.0 * t2 + 2.0, -3.0 * t3 + 4.0 * t2 + t, t3 - t2);
}

fn flame_taps(i: i32, n: u32) -> vec4i {
  return clamp(vec4i(i) + vec4i(-1, 0, 1, 2), vec4i(0), vec4i(i32(n) - 1));
}

fn clamped_cubic(a: vec4f, b: vec4f, c: vec4f, d: vec4f, w: vec4f) -> vec4f {
  return clamp(w.x * a + w.y * b + w.z * c + w.w * d, min(b, c), max(b, c));
}

struct FlameRow { left: vec4f, value: vec4f }

// The cubic is clamped between the inner two samples on each axis. Where they
// agree (in particular, empty air), the outer samples cannot affect the result.
fn flame_row(x: vec4i, y: i32, w: vec4f) -> FlameRow {
  let b = textureLoad(flame, vec2i(x.y, y), 0);
  let c = textureLoad(flame, vec2i(x.z, y), 0);
  if (all(b == c)) { return FlameRow(b, b); }
  let a = textureLoad(flame, vec2i(x.x, y), 0);
  let d = textureLoad(flame, vec2i(x.w, y), 0);
  return FlameRow(b, clamped_cubic(a, b, c, d, w));
}

fn flame_at(g: vec2f) -> vec4f {
  let a = g - 0.5;
  let base = floor(a);
  let x = flame_taps(i32(base.x), V.nx);
  let y = flame_taps(i32(base.y), V.ny);
  let wx = cubic(a.x - base.x);
  let b = flame_row(x, y.y, wx).value;
  let c = flame_row(x, y.z, wx).value;
  if (all(b == c)) { return b; }
  let first = flame_row(x, y.x, wx).value;
  let last = flame_row(x, y.w, wx).value;
  return clamped_cubic(first, b, c, last, cubic(a.y - base.y));
}

// Keep the cell centres and fill in the three half steps from the same rows.
// Then a linear sample never reaches across a cell centre into the next interval.
@compute @workgroup_size(8, 8)
fn double_flame(@builtin(global_invocation_id) id: vec3u) {
  let x = flame_taps(i32(id.x), V.nx);
  let y = flame_taps(i32(id.y), V.ny);
  let w = cubic(0.5);
  let b = flame_row(x, y.y, w);
  let c = flame_row(x, y.z, w);
  var mid = b;
  if (any(b.left != c.left) || any(b.value != c.value)) {
    let a = flame_row(x, y.x, w);
    let d = flame_row(x, y.w, w);
    mid.left = clamped_cubic(a.left, b.left, c.left, d.left, w);
    mid.value = clamped_cubic(a.value, b.value, c.value, d.value, w);
  }
  let p = id.xy * 2u;
  textureStore(air_out, p, b.left);
  textureStore(air_out, p + vec2u(1, 0), b.value);
  textureStore(air_out, p + vec2u(0, 1), mid.left);
  textureStore(air_out, p + vec2u(1, 1), mid.value);
}

// Tone compression makes a sliver of bright fire fill the pixel.
// Limit each channel separately and keep the optical coverage.
fn through_gap(front: vec4f, behind: vec4f, open: f32) -> vec4f {
  let excess = saturate(behind.rgb - front.rgb - vec3f(0.08));
  let scale = vec3f(0.25) + front.rgb;
  let weight = open * (scale / (scale + (1.0 - open) * excess));
  return mix(front, behind, vec4f(weight, open));
}

// Match the depth sampled by each surface pixel across a silhouette.
// In open air the usual filtered reconstruction suffices.
fn flame_deep(g: vec2f, z: f32, open: f32) -> vec4f {
  let a = g - 0.5;
  let base = vec2i(floor(a));
  let f = fract(a);
  let last = vec2i(i32(V.nx) - 1, i32(V.ny) - 1);
  var sum = vec4f(0.0);
  var total = 0.0;
  for (var k = 0; k < 4; k++) {
    let cell = clamp(base + vec2i(k & 1, k >> 1), vec2i(0), last);
    let st = textureLoad(stops, cell, 0).xy;
    let wx = select(1.0 - f.x, f.x, (k & 1) == 1);
    let wy = select(1.0 - f.y, f.y, (k >> 1) == 1);
    let dn = abs(z - st.x);
    let df = abs(z - st.y);
    let ray = textureLoad(flame, cell, 0);
    let front = textureLoad(flame_near, cell, 0);
    var l = select(ray, front, dn <= df);
    // Between two nearby stops on a sloping face, interpolate the light.
    let span = st.x - st.y;
    if (open == 0.0 && st.y > 0.0 && span > 0.0 && span < V.layer_depth) {
      l = mix(front, ray, saturate((st.x - z) / span));
    }
    // Two logs can frame a flame. Only mix rays that stop at wood.
    if (open < 0.0 && st.y > 0.0) { l = through_gap(front, ray, -open); }
    let w = wx * wy * min(0.035 / max(min(dn, df), 1e-4), 1.0);
    // At an open neighbour only the full ray holds flame opacity.
    sum += w * vec4f(l.rgb, select(l.a, ray.a, st.x == 0.0));
    total += w;
  }
  return sum / total;
}

struct Surf {
  albedo: vec3f, normal: vec3f, front: f32, near: f32, far: f32, depth: f32,
  floor_light: f32, glow: vec3f, stone: f32, timber: f32, open: f32, stop: f32, ash: f32,
}

// Where along the grain a wood pixel lies: the section below it and how far toward the next.
fn along(front: f32) -> vec2f {
  let u = clamp(3.0 * front - 0.5, 0.0, 2.0);
  let i = min(floor(u), 1.0);
  return vec2f(i, u - i);
}

// A section losing its first percent of fuel is already half black.
// Interpolate that scorch separately so it doesn't spread to a fresh end.
fn section_state(s: vec4f) -> vec3f { return vec3f(s.x, s.w, s.w / (s.w + 0.01)); }

fn decode(p: vec2i, g: vec2f) -> Surf {
  let a = textureLoad(surf_a, p, 0);
  let b = textureLoad(surf_b, p, 0);
  let c = textureLoad(surf_c, p, 0);
  var state = vec3f(0.0);
  var decay = 0.0;
  var light = 0.0;
  if (c.y < 0.0) {
    let t = along(b.z);
    let owner = owner_of(c.y);
    light = select(V.pile_light, max(V.pile_light, V.grip_light), owner + 1u == V.held);
    let k = 1u + 3u * owner + u32(t.x);
    state = mix(section_state(wood[k]), section_state(wood[k + 1u]), t.y);
    // Only a carried pixel holds a correction, so its piece's visit decides how much is left.
    if (c.y > -1.0) {
      let elapsed = V.tick - visits.piece[owner].tick;
      if (elapsed < visits.span) { decay = pow(1.0 - V.therm_rate, f32(elapsed)); }
    }
  }
  var s = unpack(a, b, c, g, state, decay);
  if (light > 0.0) {
    // Above the coals a cold log can vanish into the wall. Keep just enough
    // reflected light to see its grain and which way the cut face turns.
    let facing = max(dot(s.normal, vec3f(-0.2, -0.75, 0.60)), 0.0);
    let fill = (0.0013 + 0.028 * s.albedo.r) * (0.5 + facing);
    s.glow = max(s.glow, mix(V.tint.rgb, vec3f(1.0), 0.40) * (fill * light));
  }
  return s;
}

// A carried wood pixel packs its owner and marker as half-float bits into c.y, between -1 and 0.
// Any other wood pixel holds -1 - owner.
fn carried_bits(y: f32) -> u32 { return (pack2x16float(vec2f(y, 0.0)) & 65535u) - 0x8400u; }
fn owner_of(y: f32) -> u32 { return select(u32(-y - 1.0), carried_bits(y) >> 5u, y > -1.0); }

// At flame exposure the last red seams fall below one display code.
// Lift only their low light, including the reflection on nearby stone.
fn ember_color(temp: f32, offset: f32, direct: bool) -> vec3f {
  let kelvin = temp + offset * saturate((temp - AMBIENT) / 800.0);
  let red = smoothstep(530.0, 980.0, kelvin) * saturate(1.0 + offset / 230.0);
  // Let the coals turn orange as they heat without tinting the whole hearth.
  let green = 0.006 + select(0.0, 0.00001 * max(kelvin - 700.0, 0.0), direct);
  return max(soot_color(kelvin), vec3f(0.125, green, 0.0003) * red);
}

// One pixel of the surface cache, with temperature, fraction consumed and scorch on wood.
// `decay` is what remains of a carried correction.
fn unpack(a: vec4f, b: vec4f, c: vec4f, g: vec2f, state: vec3f, decay: f32) -> Surf {
  var n = b.xyw * 2.0 - 1.0;
  // A negative marker samples the bed, with -1.5 directly below.
  var mark = c.x;
  var delta = 0.0;
  if (c.y < 0.0 && c.y > -1.0) {
    let code = carried_bits(c.y) & 31u;
    mark = select(f32(code) * (0.51 / 30.0), -1.5, code == 31u);
    delta = c.x * decay;
  }
  var at = g;
  if (mark < 0.0) {
    at = vec2f(g.x + (-mark - 1.5) * COAL_SPREAD / V.cell, BED_MIDDLE / V.cell);
  }
  let rays = floor((c.w + 640.0) / 1024.0);
  let heat = c.w - rays * 1024.0;
  var glow = vec3f(0.0);
  let log_hit = c.y < 0.0;
  let open = 0.25 * rays;
  var stop = a.a;
  var near = select(b.w, 0.87, log_hit);
  if (!log_hit && open > 0.0) {
    stop = b.w;
    near = 0.87 * (1.0 - open);
  }
  var albedo = a.rgb;
  var ash = 0.0;
  if (log_hit) {
    let toast = smoothstep(0.0, max(0.04, a.b), state.z);
    let charred = smoothstep(-0.066, 0.11, state.z - a.b);
    let fibre = a.r * mix(vec3f(1.0, 0.95, 0.74), vec3f(0.32, 0.135, 0.053), toast);
    albedo = mix(fibre, a.g * vec3f(1.0, 0.94, 0.91), charred);
    // The grain's raised scales whiten first. Leave the mouths of fissures clear.
    let m = abs(n);
    let hold = (1.0 - max(m.x, max(m.y, m.z))) * (255.0 / (2.0 * ASH_STEPS));
    n = normalize(n);
    let coat = smoothstep(0.19, 0.63, state.y - 1.08 * a.b) * (1.0 - smoothstep(0.22, 0.47, a.b));
    ash = coat * mix(0.22 * state.y, 0.63 + 0.33 * smoothstep(0.016, 0.088, a.g), hold) * (1.0 - smoothstep(0.014, 0.072, c.z));
    // As the shell thins, a fissure shows its hot rim as well as the opening.
    let worn = smoothstep(0.25, 0.84, state.y - 0.27 * a.b);
    let warm = smoothstep(600.0, 950.0, state.x);
    let skin = mix(state.x, therm_at(at) + delta, warm) + heat;
    let core = (0.60 + 0.30 * c.z) * worn;
    let temp = skin + 0.4 * (state.x - 1100.0) + core * max(state.x - skin, 0.0);
    let opening = mix(c.z, sqrt(0.8 * c.z), worn);
    let through = 0.06 * worn * worn * (1.0 - ash);
    glow = charred * (soot_color(max(temp, 0.0)) * min(0.8, opening + through)
      + vec3f(0.09, 0.008, 0.0) * warm * albedo * (1.0 - ash));
    albedo = mix(albedo, vec3f(0.69 * a.g / (a.g + 0.054)), ash);
  } else if (mark < 0.0) {
    // The lightest parts of each flake have the thickest coat. Peel
    // from its edges, keeping both the flake and its hot seams in place.
    let bare = layer_at(g - vec2f(0.0, f32(ash_row())), vec2u(V.nx, V.ny / 4u), V.nx * V.ny);
    ash = smoothstep(0.022, 0.115, a.r - 0.20 * bare);
    albedo = mix(0.76 * albedo, vec3f(0.74 * a.r / (a.r + 0.077)), ash);
    // The hot rim scales with perimeter. Sparks still sample open area in c.z.
    let rim = sqrt(c.z * BED_EMISSIVITY);
    glow = ember_color(therm_at(at), heat, true) * rim * mix(1.0 + 0.45 * bare, 0.14, ash);
  } else if (c.z > 0.0) {
    glow = soot_color(max(therm_at(at) + heat, 0.0)) * c.z;
  }
  n.z = select(sqrt(max(1.0 - dot(n.xy, n.xy), 0.0)), n.z, log_hit);
  return Surf(albedo, n, select(b.z, 0.47, log_hit), near, select(c.y, 1.25, log_hit), a.a,
    max(mark, 0.0), glow, select(0.0, 1.0, !log_hit && b.y == 1.0 && c.w == 0.0), select(0.0, 1.0, log_hit), open, stop, ash);
}

fn therm_at(g: vec2f) -> f32 { return heat_at(g, vec2u(V.nx, V.ny)); }

fn grid_x(pixel: f32) -> f32 {
  return (pixel - 0.5 * f32(V.w)) * V.pitch / V.cell + 0.5 * f32(V.nx);
}

// At the lip of the bed and a little higher, how far does the wood jut forward?
// Sample visible depth so the shadow follows a log without repainting the stone.
fn blocks_light(x: f32) -> f32 {
  let lip = FLOOR - SLANT * 0.1;
  let low = textureSampleLevel(surf_a, lin, vec2f(x, 1.0 - lip / VIEW_HEIGHT), 0.0).a;
  let high = textureSampleLevel(surf_a, lin, vec2f(x, 1.0 - (FLOOR - SLANT * 0.05) / VIEW_HEIGHT), 0.0).a;
  let z = WALL + SPAN_Z * vec2f(low, high);
  return 0.62 * smoothstep(0.11, 0.15, z.x) + 0.38 * smoothstep(0.09, 0.15, z.y);
}

// Each column sees the same strip of embers and the flames above it.
@compute @workgroup_size(64)
fn bed_light(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= V.w) { return; }
  let x = grid_x(f32(id.x) + 0.5);
  var light: BedLight;
  // Sample the strip finely so a narrow bank of hot coals casts one reflection on the wood.
  for (var k = -22; k <= 22; k++) {
    let w = exp(-0.5 * f32(k * k) / 100.0) / 25.014;
    let color = ember_color(therm_at(vec2f(x + f32(k) * ROOM_STEP / V.cell, BED_MIDDLE / V.cell)), 0.0, false);
    if (k == 0) { light.floor = color; }
    light.room += w * color;
  }
  for (var k = -4; k <= 4; k++) {
    let w = exp(-0.5 * f32(k * k) / 4.0) / 5.01;
    let u = (f32(id.x) + 0.5 + f32(k) * 0.007 / V.pitch) / f32(V.w);
    light.shadow += w * blocks_light(u);
    let fx = (x + f32(k) * 0.04 / V.cell) / f32(V.nx);
    light.pool += w * (0.5 * light_at(near_tex, vec2f(fx, 0.21 / VIEW_HEIGHT))
                     + 0.5 * light_at(near_tex, vec2f(fx, 0.31 / VIEW_HEIGHT)));
  }
  light.pool /= 1.0 + 5.0 * light.pool;
  bed_out[id.x] = light;
}

fn light_at(t: texture_2d<f32>, uv: vec2f) -> f32 {
  return max(textureSampleLevel(t, lin, uv, 0.0).r, 0.0);
}

// Sample an arc of fire above the split. Keep the lobes separate so the
// two sides of a ridge can each catch a different tongue.
fn incident(uv: vec2f, n: vec3f, offset: vec2f, z: f32, surround: f32) -> f32 {
  let at = uv + offset * vec2f(V.near_du, V.near_dv) / V.near_texel;
  let source = textureSampleLevel(near_tex, lin, at, 0.0);
  let gas = source.g - surround;
  if (gas < 0.0001) { return 0.0; }
  // Part of a broad flame lies closer to the ridge than its centre of light.
  let dz = source.b / source.g - z;
  let reach = dz * inverseSqrt(1.0 + 200.0 * dz * dz);
  let ray = vec3f(offset.x, offset.y + SLANT * reach, reach);
  let facing = max(dot(n, ray) + 0.018, 0.0);
  let angle = facing * facing / (dot(ray, ray) + 0.0016);
  // At equal brightness, favour the hotter, thinner tongue.
  let radiant = 1.0 + 0.60 * source.g / (source.g + 0.6 * source.a + 0.002);
  return radiant * gas * (gas / (gas + 0.045)) * angle / (1.0 + 52.0 * dz * dz);
}

fn grid_at(pos: vec4f) -> vec2f {
  return vec2f(grid_x(pos.x), (f32(V.h) - pos.y) * V.pitch / V.cell);
}

@fragment
fn composite(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  return vec4f(hearth(pos, decode(vec2i(pos.xy), grid_at(pos))), 1.0);
}

// A piece leaving the scene, as the surface cache held it: only its own pixels, and
// none where something now stands in front of it.
// Its carried heat stays as it was at departure, so nothing it reads can be handed to another piece.
// Its axis runs from a to b in canvas pixels, left to right. Each block has its drop in pixels, its turn,
// the glow of its cracks and how much has not burned away. A piece that leaves whole is a single block.
// There is room for MAX_CRUMBS of crumble.ts.
struct Remnant {
  origin: vec2i, slot: u32, decay: f32, state: array<vec4f, 3>,
  a: vec2f, b: vec2f, radius: f32, cols: f32, rows: f32, shown: f32,
  crumbs: array<vec4f, 36>,
}
@group(1) @binding(0) var<uniform> R: Remnant;
@group(1) @binding(1) var remnant_a: texture_2d<f32>;
@group(1) @binding(2) var remnant_b: texture_2d<f32>;
@group(1) @binding(3) var remnant_c: texture_2d<f32>;

struct Block { @builtin(position) pos: vec4f, @location(0) source: vec2f, @location(1) @interpolate(flat) index: u32 }

// The axis' direction and its length in pixels.
fn grain_axis() -> vec3f {
  let d = R.b - R.a;
  let size = max(length(d), 1.0);
  return vec3f(select(vec2f(1.0, 0.0), d / size, size > 1.0), size);
}

// Char cracks into rough blocks, staggered from row to row, and no crack runs straight.
// Which block a pixel of the piece belongs to, how near the closest crack and the closest side are, in blocks,
// and a slow pattern from 0 to 1 that keeps its edges uneven.
fn block_at(p: vec2f) -> vec4f {
  let axis = grain_axis();
  let d = p - R.a;
  let u = dot(d, axis.xy) / axis.z * R.cols;
  let v = (dot(d, vec2f(-axis.y, axis.x)) / R.radius * 0.5 + 0.5) * R.rows;
  let salt = f32(R.slot);
  let across = v + 0.15 * sin(5.1 * u + 1.7 * salt) + 0.07 * sin(11.3 * u);
  let row = clamp(floor(across), 0.0, R.rows - 1.0);
  let along = u + 0.5 * fract(0.618 * (row + salt)) - 0.25 + 0.13 * sin(6.1 * v + salt) + 0.06 * sin(17.0 * v);
  let col = clamp(floor(along), 0.0, R.cols - 1.0);
  let left = along - col;
  let above = across - row;
  let crack = min(min(select(left, 9.0, col == 0.0), select(1.0 - left, 9.0, col == R.cols - 1.0)),
                  min(select(above, 9.0, row == 0.0), select(1.0 - above, 9.0, row == R.rows - 1.0)));
  return vec4f(row * R.cols + col, crack, min(min(left, 1.0 - left), min(above, 1.0 - above)),
    0.5 + 0.5 * sin(8.0 * u + 3.0 * sin(6.0 * v + salt)));
}

@vertex
fn remnant_vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) i: u32) -> Block {
  let axis = grain_axis();
  let side = vec2f(-axis.y, axis.x);
  let cell = vec2f(axis.z / R.cols, 2.0 * R.radius / R.rows);
  let at = vec2f(f32(i % u32(R.cols)), f32(i / u32(R.cols)));
  // Reach over the wandering cracks. The outermost blocks also take the ends and the bark beyond the mean radius.
  let past = vec2f(2.0 * R.radius);
  let low = at * cell - select(0.5 * cell, past, at == vec2f(0.0));
  let high = (at + 1.0) * cell + select(0.5 * cell, past, at == vec2f(R.cols, R.rows) - 1.0);
  let q = select(low, high, vec2<bool>((vi & 1u) == 1u, vi > 1u)) - vec2f(0.0, R.radius);
  let mid = (at + 0.5) * cell - vec2f(0.0, R.radius);
  let now = R.crumbs[i];
  let r = q - mid;
  let turned = mid + vec2f(cos(now.y) * r.x - sin(now.y) * r.y, sin(now.y) * r.x + cos(now.y) * r.y);
  let p = R.a + axis.xy * turned.x + side * turned.y + vec2f(0.0, now.x);
  return Block(vec4f(vec2f(2.0, -2.0) * p / vec2f(f32(V.w), f32(V.h)) + vec2f(-1.0, 1.0), 0.0, 1.0), R.a + axis.xy * q.x + side * q.y, i);
}

@fragment
fn remnant(in: Block) -> @location(0) vec4f {
  let pos = in.pos;
  let texel = floor(in.source);
  let at = vec2i(texel) - R.origin;
  let block = block_at(texel + 0.5);
  if (any(at < vec2i(0)) || any(at >= vec2i(textureDimensions(remnant_a))) || u32(block.x) != in.index) { discard; }
  let a = textureLoad(remnant_a, at, 0);
  let c = textureLoad(remnant_c, at, 0);
  if (c.y >= 0.0 || owner_of(c.y) != R.slot || textureLoad(surf_a, vec2i(pos.xy), 0).a > a.a + 1.5 / 255.0) { discard; }
  let b = textureLoad(remnant_b, at, 0);
  let t = along(b.z);
  let i = u32(t.x);
  let state = mix(section_state(R.state[i]), section_state(R.state[i + 1u]), t.y);
  var s = unpack(a, b, c, grid_at(pos), state, R.decay);
  // Air reaches the fresh faces, so the cracks light up before a block goes. Then the glow eats it from its sides.
  let now = R.crumbs[in.index];
  let eaten = (1.0 - now.w) * (0.4 + 0.3 * block.w);
  let side = select(block.y, block.z, now.w < 1.0) - eaten;
  if (side < 0.0 && now.w < 1.0) { discard; }
  // Past 1150 K a whole edge would shine like a flame. The heart of the coals is no brighter.
  let edge = smoothstep(0.3, 0.0, side);
  s.glow = (1.0 + 0.8 * now.z) * s.glow + now.z * soot_color(min(state.x, 1150.0)) * 0.7 * block.w * edge * edge;
  return R.shown * vec4f(hearth(pos, s), 1.0);
}

fn flame_core(fl: vec4f) -> vec4f {
  // Soot at 1400 K emits about 0.15 green per unit opacity. Only the
  // excess pushes hot folds toward white, leaving thick cool gas orange.
  let hot = smoothstep(0.05, 0.27, fl.g - 0.15 * fl.a);
  let core = smoothstep(0.08, 0.40, fl.g) + 0.4 * hot;
  return vec4f(fl.rgb + core * vec3f(0.0, 0.16, 0.08), fl.a);
}

// The hearth at this pixel, lit by the fire, behind the flames.
fn hearth(pos: vec4f, s: Surf) -> vec3f {
  let px = vec2i(pos.xy);
  let y = (f32(V.h) - pos.y) * V.pitch;
  let g = grid_at(pos);
  let uv = g / vec2f(f32(V.nx), f32(V.ny));

  let broad = textureSampleLevel(far0, lin, uv, 0.0).rg;
  let room = textureSampleLevel(far1, lin, uv, 0.0).rg;
  let i_far = FAR_SHARE.x * max(broad.r, 0.0) + FAR_SHARE.y * max(room.r, 0.0) + FAR_SHARE.z * light_at(far2, uv);
  var fl: vec4f;
  if (s.stop > 0.0) {
    fl = flame_core(flame_deep(g, s.stop, s.open));
    if (s.open > 0.0) {
      let behind = flame_core(textureSampleLevel(flame, lin, uv, 0.0));
      fl = through_gap(fl, behind, s.open);
    }
  }
  else if (textureDimensions(air).x > V.nx) {
    // Texel zero sits at the first cell centre, a quarter cell past normal.
    fl = flame_core(textureSampleLevel(air, lin, (g - 0.25) / vec2f(f32(V.nx), f32(V.ny)), 0.0));
  } else { fl = flame_core(flame_at(g)); }
  var cover = clamp(fl.a, 0.0, 1.0);
  // Keep the brightness and depth of the light pyramid. Where no flame
  // reaches this patch, the hearth still catches warm light from afar.
  let source = textureSampleLevel(spill, lin, uv, 0.0).rgb;
  let tint = (source + 0.004 * V.tint.rgb) / (dot(source, LUMA) + 0.004);
  var rgb = fl.rgb + HAZE * tint * fl.a * i_far;

  let n = s.normal;
  let front = s.front * max(0.0, n.z);
  let indirect = s.far * FAR_LIGHT * i_far * (front + max(n.y, 0.0));
  var lit = indirect;
  if (s.timber < 1.0 && s.near > 0.0 && s.stone < 1.0) {
    // The near light's gradient, per meter, points to where it comes from.
    let i_near = light_at(near_tex, uv);
    let gx = (light_at(near_tex, uv + vec2f(V.near_du, 0.0)) - light_at(near_tex, uv - vec2f(V.near_du, 0.0))) / (2.0 * V.near_texel);
    let gy = (light_at(near_tex, uv + vec2f(0.0, V.near_dv)) - light_at(near_tex, uv - vec2f(0.0, V.near_dv))) / (2.0 * V.near_texel);
    let span = max(length(vec2f(gx, gy)), i_near / LIGHT_SPAN) + 1e-9;
    let toward = max(n.x * gx + n.y * gy, 0.0) / span;
    lit += s.near * NEAR_LIGHT * i_near * (front + toward);
  }
  // The bed's own glow lights what stands over it and the wall behind: a strip of embers
  // as deep as the bed, seen from `h` above it, fills this share of the view below.
  let back = 1.0 - smoothstep(0.0, 0.12, s.depth);
  let h = max(y + SLANT * WALL * back - BED_TOP, 0.0);
  let seen = 0.5 * (1.0 - h / sqrt(h * h + BED_SPAN * BED_SPAN));
  let facing = clamp(0.6 - 0.6 * s.normal.y, 0.0, 1.0);
  let b = bed[px.x];
  // Only cool, open rays can carry condensed vapour in the spare alpha.
  if (s.stop == 0.0 && room.g < 0.001) {
    let mist = -textureSampleLevel(flame_near, lin, uv, 0.0).a;
    if (mist > 0.0) {
      let cool = 1.0 - smoothstep(0.0, 0.001, room.g);
      // Let the plume thin behind the bed before the wall meets the floor.
      let exposed = smoothstep(FLOOR, BED_TOP, y + SLANT * WALL);
      let vapour = (1.0 - cover) * cool * mist * exposed;
      cover += vapour;
      let lamp = max(i_far, cool * seen * dot(b.room, LUMA));
      let scatter = 0.88 * vapour * cover / max(cover + 90.0 * dot(fl.rgb, LUMA), 1e-6);
      rgb += scatter * lamp * mix(vec3f(1.0), tint, 0.45);
    }
  }
  let coal = b.floor * s.floor_light;
  let strip = BED_EMISSIVITY * 2.5 * b.room * seen * facing;
  var light = tint * (lit + back * 3.0 * b.pool * seen) + (1.0 - 0.55 * back) * (coal + strip);
  if (s.timber > 0.0) {
    let z = WALL + SPAN_Z * s.depth;
    // Only the local excess over the wider flame field picks out a ridge.
    let direct = incident(uv, n, vec2f(-0.055, 0.032), z, broad.g)
      + incident(uv, n, vec2f(0.0, 0.056), z, broad.g)
      + incident(uv, n, vec2f(0.055, 0.032), z, broad.g);
    // Let the broad fill come from below so upward faces follow individual flames.
    let below = textureSampleLevel(near_tex, lin, uv - vec2f(0.0, 0.045 / VIEW_HEIGHT), 0.0).g;
    let under = max(-n.y, 0.0);
    let fill = facing * i_far + 0.27 * under * below / (0.13 + below);
    // The local coals come into view as a piece lifts. Their projected
    // area shrinks with height, while the wider strip already accounts for it.
    let height = max(y + SLANT * z - BED_TOP, 0.0);
    let lift = height / BED_SPAN;
    let d2 = 1.0 + lift * lift;
    let bank = lift / (d2 + 6.0 * b.room.r);
    let local = (0.56 * coal + b.room * bank * (0.30 + 0.46 * under)) / d2;
    // As the floor recedes, light scattered by the room reveals
    // the grain. Limit the fill close to the flames.
    let reflected = b.pool * lift / d2 + max(room.r, 0.0);
    let floor_view = mix(0.052, 1.0, 1.0 / d2);
    let indirect = (0.36 + 1.18 * facing) * reflected / (floor_view + 12.0 * reflected);
    let scattered = mix(tint, vec3f(1.0), 0.15) * indirect;
    // At flame exposure the last coals barely register on bark. Let their
    // reflection fill the shadows near the bed until the flames take over.
    let nearby = 1.0 - smoothstep(0.09, 0.16, max(abs(z), 0.5 * height));
    // Dark bark and faces turned away from the coals lose the grain
    // first. Give them more of the strip without washing out pale cuts.
    let response = s.albedo.r * facing;
    let limit = max(0.12, 0.44 * inverseSqrt(1.0 + 256.0 * response * response));
    let dim = max(limit - b.room.r, 0.0) / (0.004 + b.room.r);
    let embers = 0.56 * strip;
    let bounce = max(tint * fill + scattered, embers * (nearby * dim)) + embers + local;
    // Keep detail in the split when several bright tongues overlap.
    let reflection = direct * inverseSqrt(1.0 + 36.0 * direct * direct);
    let ridge = 5.76 * mix(tint, vec3f(1.0), 0.24);
    light = mix(light, bounce + ridge * reflection, s.timber);
  }
  if (s.stone > 0.0) {
    let z = (FLOOR - y) / SLANT;
    let direct = b.pool * s.far * (0.18 + s.floor_light * 5.0);
    let bounce = (0.54 * b.room + 0.21 * b.floor) * s.floor_light + 0.058 * b.room * s.far;
    let shade = 1.0 - 0.8 * b.shadow * smoothstep(0.0, 0.085, z) * (1.0 - smoothstep(0.16, 0.30, z));
    light = mix(light, (tint * (0.58 * indirect + direct) + bounce) * shade, s.stone);
  }
  if (s.ash > 0.0) {
    // Pale in weak light, still warm under a strong flame.
    // Even in the shade, raised ash scatters light from the seams below it.
    let seams = (1.0 - s.timber) * min(0.026, 0.20 * b.floor.r) * (0.25 + 0.75 * max(s.normal.y, 0.0));
    let luma = max(1.65 * dot(light, LUMA) + 1.15 * seen * b.pool, seams);
    let white = 7.0 * s.albedo.r * luma;
    let diffuse = vec3f(1.0, 0.74, 0.52) * (luma * inverseSqrt(1.0 + white * white));
    light = mix(light, diffuse, (0.85 - 0.16 * s.timber) * s.ash);
  }
  return rgb + (1.0 - cover) * (s.albedo * light + s.glow);
}

// ---- Sparks ----

const MARKS: u32 = 7u;
const SLOT: u32 = 48u;
const HEAD: u32 = 16u;
const SPARK_COUNT: u32 = 256u;
const SPLASHES: u32 = 96u;
const WATER_GLINT = vec4f(0.086, 0.143, 0.183, 0.90);
const COPPER_GLINT = vec4f(0.05, 0.21, 0.16, 0.90);
const AMBER_GLINT = vec4f(0.23, 0.055, 0.005, 0.98);

struct Streak {
  @builtin(position) pos: vec4f,
  @location(0) local: vec2f,
  @location(1) light: vec4f,
  @location(2) @interpolate(flat) curl: vec2f,
}

fn mark(at: u32, p: f32) -> vec4f {
  let i = min(u32(p), MARKS - 2u);
  let k = at + 16u + 4u * i;
  let lo = vec4f(SPARKS[k], SPARKS[k + 1u], SPARKS[k + 2u], SPARKS[k + 3u]);
  let hi = vec4f(SPARKS[k + 4u], SPARKS[k + 5u], SPARKS[k + 6u], SPARKS[k + 7u]);
  return mix(lo, hi, p - f32(i));
}

fn glint(vi: u32, p: vec2f, axis: vec2f, along: f32, radius: f32, light: vec4f) -> Streak {
  let q = 3.2 * (2.0 * vec2f(f32(vi & 1u), f32(vi >> 1u)) - 1.0);
  let xy = p / V.pitch + axis * (along * q.x) + vec2f(-axis.y, axis.x) * (radius * q.y);
  let pos = vec4f(2.0 * xy / vec2f(f32(V.w), f32(V.h)) - vec2f(0.0, 1.0), 0.0, 1.0);
  return Streak(pos, q, light, vec2f(0.0));
}

fn incoming(vi: u32, k: u32, s: u32, kind: f32) -> Streak {
  // The newest splash starts at this step's pick, even at zero blend.
  let aim = vec2f(SPARKS[k], SPARKS[k + 1u]);
  let t = min(1.0, (SPARKS[k + 4u] + V.alpha) / 8.0);
  let scatter = SPARKS[k + 5u];
  let shine = SPARKS[k + 6u];
  let loose = s >= 16u;
  var strength = select(1.0, 0.52, loose) * (0.36 + 0.64 * shine);
  // The brush is a short blue tongue with a hot moving tip. Water fans
  // out in fine threads, the heavier amber beads hang closer together.
  var source = vec2f(-0.174, 0.129);
  var bow = 0.026;
  var spread = select(0.003, 0.016, loose);
  var span = select(0.008, 0.0035, loose);
  var width = 0.00086;
  var light = WATER_GLINT;
  if (kind == 2.0) {
    source = vec2f(-0.140, 0.155);
    bow = 0.030;
    // Keep a continuous dark edge against the flame. Fine glints break
    // into shorter beads as the stream stretches near the wood.
    spread = select(0.0015, 0.0045, loose);
    width = select(0.0031, 0.00115, loose);
    span = select(0.0105, 0.006 - 0.0026 * smoothstep(0.65, 0.95, t), loose);
    strength = select(1.0, 0.26 + 0.74 * shine, loose);
    light = select(vec4f(0.027, 0.006, 0.0005, 1.0), vec4f(0.56, 0.10, 0.01, 1.0), loose);
  } else if (kind == 3.0) {
    source = vec2f(-0.066, 0.037);
    bow = 0.003;
    spread *= 0.48;
    span *= 1.0 - 0.52 * t;
    width = select(0.002, 0.004, loose);
    light = mix(vec4f(0.008, 0.061, 0.18, 0.28), vec4f(1.5, 0.87, 0.26, 0.0), smoothstep(0.54, 1.0, t));
  } else if (kind == 5.0) {
    // A pinch of dry grains from above.
    source = vec2f(-0.052, 0.168);
    bow = 0.004;
    spread = 0.011;
    span = 0.0012;
    light = COPPER_GLINT;
  }
  // Bend each strand back to the exact pick. Stretch along its tangent.
  let bend = vec2f(spread * scatter, bow + 0.6 * spread * scatter);
  let p = aim + (1.0 - t) * (source + 4.0 * t * bend);
  if (kind == 1.0) {
    // Let the outer strands catch the fire while the centre stays cool.
    let uv = p / (V.cell * vec2f(f32(V.nx), f32(V.ny))) + vec2f(0.5, 0.0);
    let lit = smoothstep(0.008, 0.045, light_at(far0, uv));
    let rim = smoothstep(0.35, 0.95, abs(scatter));
    let silver = mix(vec3f(0.06, 0.105, 0.17), vec3f(0.19, 0.185, 0.18), rim);
    light = vec4f(mix(0.55 * WATER_GLINT.rgb, silver, lit), 1.0);
    // Keep the flame from washing through the middle of the stream.
    if (!loose) { strength = mix(strength, 1.0, 0.75 * lit); }
  }
  let axis = normalize(source + 4.0 * (2.0 * t - 1.0) * bend);
  let radius = max(0.54, width * (0.66 + 0.6 * shine) / V.pitch);
  let along = max(radius, span * (0.6 + shine) / V.pitch);
  let fade = smoothstep(0.10, 0.38, t) * (1.0 - smoothstep(0.96, 1.0, t));
  return glint(vi, p, axis, along, radius, light * (fade * strength));
}

// Unlike the tumbling flakes, a splash needs only the last step's travel.
fn drop(vi: u32, s: u32) -> Streak {
  let k = HEAD + SPARK_COUNT * SLOT + 8u * s;
  let kind = SPARKS[k + 7u];
  var out: Streak;
  if (kind == 0.0) {
    out.pos = vec4f(2.0, 2.0, 0.0, 1.0);
    return out;
  }
  if (s >= SPLASHES) { return incoming(vi, k, s - SPLASHES, abs(kind)); }
  let v = vec2f(SPARKS[k + 2u], SPARKS[k + 3u]);
  let p = vec2f(SPARKS[k], SPARKS[k + 1u]) - (1.0 - V.alpha) * V.dt * v;
  // Fade on the same display fraction as the travel, also after release.
  let left = max(0.0, SPARKS[k + 5u] - V.alpha * SPARKS[k + 6u]);
  var radius = max(0.52, SPARKS[k + 4u] / V.pitch);
  let speed = length(v);
  // Keep the quick water glints short so they don't form spokes at impact.
  var blur = select(0.0016, 0.0036, kind == 2.0) * speed / V.pitch;
  var light = WATER_GLINT;
  if (kind == 2.0) { light = AMBER_GLINT; }
  if (kind == 5.0) { light = COPPER_GLINT; }
  if (kind == 3.0) { light = vec4f(1.50, 0.31, 0.014, 0.0) * left; }
  if (kind == 4.0) {
    // The mist carries the hot share of the splash in place of a drop radius.
    let steam = SPARKS[k + 4u];
    let uv = p / (V.cell * vec2f(f32(V.nx), f32(V.ny))) + vec2f(0.5, 0.0);
    let lamp = light_at(far0, uv);
    let scattered = vec3f(0.015, 0.014, 0.013) * (lamp / (0.002 + lamp));
    blur = 0.027 * speed / V.pitch;
    radius = (0.004 + 0.0035 * steam) * (1.0 + 2.4 * (1.0 - left)) / V.pitch;
    light = vec4f(scattered, 0.063) * (steam * 4.0 * left * (1.0 - left));
  }
  let axis = select(vec2f(1.0, 0.0), v / max(speed, 0.0001), speed > 0.0001);
  let along = sqrt(radius * radius + blur * blur);
  out = glint(vi, p, axis, along, radius, light * (smoothstep(0.0, 0.5, left) * radius / along));
  if (kind == 4.0) {
    // Vary the fold by slot and let it turn as the wisp spreads. Ease it
    // out as the air stalls, when the travel axis can reverse in one step.
    let turn = 0.43 * f32(s * s) + SPARKS[k + 4u] + 2.4 * (1.0 - left);
    let pull = smoothstep(0.0, 0.3, speed);
    out.local.y *= 1.0 + 1.4 * pull;
    out.curl = pull * vec2f(3.4 * sin(turn), 2.9 * cos(turn));
  }
  return out;
}

@vertex
fn streak_vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) s: u32) -> Streak {
  if (s >= SPARK_COUNT) { return drop(vi, s - SPARK_COUNT); }
  let at = HEAD + s * SLOT;
  let kind = SPARKS[at + 14u];
  var out: Streak;
  if (kind == 0.0) {
    out.pos = vec4f(2.0, 2.0, 0.0, 1.0);
    return out;
  }

  // Two intervals span a solver step. Expose only the last 2.5 ms of travel.
  let head = f32(MARKS - 1u) - 2.0 * (1.0 - V.alpha);
  let m = mark(at, head);
  let travel = (m.xy - mark(at, head - 0.3).xy) / V.pitch;
  let size = SPARKS[at + 4u] / V.pitch;
  let axis = vec2f(cos(m.w), sin(m.w));
  let face = mix(1.0, axis.x * axis.x, SPARKS[at + 11u]);

  // Add the variances of the turning flake, its motion and the pixel filter.
  // Factor the resulting ellipse into two vectors for a single soft quad.
  let flake = 0.56 * size * axis;
  let blur = travel / sqrt(12.0);
  let variance = 0.19 + 0.026 * size * size + flake * flake + blur * blur;
  let x = sqrt(variance.x);
  let shear = (flake.x * flake.y + blur.x * blur.y) / x;
  let y = sqrt(variance.y - shear * shear);
  let q = 3.8 * (2.0 * vec2f(f32(vi & 1u), f32(vi >> 1u)) - 1.0);
  let p = m.xy / V.pitch - 0.5 * travel + vec2f(x, shear) * q.x + vec2f(0.0, y) * q.y;
  out.pos = vec4f(2.0 * p / vec2f(f32(V.w), f32(V.h)) - vec2f(0.0, 1.0), 0.0, 1.0);
  out.local = q;
  if (kind == 2.0) {
    // Ash reflects the surrounding fire and briefly covers what is behind it.
    // Fade as it leaves and returns to the surface, or disperses aloft.
    let uv = m.xy / (V.cell * vec2f(f32(V.nx), f32(V.ny))) + vec2f(0.5, 0.0);
    let lamp = light_at(far0, uv);
    let dust = vec3f(1.0, 0.76, 0.53) * (2.1 * lamp / (1.0 + 13.0 * lamp));
    let fade = smoothstep(0.0, 0.034, m.y - SPARKS[at + 8u]) * smoothstep(0.0, 0.48, m.z);
    let cover = min(0.75, 0.14 * size * size / (x * y));
    out.light = vec4f(dust, 1.0) * (cover * face * fade);
    return out;
  }
  // Keep the smallest coals visible. Limit their radiance before the turn
  // so even a hot flake dims edge-on and blooms only with the scene.
  let color = soot_color(m.z);
  let light = color * (14.0 * max(size, 0.5) * max(size, 1.0) / (x * y));
  out.light = vec4f(face * light / (1.0 + 0.055 * light.r), 0.0);
  return out;
}

@fragment
fn streak_fs(in: Streak) -> @location(0) vec4f {
  var q = in.local;
  if (any(in.curl != vec2f(0.0))) {
    // Bend across the flow, flattening the tails inside the quad.
    q.y -= q.x * (q.x * in.curl.x + in.curl.y) / (1.0 + q.x * q.x);
  }
  return in.light * exp(-0.5 * dot(q, q));
}
