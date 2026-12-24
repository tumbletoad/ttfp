//! The hearth the fire burns in: the floor, a bed of embers, a few logs, and the
//! back wall. The layout is in meters, x from the middle of the frame and y up from
//! its bottom edge, so one layout serves both the picture and the simulation grid.
//! The frame is a window onto a hearth that goes on past its sides.
//!
//! The simulation sees the bed and the logs as walls, and the air at their hot faces
//! as where the fuel gas comes from. The picture sees each surface as the fire light
//! it reflects and the glow it gives off.

use std::ops::Range;

use super::noise::{Noise, Rng};
use super::pile::{self, Beat, CORNER, Depth, Log};

/// Height in the picture of the hearth floor in front of the bed, meters. The floor
/// is seen at a low angle: each meter of it toward the viewer takes this share of a
/// meter of the picture. The front of the bed slopes down onto the floor and covers this
/// much of its height in the picture.
const FLOOR: f32 = 0.06;
const FORESHORTEN: f32 = 0.2;
const SLOPE: f32 = 0.034;
/// Height above the floor from which the fire's light falls on it, meters: about
/// where the flames are brightest.
const LIGHT_HEIGHT: f32 = 0.2;
/// Height of the front face of the bed of embers, meters. The floor right before it
/// sees that glowing face fill half its sky, and less of it farther out.
const FRONT_HEIGHT: f32 = 0.05;
/// Pieces of the bed lie spilled on the floor before it, out to this far in the
/// picture, meters. They and the front of the bed as far into it face the cold room,
/// so they burn cooler and under ash.
const SPILL: f32 = 0.012;
/// Width of the bed of embers at spread 0, meters. Up to the last step of spread below
/// 1, its ends draw nearer the sides of the frame. Over that last step they move past
/// the sides and out of the simulation, so at spread 1 the bed and the fire run full
/// through the frame and on out of sight.
const COMPACT_BED: f32 = 0.45;
const LAST_STEP: f32 = 0.1;
/// Greatest depth of the bed, meters, and the heights of its bottom and its top in
/// the picture.
const BED_DEPTH: f32 = 0.035;
pub(crate) const BED_BOTTOM: f32 = FLOOR;
pub(crate) const BED_TOP: f32 = FLOOR + BED_DEPTH;
/// The bed thins out to nothing over this distance at each end, meters.
const BED_SLOPE: f32 = 0.1;
/// The fire dies down over this distance toward the edge of where it burns, meters.
const FIRE_EDGE: f32 = 0.08;
/// The simulation covers the hearth this far past each side of the frame, meters, up
/// to its walls. At spread 1 the fire burns on up to them, so no end of it draws air
/// in along the floor within sight.
pub(crate) const MARGIN: f32 = 0.15;
/// Size of the pieces of charcoal in the bed, meters.
const CHUNK: f32 = 0.042;
/// They glow in from their edges about this far, meters.
const COAL_RIM: f32 = 0.004;
/// The flow sees each log thinner by this much, meters, or by one cell, whichever is
/// more. Logs that touch in the picture lie at different depths, and air and flame
/// pass between them.
const INSET: f32 = 0.005;
/// Charring wood cracks into irregular blocks: their size along the grain and around
/// the log, meters, and the width of a crack.
const BLOCK: (f32, f32) = (0.05, 0.02);
const CRACK: f32 = 0.0025;
/// How warm the heart of a log that is about to snap is, as `exposure` counts it.
const HEART: f32 = 0.45;
/// The same where flames lick around a log, and for a log beside the fire, warm on one
/// side, as a share of one among the flames.
const EDGE: f32 = 0.75;
const ONE_SIDE: f32 = 0.55;
/// Width of the fibers of bark, meters.
const FIBER: f32 = 0.006;
/// A log is drawn again once it has moved or shrunk by this share of a pixel, together
/// with what lies within this far of it, meters, which it warms.
const SHOWS: f32 = 0.2;
const NEARBY: f32 = 0.12;
/// The warmth of a log does not show from this far, meters.
const FAR: f32 = 0.3;
/// Spacing of the growth rings on the cut end of a log, meters.
const RING: f32 = 0.004;
/// Wood gives off the most gas where another hot face lies across a gap narrower than
/// about this, meters.
const GAP: f32 = 0.04;
/// Char glows as hot as the hot faces near it are near, within about this, meters.
const WARMTH: f32 = 0.07;
/// Thickness of the layer of air into which hot wood and embers give off gas, meters.
const LAYER: f32 = 0.03;
/// Gas from a face of wood with another hot face right across, from one with nothing
/// across, and from embers with no log near, as a share of what a fully open vent
/// gives off. A narrow gap gives off as much as a vent can.
const GAP_GAS: f32 = 1.6;
const WOOD_GAS: f32 = 0.02;
pub(crate) const BED_GAS: f32 = 0.05;
/// How far from the embers and the wood their heat reaches into the gas, meters, and
/// how strongly wood with no hot face across heats it, relative to the embers.
const EMBER_REACH: f32 = 0.025;
const WOOD_HEAT: f32 = 0.0;

/// Mean temperature of the glowing embers, kelvin. The flames and the air that reach
/// them warm and cool them about it, see `glow`.
const EMBER_TEMP: f32 = 1230.0;
/// The seams between pieces of charcoal run this much hotter than the embers, the
/// pieces themselves cooler, and they differ by up to this much. The blocks of a charred
/// log differ less. An ash crust is this much cooler, and char far from any hot face this
/// much cooler, kelvin.
const VEIN_HEAT: f32 = 150.0;
const COAL_COOL: f32 = 60.0;
const COAL_HEAT: f32 = 90.0;
const PIECE_HEAT: f32 = 45.0;
const ASH_COOL: f32 = 110.0;
const CHAR_COOL: f32 = 480.0;
/// Stretches of the bed this large, across and up in the picture, meters, burn hotter or
/// cooler by up to this much, kelvin.
const STRETCH: (f32, f32) = (0.11, 0.08);
const STRETCH_HEAT: f32 = 110.0;
/// Emissivity of glowing char and embers.
const EMISSIVITY: f32 = 0.8;

/// Reflectance of char, of the cut end of a log, of ash, hearth stone, sooted
/// firebrick, and mortar, linear sRGB, and the most ash that greys burnt-out char.
const CHAR: [f32; 3] = [0.05, 0.042, 0.036];
const END_GRAIN: [f32; 3] = [0.075, 0.055, 0.04];
/// The same of the bark and the cut end of a log just laid, before they char.
const BARK: [f32; 3] = [0.28, 0.17, 0.1];
const CUT: [f32; 3] = [0.45, 0.3, 0.17];
const ASHEN: f32 = 0.35;
const ASH: [f32; 3] = [0.12, 0.11, 0.1];
const STONE: [f32; 3] = [0.18, 0.15, 0.12];
const BRICK: [f32; 3] = [0.2, 0.11, 0.07];
const MORTAR: [f32; 3] = [0.14, 0.12, 0.1];
/// Firebrick with its joint, meters, and the joint's width.
const BRICK_SIZE: (f32, f32) = (0.23, 0.07);
const JOINT: f32 = 0.008;
/// Share of the fire's far light that reaches the back wall, well behind the flames.
const WALL_LIGHT: f32 = 0.8;
/// Share of the far light that reaches the logs. Most of it lands on the wall and floor.
/// Char behind and before the flames takes this much more than falls on it, as it would be
/// lost in the dark otherwise.
const LOG_FAR_LIGHT: f32 = 0.4;
const CHAR_LIGHT: f32 = 3.0;

