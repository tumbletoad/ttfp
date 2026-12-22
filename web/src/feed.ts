import { smooth, type Stock, type WoodKind } from './scene';

/** How big a fire the automatic tender keeps. */
export type Size = 'small' | 'medium' | 'large';
/** What the tender adds: one kind, or a mix it picks by the state of the fire. */
export type AutoKind = Exclude<WoodKind, 'cone'> | 'mixed';

// Unburned wood, in litres, per metre of lit bed.
const LITRES: Record<Size, number> = { small: 3.2, medium: 5.9, large: 8.6 };
// Pieces per metre of lit bed. Thin wood fills the count long before it reaches the volume.
const PIECES: Record<Size, number> = { small: 14, medium: 18, large: 22 };
// Branches break into many glowing stubs. Leave room for them even after a switch to Small.
const BRANCH_LIMIT = 26;
// Seconds per branch on a metre of bed. A branch holds about a quarter of a log's fuel.
const BRANCH_PACE: Record<Size, number> = { small: 72, medium: 46, large: 31 };
// Heat to catch from, as a share of a well-lit fire: below WEAK, kindling rebuilds it. Below MODERATE, splits.
const WEAK = 0.15;
const MODERATE = 0.45;
// A strong fire still gets splits now and then, for a natural mix.
const SPLIT_SHARE = 0.15;
// The tender adds a piece once the shortfall reaches this share of the piece.
const ADD_AT = 0.6;
// Seconds between rounds on a 1.5 m hearth. A round gives about twice the gas of a split.
const PACE: Record<Size, number> = { small: 180, medium: 130, large: 85 };
export const MIN_FEED_GAP = 38;
const SMALLER: Record<WoodKind, WoodKind> = { log: 'split', split: 'twig', twig: 'twig', cone: 'cone' };

export interface Goal {
  /** Fraction of rounds long enough to bridge gaps in a wide fire. */
  longShare: number;
  /** Cubic metres of unburned wood to keep burning. */
  volume: number;
  /** Most pieces on the lit bed. */
  pieces: number;
  /** Usual seconds between logs (or branches for a twig fire) while burning steadily. */
  interval: number;
}

/** The fuel the tender keeps on a bed lit `reach` metres either side of the middle. */
export function goal(size: Size, reach: number, kind: AutoKind = 'mixed'): Goal {
  const width = 2 * Math.max(reach, 0);
  // Ease in the deeper reserve as room grows from two long rounds abreast to three.
  const longShare = kind === 'mixed' && size !== 'small' ? smooth((width - 0.9) / 0.5) : 0;
  const reserve = 1 + 0.45 * longShare;
  return {
    longShare,
    volume: 1e-3 * LITRES[size] * width * reserve,
    pieces: Math.max(5, Math.round((kind === 'twig' ? BRANCH_LIMIT : PIECES[size]) * width)),
    // Wider beds need more sources. On narrower beds the stock limit spaces out the drops.
    interval: kind === 'twig' ? BRANCH_PACE[size] / Math.max(0.4, width) : PACE[size] * 1.5 / Math.max(1.5, width) / reserve,
  };
}

/**
 * The kind to add, from what the setting allows and the `heat` there is to catch from, 1 for a
 * well-lit fire. In a mix, `roll` in [0, 1) varies the stock and `volume` keeps a piece
 * within 60% of the goal of `room` whenever possible.
 */
export function choose(setting: AutoKind, heat: number, roll: number, room: number, volume: (k: WoodKind) => number): Stock {
  if (setting === 'twig') return 'branch';
  if (setting !== 'mixed') return setting;
  let kind: WoodKind = heat < WEAK ? 'twig' : heat < MODERATE || roll < SPLIT_SHARE ? 'split' : 'log';
  while (kind !== 'twig' && volume(kind) > 0.6 * room) kind = SMALLER[kind];
  return kind;
}

/** Whether a shortfall of `short` cubic metres is worth a piece of `piece`. */
export function wants(short: number, piece: number): boolean {
  return short >= ADD_AT * piece;
}

/** Seconds until the next addition, from a `roll` in [0, 1). A fire well below its goal catches up faster. */
export function gap(kind: Stock, roll: number, live: number, want: Goal): number {
  if (kind === 'branch') {
    // Let the opening logs burn down before piling branches on top of their fragments.
    // A settled fire takes up to three branches per log interval. A depleted one can catch up faster.
    const wait = want.interval * (0.8 + 0.4 * roll);
    if (!want.volume || live < 0.12 * want.volume) return Math.max(10, wait * 0.5);
    return Math.max(MIN_FEED_GAP / 3, MIN_FEED_GAP * live / want.volume, wait);
  }
  // Mixed fires use light kindling to revive weak coals.
  if (kind === 'twig') return (MIN_FEED_GAP + (105 - MIN_FEED_GAP) * roll) * 0.3 * (live < 0.5 * want.volume ? 0.5 : 1);
  const wait = want.interval * (0.8 + 0.4 * roll) * (live < 0.25 * want.volume ? 0.5 : 1);
  return Math.max(MIN_FEED_GAP, kind === 'split' ? 0.6 * wait : wait);
}
