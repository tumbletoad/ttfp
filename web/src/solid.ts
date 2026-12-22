import type { Log } from './scene';

const SPLIT = 2;
/** A fresh split: the two cleft faces meet in a ridge about half a radius from the grain axis. */
export const WEDGE = 16;
/** A fresh twig arches by BOW mean radii at its middle. Keep the hollow under its convex contact hull shallow. */
export const BENT = 32;
export const BOW = 0.45;
// A twig's bow reaches at most 1.25 times its size off the axis, as in log_bound in scene.wgsl.
export function bound({ ra, rb, girth: g, cuts }: Log) {
  const radius = 1.09 * Math.max(ra, rb) * Math.max(g[0], g[1], g[2], g[3]);
  return radius + (cuts & BENT ? 0.625 * BOW * (ra + rb) : 0);
}

const BARK = 0.995;
const polar = (a: number) => ({ x: Math.cos(a), y: Math.sin(a) });

/** Seed and orient the cuts as in timber in scene.wgsl. */
export function timber(l: Log, blocksKey: number) {
  const state = (Math.imul((l.source ?? l.grain) ^ blocksKey, 747796405) + 2891336453) >>> 0;
  const w = Math.imul((state >>> ((state >>> 28) + 4)) ^ state, 277803737);
  const seed = (w >>> 22) ^ w;
  const turn = 2.4 * ((seed & 1023) / 1024 - 0.42);
  const wedge = (l.cuts & WEDGE) !== 0;
  const split = wedge ? 0.02 + 0.08 * (seed >>> 22) / 1024 : (l.cuts & SPLIT ? 0.28 : 0.8) + 0.17 * (seed >>> 22) / 1024;
  return { roll: turn + (l.roll ?? 0), split, wedge, turn, seed };
}

/** A twig's bow in its section, in metres, as in timber in scene.wgsl. */
function bowOf(l: Log, { turn, seed }: { turn: number; seed: number }) {
  if (!(l.cuts & BENT)) return;
  // In the section plane, up is (sin turn, cos turn) at the seeded roll, so a fresh twig arches upward.
  const lean = turn + 0.8 * (((seed >>> 10) & 1023) / 1024 - 0.5), size = BOW * 0.5 * (l.ra + l.rb);
  return { x: size * Math.sin(lean), y: size * Math.cos(lean), k: 0.5 * (((seed >>> 20) & 1023) / 1024 - 0.5) };
}

/** How far the twig's grain lies off its axis, as a multiple of the bow, `u` of the way along it. */
export const crook = (u: number, k: number) => Math.sin(Math.PI * u) + k * Math.sin(2 * Math.PI * u);

function section(cut: number, radius: number) {
  const split = Math.min(1, cut / radius), bevel = (0.45 + 0.4 * cut) / radius;
  const edge = Math.sqrt(1 - split * split);
  const angle = Math.atan2(0.95, -0.32), arc = Math.acos(Math.min(1, bevel / Math.hypot(0.95, 0.32)));
  const corners = [{ x: split, y: edge }, { x: split, y: -edge }, polar(angle - arc), polar(angle + arc)];
  for (const p of corners) {
    p.x = Math.min(p.x, split);
    p.y = Math.min(p.y, (bevel + 0.32 * p.x) / 0.95);
  }
  return { radius, split, bevel, corners };
}

type Hold = { h: number; base?: number; at?: number };

export function sectionArea(cut: number, wedge = false): number {
  const lost = (h: number) => Math.acos(h) - h * Math.sqrt(1 - h * h);
  const bevel = (0.45 + 0.4 * cut) / Math.hypot(0.95, 0.32);
  const area = Math.PI - lost(cut) - lost(bevel);
  if (!wedge) return area;
  // The ridge lies inside the bark, so both cut caps share the corner beyond it. Count it once.
  const ridge = { x: cut, y: (0.45 + 0.72 * cut) / 0.95 };
  const a = Math.atan2(Math.sqrt(1 - cut * cut), cut), b = Math.atan2(0.95, -0.32) - Math.acos(bevel);
  return area + 0.5 * (ridge.x * Math.sin(b) - ridge.y * Math.cos(b) + a - b + Math.cos(a) * ridge.y - Math.sin(a) * ridge.x);
}

export function kilograms(volume: number, fill: number): number {
  return 500 * volume * (0.3 + 0.7 * fill);
}