/// The glowing bed lights the wood over it up to about this high, meters: about as far as
/// the bed runs from front to back.
const EMBERS_LIGHT: f32 = 0.1;

/// A log that lies on the front of the bed has embers before it as well, which light its
/// face this much more.
const BEFORE_BED: f32 = 2.5;

/// What one pixel of the hearth shows, before the flames.
#[derive(Clone, Copy, Default, PartialEq)]
pub(crate) struct Surface<T = f32> {
    /// Reflectance, linear sRGB.
    pub(crate) albedo: [T; 3],
    /// Unit normal: x to the right, y up, z toward the viewer.
    pub(crate) normal: [T; 3],
    /// Share of the fire's near and far light that reaches the surface, and the
    /// share that reaches it head-on where it faces the viewer. Flames stand in front
    /// of the wall, but mostly above and beside the wood. Below 0, they stand behind it:
    /// their near light only catches the edges, and the far light comes back off the room.
    pub(crate) near: T,
    pub(crate) far: T,
    pub(crate) front: T,
    /// Emissivity of the surface where it glows, and its temperature relative to the
    /// embers below it, kelvin.
    pub(crate) glow: T,
    pub(crate) heat: T,
    /// Share of the light of the embers in its column that reaches the surface.
    pub(crate) ember_light: T,
    /// Share of the pixel in front of the bed and the wood, or within `INSET` of the
    /// wood's edge, where gas can burn: the flow's own solids, drawn as fine as the
    /// picture.
    pub(crate) gas: T,
}

/// The wall, but for its color. It faces the viewer, and only the far light reaches it.
pub(crate) const WALL: Surface = Surface {
    albedo: [0.0; 3],
    normal: [0.0, 0.0, 1.0],
    near: 0.0,
    far: WALL_LIGHT,
    front: 1.0,
    glow: 0.0,
    heat: 0.0,
    ember_light: 0.0,
    gas: 1.0,
};

/// How many values a surface has.
const VALUES: usize = 13;

impl<T> Surface<T> {
    fn values(self) -> [T; VALUES] {
        let ([r, g, b], [x, y, z]) = (self.albedo, self.normal);
        let (near, far, front, glow, heat) =
            (self.near, self.far, self.front, self.glow, self.heat);
        let (ember, gas) = (self.ember_light, self.gas);
        [r, g, b, x, y, z, near, far, front, glow, heat, ember, gas]
    }

    fn of([r, g, b, x, y, z, near, far, front, glow, heat, ember, gas]: [T; VALUES]) -> Self {
        Self {
            albedo: [r, g, b],
            normal: [x, y, z],
            near,
            far,
            front,
            glow,
            heat,
            ember_light: ember,
            gas,
        }
    }
}

impl Surface {
    pub(crate) fn mix(self, other: Surface, t: f32) -> Surface {
        let (a, b) = (self.values(), other.values());
        Surface::of(std::array::from_fn(|n| a[n] + (b[n] - a[n]) * t))
    }
}

/// What each pixel of the hearth shows, row 0 at the top. Each row holds one value of all
/// its pixels, then the next, so the renderer lights several pixels at once.
#[derive(Clone, Default, PartialEq)]
pub(crate) struct Surfaces {
    width: usize,
    values: Vec<f32>,
    /// The rows that show only the wall, the same all over but for its color.
    bare: Vec<bool>,
}

impl Surfaces {
    pub(crate) fn new(width: usize, height: usize) -> Self {
        Self {
            width,
            values: vec![0.0; VALUES * width * height],
            bare: vec![false; height],
        }
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.values.is_empty()
    }

    fn set(&mut self, column: usize, row: usize, surface: Surface) {
        self.bare[row] = false;
        for (n, value) in surface.values().into_iter().enumerate() {
            self.values[(VALUES * row + n) * self.width + column] = value;
        }
    }

    /// The surfaces along a row of the picture.
    pub(crate) fn row(&self, row: usize) -> Surface<&[f32]> {
        let values = &self.values[VALUES * row * self.width..];
        Surface::of(std::array::from_fn(|n| {
            &values[n * self.width..(n + 1) * self.width]
        }))
    }

    /// Whether a row shows only the wall: surfaces like `WALL`, each of its own color.
    pub(crate) fn is_bare(&self, row: usize) -> bool {
        self.bare[row]
    }

    /// Finds which of `rows` show only the wall, after they were set.
    fn find_bare(&mut self, rows: Range<usize>) {
        for row in rows {
            let values = self.row(row).values();
            let mut others = values.iter().zip(WALL.values()).skip(WALL.albedo.len());
            let bare = others.all(|(all, wall)| all.iter().all(|&v| v == wall));
            self.bare[row] = bare;
        }
    }

    /// Turns into `was` as it changes to `now`, `t` of the way.
    pub(crate) fn blend(&mut self, was: &Self, now: &Self, t: f32) {
        self.width = now.width;
        self.values.clear();
        let values = was.values.iter().zip(&now.values);
        self.values.extend(values.map(|(a, b)| a + (b - a) * t));
        self.bare.clear();
        let bare = was.bare.iter().zip(&now.bare);
        self.bare.extend(bare.map(|(was, now)| *was && *now));
    }
}

#[cfg(test)]
impl Surfaces {
    /// The surfaces of a picture `width` wide, from its top left corner.
    pub(crate) fn from_pixels(width: usize, pixels: &[Surface]) -> Self {
        let mut surfaces = Self::new(width, pixels.len() / width);
        for (p, &surface) in pixels.iter().enumerate() {
            surfaces.set(p % width, p / width, surface);
        }
        surfaces
    }

    pub(crate) fn pixels(&self) -> impl Iterator<Item = Surface> {
        let rows = self.values.len() / (VALUES * self.width).max(1);
        (0..rows * self.width).map(|p| {
            let row = self.row(p / self.width).values();
            Surface::of(row.map(|values| values[p % self.width]))
        })
    }
}

/// A log that lies near a column of the picture: its number, the least box around it, and
/// how much farther away it seems by its warmth, meters. One on its way is still cold, and
/// one that falls apart goes cold.
struct Near {
    n: usize,
    bounds: [f32; 4],
    colder: f32,
}

impl Near {
    /// The log is at least this far from the point `(x, y)`, meters, or below 0 within its
    /// box.
    fn apart(&self, x: f32, y: f32) -> f32 {
        let [left, right, bottom, top] = self.bounds;
        (left - x).max(x - right).max(bottom - y).max(y - top)
    }
}

/// A cell of air next to hot wood or embers.
#[derive(Clone, Copy)]
pub(crate) struct Source {
    pub(crate) cell: usize,
    /// Place of the cell, meters.
    pub(crate) x: f32,
    pub(crate) y: f32,
    /// Gas the wood gives off into the cell, as a share of a face in a narrow gap.
    pub(crate) gas: f32,
    /// How strongly the embers and the hot wood next to the cell heat it, 0 to 1.
    pub(crate) heat: f32,
}

