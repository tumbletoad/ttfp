export const UI_SIZES = [67, 100, 125, 150] as const;
export type UiSize = (typeof UI_SIZES)[number];

/** Twelve tiles, eight gaps and three spaces between groups in one row. */
const ROW = 12 + 8 * 0.1 + 3 * 0.2;

/** The thermometer's width and height above the bottom edge, upright and flat. */
export const TALL = [264, 227] as const, FLAT = [398, 125] as const;
/** The bare readings the same way: on two lines, on four, and on four small ones. */
export const STRIPS = [[480, 64], [230, 96], [226, 62]] as const;

/** The room the reticle needs around its spot, and what the spot must gain before the readings move back. */
const REACH = 16, SLACK = 12;
/** The tool's label: one line of a 44 px button in its border. */
export const LABEL = 46;
/** The room the heat map's scale takes at the left. */
const SCALE = 84;

/** The window, the scale of its text, and what stands in it: its width and height above the bottom edge, and the gap below it.
 *  A finger also has the menu button at the top right: how far it reaches in and down.
 *  The tool's label hangs at the top or below the meter, with the rack of fireworks under it: how far down each reaches.
 *  With `hover` the aim follows a mouse. */
export interface Stand { w: number; h: number; ui: number; across: number; high: number; foot: number; slim: boolean; tiles: number; menu?: { wide: number; low: number }; label?: number; rack?: number; hover?: boolean }

/** Where the instrument or the bare readings leave the spot at x, y in sight: how far to the right of the middle
 *  and above the usual place. An instrument steps aside where the window has the width. Everything else goes up. */
export function step({ w, h, ui, across, high, foot, slim, menu }: Stand, x: number, y: number, from: { x: number; up: number }): { x: number; up: number } {
  const reach = REACH * ui, need = reach + (from.x || from.up ? SLACK : 0);
  if (y < h - high - need || Math.abs(x - w / 2) > across / 2 + need) return { x: 0, up: 0 };
  // The scale of the heat map stands at the left.
  const far = across + 2 * reach + SLACK, edge = w / 2 - far - across / 2;
  if (!slim && edge >= 10) {
    const left = edge >= SCALE * ui && (from.x ? from.x < 0 : x > w / 2);
    return { x: left ? -far : far, up: 0 };
  }
  // A little less where the tool's label would touch it, even at the very top.
  const side = (w - across) / 2, least = high - foot + 2 * reach, up = least + Math.min(SLACK, Math.max(SLACK - 4, h - high - least - LABEL - 6));
  const aside = side < SCALE * ui ? Math.max(0, side - 6) : 0;
  // Next to the menu button, as far to the left as that takes.
  return { x: menu && h - up - high < menu.low ? Math.max(6 - side, Math.min(aside, side - menu.wide)) : aside, up };
}

/** Whether what stands in the window, once raised, cannot stand next to the menu button either. */
export function hits({ w, h, ui, across, high, foot, menu }: Stand): boolean {
  return !!menu && h - 2 * high + foot - 2 * REACH * ui - SLACK < menu.low && across + menu.wide + 6 > w;
}

