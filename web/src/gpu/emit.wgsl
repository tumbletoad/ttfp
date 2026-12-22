@group(0) @binding(1) var<storage, read_write> F: array<f32>;
@group(0) @binding(2) var<storage, read> SOOT: array<vec4f>;
@group(0) @binding(3) var flame: texture_storage_2d<rgba16float, write>;
@group(0) @binding(4) var aux: texture_storage_2d<rgba16float, write>;
@group(0) @binding(5) var<storage, read_write> THERM: array<f32>;
@group(0) @binding(6) var aux_soft: texture_2d<f32>;
@group(0) @binding(7) var near_tex: texture_2d<f32>;
@group(0) @binding(8) var lin: sampler;
@group(0) @binding(9) var gas3: texture_3d<f32>;
@group(0) @binding(10) var flow3: texture_3d<f32>;
@group(0) @binding(11) var hearth: texture_2d<f32>;
@group(0) @binding(12) var near_out: texture_storage_2d<rgba16float, write>;
@group(0) @binding(13) var stop_out: texture_storage_2d<rgba16float, write>;
@group(0) @binding(14) var stop_in: texture_2d<f32>;
@group(0) @binding(15) var material: texture_2d<f32>;
@group(0) @binding(16) var old_stop: texture_2d<f32>;
@group(0) @binding(19) var<storage, read> sparks: array<f32>;

// Copper salt: its vapour in the flames, then the grains still lying where they fell.
// Two copies take turns. The cells keep their own size and place, centered on the hearth,
// so the salt outlasts a change of quality or window.
@group(0) @binding(20) var<storage, read_write> SALT: array<vec2f>;
// Copper chloride glows blue in the rich heart of a flame. Where air reaches it the
// hydroxide takes over with its green.
const COPPER_BLUE = vec3f(0.04, 0.30, 1.35);
const COPPER_GREEN = vec3f(0.02, 1.0, 0.30);
const SALT_CELLS = vec2u(1024u, 192u);
const SALT_CELL: f32 = VIEW_HEIGHT / 192.0;

fn vapour_at(at: vec2f, copy: u32) -> f32 {
  let n = SALT_CELLS;
  let p = clamp(at / SALT_CELL + vec2f(0.5 * f32(n.x), 0.0) - 0.5, vec2f(0.0), vec2f(n) - 1.001);
  let i = vec2u(p);
  let f = p - vec2f(i);
  let k = (copy * n.y + i.y) * n.x + i.x;
  return mix(mix(SALT[k].x, SALT[k + 1u].x, f.x), mix(SALT[k + n.x].x, SALT[k + n.x + 1u].x, f.x), f.y);
}

@compute @workgroup_size(8, 8)
fn season(@builtin(global_invocation_id) id: vec3u) {
  let cells = SALT_CELLS.x * SALT_CELLS.y;
  let now = u32(V.salt.w) - 1u;
  let i = id.y * SALT_CELLS.x + id.x;
  let at = (vec2f(id.xy) + 0.5 - vec2f(0.5 * f32(SALT_CELLS.x), 0.0)) * SALT_CELL;
  let light = vec2i(floor(at / V.cell + vec2f(0.5 * f32(V.nx), 0.0)));
  // The light has already projected how the hot gas moves across the picture. Beyond it,
  // where a narrow window crops the fire, the grains burn away all the same.
  var hot = 1.0;
  var flow = vec2f(0.0);
  if (light.x >= 0 && light.x < i32(V.nx)) {
    let k = u32(light.y) * V.nx + u32(light.x);
    hot = smoothstep(200.0, 700.0, F[V.heat + k]);
    flow = vec2f(F[V.mu + k], F[V.mv + k]);
  }
  var vapour = vapour_at(at - V.dt * flow, 1u - now) * (1.0 - 0.5 * V.dt);
  var grains = SALT[(1u - now) * cells + i].y;
  let d = at - V.salt.xy;
  grains = min(1.0, grains + V.salt.z * exp(-dot(d, d) / (0.035 * 0.035)));
  vapour = max(vapour, hot * min(1.0, 3.0 * grains));
  grains *= 1.0 - V.dt * (0.008 + 0.03 * hot);
  SALT[now * cells + i] = vec2f(vapour, grains);
}

