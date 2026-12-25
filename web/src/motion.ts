import { BED_TOP, FLOOR, SLANT } from './camera';
import type { Log, Scene } from './scene';
import { crook, endRing, kilograms, type Piece, rim, type Touch, touch } from './solid';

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

type Row = ReturnType<typeof row>;

function arm(a: Body, hit: Touch, x: number, y: number, z: number) {
  const dx = hit.x - a.cx, dy = hit.y - a.cy, dz = hit.z - a.cz;
  const tx = dy * z - dz * y, ty = dz * x - dx * z, tz = dx * y - dy * x;
  const pitch = tz * a.dx - tx * a.dz, spin = -a.cos * (tx * a.dx + tz * a.dz) - a.sin * ty;
  return { pitch, spin, yaw: -ty,
    inverse: a.invMass * (x * x + y * y + DEPTH * z * z) + a.invPitch * (pitch * pitch + YAW * ty * ty) + a.invRoll * spin * spin };
}

function row(a: Body, b: Body | undefined, hit: Touch, x: number, y: number, z: number) {
  const left = arm(a, hit, x, y, z), right = b && arm(b, hit, x, y, z);
  return { x, y, z, left, right, mass: 1 / (left.inverse + (right?.inverse ?? 0)) };
}

function speed(a: Body, b: Body | undefined, r: Row) {
  const u = a.vx * r.x + a.vy * r.y + a.vz * r.z + a.pitchRate * r.left.pitch + a.rollRate * r.left.spin + a.yawRate * r.left.yaw;
  return b ? u - b.vx * r.x - b.vy * r.y - b.vz * r.z - b.pitchRate * r.right!.pitch -
    b.rollRate * r.right!.spin - b.yawRate * r.right!.yaw : u;
}

function apply(a: Body, b: Body | undefined, r: Row, f: number) {
  const u = a.invMass * f;
  a.vx += r.x * u; a.vy += r.y * u; a.vz += DEPTH * r.z * u;
  a.pitchRate += r.left.pitch * a.invPitch * f;
  a.rollRate += r.left.spin * a.invRoll * f;
  a.yawRate += r.left.yaw * YAW * a.invPitch * f;
  if (b) {
    const v = b.invMass * f;
    b.vx -= r.x * v; b.vy -= r.y * v; b.vz -= DEPTH * r.z * v;
    b.pitchRate -= r.right!.pitch * b.invPitch * f;
    b.rollRate -= r.right!.spin * b.invRoll * f;
    b.yawRate -= r.right!.yaw * YAW * b.invPitch * f;
  }
}

function torque(a: Body, b: Body | undefined, roll: number, pitch: number, yaw: number) {
  a.rollRate += roll * a.invRoll; a.pitchRate += pitch * a.invPitch; a.yawRate += yaw * YAW * a.invPitch;
  if (b) { b.rollRate -= roll * b.invRoll; b.pitchRate -= pitch * b.invPitch; b.yawRate -= yaw * YAW * b.invPitch; }
}

// Inside the bevel slope the load bears on the flat cut. Its sampled lips
// already supply the rocking moment, with no yielding bark under them.
const onEnd = (a: Body) => a.cos <= 0.55 * Math.abs(a.sin);

type Contact = ReturnType<typeof contact>;

