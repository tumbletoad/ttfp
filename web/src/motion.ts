import { BED_TOP, FLOOR, SLANT } from './camera';
import type { Log, Scene } from './scene';
import { crook, endRingInto, kilograms, type Piece, rimInto, rimOut, ringOut, type Touch, touchInto, touchOut } from './solid';

export const STRIKE_SPEED = 1.4;
const G = 9.81;
const SKIN = 0.0002;
const PATCH_RADIUS = 0.014;
const REST = 0.18;
const REST_SPEED = 0.028;
const DEPTH = 0.1;
const DEPTH_DRAG = 7;
const YAW = 0.2;
const ROLL = 0.34;
const FRICTION = 0.78;
const HAND_TURN = 6;

const clamp = (x: number, limit: number) => Math.min(limit, Math.max(-limit, x));

export type Load = { log: Log; mass: number; contacts: { u: number; force: number; other?: number }[] };
export type Strike = { grain: number; u?: number; speed: number; mass: number; supports?: Load['contacts'] };
type Delivery = { age: number; target: Log; peak: number };
export type Grip = { target: Log; u: number };

type Impact = { point: Patch; speed: number; mass: number; impulse: number; age: number };
type Patch = Touch & { other?: number; normal: number; across: number; along: number;
  roll: number; pitch: number; yaw: number; slip: number };

export function body(p: Piece, fill = 1) {
  const mass = p.log.mass ?? kilograms(p.volume, fill);
  const patches: Patch[] = [], contacts: Load['contacts'] = [], impacts: Impact[] = [];
  const radius = 0.9 * p.width;
  return Object.assign(p, { bringing: undefined as Delivery | undefined, mass, invMass: 1 / mass, invPitch: 12 / (mass * (p.length ** 2 + 3 * radius ** 2)),
    invRoll: 2 / (mass * radius ** 2), vx: 0, vy: 0, vz: 0, pitchRate: 0, yawRate: 0, rollRate: 0,
    awake: false, quiet: 0, patches, contacts, impacts, adjust: undefined as (Grip & { age: number; slide: boolean; depth: boolean }) | undefined });
}

export type Body = ReturnType<typeof body>;

function speedSquared(a: Body) {
  return a.vx ** 2 + a.vy ** 2 + a.vz ** 2 + (a.pitchRate ** 2 + a.yawRate ** 2) * (0.5 * a.length) ** 2 + a.rollRate ** 2 * a.width ** 2;
}

export function still(a: Body) {
  return speedSquared(a) < REST_SPEED ** 2;
}

export function snapshot(p: Body): Body {
  return { ...p, impacts: p.impacts.map(h => ({ ...h })) };
}

export function wake(p: Body) {
  p.awake = true;
  p.quiet = 0;
}

function stop(p: Body) {
  p.vx = p.vy = p.vz = p.pitchRate = p.yawRate = p.rollRate = 0;
  p.awake = false;
}

function depthError(p: Body, { target: { a, b }, u }: Grip) {
  return a[2] + u * (b[2] - a[2]) - (p.cz + (p.start + u * p.length) * p.dz * p.cos);
}

function pull(p: Body, hand: Grip, dt: number, fall = 0) {
  const { target, u } = hand, { a, b } = target;
  const h = p.start + u * p.length;
  const t = Math.atan2(b[2] - a[2], b[0] - a[0]);
  const turn = Math.atan2(p.dz, p.dx);
  const wrap = (x: number) => Math.atan2(Math.sin(x), Math.cos(x));
  // Crossing vertical reverses both the heading and the reference for bark
  // roll in integrate(). Steer through the pole in the body's current frame.
  const yaw = wrap(t - turn), roll = wrap((target.roll ?? 0) - p.roll);
  const flip = Math.abs(yaw) > Math.PI / 2 && Math.abs(roll) > Math.PI / 2;
  const span = Math.hypot(b[0] - a[0], b[2] - a[2]);
  const pitch = Math.atan2(b[1] - a[1], flip ? -span : span);
  const aim = (error: number) => clamp(34 * error, HAND_TURN);
  const steer = (wanted: number, speed: number) => speed + clamp(90 * dt * (wanted - speed), 165 * dt);
  if (!p.adjust) {
    p.yawRate = steer(aim(flip ? wrap(yaw + Math.PI) : yaw), p.yawRate);
    p.rollRate = steer(aim(flip ? wrap(roll + Math.PI) : roll), p.rollRate);
  }
  const pitchSpeed = aim(wrap(pitch - Math.asin(p.sin)));
  p.pitchRate = steer(pitchSpeed, p.pitchRate);
  // A sliding hand leaves the picture-plane motion free while finishing a wheel turn.
  const slide = p.adjust?.slide;
  if (slide && !p.adjust?.depth) return;
  const x = slide ? 0 : a[0] + u * (b[0] - a[0]) - (p.cx + h * p.dx * p.cos);
  const y = slide ? 0 : a[1] + u * (b[1] - a[1]) - (p.cy + h * p.sin) - 0.5 * G * fall * (fall + dt);
  const z = depthError(p, hand);
  // Brake when the stopping distance at the grip's force limit reaches the hand.
  const limit = 53 * p.invMass;
  const speed = slide ? Math.abs(p.vz) : Math.sqrt(p.vx * p.vx + p.vy * p.vy + p.vz * p.vz);
  const rate = Math.min(42, 3.2 / Math.sqrt(x * x + y * y + z * z), 2 * limit / speed);
  const ax = slide ? 0 : 105 * (rate * x - p.vx);
  const ay = slide ? 0 : 105 * (rate * y - p.vy - G * fall);
  const az = 105 * (rate * z - p.vz);
  const k = dt * Math.min(1, limit / Math.sqrt(ax * ax + ay * ay + az * az));
  // A contact can lever the picked end away. Let the pull counter it only up to the requested turn.
  if (p.contacts.length && !p.bringing) {
    const kick = k * h * p.mass * p.invPitch * (ay * p.cos - (ax * p.dx + az * p.dz) * p.sin);
    const needed = pitchSpeed - p.pitchRate;
    if (kick * needed > 0) p.pitchRate += clamp(kick, Math.abs(needed));
  }
  p.vx += ax * k; p.vz += az * k;
  p.vy += slide ? SLANT * (az * k) : ay * k;
}