// Each light cell overlaps several surface pixels. Keep the two depths at
// silhouettes so the composite can select by the pixel's own surface.
fn stops_at(uv: vec2f) -> vec4f {
  let dims = vec2f(textureDimensions(hearth));
  let p = vec2f((uv.x - 0.5) * f32(V.nx) / f32(V.ny), 1.0 - uv.y) * dims.y + vec2f(0.5 * dims.x, 0.0);
  var near = 0.0;
  var far = 1.0;
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let q = vec2i(p + vec2f(f32(i), f32(j)) * (0.62 * dims.y / f32(V.ny)));
      let hit = textureLoad(hearth, clamp(q, vec2i(0), vec2i(dims) - 1), 0).a;
      near = max(near, hit);
      far = min(far, hit);
    }
  }
  let center = clamp(vec2i(p), vec2i(0), vec2i(dims) - 1);
  let surface = textureLoad(material, center, 0);
  // Wood is -1, a coal its glowing share, anything else 0.
  let bed = select(select(0.0, surface.z, surface.x < 0.0), -1.0, surface.y < 0.0);
  return vec4f(near, far, textureLoad(hearth, center, 0).a, bed);
}

// One-based tile origin for an intervening draw. Zero means the full fixed step.
fn cell_at(local: vec3u) -> vec3u {
  return local + vec3u(8u * (max(V.preview, vec2u(1u)) - 1u), 0u);
}

@compute @workgroup_size(8, 8)
fn lay_stops(@builtin(global_invocation_id) local: vec3u) {
  let id = cell_at(local);
  let uv = (vec2f(id.xy) + 0.5) / vec2f(f32(V.nx), f32(V.ny));
  var stop = stops_at(uv);
  if (V.preview.x != 0u) {
    // When the wood catches up it clears gas. Remember which rays the
    // preview moved so their old light sees the cleared gas too.
    let before = textureLoad(old_stop, id.xy, 0);
    // The hearth holds 8-bit depths. The saved stops are half floats.
    if (before.z < 0.0 || any(abs(stop.xy - before.xy) > vec2f(0.5 / 255.0))) { stop.z = -1.0; }
  }
  textureStore(stop_out, id.xy, stop);
}

@compute @workgroup_size(8, 8)
fn reveal(@builtin(global_invocation_id) local: vec3u) {
  let id = cell_at(local);
  let stop = textureLoad(stop_in, id.xy, 0).xy;
  let before = textureLoad(old_stop, id.xy, 0);
  if (any(stop != before.xy) || (V.preview.x == 0u && before.z < 0.0)) {
    let uv = (vec2f(id.xy) + 0.5) / vec2f(f32(V.nx), f32(V.ny));
    project_light(id.xy, uv, stop);
  }
}

struct Front { heat: f32, burned: f32, flow: vec2f, light: f32, moment: f32 }