function contact(a: Body, b: Body | undefined, t: Touch, old: Patch | undefined, dt: number) {
  const { nx, ny, nz, gap } = t;
  const n = row(a, b, t, nx, ny, nz);
  const span = Math.sqrt(nx * nx + ny * ny);
  const x = span ? ny / span : 1, y = span ? -nx / span : 0;
  const u = row(a, b, t, x, y, 0), v = row(a, b, t, -nz * y, nz * x, nx * y - ny * x);
  const impact = -speed(a, b, n);
  const goal = gap > 0 ? -gap / dt : Math.min(0.35, 0.22 * Math.max(0, -gap - SKIN) / dt);
  // Reusing the pitch torque as the load crosses a support can keep a tall stack rocking.
  const p: Patch = { x: t.x, y: t.y, z: t.z, nx, ny, nz, gap, other: b?.log.grain, slip: t === old ? old.slip : 0,
    normal: old?.normal ?? 0, across: old?.across ?? 0, along: old?.along ?? 0,
    roll: old?.roll ?? 0, pitch: 0, yaw: old?.yaw ?? 0 };
  const radius = Math.min(a.width, b?.width ?? Infinity);
  return { a, b, n, u, v, p, goal, impact: old && old.normal > 0 ? 0 : impact,
    pitchMass: 1 / (a.invPitch + (b?.invPitch ?? 0)), rollMass: 1 / (a.invRoll + (b?.invRoll ?? 0)),
    radius, rocking: !b && onEnd(a) ? 0 : 0.13 * radius };
}

function solve({ a, b, n, u, v, p, goal, radius, rocking, pitchMass, rollMass }: Contact) {
  const normal = Math.max(0, p.normal + n.mass * (goal - speed(a, b, n)));
  if (!normal && !p.normal) return;
  apply(a, b, n, normal - p.normal);
  p.normal = normal;
  const across = p.across - u.mass * speed(a, b, u);
  const along = p.along - v.mass * speed(a, b, v);
  const length = Math.sqrt(across * across + along * along);
  const fraction = length > FRICTION * normal ? 0.59 * normal / length : 1;
  apply(a, b, u, across * fraction - p.across);
  apply(a, b, v, along * fraction - p.along);
  p.across = across * fraction; p.along = along * fraction;
  const roll = clamp(p.roll - rollMass * (a.rollRate - (b?.rollRate ?? 0)), ROLL * radius * normal);
  const pitch = clamp(p.pitch - pitchMass * (a.pitchRate - (b?.pitchRate ?? 0)), rocking * normal);
  const yaw = clamp(p.yaw - pitchMass * (a.yawRate - (b?.yawRate ?? 0)) / YAW, 0.15 * radius * normal);
  torque(a, b, roll - p.roll, pitch - p.pitch, yaw - p.yaw);
  p.roll = roll; p.pitch = pitch; p.yaw = yaw;
}

const distance = (a: Touch, b: Touch) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2;

function pair(contacts: Contact[], a: Body, b: Body, dt: number, margin: number) {
  const r = a.width + b.width + margin;
  if (Math.abs(a.cx - b.cx) > r + 0.65 * (a.length + b.length) ||
    Math.abs(a.cy - b.cy) > r + 0.65 * (Math.abs(a.sin) * a.length + Math.abs(b.sin) * b.length)) return;
  const hit = touch(b, a, margin);
  if (!hit) return;
  let near: Patch | undefined, far: Patch | undefined;
  for (const p of a.patches) {
    if (p.other !== b.log.grain || p.nx * hit.nx + p.ny * hit.ny + p.nz * hit.nz < 0.95) continue;
    // When the ends take turns sinking, keep the buried end bearing until it slides off its patch.
    const slip = p.gap < -0.0006 ? PATCH_RADIUS : 0.002;
    if (distance(p, hit) < PATCH_RADIUS ** 2) near = p;
    else if (p.gap < 0.0006 && p.slip < slip && (!far || p.normal > far.normal)) far = p;
  }
  const c = contact(a, b, hit, near, dt);
  // Across a gap, wake a sleeper only for an impact this step. Adding
  // gravity's approach to the contact margin can wake it every time it rests.
  if (hit.gap > Math.max(0.0007, c.impact * dt) && !far) return;
  contacts.push(c);
  if (far) contacts.push(contact(a, b, far, far, dt));
}

