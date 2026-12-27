/** One particle of a firework. The kinds are those of fireworks.ts. */
struct Mote {
  p: vec3f, left: f32,
  v: vec3f, life: f32,
  color: vec3f, size: f32,
  tint: vec3f, kind: f32,
  drag: f32, weight: f32, tail: f32,
  /** Seconds since it left or last bounced. Its path behind that bends at a corner. */
  since: f32,
}
const SPARK: f32 = 1.0;
const STAR: f32 = 2.0;
const SMOKE: f32 = 3.0;
const GLINT: f32 = 4.0;
const FLASH: f32 = 5.0;
const PAPER: f32 = 6.0;
const COMET: f32 = 7.0;