function deliver(p: Body, { age, target, peak }: Delivery, dt: number) {
  age += dt;
  const smooth = (t: number) => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
  const reach = smooth((age - 0.19) / 0.49), lift = smooth(age / 0.43), put = smooth((age - 0.68) / 0.34);
  const { a, b } = target;
  const x = (a[0] + b[0]) / 2, z = 0.54 + reach * ((a[2] + b[2]) / 2 - 0.54);
  const y = (FLOOR + p.width) * (1 - lift) + peak * (lift - put) + (a[1] + b[1]) / 2 * put;
  const yaw = Math.atan2(b[2] - a[2], b[0] - a[0]) * reach;
  const end = (d: number): Log['a'] => [x + d * Math.cos(yaw), y, z + d * Math.sin(yaw)];
  pull(p, { target: { ...target, a: end(-p.length / 2), b: end(p.length / 2) }, u: 0.5 }, dt);
  p.bringing = age < 1.08 ? { age, target, peak } : undefined;
}

function integrate(p: Body, dt: number) {
  p.cx += dt * p.vx; p.cy += dt * p.vy; p.cz += dt * p.vz;
  const pitch = Math.asin(p.sin) + dt * p.pitchRate;
  p.sin = Math.sin(pitch); p.cos = Math.cos(pitch);
  if (p.cos < 0) {
    p.cos = -p.cos; p.dx = -p.dx; p.dz = -p.dz;
    p.pitchRate = -p.pitchRate;
    p.roll += Math.PI; p.c = -p.c; p.s = -p.s;
  }
  const yaw = Math.atan2(p.dz, p.dx) + dt * p.yawRate;
  p.dx = Math.cos(yaw); p.dz = Math.sin(yaw);
  const angle = p.rollRate * dt;
  const c = Math.cos(angle), s = Math.sin(angle), old = p.c;
  p.c = c * p.c - s * p.s; p.s = c * p.s + s * old;
  p.roll += angle;
  const reach = Math.abs(p.dz * p.cos) * Math.max(-p.start, p.end);
  const low = -0.18 + reach, high = 0.19 - reach;
  if (p.cz < low && p.vz < 0 || p.cz > high && p.vz > 0) p.vz = 0;
}

interface Contact {
  a: Body;
  b: Body | undefined;
  p: Patch;
  goal: number;
  impact: number;
  pitchMass: number;
  rollMass: number;
  radius: number;
  rocking: number;
  // Normal row (n) + pre-scaled angular impulse factors (left-associative bit-exact)
  nx: number; ny: number; nz: number; nMass: number;
  nLP: number; nLS: number; nLY: number;
  nLPm: number; nLSm: number; nLYm: number;
  nRP: number; nRS: number; nRY: number;
  nRPm: number; nRSm: number; nRYm: number;
  // Tangent row u (z = 0)
  ux: number; uy: number; uMass: number;
  uLP: number; uLS: number; uLY: number;
  uLPm: number; uLSm: number; uLYm: number;
  uRP: number; uRS: number; uRY: number;
  uRPm: number; uRSm: number; uRYm: number;
  // Tangent row v
  vx: number; vy: number; vz: number; vMass: number;
  vLP: number; vLS: number; vLY: number;
  vLPm: number; vLSm: number; vLYm: number;
  vRP: number; vRS: number; vRY: number;
  vRPm: number; vRSm: number; vRYm: number;
}

const contactPool: Contact[] = [];
let contactCount = 0;

function releaseContact(c: Partial<Contact>) {
  c.a = undefined;
  c.b = undefined;
  c.p = undefined;
}

function allocContact(): Contact {
  let c = contactPool[contactCount];
  if (!c) {
    c = {
      a: undefined as unknown as Body, b: undefined, p: undefined as unknown as Patch,
      goal: 0, impact: 0, pitchMass: 0, rollMass: 0, radius: 0, rocking: 0,
      nx: 0, ny: 0, nz: 0, nMass: 0,
      nLP: 0, nLS: 0, nLY: 0, nLPm: 0, nLSm: 0, nLYm: 0,
      nRP: 0, nRS: 0, nRY: 0, nRPm: 0, nRSm: 0, nRYm: 0,
      ux: 0, uy: 0, uMass: 0,
      uLP: 0, uLS: 0, uLY: 0, uLPm: 0, uLSm: 0, uLYm: 0,
      uRP: 0, uRS: 0, uRY: 0, uRPm: 0, uRSm: 0, uRYm: 0,
      vx: 0, vy: 0, vz: 0, vMass: 0,
      vLP: 0, vLS: 0, vLY: 0, vLPm: 0, vLSm: 0, vLYm: 0,
      vRP: 0, vRS: 0, vRY: 0, vRPm: 0, vRSm: 0, vRYm: 0,
    };
    contactPool.push(c);
  }
  contactCount++;
  return c;
}

function armSpin(a: Body, px: number, py: number, pz: number, x: number, y: number, z: number) {
  const dx = px - a.cx, dy = py - a.cy, dz = pz - a.cz;
  const tx = dy * z - dz * y, ty = dz * x - dx * z, tz = dx * y - dy * x;
  return -a.cos * (tx * a.dx + tz * a.dz) - a.sin * ty;
}

function torque(a: Body, b: Body | undefined, roll: number, pitch: number, yaw: number) {
  a.rollRate += roll * a.invRoll; a.pitchRate += pitch * a.invPitch; a.yawRate += yaw * YAW * a.invPitch;
  if (b) { b.rollRate -= roll * b.invRoll; b.pitchRate -= pitch * b.invPitch; b.yawRate -= yaw * YAW * b.invPitch; }
}

// Inside the bevel slope the load bears on the flat cut. Its sampled lips
// already supply the rocking moment, with no yielding bark under them.
const onEnd = (a: Body) => a.cos <= 0.55 * Math.abs(a.sin);