function ground(scene: Scene, contacts: Contact[], a: Body, dt: number, margin: number) {
  if (a.cy + Math.min(a.start * a.sin, a.end * a.sin) > BED_TOP + a.width + margin) return;
  const cut = a.bark.split;
  const slope = -a.s > cut ? Math.min(0.5, Math.sqrt(1 - cut * cut) / cut) : 0.5;
  const feet = [rim(a, 0, -1), rim(a, -slope, -1), rim(a, slope, -1)];
  const corners: Touch[] = [];
  for (let i = 0; i <= 9; i++) {
    const j = Math.min(2, Math.floor(i / 3));
    const probes = (i === 0 && a.sin > 0.55) || (i === 9 && a.sin < -0.55) ? [
      ...feet, rim(a, 0, -1, a.flat), rim(a, 0, 1, a.flat), rim(a, -1, 0, a.flat), rim(a, 1, 0, a.flat),
      rim(a, 0, 1), rim(a, -0.5, 1), rim(a, 0.5, 1),
    ] : feet;
    for (let l = 0; l < probes.length; l++) {
      const foot = probes[l];
      let r = a.radii[j] + (i / 3 - j) * (a.radii[j + 1] - a.radii[j]);
      let s = a.start + i * a.length / 9;
      if (i === 0 || i === 9) ({ r, s } = endRing(a, i / 3, r, foot));
      let h = a.cos * s - a.sin * r * foot.up, w = r * foot.side;
      let y = a.cy + a.sin * s + a.cos * r * foot.up;
      if (a.bow) {
        const bend = crook((s - a.start) / a.length, a.bow.k);
        const up = bend * (a.s * a.bow.x + a.c * a.bow.y);
        h -= a.sin * up;
        y += a.cos * up;
        w += bend * (a.c * a.bow.x - a.s * a.bow.y);
      }
      const x = a.cx + a.dx * h - a.dz * w, z = a.cz + a.dz * h + a.dx * w;
      if (y > BED_TOP + margin) continue;
      const gap = y - Math.max(FLOOR, scene.bedBase(x, z) - 0.36 * r);
      const k = l < feet.length ? 2 * Math.round(i / 3) + (w < 0 ? 1 : 0) : 8 + l - feet.length;
      if (gap > margin || (corners[k] && corners[k].gap <= gap)) continue;
      corners[k] = { x, y, z, nx: 0, ny: 1, nz: 0, gap };
    }
  }
  // Bed probes keep their order. Two close feet must not both inherit
  // the previous impulse of a single loaded foot.
  let from = 0;
  for (const t of corners) if (t) {
    let best = 0.014 ** 2, old: Patch | undefined;
    for (let i = from; i < a.patches.length; i++) {
      const p = a.patches[i];
      if (p.other !== undefined) continue;
      const d = distance(p, t);
      if (d < best) { best = d; old = p; from = i + 1; }
    }
    contacts.push(contact(a, undefined, t, old, dt));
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
  const { a, b, p, n, u, v, impact } = c;
  const fy = (p.normal * n.y + p.across * u.y + p.along * v.y) / dt;
  const slip = Math.sqrt(speed(a, b, u) ** 2 + speed(a, b, v) ** 2);
  if (p.normal > 0) {
    // The part of the closing energy spent here, capped by the impulse the solver accepted.
    // Gravity alone adds only 4 cm/s between contacts. Leave resting pressure silent.
    if (impact > 0.08 && p.gap <= impact * dt + SKIN) {
      const energy = 0.5 * impact * Math.min(p.normal, n.mass * impact);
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
      const mass = Math.min(n.mass, 1 / (a.invMass + (b?.invMass ?? 0)));
      a.impacts.push({ point: p, speed: impact, mass, age: 0, impulse: p.normal });
    }
  }
  p.gap += dt * speed(a, b, n);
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
  const lever = sign * arm(a, c.p, 0, 1, 0).spin;
  // The support can lift the centre briefly even as the rider rolls off.
  if (a.contacts.length === 1) return lever > limit * Math.abs(c.n.y);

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
  const u = reserve(c.p, lever), v = reserve(other, sign * arm(a, other, 0, 1, 0).spin);
  if (u <= 0 || v <= 0) return false;
  const torque = (p: Patch, x: number, z: number) =>
    sign * arm(a, p, x, 0, z).spin - limit * side * (x * p.nx + z * p.nz);
  return u + v > Math.hypot(torque(c.p, 1, 0) - torque(other, 1, 0), torque(c.p, 0, 1) - torque(other, 0, 1));
}

function move(scene: Scene, pile: Body[], dt: number, hand: Grip | undefined, travel: number) {
  const contacts: Contact[] = [];
  let fastest = 0;
  for (const a of pile) {
    if (!a.awake) continue;
    accelerate(a, dt, hand);
    fastest = Math.max(fastest, Math.sqrt(a.vx ** 2 + a.vy ** 2 + a.vz ** 2) +
      (Math.abs(a.pitchRate) + Math.abs(a.yawRate)) * a.length * 0.6 + Math.abs(a.rollRate) * a.width);
  }
  const margin = 0.001 + 2 * fastest * dt;
  for (let i = 0; i < pile.length; i++) {
    const a = pile[i];
    for (let j = 0; j < i; j++) {
      const b = pile[j];
      if (a.awake || b.awake) pair(contacts, a, b, dt, margin);
    }
  }
  // An impact must reach the supports skipped while both pieces slept.
  // Each new contact can wake another neighbour before we solve the pile.
  for (const { a, b } of contacts) {
    const p = a.awake ? b : a;
    if (!p || p.awake) continue;
    wake(p);
    const i = pile.indexOf(p);
    for (let j = 0; j < pile.length; j++) if (!pile[j].awake) {
      pair(contacts, pile[Math.max(i, j)], pile[Math.min(i, j)], dt, margin);
    }
  }
  for (const a of pile) if (a.awake) {
    ground(scene, contacts, a, dt, margin);
    a.contacts = [];
    a.patches = [];
  }
  // Overlapping fingertips resist roll faster than the hand can steer.
  // Allow 1 N per cm of overlap across a 5 cm span, up to 2 N.
  const held = hand && pile.find(a => a.log.grain === hand.target.grain && a.awake);
  const overlap = held ? 0.05 - 2 * held.width : 0;
  const limit = held && overlap > 0 ? Math.min(2, 100 * overlap) * dt * held.width * held.invRoll : 0;
  let brake = 0;
  for (const { a, b, p, n, u, v } of contacts) {
    if (!p.normal) continue;
    apply(a, b, n, p.normal);
    apply(a, b, u, p.across);
    apply(a, b, v, p.along);
    torque(a, b, p.roll, p.pitch, p.yaw);
  }
  for (let i = 0; i < 10; i++) {
    for (const c of contacts) solve(c);
    if (held && limit) {
      const free = held.rollRate - brake;
      const next = clamp(clamp(free, HAND_TURN) - free, limit);
      held.rollRate += next - brake;
      brake = next;
    }
  }
  for (const c of contacts) record(scene, c, dt);
  for (const a of pile) if (a.awake) {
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
    else if (v < REST_SPEED ** 2) a.quiet += dt;
    else {
      // A twig rocking on the bed can briefly exceed the limit every cycle. Pause the count at each peak.
      const rocking = a.log.kind === 'twig' && !hand && v < (2 * REST_SPEED) ** 2 &&
        a.contacts.length && a.contacts.every(c => c.other === undefined);
      if (!rocking) a.quiet = 0;
    }
  }
  // A contact that goes to sleep on just one side wakes the pile again.
  let mixed: boolean;
  do {
    mixed = false;
    for (const c of contacts) {
      const { a, b } = c;
      if (!b) continue;
      if (a.quiet >= REST && b.quiet >= REST && c.p.normal > 0 && (rollsOff(a, c) || rollsOff(b, c))) a.quiet = 0;
      if (a.quiet === b.quiet) continue;
      mixed ||= (a.quiet >= REST) !== (b.quiet >= REST);
      a.quiet = b.quiet = Math.min(a.quiet, b.quiet);
    }
  } while (mixed);
  for (const a of pile) if (a.awake && a.quiet >= REST) stop(a);
}
