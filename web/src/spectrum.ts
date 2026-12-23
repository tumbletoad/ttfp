// The color of the light a flame gives off, as terminal/src/fire/spectrum.rs: Planck spectrum
// to CIE XYZ to linear sRGB.

export const MAX_TEMP = 2600;
export const SOOT_LEN = 2048;
const C2 = 1.438777e-2;
/** Soot emits more at short wavelengths than a blackbody (Hottel and Broughton). */
const SOOT_ALPHA = 1.39;
/** The flame takes the color of this temperature as the fire light, kelvin. */
const LIGHT_TEMP = 1450;

type Rgb = [number, number, number];

function lobe(nm: number, mu: number, below: number, above: number): number {
  const t = (nm - mu) / (nm < mu ? below : above);
  return Math.exp(-0.5 * t * t);
}

/** CIE 1931 2° color matching functions, the multi-lobe fit of Wyman, Sloan and Shirley. */
function cmf(nm: number): Rgb {
  return [
    1.056 * lobe(nm, 599.8, 37.9, 31.0) + 0.362 * lobe(nm, 442.0, 16.0, 26.7) - 0.065 * lobe(nm, 501.1, 20.4, 26.2),
    0.821 * lobe(nm, 568.8, 46.9, 40.5) + 0.286 * lobe(nm, 530.9, 16.3, 31.1),
    1.217 * lobe(nm, 437.0, 11.8, 36.0) + 0.681 * lobe(nm, 459.0, 26.0, 13.8),
  ];
}

function toSrgb([x, y, z]: Rgb): Rgb {
  return [
    Math.max(3.2406 * x - 1.5372 * y - 0.4986 * z, 0),
    Math.max(-0.9689 * x + 1.8758 * y + 0.0415 * z, 0),
    Math.max(0.0557 * x - 0.204 * y + 1.057 * z, 0),
  ];
}

const luminance = ([r, g, b]: Rgb): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** Linear sRGB of glowing soot from 0 K to `MAX_TEMP`, as vec4s. Soot at 1500 K has luminance 1. */
export function sootTable(): Float32Array {
  // Only Planck's denominator changes with temperature.
  const bands: { m: number; numerator: number; emissivity: number; c: Rgb }[] = [];
  for (let nm = 380; nm <= 780; nm += 5) {
    const m = nm * 1e-9;
    bands.push({ m, numerator: m ** -5, emissivity: (m * 1e6) ** -SOOT_ALPHA, c: cmf(nm) });
  }
  function soot(kelvin: number): Rgb {
    const xyz: Rgb = [0, 0, 0];
    for (const { m, numerator, emissivity, c } of bands) {
      const planck = numerator / (Math.exp(C2 / (m * kelvin)) - 1);
      for (let i = 0; i < 3; i++) xyz[i] += c[i] * planck * emissivity;
    }
    return toSrgb(xyz);
  }

  const scale = 1 / luminance(soot(1500));
  const out = new Float32Array(4 * SOOT_LEN);
  for (let i = 1; i < SOOT_LEN; i++) {
    const rgb = soot((i * MAX_TEMP) / (SOOT_LEN - 1));
    for (let c = 0; c < 3; c++) out[4 * i + c] = rgb[c] * scale;
  }
  return out;
}

/** Linear sRGB of the flame front, where CH and C2 radicals glow blue and green. */
export function flameFront(): Rgb {
  const a = cmf(431);
  const b = cmf(516);
  const rgb = toSrgb([a[0] + b[0], a[1] + b[1], a[2] + b[2]]);
  const max = Math.max(...rgb);
  return [rgb[0] / max, rgb[1] / max, rgb[2] / max];
}

/** Color of the fire light, luminance 1. */
export function tint(table: Float32Array): Rgb {
  const i = Math.floor((LIGHT_TEMP / MAX_TEMP) * (SOOT_LEN - 1));
  const rgb: Rgb = [table[4 * i], table[4 * i + 1], table[4 * i + 2]];
  const l = luminance(rgb);
  return [rgb[0] / l, rgb[1] / l, rgb[2] / l];
}