function pushContact(
  a: Body, b: Body | undefined,
  px: number, py: number, pz: number,
  nx: number, ny: number, nz: number, gap: number,
  old: Patch | undefined, reuseSlip: boolean, dt: number,
): Contact {
  const c = allocContact();
  c.a = a;
  c.b = b;

  const adx = px - a.cx, ady = py - a.cy, adz = pz - a.cz;
  const aDx = a.dx, aDz = a.dz, aCos = a.cos, aSin = a.sin;
  const aInvM = a.invMass, aInvP = a.invPitch, aInvR = a.invRoll;

  // Normal row n
  c.nx = nx; c.ny = ny; c.nz = nz;
  let tx = ady * nz - adz * ny, ty = adz * nx - adx * nz, tz = adx * ny - ady * nx;
  const nLP = tz * aDx - tx * aDz;
  const nLS = -aCos * (tx * aDx + tz * aDz) - aSin * ty;
  const nLY = -ty;
  let invN = aInvM * (nx * nx + ny * ny + DEPTH * nz * nz) + aInvP * (nLP * nLP + YAW * ty * ty) + aInvR * nLS * nLS;
  c.nLP = nLP; c.nLS = nLS; c.nLY = nLY;
  c.nLPm = nLP * aInvP; c.nLSm = nLS * aInvR; c.nLYm = nLY * YAW * aInvP;

  // Tangent row u = (ux, uy, 0)
  const span = Math.sqrt(nx * nx + ny * ny);
  const ux = span ? ny / span : 1, uy = span ? -nx / span : 0;
  c.ux = ux; c.uy = uy;
  tx = -adz * uy; ty = adz * ux; tz = adx * uy - ady * ux;
  const uLP = tz * aDx - tx * aDz;
  const uLS = -aCos * (tx * aDx + tz * aDz) - aSin * ty;
  const uLY = -ty;
  let invU = aInvM * (ux * ux + uy * uy) + aInvP * (uLP * uLP + YAW * ty * ty) + aInvR * uLS * uLS;
  c.uLP = uLP; c.uLS = uLS; c.uLY = uLY;
  c.uLPm = uLP * aInvP; c.uLSm = uLS * aInvR; c.uLYm = uLY * YAW * aInvP;

  // Tangent row v = (-nz*uy, nz*ux, nx*uy - ny*ux)
  const vx = -nz * uy, vy = nz * ux, vz = nx * uy - ny * ux;
  c.vx = vx; c.vy = vy; c.vz = vz;
  tx = ady * vz - adz * vy; ty = adz * vx - adx * vz; tz = adx * vy - ady * vx;
  const vLP = tz * aDx - tx * aDz;
  const vLS = -aCos * (tx * aDx + tz * aDz) - aSin * ty;
  const vLY = -ty;
  let invV = aInvM * (vx * vx + vy * vy + DEPTH * vz * vz) + aInvP * (vLP * vLP + YAW * ty * ty) + aInvR * vLS * vLS;
  c.vLP = vLP; c.vLS = vLS; c.vLY = vLY;
  c.vLPm = vLP * aInvP; c.vLSm = vLS * aInvR; c.vLYm = vLY * YAW * aInvP;

  let nSpeed = a.vx * nx + a.vy * ny + a.vz * nz + a.pitchRate * nLP + a.rollRate * nLS + a.yawRate * nLY;

  if (b) {
    const bdx = px - b.cx, bdy = py - b.cy, bdz = pz - b.cz;
    const bDx = b.dx, bDz = b.dz, bCos = b.cos, bSin = b.sin;
    const bInvM = b.invMass, bInvP = b.invPitch, bInvR = b.invRoll;

    tx = bdy * nz - bdz * ny; ty = bdz * nx - bdx * nz; tz = bdx * ny - bdy * nx;
    const nRP = tz * bDx - tx * bDz;
    const nRS = -bCos * (tx * bDx + tz * bDz) - bSin * ty;
    const nRY = -ty;
    invN += bInvM * (nx * nx + ny * ny + DEPTH * nz * nz) + bInvP * (nRP * nRP + YAW * ty * ty) + bInvR * nRS * nRS;
    c.nRP = nRP; c.nRS = nRS; c.nRY = nRY;
    c.nRPm = nRP * bInvP; c.nRSm = nRS * bInvR; c.nRYm = nRY * YAW * bInvP;

    tx = -bdz * uy; ty = bdz * ux; tz = bdx * uy - bdy * ux;
    const uRP = tz * bDx - tx * bDz;
    const uRS = -bCos * (tx * bDx + tz * bDz) - bSin * ty;
    const uRY = -ty;
    invU += bInvM * (ux * ux + uy * uy) + bInvP * (uRP * uRP + YAW * ty * ty) + bInvR * uRS * uRS;
    c.uRP = uRP; c.uRS = uRS; c.uRY = uRY;
    c.uRPm = uRP * bInvP; c.uRSm = uRS * bInvR; c.uRYm = uRY * YAW * bInvP;

    tx = bdy * vz - bdz * vy; ty = bdz * vx - bdx * vz; tz = bdx * vy - bdy * vx;
    const vRP = tz * bDx - tx * bDz;
    const vRS = -bCos * (tx * bDx + tz * bDz) - bSin * ty;
    const vRY = -ty;
    invV += bInvM * (vx * vx + vy * vy + DEPTH * vz * vz) + bInvP * (vRP * vRP + YAW * ty * ty) + bInvR * vRS * vRS;
    c.vRP = vRP; c.vRS = vRS; c.vRY = vRY;
    c.vRPm = vRP * bInvP; c.vRSm = vRS * bInvR; c.vRYm = vRY * YAW * bInvP;

    nSpeed = nSpeed - b.vx * nx - b.vy * ny - b.vz * nz - b.pitchRate * nRP - b.rollRate * nRS - b.yawRate * nRY;
    c.pitchMass = 1 / (aInvP + bInvP);
    c.rollMass = 1 / (aInvR + bInvR);
    c.radius = Math.min(a.width, b.width);
    c.rocking = 0.13 * c.radius;
  } else {
    c.pitchMass = 1 / aInvP;
    c.rollMass = 1 / aInvR;
    c.radius = a.width;
    c.rocking = onEnd(a) ? 0 : 0.13 * c.radius;
  }

  c.nMass = 1 / invN;
  c.uMass = 1 / invU;
  c.vMass = 1 / invV;
  c.goal = gap > 0 ? -gap / dt : Math.min(0.35, 0.22 * Math.max(0, -gap - SKIN) / dt);
  c.impact = old && old.normal > 0 ? 0 : -nSpeed;
  // Reusing the pitch torque as the load crosses a support can keep a tall stack rocking.
  c.p = {
    x: px, y: py, z: pz, nx, ny, nz, gap, other: b?.log.grain, slip: reuseSlip ? old!.slip : 0,
    normal: old?.normal ?? 0, across: old?.across ?? 0, along: old?.along ?? 0,
    roll: old?.roll ?? 0, pitch: 0, yaw: old?.yaw ?? 0,
  };
  return c;
}

