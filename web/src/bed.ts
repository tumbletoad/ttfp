import { BED_TOP } from './camera';
import { DT } from './grid';
import { gasPerMeter, STEADY } from './life';
import { type Scene, smooth } from './scene';
import type { Wood } from './wood';

// Three tracks under the wood, from back to front. Keep the samples in
// hearth meters so a crop or a change of solver grid can't move a hot spot.
const PITCH = 0.04;
const DEPTH = 0.08;
const COOL = -Math.expm1(-DT / 42);
const TEND = -Math.expm1(-DT / 12);
// At the reference release a hand's breadth of fire heats the coals in a few seconds.
const FEED = DT / (4 * 0.001 * gasPerMeter(STEADY) * 0.10);

/** Coals with less heat than this have gone out. */
const LAST_GLOW = 0.06;
/** How much of a breath reaches coals this far along the bed, as in fire.wgsl. */
const breath = (offset: number) => Math.exp(-((offset / 0.12) ** 2));

export class EmberBed {
  private heat = new Float64Array(0);
  private half = 0;
  private outside = 1;
  private undisturbed = true;

  fit(reach: number): void {
    const half = Math.ceil(reach / PITCH) + 1;
    if (half <= this.half) return;
    const heat = new Float64Array(3 * (2 * half + 1)).fill(this.outside);
    heat.set(this.heat, 3 * (half - this.half));
    this.heat = heat;
    this.half = half;
  }

  save() {
    const { half, outside, undisturbed } = this;
    return { half, outside, undisturbed, heat: Array.from(this.heat) };
  }

  restore({ heat, ...rest }: ReturnType<EmberBed['save']>): void {
    Object.assign(this, rest, { heat: Float64Array.from(heat) });
  }

  at(x: number, z: number): number {
    if (this.undisturbed) return 1;
    const u = x / PITCH + this.half;
    if (u < 0 || u >= 2 * this.half) return this.outside;
    const i = Math.floor(u), f = u - i;
    const d = Math.min(1, Math.abs(z) / DEPTH);
    const k = 3 * i + 1, n = k + (z < 0 ? -1 : 1);
    const a = this.heat[k] + d * (this.heat[n] - this.heat[k]);
    const b = this.heat[k + 3] + d * (this.heat[n + 3] - this.heat[k + 3]);
    return a + f * (b - a);
  }

  // The light and gas see a single strip, weighted toward the thick middle.
  project(out: Float32Array, cell: number): void {
    if (this.undisturbed) {
      out.fill(1);
      return;
    }
    for (let i = 0; i < out.length; i++) {
      const x = (i + 0.5 - out.length / 2) * cell;
      out[i] = 0.5 * this.at(x, 0) + 0.25 * (this.at(x, -DEPTH) + this.at(x, DEPTH));
    }
  }

  /** Signed fraction of a hot bed at the point of impact, radius in meters. */
  disturb(x: number, z: number, delta: number, radius = 0.16): void {
    if (radius <= 0) return;
    if (delta < 0) this.undisturbed = false;
    const left = Math.max(-this.half, Math.ceil((x - radius) / PITCH));
    const right = Math.min(this.half, Math.floor((x + radius) / PITCH));
    for (let i = left; i <= right; i++) {
      const dx = i * PITCH - x;
      for (let j = -1; j <= 1; j++) {
        const dz = j * DEPTH - z;
        const w = smooth(1 - (dx * dx + dz * dz) / (radius * radius));
        const k = 3 * (i + this.half) + 1 + j;
        this.heat[k] = Math.min(1, Math.max(0, this.heat[k] + delta * w));
      }
    }
  }

  /** Air wakes the coals that still glow. Each grows from its own heat, so dead ones stay cold. */
  blow(x: number, amount: number): void {
    if (this.undisturbed) return;
    for (let i = -this.half; i <= this.half; i++) {
      const reach = amount * breath(i * PITCH - x);
      const k = 3 * (i + this.half);
      for (let j = k; j < k + 3; j++) this.heat[j] += reach * Math.max(0, this.heat[j] - LAST_GLOW) * (1 - this.heat[j]);
    }
  }

  /** An undisturbed automatic fire keeps its opening heat without another upload. */
  step(scene: Scene, wood: Wood, waiting = false): boolean {
    // Keep the prepared bed ready. Water and a breath can still change its heat.
    if (waiting) return !this.undisturbed;
    const tending = wood.tending;
    if (tending && this.undisturbed) return false;
    this.undisturbed = false;
    const rate = tending ? TEND : COOL;
    this.outside += (Number(tending) - this.outside) * rate;
    for (let i = -this.half; i <= this.half; i++) {
      // A few sheltered coals stay hot enough to take kindling after the fire dies.
      const target = tending ? 1 : 0.56 * smooth((0.18 - Math.abs(i * PITCH)) / 0.12);
      const k = 3 * (i + this.half);
      for (let j = k; j < k + 3; j++) this.heat[j] += (target - this.heat[j]) * rate;
    }
    for (const log of scene.logs) {
      for (const s of wood.material(log.grain).parts) {
        const flow = wood.data[4 * s.owner + 1];
        if (flow > 0) {
          const gap = Math.max(0, s.y - s.radius - BED_TOP);
          this.disturb(s.x, s.z, FEED * flow / (1 + (gap / 0.08) ** 4));
        }
      }
    }
    // Once the last cold spot rounds back to full heat, send one final
    // uniform bank and let an automatic fire skip these uploads again.
    if (tending && Math.fround(this.outside) === 1 && this.heat.every(h => Math.fround(h) === 1)) {
      this.heat.fill(1);
      this.outside = 1;
      this.undisturbed = true;
    }
    return true;
  }
}
