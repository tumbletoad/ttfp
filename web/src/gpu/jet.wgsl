// The way each tool takes to the point of aim, shared by the air it pushes, its spray
// and the picture. Meters in the picture. All three come in from the viewer's side.

/** Samples of the hand, one for each step, and where they, then the spray, start in the buffer. */
const RING: u32 = 32u;
const RING_AT: u32 = 80u;
const SPRAY_AT: u32 = RING_AT + 4u * RING;
/** Half of the puffs rise where a stream lands, half from what runs down and drips. */
const PUFFS: u32 = 192u;
const BEADS: u32 = 768u;
const SPRAY: u32 = PUFFS + BEADS;
/** Where the header keeps the turn of the ring, whether the last step sent and a count to vary the stream by. */
const TURN: u32 = 1u;
const SENT: u32 = 4u;
const COUNT: u32 = 8u;
/** Where each press is aimed, one step ago and now. A second press leaves the first on its way. */
const AIM_AT: u32 = 16u;
const PRESSES: u32 = 16u;

/** Where a stream leaves, how it bows on its way and how many times farther off the target is. */
struct Way { source: vec2f, bow: vec2f, depth: f32 }

/** Steps from the nozzle to the target. */
fn flight(tool: u32) -> f32 {
  return select(select(3.0, 12.0, tool == 2u), 5.0, tool == 1u);
}

fn way(tool: u32, aim: vec2f, half: f32) -> Way {
  if (tool == 1u) {
    // A hose from low on the right.
    return Way(vec2f(mix(aim.x, half, 0.42) + 0.10, -0.05), vec2f(0.0, 0.055), 4.5);
  }
  if (tool == 2u) {
    // A lazy lob from the left that falls onto the wood.
    return Way(vec2f(mix(aim.x, -half, 0.38) - 0.08, -0.05), vec2f(0.0, 0.235), 3.2);
  }
  // The torch is held close.
  return Way(aim + vec2f(0.135, -0.095), vec2f(0.0), 1.7);
}

/** The share of the way in the picture at a share `t` of the flight. Distance shortens the far end. */
fn receding(t: f32, depth: f32) -> f32 { return t * depth / (1.0 + (depth - 1.0) * t); }

fn along_way(w: Way, aim: vec2f, s: f32) -> vec2f {
  return mix(w.source, aim, s) + w.bow * (4.0 * s * (1.0 - s));
}

/** Which way the stream is heading as it lands. */
fn landing(w: Way, aim: vec2f) -> vec2f { return normalize(aim - w.source - 4.0 * w.bow); }