function solve(c: Contact) {
  const a = c.a, b = c.b, p = c.p;
  const nx = c.nx, ny = c.ny, nz = c.nz;
  if (b) {
    const sn = a.vx * nx + a.vy * ny + a.vz * nz + a.pitchRate * c.nLP + a.rollRate * c.nLS + a.yawRate * c.nLY
      - b.vx * nx - b.vy * ny - b.vz * nz - b.pitchRate * c.nRP - b.rollRate * c.nRS - b.yawRate * c.nRY;
    const normal = Math.max(0, p.normal + c.nMass * (c.goal - sn));
    if (!normal && !p.normal) return;
    const dn = normal - p.normal;
    p.normal = normal;
    const aInvM = a.invMass, bInvM = b.invMass;
    let ua = aInvM * dn, ub = bInvM * dn;
    a.vx += nx * ua; a.vy += ny * ua; a.vz += DEPTH * nz * ua;
    a.pitchRate += c.nLPm * dn; a.rollRate += c.nLSm * dn; a.yawRate += c.nLYm * dn;
    b.vx -= nx * ub; b.vy -= ny * ub; b.vz -= DEPTH * nz * ub;
    b.pitchRate -= c.nRPm * dn; b.rollRate -= c.nRSm * dn; b.yawRate -= c.nRYm * dn;

    const ux = c.ux, uy = c.uy;
    const su = a.vx * ux + a.vy * uy + a.pitchRate * c.uLP + a.rollRate * c.uLS + a.yawRate * c.uLY
      - b.vx * ux - b.vy * uy - b.pitchRate * c.uRP - b.rollRate * c.uRS - b.yawRate * c.uRY;
    const across = p.across - c.uMass * su;
    const vx = c.vx, vy = c.vy, vz = c.vz;
    const sv = a.vx * vx + a.vy * vy + a.vz * vz + a.pitchRate * c.vLP + a.rollRate * c.vLS + a.yawRate * c.vLY
      - b.vx * vx - b.vy * vy - b.vz * vz - b.pitchRate * c.vRP - b.rollRate * c.vRS - b.yawRate * c.vRY;
    const along = p.along - c.vMass * sv;
    const length = Math.sqrt(across * across + along * along);
    const fraction = length > FRICTION * normal ? 0.59 * normal / length : 1;
    const na = across * fraction, nl = along * fraction;
    const da = na - p.across, dl = nl - p.along;
    p.across = na; p.along = nl;

    ua = aInvM * da; ub = bInvM * da;
    a.vx += ux * ua; a.vy += uy * ua;
    a.pitchRate += c.uLPm * da; a.rollRate += c.uLSm * da; a.yawRate += c.uLYm * da;
    b.vx -= ux * ub; b.vy -= uy * ub;
    b.pitchRate -= c.uRPm * da; b.rollRate -= c.uRSm * da; b.yawRate -= c.uRYm * da;

    ua = aInvM * dl; ub = bInvM * dl;
    a.vx += vx * ua; a.vy += vy * ua; a.vz += DEPTH * vz * ua;
    a.pitchRate += c.vLPm * dl; a.rollRate += c.vLSm * dl; a.yawRate += c.vLYm * dl;
    b.vx -= vx * ub; b.vy -= vy * ub; b.vz -= DEPTH * vz * ub;
    b.pitchRate -= c.vRPm * dl; b.rollRate -= c.vRSm * dl; b.yawRate -= c.vRYm * dl;

    const roll = clamp(p.roll - c.rollMass * (a.rollRate - b.rollRate), ROLL * c.radius * normal);
    const pitch = clamp(p.pitch - c.pitchMass * (a.pitchRate - b.pitchRate), c.rocking * normal);
    const yaw = clamp(p.yaw - c.pitchMass * (a.yawRate - b.yawRate) / YAW, 0.15 * c.radius * normal);
    const dr = roll - p.roll, dp = pitch - p.pitch, dy = yaw - p.yaw;
    p.roll = roll; p.pitch = pitch; p.yaw = yaw;
    a.rollRate += dr * a.invRoll; a.pitchRate += dp * a.invPitch; a.yawRate += dy * YAW * a.invPitch;
    b.rollRate -= dr * b.invRoll; b.pitchRate -= dp * b.invPitch; b.yawRate -= dy * YAW * b.invPitch;
  } else {
    const sn = a.vx * nx + a.vy * ny + a.vz * nz + a.pitchRate * c.nLP + a.rollRate * c.nLS + a.yawRate * c.nLY;
    const normal = Math.max(0, p.normal + c.nMass * (c.goal - sn));
    if (!normal && !p.normal) return;
    const dn = normal - p.normal;
    p.normal = normal;
    const aInvM = a.invMass;
    let ua = aInvM * dn;
    a.vx += nx * ua; a.vy += ny * ua; a.vz += DEPTH * nz * ua;
    a.pitchRate += c.nLPm * dn; a.rollRate += c.nLSm * dn; a.yawRate += c.nLYm * dn;

    const ux = c.ux, uy = c.uy;
    const su = a.vx * ux + a.vy * uy + a.pitchRate * c.uLP + a.rollRate * c.uLS + a.yawRate * c.uLY;
    const across = p.across - c.uMass * su;
    const vx = c.vx, vy = c.vy, vz = c.vz;
    const sv = a.vx * vx + a.vy * vy + a.vz * vz + a.pitchRate * c.vLP + a.rollRate * c.vLS + a.yawRate * c.vLY;
    const along = p.along - c.vMass * sv;
    const length = Math.sqrt(across * across + along * along);
    const fraction = length > FRICTION * normal ? 0.59 * normal / length : 1;
    const na = across * fraction, nl = along * fraction;
    const da = na - p.across, dl = nl - p.along;
    p.across = na; p.along = nl;

    ua = aInvM * da;
    a.vx += ux * ua; a.vy += uy * ua;
    a.pitchRate += c.uLPm * da; a.rollRate += c.uLSm * da; a.yawRate += c.uLYm * da;

    ua = aInvM * dl;
    a.vx += vx * ua; a.vy += vy * ua; a.vz += DEPTH * vz * ua;
    a.pitchRate += c.vLPm * dl; a.rollRate += c.vLSm * dl; a.yawRate += c.vLYm * dl;

    const roll = clamp(p.roll - c.rollMass * a.rollRate, ROLL * c.radius * normal);
    const pitch = clamp(p.pitch - c.pitchMass * a.pitchRate, c.rocking * normal);
    const yaw = clamp(p.yaw - c.pitchMass * a.yawRate / YAW, 0.15 * c.radius * normal);
    const dr = roll - p.roll, dp = pitch - p.pitch, dy = yaw - p.yaw;
    p.roll = roll; p.pitch = pitch; p.yaw = yaw;
    a.rollRate += dr * a.invRoll; a.pitchRate += dp * a.invPitch; a.yawRate += dy * YAW * a.invPitch;
  }
}

// Per-body 3D AABB and awake-index scratch for O(N) broadphase setup per substep.
let boxCap = 0;
let minX = new Float64Array(0), maxX = new Float64Array(0);
let minY = new Float64Array(0), maxY = new Float64Array(0);
let minZ = new Float64Array(0), maxZ = new Float64Array(0);
let awakeIdx = new Int32Array(0);

