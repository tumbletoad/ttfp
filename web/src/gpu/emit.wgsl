// Soot glows by its temperature and covers what is behind it by its density, and the
// flame front adds the faint blue of burning gas. Solid cells next to the air take on
// the light beside them, so the flames do not fade toward the wood between cells:
// the hearth's own edges, drawn finer, hide them again.

@group(0) @binding(1) var<storage, read> F: array<f32>;
@group(0) @binding(2) var<storage, read> SOOT: array<vec4f>;
@group(0) @binding(3) var flame: texture_storage_2d<rgba16float, write>;

fn emission(k: u32) -> vec4f {
  let t = AMBIENT + F[V.heat + k];
  let cover = 1.0 - exp(-OPACITY * F[V.soot + k]);
  let root = min(F[V.rel + k] * F[V.scalars] / ROOT_RELEASE, 1.0);
  let front = FRONT_LIGHT * F[V.burn + k] * root * (1.0 - cover);
  return vec4f(cover * soot_color(&SOOT, t) + front * V.front.rgb, cover);
}

const RIM: i32 = 3;
/** Share of a glowing surface's light the hearth sees from a cell of embers or char. */
const EMBER_SHARE: f32 = 0.4;

@group(0) @binding(4) var aux: texture_storage_2d<rgba16float, write>;
@group(0) @binding(5) var<storage, read_write> THERM: array<f32>;
@group(0) @binding(6) var aux_soft: texture_2d<f32>;
@group(0) @binding(7) var near_tex: texture_2d<f32>;
@group(0) @binding(8) var lin: sampler;

@compute @workgroup_size(8, 8)
fn emit(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  let nx = V.nx;
  if (i >= nx || j >= V.ny) { return; }
  let k = j * nx + i;
  var e = vec4f(0.0);
  let open = F[V.air + k] > 0.0;
  var near_air = open;
  if (open) {
    e = emission(k);
  } else {
    // The flames' edges are drawn from the hearth, finer than the cells, a little way
    // over the wood. The cells of wood that close to the air take on its light.
    var total = 0.0;
    for (var dj = -RIM; dj <= RIM; dj++) {
      for (var di = -RIM; di <= RIM; di++) {
        let x = i32(i) + di;
        let y = i32(j) + dj;
        if (x < 0 || y < 0 || x >= i32(nx) || y >= i32(V.ny)) { continue; }
        let n = u32(y) * nx + u32(x);
        if (F[V.air + n] > 0.0) {
          let w = 1.0 / f32(di * di + dj * dj);
          e += w * emission(n);
          total += w;
          near_air = near_air || (abs(di) <= 2 && abs(dj) <= 2);
        }
      }
    }
    e /= max(total, 1e-6);
  }
  textureStore(flame, vec2u(i, j), e);
  // What the surface's heat answers to: the air passing it and the gas's heat, both
  // only where there is air, and the light of glowing embers and char at the surface.
  let mu = F[V.mu + j * (nx + 1u) + i] + F[V.mu + j * (nx + 1u) + i + 1u];
  let mv = F[V.mv + j * nx + i] + F[V.mv + (j + 1u) * nx + i];
  let a = select(0.0, 1.0, open);
  var glow = 0.0;
  if (!open && near_air) { glow = EMBER_SHARE * dot(soot_color(&SOOT, THERM[k]), LUMA); }
  textureStore(aux, vec2u(i, j), vec4f(a * 0.5 * length(vec2f(mu, mv)), a * F[V.heat + k], a, glow));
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
const COLD_CHAR: f32 = 750.0;
/** Wood above the bed burns cooler than the embers: its char glows where the flames heat it. */
const WOOD_COOL: f32 = 220.0;
const BED_SURFACE: f32 = 0.1;
const FIRE_EDGE: f32 = 0.08;

@compute @workgroup_size(8, 8)
fn thermal(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  if (i >= V.nx || j >= V.ny) { return; }
  let uv = (vec2f(f32(i), f32(j)) + 0.5) / vec2f(f32(V.nx), f32(V.ny));
  let a = textureSampleLevel(aux_soft, lin, uv, 0.0);
  let air = max(a.z, 0.02);
  let inflow = F[V.gust + V.nx + i];
  let oxygen = sqrt(max(a.x / air, 0.0) / TOO_STILL) + FRONT_AIR * inflow;
  let burning = SMOULDER.x + SMOULDER.y * oxygen / (oxygen + 0.6);
  let rad = max(textureSampleLevel(near_tex, lin, uv, 0.0).r, 0.0);
  let gas = AMBIENT + a.y / air;
  let wood = smooth01(((f32(j) + 0.5) * V.cell - BED_SURFACE) / 0.01);
  let fire = burning - WOOD_COOL * wood + LICK * min(rad, 1.0) + GAS_SHARE * max(gas - burning, 0.0);
  let x = (f32(i) + 0.5 - 0.5 * f32(V.nx)) * V.cell;
  let lit = smooth01((V.reach - abs(x)) / FIRE_EDGE);
  let k = j * V.nx + i;
  THERM[k] += (mix(COLD_CHAR, fire, lit) - THERM[k]) * V.therm_rate;
}
