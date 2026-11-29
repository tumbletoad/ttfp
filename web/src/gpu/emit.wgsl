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

@compute @workgroup_size(8, 8)
fn emit(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let j = id.y;
  let nx = V.nx;
  if (i >= nx || j >= V.ny) { return; }
  let k = j * nx + i;
  var e = vec4f(0.0);
  if (F[V.air + k] > 0.0) {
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
        }
      }
    }
    e /= max(total, 1e-6);
  }
  textureStore(flame, vec2u(i, j), e);
}