// Project both instants through the same silhouette. Only the new one drives the fire.
fn project_light(p: vec2u, uv: vec2f, stop: vec2f) -> Front {
  let layers = i32(textureDimensions(gas3).z);
  let distance = length(vec2f(1.0, SLANT)) * SPAN_Z / f32(layers);
  var rad = vec4f(0.0);
  var moment = 0.0;
  var condensate = 0.0;
  var near = vec4f(0.0);
  var heat = 0.0;
  var burned = 0.0;
  var flow = vec2f(0.0);
  var weight = 0.0;
  var copper = 0.0;
  if (V.salt.w > 0.0) {
    copper = vapour_at((uv - vec2f(0.5, 0.0)) * vec2f(f32(V.nx), f32(V.ny)) * V.cell, u32(V.salt.w) - 1u);
  }
  for (var layer = layers - 1; layer >= 0; layer--) {
    let fraction = (f32(layer) + 0.5) / f32(layers);
    let z = WALL + fraction * SPAN_Z;
    let q = vec3f(uv.x, uv.y + SLANT * z / VIEW_HEIGHT, fraction);
    let thickness = clamp(0.5 + (fraction - stop.y) * f32(layers), 0.0, 1.0);
    if (thickness <= 0.0) { break; }
    // The part of an oblique ray above the grid sees no more gas.
    let inside = clamp((1.0 - q.y) * f32(textureDimensions(gas3).y) + 0.5, 0.0, 1.0);
    let s = textureSampleLevel(gas3, lin, q, 0.0) * inside;
    heat = max(heat, s.x);
    burned += thickness * s.w;
    if ((layer & 1) == 1) {
      let w = thickness * (15.0 + s.x * s.x * 0.001);
      let v = textureSampleLevel(flow3, lin, q, 0.0).xyz;
      flow += w * vec2f(v.x, v.y - SLANT * v.z);
      weight += w;
    }
    // Thin the optical path where gas escapes through the open top.
    let path = distance * smoothstep(0.0, 0.09, (1.0 - q.y) * VIEW_HEIGHT);
    if (stop.x == 0.0) {
      // Some unburned vapour can condense as it falls below the reaction
      // range. Leave dilute air and gas already rich in soot clear.
      let cool = saturate((520.0 - s.x) / 290.0);
      condensate += path * cool * max(0.0, s.y - 0.0015 - 64.0 * s.z);
    }
    if (s.x > 320.0) {
      let a = 1.0 - exp(-79.0 * path * thickness * s.z);
      // The soot to fuel ratio picks out folds in the gas. Keep a minimum
      // width in dilute tips and let optically thick cores keep their heat.
      let balance = s.z - 0.43 * s.y;
      let width = 0.008 + 0.06 * s.y;
      let sheet = width * width / (width * width + balance * balance);
      let rise = 120.0 * sheet - 62.0 * smoothstep(-0.09, -0.02, balance);
      let color = soot_color(AMBIENT + s.x + rise * saturate(2.0 - 8.0 * a));
      // Blue shows at the root of a fresh jet before much soot forms.
      let clean = saturate((s.x - 660.0) / 150.0) * saturate(1.0 - 120.0 * s.z);
      let jet = clean * smoothstep(0.5, 1.5, s.w) * smoothstep(BED_SURFACE, BED_SURFACE + 0.04, q.y * VIEW_HEIGHT);
      let front = (FRONT_LIGHT + 0.034 * jet) * s.w * thickness * path / FUEL_DEPTH;
      var light = a * color + front * V.front.rgb;
      if (copper > 0.0) {
        // The salt's own light needs the hottest gas and shows best where there is little soot.
        let salted = copper * smoothstep(620.0, 1150.0, s.x);
        light = light * (1.0 - 0.72 * salted)
          + 4.0 * salted * path * thickness * mix(COPPER_GREEN, COPPER_BLUE, smoothstep(0.01, 0.12, s.y));
      }
      let part = (1.0 - rad.a) * vec4f(light, a);
      moment += z * dot(part.rgb, LUMA);
      let visible = clamp(0.5 + (fraction - stop.x) * f32(layers), 0.0, 1.0);
      near += part * (visible / thickness);
      rad += part;
    }
  }
  textureStore(flame, p, rad);
  // Open air has no second stop. A negative alpha there carries the
  // thin condensate separately from the flame and its light pyramid.
  if (stop.x == 0.0) { near.a = -0.16 * condensate / (condensate + 0.00020); }
  textureStore(near_out, p, near);
  return Front(heat, burned, flow / max(weight, 1.0), dot(rad.rgb, LUMA), moment);
}