function updateBoxes(pile: Body[]) {
  const n = pile.length;
  if (n > boxCap) {
    boxCap = Math.max(n, 64);
    minX = new Float64Array(boxCap); maxX = new Float64Array(boxCap);
    minY = new Float64Array(boxCap); maxY = new Float64Array(boxCap);
    minZ = new Float64Array(boxCap); maxZ = new Float64Array(boxCap);
    awakeIdx = new Int32Array(boxCap);
  }
  for (let i = 0; i < n; i++) {
    const p = pile[i];
    const ax = p.dx * p.cos, az = p.dz * p.cos;
    const x0 = p.start * ax, x1 = p.end * ax;
    const y0 = p.start * p.sin, y1 = p.end * p.sin;
    const z0 = p.start * az, z1 = p.end * az;
    const w = 1.02 * p.width;
    minX[i] = p.cx + (x0 < x1 ? x0 : x1) - w; maxX[i] = p.cx + (x0 > x1 ? x0 : x1) + w;
    minY[i] = p.cy + (y0 < y1 ? y0 : y1) - w; maxY[i] = p.cy + (y0 > y1 ? y0 : y1) + w;
    minZ[i] = p.cz + (z0 < z1 ? z0 : z1) - w; maxZ[i] = p.cz + (z0 > z1 ? z0 : z1) + w;
  }
}

function pairNarrow(a: Body, b: Body, dt: number, margin: number) {
  if (!touchInto(b, a, margin, touchOut)) return;
  const hx = touchOut.x, hy = touchOut.y, hz = touchOut.z;
  const hnx = touchOut.nx, hny = touchOut.ny, hnz = touchOut.nz, hgap = touchOut.gap;
  let near: Patch | undefined, far: Patch | undefined;
  const patches = a.patches;
  const bGrain = b.log.grain;
  for (let i = 0; i < patches.length; i++) {
    const p = patches[i];
    if (p.other !== bGrain || p.nx * hnx + p.ny * hny + p.nz * hnz < 0.95) continue;
    // When the ends take turns sinking, keep the buried end bearing until it slides off its patch.
    const slip = p.gap < -0.0006 ? PATCH_RADIUS : 0.002;
    const dx = p.x - hx, dy = p.y - hy, dz = p.z - hz;
    if (dx * dx + dy * dy + dz * dz < PATCH_RADIUS * PATCH_RADIUS) near = p;
    else if (p.gap < 0.0006 && p.slip < slip && (!far || p.normal > far.normal)) far = p;
  }
  const c = pushContact(a, b, hx, hy, hz, hnx, hny, hnz, hgap, near, false, dt);
  // Across a gap, wake a sleeper only for an impact this step. Adding
  // gravity's approach to the contact margin can wake it every time it rests.
  if (hgap > Math.max(0.0007, c.impact * dt) && !far) {
    releaseContact(c);
    contactCount--;
    return;
  }
  if (far) pushContact(a, b, far.x, far.y, far.z, far.nx, far.ny, far.nz, far.gap, far, true, dt);
}

function pair(ia: number, ib: number, a: Body, b: Body, dt: number, margin: number) {
  if (maxX[ia] + margin < minX[ib] || maxX[ib] + margin < minX[ia] ||
      maxY[ia] + margin < minY[ib] || maxY[ib] + margin < minY[ia] ||
      maxZ[ia] + margin < minZ[ib] || maxZ[ib] + margin < minZ[ia]) return;
  pairNarrow(a, b, dt, margin);
}

// Reusable scratch for ground() probes (at most 10 probes, 15 corner slots).
const probeS = new Float64Array(10);
const probeU = new Float64Array(10);
const cornerHas = new Uint8Array(16);
const cornerX = new Float64Array(16);
const cornerY = new Float64Array(16);
const cornerZ = new Float64Array(16);
const cornerGap = new Float64Array(16);

function ground(scene: Scene, ia: number, a: Body, dt: number, margin: number) {
  if (minY[ia] > BED_TOP + margin) return;
  const cut = a.bark.split;
  const slope = -a.s > cut ? Math.min(0.5, Math.sqrt(1 - cut * cut) / cut) : 0.5;
  rimInto(a, 0, -1, a.bark, rimOut); probeS[0] = rimOut.side; probeU[0] = rimOut.up;
  rimInto(a, -slope, -1, a.bark, rimOut); probeS[1] = rimOut.side; probeU[1] = rimOut.up;
  rimInto(a, slope, -1, a.bark, rimOut); probeS[2] = rimOut.side; probeU[2] = rimOut.up;
  const steepLow = a.sin > 0.55, steepHigh = a.sin < -0.55;
  if (steepLow || steepHigh) {
    rimInto(a, 0, -1, a.flat, rimOut); probeS[3] = rimOut.side; probeU[3] = rimOut.up;
    rimInto(a, 0, 1, a.flat, rimOut); probeS[4] = rimOut.side; probeU[4] = rimOut.up;
    rimInto(a, -1, 0, a.flat, rimOut); probeS[5] = rimOut.side; probeU[5] = rimOut.up;
    rimInto(a, 1, 0, a.flat, rimOut); probeS[6] = rimOut.side; probeU[6] = rimOut.up;
    rimInto(a, 0, 1, a.bark, rimOut); probeS[7] = rimOut.side; probeU[7] = rimOut.up;
    rimInto(a, -0.5, 1, a.bark, rimOut); probeS[8] = rimOut.side; probeU[8] = rimOut.up;
    rimInto(a, 0.5, 1, a.bark, rimOut); probeS[9] = rimOut.side; probeU[9] = rimOut.up;
  }
  cornerHas.fill(0);
  const dx = a.dx, dz = a.dz, cos = a.cos, sin = a.sin;
  const cx = a.cx, cy = a.cy, cz = a.cz, start = a.start, length = a.length;
  const radii = a.radii, bow = a.bow;
  const bowUp = bow ? a.s * bow.x + a.c * bow.y : 0;
  const bowSide = bow ? a.c * bow.x - a.s * bow.y : 0;
  const topLim = BED_TOP + margin;
  for (let i = 0; i <= 9; i++) {
    const j = i < 3 ? 0 : i < 6 ? 1 : 2;
    const count = (i === 0 && steepLow) || (i === 9 && steepHigh) ? 10 : 3;
    const baseR = radii[j] + (i / 3 - j) * (radii[j + 1] - radii[j]);
    const baseS = start + i * length / 9;
    const slotBase = 2 * Math.round(i / 3);
    for (let l = 0; l < count; l++) {
      const fSide = probeS[l], fUp = probeU[l];
      let r = baseR, s = baseS;
      if (i === 0 || i === 9) {
        endRingInto(a, i / 3, r, fSide, fUp, ringOut);
        r = ringOut.r; s = ringOut.s;
      }
      let h = cos * s - sin * r * fUp, w = r * fSide;
      let y = cy + sin * s + cos * r * fUp;
      if (bow) {
        const bend = crook((s - start) / length, bow.k);
        const up = bend * bowUp;
        h -= sin * up;
        y += cos * up;
        w += bend * bowSide;
      }
      if (y > topLim) continue;
      // bedBase(x, z) never exceeds BED_TOP, so minGap lower-bounds the true gap before querying the bed heightfield.
      const k = l < 3 ? slotBase + (w < 0 ? 1 : 0) : 8 + l - 3;
      const bedCeiling = BED_TOP - 0.36 * r;
      const minGap = y - (bedCeiling > FLOOR ? bedCeiling : FLOOR);
      if (minGap > margin || (cornerHas[k] && cornerGap[k] <= minGap)) continue;
      const x = cx + dx * h - dz * w, z = cz + dz * h + dx * w;
      const gap = y - Math.max(FLOOR, scene.bedBase(x, z) - 0.36 * r);
      if (gap > margin || (cornerHas[k] && cornerGap[k] <= gap)) continue;
      cornerHas[k] = 1;
      cornerX[k] = x; cornerY[k] = y; cornerZ[k] = z; cornerGap[k] = gap;
    }
  }
  // Bed probes keep their order. Two close feet must not both inherit
  // the previous impulse of a single loaded foot.
  let from = 0;
  const patches = a.patches;
  for (let k = 0; k < 16; k++) if (cornerHas[k]) {
    const tx = cornerX[k], ty = cornerY[k], tz = cornerZ[k], tg = cornerGap[k];
    let best = 0.014 * 0.014, old: Patch | undefined;
    for (let i = from; i < patches.length; i++) {
      const p = patches[i];
      if (p.other !== undefined) continue;
      const ex = p.x - tx, ey = p.y - ty, ez = p.z - tz;
      const d = ex * ex + ey * ey + ez * ez;
      if (d < best) { best = d; old = p; from = i + 1; }
    }
    pushContact(a, undefined, tx, ty, tz, 0, 1, 0, tg, old, false, dt);
  }
}

