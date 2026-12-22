// Chestnuts in a pan over the coals. Shake it, or they burn where they lie.

import { BED_TOP, SLANT } from './camera';
import { type Key, Rng } from './rng';
import type { Treat } from './roast';

const COUNT = 7;
const ROOM = 295;
const SIGMA = 5.67e-8;
const COALS = 900;
/** Half the depth of the bed, and how far in front of its middle the pan hangs, meters. */
const BED = 0.1;
const REACH = 0.17;
/** Joules that warm a square meter of the thin iron by one degree, how black it is, and watts to and from the air on both sides. */
const IRON = 2500;
const BLACK = 0.8;
const GAS = 25;
/** The shell browns where it lies on iron of this heat, within `seconds`, and faster when hotter. A side that never turns burns before the middle is done, at any height. */
const SCORCH = { kelvin: 610, seconds: 26, rise: 1500 };
/** Seconds for the heat to reach the middle, and the degrees above 350 K times seconds that cook it. Real ones take a quarter of an hour. */
const SOAKS = 20;
const COOKS = 10_000;
/** The bottom of the pan and half a chestnut along, up and across, meters. */
const FLOOR = 0.082;
const HALF = [0.02, 0.0128, 0.018];
const APART = 0.0365;
/** A jerk of the pan that makes them hop, meters per second squared. */
const JERK = 3;
const DOWN = Math.hypot(1, SLANT);

interface Nut {
  x: number; z: number; up: number;
  vx: number; vz: number; vup: number;
  yaw: number; spin: number;
  /** Half turns it has made, and how far it has rolled toward the last. */
  turns: number; roll: number;
  core: number; done: number;
  /** How black each cheek is. 1 is brown and 2 is burnt. */
  readonly shell: [number, number];
  /** Where the cut bursts open, and how far it gapes. */
  readonly bursts: number; gape: number;
}

export class Chestnuts implements Treat {
  x: number;
  y = -0.1;
  gas = 0;
  readonly wide = 0.16;
  readonly burning = false;
  private vx = 0;
  private vy = 0;
  /** How hot the iron is, kelvin. */
  iron = ROOM;
  readonly nuts: Nut[];
  private readonly rng: Rng;

  constructor(readonly goal: { x: number; y: number }, seed: Key) {
    this.x = goal.x;
    const rng = this.rng = new Rng(seed), first = rng.uniform(0, 2 * Math.PI);
    this.nuts = Array.from({ length: COUNT }, (_, i) => {
      const at = first + 2 * Math.PI * i / (COUNT - 1), r = i ? 0.047 + rng.uniform(-0.005, 0.007) : 0.005, turns = Number(rng.uniform(0, 1) < 0.4);
      return { x: r * Math.cos(at), z: r * Math.sin(at), up: 0, vx: 0, vz: 0, vup: 0, yaw: rng.uniform(0, 2 * Math.PI), spin: 0, turns, roll: Math.PI * turns,
        core: ROOM, done: 0, shell: [0, 0], bursts: rng.uniform(0.35, 0.75), gape: 0 };
    });
  }

  get eaten(): boolean {
    return !this.nuts.length;
  }