// Keep 44 px hit targets even in a short or zoomed window. In one row the tiles sit in the
// middle with room for Settings in the corner. A narrow window wraps them, Settings included.
// The browser's zoom leaves a page fewer and larger CSS pixels, and the page cannot tell that from a small
// window. So nothing here takes a share of the width while there is room: that would undo the zoom. A larger
// size in the settings does what zoom does: it lays out the smaller window, then enlarges the result. Only
// there may the parts shrink to 44 real pixels to fit. A smaller size lowers the largest sizes instead.
// Where the width runs out, each part takes a share of it, margins included. So it then stays as it is
// under more zoom, and never shrinks.
export function fit(width: number, height: number, size: UiSize, withMeter = true) {
  const zoom = Math.max(1, size / 100), k = size === 67 ? 2 / 3 : 1, w = width / zoom, h = height / zoom, least = 1 / zoom;
  const rows = w >= 44 * ROW + 136 ? 1 : w >= 356 ? 2 : w >= 260 ? 3 : 4;
  const tile = Math.max(44 * least, rows === 1
    ? Math.min(88 * k, Math.max(44, w / (ROW + 3.2)), Math.max(0.13 * h, Math.min(60 * k, 0.15 * h)))
    : rows === 2 ? Math.min(64 * k, w / 8.1, 0.14 * h) : Math.min(56 * k, w / (rows === 3 ? 5.9 : 4.7), 0.1 * h));
  // Wrapped tiles and the settings below them use nearly the whole width of a phone.
  const edge = rows === 1 ? 12 : Math.max(6, w / 49);
  const gap = Math.min((rows === 1 ? 0.1 : 0.13) * tile, rows === 2 ? (w - 4 - 2 * edge) / 7 - tile : rows === 3 ? (w - 2 * edge - 5 * tile) / 4 : Infinity);
  // The text over the fire is one and a half times its own size beside the largest tile. It keeps that size where
  // only the row of tiles is short of room, so zoom still enlarges it. The readings fit with it, also beside the spot.
  const ui = Math.max(least, Math.min(1, (w - 16) / STRIPS[1][0], h / 300), Math.min(1.5 * k, w / 570, h / 360));
  // Give the tiles air at the edges of a large window.
  const inset = rows === 1 && h >= 600 ? Math.min(24, Math.max(12, 0.28 * tile)) : rows > 3 ? 6 : 10;
  const bottom = inset + rows * tile + (rows - 1) * gap;
  // The Fire tab has eight rows of controls. Each keeps at least 44 screen pixels
  // even where the type is smaller. At large sizes allow for the whole panel scaling.
  const below = h - bottom - 22;
  const roomy = rows === 1 && below >= 410;
  const tall = Math.max(1, Math.min(below / 434, (below - 8 * 44) / 172));
  const panel = Math.min(1.5 * k, Math.max(least, Math.min((w - 2 * edge) / 340, roomy ? tall : (h - 20) / 280)));
  // The meter's figures use 300 px of its canvas. Where they do not fit beside the tiles
  // at four fifths of their largest size, the meter steps aside while the tiles are down.
  const beside = rows === 1 ? ((w - ROW * tile) / 2 - 8) / 300 : 0;
  const crowded = beside < 1.2 * k;
  const meter = crowded ? Math.min(ui, w / 311) : Math.min(1.5 * k, beside);
  // The hint in the middle takes up to 300 px at its own scale. It goes below the meter only where the two would meet.
  const beneath = 300 * meter + 8 > w / 2 - 150 * ui - 10;
  // The thermometer stands on the bottom edge and takes under a quarter of a tall window. A short one lays it flat.
  // This is the most zoom that leaves the fire, the tiles and its own keys in reach, either way.
  const upright = Math.min(width / 350, height / 560), most = Math.max(upright, Math.min(width / 470, height / 360));
  // Without that room only the readings show. A larger size must not take the keys away, so there the zoom stops short.
  const bare = most < 1, held = Math.min(zoom, most), flat = upright < held;
  const lines = w >= 560 * ui ? 0 : h >= 299 * ui ? 1 : 2, strip = STRIPS[lines].map(v => v * ui);
  const [across, high] = bare ? strip : flat ? FLAT : TALL;
  const probe = bare ? 1 : Math.max(held / zoom, Math.min(1.5 * k, 0.24 * (held < zoom ? height : k * h) / high, 0.96 * w / across));
  // The heat map's colors stand at the left, above the thermometer where the two would touch.
  const foot = h - ((w - across * probe) / 2 < SCALE * ui ? high * probe + 16 : 60);
  const above = withMeter ? 50 * meter : 0;
  // Where the tiles leave no room above it either, they cover the colors while they are down.
  const cramped = foot - Math.max(bottom, above) < 110 * ui;
  // There they still keep below the tool's label, itself below the meter, while that leaves them their size.
  const label = (beneath ? above + 6 * least : 0) + LABEL * least;
  const head = Math.max(!cramped ? bottom : foot - label >= 134 * ui ? label : 0, above) + 24 * ui;
  const legend = Math.max(44 * least, Math.min(420 * ui, 0.5 * h, foot - head));
  const legendTop = Math.max(head, Math.min((h - legend) / 2, foot - legend));
  // Nine kinds of fireworks lie in one row. Where a finger would no longer hit them, those that go off in the hearth lie over
  // the four that shoot up, and in the narrowest windows they lie three by three.
  // Leave a pixel for browsers that round fractional tile widths up before wrapping.
  const row = (n: number) => (w - 2 * edge - 7 - 4 * n) / n, columns = [9, 5].find(n => row(n) >= 44 * least) ?? 3;
  const rack = Math.max(44 * least, Math.min(Math.max(tile, 48), 60 * ui, row(columns)));
  // Two hundred degrees apart, the numbers beside the colors would run together.
  const sparse = legend < 110 * ui;
  const real = (v: number) => v * zoom;
  return {
    rows, rack: real(rack), columns, roomy, flat, bare, lines, sparse, cramped, crowded, beneath, strip: strip.map(real),
    ui: real(ui), tile: real(tile), gap: real(gap), inset: real(inset), bottom: real(bottom), panel: real(panel),
    side: rows === 1 ? Math.max(12, real(inset)) : real(edge), probe: real(probe), legend: real(legend), legendTop: real(legendTop), meter: real(meter),
  };
}