function along(p: Body, t: Touch) {
  const along = (t.y - p.cy) * p.sin + ((t.x - p.cx) * p.dx + (t.z - p.cz) * p.dz) * p.cos;
  return Math.max(0, Math.min(1, (along - p.start) / p.length));
}

function strike(scene: Scene, a: Body, p: Patch, mass: number, impact: number, ny: number) {
  const cosine = p.ny * a.sin + (p.nx * a.dx + p.nz * a.dz) * a.cos;
  const speed = impact * Math.sqrt(Math.max(0, 1 - cosine * cosine));
  if (speed <= 0.5) return;
  const supports = ny < -0.5 ? a.contacts : ny > 0.5 ? a.contacts.map(c => ({ ...c, force: -c.force })) : undefined;
  scene.strikes.push({ grain: a.log.grain, u: along(a, p), mass, speed, supports });
}

function impacts(scene: Scene, a: Body, pile: Body[], dt: number) {
  for (const hit of a.impacts) {
    if (hit.age > 0 && hit.impulse > 0) {
      const { point: p, speed } = hit;
      const mass = Math.min(hit.mass, hit.impulse / speed);
      strike(scene, a, p, mass, speed, p.ny);
      const b = p.other === undefined ? undefined : pile.find(q => q.log.grain === p.other);
      if (b) strike(scene, b, p, mass, speed, -p.ny);
      // A hard blow can reach a bearing through a seated rider. Share only the
      // measured downward reaction, capped by the incoming effective impulse.
      const struck = p.ny < -0.5 ? a : p.ny > 0.5 ? b : undefined;
      const vertical = speed * Math.abs(p.ny);
      if (struck && vertical >= STRIKE_SPEED) {
        const force = struck.contacts.reduce((n, c) => n + Math.max(0, c.force), 0);
        const scale = Math.min(mass / force, dt / vertical);
        for (const q of pile) {
          if (!q.awake || q === a || q === b) continue;
          let load = 0;
          for (const c of q.contacts) if (c.other === struck.log.grain && c.force < 0) load -= c.force;
          if (load) scene.strikes.push({ grain: q.log.grain, mass: load * scale, speed: vertical * q.cos, supports: q.contacts });
        }
      }
      const sparks = Math.min(10, Math.floor(10 * Math.sqrt(0.5 * mass) * speed));
      if (sparks >= 2 && !a.impacts.some(h => !h.impulse)) scene.knocks.push({ x: p.x, y: p.y - SLANT * p.z, sparks });
      hit.impulse = 0;
    }
    hit.age += dt;
  }
  if (a.impacts.length && a.impacts[0].age > 0.07) a.impacts.shift();
}

function record(scene: Scene, c: Contact, dt: number) {
  const { a, b, p, impact } = c;
  const fy = (p.normal * c.ny + p.across * c.uy + p.along * c.vy) / dt;
  let sn = a.vx * c.nx + a.vy * c.ny + a.vz * c.nz + a.pitchRate * c.nLP + a.rollRate * c.nLS + a.yawRate * c.nLY;
  let su = a.vx * c.ux + a.vy * c.uy + a.pitchRate * c.uLP + a.rollRate * c.uLS + a.yawRate * c.uLY;
  let sv = a.vx * c.vx + a.vy * c.vy + a.vz * c.vz + a.pitchRate * c.vLP + a.rollRate * c.vLS + a.yawRate * c.vLY;
  if (b) {
    sn = sn - b.vx * c.nx - b.vy * c.ny - b.vz * c.nz - b.pitchRate * c.nRP - b.rollRate * c.nRS - b.yawRate * c.nRY;
    su = su - b.vx * c.ux - b.vy * c.uy - b.pitchRate * c.uRP - b.rollRate * c.uRS - b.yawRate * c.uRY;
    sv = sv - b.vx * c.vx - b.vy * c.vy - b.vz * c.vz - b.pitchRate * c.vRP - b.rollRate * c.vRS - b.yawRate * c.vRY;
  }
  const slip = Math.sqrt(su * su + sv * sv);
  if (p.normal > 0) {
    // The part of the closing energy spent here, capped by the impulse the solver accepted.
    // Gravity alone adds only 4 cm/s between contacts. Leave resting pressure silent.
    if (impact > 0.08 && p.gap <= impact * dt + SKIN) {
      const energy = 0.5 * impact * Math.min(p.normal, c.nMass * impact);
      if (energy > (scene.impact?.energy ?? 0.00008)) {
        const on = b ? 'wood' : p.y - p.gap > FLOOR ? 'coals' : 'stone';
        scene.impact = { grain: a.log.grain, x: p.x, z: p.z, mass: a.mass, speed: impact, energy, on };
      }
    }
    // Keep the strongest sliding contact above the stone. A rolling foot can be still.
    if (!b && p.y - p.gap > FLOOR && slip > 0.04 && fy * slip > (scene.scrape?.power ?? 0.25)) {
      scene.scrape = { x: p.x, z: p.z, power: fy * slip };
    }
    a.contacts.push({ u: along(a, p), force: fy, other: b?.log.grain });
    if (b) b.contacts.push({ u: along(b, p), force: -fy, other: a.log.grain });
    const hit = a.impacts.find(h => h.point.other === p.other);
    if (hit) {
      if (hit.impulse > 0) hit.impulse += p.normal;
    } else if (impact > 0.5 && p.gap <= impact * dt) {
      const mass = Math.min(c.nMass, 1 / (a.invMass + (b?.invMass ?? 0)));
      a.impacts.push({ point: p, speed: impact, mass, age: 0, impulse: p.normal });
    }
  }
  p.gap += dt * sn;
  p.slip += dt * slip;
  p.x += dt * 0.5 * (a.vx + (b?.vx ?? 0));
  p.y += dt * 0.5 * (a.vy + (b?.vy ?? 0));
  p.z += dt * 0.5 * (a.vz + (b?.vz ?? 0));
  a.patches.push(p);
}