/// The hearth at one frame size.
pub(crate) struct Scene {
    /// What its wood is keyed by, see `pile`.
    key: u64,
    width: usize,
    height: usize,
    /// How wide a pixel is for its height.
    aspect: f32,
    /// Meters per pixel down, and across.
    pitch: f32,
    across: f32,
    spread: f32,
    bed_half: f32,
    bed_slope: f32,
    /// The logs as the surfaces show them.
    logs: Vec<Log>,
    lumps: Noise,
    pieces: Noise,
    blocks: Noise,
    bricks: Noise,
    surfaces: Surfaces,
}

impl Scene {
    /// The hearth for a frame of `width` by `height` pixels, each `aspect` as wide as it
    /// is tall, that shows `view_height` meters, with a bed as wide as `spread` asks, and
    /// its wood as it is at `clock`. The same key, shape, spread and clock give the same
    /// hearth.
    pub(crate) fn new(
        key: u64,
        shape: (usize, usize, f32),
        view_height: f32,
        spread: f32,
        clock: f64,
    ) -> Self {
        let mut scene = Self::plan(key, shape, view_height, spread);
        scene.logs = scene.stack(clock);
        scene.surfaces = Surfaces::new(scene.width, scene.height);
        scene.draw(0..scene.width, 0..scene.height);
        scene.surfaces.find_bare(0..scene.height);
        scene
    }

    /// The hearth without its picture, for where the wood and the fire lie.
    pub(crate) fn plan(
        key: u64,
        (width, height, aspect): (usize, usize, f32),
        view_height: f32,
        spread: f32,
    ) -> Self {
        let mut rng = Rng::new(key);
        let pitch = view_height / height.max(1) as f32;
        let across = pitch * aspect;
        let bed_half = bed_half(width as f32 * across, spread);
        Self {
            key,
            width,
            height,
            aspect,
            pitch,
            across,
            spread,
            bed_half,
            bed_slope: BED_SLOPE.min(0.5 * bed_half),
            logs: Vec::new(),
            lumps: Noise::new(&mut rng),
            pieces: Noise::new(&mut rng),
            blocks: Noise::new(&mut rng),
            bricks: Noise::new(&mut rng),
            surfaces: Surfaces::default(),
        }
    }

    /// The wood on this bed at `clock`.
    fn stack(&self, clock: f64) -> Vec<Log> {
        pile::stack(self.key, self.bed_half, clock, |x| self.full_top(x))
    }

    /// The wood the gas burns on and flows around, and what is on its way there.
    fn fuel(&self, clock: f64) -> Vec<Log> {
        let mut logs = self.stack(clock);
        logs.retain(|log| log.depth == Depth::Middle);
        logs
    }

    /// The first thing to happen to the wood on this bed after `clock`.
    pub(crate) fn next_beat(&self, clock: f64) -> Beat {
        pile::next_beat(self.key, self.bed_half, clock)
    }

    /// When all wood on this bed that moves at `clock` has come to rest: `clock` itself
    /// when none does.
    pub(crate) fn rests(&self, clock: f64) -> f64 {
        pile::rests(self.key, self.bed_half, clock)
    }

    /// How far the surface of the wood has moved from one time on its clock to another,
    /// meters, at most: without bound when a log came or broke in between.
    pub(crate) fn drift(&self, from: f64, to: f64) -> f32 {
        let (was, now) = (self.fuel(from), self.fuel(to));
        if was.len() != now.len() {
            return f32::INFINITY;
        }
        let logs = was.iter().zip(&now);
        logs.map(|(was, now)| was.drift(now)).fold(0.0, f32::max)
    }

    /// Draws the pixels of `columns` and `rows`, row 0 at the top.
    fn draw(&mut self, columns: Range<usize>, rows: Range<usize>) {
        for column in columns {
            let x = (column as f32 + 0.5) * self.across - self.half_width();
            let near = self.near(x);
            for row in rows.clone() {
                let y = (self.height - row) as f32 * self.pitch - 0.5 * self.pitch;
                self.surfaces.set(column, row, self.surface(x, y, &near));
            }
        }
    }

    /// The logs that can show or warm anything at `x`, in their order.
    fn near(&self, x: f32) -> Vec<Near> {
        let logs = self.logs.iter().enumerate();
        let near = logs.map(|(n, log)| Near {
            n,
            bounds: log.bounds(),
            colder: if log.carried {
                f32::INFINITY
            } else {
                -WARMTH * (1.0 - log.crumbled()).ln()
            },
        });
        near.filter(|near| near.apart(x, near.bounds[2]) < FAR)
            .collect()
    }

    /// Burns the wood in the picture down to what it is at `clock`. Only what has changed
    /// enough to show is drawn again: a log as it moves, and one that lies still now and
    /// then as it burns thinner.
    pub(crate) fn burn_to(&mut self, clock: f64) {
        let fine = SHOWS * self.pitch.min(self.across);
        let mut logs = self.stack(clock);
        for log in &mut logs {
            if let Some(shown) = self.logs.iter().find(|shown| shown.looks_like(log, fine)) {
                *log = *shown;
            }
        }
        // A log lights and warms what lies near it, down to the bed. One on its way there is
        // still cold. For each column, the rows to draw again.
        let mut rows = vec![0..0; self.width];
        let column = |x: f32| (((x + self.half_width()) / self.across) as usize).min(self.width);
        let row = |y: f32| self.height - ((y / self.pitch) as usize).min(self.height);
        for (these, those) in [(&self.logs, &logs), (&logs, &self.logs)] {
            for log in these.iter().filter(|log| !those.contains(log)) {
                let [mut left, mut right, mut bottom, mut top] = log.bounds();
                if !log.carried {
                    (left, right, bottom, top) = (left - NEARBY, right + NEARBY, 0.0, top + NEARBY);
                }
                let (first, last) = (row(top).saturating_sub(1), row(bottom));
                for rows in &mut rows[column(left)..(column(right) + 1).min(self.width)] {
                    *rows = if rows.start == rows.end {
                        first..last
                    } else {
                        rows.start.min(first)..rows.end.max(last)
                    };
                }
            }
        }
        self.logs = logs;
        let mut drawn = self.height..0;
        for (column, rows) in rows.into_iter().enumerate() {
            if !rows.is_empty() {
                drawn = drawn.start.min(rows.start)..drawn.end.max(rows.end);
                self.draw(column..column + 1, rows);
            }
        }
        self.surfaces.find_bare(drawn);
    }

    /// The frame the hearth is laid out for: its width and height in pixels, and how
    /// wide a pixel is for its height.
    pub(crate) fn shape(&self) -> (usize, usize, f32) {
        (self.width, self.height, self.aspect)
    }

    /// Half the width of the frame, meters.
    pub(crate) fn half_width(&self) -> f32 {
        0.5 * self.width as f32 * self.across
    }

    pub(crate) fn spread(&self) -> f32 {
        self.spread
    }

    /// How far from the middle the fire burns when it has spread as far as `spread`,
    /// meters. The bed and the logs may reach farther, cold, while the fire grows
    /// into them or draws back from them.
    pub(crate) fn reach(&self, spread: f32) -> f32 {
        bed_half(2.0 * self.half_width(), spread)
    }

    /// Takes the logs behind and before the fire out of the picture.
    #[cfg(test)]
    pub(crate) fn keep_the_fuel(&mut self) {
        self.logs.retain(|log| log.depth == Depth::Middle);
        self.draw(0..self.width, 0..self.height);
        self.surfaces.find_bare(0..self.height);
    }

