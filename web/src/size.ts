export const UI_SIZES = [67, 100, 125, 150] as const;
export type UiSize = (typeof UI_SIZES)[number];

// Keep 44 px hit targets even in a short or zoomed window. The meter's
// figures use 300 px of its canvas, the three buttons and their gaps use 208.
export function fit(w: number, h: number, size: UiSize, withMeter = true) {
  const k = size === 67 ? 2 / 3 : size / 100;
  const button = Math.min(2 * k, Math.max(1, Math.min((w - 28) / 208, h / 220)));
  const panel = Math.min(1.5 * k, Math.max(1, Math.min((w - 24) / 340, (h - 20) / 280)));
  const meter = Math.min(1.5 * k, Math.max(1, w / 340));
  const beside = 300 * meter + 20 + 208 * button <= w;
  const meterTop = beside ? 0 : 16 + 44 * button;
  // Keep the 212 px readout in the opposite half from the pin. On a narrow
  // phone, split the space below the meter instead (170 px with remote hints).
  const top = (withMeter ? meterTop + meter * 50 : 10 + 44 * button) + 8;
  const split = (top + h - 10) / (2 * h);
  const probe = Math.min(panel, Math.max(1, w >= 476 ? (w / 2 - 26) / 212 : (h * split - top - 14) / 170));
  // The tool tray opens below the buttons. In landscape put wood and tools
  // side by side before reducing their hit targets.
  const room = h - 44 * button - 27;
  const across = w >= 480 && room < 340;
  const height = across ? 218 : 340;
  const tray = across ? 1 : Math.min(panel, Math.max(1, Math.min((w - 24) / 250, room / height)));
  return { button, panel, probe, split, tray, across, compact: room < height, meter, meterTop };
}
