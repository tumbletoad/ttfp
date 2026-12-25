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
  return {
    radius, split, bevel, corners,
    c0x: corners[0].x, c0y: corners[0].y,
    c1x: corners[1].x, c1y: corners[1].y,
    c2x: corners[2].x, c2y: corners[2].y,
    c3x: corners[3].x, c3y: corners[3].y,
  };
}

export type RimSection = ReturnType<typeof section>;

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
  const bow1 = bow ? crook(1 / 3, bow.k) : 0;
  const bow2 = bow ? crook(2 / 3, bow.k) : 0;
  const r0 = radii[0], r1 = radii[1], r2 = radii[2], r3 = radii[3];
  return { log, radii, r0, r1, r2, r3, start, end, length, l1: length / 3, l2: 2 * length / 3, l3: 3 * length / 3,
    slope0: 3 * (r1 - r0) / length, slope3: 3 * (r2 - r3) / length, maxInset: 0.35 * length,
    dx, dz, cx, cz, cy: log.a[1] - start * sin, sin, cos, cut,
    width: Math.max(...radii) + (bow ? Math.hypot(bow.x, bow.y) * (1 + Math.abs(bow.k)) : 0), volume, holds, bow, bow1, bow2, roll: log.roll ?? 0, c: Math.cos(roll), s: Math.sin(roll),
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

// Reusable scratch results for allocation-free inner loops in touch() and ground().
export const rimOut = { side: 0, up: 0 };
export const ringOut = { s: 0, r: 0 };

function rimUnitInto(
  c: number, s: number, u: number, v: number, length: number, ux: number, uy: number,
  sec: RimSection, out: typeof rimOut,
): void {
  let x = ux, y = uy;
  if (!length || x > sec.split || 0.95 * y - 0.32 * x > sec.bevel) {
    let best = sec.c0x * u + sec.c0y * v;
    x = sec.c0x; y = sec.c0y;
    let d = sec.c1x * u + sec.c1y * v;
    if (d > best) { best = d; x = sec.c1x; y = sec.c1y; }
    d = sec.c2x * u + sec.c2y * v;
    if (d > best) { best = d; x = sec.c2x; y = sec.c2y; }
    d = sec.c3x * u + sec.c3y * v;
    if (d > best) { x = sec.c3x; y = sec.c3y; }
  }
  const rad = sec.radius;
  out.side = rad * (c * x - s * y);
  out.up = rad * (s * x + c * y);
}

export function rimInto(p: Piece, side: number, up: number, sec: RimSection = p.bark, out = rimOut): void {
  const c = p.c, s = p.s;
  const u = c * side + s * up, v = c * up - s * side;
  const length = Math.sqrt(u * u + v * v);
  rimUnitInto(c, s, u, v, length, u / length, v / length, sec, out);
}

export function rim(p: Piece, side: number, up: number, sec: RimSection = p.bark) {
  rimInto(p, side, up, sec, rimOut);
  return { side: rimOut.side, up: rimOut.up };
}

export function endRingInto(p: Piece, index: number, r: number, edgeSide: number, edgeUp: number, out = ringOut): void {
  const fraction = 0.16 + 0.55 * Math.max(0, Math.sqrt(edgeSide * edgeSide + edgeUp * edgeUp) - 0.78);
  const slope = index === 0 ? p.slope0 : p.slope3;
  const inset = Math.min(p.maxInset, r / (1 - fraction * slope)) * fraction;
  out.s = index === 0 ? p.start + inset : p.end - inset;
  out.r = r + slope * inset;
}

export function endRing(p: Piece, index: number, r: number, edge: { side: number; up: number }) {
  endRingInto(p, index, r, edge.side, edge.up, ringOut);
  return { s: ringOut.s, r: ringOut.r };
}

const exOut = { x: 0, y: 0, z: 0, s: 0, h: 0, w: 0 };
const capRim = { side: 0, up: 0 };

function extremeInto(p: Piece, x: number, y: number, z: number, bevel: boolean, out: typeof exOut): void {
  const dx = p.dx, dz = p.dz, pCos = p.cos, pSin = p.sin;
  const forward = dx * x + dz * z, side = dx * z - dz * x;
  const along = pCos * forward + pSin * y, up = pCos * y - pSin * forward;
  const c = p.c, ps = p.s;
  const u = c * side + ps * up, v = c * up - ps * side;
  const uvLen = Math.sqrt(u * u + v * v);
  const ux = u / uvLen, uy = v / uvLen;
  const bark = p.bark;
  let rx = ux, ry = uy;
  if (!uvLen || rx > bark.split || 0.95 * ry - 0.32 * rx > bark.bevel) {
    let bestR = bark.c0x * u + bark.c0y * v;
    rx = bark.c0x; ry = bark.c0y;
    let dR = bark.c1x * u + bark.c1y * v;
    if (dR > bestR) { bestR = dR; rx = bark.c1x; ry = bark.c1y; }
    dR = bark.c2x * u + bark.c2y * v;
    if (dR > bestR) { bestR = dR; rx = bark.c2x; ry = bark.c2y; }
    dR = bark.c3x * u + bark.c3y * v;
    if (dR > bestR) { rx = bark.c3x; ry = bark.c3y; }
  }
  const barkRad = bark.radius;
  let edgeSide = barkRad * (c * rx - ps * ry);
  let edgeUp = barkRad * (ps * rx + c * ry);
  const radial = edgeSide * side + edgeUp * up;
  // The middle rings of a twig follow its bow. The ends stay on the axis.
  const bow = p.bow;
  let i = 0, r = p.r0, s = p.start;
  let bs = 0, bu = 0;
  if (bow) {
    bs = c * bow.x - ps * bow.y;
    bu = ps * bow.x + c * bow.y;
    const bowDot = bs * side + bu * up;
    let best = p.r0 * radial;
    let d = p.l1 * along + p.r1 * radial + p.bow1 * bowDot;
    if (d > best) { i = 1; best = d; }
    d = p.l2 * along + p.r2 * radial + p.bow2 * bowDot;
    if (d > best) { i = 2; best = d; }
    d = p.l3 * along + p.r3 * radial;
    if (d > best) { i = 3; }
    r = i === 0 ? p.r0 : i === 1 ? p.r1 : i === 2 ? p.r2 : p.r3;
    s = p.start + (i === 0 ? 0 : i === 1 ? p.l1 : i === 2 ? p.l2 : p.l3);
  } else {
    let best = p.r0 * radial;
    let d = p.l1 * along + p.r1 * radial;
    if (d > best) { i = 1; best = d; }
    d = p.l2 * along + p.r2 * radial;
    if (d > best) { i = 2; best = d; }
    d = p.l3 * along + p.r3 * radial;
    if (d > best) { i = 3; }
    r = i === 0 ? p.r0 : i === 1 ? p.r1 : i === 2 ? p.r2 : p.r3;
    s = p.start + (i === 0 ? 0 : i === 1 ? p.l1 : i === 2 ? p.l2 : p.l3);
  }
  if (bevel && (i === 0 || i === 3)) {
    const su2 = side * side + up * up;
    let capSide = 0, capUp = 0;
    if (su2 >= 1e-20) {
      rimUnitInto(c, ps, u, v, uvLen, ux, uy, p.flat, capRim);
      capSide = capRim.side; capUp = capRim.up;
    }
    const base = r;
    const slope = i === 0 ? p.slope0 : p.slope3;
    const maxInset = p.maxInset;
    const endS = i === 0 ? p.start : p.end;
    const isStart = i === 0;
    let frac = 0.16 + 0.55 * Math.max(0, Math.sqrt(edgeSide * edgeSide + edgeUp * edgeUp) - 0.78);
    let inset = Math.min(maxInset, base / (1 - frac * slope)) * frac;
    const barkS = isStart ? endS + inset : endS - inset;
    const barkR = base + slope * inset;
    frac = 0.16 + 0.55 * Math.max(0, Math.sqrt(capSide * capSide + capUp * capUp) - 0.78);
    inset = Math.min(maxInset, base / (1 - frac * slope)) * frac;
    const innerS = isStart ? endS + inset : endS - inset;
    const innerR = base + slope * inset;
    if ((innerS - barkS) * along + innerR * (capSide * side + capUp * up) > barkR * radial) {
      edgeSide = capSide; edgeUp = capUp;
      s = innerS; r = innerR;
    } else {
      s = barkS; r = barkR;
    }
    if (radial * radial < 0.999999 * BARK * BARK * su2) {
      const caps = p.caps;
      for (let k = 0; k < caps.length; k++) {
        rimUnitInto(c, ps, u, v, uvLen, ux, uy, caps[k], capRim);
        const cs = capRim.side, cu = capRim.up;
        frac = 0.16 + 0.55 * Math.max(0, Math.sqrt(cs * cs + cu * cu) - 0.78);
        inset = Math.min(maxInset, base / (1 - frac * slope)) * frac;
        const capS = isStart ? endS + inset : endS - inset;
        const capR = base + slope * inset;
        if ((capS - s) * along + capR * (cs * side + cu * up) > r * (edgeSide * side + edgeUp * up)) {
          edgeSide = cs; edgeUp = cu;
          s = capS; r = capR;
        }
      }
    }
  }
  let h = pCos * s - pSin * r * edgeUp, w = r * edgeSide, height = p.cy + pSin * s + pCos * r * edgeUp;
  if (bow && (i === 1 || i === 2)) {
    const b = i === 1 ? p.bow1 : p.bow2;
    h -= pSin * b * bu;
    w += b * bs;
    height += pCos * b * bu;
  }
  out.x = p.cx + dx * h - dz * w;
  out.z = p.cz + dz * h + dx * w;
  out.y = height;
  out.s = s;
  out.h = h;
  out.w = w;
}

export function extreme(p: Piece, x: number, y: number, z: number, bevel = false) {
  extremeInto(p, x, y, z, bevel, exOut);
  return { x: exOut.x, z: exOut.z, y: exOut.y, s: exOut.s, h: exOut.h, w: exOut.w };
}

export type Touch = { x: number; y: number; z: number; nx: number; ny: number; nz: number; gap: number };

interface Support { x: number; y: number; z: number; mx: number; my: number; mz: number }
const sp0: Support = { x: 0, y: 0, z: 0, mx: 0, my: 0, mz: 0 };
const sp1: Support = { x: 0, y: 0, z: 0, mx: 0, my: 0, mz: 0 };
const sp2: Support = { x: 0, y: 0, z: 0, mx: 0, my: 0, mz: 0 };
const sp3: Support = { x: 0, y: 0, z: 0, mx: 0, my: 0, mz: 0 };
const exA = { x: 0, y: 0, z: 0, s: 0, h: 0, w: 0 };
const exB = { x: 0, y: 0, z: 0, s: 0, h: 0, w: 0 };

function supportInto(a: Piece, b: Piece, i: number, j: number, k: number, out: Support): void {
  extremeInto(a, i, j, k, true, exA);
  extremeInto(b, -i, -j, -k, true, exB);
  out.x = exA.x - exB.x; out.y = exA.y - exB.y; out.z = exA.z - exB.z;
  out.mx = (exA.x + exB.x) / 2; out.my = (exA.y + exB.y) / 2; out.mz = (exA.z + exB.z) / 2;
}

export const touchOut: Touch = { x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, gap: 0 };

/** Allocation-free witness search; writes to `out` and returns true when within `margin`. */
export function touchInto(a: Piece, b: Piece, margin = 0.003, out = touchOut): boolean {
  const ax = a.dx * a.cos, ay = a.sin, az = a.dz * a.cos;
  const bx = b.dx * b.cos, by = b.sin, bz = b.dz * b.cos;
  const cx = b.cx - a.cx, cy = b.cy - a.cy, cz = b.cz - a.cz;
  const uv = ax * bx + ay * by + az * bz;
  const u = cx * ax + cy * ay + cz * az, v = cx * bx + cy * by + cz * bz;
  const aMin = a.start + 0.45 * a.radii[0], aMax = a.end - 0.45 * a.radii[3];
  const bMin = b.start + 0.45 * b.radii[0], bMax = b.end - 0.45 * b.radii[3];
  const s0 = uv * uv < 0.999999 ? (u - uv * v) / (1 - uv * uv) : 0;
  let s = s0 < aMin ? aMin : s0 > aMax ? aMax : s0;
  const t0 = s * uv - v;
  const t = t0 < bMin ? bMin : t0 > bMax ? bMax : t0;
  const s1 = t * uv + u;
  s = s1 < aMin ? aMin : s1 > aMax ? aMax : s1;
  let x = cx + bx * t - ax * s, y = cy + by * t - ay * s, z = cz + bz * t - az * s;
  const r = 1.02 * (a.width + b.width) + margin;
  const span = x * x + y * y + z * z;
  if (span > r * r) return false;
  if (span < 1e-14) { x = cx; y = cy; z = cz; }
  const size = Math.sqrt(x * x + y * y + z * z);
  if (!size) return false;
  x /= size; y /= size; z /= size;

  let p = sp0, q = sp1, e = sp2, f = sp3;
  supportInto(a, b, x, y, z, p);
  const h = p.x * x + p.y * y + p.z * z;
  if (h < -margin) return false;
  const i = h * x - p.x, j = h * y - p.y, k = h * z - p.z;
  if (i * i + j * j + k * k < 1e-18) {
    out.x = p.mx; out.y = p.my; out.z = p.mz; out.nx = x; out.ny = y; out.nz = z; out.gap = -h;
    return true;
  }
  supportInto(a, b, i, j, k, q);
  if (i * q.x + j * q.y + k * q.z < 0) return false;
  if (x * (p.y * q.z - p.z * q.y) + y * (p.z * q.x - p.x * q.z) + z * (p.x * q.y - p.y * q.x) < 0) {
    const tmp = p; p = q; q = tmp;
  }
  supportInto(a, b, y * (q.z - p.z) - z * (q.y - p.y), z * (q.x - p.x) - x * (q.z - p.z), x * (q.y - p.y) - y * (q.x - p.x), e);
  for (let pass = 0; pass < 40; pass++) {
    const l = x * (q.y * e.z - q.z * e.y) + y * (q.z * e.x - q.x * e.z) + z * (q.x * e.y - q.y * e.x);
    const m = x * (e.y * p.z - e.z * p.y) + y * (e.z * p.x - e.x * p.z) + z * (e.x * p.y - e.y * p.x);
    const n = x * (p.y * q.z - p.z * q.y) + y * (p.z * q.x - p.x * q.z) + z * (p.x * q.y - p.y * q.x);
    const total = l + m + n;
    if (total < 1e-18) return false;
    if (l < -1e-17 || m < -1e-17) {
      if (l + m < 0) return false;
      if (l < 0) { const tmp = p; p = e; e = tmp; }
      else { const tmp = q; q = e; e = tmp; }
      supportInto(a, b, y * (q.z - p.z) - z * (q.y - p.y), z * (q.x - p.x) - x * (q.z - p.z), x * (q.y - p.y) - y * (q.x - p.x), e);
      continue;
    }
    const a0 = q.x - p.x, a1 = q.y - p.y, a2 = q.z - p.z;
    const b0 = e.x - p.x, b1 = e.y - p.y, b2 = e.z - p.z;
    const dx = a1 * b2 - a2 * b1, dy = a2 * b0 - a0 * b2, dz = a0 * b1 - a1 * b0;
    const inv = 1 / Math.sqrt(dx * dx + dy * dy + dz * dz);
    const nx = dx * inv, ny = dy * inv, nz = dz * inv;
    supportInto(a, b, nx, ny, nz, f);
    const gap = -(nx * f.x + ny * f.y + nz * f.z);
    if (gap > margin) return false;
    if (-gap - (nx * p.x + ny * p.y + nz * p.z) < 0.00002) {
      out.x = (l * p.mx + m * q.mx + n * e.mx) / total;
      out.y = (l * p.my + m * q.my + n * e.my) / total;
      out.z = (l * p.mz + m * q.mz + n * e.mz) / total;
      out.nx = nx; out.ny = ny; out.nz = nz; out.gap = gap;
      return true;
    }
    const fp = x * (f.y * p.z - f.z * p.y) + y * (f.z * p.x - f.x * p.z) + z * (f.x * p.y - f.y * p.x);
    const fq = x * (f.y * q.z - f.z * q.y) + y * (f.z * q.x - f.x * q.z) + z * (f.x * q.y - f.y * q.x);
    const fe = x * (f.y * e.z - f.z * e.y) + y * (f.z * e.x - f.x * e.z) + z * (f.x * e.y - f.y * e.x);
    const areaPQF = fp >= -1e-16 && fq <= 1e-16 ? n + fp - fq : -1;
    const areaQEF = fq >= -1e-16 && fe <= 1e-16 ? l + fq - fe : -1;
    const areaEPF = fe >= -1e-16 && fp <= 1e-16 ? m + fe - fp : -1;
    if (areaPQF >= areaQEF && areaPQF >= areaEPF) { const tmp = e; e = f; f = tmp; }
    else if (areaQEF >= areaEPF) { const tmp = p; p = f; f = tmp; }
    else { const tmp = q; q = f; f = tmp; }
  }
  return false;
}

/** Surface witnesses share this midpoint. Their gap is positive in air and the normal points from a to b. */
export function touch(a: Piece, b: Piece, margin = 0.003): Touch | undefined {
  if (!touchInto(a, b, margin, touchOut)) return;
  return { x: touchOut.x, y: touchOut.y, z: touchOut.z, nx: touchOut.nx, ny: touchOut.ny, nz: touchOut.nz, gap: touchOut.gap };
}
