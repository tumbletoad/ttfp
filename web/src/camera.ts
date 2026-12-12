// Meters in the picture. A point z toward the viewer appears SLANT * z lower.
export const VIEW_HEIGHT = 0.9;
export const FLOOR = 0.14;
export const SLANT = 0.48;
export const BED_DEPTH = 0.035;
export const BED_TOP = FLOOR + BED_DEPTH;
export const BED_SURFACE = BED_TOP + 0.005;

export const cameraWgsl = `const FLOOR: f32 = ${FLOOR};
const SLANT: f32 = ${SLANT};
const BED_DEPTH: f32 = ${BED_DEPTH};
const BED_TOP: f32 = ${BED_TOP};
const BED_SURFACE: f32 = ${BED_SURFACE};
`;
