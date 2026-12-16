// Meters in the picture. A point z toward the viewer appears SLANT * z lower.
export const VIEW_HEIGHT = 0.9;
export const CONTACT = 0.09;
export const FLOOR = 0.14;
export const SLANT = 0.48;
export const WALL = -0.2;
export const SPAN_Z = 0.36;
export const BED_DEPTH = 0.035;
export const BED_TOP = FLOOR + BED_DEPTH;
export const FOOTING = 0.02;
export const BED_SURFACE = BED_TOP + 0.005;

/** Equivalent bed depth used to convert a volume of fuel into a rate per vent. */
export const FUEL_DEPTH = 0.25;

export const cameraWgsl = `const VIEW_HEIGHT: f32 = ${VIEW_HEIGHT};
const FUEL_DEPTH: f32 = ${FUEL_DEPTH};
const WALL: f32 = ${WALL};
const SPAN_Z: f32 = ${SPAN_Z};
const CONTACT: f32 = ${CONTACT};
const FLOOR: f32 = ${FLOOR};
const SLANT: f32 = ${SLANT};
const FOOTING: f32 = ${FOOTING};
const BED_DEPTH: f32 = ${BED_DEPTH};
const BED_TOP: f32 = ${BED_TOP};
const BED_SURFACE: f32 = ${BED_SURFACE};
`;