    pub(crate) fn surfaces(&self) -> &Surfaces {
        &self.surfaces
    }

    /// Temperature of the embers below each column of the frame, kelvin, as much over
    /// their mean as `glow` gives `x` meters from the middle. Embers past `reach` have
    /// gone cold.
    pub(crate) fn ember_temps(&self, reach: f32, glow: impl Fn(f32) -> f32, out: &mut Vec<f32>) {
        let left = -self.half_width();
        out.clear();
        out.extend((0..self.width).map(|i| {
            let x = left + (i as f32 + 0.5) * self.across;
            EMBER_TEMP + glow(x) - CHAR_COOL * (1.0 - burning(x, reach))
        }));
    }

    /// The hearth on a simulation grid of `nx` by `ny` cells of `h` meters, centered
    /// on the frame, with its wood as it lies at `clock`: which cells are solid, and the
    /// cells of air that wood and embers feed.
    pub(crate) fn ground(
        &self,
        (nx, ny, h): (usize, usize, f32),
        clock: f64,
    ) -> (Vec<bool>, Vec<Source>) {
        let mut pile = self.fuel(clock);
        pile.retain(|log| !log.carried);
        let layer = layer(h);
        let reach = EMBER_REACH.max(1.5 * h);
        let inset = INSET.max(h);
        let mut solid = vec![false; nx * ny];
        let mut sources = Vec::new();
        let across = |i: usize| (i as f32 + 0.5 - 0.5 * nx as f32) * h;
        let beds: Vec<(f32, f32)> = (0..nx)
            .map(|i| (self.bed_depth(across(i)), self.bed_edge(across(i))))
            .collect();
        // Higher up there is only air out of reach of the wood.
        let top = pile
            .iter()
            .map(|log| log.bounds()[3])
            .fold(BED_TOP, f32::max);
        let rows = (((top + layer.max(reach)) / h) as usize + 1).min(ny);
        for j in 0..rows {
            for (i, &(depth, edge)) in beds.iter().enumerate() {
                let (x, y) = (across(i), (j as f32 + 0.5) * h);
                let above_bed = y - FLOOR - depth;
                let logs = pile.iter().map(|log| log.local([x, y]).2 + inset);
                if above_bed < 0.0 || logs.clone().any(|d| d < 0.0) {
                    solid[j * nx + i] = true;
                    continue;
                }
                // The nearest hot face feeds the cell, the next nearest heats that face.
                // Each face is as distant as it is and as warm as it is: the bed cools
                // toward its ends, the wood is warm where the fire heats it.
                let bed = if depth > 0.0 {
                    (above_bed, edge, false)
                } else {
                    (f32::INFINITY, 0.0, false)
                };
                let (mut first, mut second) = (bed, (f32::INFINITY, 0.0, false));
                for d in logs {
                    if d < first.0 {
                        (first, second) = ((d, 1.0, true), first);
                    } else if d < second.0 {
                        second = (d, 1.0, true);
                    }
                }
                let ((first, warm, wood), (second, across, _)) = (first, second);
                let facing = across * (-second / GAP).exp();
                // Gas from under a log leaves toward the front and back, out of the
                // picture. Here it could only run along the log and outline it.
                let under = pile.iter().any(|log| log.below(x, y));
                let base = if wood { WOOD_GAS } else { BED_GAS };
                let gas = f32::from(u8::from(!under))
                    * (1.0 - first / layer).max(0.0)
                    * (LAYER / layer)
                    * warm
                    * (base + GAP_GAS * facing).min(1.0);
                // Glowing faces heat the gas beside them, so it lights as one layer.
                let hot = if wood {
                    (WOOD_HEAT + (1.0 - WOOD_HEAT) * facing).min(1.0)
                } else {
                    warm
                };
                let heat = (1.0 - first / reach).max(0.0) * hot;
                if gas > 0.0 || heat > 0.0 {
                    sources.push(Source {
                        cell: j * nx + i,
                        x,
                        y,
                        gas,
                        heat,
                    });
                }
            }
        }
        (solid, sources)
    }

    /// 0 past the ends of the bed, rising to 1 where it is full.
    fn bed_edge(&self, x: f32) -> f32 {
        smooth((self.bed_half - x.abs()) / self.bed_slope.max(1e-6))
    }

    /// The bottom edge of the bed in the picture: its front slopes down to the floor.
    fn brink(&self, x: f32) -> f32 {
        FLOOR - SLOPE * self.bed_edge(x)
    }

    fn bed_depth(&self, x: f32) -> f32 {
        self.bed_edge(x) * (self.full_top(x) - FLOOR)
    }

    /// Height of the bed's top where it is full, whatever its width.
    fn full_top(&self, x: f32) -> f32 {
        let lumps = 0.75 + 0.25 * self.lumps.at(f64::from(x / (1.5 * CHUNK)), 0.5);
        FLOOR + BED_DEPTH * lumps
    }

    pub(crate) fn bed_top(&self, x: f32) -> f32 {
        FLOOR + self.bed_depth(x)
    }

    /// How much of the pixel at `(x, y)` in front of the bed its spilled pieces cover.
    /// Each piece of the bed lies out to its own distance, so fewer lie farther out.
    fn spilled(&self, x: f32, y: f32) -> f32 {
        let out = (self.brink(x) - y) / (SPILL * self.bed_edge(x)).max(1e-6);
        if !(0.0..1.0).contains(&out) {
            return 0.0;
        }
        let (near, next, key) = self.pieces.cells(x / CHUNK, (y - FLOOR) / (0.5 * CHUNK));
        // The key also sets the piece's ash, so its distance takes the key's next digit.
        let lies = (4.0 * (key + 1.0)).fract();
        if lies < out {
            return 0.0;
        }
        (0.25 * (next - near) * CHUNK / self.pitch + 0.5).clamp(0.0, 1.0)
    }

    /// How hot a point is from the hot faces near it, 0 to 1: the embers, and the
    /// logs other than `own` that lie as deep in the fire. Before and behind the fire
    /// only one side of a log is hot.
    fn exposure(&self, x: f32, y: f32, own: usize, near: &[Near]) -> f32 {
        let bed = if self.bed_depth(x) > 0.0 {
            (y - self.bed_top(x)).max(0.0)
        } else {
            f32::INFINITY
        };
        let depth = self.logs[own].depth;
        let share = if depth == Depth::Middle {
            1.0
        } else {
            ONE_SIDE
        };
        let warms = |n: usize| n != own && self.logs[n].depth == depth;
        share * (-self.nearest(x, y, near, warms).min(bed) / WARMTH).exp()
    }

    /// How far `(x, y)` is from the nearest log for which `warms`, by its warmth, meters.
    fn nearest(&self, x: f32, y: f32, near: &[Near], warms: impl Fn(usize) -> bool) -> f32 {
        let mut nearest = f32::INFINITY;
        for log in near.iter().filter(|log| warms(log.n)) {
            if log.apart(x, y).max(0.0) + log.colder < nearest {
                let apart = self.logs[log.n].local([x, y]).2.max(0.0);
                nearest = nearest.min(apart + log.colder);
            }
        }
        nearest
    }