export function shape(log: Log, key: number) {
  const wood = timber(log, key), { roll, split: cut, wedge } = wood, bow = bowOf(log, wood);
  const x = log.b[0] - log.a[0], z = log.b[2] - log.a[2];
  const span = Math.hypot(x, z), dx = span ? x / span : 1, dz = span ? z / span : 0;
  const y = log.b[1] - log.a[1], length = y ? Math.hypot(span, y) : span;
  const sin = y / length, cos = span / length;
  const radii = log.girth.map((g, i) => g * (log.ra + (log.rb - log.ra) * i / 3));
  let size = 0, mass = 0, moment = 0;
  for (let i = 0; i < 3; i++) {
    const a = radii[i], b = radii[i + 1], volume = a * a + a * b + b * b;
    const density = log.thirds ? log.thirds[i] / volume : 1;
    size += volume;
    mass += density * volume;
    moment += density * (i * volume + (a * a + 2 * a * b + 3 * b * b) / 4);
  }
  const start = -length * moment / (3 * mass), end = start + length;
  const cx = log.a[0] - start * dx * cos, cz = log.a[2] - start * dz * cos;
  const volume = length * size * sectionArea(cut, wedge) / 9;
  const holds: Hold[] = [];
  const caps = [cut, (0.45 + 0.4 * cut) / Math.hypot(0.32, 0.95), 0.89]
    .filter(h => h > 0.78 && h < BARK).map(h => section(cut, h));
  return { log, radii, start, end, length, dx, dz, cx, cz, cy: log.a[1] - start * sin, sin, cos, cut,
    width: Math.max(...radii) + (bow ? Math.hypot(bow.x, bow.y) * (1 + Math.abs(bow.k)) : 0), volume, holds, bow, roll: log.roll ?? 0, c: Math.cos(roll), s: Math.sin(roll),
    bark: section(cut, BARK), flat: section(cut, 0.78), caps };
}

export type Piece = ReturnType<typeof shape>;

export function pose(p: Piece): Log {
  // Keep the heading encoded in the endpoints through vertical. Otherwise rounding
  // both ends onto the same spot in plan can turn the split face by half a turn.
  const cos = Math.max(p.cos, 1e-9);
  const end = (s: number): Log['a'] => [p.cx + s * p.dx * cos, p.cy + s * p.sin, p.cz + s * p.dz * cos];
  const l = { ...p.log, a: end(p.start), b: end(p.end) };
  if (p.roll || l.roll) l.roll = p.roll;
  return l;
}

export function rim(p: Piece, side: number, up: number, { radius, split, bevel, corners } = p.bark) {
  const { c, s } = p;
  const u = c * side + s * up, v = c * up - s * side;
  const length = Math.sqrt(u * u + v * v);
  let x = u / length, y = v / length;
  if (!length || x > split || 0.95 * y - 0.32 * x > bevel) {
    let best = -Infinity;
    for (const q of corners) {
      const d = q.x * u + q.y * v;
      if (d > best) { best = d; x = q.x; y = q.y; }
    }
  }
  return { side: radius * (c * x - s * y), up: radius * (s * x + c * y) };
}

export function endRing(p: Piece, index: number, r: number, edge: { side: number; up: number }) {
  const fraction = 0.16 + 0.55 * Math.max(0, Math.sqrt(edge.side * edge.side + edge.up * edge.up) - 0.78);
  const slope = 3 * (p.radii[index === 0 ? 1 : 2] - r) / p.length;
  const inset = Math.min(0.35 * p.length, r / (1 - fraction * slope)) * fraction;
  return { s: index === 0 ? p.start + inset : p.end - inset, r: r + slope * inset };
}

export function extreme(p: Piece, x: number, y: number, z: number, bevel = false) {
  const forward = p.dx * x + p.dz * z, side = p.dx * z - p.dz * x;
  const along = p.cos * forward + p.sin * y, up = p.cos * y - p.sin * forward;
  let edge = rim(p, side, up);
  const radial = edge.side * side + edge.up * up;
  // The middle rings of a twig follow its bow. The ends stay on the axis.
  const bow = p.bow, bs = bow ? p.c * bow.x - p.s * bow.y : 0, bu = bow ? p.s * bow.x + p.c * bow.y : 0;
  const bend = (j: number) => bow && (j === 1 || j === 2) ? crook(j / 3, bow.k) : 0;
  let i = 0, best = -Infinity;
  for (let j = 0; j < 4; j++) {
    const d = j * p.length / 3 * along + p.radii[j] * radial + (bow ? bend(j) * (bs * side + bu * up) : 0);
    if (d > best) { i = j; best = d; }
  }
  let r = p.radii[i], s = p.start + i * p.length / 3;
  if (bevel && (i === 0 || i === 3)) {
    const cap = side * side + up * up < 1e-20 ? { side: 0, up: 0 } : rim(p, side, up, p.flat);
    const base = r;
    const outer = endRing(p, i, r, edge);
    const inner = endRing(p, i, r, cap);
    if ((inner.s - outer.s) * along + inner.r * (cap.side * side + cap.up * up) > outer.r * radial) {
      edge = cap;
      ({ s, r } = inner);
    } else ({ s, r } = outer);
    if (radial * radial < 0.999999 * BARK * BARK * (side * side + up * up)) {
      for (const section of p.caps) {
        const arc = rim(p, side, up, section);
        const q = endRing(p, i, base, arc);
        if ((q.s - s) * along + q.r * (arc.side * side + arc.up * up) > r * (edge.side * side + edge.up * up)) {
          edge = arc;
          ({ s, r } = q);
        }
      }
    }
  }
  let h = p.cos * s - p.sin * r * edge.up, w = r * edge.side, height = p.cy + p.sin * s + p.cos * r * edge.up;
  if (bow) {
    h -= p.sin * bend(i) * bu;
    w += bend(i) * bs;
    height += p.cos * bend(i) * bu;
  }
  return { x: p.cx + p.dx * h - p.dz * w, z: p.cz + p.dz * h + p.dx * w, y: height, s, h, w };
}

