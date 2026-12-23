// Seven-segment digits. Segments end in bevels with thin gaps between them.

/** The segments each digit lights, bit `i` for segment a to g. */
export const DIGITS = [0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f];

type Point = [number, number];

/** The six corners of a segment from `p` to `q`, bevelled to a point at both ends. */
export function segment(p: Point, q: Point, thick: number, gap: number): Point[] {
  const dx = q[0] - p[0];
  const dy = q[1] - p[1];
  const len = Math.hypot(dx, dy);
  const ux = dx / len;
  const uy = dy / len;
  const t = thick / 2;
  const a: Point = [p[0] + ux * gap, p[1] + uy * gap];
  const b: Point = [q[0] - ux * gap, q[1] - uy * gap];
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
export function segments(x: number, y: number, width: number, height: number): [Point, Point][] {
  const l = x;
  const r = x + width;
  const t = y;
  const m = y + height / 2;
  const b = y + height;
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

/** An SVG path of the segments that `text` lights, each digit 12 by 22 and 18 from the next. A dash lights the middle. */
export function outline(text: string): string {
  return Array.from(text, (ch, k) => {
    const lit = ch === '-' ? 0x40 : DIGITS[ch === ' ' ? NaN : Number(ch)] ?? 0;
    return segments(18 * k, 0, 12, 22).map(([p, q], i) => (lit >> i) & 1 ?
      'M' + segment(p, q, 3, 0.7).map(c => c.map(v => +v.toFixed(2)).join(' ')).join('L') + 'Z' : '').join('');
  }).join('');
}
