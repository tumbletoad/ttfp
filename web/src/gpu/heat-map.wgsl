// The same plane the thermometer samples, in kelvins above room temperature.
@group(0) @binding(23) var<storage, read> gas_grid: array<f32>;
// The part of the picture in the window, as in the tone pass, with the pixels of the window and of an arrow's tile.
struct Part { light: vec4f, corner: vec2f, step: vec2f, window: vec2f, tile: f32 }
@group(0) @binding(24) var<uniform> part: Part;

// Match the legend in 350 K steps from 300 K to 1700 K. Display colors, not radiance.
fn heat_color(kelvin: f32) -> vec3f {
  let stops = array(vec3f(23, 49, 111), vec3f(128, 44, 170), vec3f(226, 60, 78),
    vec3f(255, 156, 35), vec3f(255, 251, 198));
  let t = clamp((kelvin - AMBIENT) / 350.0, 0.0, 4.0);
  let i = min(u32(t), 3u);
  return mix(stops[i], stops[i + 1u], t - f32(i)) / 255.0;
}

/** The pixel of the whole picture behind a pixel of the window. */
fn behind(seen: vec2f) -> vec2f {
  return (part.corner + seen * part.step) * vec2f(f32(V.w), f32(V.h));
}

@fragment
fn heat_map(@builtin(position) seen: vec4f) -> @location(0) vec4f {
  let p = vec2i(behind(seen.xy));
  let g = grid_at(vec4f(vec2f(p) + 0.5, seen.zw));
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

// Each arrow follows the projected flow that carries a spark at its centre.
struct Arrow {
  @builtin(position) pos: vec4f,
  @location(0) local: vec2f,
  @location(1) extent: f32,
  @location(2) strength: f32,
}

@vertex
fn air_at(@builtin(vertex_index) corner: u32, @builtin(instance_index) index: u32) -> Arrow {
  let step = u32(part.tile);
  let size = vec2u(part.window);
  let count = max(vec2u(1u), size / step);
  let tile = vec2u(index % count.x, index / count.x);
  let origin = 0.5 * vec2f(size) + (vec2f(tile) + 0.5 - 0.5 * vec2f(count)) * f32(step);
  let g = grid_at(vec4f(behind(origin), 0.0, 1.0));
  if (g.x < 0.0 || g.x >= f32(V.nx)) { return Arrow(); }
  let k = u32(g.x) + u32(g.y) * V.nx;
  let v = vec2f(gas_grid[V.mu + k], -gas_grid[V.mv + k]);
  let speed = length(v);
  if (speed < 0.05) { return Arrow(); }
  let d = v / speed;
  // Show the usual range linearly. A blast still needs to fit inside its tile.
  let extent = 0.09 + 0.30 * min(speed / 2.0, 1.0);
  let q = (vec2f(f32(corner & 1u), f32(corner >> 1u)) - 0.5) * vec2f(2.0 * extent + 0.2, 0.42);
  let pixel = origin + f32(step) * (d * q.x + vec2f(-d.y, d.x) * q.y);
  return Arrow(vec4f((pixel / vec2f(size) - 0.5) * vec2f(2.0, -2.0), 0.0, 1.0),
    q, extent, smoothstep(0.05, 0.55, speed));
}

@fragment
fn arrow(a: Arrow) -> @location(0) vec4f {
  let shaft = vec2f(max(0.0, abs(a.local.x) - a.extent), a.local.y);
  let tip = vec2f(a.extent - a.local.x, abs(a.local.y));
  let wing = tip - vec2f(clamp(0.5 * (tip.x + tip.y), 0.0, 0.09));
  let dist = min(length(shaft), length(wing));
  let edge = 0.5 / part.tile;
  let ink = max(0.017, edge);
  // A dark rim against bright flames, a pale centre against the cool room.
  let white = 1.0 - smoothstep(ink - edge, ink + edge, dist);
  let alpha = (1.0 - smoothstep(ink + 0.017 - edge, ink + 0.017 + edge, dist)) * 0.91 * a.strength;
  return vec4f(vec3f(white) * alpha, alpha);
}