@compute @workgroup_size(8, 8)
fn emit(@builtin(global_invocation_id) local: vec3u) {
  let id = cell_at(local);
  let i = id.x;
  let j = id.y;
  let k = j * V.nx + i;
  let uv = (vec2f(id.xy) + 0.5) / vec2f(f32(V.nx), f32(V.ny));
  let stop = textureLoad(stop_in, id.xy, 0);
  let ray = project_light(id.xy, uv, stop.xy);
  if (V.preview.x != 0u) { return; }
  F[V.heat + k] = ray.heat;
  F[V.burn + k] = ray.burned;
  F[V.light + k] = ray.light;
  F[V.mu + k] = ray.flow.x;
  F[V.mv + k] = ray.flow.y;
  // Sparks start where a flame takes hold or a visible coal glows.
  let surface = stop.z > 0.0;
  let lit = smooth01((V.reach - abs((uv.x - 0.5) * f32(V.nx) * V.cell)) / FIRE_EDGE);
  F[V.emb + k] = max(stop.w, 0.0) * lit * smoothstep(850.0, 1100.0, THERM[k]);
  // Near coals and stone catch a spark. It is drawn in front of wood, so there it flies on.
  F[V.air + k] = select(0.0, 1.0, !surface || stop.z < 0.7 || stop.w < 0.0 || ray.heat > 320.0);
  let glow = select(0.0, 0.17, surface) * dot(soot_color(THERM[k]), LUMA);
  textureStore(aux, id.xy, vec4f(length(ray.flow), ray.heat, ray.moment, glow));
}

// The step's taps and landings, before the sparks consume them. Only a
// strike near the coals reaches them, and overlapping blows share the same dust.
fn scuff(p: vec2f, seam: f32) -> f32 {
  var amount = 0.0;
  for (var i = 4u; i < 16u; i += 3u) {
    let force = sparks[i + 2u];
    if (force == 0.0) { break; }
    // A fingertip reaches less powder than a piece of wood.
    let radius = select(0.08, 0.04, force < 0.0);
    let d = p - vec2f(sparks[i], sparks[i + 1u]);
    var push = 0.30 * abs(force);
    // The glowing seams between flakes hold little loose powder.
    if (force < 0.0) { push *= 1.0 - 0.8 * smoothstep(0.02, 0.18, seam); }
    amount = max(amount, push * (1.0 - smoothstep(0.0, radius * radius, dot(d, d))));
  }
  return amount;
}

// The heat of the wood, the char and the embers at their surface. It climbs toward the
// temperature the air reaching it lets it burn at, since char glows only as fast as
// oxygen reaches it: the air passing in the picture, and the room air the chimney draws
// in through the open front, gusts and all, plus what the flames give it by their light and the gas by its
// heat, and it gets there over a couple of seconds. So the embers breathe with the
// gusts and the char brightens slowly under a flame and dims after it, unevenly, from
// the flow itself.
const TOO_STILL: f32 = 0.3;
/** Oxygen the room air drawn in through the open front brings to every face that looks out, in steady air. */
const FRONT_AIR: f32 = 0.8;
const SMOULDER: vec2f = vec2f(1100.0, 280.0);
const LICK: f32 = 260.0;
const GAS_SHARE: f32 = 0.15;
/** Wood above the bed burns cooler than the embers: its char glows where the flames heat it. */
const WOOD_COOL: f32 = 220.0;
const FIRE_EDGE: f32 = 0.08;