    /// The pixel at `(x, y)`: the wall and the logs behind the fire, or the floor before it,
    /// then the bed, and the logs on it, each covering what is behind by how much of the
    /// pixel it fills. The logs in front hide the flames too.
    fn surface(&self, x: f32, y: f32, near: &[Near]) -> Surface {
        let fill = |d: f32| (d / self.pitch + 0.5).clamp(0.0, 1.0);
        let lay = |s: Surface, n: usize| {
            let (along, across, outside) = self.logs[n].local([x, y]);
            let cover = fill(-outside) * (1.0 - self.logs[n].crumbled());
            if cover > 0.0 {
                let wood = self.wood(n, x, y, along, across, near);
                (s.mix(wood, cover), outside)
            } else {
                (s, outside)
            }
        };
        let here = |log: &&Near| log.apart(x, y) < self.pitch;
        let back = |log: &&Near| self.logs[log.n].depth == Depth::Back;
        let mut s = if y < self.brink(x) {
            self.floor(x, y)
        } else {
            let behind = near.iter().filter(back).filter(here);
            behind.fold(self.wall(x, y), |s, log| lay(s, log.n).0)
        };
        let bed = fill(self.bed_top(x) - y) * fill(y - self.brink(x)).max(self.spilled(x, y));
        if bed > 0.0 && self.bed_depth(x) > 0.0 {
            s = s.mix(self.bed(x, y, near), bed);
        }
        let mut gas = fill(y - self.bed_top(x));
        for front in near.iter().filter(|log| !back(log)).filter(here) {
            let outside;
            (s, outside) = lay(s, front.n);
            let log = &self.logs[front.n];
            let inset = if log.depth == Depth::Middle {
                INSET
            } else {
                0.0
            };
            gas *= fill(outside + inset).max(log.crumbled());
        }
        Surface { gas, ..s }
    }

    /// Sooted firebrick in a running bond, darkest above the fire.
    fn wall(&self, x: f32, y: f32) -> Surface {
        let (bw, bh) = BRICK_SIZE;
        let v = (y - FLOOR) / bh;
        let course = v.floor();
        let u = x / bw + 0.5 * (course.rem_euclid(2.0));
        let brick = u.floor();
        let (fu, fv) = (u - brick, v - course);
        let edge = (fu.min(1.0 - fu) * bw).min(fv.min(1.0 - fv) * bh);
        let joint = (1.0 - (edge - 0.5 * JOINT) / self.pitch).clamp(0.0, 1.0);
        let tone = 0.8 + 0.2 * self.bricks.lattice(brick as i64, course as i64);
        let reach = (x / self.bed_half.max(0.05)).powi(2);
        let soot = 1.0 - 0.6 * (-reach).exp();
        let albedo =
            [0, 1, 2].map(|c| soot * (BRICK[c] * tone + (MORTAR[c] - BRICK[c] * tone) * joint));
        Surface { albedo, ..WALL }
    }

    /// The top of the hearth stone in front of the bed. The fire's light reaches it as
    /// from a long line of flame `LIGHT_HEIGHT` up, so it fades with the distance d
    /// from the bed as h² / (h² + d²), down to the bottom edge of the frame. The front
    /// of the bed, `FRONT_HEIGHT` tall, lights it by the view factor of a long face.
    fn floor(&self, x: f32, y: f32) -> Surface {
        let slab = self.bricks.lattice((x / 0.3).floor() as i64, -7);
        let d = (self.brink(x) - y).max(0.0) / FORESHORTEN;
        let lit = LIGHT_HEIGHT * LIGHT_HEIGHT / (LIGHT_HEIGHT * LIGHT_HEIGHT + d * d);
        let seen = 0.5 * (1.0 - d / (d * d + FRONT_HEIGHT * FRONT_HEIGHT).sqrt());
        Surface {
            albedo: STONE.map(|c| c * (0.85 + 0.15 * slab)),
            normal: [0.0, 0.8, 0.6],
            near: lit,
            far: lit,
            front: 0.5,
            glow: 0.0,
            heat: 0.0,
            ember_light: EMISSIVITY * seen * self.bed_edge(x),
            gas: 1.0,
        }
    }

    /// Pieces of charcoal, each a little hotter or cooler, glowing brightest through
    /// the seams between them, under patches of ash. The ash lies thicker away from
    /// the logs, where the embers burn down, and covers the front of the bed. The bed
    /// is seen at a low angle, so its pieces look flat.
    fn bed(&self, x: f32, y: f32, near: &[Near]) -> Surface {
        let (first, next, key) = self.pieces.cells(x / CHUNK, (y - FLOOR) / (0.5 * CHUNK));
        let apart = 0.25 * (next - first) * CHUNK;
        let seam =
            (1.0 - apart / self.pitch.max(CRACK)).max(0.0) * (2.0 * CRACK / self.pitch).min(1.0);
        // Some seams are choked with ash, and a piece glows on from an open one inward.
        let (u, v) = (x / CHUNK, 2.0 * y / CHUNK + 90.0);
        let clear = smooth(1.6 * self.lumps.at(f64::from(u), f64::from(v)) + 0.9);
        let (seam, rim) = (seam * clear, clear * (-apart / COAL_RIM).exp());
        let near_logs = self.log_exposure(x, y, near);
        let (u, v) = (x / STRETCH.0, y / STRETCH.1 + 40.0);
        let stretch = self.lumps.at(f64::from(u), f64::from(v));
        let open = 1.0 - smooth((y - self.brink(x) + SPILL) / (3.0 * SPILL));
        let crust = smooth(4.0 * (key + 0.1 - 0.7 * near_logs)).max(open) * (1.0 - seam);
        Surface {
            albedo: [0, 1, 2].map(|c| CHAR[c] + (ASH[c] - CHAR[c]) * crust),
            normal: [0.0, 0.6, 0.8],
            near: 1.0,
            far: 1.0,
            front: 0.5,
            glow: EMISSIVITY * (1.0 - 0.9 * crust * (1.0 - 0.3 * rim)),
            heat: VEIN_HEAT * seam.max(0.35 * rim) - COAL_COOL
                + COAL_HEAT * key
                + STRETCH_HEAT * stretch
                - ASH_COOL * crust
                - CHAR_COOL * (1.0 - self.bed_edge(x))
                - 0.4 * CHAR_COOL * (1.0 - near_logs + open),
            ember_light: 0.0,
            gas: 1.0,
        }
    }

    /// Share of the embers' light that reaches a face of wood at `(x, y)` that turns up by
    /// `up`, the upward part of its normal: the glowing bed below fills the more of its view
    /// the more it faces down and the lower it lies.
    fn ember_light(&self, x: f32, y: f32, up: f32) -> f32 {
        let over = (y - self.bed_top(x)).max(0.0);
        EMISSIVITY * self.bed_edge(x) * 0.5 * (1.0 - up) * (-over / EMBERS_LIGHT).exp()
    }

    /// How near the logs are to a point, 0 to 1, as `exposure` counts it.
    fn log_exposure(&self, x: f32, y: f32, near: &[Near]) -> f32 {
        (-self.nearest(x, y, near, |_| true) / WARMTH).exp()
    }

