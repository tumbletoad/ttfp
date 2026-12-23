export const UI_SIZES = [67, 100, 125, 150] as const;
export type UiSize = (typeof UI_SIZES)[number];

// Keep 44 px hit targets even in a short or zoomed window. The meter's
// figures use 300 px of its canvas, the three buttons and their gaps use 208.
export function fit(w: number, h: number, size: UiSize) {
  const k = size === 67 ? 2 / 3 : size / 100;
  const button = Math.min(2 * k, Math.max(1, Math.min((w - 28) / 208, h / 220)));
  const panel = Math.min(1.5 * k, Math.max(1, Math.min((w - 24) / 340, (h - 20) / 280)));
  // In landscape, leave half the view and a crosshair's radius clear beside the 212 px readout.
  const probe = Math.min(panel, Math.max(1, (w / 2 - 26) / 212));
  const meter = Math.min(1.5 * k, Math.max(1, w / 340));
  const beside = 300 * meter + 20 + 208 * button <= w;
  // The tool tray opens below the buttons. In landscape put wood and tools
  // side by side before reducing their hit targets.
  const room = h - 44 * button - 27;
  const across = w >= 480 && room < 340;
  const height = across ? 218 : 340;
  const tray = across ? 1 : Math.min(panel, Math.max(1, Math.min((w - 24) / 250, room / height)));
  return { button, panel, probe, tray, across, compact: room < height, meter, meterTop: beside ? 0 : 16 + 44 * button };
}