function accelerate(a: Body, dt: number, hand?: Grip) {
  if (a.log.grain === hand?.target.grain) pull(a, hand, dt);
  else if (a.bringing) deliver(a, a.bringing, dt);
  else {
    if (a.adjust) {
      const { age } = a.adjust;
      if (a.contacts.length) {
        // Drag allows almost vz / DEPTH_DRAG of travel after contact. Keep any recoil.
        const limit = a.adjust.depth ? DEPTH_DRAG * depthError(a, a.adjust) : 0;
        if (a.vz * limit > 0) a.vz = clamp(a.vz, Math.abs(limit));
        a.adjust = undefined;
      } else if (age >= 0.1) {
        if (!a.adjust.slide) { a.vx = 0; a.vy = -G * age; }
        else if (a.adjust.depth) a.vy -= SLANT * a.vz;
        if (!a.adjust.slide || a.adjust.depth) a.vz = 0;
        a.pitchRate = 0;
        a.adjust = undefined;
      } else {
        pull(a, a.adjust, dt, age);
        a.adjust = { ...a.adjust, age: age + dt };
      }
    }
    a.vy -= G * dt;
  }
  a.vz *= 1 - dt * DEPTH_DRAG;
  a.yawRate *= 1 - dt * 5;
  a.rollRate *= 1 - dt;
}

function substeps(dt: number, fraction: number, run: (step: number, travel: number) => void) {
  const count = Math.ceil(dt * 240), step = dt / count;
  for (let left = fraction * count; left > 0; left--) run(step, step * Math.min(1, left));
}

export function airborne(p: Body, dt: number, fraction: number, hand?: Grip) {
  const next = { ...p };
  substeps(dt, fraction, (step, travel) => {
    accelerate(next, step, hand);
    integrate(next, travel);
  });
  return next;
}

export function simulate(scene: Scene, pile: Body[], dt: number, hand?: Grip, fraction = 1) {
  substeps(dt, fraction, (step, travel) => move(scene, pile, step, hand, travel));
}

// On a single support the reaction at rest must equal the weight. Its
// lever about the grain must overcome rolling resistance.
function rollsOff(a: Body, c: Contact) {
  if (a.contacts.length > 2) return false;
  const lateral = a.dx * a.vz - a.dz * a.vx;
  const crown = a.rollRate * a.width - lateral;
  if (Math.abs(crown) * REST <= 0.001) return false;
  const sign = Math.sign(crown), limit = ROLL * c.radius;
  const lever = sign * armSpin(a, c.p.x, c.p.y, c.p.z, 0, 1, 0);
  // The support can lift the centre briefly even as the rider rolls off.
  if (a.contacts.length === 1) return lever > limit * Math.abs(c.ny);

  // A moving stack can carry the rider through a temporary tilt. Only
  // extend a two-point roll over an isolated footing on the bed.
  if (a.vy >= 0 || -sign * lateral * REST <= 0.001) return false;
  const base = a === c.a ? c.b! : c.a;
  if (!base.contacts.some(t => t.other === undefined) ||
    base.contacts.some(t => t.other !== undefined && t.other !== a.log.grain)) return false;
  const other = c.a.patches.find(p => p !== c.p && p.other === c.p.other && p.normal > 0);
  if (!other) return false;

  // Both points must drive the roll even if opposing horizontal forces
  // form a couple. Bound the vertical load per unit of horizontal force
  // from below using the steepest reaction in each friction cone.
  const side = a === c.a ? 1 : -1;
  const reserve = (p: Patch, spin: number) => {
    const up = side * p.ny - FRICTION * Math.hypot(p.nx, p.nz);
    return up > 0 ? (spin - limit * Math.abs(p.ny)) * up / Math.hypot(1, FRICTION) : 0;
  };
  const u = reserve(c.p, lever), v = reserve(other, sign * armSpin(a, other.x, other.y, other.z, 0, 1, 0));
  if (u <= 0 || v <= 0) return false;
  const torque = (p: Patch, x: number, z: number) =>
    sign * armSpin(a, p.x, p.y, p.z, x, 0, z) - limit * side * (x * p.nx + z * p.nz);
  return u + v > Math.hypot(torque(c.p, 1, 0) - torque(other, 1, 0), torque(c.p, 0, 1) - torque(other, 0, 1));
}