    /// Charred wood: near black and cracked into irregular blocks, grey with ash where
    /// it faces up and the fire has burnt it out, and glowing in the cracks and along
    /// the edges where hot faces are near. A log that points at the viewer shows its
    /// cut end.
    fn wood(&self, n: usize, x: f32, y: f32, along: f32, across: f32, near: &[Near]) -> Surface {
        let log = &self.logs[n];
        if log.end_on {
            return self.end_grain(n, x, y, along, across, near);
        }
        let r = log.girth_at(along);
        let (end, face, out) = if along < 0.5 * log.length {
            (along, log.faces[0], -1.0)
        } else {
            (log.length - along, log.faces[1], 1.0)
        };
        // A cut end turned to the viewer shows as an oval.
        let from_middle = end / face.max(1e-6) - r;
        if face > 0.0 && from_middle.hypot(across) < r {
            let aside = out * (1.0 - face * face).sqrt();
            let normal = [aside * log.axis[0], aside * log.axis[1], face];
            return Surface {
                normal,
                ember_light: BEFORE_BED * self.ember_light(x, y, normal[1]),
                ..self.end_grain(n, x, y, from_middle, across, near)
            };
        }
        // Around the log the surface turns away from the viewer, and over the rounded
        // edge of a cut end it turns along the axis.
        let c = CORNER * r;
        let round = if face > 0.0 { 0.0 } else { (c - end).max(0.0) };
        let a = (round / c).min(1.0) * out;
        let b = (across / r).clamp(-1.0, 1.0);
        let flat = (a * a + b * b).min(1.0);
        let up = [-log.axis[1], log.axis[0]];
        let normal = [
            a * log.axis[0] + b * up[0],
            a * log.axis[1] + b * up[1],
            (1.0 - flat).sqrt(),
        ];

        // The blocks on the unrolled surface. Where the surface turns away, a crack
        // looks narrower by the turn.
        let around = b.asin() * r;
        let lane = log.grain as f32 * 37.0;
        let grain = (along + log.start) / BLOCK.0 + lane;
        let (first, next, key) = self.blocks.cells(grain, around / BLOCK.1);
        let apart = 0.5 * (next - first) * BLOCK.1 * normal[2].max(0.3);
        // Some cracks run deep and glow, others stay shallow and dark.
        let deep = smooth(
            1.5 * self.blocks.at(
                f64::from((along + log.start) / (2.0 * BLOCK.0) + lane),
                f64::from(around / (2.0 * BLOCK.1)) + 50.0,
            ) + 0.5,
        );
        let width = CRACK * (0.4 + 1.2 * deep);
        let crack =
            (1.0 - apart / self.pitch.max(width)).max(0.0) * (2.0 * width / self.pitch).min(1.0);

        // The underside glows block by block where it faces the embers, brightest at
        // the edges, and the cracks glow wherever hot faces are near.
        let hot = self.exposure(x, y, n, near);
        let below = smooth(0.5 - 2.0 * normal[1]);
        // The bark chars from the hot side up, and block by block.
        let char = smooth(2.4 * log.charred + below * hot + 0.3 * key - 0.7);
        // The heart of a burnt-down log glows all over, and more of it is ash.
        let hot = hot.max(HEART * smooth(2.0 * log.burnt - 0.7)) * char;
        let ends = [along, log.length - along];
        let torn = [0, 1].map(|n| log.torn[n] * (-ends[n].max(0.0) / (0.5 * r)).exp());
        let torn = torn[0].max(torn[1]);
        let blocks = below * hot * (0.7 + 0.3 * key);
        // Fibers run along the bark, and show in its char.
        let fiber = self.blocks.at(f64::from(grain), f64::from(around / FIBER));
        // The flames behind a log lick around it, so it burns along its edges and in its
        // cracks, block by block.
        let edge = if log.depth == Depth::Front {
            let within = (-apart / COAL_RIM).exp().max(0.65 + 0.35 * fiber);
            let lit = smooth((b.abs() - 0.4) / 0.4) * within;
            lit.max(crack * deep) * smooth(3.0 * key - 0.3) * char
        } else {
            0.0
        };
        let hot = hot.max(EDGE * edge);
        let blocks = blocks.max(edge);
        let far = 1.0 + (CHAR_LIGHT - 1.0) * char;
        let (close, far, front, embers) = match log.depth {
            Depth::Back => (1.5, far, 0.9, 1.0),
            Depth::Middle => (1.0, LOG_FAR_LIGHT, 0.2, 1.0),
            Depth::Front => (1.0, far, -0.5, BEFORE_BED),
        };
        let ash = ASHEN
            * (0.5 + log.burnt)
            * smooth(2.0 * normal[1])
            * smooth(2.0 * key + 0.4)
            * (1.0 - hot);
        let tone = (0.8 + 0.25 * key) * (1.0 - 0.6 * crack * char) * (1.0 + 0.35 * fiber * char);
        let bark = BARK.map(|c| c * (1.0 + 0.35 * fiber));
        Surface {
            albedo: [0, 1, 2].map(|i| {
                let burnt = CHAR[i] + (ASH[i] - CHAR[i]) * ash;
                tone * (bark[i] + (burnt - bark[i]) * char)
            }),
            normal,
            near: close,
            far,
            front,
            glow: EMISSIVITY * (crack * deep * char).max(blocks).max(0.15 * hot).max(torn),
            heat: PIECE_HEAT * key - CHAR_COOL * (1.0 - hot.max(torn).sqrt()),
            ember_light: embers * self.ember_light(x, y, normal[1]),
            gas: 1.0,
        }
    }

    /// The cut end of a log that points at the viewer: charred end grain with faint
    /// growth rings, checks that split it from near the pith out to the bark, and a
    /// rim of bark that glows where the fire is near. `dx` and `dy` lead from the
    /// middle of the end to the point.
    fn end_grain(&self, n: usize, x: f32, y: f32, dx: f32, dy: f32, near: &[Near]) -> Surface {
        let log = &self.logs[n];
        let r = log.radius;
        let out = ((dx * dx + dy * dy).sqrt() / r).min(1.0);
        let angle = dy.atan2(dx);
        let lane = log.grain;
        let wobble = 0.4
            * self.blocks.at(
                f64::from(2.0 * angle.cos()) + 7.0 * lane as f64,
                f64::from(2.0 * angle.sin()),
            );
        let ring = (2.0 * ((out * r / RING + wobble).fract() - 0.5)).abs();
        let mut check: f32 = 0.0;
        for k in 0..4 {
            let at = std::f32::consts::PI * self.blocks.lattice(lane, 9000 + k);
            let turn = (angle - at + std::f32::consts::PI).rem_euclid(std::f32::consts::TAU)
                - std::f32::consts::PI;
            let width = CRACK * (0.5 + 2.0 * out);
            let open = (1.0 - turn.abs() * out * r / self.pitch.max(width)).max(0.0)
                * (2.0 * width / self.pitch).min(1.0);
            check = check.max(open * smooth((out - 0.15) / 0.15));
        }
        let bark = smooth((out - 0.8) / 0.12);
        let hot = self.exposure(x, y, n, near);
        let key = self.blocks.lattice(lane, 9100);
        let char = smooth(2.2 * log.charred + 0.8 * hot + 0.4 * wobble - 0.8);
        let hot = hot.max(HEART * smooth(2.0 * log.burnt - 0.7)) * char;
        let tone = (0.85 + 0.25 * ring) * (1.0 - 0.6 * check);
        let dome = 0.25 / r;
        let len = (1.0 + dome * dome * (dx * dx + dy * dy)).sqrt();
        Surface {
            albedo: [0, 1, 2].map(|i| {
                let mix = |wood: f32, rim: f32| wood + (rim - wood) * bark;
                let (fresh, burnt) = (mix(CUT[i], BARK[i]), mix(END_GRAIN[i], CHAR[i]));
                tone * (fresh + (burnt - fresh) * char)
            }),
            normal: [dome * dx / len, dome * dy / len, 1.0 / len],
            near: 1.0,
            far: LOG_FAR_LIGHT,
            front: 0.3,
            glow: EMISSIVITY
                * (check * char)
                    .max(bark * hot * (0.7 + 0.3 * key))
                    .max(0.15 * hot * hot),
            heat: PIECE_HEAT * key - CHAR_COOL * (1.0 - hot),
            ember_light: self.ember_light(x, y, dome * dy / len),
            gas: 1.0,
        }
    }
}