type Point = { x: number; y: number; z: number };
export type Touch = Point & { nx: number; ny: number; nz: number; gap: number };

/** Surface witnesses share this midpoint. Their gap is positive in air and the normal points from a to b. */
export function touch(a: Piece, b: Piece, margin = 0.003): Touch | undefined {
  const ax = a.dx * a.cos, ay = a.sin, az = a.dz * a.cos;
  const bx = b.dx * b.cos, by = b.sin, bz = b.dz * b.cos;
  const cx = b.cx - a.cx, cy = b.cy - a.cy, cz = b.cz - a.cz;
  const uv = ax * bx + ay * by + az * bz;
  const u = cx * ax + cy * ay + cz * az, v = cx * bx + cy * by + cz * bz;
  const left = (s: number) => Math.max(a.start + 0.45 * a.radii[0], Math.min(a.end - 0.45 * a.radii[3], s));
  const right = (t: number) => Math.max(b.start + 0.45 * b.radii[0], Math.min(b.end - 0.45 * b.radii[3], t));
  let s = uv * uv < 0.999999 ? left((u - uv * v) / (1 - uv * uv)) : 0;
  const t = right(s * uv - v);
  s = left(t * uv + u);
  let x = cx + bx * t - ax * s, y = cy + by * t - ay * s, z = cz + bz * t - az * s;
  const r = 1.02 * (a.width + b.width) + margin;
  const span = x * x + y * y + z * z;
  if (span > r * r) return;
  if (span < 1e-14) { x = cx; y = cy; z = cz; }
  const size = Math.sqrt(x * x + y * y + z * z);
  if (!size) return;
  x /= size; y /= size; z /= size;
  const support = (i: number, j: number, k: number) => {
    const l = extreme(a, i, j, k, true), m = extreme(b, -i, -j, -k, true);
    return { x: l.x - m.x, y: l.y - m.y, z: l.z - m.z, mx: (l.x + m.x) / 2, my: (l.y + m.y) / 2, mz: (l.z + m.z) / 2 };
  };
  const area = (p: Point, q: Point) =>
    x * (p.y * q.z - p.z * q.y) + y * (p.z * q.x - p.x * q.z) + z * (p.x * q.y - p.y * q.x);
  const leftOf = (p: Point, q: Point) => support(y * (q.z - p.z) - z * (q.y - p.y),
    z * (q.x - p.x) - x * (q.z - p.z), x * (q.y - p.y) - y * (q.x - p.x));
  let p = support(x, y, z);
  const h = p.x * x + p.y * y + p.z * z;
  if (h < -margin) return;
  const i = h * x - p.x, j = h * y - p.y, k = h * z - p.z;
  if (i * i + j * j + k * k < 1e-18) return { x: p.mx, y: p.my, z: p.mz, nx: x, ny: y, nz: z, gap: -h };
  let q = support(i, j, k);
  if (i * q.x + j * q.y + k * q.z < 0) return;
  if (area(p, q) < 0) [p, q] = [q, p];
  let e = leftOf(p, q);
  for (let pass = 0; pass < 40; pass++) {
    const l = area(q, e), m = area(e, p), n = area(p, q);
    const total = l + m + n;
    if (total < 1e-18) return;
    if (l < -1e-17 || m < -1e-17) {
      if (l + m < 0) return;
      if (l < 0) p = e;
      else q = e;
      e = leftOf(p, q);
      continue;
    }
    const a0 = q.x - p.x, a1 = q.y - p.y, a2 = q.z - p.z;
    const b0 = e.x - p.x, b1 = e.y - p.y, b2 = e.z - p.z;
    const dx = a1 * b2 - a2 * b1, dy = a2 * b0 - a0 * b2, dz = a0 * b1 - a1 * b0;
    const inv = 1 / Math.sqrt(dx * dx + dy * dy + dz * dz);
    const nx = dx * inv, ny = dy * inv, nz = dz * inv;
    const f = support(nx, ny, nz);
    const gap = -(nx * f.x + ny * f.y + nz * f.z);
    if (gap > margin) return;
    if (-gap - (nx * p.x + ny * p.y + nz * p.z) < 0.00002) {
      return { x: (l * p.mx + m * q.mx + n * e.mx) / total,
        y: (l * p.my + m * q.my + n * e.my) / total, z: (l * p.mz + m * q.mz + n * e.mz) / total,
        nx, ny, nz, gap };
    }
    const fp = area(f, p), fq = area(f, q), fe = area(f, e);
    const areaPQF = fp >= -1e-16 && fq <= 1e-16 ? n + fp - fq : -1;
    const areaQEF = fq >= -1e-16 && fe <= 1e-16 ? l + fq - fe : -1;
    const areaEPF = fe >= -1e-16 && fp <= 1e-16 ? m + fe - fp : -1;
    if (areaPQF >= areaQEF && areaPQF >= areaEPF) e = f;
    else if (areaQEF >= areaEPF) p = f;
    else q = f;
  }
}