function move(scene: Scene, pile: Body[], dt: number, hand: Grip | undefined, travel: number) {
  contactCount = 0;
  let fastest = 0;
  for (let i = 0; i < pile.length; i++) {
    const a = pile[i];
    if (!a.awake) continue;
    accelerate(a, dt, hand);
    const speed = Math.sqrt(a.vx * a.vx + a.vy * a.vy + a.vz * a.vz) +
      (Math.abs(a.pitchRate) + Math.abs(a.yawRate)) * a.length * 0.6 + Math.abs(a.rollRate) * a.width;
    if (speed > fastest) fastest = speed;
  }
  updateBoxes(pile);
  const n = pile.length;
  let awakeCount = 0;
  for (let i = 0; i < n; i++) if (pile[i].awake) awakeIdx[awakeCount++] = i;
  const margin = 0.001 + 2 * fastest * dt;
  const pad = margin + 1e-12;
  for (let i = 0; i < n; i++) {
    const a = pile[i];
    const aMinX = minX[i] - pad, aMaxX = maxX[i] + pad;
    const aMinY = minY[i] - pad, aMaxY = maxY[i] + pad;
    const aMinZ = minZ[i] - pad, aMaxZ = maxZ[i] + pad;
    if (a.awake) {
      for (let j = 0; j < i; j++) {
        if (maxX[j] < aMinX || minX[j] > aMaxX ||
            maxY[j] < aMinY || minY[j] > aMaxY ||
            maxZ[j] < aMinZ || minZ[j] > aMaxZ) continue;
        pairNarrow(a, pile[j], dt, margin);
      }
    } else {
      for (let k = 0; k < awakeCount; k++) {
        const j = awakeIdx[k];
        if (j >= i) break;
        if (maxX[j] < aMinX || minX[j] > aMaxX ||
            maxY[j] < aMinY || minY[j] > aMaxY ||
            maxZ[j] < aMinZ || minZ[j] > aMaxZ) continue;
        pairNarrow(a, pile[j], dt, margin);
      }
    }
  }
  // An impact must reach the supports skipped while both pieces slept.
  // Each new contact can wake another neighbour before we solve the pile.
  for (let ci = 0; ci < contactCount; ci++) {
    const { a, b } = contactPool[ci];
    const p = a.awake ? b : a;
    if (!p || p.awake) continue;
    wake(p);
    const i = pile.indexOf(p);
    for (let j = 0; j < pile.length; j++) if (!pile[j].awake) {
      const hi = i > j ? i : j, lo = i > j ? j : i;
      pair(hi, lo, pile[hi], pile[lo], dt, margin);
    }
  }
  for (let i = 0; i < pile.length; i++) {
    const a = pile[i];
    if (!a.awake) continue;
    ground(scene, i, a, dt, margin);
    a.contacts = [];
    a.patches = [];
  }
  // Overlapping fingertips resist roll faster than the hand can steer.
  // Allow 1 N per cm of overlap across a 5 cm span, up to 2 N.
  const held = hand && pile.find(a => a.log.grain === hand.target.grain && a.awake);
  const overlap = held ? 0.05 - 2 * held.width : 0;
  const limit = held && overlap > 0 ? Math.min(2, 100 * overlap) * dt * held.width * held.invRoll : 0;
  let brake = 0;
  for (let ci = 0; ci < contactCount; ci++) {
    const c = contactPool[ci];
    const { a, b, p } = c;
    if (!p.normal) continue;
    const fn = p.normal, fa = p.across, fl = p.along;
    const aInvM = a.invMass;
    let ua = aInvM * fn;
    a.vx += c.nx * ua; a.vy += c.ny * ua; a.vz += DEPTH * c.nz * ua;
    a.pitchRate += c.nLPm * fn; a.rollRate += c.nLSm * fn; a.yawRate += c.nLYm * fn;
    if (b) {
      const ub = b.invMass * fn;
      b.vx -= c.nx * ub; b.vy -= c.ny * ub; b.vz -= DEPTH * c.nz * ub;
      b.pitchRate -= c.nRPm * fn; b.rollRate -= c.nRSm * fn; b.yawRate -= c.nRYm * fn;
    }
    ua = aInvM * fa;
    a.vx += c.ux * ua; a.vy += c.uy * ua;
    a.pitchRate += c.uLPm * fa; a.rollRate += c.uLSm * fa; a.yawRate += c.uLYm * fa;
    if (b) {
      const ub = b.invMass * fa;
      b.vx -= c.ux * ub; b.vy -= c.uy * ub;
      b.pitchRate -= c.uRPm * fa; b.rollRate -= c.uRSm * fa; b.yawRate -= c.uRYm * fa;
    }
    ua = aInvM * fl;
    a.vx += c.vx * ua; a.vy += c.vy * ua; a.vz += DEPTH * c.vz * ua;
    a.pitchRate += c.vLPm * fl; a.rollRate += c.vLSm * fl; a.yawRate += c.vLYm * fl;
    if (b) {
      const ub = b.invMass * fl;
      b.vx -= c.vx * ub; b.vy -= c.vy * ub; b.vz -= DEPTH * c.vz * ub;
      b.pitchRate -= c.vRPm * fl; b.rollRate -= c.vRSm * fl; b.yawRate -= c.vRYm * fl;
    }
    torque(a, b, p.roll, p.pitch, p.yaw);
  }
  for (let i = 0; i < 10; i++) {
    for (let ci = 0; ci < contactCount; ci++) solve(contactPool[ci]);
    if (held && limit) {
      const free = held.rollRate - brake;
      const next = clamp(clamp(free, HAND_TURN) - free, limit);
      held.rollRate += next - brake;
      brake = next;
    }
  }
  for (let ci = 0; ci < contactCount; ci++) record(scene, contactPool[ci], dt);
  for (let i = 0; i < pile.length; i++) {
    const a = pile[i];
    if (!a.awake) continue;
    if (a.impacts.length) impacts(scene, a, pile, dt);
    integrate(a, travel);
    const v = speedSquared(a);
    // A long piece tipping outwards by a millimetre during the rest window
    // can still fall. Allow shorter pieces rocking within their own width to rest.
    const tipping = onEnd(a) && a.cos * a.length > a.width && -a.sin * a.pitchRate * a.length * REST > 0.001;
    // A slow roll can carry a log off its only support even below the usual speed threshold.
    const rolling = a.quiet + dt >= REST && Math.abs(a.rollRate) * a.width * REST > 0.001 &&
      Math.abs(a.dx * a.vz - a.dz * a.vx) * REST > 0.001 && a.contacts[0]?.other !== undefined &&
      a.contacts.every(c => c.other === a.contacts[0].other);
    if (a.bringing || tipping || rolling) a.quiet = 0;
    else if (v < REST_SPEED * REST_SPEED) a.quiet += dt;
    else {
      // A twig rocking on the bed can briefly exceed the limit every cycle. Pause the count at each peak.
      const rocking = a.log.kind === 'twig' && !hand && v < (2 * REST_SPEED) * (2 * REST_SPEED) &&
        a.contacts.length && a.contacts.every(c => c.other === undefined);
      if (!rocking) a.quiet = 0;
    }
  }
  // A contact that goes to sleep on just one side wakes the pile again.
  let mixed: boolean;
  do {
    mixed = false;
    for (let ci = 0; ci < contactCount; ci++) {
      const c = contactPool[ci];
      const { a, b } = c;
      if (!b) continue;
      if (a.quiet >= REST && b.quiet >= REST && c.p.normal > 0 && (rollsOff(a, c) || rollsOff(b, c))) a.quiet = 0;
      if (a.quiet === b.quiet) continue;
      mixed ||= (a.quiet >= REST) !== (b.quiet >= REST);
      a.quiet = b.quiet = Math.min(a.quiet, b.quiet);
    }
  } while (mixed);
  for (let i = 0; i < pile.length; i++) {
    const a = pile[i];
    if (a.awake && a.quiet >= REST) stop(a);
  }
  // Release body/patch references held in the scratch pool before returning.
  for (let ci = 0; ci < contactCount; ci++) {
    releaseContact(contactPool[ci]);
  }
  contactCount = 0;
}
