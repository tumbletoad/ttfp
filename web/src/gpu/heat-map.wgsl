// The same plane the thermometer samples, in kelvins above room temperature.
@group(0) @binding(23) var<storage, read> gas_grid: array<f32>;

// Match the legend in 350 K steps from 300 K to 1700 K. Display colors, not radiance.
fn heat_color(kelvin: f32) -> vec3f {
  let stops = array(vec3f(23, 49, 111), vec3f(128, 44, 170), vec3f(226, 60, 78),
    vec3f(255, 156, 35), vec3f(255, 251, 198));
  let t = clamp((kelvin - AMBIENT) / 350.0, 0.0, 4.0);
  let i = min(u32(t), 3u);
  return mix(stops[i], stops[i + 1u], t - f32(i)) / 255.0;
}

@fragment
fn heat_map(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let p = vec2i(pos.xy);
  let g = grid_at(pos);
  let c = textureLoad(surf_c, p, 0);
  let b = textureLoad(surf_b, p, 0);
  if (c.y < 0.0) {
    let t = along(b.z);
    let k = 1u + 3u * owner_of(c.y) + u32(t.x);
    let temp = mix(wood[k].x, wood[k + 1u].x, t.y);
    // Keep the grain visible even where two logs have reached the same temperature.
    let bark = textureLoad(surf_a, p, 0);
    let relief = 0.70 + 0.18 * b.y + 0.12 * saturate(8.0 * bark.g);
    return vec4f(heat_color(temp) * relief, 1.0);
  }
  if (c.x >= -2.0 && c.x <= -1.0) {
    let at = vec2f(g.x + (-c.x - 1.5) * COAL_SPREAD / V.cell, BED_MIDDLE / V.cell);
    let temp = therm_at(at);
    let offset = c.w - floor((c.w + 640.0) / 1024.0) * 1024.0;
    return vec4f(heat_color(temp + offset * saturate((temp - AMBIENT) / 800.0)), 1.0);
  }
  // Air fades to black as it cools, so cold wood remains distinct from the room.
  // Match the probe exactly where a pixel center falls between two cells.
  let x = (2 * p.x + 1 - i32(V.w)) * i32(V.ny) + i32(V.nx * V.h);
  let y = (2u * (V.h - u32(p.y)) - 1u) * V.ny;
  if (x < 0 || u32(x) >= 2u * V.nx * V.h) { return vec4f(0.0, 0.0, 0.0, 1.0); }
  let ij = vec2u(u32(x), y) / (2u * V.h);
  let rise = gas_grid[V.heat + ij.y * V.nx + ij.x];
  return vec4f(heat_color(AMBIENT + rise) * smoothstep(0.0, 170.0, rise), 1.0);
}
