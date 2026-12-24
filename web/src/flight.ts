import type { Tool } from './wood';

/** Steps from the nozzle to the target, as `flight` in jet.wgsl. */
export const FLIGHT = { water: 5, fuel: 12, torch: 3 };
/** Even a tap sends off a stream this many steps long. */
export const SPURT = 5;
/** The longest flight, and the step that sends. */
const RING = 16;
/** In the order they can still land together: the last one was sent last. */
const TOOLS: Tool[] = ['fuel', 'water', 'torch'];

export interface Dab { tool: Tool; x: number; y: number; fresh?: boolean }
/** One press, from its first drop to its last. All of it flies to where the hand was last. */
export interface Spurt { tool: Tool; id: number; x: number; y: number; held: boolean; sent: number }

/** What the tools sent and has yet to land. */
export class Flight {
  /** Leaves the nozzle in this step. */
  sending?: Spurt;
  private readonly ring: (Spurt | undefined)[] = Array(RING);
  private turn = 0;
  private id = 0;

  /** Take the hand's dab for this step and return what lands in it, the newest last. */
  step(hand?: Dab): Spurt[] {
    let s = this.sending;
    if (hand) {
      if (!s?.held || hand.fresh || s.tool !== hand.tool) {
        // The picture keeps as many targets apart as the ring has steps.
        this.id = (this.id + 1) % RING;
        s = { ...hand, id: this.id, held: true, sent: 0 };
      }
      s.x = hand.x;
      s.y = hand.y;
    } else if (s) {
      s.held = false;
      if (s.sent >= SPURT) s = undefined;
    }
    if (s) s.sent++;
    this.sending = s;
    this.ring[this.turn % RING] = s;
    const landing: Spurt[] = [];
    for (const tool of TOOLS) {
      const due = this.ring[(this.turn + RING - FLIGHT[tool]) % RING];
      // A flame goes out with its torch. Liquid already in the air still falls.
      if (due?.tool === tool && (tool !== 'torch' || due === s)) landing.push(due);
    }
    this.turn++;
    return landing;
  }

  /** Send nothing more, not even the rest of a short press. */
  stop(): void {
    this.sending = undefined;
  }

  clear(): void {
    this.stop();
    this.ring.fill(undefined);
  }
}
