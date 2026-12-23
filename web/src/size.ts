export const UI_SIZES = [67, 100, 125, 150] as const;
export type UiSize = (typeof UI_SIZES)[number];

/** The ten tiles and their gaps in one row, in tiles, as the page's styles lay them out. */
const ROW = 12.64;

/** The thermometer's width and height above the bottom edge, upright and flat. */
export const TALL = [264, 227] as const, FLAT = [384, 125] as const;

// Keep 44 px hit targets even in a short or zoomed window. In one row the tiles sit in the
// middle with room for Settings in the corner. A narrow window wraps them, Settings included.
export function fit(w: number, h: number, size: UiSize, withMeter = true) {
  const k = size === 67 ? 2 / 3 : size / 100;
  const rows = w >= 44 * ROW + 136 ? 1 : w >= 316 ? 2 : 3;
  const tile = Math.max(44, rows === 1
    ? Math.min(88 * k, 0.56 * k * w / ROW, (w - 72) / (ROW + 2), 0.13 * h)
    : rows === 2 ? Math.min(55 * k, (w - 28) / 6.8, 0.14 * h) : 0);
  const gap = Math.min(0.13 * tile, rows === 2 ? (w - 28) / 6 - tile : Infinity);
  // Give the tiles air at the edges of a large window.
  const inset = rows === 1 && h >= 600 ? Math.min(24, Math.max(12, 0.28 * tile)) : 10;
  const bottom = inset + rows * tile + (rows - 1) * gap;
  // Below the tiles the settings need about 410 px at their own size to show without scrolling.
  const below = h - bottom - 22;
  const roomy = rows === 1 && below >= 410;
  const panel = Math.min(1.5 * k, Math.max(1, Math.min((w - 24) / 340, roomy ? below / 410 : (h - 20) / 280)));
  // The meter's figures use 300 px of its canvas. Where they do not fit beside the tiles
  // at three quarters of their size, the meter steps aside while the tiles are down.
  const beside = rows === 1 ? ((w - ROW * tile) / 2 - 8) / 300 : 0;
  const crowded = beside < 0.75;
  const meter = crowded ? 1 : Math.min(1.5 * k, beside);
  // The thermometer stands on the bottom edge and takes under a quarter of a tall window. A short one lays it flat.
  const flat = h < 560 && w >= 390;
  const [across, high] = flat ? FLAT : TALL;
  const probe = Math.max(1, Math.min(1.5 * k, 0.24 * k * h / high, (w - 16) / across));
  // The heat map's colors stand at the left, above the thermometer where the two would touch.
  const foot = h - ((w - across * probe) / 2 < 84 ? high * probe + 16 : 60);
  const above = withMeter ? 50 * meter : 0;
  // Where the tiles leave no room above it either, they cover the colors while they are down.
  const cramped = foot - Math.max(bottom, above) < 110;
  const head = Math.max(cramped ? 0 : bottom, above) + 24;
  const legend = Math.max(60, Math.min(420, 0.5 * h, foot - head));
  const legendTop = Math.max(head, Math.min((h - legend) / 2, foot - legend));
  return { tile, gap, inset, rows, bottom, roomy, panel, probe, flat, legend, legendTop, cramped, crowded, meter };
}