  step(coals: number, dt: number): void {
    const ax = (this.goal.x - this.x) * 110 - this.vx * 19, ay = (this.goal.y - this.y) * 110 - this.vy * 19;
    this.vx += ax * dt;
    this.vy += ay * dt;
    this.x += this.vx * dt;
    this.y += this.vy * dt;
    const above = Math.max(this.y + SLANT * REACH - BED_TOP, 0.03);
    const glow = coals * SIGMA * COALS ** 4 * BED / Math.hypot(above, BED);
    this.iron += (BLACK * (glow - 2 * SIGMA * (this.iron ** 4 - ROOM ** 4)) + GAS * (ROOM + this.gas - this.iron)) / IRON * dt;
    const { kelvin, seconds, rise } = SCORCH;
    const burn = this.iron < 400 ? 0 : Math.min(0.5, Math.exp(rise * (1 / kelvin - 1 / this.iron)) / seconds);
    const jerk = Math.hypot(ax, ay) > JERK;
    for (const n of this.nuts) {
      n.core += (this.iron - n.core) * dt / SOAKS;
      n.done += Math.max(0, n.core - 350) * dt / COOKS;
      if (!n.up) n.shell[n.turns % 2] += burn * dt;
      const bursts = n.done > n.bursts;
      if (!n.up && (bursts && !n.gape || jerk && this.rng.uniform(0, 1) < 12 * dt)) {
        n.vup = this.rng.uniform(0.25, jerk ? 0.65 : 0.4);
        n.vx += this.rng.uniform(-0.12, 0.12);
        n.vz += this.rng.uniform(-0.12, 0.12);
        n.spin = this.rng.uniform(-9, 9);
        n.turns += Number(jerk && this.rng.uniform(0, 1) < 0.6);
      }
      if (bursts) n.gape = Math.min(1, n.gape + 1.5 * dt);
      // In the pan it slides against the jerk. In the air it keeps its way.
      if (n.up || n.vup > 0) {
        n.vup -= 9.8 * dt;
        n.up = Math.max(0, n.up + n.vup * dt);
        if (!n.up) n.vup = 0;
      } else {
        const drag = Math.exp(-8 * dt);
        n.vx = (n.vx - 0.5 * ax * dt) * drag;
        n.vz *= drag;
        n.spin *= drag;
      }
      n.x += n.vx * dt;
      n.z += n.vz * dt;
      n.yaw += n.spin * dt;
      n.roll += (Math.PI * n.turns - n.roll) * Math.min(1, 14 * dt);
    }
    for (const [i, a] of this.nuts.entries()) for (const b of this.nuts.slice(i + 1)) {
      const dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz) || 1e-3, push = (APART - d) / 2 / d;
      if (push <= 0 || Math.abs(a.up - b.up) > HALF[1]) continue;
      a.x -= push * dx;
      a.z -= push * dz;
      b.x += push * dx;
      b.z += push * dz;
    }
    for (const n of this.nuts) {
      const r = Math.hypot(n.x, n.z), most = FLOOR - 0.016;
      if (r <= most) continue;
      const out = Math.max(0, (n.vx * n.x + n.vz * n.z) / r);
      n.vx -= 1.3 * out * n.x / r;
      n.vz -= 1.3 * out * n.z / r;
      n.x *= most / r;
      n.z *= most / r;
    }
  }

  /** Where a chestnut shows in the picture. The pan lies level, seen from a little above. */
  private seen({ x, z, up }: Nut): { x: number; y: number } {
    return { x: this.x + x, y: this.y + (up + HALF[1] - SLANT * z) / DOWN };
  }

  under(x: number, y: number): boolean {
    return Math.abs(x - this.x) < 0.11 && Math.abs(y - this.y - 0.01) < 0.06;
  }

  /** Takes the chestnut at this place, or the best one. */
  eat(at?: { x: number; y: number }): string {
    const worth = (n: Nut): number => {
      if (!at) return -Math.abs(n.done - 1.2) - Math.max(...n.shell);
      const p = this.seen(n);
      return -Math.hypot(p.x - at.x, p.y - at.y);
    };
    const best = this.nuts.reduce((a, b) => worth(b) > worth(a) ? b : a);
    this.nuts.splice(this.nuts.indexOf(best), 1);
    const most = Math.max(...best.shell), least = Math.min(...best.shell);
    if (least > 1.7) return 'Charcoal.';
    if (best.done < 0.4) return 'Raw and hard.';
    if (most > 1.7) return 'Burnt on one side. Shake the pan.';
    if (best.done < 0.85) return 'Still a bit firm.';
    return best.done > 2 ? 'Dry and chewy.' : 'Sweet and soft. Perfect.';
  }

  pack(data: Float32Array): void {
    const hand = [this.x + 0.3, -0.12];
    // The handle lies in the plane of the pan.
    const dx = 0.3, dz = (this.y + 0.12) * DOWN / SLANT, l = Math.hypot(dx, dz);
    data.set([this.x, this.y, this.x + 0.097 * dx / l, this.y + (0.015 - 0.097 * SLANT * dz / l) / DOWN, ...hand, this.nuts.length, this.iron]);
    this.nuts.forEach((n, i) => data.set([n.x, n.up + HALF[1], n.z, n.yaw, n.roll, ...n.shell, n.gape], 8 + 8 * i));
  }
}
