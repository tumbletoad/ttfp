// The meter: how the fire runs, in red seven-segment digits in the top left corner, as
// the terminal's meter draws them, but at the screen's own pixels. Segments end in
// bevels with thin gaps between them and lean a little. Unlit segments show as faint
// ghosts, lit ones glow softly, and the fire shows through around and behind them.

/** The segments each digit lights, bit `i` for segment a to g. */
const DIGITS = [0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f];
const LIT = 'rgba(255, 44, 22, 0.9)';
const GHOST = 'rgba(255, 44, 22, 0.07)';
const HALO = 'rgba(255, 40, 20, 0.55)';
/** A digit's size in CSS pixels, the thickness of a segment and the gap at its ends, and the lean. */
const HEIGHT = 22;
const WIDTH = 12;
const THICK = 2.6;
const GAP = 0.7;
const LEAN = 0.12;
const SPACE = 4;

type Point = [number, number];

/**
 * Puts the settings gear into `button`: an outline of eight teeth around a hole, as
 * one path, so it is sharp at any pixel ratio. It leans and glows as the digits do,
 * and stands as tall, see `#gear` in template.html.
 */
export function drawGear(button: HTMLButtonElement): void {
  const teeth = 8;
  const outer = 11;
  const root = 8;
  const hole = 3.6;
  const at = (r: number, a: number): string => `${(12 + r * Math.sin(a)).toFixed(3)} ${(12 - r * Math.cos(a)).toFixed(3)}`;
  let d = '';
  for (let k = 0; k < teeth; k++) {
    const a = (2 * Math.PI * k) / teeth;
    const w = Math.PI / teeth;
    d += `${k ? 'L' : 'M'}${at(root, a - 0.62 * w)}L${at(outer, a - 0.36 * w)}L${at(outer, a + 0.36 * w)}L${at(root, a + 0.62 * w)}`;
    d += `A${root} ${root} 0 0 1 ${at(root, a + 1.38 * w)}`;
  }
  d += `ZM${12 + hole} 12A${hole} ${hole} 0 1 0 ${12 - hole} 12A${hole} ${hole} 0 1 0 ${12 + hole} 12Z`;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', d);
  path.setAttribute('fill-rule', 'evenodd');
  svg.append(path);
  button.replaceChildren(svg);
}

/** The six corners of a segment from `p` to `q`, bevelled to a point at both ends. */
function segment(p: Point, q: Point): Point[] {
  const dx = q[0] - p[0];
  const dy = q[1] - p[1];
  const len = Math.hypot(dx, dy);
  const ux = dx / len;
  const uy = dy / len;
  const t = THICK / 2;
  const a: Point = [p[0] + ux * GAP, p[1] + uy * GAP];
  const b: Point = [q[0] - ux * GAP, q[1] - uy * GAP];
  return [
    a,
    [a[0] + ux * t - uy * t, a[1] + uy * t + ux * t],
    [b[0] - ux * t - uy * t, b[1] - uy * t + ux * t],
    b,
    [b[0] - ux * t + uy * t, b[1] - uy * t - ux * t],
    [a[0] + ux * t + uy * t, a[1] + uy * t - ux * t],
  ];
}

/** Segments a to g of a digit with its top left at (x, y), as lines between corners. */
function segments(x: number, y: number): [Point, Point][] {
  const l = x;
  const r = x + WIDTH;
  const t = y;
  const m = y + HEIGHT / 2;
  const b = y + HEIGHT;
  return [
    [[l, t], [r, t]],
    [[r, t], [r, m]],
    [[r, m], [r, b]],
    [[l, b], [r, b]],
    [[l, m], [l, b]],
    [[l, t], [l, m]],
    [[l, m], [r, m]],
  ];
}

export class Meter {
  private readonly ctx: CanvasRenderingContext2D;
  private on = false;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
  }

  show(on: boolean): void {
    this.on = on;
    this.canvas.hidden = !on;
  }

  get shown(): boolean {
    return this.on;
  }

  /** Draws the frames per second, the milliseconds of work a frame takes on this side, and on the GPU when known. */
  draw(fps: number, cpuMs: number, gpuMs: number | undefined): void {
    if (!this.on) return;
    const parts: [string, string][] = [
      [String(Math.round(fps)), 'FPS'],
      [cpuMs.toFixed(1), 'ms'],
    ];
    if (gpuMs !== undefined) parts.push([gpuMs.toFixed(1), 'ms GPU']);
    const dpr = window.devicePixelRatio || 1;
    const cssW = 380;
    const cssH = HEIGHT + 2 * 14;
    if (this.canvas.width !== Math.round(cssW * dpr)) {
      this.canvas.width = Math.round(cssW * dpr);
      this.canvas.height = Math.round(cssH * dpr);
      this.canvas.style.width = `${cssW}px`;
      this.canvas.style.height = `${cssH}px`;
    }
    const c = this.ctx;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, cssW, cssH);
    // A soft press of the fire's light behind the line, so it reads over a flame.
    const fade = c.createLinearGradient(0, 0, cssW, 0);
    fade.addColorStop(0, 'rgba(0, 0, 0, 0.35)');
    fade.addColorStop(0.8, 'rgba(0, 0, 0, 0.2)');
    fade.addColorStop(1, 'rgba(0, 0, 0, 0)');
    c.fillStyle = fade;
    c.fillRect(0, 0, cssW, cssH);
    c.transform(1, 0, -LEAN, 1, LEAN * (14 + HEIGHT), 0);
    let x = 16;
    const y = 14;
    for (const [value, unit] of parts) {
      for (const ch of value) {
        if (ch === '.') {
          c.fillStyle = LIT;
          c.fillRect(x - SPACE + 0.3, y + HEIGHT - THICK, THICK, THICK);
          continue;
        }
        const lit = DIGITS[Number(ch)] ?? 0;
        segments(x, y).forEach(([p, q], i) => {
          const on = (lit >> i) & 1;
          c.beginPath();
          for (const [px, py] of segment(p, q)) c.lineTo(px, py);
          c.closePath();
          c.shadowBlur = on ? 6 : 0;
          c.shadowColor = HALO;
          c.fillStyle = on ? LIT : GHOST;
          c.fill();
        });
        x += WIDTH + SPACE + 2;
      }
      c.shadowBlur = 4;
      c.fillStyle = LIT;
      c.font = '600 11px system-ui, sans-serif';
      c.fillText(unit, x + 1, y + HEIGHT);
      x += c.measureText(unit).width + 18;
    }
    c.shadowBlur = 0;
  }
}
