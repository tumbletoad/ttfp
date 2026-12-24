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
use super::pile::{self, Beat, Depth, Hull, INSET, Log};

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
/// Charring wood splits along the grain into strips about this wide around the log, meters.
/// The rifts between them run deep for about `RIFT` at a time, and wander with the grain
/// over about `BEND`.
const STRIP: f32 = 0.016;
const RIFT: f32 = 0.047;
const BEND: (f32, f32) = (0.07, 0.04);
/// As the wood burns, checks about this far apart cut the strips across into plates, meters.
const CHECK: f32 = 0.026;
/// Width of a crack, and how far from it the plates curl down, meters.
const CRACK: f32 = 0.0022;
const CURL: f32 = 0.005;
/// The cracks are laid out around a log of this radius, meters, and shrink with a thinner one.
const AROUND: f32 = 0.05;
/// The fire eats at most this much off the outline of a log, meters.
const EATEN: f32 = 0.006;
/// How warm the heart of a log that is about to snap is, as `exposure` counts it.
const HEART: f32 = 0.45;
/// The same where flames lick around a log, and for a log beside the fire, warm on one
/// side, as a share of one among the flames.
const EDGE: f32 = 0.9;
const ONE_SIDE: f32 = 0.55;
/// Width of the fibers of bark, meters.
const FIBER: f32 = 0.006;
/// A log is drawn again once it has moved or shrunk by this share of a pixel, together
/// with what lies within this far of it, meters, which it warms.
const SHOWS: f32 = 0.2;
const NEARBY: f32 = 0.12;
/// A log lies still if since the last picture it changed by no more than this many times what
/// shows.
const STILL: f32 = 1.5;
/// What waits to be drawn again gets its turn within about this long on the wood's clock,
/// seconds.
const WAIT: f64 = 0.5;
/// The warmth of a log does not show from this far, meters.
const FAR: f32 = 0.3;
/// Spacing of the growth rings on the cut end of a log, meters.
const RING: f32 = 0.011;
/// Checks that split the cut end of a log.
const CHECKS: i64 = 7;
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
/// pieces themselves cooler, and they differ by up to this much. The plates of a charred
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
    /// This and `share` of another that shows beside it in the pixel.
    fn beside(self, other: Surface, share: f32) -> Surface {
        let (a, b) = (self.values(), other.values());
        Surface::of(std::array::from_fn(|n| a[n] + share * b[n]))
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

/// The grain at a point of the surface of a log, and where it cracks as it chars.
struct Grain {
    /// How far the nearest rift along the grain and the nearest check across it lie, meters:
    /// below 0 toward the underside and the start of the log.
    rift: f32,
    check: f32,
    /// How deep that rift runs here, 0 to 1.
    deep: f32,
    /// Whether the wood here burns down early or late, whether it chars and glows more or
    /// less than the wood around it, and its fibers, each -1 to 1.
    weak: f32,
    key: f32,
    fiber: f32,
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

/// What the pixels of one column of the picture share.
struct Column {
    /// Place of its middle, meters.
    x: f32,
    /// How full the bed is, see `bed_edge`, and its top and its bottom edge in the picture,
    /// meters.
    edge: f32,
    top: f32,
    brink: f32,
    /// How much light the soot on the wall leaves.
    soot: f32,
    /// The logs that can show or warm anything in it, in their order.
    near: Vec<Near>,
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
    bark: Noise,
    bricks: Noise,
    surfaces: Surfaces,
    /// The time on the wood's clock the picture was last burnt down to, the rows of each
    /// column that show the wood a little out of date since and wait to be drawn, and the
    /// column whose turn comes next.
    clock: f64,
    waiting: Vec<Range<usize>>,
    turn: usize,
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
        scene.waiting = vec![0..0; scene.width];
        scene.clock = clock;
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
            bark: Noise::new(&mut rng),
            bricks: Noise::new(&mut rng),
            surfaces: Surfaces::default(),
            clock: 0.0,
            waiting: Vec::new(),
            turn: 0,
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
            let at = self.column(x);
            // Higher up only the wall shows.
            let tops = at.near.iter().map(|log| log.bounds[3]);
            let bare = tops.fold(at.top, f32::max) + self.pitch;
            for row in rows.clone() {
                let y = (self.height - row) as f32 * self.pitch - 0.5 * self.pitch;
                let surface = if y > bare {
                    self.wall(&at, y)
                } else {
                    self.surface(&at, y)
                };
                self.surfaces.set(column, row, surface);
            }
        }
    }

    /// The column of the picture at `x`.
    fn column(&self, x: f32) -> Column {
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
        let near = near.filter(|near| near.apart(x, near.bounds[2]) < FAR);
        let reach = (x / self.bed_half.max(0.05)).powi(2);
        Column {
            x,
            edge: self.bed_edge(x),
            top: self.bed_top(x),
            brink: self.brink(x),
            soot: 1.0 - 0.6 * (-reach).exp(),
            near: near.collect(),
        }
    }

    /// Burns the wood in the picture down to what it is at `clock`. Only what has changed
    /// enough to show is drawn again. A log that moves is drawn at once. One that lies still
    /// and burns thinner, and what either lights and warms, change too little for anyone to
    /// see when. They wait for their turn, a few columns in each picture, so no picture takes
    /// much longer to draw than the last.
    pub(crate) fn burn_to(&mut self, clock: f64) {
        let fine = SHOWS * self.pitch.min(self.across);
        let mut logs = self.stack(clock);
        for log in &mut logs {
            if let Some(shown) = self
                .logs
                .iter()
                .find(|shown| shown.unlike(log, fine) <= 1.0)
            {
                *log = *shown;
            }
        }
        // The rows of each column to draw at once, beside those that wait.
        let mut now = vec![0..0; self.width];
        let mut waiting = std::mem::take(&mut self.waiting);
        for (these, those) in [(&self.logs, &logs), (&logs, &self.logs)] {
            for log in these.iter().filter(|log| !those.contains(log)) {
                let bounds = log.bounds();
                let still = |other: &Log| other.unlike(log, fine) <= STILL;
                if log.carried || !those.iter().any(still) {
                    self.cover(&mut now, bounds);
                }
                // A log lights and warms what lies near it, down to the bed. One on its way
                // there is still cold, so nothing of it waits.
                if !log.carried {
                    let [left, right, _, top] = bounds;
                    let near = [left - NEARBY, right + NEARBY, 0.0, top + NEARBY];
                    self.cover(&mut waiting, near);
                }
            }
        }
        self.logs = logs;
        let share = (clock - self.clock) / WAIT;
        let mut turns = (share * self.width as f64).ceil() as usize;
        self.clock = clock;
        // Turns go round the columns, so none waits longer for those that change all the time.
        for column in (self.turn..self.width).chain(0..self.turn) {
            if turns > 0 && !waiting[column].is_empty() {
                turns -= 1;
                self.turn = column + 1;
                let waits = std::mem::take(&mut waiting[column]);
                now[column] = both(now[column].clone(), waits);
            }
        }
        let mut drawn = 0..0;
        for (column, rows) in now.into_iter().enumerate() {
            if !rows.is_empty() {
                drawn = both(drawn, rows.clone());
                self.draw(column..column + 1, rows);
            }
        }
        self.waiting = waiting;
        self.surfaces.find_bare(drawn);
    }

    /// Adds the pixels of a box, its left, right, bottom and top, to the `rows` of each column.
    fn cover(&self, rows: &mut [Range<usize>], [left, right, bottom, top]: [f32; 4]) {
        let column = |x: f32| (((x + self.half_width()) / self.across) as usize).min(self.width);
        let row = |y: f32| self.height - ((y / self.pitch) as usize).min(self.height);
        let across = column(left)..(column(right) + 1).min(self.width);
        for rows in &mut rows[across] {
            *rows = both(rows.clone(), row(top).saturating_sub(1)..row(bottom));
        }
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
        let hulls: Vec<Hull> = pile.iter().map(Hull::new).collect();
        let layer = layer(h);
        let reach = EMBER_REACH.max(1.5 * h);
        // No gas or heat gets farther than this from a hot face.
        let far = layer.max(reach);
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
        let rows = (((top + far) / h) as usize + 1).min(ny);
        for j in 0..rows {
            for (i, &(depth, edge)) in beds.iter().enumerate() {
                let (x, y) = (across(i), (j as f32 + 0.5) * h);
                let above_bed = y - FLOOR - depth;
                if above_bed < 0.0 {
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
                let apart = |hull: &Hull| hull.apart([x, y]) + inset;
                if bed.0 >= far && hulls.iter().all(|hull| apart(hull) >= far) {
                    continue;
                }
                let (mut first, mut second) = (bed, (f32::INFINITY, 0.0, false));
                for (log, hull) in pile.iter().zip(&hulls) {
                    if apart(hull) >= second.0 {
                        continue;
                    }
                    let d = log.local([x, y]).2 + inset;
                    if d < first.0 {
                        (first, second) = ((d, 1.0, true), first);
                    } else if d < second.0 {
                        second = (d, 1.0, true);
                    }
                }
                if first.0 < 0.0 {
                    solid[j * nx + i] = true;
                    continue;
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

    /// How much of the pixel at `y` in front of the bed its spilled pieces cover.
    /// Each piece of the bed lies out to its own distance, so fewer lie farther out.
    fn spilled(&self, at: &Column, y: f32) -> f32 {
        let out = (at.brink - y) / (SPILL * at.edge).max(1e-6);
        if !(0.0..1.0).contains(&out) {
            return 0.0;
        }
        let (near, next, key) = self.pieces.cells(at.x / CHUNK, (y - FLOOR) / (0.5 * CHUNK));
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
    fn exposure(&self, at: &Column, y: f32, own: usize) -> f32 {
        let bed = if at.edge > 0.0 {
            (y - at.top).max(0.0)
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
        share * (-self.nearest(at, y, warms).min(bed) / WARMTH).exp()
    }

    /// How far a point is from the nearest log for which `warms`, by its warmth, meters.
    fn nearest(&self, at: &Column, y: f32, warms: impl Fn(usize) -> bool) -> f32 {
        let mut nearest = f32::INFINITY;
        for log in at.near.iter().filter(|log| warms(log.n)) {
            if log.apart(at.x, y).max(0.0) + log.colder < nearest {
                let apart = self.logs[log.n].local([at.x, y]).2.max(0.0);
                nearest = nearest.min(apart + log.colder);
            }
        }
        nearest
    }

    /// The pixel of a column at `y`: the wall and the logs behind the fire, or the floor
    /// before it, then the bed, and the logs on it, each covering what is behind by how much of
    /// the pixel it fills. The logs in front hide the flames too. It is drawn from the front,
    /// so nothing is drawn that does not show.
    fn surface(&self, at: &Column, y: f32) -> Surface {
        let fill = |d: f32| (d / self.pitch + 0.5).clamp(0.0, 1.0);
        // What shows so far, and the share of the pixel it leaves to what is behind.
        let (mut s, mut left) = (Surface::default(), 1.0);
        let lay = |s: Surface, left: f32, n: usize| {
            let log = &self.logs[n];
            let (along, across, outside) = log.local([at.x, y]);
            let outside = outside + self.eaten(log, along, across, outside);
            let cover = left * fill(-outside) * (1.0 - log.crumbled());
            if cover > 0.0 {
                let wood = self.wood(n, at, y, along, across);
                (s.beside(wood, cover), left - cover, outside)
            } else {
                (s, left, outside)
            }
        };
        let back = |log: &&Near| self.logs[log.n].depth == Depth::Back;
        let logs = at.near.iter().rev();
        let logs = logs.filter(|log| log.apart(at.x, y) < self.pitch);
        let mut gas = fill(y - at.top);
        for front in logs.clone().filter(|log| !back(log)) {
            let outside;
            (s, left, outside) = lay(s, left, front.n);
            let log = &self.logs[front.n];
            let inset = if log.depth == Depth::Middle {
                INSET
            } else {
                0.0
            };
            gas *= fill(outside + inset).max(log.crumbled());
        }
        if left > 0.0 && at.edge > 0.0 {
            let bed = fill(at.top - y) * fill(y - at.brink).max(self.spilled(at, y));
            if bed > 0.0 {
                s = s.beside(self.bed(at, y), left * bed);
                left -= left * bed;
            }
        }
        if left > 0.0 {
            let last = if y < at.brink {
                self.floor(at, y)
            } else {
                for log in logs.filter(back) {
                    (s, left, _) = lay(s, left, log.n);
                }
                self.wall(at, y)
            };
            s = s.beside(last, left);
        }
        Surface { gas, ..s }
    }

    /// Sooted firebrick in a running bond, darkest above the fire.
    fn wall(&self, at: &Column, y: f32) -> Surface {
        let (bw, bh) = BRICK_SIZE;
        let v = (y - FLOOR) / bh;
        let course = v.floor();
        let u = at.x / bw + 0.5 * (course.rem_euclid(2.0));
        let brick = u.floor();
        let (fu, fv) = (u - brick, v - course);
        let edge = (fu.min(1.0 - fu) * bw).min(fv.min(1.0 - fv) * bh);
        let joint = (1.0 - (edge - 0.5 * JOINT) / self.pitch).clamp(0.0, 1.0);
        let tone = 0.8 + 0.2 * self.bricks.lattice(brick as i64, course as i64);
        let albedo =
            [0, 1, 2].map(|c| at.soot * (BRICK[c] * tone + (MORTAR[c] - BRICK[c] * tone) * joint));
        Surface { albedo, ..WALL }
    }

    /// The top of the hearth stone in front of the bed. The fire's light reaches it as
    /// from a long line of flame `LIGHT_HEIGHT` up, so it fades with the distance d
    /// from the bed as h² / (h² + d²), down to the bottom edge of the frame. The front
    /// of the bed, `FRONT_HEIGHT` tall, lights it by the view factor of a long face.
    fn floor(&self, at: &Column, y: f32) -> Surface {
        let slab = self.bricks.lattice((at.x / 0.3).floor() as i64, -7);
        let d = (at.brink - y).max(0.0) / FORESHORTEN;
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
            ember_light: EMISSIVITY * seen * at.edge,
            gas: 1.0,
        }
    }

    /// Pieces of charcoal, each a little hotter or cooler, glowing brightest through
    /// the seams between them, under patches of ash. The ash lies thicker away from
    /// the logs, where the embers burn down, and covers the front of the bed. The bed
    /// is seen at a low angle, so its pieces look flat.
    fn bed(&self, at: &Column, y: f32) -> Surface {
        let x = at.x;
        let (first, next, key) = self.pieces.cells(x / CHUNK, (y - FLOOR) / (0.5 * CHUNK));
        let apart = 0.25 * (next - first) * CHUNK;
        let seam =
            (1.0 - apart / self.pitch.max(CRACK)).max(0.0) * (2.0 * CRACK / self.pitch).min(1.0);
        // Some seams are choked with ash, and a piece glows on from an open one inward.
        let (u, v) = (x / CHUNK, 2.0 * y / CHUNK + 90.0);
        let clear = smooth(1.6 * self.lumps.at(f64::from(u), f64::from(v)) + 0.9);
        let (seam, rim) = (seam * clear, clear * (-apart / COAL_RIM).exp());
        let near_logs = self.log_exposure(at, y);
        let (u, v) = (x / STRETCH.0, y / STRETCH.1 + 40.0);
        let stretch = self.lumps.at(f64::from(u), f64::from(v));
        let open = 1.0 - smooth((y - at.brink + SPILL) / (3.0 * SPILL));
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
                - CHAR_COOL * (1.0 - at.edge)
                - 0.4 * CHAR_COOL * (1.0 - near_logs + open),
            ember_light: 0.0,
            gas: 1.0,
        }
    }

    /// Share of the embers' light that reaches a face of wood at `y` that turns up by
    /// `up`, the upward part of its normal: the glowing bed below fills the more of its view
    /// the more it faces down and the lower it lies.
    fn ember_light(at: &Column, y: f32, up: f32) -> f32 {
        let over = (y - at.top).max(0.0);
        EMISSIVITY * at.edge * 0.5 * (1.0 - up) * (-over / EMBERS_LIGHT).exp()
    }

    /// How near the logs are to a point, 0 to 1, as `exposure` counts it.
    fn log_exposure(&self, at: &Column, y: f32) -> f32 {
        (-self.nearest(at, y, |_| true) / WARMTH).exp()
    }

    /// Charred wood: near black, split along the grain and checked across it, grey with ash
    /// where it faces up and the fire has burnt it out, and glowing in the cracks and along
    /// the edges where hot faces are near. A log that points at the viewer shows its
    /// cut end.
    fn wood(&self, n: usize, at: &Column, y: f32, along: f32, across: f32) -> Surface {
        let log = &self.logs[n];
        if log.end_on {
            let r = log.round(along, across);
            return self.end_grain(n, r, at, y, [along, across]);
        }
        let r = log.girth_at(along);
        let (k, end, out) = if along < 0.5 * log.length {
            (0, along, -1.0)
        } else {
            (1, log.length - along, 1.0)
        };
        // A cut end turned to the viewer shows as an oval.
        let face = log.faces[k];
        let from_middle = end / face.max(1e-6) - r;
        if face > 0.0 && from_middle.hypot(across) < r {
            let aside = out * (1.0 - face * face).sqrt();
            let normal = [aside * log.axis[0], aside * log.axis[1], face];
            let before = if log.depth == Depth::Front {
                BEFORE_BED
            } else {
                1.0
            };
            return Surface {
                normal,
                ember_light: before * Self::ember_light(at, y, normal[1]),
                ..self.end_grain(n, r, at, y, [from_middle, across])
            };
        }
        // Around the log the surface turns away from the viewer, and over the rounded
        // edge of a cut end it turns along the axis.
        let c = log.corner(k) * r;
        let round = if face > 0.0 {
            0.0
        } else {
            (c - log.within(k, along, across, r)).max(0.0)
        };
        let a = (round / c.max(1e-6)).min(1.0) * out;
        let b = (across / r).clamp(-1.0, 1.0);
        let flat = (a * a + b * b).min(1.0);
        let up = [-log.axis[1], log.axis[0]];
        let normal = [
            a * log.axis[0] + b * up[0],
            a * log.axis[1] + b * up[1],
            (1.0 - flat).sqrt(),
        ];

        // The unrolled surface. The cracks keep their place on it as the log thins.
        let (u, v) = (along + log.start, b.asin() * AROUND);
        let grain = self.grain(log.grain, u, v);
        let (key, fiber) = (grain.key, grain.fiber);
        // Where the surface turns away, it looks narrower by the turn.
        let seen = normal[2].max(0.3) * r / AROUND;
        let (rift, check) = (grain.rift.abs() * seen, grain.check.abs());
        // It burns down unevenly, here faster than there.
        let old = smooth(1.2 * log.burnt + 0.5 * grain.weak + 0.1) * log.charred;
        // Rifts run along the grain from the start. Checks open across it as the wood burns,
        // here before there.
        let split = smooth(3.0 * old - 0.3);
        let line = |apart: f32, width: f32| {
            let soft = 1.4 * self.pitch.max(width);
            (1.0 - apart / soft).max(0.0) * (2.0 * width / soft).min(1.0)
        };
        let width = CRACK * (0.7 + 0.8 * old);
        let (rifts, checks) = (
            line(rift, width * (0.4 + grain.deep)) * grain.deep * smooth(2.5 * normal[2]),
            line(check, 0.8 * width) * split,
        );
        let crack = rifts.max(checks);
        let deep = grain.deep.max(split);
        let apart = rift.min(check + 0.02 * (1.0 - split));
        let edge = (COAL_RIM * (r / AROUND).min(1.0)).max(0.7 * self.pitch);
        let rim = (-apart / edge).exp();
        // The plates curl down at their edges, as far as the pixels show it.
        let bent = CURL.max(self.pitch);
        let curl =
            |to: f32, by: f32| by * CURL / bent * to.signum() * (1.0 - to.abs() / bent).max(0.0);
        let (tip, roll) = (
            curl(grain.check, 0.8 * split),
            curl(grain.rift, 0.5 + 0.4 * grain.deep),
        );
        let normal = {
            let n = [0, 1].map(|c| normal[c] + tip * log.axis[c] + roll * up[c]);
            let long = (n[0] * n[0] + n[1] * n[1] + normal[2] * normal[2])
                .sqrt()
                .max(1e-6);
            [n[0] / long, n[1] / long, normal[2] / long]
        };

        // The underside glows plate by plate where it faces the embers, brightest at
        // the edges, and the cracks glow wherever hot faces are near.
        let hot = self.exposure(at, y, n);
        let below = smooth(0.5 - 2.0 * b * up[1]);
        // The bark chars from the hot side up, and plate by plate.
        let char = smooth(2.4 * log.charred + below * hot + 0.2 * key + 0.15 * fiber - 0.7);
        // The heart of a burnt-down log glows all over, and more of it is ash.
        let hot = hot.max(HEART * smooth(2.0 * log.burnt - 0.7)) * char;
        let ends = [along, log.length - along];
        let torn = [0, 1].map(|n| log.torn[n] * (-ends[n].max(0.0) / (0.5 * r)).exp());
        let torn = torn[0].max(torn[1]);
        let plates = below * hot * (0.35 + 0.5 * rim + 0.2 * key + 0.15 * fiber);
        // The plates themselves stay dark between the cracks.
        let skin = 0.15 * hot;
        // The flames behind a log lick around it, so it burns along its edges and glows in
        // its cracks, a stretch here and one there.
        let (mut hot, mut plates) = (hot, plates);
        if log.depth == Depth::Front {
            let lit = smooth((b.abs() - 0.6) / 0.35) * (0.35 + 0.35 * fiber).max(rim);
            let licked = smooth(3.0 * key) * char;
            hot = hot.max((EDGE + 0.15 * old) * licked * lit.max(0.8 * deep));
            plates = plates.max(licked * lit);
        }
        let far = 1.0 + (CHAR_LIGHT - 1.0) * char;
        let (close, far, front, embers) = match log.depth {
            Depth::Back => (1.5, far, 0.9, 1.0),
            Depth::Middle => (1.0, LOG_FAR_LIGHT, 0.2, 1.0),
            Depth::Front => (1.0, far, -0.5, BEFORE_BED),
        };
        let ash = ASHEN
            * (0.5 + log.burnt)
            * smooth(2.0 * b * up[1] + 0.5 * rim * old)
            * smooth(1.2 * key + 0.5 + rim * old)
            * (1.0 - hot);
        let tone = (0.95 + 0.2 * key - 0.3 * old) * (1.0 - 0.75 * crack) * (1.0 + 0.3 * fiber);
        Surface {
            albedo: [0, 1, 2].map(|i| {
                let burnt = CHAR[i] + (ASH[i] - CHAR[i]) * ash;
                tone * (BARK[i] + (burnt - BARK[i]) * char)
            }),
            normal,
            near: close,
            far,
            front,
            glow: EMISSIVITY * (crack * deep * char).max(plates).max(skin).max(torn),
            heat: PIECE_HEAT * key - CHAR_COOL * (1.0 - hot.max(torn).sqrt()),
            ember_light: embers * Self::ember_light(at, y, normal[1]),
            gas: 1.0,
        }
    }

    /// How far the fire has eaten into the outline of a log near a point of it, meters.
    fn eaten(&self, log: &Log, along: f32, across: f32, outside: f32) -> f32 {
        let most = EATEN * (0.4 + 0.6 * log.charred);
        if outside > 0.5 * self.pitch || outside < -most - 0.5 * self.pitch {
            return 0.0;
        }
        let (u, v) = ((along + log.start) / 0.016, across / 0.016);
        let lane = 37.0 * log.grain as f32;
        most * (0.5 + 0.5 * self.bark.at(f64::from(u + lane), f64::from(v) + 500.0))
    }

    /// The grain `u` meters along the log keyed by `grain` and `v` around it. The strips and
    /// plates are at least a few pixels wide, so that they show as such in a small window.
    fn grain(&self, grain: i64, u: f32, v: f32) -> Grain {
        let noise = self.bark;
        let at = |u: f32, v: f32| noise.at(f64::from(u), f64::from(v));
        let lane = 37.0 * grain as f32;
        let bend = at(u / BEND.0 + lane, v / BEND.1);
        let fiber = at(u / BEND.0 * 1.5 + lane, (v + 0.006 * bend) / FIBER);
        let wide = STRIP.max(3.0 * self.pitch);
        let (strip, low, high) = noise.pieces(v / wide + 0.8 * bend, grain << 20);
        let edge = strip + i64::from(high <= low);
        let deep = smooth(0.4 + 1.3 * at(u / RIFT + lane, 1.7 * edge as f32 + 100.0));
        // A check jogs from strip to strip.
        let long = CHECK.max(5.0 * self.pitch);
        let jog = 0.3 * noise.lattice(strip, grain);
        let key = at(u / 0.045 + lane, v / 0.02 + 400.0);
        let (_, from, to) = noise.pieces(
            u / long + jog + 0.6 * bend + 0.15 * fiber,
            (grain << 20) + 1,
        );
        Grain {
            rift: wide * if low < high { -low } else { high },
            check: long * if from < to { -from } else { to },
            deep,
            weak: at(u / 0.05 + lane, v / 0.03 + 300.0),
            key,
            fiber,
        }
    }

    /// The cut end of a log that points at the viewer: charred end grain with faint
    /// growth rings, checks that split it from near the pith out to the bark, and a
    /// rim of bark that glows where the fire is near. `dx` and `dy` lead from the
    /// middle of the end to the point, and `edge` is how far the end reaches that way.
    fn end_grain(&self, n: usize, edge: f32, at: &Column, y: f32, [dx, dy]: [f32; 2]) -> Surface {
        let log = &self.logs[n];
        let r = log.radius;
        let out = (dx.hypot(dy) / edge).min(1.0);
        let lane = log.grain;
        let noise = self.bark;
        let draw = |k: i64| noise.lattice(lane, 9000 + k);
        // The pith lies off the middle, and the rings and the checks run around it.
        let (px, py) = (dx - 0.3 * r * draw(0), dy - 0.3 * r * draw(1));
        let from_pith = px.hypot(py);
        let wobble = noise.at(
            f64::from(px / 0.018) + 7.0 * lane as f64,
            f64::from(py / 0.018),
        );
        let ring = (2.0 * ((from_pith / RING + 0.5 * wobble).rem_euclid(1.0) - 0.5)).abs();
        let ring = 0.5 + (ring - 0.5) * smooth(RING / self.pitch - 1.5);
        let angle = py.atan2(px);
        let mut check: f32 = 0.0;
        for k in 0..CHECKS {
            let turn = std::f32::consts::TAU * (k as f32 + 0.8 * draw(10 + k)) / CHECKS as f32;
            let off = (angle - turn + 0.25 * wobble).sin() * from_pith;
            if (angle - turn).cos() < 0.0 {
                continue;
            }
            // Some split the end from the pith out, others from the bark in.
            let inner = 0.45 * r * (1.0 + draw(20 + k));
            let width = CRACK * (0.4 + 1.3 * from_pith / r);
            let soft = 1.4 * self.pitch.max(width);
            let open = (1.0 - off.abs() / soft).max(0.0) * (2.0 * width / soft).min(1.0);
            check = check.max(open * smooth((from_pith - inner) / (0.3 * r)));
        }
        let bark = smooth((out - 0.8) / 0.12);
        let hot = self.exposure(at, y, n);
        let key = self.bark.lattice(lane, 9100);
        let char = smooth(2.2 * log.charred + 0.8 * hot + 0.25 * wobble - 0.8);
        let hot = hot.max(HEART * smooth(2.0 * log.burnt - 0.7)) * char;
        let tone = (0.8 + (0.4 - 0.25 * char) * (ring - 0.5) + 0.2 * wobble) * (1.0 - 0.75 * check);
        let dome = 0.1 / r;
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
            ember_light: Self::ember_light(at, y, dome * dy / len),
            gas: 1.0,
        }
    }
}

/// The least range that holds two of them.
fn both(a: Range<usize>, b: Range<usize>) -> Range<usize> {
    if a.is_empty() {
        b
    } else if b.is_empty() {
        a
    } else {
        a.start.min(b.start)..a.end.max(b.end)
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
    use crate::fire::sparks::Sparks;
    use crate::fire::{Fire, grid_for};
    use crate::frame::{Frame, Glyphs};

    const VIEW: f32 = 0.8;

    fn ends(log: &Log) -> [[f32; 2]; 2] {
        let b = [
            log.a[0] + log.length * log.axis[0],
            log.a[1] + log.length * log.axis[1],
        ];
        [log.a, b]
    }

    /// A log that leans on others touches them in the picture, however worn they all are: with
    /// flame in all the air around, no pixel of it shows between the raised part of the log and
    /// what lies under it.
    #[test]
    fn no_flame_shows_between_a_log_and_what_holds_it_up() {
        // How many logs lean, and how many hang over flame.
        let look = |cells: (usize, usize), glyphs: Glyphs, fires: &[(u64, f64)]| {
            let mut fire = Fire::new(1);
            let mut frame = Frame::new(0, 0);
            frame.resize(cells.0, cells.1, glyphs);
            fire.render(&mut frame);
            let (w, h) = (frame.width(), frame.height());
            let fine = glyphs == Glyphs::Sextant;
            let (mut lean, mut hang) = (0, 0);
            for &(key, clock) in fires {
                let scene = Scene::new(key, (w, h, frame.aspect()), VIEW, 1.0, clock);
                let sim = &mut fire.sim;
                sim.set_solid(&scene.ground((sim.nx, sim.ny, sim.h), clock).0);
                for k in 0..sim.air.len() {
                    let air = sim.air[k] > 0.0;
                    sim.heat[k] = if air { 1000.0 } else { 0.0 };
                    sim.soot[k] = if air { 0.05 } else { 0.0 };
                }
                // Only the hearth's share of gas: the light of the wood itself would hide it.
                let hearth = scene.surfaces().pixels().map(|s| Surface {
                    gas: s.gas,
                    ..Surface::default()
                });
                let hearth = Surfaces::from_pixels(w, &hearth.collect::<Vec<_>>());
                let (embers, sparks) = (vec![0.0; w], Sparks::new(1));
                (fire.renderer).render(sim, &hearth, &embers, &sparks, &mut frame, fine);
                let bright = |i: usize, j: usize| frame.row(j)[i].map(f32::from)[1];
                let open = (0..w).map(|i| bright(i, h / 2)).fold(0.0, f32::max);
                let flame = |i: usize, j: usize| bright(i, j) > 0.5 * open;
                let whole = |log: &&Log| log.torn == [0.0; 2] && !log.end_on && !log.carried;
                for log in scene.logs.iter().filter(whole) {
                    let [a, b] = ends(log);
                    let (foot, high) = if a[1] < b[1] { (a, b) } else { (b, a) };
                    let seen = high[0].abs() < scene.half_width() - 0.1;
                    if log.depth == Depth::Back || high[1] - foot[1] < 0.03 || !seen {
                        continue;
                    }
                    let from = if log.depth == Depth::Front { 0.6 } else { 0.35 };
                    let gaps = (0..w).filter_map(|i| {
                        let x = (i as f32 + 0.5) * scene.across - scene.half_width();
                        if !(from..1.0).contains(&((x - foot[0]) / (high[0] - foot[0]))) {
                            return None;
                        }
                        let wood = |j: &usize| {
                            let y = VIEW - (*j as f32 + 0.5) * scene.pitch;
                            let (along, across, outside) = log.local([x, y]);
                            outside + scene.eaten(log, along, across, outside) < 0.0
                        };
                        let under = (0..h).rev().find(|j| wood(j) && !flame(i, *j))? + 1;
                        Some((under..h).take_while(|&j| flame(i, j)).count())
                    });
                    lean += 1;
                    hang += usize::from(gaps.min().is_some_and(|gap| gap > 0));
                }
            }
            (lean, hang)
        };
        // Two fires in which logs hung clear of the one below.
        let hung = [(55, 10.0), (57, 1568.2)].map(|(seed, at)| (Fire::new(seed).hearth, at));
        let many = |key| [0.0, 1200.0, 2400.0].map(|clock| (key, clock));
        let many: Vec<_> = (1..=40).flat_map(many).collect();
        let (mut all, mut lit) = (0, 0);
        for glyphs in Glyphs::ALL {
            for cells in [(430, 90), (320, 78)] {
                let (lean, hang) = look(cells, glyphs, &hung);
                assert!(
                    lean >= 6 && hang == 0,
                    "{glyphs:?} at {cells:?}: {hang} of {lean} hang"
                );
            }
            for cells in [(120, 40), (80, 24)] {
                let (lean, hang) = look(cells, glyphs, &many);
                (all, lit) = (all + lean, lit + hang);
            }
        }
        assert!(all > 800 && 200 * lit <= all, "{lit} of {all} hang");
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
                    scene.log_exposure(&scene.column(s.x), s.y) > (-LAYER.max(1.5 * h) / GAP).exp()
                })
                .map(|s| s.gas * h * h)
                .sum();
            let total: f32 = sources.iter().map(|s| s.gas * h * h).sum();
            assert!(from_wood > 0.6 * total, "{ny} rows: {from_wood} of {total}");
        }
    }

    /// Passing over wood out of reach changes nothing: the wood and the bed fill the cells they
    /// cover, and the two faces nearest to any other cell feed it, as if every log were
    /// measured.
    #[test]
    fn the_two_nearest_faces_feed_a_cell() {
        // In the first a log is thicker near its end than its mean radius. In the second half a
        // broken twig sticks out past its end by more than its radius.
        let hearth = |seed| Fire::new(seed).hearth;
        let mut layouts = vec![
            (hearth(43), (120, 80, 1.0), 1.0),
            (hearth(7921), (4, 160, 1.0), 0.5),
        ];
        layouts.extend((1..=5).map(|key| (key, (160, 160, 1.0), 1.0)));
        for (key, shape, spread) in layouts {
            let (nx, ny) = grid_for(shape, shape.1);
            let h = VIEW / ny as f32;
            let scene = Scene::plan(key, shape, VIEW, spread);
            let (solid, sources) = scene.ground((nx, ny, h), 0.0);
            let mut fed = vec![[0.0; 2]; nx * ny];
            sources.iter().for_each(|s| fed[s.cell] = [s.gas, s.heat]);
            let (pile, layer) = (scene.fuel(0.0), layer(h));
            let top = pile.iter().map(|log| log.bounds()[3]).fold(0.0, f32::max);
            for cell in 0..nx * ny {
                let x = ((cell % nx) as f32 + 0.5 - 0.5 * nx as f32) * h;
                let y = ((cell / nx) as f32 + 0.5) * h;
                if y > top {
                    break;
                }
                let bed = (y - FLOOR - scene.bed_depth(x), scene.bed_edge(x), false);
                let mut faces = vec![(f32::INFINITY, 0.0, false); 2];
                faces.extend((bed.1 > 0.0 || bed.0 < 0.0).then_some(bed));
                for log in &pile {
                    let (apart, outside) = (Hull::new(log).apart([x, y]), log.local([x, y]).2);
                    assert!(
                        apart <= outside,
                        "{key} {shape:?}: {apart} of {outside} at {x}, {y}"
                    );
                    faces.push((outside + INSET.max(h), 1.0, true));
                }
                faces.sort_by(|a, b| a.0.total_cmp(&b.0));
                let ((first, warm, wood), (second, across, _)) = (faces[0], faces[1]);
                assert_eq!(solid[cell], first < 0.0, "{key} {shape:?} at {x}, {y}");
                let facing = across * (-second / GAP).exp();
                let gives = |gas: f32| (gas + GAP_GAS * facing).min(1.0);
                let (gas, hot) = if wood {
                    (gives(WOOD_GAS), WOOD_HEAT + (1.0 - WOOD_HEAT) * facing)
                } else {
                    (gives(BED_GAS), warm)
                };
                let under = pile.iter().any(|log| log.below(x, y));
                let near =
                    |far: f32| f32::from(u8::from(first >= 0.0)) * (1.0 - first / far).max(0.0);
                let gas = if under {
                    0.0
                } else {
                    near(layer) * LAYER / layer * warm * gas
                };
                let heat = near(EMBER_REACH.max(1.5 * h)) * hot.min(1.0);
                let is = fed[cell];
                assert!(
                    (is[0] - gas).abs() < 1e-5 && (is[1] - heat).abs() < 1e-5,
                    "{key} {shape:?} at {x}, {y}: {is:?} is not {gas}, {heat}"
                );
            }
        }
    }

    /// Gas and heat come only from the air beside the wood and the embers.
    #[test]
    fn no_empty_air_feeds_the_fire() {
        let (nx, ny, h) = (240, 160, VIEW / 160.0);
        // Piles in which a cut end that hardly shows once fed the air far above it.
        for (seed, clock) in [(4, 400.0), (48, 1500.0), (79, 900.0)] {
            let scene = Scene::plan(Fire::new(seed).hearth, (nx, ny, 1.0), VIEW, 0.6);
            let pile = scene.fuel(clock);
            let hot = |x: f32, y: f32| {
                y < scene.bed_top(x) || pile.iter().any(|log| log.local([x, y]).2 < 0.0)
            };
            for s in scene.ground((nx, ny, h), clock).1 {
                let near = (0..64).any(|n| {
                    let turn = std::f32::consts::TAU * (n % 16) as f32 / 16.0;
                    let out = 0.5 * LAYER * (1 + n / 16) as f32;
                    hot(s.x + out * turn.cos(), s.y + out * turn.sin())
                });
                assert!(near, "seed {seed}: {} of gas at {}, {}", s.gas, s.x, s.y);
            }
        }
    }

    /// A hearth at 3 mm a pixel, and its longer logs at `depth`, seen from the side.
    fn wide(key: u64, depth: Depth) -> (Scene, Vec<usize>) {
        let scene = Scene::new(key, (640, 270, 1.0), VIEW, 1.0, 0.0);
        let logs = scene.logs.iter().enumerate();
        let seen = logs.filter(|(_, log)| log.depth == depth && !log.end_on && log.length > 0.3);
        let seen = seen.map(|(n, _)| n).collect();
        (scene, seen)
    }

    /// The surface of log `n`, away from its ends and its outline: rows around it, 3 mm
    /// apart on a log of `AROUND`, of points 3 mm apart along it.
    fn bark(scene: &Scene, n: usize) -> Vec<Vec<Surface>> {
        let log = &scene.logs[n];
        let up = [-log.axis[1], log.axis[0]];
        let point = |row: i32, column: i32| {
            let along = 0.1 + 0.003 * column as f32;
            let across = (0.003 * row as f32 / AROUND).sin() * log.girth_at(along);
            let [x, y] = [0, 1].map(|c| log.a[c] + along * log.axis[c] + across * up[c]);
            scene.wood(n, &scene.column(x), y, along, across)
        };
        let columns = ((log.length - 0.2) / 0.003) as i32;
        let row = |row| (0..columns).map(|column| point(row, column)).collect();
        (-14..=14).map(row).collect()
    }

    /// How much the bark changes from one point to the next along the grain, and around the log.
    fn roughness(bark: &[Vec<Surface>]) -> (f32, f32) {
        let apart = |a: &Surface, b: &Surface| (a.albedo[0] - b.albedo[0]).abs();
        let along = bark.iter().flat_map(|row| row.windows(2));
        let along: f32 = along.map(|two| apart(&two[0], &two[1])).sum();
        let around = bark
            .windows(2)
            .flat_map(|two| two[0].iter().zip(two[1].iter()));
        (along, around.map(|(a, b)| apart(a, b)).sum())
    }

    /// Char splits along the grain first, and checks open across it as the wood burns down.
    #[test]
    fn char_splits_along_the_grain_before_it_checks_across() {
        let (mut young, mut old) = ([0.0; 2], [0.0; 2]);
        for key in 1..=8 {
            let (mut scene, logs) = wide(key, Depth::Back);
            for n in logs {
                scene.logs[n].charred = 1.0;
                for (burnt, sum) in [(0.0, &mut young), (1.0, &mut old)] {
                    scene.logs[n].burnt = burnt;
                    let (along, around) = roughness(&bark(&scene, n));
                    *sum = [sum[0] + along, sum[1] + around];
                }
            }
        }
        assert!(young[1] > 3.0 * young[0], "{young:?} along and around");
        assert!(
            old[0] > 2.0 * young[0],
            "{old:?} once burnt, {young:?} before"
        );
        assert!(old[1] > 1.2 * old[0], "{old:?} along and around");
    }

    /// The cracks keep their place in the wood while a log burns thinner.
    #[test]
    fn cracks_stay_put_as_a_log_thins() {
        for key in 1..=8 {
            let (mut scene, logs) = wide(key, Depth::Back);
            for n in logs {
                scene.logs[n].charred = 1.0;
                scene.logs[n].burnt = 0.5;
                let mut tones = [1.0, 0.7].map(|share| {
                    scene.logs[n].radius *= share;
                    let bark = bark(&scene, n);
                    bark.iter().flatten().map(|s| s.albedo[0]).collect()
                });
                for tones in &mut tones {
                    let tones: &mut Vec<f32> = tones;
                    let mean = tones.iter().sum::<f32>() / tones.len() as f32;
                    tones.iter_mut().for_each(|tone| *tone -= mean);
                }
                let dot = |a: &[f32], b: &[f32]| a.iter().zip(b).map(|(a, b)| a * b).sum::<f32>();
                let [thick, thin] = &tones;
                let alike = dot(thick, thin) / (dot(thick, thick) * dot(thin, thin)).sqrt();
                assert!(alike > 0.95, "seed {key}, log {n}: {alike}");
            }
        }
    }

    /// Until they burn through, the logs before the flames glow in places on their upper side,
    /// away from the embers, and stay dark for the most part.
    #[test]
    fn embers_break_up_the_dark_logs_in_front() {
        for burnt in [0.0, 0.3, 0.6] {
            let (mut lit, mut all) = (0, 0);
            for key in 1..=12 {
                let (mut scene, logs) = wide(key, Depth::Front);
                for n in logs {
                    scene.logs[n].charred = 1.0;
                    scene.logs[n].burnt = burnt;
                    for s in bark(&scene, n)
                        .iter()
                        .flatten()
                        .filter(|s| s.normal[1] > 0.1)
                    {
                        lit += usize::from(s.glow > 0.2 && s.heat > -0.35 * CHAR_COOL);
                        all += 1;
                    }
                }
            }
            let share = lit as f32 / all as f32;
            assert!((0.02..0.3).contains(&share), "burnt {burnt}: {share} lit");
        }
    }

    /// The fire eats into the outline of charred wood here and there: a little way in from its
    /// upper edge a log is gone in some places and still there in others.
    #[test]
    fn fire_eats_into_the_outline_of_charred_wood() {
        let (mut gone, mut all, mut turns) = (0, 0, 0);
        for key in 1..=8 {
            let (mut scene, logs) = wide(key, Depth::Back);
            for n in logs {
                scene.logs[n].charred = 1.0;
                let log = scene.logs[n];
                let up = [-log.axis[1], log.axis[0]];
                let mut last = None;
                for step in 0..((log.length - 0.2) / 0.003) as usize {
                    let along = 0.1 + 0.003 * step as f32;
                    // From its middle to a third of what the fire eats at most in from its edge.
                    let mut across = 0.0;
                    let at = |across: f32| {
                        [0, 1].map(|c| log.a[c] + along * log.axis[c] + across * up[c])
                    };
                    while log.local(at(across)).2 < -EATEN / 3.0 {
                        across += 0.0005;
                    }
                    let [x, y] = at(across);
                    let mut column = scene.column(x);
                    let shown = scene.surface(&column, y);
                    column.near.retain(|near| near.n != n);
                    let hidden = shown == scene.surface(&column, y);
                    gone += usize::from(hidden);
                    turns += usize::from(last.is_some_and(|last| last != hidden));
                    last = Some(hidden);
                    all += 1;
                }
            }
        }
        let share = gone as f32 / all as f32;
        assert!((0.1..0.9).contains(&share), "{share} of the edge is gone");
        assert!(turns > all / 30, "{turns} turns over {all} points");
    }

    /// The cracks and the outline of a log run on through both halves when it snaps.
    #[test]
    fn a_log_that_snaps_keeps_its_cracks() {
        let mut seen = 0;
        for key in 1..=12 {
            let mut scene = Scene::new(key, (640, 270, 1.0), VIEW, 1.0, 0.0);
            let snaps = |beat: &Beat| {
                let after = scene.stack(beat.at + 0.001);
                let torn = |log: &Log| log.torn[0] > 0.99 && log.length > 0.12;
                beat.what == What::Snapped && after.iter().any(torn)
            };
            let first = scene.next_beat(0.0);
            let beat = std::iter::successors(Some(first), |b| Some(scene.next_beat(b.at)))
                .take(64)
                .find(snaps)
                .unwrap_or_else(|| panic!("seed {key}: nothing snaps"));
            let mut tones = |by: f64| {
                scene.logs = scene.stack(beat.at + by);
                let torn = |log: &Log| log.torn[0] > 0.99 && log.length > 0.12;
                let grain = scene.stack(beat.at + 0.001).into_iter().find(torn);
                let half = grain.expect("found");
                // The half away from the start of the log, or that part of the whole log.
                let n = (0..scene.logs.len())
                    .rfind(|&n| {
                        let log = &scene.logs[n];
                        log.grain == half.grain && (log.start > 0.0 || log.torn == [0.0; 2])
                    })
                    .expect("the log is there");
                let log = scene.logs[n];
                let from = half.start - log.start;
                let tones: Vec<f32> = (0..400)
                    .map(|k| {
                        let along = from + 0.05 + (half.length - 0.09) * (k % 20) as f32 / 20.0;
                        let across = (0.08 * (k / 20) as f32 - 0.8) * log.girth_at(along);
                        let at = scene.column(log.a[0] + along * log.axis[0]);
                        scene.wood(n, &at, 0.0, along, across).albedo[0]
                    })
                    .collect();
                let mean = tones.iter().sum::<f32>() / tones.len() as f32;
                tones.into_iter().map(|t| t - mean).collect::<Vec<_>>()
            };
            let (whole, broken) = (tones(-0.001), tones(0.001));
            let dot = |a: &[f32], b: &[f32]| a.iter().zip(b).map(|(a, b)| a * b).sum::<f32>();
            let size = (dot(&whole, &whole) * dot(&broken, &broken)).sqrt();
            let alike = dot(&whole, &broken) / size;
            assert!(alike > 0.95, "seed {key}: {alike}");
            seen += 1;
        }
        assert_eq!(seen, 12);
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
                // The fire has eaten into the outline of a log.
                if within(Depth::Front, h + EATEN) {
                    assert!(with[p].gas < 0.01, "flame over a log in front at {x},{y}");
                    seen[1] += 1;
                } else if within(Depth::Back, h + EATEN) && !within(Depth::Front, -h) {
                    assert!(with[p].gas > 0.99, "no flame before a log at {x},{y}");
                    assert!(with[p] != without[p], "no log shows at {x},{y}");
                    seen[0] += 1;
                }
            }
        }
        assert!(seen.iter().all(|&n| n > 2000), "{seen:?} pixels of them");
    }

    /// Where logs cross, the one in front shows and nothing of those behind it. Over all of
    /// them the picture shows the wall as it does between them.
    #[test]
    fn a_log_in_front_hides_those_behind_it() {
        let mut crossed = 0;
        // In a small picture a log can share its top pixel with the wall above it.
        for (key, width, height) in (1..=4).map(|key| (key, 640, 270)).chain([(1, 40, 24)]) {
            let scene = Scene::new(key, (width, height, 1.0), VIEW, 1.0, 0.0);
            let picture: Vec<Surface> = scene.surfaces.pixels().collect();
            for column in 0..width {
                let x = (column as f32 + 0.5) * scene.across - scene.half_width();
                let at = scene.column(x);
                for row in 0..height {
                    let y = (height - row) as f32 * scene.pitch - 0.5 * scene.pitch;
                    let shown = picture[row * width + column];
                    assert!(shown == scene.surface(&at, y), "seed {key} at {x}, {y}");
                    // The bed hides the feet of the logs behind the fire.
                    if y < at.top + scene.pitch {
                        continue;
                    }
                    // The logs that reach the pixel, from the back, and how far out of each it
                    // lies. The fire has eaten into their outlines.
                    let reach = scene.logs.iter().map(|log| log.local([x, y]).2);
                    let mut reach = reach.enumerate().filter(|&(_, out)| out < scene.pitch);
                    let within = |&(_, out): &(usize, f32)| out < -EATEN - scene.pitch;
                    if let Some((front, _)) = reach.next_back().filter(within) {
                        let (along, across, _) = scene.logs[front].local([x, y]);
                        let wood = scene.wood(front, &at, y, along, across);
                        assert!(shown.albedo == wood.albedo, "seed {key} at {x}, {y}");
                        crossed += usize::from(reach.any(|log| within(&log)));
                    }
                }
            }
        }
        assert!(crossed > 2000, "logs cross in {crossed} pixels");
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

    /// Checks the picture against `whole`, the one its logs make when all of it is drawn at
    /// once. What waits for its turn shows the wood in its place all the same, but how warm it
    /// is may show late, so that is checked once it has had its turn.
    fn assert_as_drawn_at_once(scene: &Scene, whole: &mut Scene, when: &str) {
        let (width, height) = (scene.width, scene.height);
        whole.logs = scene.logs.clone();
        whole.draw(0..width, 0..height);
        let pixels = scene.surfaces.pixels().zip(whole.surfaces.pixels());
        for (p, (now, then)) in pixels.enumerate() {
            let tone = (now.albedo[1] - then.albedo[1]).abs();
            let gas = (now.gas - then.gas).abs();
            let heat = (now.heat - then.heat).abs();
            let (x, y) = (p % width, p / width);
            let waits = scene.waiting[x].contains(&y);
            let fits = if waits {
                tone < 0.1 && gas < 0.6
            } else {
                tone < 0.01 && gas < 0.01 && heat < 8.0
            };
            assert!(
                fits,
                "{when}, {x}, {y}, waits {waits}: off by {tone}, {gas}, {heat} K"
            );
        }
    }

    /// However the wood falls, burns away and is replaced, the picture holds nothing of where
    /// it lay before.
    #[test]
    fn wood_leaves_nothing_behind_in_the_picture() {
        let shape = (160, 80, 1.0);
        for key in 1..=4 {
            let mut scene = Scene::new(key, shape, VIEW, 1.0, 0.0);
            let mut whole = Scene::new(key, shape, VIEW, 1.0, 0.0);
            let mut beat = scene.next_beat(0.0);
            for n in 0..8 {
                let when = format!("seed {key}, event {n}");
                for step in 0..10 {
                    scene.burn_to(beat.at + 0.12 * f64::from(step));
                    assert_as_drawn_at_once(&scene, &mut whole, &when);
                }
                // By then all that waited has had its turn.
                scene.burn_to(scene.clock + WAIT);
                assert!(scene.waiting.iter().all(Range::is_empty), "{when}");
                assert_as_drawn_at_once(&scene, &mut whole, &when);
                beat = scene.next_beat(beat.at);
            }
        }
    }

    /// A log on its way to the hearth shows where it is in every picture, also in the first
    /// ones, when it has hardly moved since the last.
    #[test]
    fn a_log_on_its_way_shows_where_it_is() {
        let shape = (160, 80, 1.0);
        for key in 1..=4 {
            let mut scene = Scene::new(key, shape, VIEW, 1.0, 0.0);
            let mut whole = Scene::new(key, shape, VIEW, 1.0, 0.0);
            let mut beats = std::iter::successors(Some(scene.next_beat(0.0)), |beat| {
                Some(scene.next_beat(beat.at))
            });
            let brought = beats.find(|beat| beat.what == What::Brought).unwrap();
            let mut carried = 0;
            for n in 0..60 {
                scene.burn_to(brought.at + f64::from(n) / 60.0);
                if scene.logs.iter().any(|log| log.carried) {
                    carried += 1;
                    let when = format!("seed {key}, picture {n}");
                    assert_as_drawn_at_once(&scene, &mut whole, &when);
                }
            }
            assert!(carried > 20, "seed {key}: on its way in {carried} pictures");
        }
    }

    /// Wood that lies still is drawn again bit by bit, so a wide picture takes no longer now
    /// and then, and whatever waits gets its turn in time, also while a log falls.
    #[test]
    fn still_wood_is_drawn_again_bit_by_bit() {
        let mut pictures = 0;
        for (key, width, rate) in [(1, 480, 60), (2, 480, 20), (3, 860, 60)] {
            let mut scene = Scene::new(key, (width, 60, 1.0), VIEW, 1.0, 0.0);
            let share = (width as f64 / f64::from(rate) / WAIT).ceil() as usize + 1;
            let mut waited: f64 = 0.0;
            let mut beat = scene.next_beat(0.0);
            for _ in 0..4 {
                scene.burn_to(beat.at - 1.0);
                let mut since = vec![beat.at; width];
                for n in 0..4 * rate {
                    let clock = beat.at + f64::from(n) / f64::from(rate);
                    let was = scene.surfaces.clone();
                    let still = scene.rests(scene.clock) == scene.clock;
                    scene.burn_to(clock);
                    for (since, waits) in since.iter_mut().zip(&scene.waiting) {
                        if waits.is_empty() {
                            *since = clock;
                        }
                        waited = waited.max(clock - *since);
                    }
                    if !still || scene.rests(clock) != clock {
                        continue;
                    }
                    let mut changed = vec![false; width];
                    for (p, (was, now)) in was.pixels().zip(scene.surfaces.pixels()).enumerate() {
                        changed[p % width] |= was != now;
                    }
                    let changed = changed.into_iter().filter(|&c| c).count();
                    assert!(changed <= share, "seed {key} at {clock}: {changed} columns");
                    pictures += usize::from(changed > 0);
                }
                beat = scene.next_beat(beat.at + 4.0);
            }
            assert!(
                waited <= WAIT + 0.001,
                "seed {key}: a column waits {waited} s"
            );
        }
        assert!(pictures > 50, "{pictures} pictures draw still wood again");
    }

    /// A column gets its turn in time even if others change in every picture.
    #[test]
    fn no_column_waits_for_those_that_keep_changing() {
        const WIDTH: usize = 160;
        for column in [0, WIDTH / 2, WIDTH - 1] {
            let mut scene = Scene::new(1, (WIDTH, 80, 1.0), VIEW, 1.0, 0.0);
            scene.waiting[column] = 0..80;
            let mut pictures = 0;
            while !scene.waiting[column].is_empty() {
                assert!(f64::from(pictures) < 60.0 * WAIT, "column {column} waits");
                for other in (0..WIDTH).filter(|&other| other != column) {
                    scene.waiting[other] = 0..80;
                }
                pictures += 1;
                scene.burn_to(f64::from(pictures) / 60.0);
            }
        }
    }

    /// Burning the picture down bit by bit, and drawing only what changed, shows the same
    /// hearth as drawing all of it at once: through logs that snap and new ones that land.
    #[test]
    fn the_wood_burns_down_in_the_picture_as_it_lies() {
        let shape = (160, 80, 1.0);
        let look = |s: &Surface| s.glow + 4.0 * s.albedo[1] + s.gas;
        let apart = |a: &Scene, b: &Scene, off: &dyn Fn(&Surface, &Surface) -> bool| {
            let pixels = a.surfaces.pixels().zip(b.surfaces.pixels());
            pixels.filter(|(a, b)| off(a, b)).count() as f32 / (160.0 * 80.0)
        };
        let unlike = |a: &Surface, b: &Surface| (look(a) - look(b)).abs() > 0.15;
        let colder = |a: &Surface, b: &Surface| (a.heat - b.heat).abs() > 15.0;
        // A log is drawn again only once it has moved enough to show, so at any one moment a
        // crack may lie a little off, or char be a little too warm.
        let (mut late, mut cold) = (Vec::new(), Vec::new());
        for key in 3..=6 {
            let start = Scene::new(key, shape, VIEW, 1.0, 0.0);
            let mut scene = Scene::new(key, shape, VIEW, 1.0, 0.0);
            for n in 1..=2400 {
                let clock = f64::from(n);
                scene.burn_to(clock);
                if n % 200 == 0 {
                    let whole = Scene::new(key, shape, VIEW, 1.0, clock);
                    late.push(apart(&scene, &whole, &unlike));
                    cold.push(apart(&scene, &whole, &colder));
                }
            }
            let moved = apart(&start, &scene, &unlike);
            assert!(moved > 0.02, "seed {key}: {moved} changed in 40 minutes");
        }
        let mean = |of: &[f32]| of.iter().sum::<f32>() / of.len() as f32;
        let worst = late.iter().copied().fold(0.0, f32::max);
        assert!(mean(&late) < 0.0013, "{} is out of date", mean(&late));
        assert!(worst < 0.006, "{worst} is out of date at once");
        assert!(mean(&cold) < 0.013, "{} is too warm or cold", mean(&cold));
    }
}