/// Thickness of the layer of air on a grid of cells `h` meters wide that hot wood and
/// embers give off gas into, meters: `LAYER`, and at least a cell and a half.
pub(crate) fn layer(h: f32) -> f32 {
    LAYER.max(1.5 * h)
}

/// Half the width of the bed at `spread`, in a frame `width` meters wide.
fn bed_half(width: f32, spread: f32) -> f32 {
    let s = spread.clamp(0.0, 1.0);
    let compact = 0.5 * COMPACT_BED.min(width);
    let within = compact + (0.5 * width - compact).max(0.0) * s;
    within + (MARGIN + BED_SLOPE) * smooth((s - 1.0) / LAST_STEP + 1.0)
}

/// 1 where the fire burns at `x` with the fire reaching `reach` from the middle,
/// falling to 0 at the edge.
pub(crate) fn burning(x: f32, reach: f32) -> f32 {
    smooth((reach - x.abs()) / FIRE_EDGE)
}

/// Length of bed where the fire burns as far as `reach` from the middle, meters, each
/// point counted by how much it burns.
pub(crate) fn burning_length(reach: f32) -> f32 {
    let r = (reach / FIRE_EDGE).max(0.0);
    if r >= 1.0 {
        2.0 * reach - FIRE_EDGE
    } else {
        2.0 * FIRE_EDGE * (r * r * r - 0.5 * r * r * r * r)
    }
}