@compute @workgroup_size(8, 8)
fn thermal(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  if (i >= V.nx || j >= V.ny) { return; }
  let uv = (vec2f(f32(i), f32(j)) + 0.5) / vec2f(f32(V.nx), f32(V.ny));
  let a = textureSampleLevel(aux_soft, lin, uv, 0.0);
  let inflow = F[V.gust + i];
  let oxygen = sqrt(max(a.x, 0.0) / TOO_STILL) + FRONT_AIR * inflow;
  let burning = SMOULDER.x + SMOULDER.y * oxygen / (oxygen + 0.6);
  let height = (f32(j) + 0.5) * V.cell;
  let bed = 1.0 - smoothstep(BED_TOP - 0.012, BED_SURFACE, height);
  // Sample above the coals to limit how much their own glow reheats them.
  let above = uv + vec2f(0.0, bed * 0.075 / VIEW_HEIGHT);
  let rad = max(textureSampleLevel(near_tex, lin, above, 0.0).r, 0.0);
  let gas = AMBIENT + a.y;
  let wood = smooth01((height - BED_SURFACE) / 0.01);
  let coal = -30.0 + 72.0 * smoothstep(0.003, 0.034, rad) + 55.0 * (inflow - 1.0);
  let flame = burning - WOOD_COOL * wood + LICK * min(rad, 1.0) + GAS_SHARE * max(gas - burning, 0.0);
  let fire = mix(flame, burning + coal, bed);
  let x = (f32(i) + 0.5 - 0.5 * f32(V.nx)) * V.cell;
  let lit = smooth01((V.reach - abs(x)) / FIRE_EDGE);
  let k = j * V.nx + i;
  // The bank follows the gust row in the projection buffer. The surface
  // still breathes with the draft as the underlying coals slowly cool.
  let bank = F[V.gust + V.nx + i];
  THERM[k] += (mix(AMBIENT, fire, lit * bank) - THERM[k]) * V.therm_rate;
  if (j >= ash_row() && j < ash_row() + V.ny / 4u) {
    // Wood shelters the flakes. A gust can clear them in a second,
    // then the burning coals take several seconds to grow a new skin.
    let sweep = smoothstep(0.09, 0.62, a.x + 0.65 * (inflow - 1.0));
    let settle = 0.045 + 0.18 * smoothstep(980.0, 1340.0, THERM[k]);
    let cells = V.nx * V.ny;
    let index = cells + k - ash_row() * V.nx;
    // Spread a blow over the following fraction of a second to avoid a flash.
    let surface = textureLoad(stop_in, id.xy, 0).w;
    let kick = max(THERM[index + cells / 4u], scuff(vec2f(x, height), surface));
    THERM[index + cells / 4u] = max(0.0, 0.90 * kick - 0.001);
    let sheltered = surface < 0.0;
    // The updraft weakens on cooling coals. Disturbing the surface
    // directly still lifts the powder after the fire has died down.
    let draft = mix(0.08, 1.3, smoothstep(840.0, 1220.0, THERM[k]));
    let lift = kick + draft * sweep * select(1.0, 0.15, sheltered);
    let bare = THERM[index];
    THERM[index] = bare + V.dt * ((1.0 - bare) * lift - bare * settle);
  }
}

// A change of grid keeps the wood hot at the same physical positions.
@group(0) @binding(16) var<uniform> old_size: vec2u;
@group(0) @binding(17) var<uniform> new_size: vec2u;
@group(0) @binding(18) var<storage, read> old_heat: array<f32>;

@compute @workgroup_size(8, 8)
fn carry_heat(@builtin(global_invocation_id) id: vec3u) {
  let relative = vec2f(id.xy) + 0.5 - vec2f(0.5 * f32(new_size.x), 0.0);
  let p = relative * (f32(old_size.y) / f32(new_size.y)) + vec2f(0.5 * f32(old_size.x), 0.0);
  var temp = AMBIENT;
  if (p.x >= 0.0 && p.x < f32(old_size.x)) {
    let prior = u32(p.y) * old_size.x + u32(p.x);
    temp = old_heat[prior];
    // Both quarter-height layers scale in the same proportion as the picture.
    if (id.y < new_size.y / 2u) {
      THERM[(new_size.y + id.y) * new_size.x + id.x] = old_heat[old_size.x * old_size.y + prior];
    }
  }
  // Newly visible coals have room air but no flame history.
  let k = id.y * new_size.x + id.x;
  let bank = SMOULDER.x + SMOULDER.y * FRONT_AIR / (FRONT_AIR + 0.6) - 30.0;
  THERM[k] = max(temp, min(bank, THERM[k]));
}