/// 0 below 0, 1 above 1, smooth between.
pub(crate) fn smooth(x: f32) -> f32 {
    let t = x.clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

#[cfg(test)]
mod tests {
    use super::pile::What;
    use super::*;

    const VIEW: f32 = 0.8;

    fn ends(log: &Log) -> [[f32; 2]; 2] {
        let b = [
            log.a[0] + log.length * log.axis[0],
            log.a[1] + log.length * log.axis[1],
        ];
        [log.a, b]
    }

    /// A wider window and a wider spread each hold a wider fire with more logs. Every
    /// log lies on the bed, below the middle of the window, and below full spread
    /// within the frame.
    #[test]
    fn logs_lie_on_the_bed() {
        for spread in [0.0, 0.7, 1.0] {
            let mut last = 0;
            for width in [4, 40, 80, 120, 240, 480, 960] {
                let scene = Scene::new(5, (width, 80, 1.0), VIEW, spread, 0.0);
                let half = 0.5 * width as f32 * VIEW / 80.0;
                assert!(scene.logs.len() >= last, "{width}: {}", scene.logs.len());
                last = scene.logs.len();
                for log in &scene.logs {
                    for [x, y] in ends(log) {
                        assert!(x.abs() < scene.bed_half, "{width}: {x} off the bed");
                        assert!(spread == 1.0 || x.abs() + log.radius < half, "{width}: {x}");
                        assert!(y - log.radius > 0.0 && y + log.radius < 0.5 * VIEW, "{y}");
                    }
                }
            }
            let few = if spread == 0.0 {
                1..=3
            } else {
                10..=usize::MAX
            };
            assert!(few.contains(&last), "spread {spread}, widest: {last} logs");
        }
        for width in [10, 20] {
            let narrow = Scene::new(5, (width, 80, 1.0), VIEW, 0.5, 0.0);
            assert_eq!(
                narrow.logs.len(),
                1,
                "a narrow pane burns one piece of wood"
            );
        }
    }

    /// At full spread the bed and the fire run full past both sides of the frame, at
    /// any aspect. One step below, the fire ends inside the frame, so the step shows.
    #[test]
    fn a_full_spread_runs_past_the_sides() {
        for (width, height) in [(40, 80), (120, 80), (320, 200), (430, 180), (600, 160)] {
            let half = 0.5 * width as f32 * VIEW / height as f32;
            let full = Scene::new(5, (width, height, 1.0), VIEW, 1.0, 0.0);
            for x in [-half - MARGIN, -half, half, half + MARGIN] {
                let (bed, fire) = (full.bed_edge(x), burning(x, full.reach(1.0)));
                assert!(bed > 0.999, "{width}x{height}: the bed thins at {x}");
                assert!(fire > 0.999, "{width}x{height}: the fire dies down at {x}");
            }
            let below = 1.0 - LAST_STEP;
            let step = Scene::new(5, (width, height, 1.0), VIEW, below, 0.0);
            let edge = burning(half, step.reach(below));
            assert!(
                edge < 0.5,
                "{width}x{height}: the fire burns at the side, {edge}"
            );
        }
    }

    /// A step of the spread either way keeps every log that both layouts hold where it
    /// was, with the same grain, and only adds or takes away logs at the ends.
    #[test]
    fn spreading_keeps_the_logs_in_place() {
        for (key, width, height) in [(1, 120, 80), (9, 320, 200), (9, 480, 200)] {
            let mut last = Scene::new(key, (width, height, 1.0), VIEW, 0.0, 0.0).logs;
            for tenths in 1..=10 {
                let logs =
                    Scene::new(key, (width, height, 1.0), VIEW, tenths as f32 / 10.0, 0.0).logs;
                for log in &last {
                    assert!(logs.contains(log), "{width}: {log:?} stays at {tenths}/10");
                }
                last = logs;
            }
            assert!(last.len() >= 5, "{width}: {}", last.len());
        }
    }

    /// On any grid, the logs and the bed are walls that the hot faces feed, and the
    /// gas comes mostly from the wood.
    #[test]
    fn wood_feeds_the_fire() {
        let mut scene = Scene::new(3, (120, 80, 1.0), VIEW, 0.7, 0.0);
        scene.keep_the_fuel();
        for ny in [32, 80, 160] {
            let h = VIEW / ny as f32;
            let nx = ny * 3 / 2;
            let (solid, sources) = scene.ground((nx, ny, h), 0.0);
            assert!(sources.iter().all(|s| !solid[s.cell]));
            let thickest = |a: &&Log, b: &&Log| a.radius.total_cmp(&b.radius);
            let log = scene.logs.iter().max_by(thickest).unwrap();
            let center = [0, 1].map(|c| log.a[c] + 0.5 * log.length * log.axis[c]);
            let (i, j) = (
                (center[0] / h + 0.5 * nx as f32) as usize,
                (center[1] / h) as usize,
            );
            assert!(
                solid[j * nx + i],
                "the middle of a log is solid at {ny} rows"
            );
            let from_wood: f32 = sources
                .iter()
                .filter(|s| {
                    scene.log_exposure(s.x, s.y, &scene.near(s.x))
                        > (-LAYER.max(1.5 * h) / GAP).exp()
                })
                .map(|s| s.gas * h * h)
                .sum();
            let total: f32 = sources.iter().map(|s| s.gas * h * h).sum();
            assert!(from_wood > 0.6 * total, "{ny} rows: {from_wood} of {total}");
        }
    }

    /// The logs behind and before the flames show in the picture and stand out of the way of
    /// the gas. The flames show over the ones behind and not over the ones in front.
    #[test]
    fn logs_lie_behind_and_before_the_flames() {
        let mut seen = [0, 0];
        for key in 1..=12 {
            let shape = (240, 120, 1.0);
            let scene = Scene::new(key, shape, VIEW, 1.0, 0.0);
            let mut bare = Scene::new(key, shape, VIEW, 1.0, 0.0);
            bare.keep_the_fuel();
            let (with, without): (Vec<_>, Vec<_>) = (
                scene.surfaces.pixels().collect(),
                bare.surfaces.pixels().collect(),
            );
            let h = VIEW / 120.0;
            let (solid, _) = scene.ground((240, 120, h), 0.0);
            for p in 0..240 * 120 {
                let (column, row) = (p % 240, p / 240);
                let x = (column as f32 + 0.5) * h - scene.half_width();
                let y = (120 - row) as f32 * h - 0.5 * h;
                // Only where nothing but the wall lay without them.
                if bare.logs.iter().any(|log| log.local([x, y]).2 < 0.02) || y < BED_TOP + 0.02 {
                    continue;
                }
                assert!(!solid[(119 - row) * 240 + column], "a wall at {x},{y}");
                let within = |depth: Depth, by: f32| {
                    let mut logs = scene.logs.iter().filter(|log| log.depth == depth);
                    logs.any(|log| log.local([x, y]).2 < -by)
                };
                if within(Depth::Front, h) {
                    assert!(with[p].gas < 0.01, "flame over a log in front at {x},{y}");
                    seen[1] += 1;
                } else if within(Depth::Back, h) && !within(Depth::Front, -h) {
                    assert!(with[p].gas > 0.99, "no flame before a log at {x},{y}");
                    assert!(with[p] != without[p], "no log shows at {x},{y}");
                    seen[0] += 1;
                }
            }
        }
        assert!(seen.iter().all(|&n| n > 2000), "{seen:?} pixels of them");
    }

    /// A new log for behind the flames comes up behind them and the bed: from the step before
    /// it sets out until it has landed it hides no flame, and nothing of it shows over the
    /// floor in front.
    #[test]
    fn a_log_for_behind_the_flames_comes_up_behind_them() {
        let (width, height) = (240, 120);
        let mut seen = 0;
        for key in 1..=12 {
            let mut scene = Scene::new(key, (width, height, 1.0), VIEW, 1.0, 0.0);
            let lands_behind = |beat: &Beat| {
                let before = scene.stack(beat.at - 0.01);
                let new = |log: &Log| !before.iter().any(|was| was.grain == log.grain);
                let landed = scene.stack(beat.at + 1.01);
                let mut behind = landed.iter().filter(|log| log.depth == Depth::Back);
                beat.what == What::Brought && behind.any(new)
            };
            let first = scene.next_beat(0.0);
            let beat = std::iter::successors(Some(first), |b| Some(scene.next_beat(b.at)))
                .take(128)
                .find(lands_behind)
                .unwrap_or_else(|| panic!("seed {key}: no rear log in 128 events"));
            scene.burn_to(beat.at - 0.01);
            let before: Vec<Surface> = scene.surfaces.pixels().collect();
            let mut shown = 0;
            for n in 1..=66 {
                scene.burn_to(beat.at + f64::from(n) / 60.0);
                for (p, now) in scene.surfaces.pixels().enumerate() {
                    let x = (p % width) as f32 * scene.across - scene.half_width();
                    let y = ((height - p / width) as f32 - 0.5) * scene.pitch;
                    let was = before[p];
                    let gas = (now.gas - was.gas).abs();
                    assert!(gas < 0.05, "seed {key}, step {n}: {gas} of a flame hidden");
                    let wood = (now.albedo[0] - was.albedo[0]).abs() > 0.02;
                    let floor = y < scene.brink(x);
                    assert!(!(wood && floor), "seed {key}, step {n}: wood on the floor");
                    shown += usize::from(wood);
                }
            }
            seen += usize::from(shown > 0);
        }
        assert!(seen > 8, "{seen} logs show on their way");
    }

    /// The last of a log goes bit by bit: right before it is taken away nothing of it shows,
    /// the flames show where it lay and the embers there do without its warmth.
    #[test]
    fn the_last_of_a_log_falls_apart_before_it_goes() {
        let shape = (240, 120, 1.0);
        let mut seen = 0;
        for key in 1..=40 {
            let mut scene = Scene::new(key, shape, VIEW, 1.0, 0.0);
            let last = |log: &Log| (0.98..1.0).contains(&log.crumbled());
            let found = (0..1500)
                .map(|n| 5.0 * f64::from(n))
                .find(|&clock| scene.stack(clock).iter().any(last));
            let Some(clock) = found else { continue };
            scene.logs = scene.stack(clock);
            scene.draw(0..240, 0..120);
            let with: Vec<Surface> = scene.surfaces.pixels().collect();
            scene.logs.retain(|log| !last(log));
            scene.draw(0..240, 0..120);
            for (p, without) in scene.surfaces.pixels().enumerate() {
                let off = (with[p].gas - without.gas)
                    .abs()
                    .max((with[p].glow - without.glow).abs());
                assert!(off < 0.05, "seed {key} at {clock} s: {off} off at {p}");
            }
            seen += 1;
        }
        assert!(seen > 10, "{seen} logs");
    }

    /// Burning the picture down bit by bit, and drawing only what changed, shows the same
    /// hearth as drawing all of it at once: through logs that snap and new ones that land.
    #[test]
    fn the_wood_burns_down_in_the_picture_as_it_lies() {
        let shape = (160, 80, 1.0);
        let mut scene = Scene::new(3, shape, VIEW, 1.0, 0.0);
        let bed = |scene: &Scene| -> Vec<f32> {
            let lit = |s: Surface| s.glow + 4.0 * s.albedo[1] + s.gas;
            scene.surfaces.pixels().map(lit).collect()
        };
        let start = bed(&scene);
        for n in 1..=2400 {
            let clock = f64::from(n);
            scene.burn_to(clock);
            if n % 200 == 0 {
                let shown = bed(&scene);
                let whole = bed(&Scene::new(3, shape, VIEW, 1.0, clock));
                let off = shown.iter().zip(&whole);
                let off = off.filter(|(a, b)| (*a - *b).abs() > 0.15).count();
                let share = off as f32 / shown.len() as f32;
                assert!(
                    share < 0.002,
                    "at {n} s, {share} of the picture is out of date"
                );
            }
        }
        let end = bed(&scene);
        let moved = start.iter().zip(&end);
        let moved = moved.filter(|(a, b)| (*a - *b).abs() > 0.15).count();
        assert!(
            moved > start.len() / 50,
            "the wood looks the same after 40 minutes"
        );
    }
}
