//! The hearth the fire burns in: the floor, a bed of embers, a few logs, and the
//! back wall. The layout is in meters, x from the middle of the frame and y up from
//! its bottom edge, so one layout serves both the picture and the simulation grid.
//! The frame is a window onto a hearth that goes on past its sides.
//!
//! The simulation sees the bed and the logs as walls, and the air at their hot faces
//! as where the fuel gas comes from. The picture sees each surface as the fire light
//! it reflects and the glow it gives off.

use super::noise::{Noise, Rng};

/// Height in the picture of the hearth floor in front of the bed, meters. The floor
/// is seen at a low angle: each meter of it toward the viewer takes this share of a
/// meter of the picture.
const FLOOR: f32 = 0.06;
const FORESHORTEN: f32 = 0.2;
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
const CHUNK: f32 = 0.03;
/// Logs lie along the bed this far apart, meters, and their radii range so.
const LOG_SLOT: f32 = 0.3;
const LOG_RADIUS: (f32, f32) = (0.038, 0.055);
/// Share of its radius by which a log sinks into the embers, and into the logs a top
/// log rests on, as seen from the front.
const SINK: f32 = 0.3;
const TOP_SINK: f32 = 0.1;
/// The flow sees each log thinner by this much, meters, or by one cell, whichever is
/// more. Logs that touch in the picture lie at different depths, and air and flame
/// pass between them.
const INSET: f32 = 0.005;
/// Charring wood cracks into irregular blocks: their size along the grain and around
/// the log, meters, and the width of a crack.
const BLOCK: (f32, f32) = (0.032, 0.022);
const CRACK: f32 = 0.0025;
/// A log is cut square, its edges burnt round over this share of its radius, and its
/// girth wanders by up to this share along its length.
const CORNER: f32 = 0.7;
const GIRTH: f32 = 0.12;
/// Share of the leaning logs that lie pointing at the viewer instead, their cut end
/// facing out of the fire, and the spacing of the growth rings on that end, meters.
const END_ON: f32 = 0.35;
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
const BED_GAS: f32 = 0.05;
/// How far from the embers and the wood their heat reaches into the gas, meters, and
/// how strongly wood with no hot face across heats it, relative to the embers.
const EMBER_REACH: f32 = 0.025;
const WOOD_HEAT: f32 = 0.0;

/// Mean temperature of the glowing embers, kelvin, and how far it breathes with the
/// air drawn through the bed, over what distance and time.
const EMBER_TEMP: f32 = 1230.0;
const BREATH: f32 = 45.0;
const BREATH_SIZE: f64 = 0.3;
const BREATH_LIFE: f64 = 6.0;
/// The seams between pieces of charcoal run this much hotter than the embers, the
/// pieces differ by up to this much, an ash crust is this much cooler, and char far
/// from any hot face this much cooler, kelvin.
const VEIN_HEAT: f32 = 90.0;
const PIECE_HEAT: f32 = 45.0;
const ASH_COOL: f32 = 110.0;
const CHAR_COOL: f32 = 480.0;
/// Emissivity of glowing char and embers.
const EMISSIVITY: f32 = 0.8;

/// Reflectance of char, of the cut end of a log, of ash, hearth stone, sooted
/// firebrick, and mortar, linear sRGB, and the most ash that greys burnt-out char.
const CHAR: [f32; 3] = [0.05, 0.042, 0.036];
const END_GRAIN: [f32; 3] = [0.075, 0.055, 0.04];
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
const LOG_FAR_LIGHT: f32 = 0.4;

/// What one pixel of the hearth shows, before the flames.
#[derive(Clone, Copy, Default, PartialEq)]
pub(crate) struct Surface {
    /// Reflectance, linear sRGB.
    pub(crate) albedo: [f32; 3],
    /// Unit normal: x to the right, y up, z toward the viewer.
    pub(crate) normal: [f32; 3],
    /// Share of the fire's near and far light that reaches the surface, and the
    /// share that reaches it head-on where it faces the viewer. Flames stand in front
    /// of the wall, but mostly above and beside the wood.
    pub(crate) near: f32,
    pub(crate) far: f32,
    pub(crate) front: f32,
    /// Emissivity of the surface where it glows, and its temperature relative to the
    /// embers below it, kelvin.
    pub(crate) glow: f32,
    pub(crate) heat: f32,
    /// Share of the light of the embers in its column that reaches the surface.
    pub(crate) ember_light: f32,
    /// Share of the pixel in front of the bed and the wood, or within `INSET` of the
    /// wood's edge, where gas can burn: the flow's own solids, drawn as fine as the
    /// picture.
    pub(crate) gas: f32,
}

impl Surface {
    pub(crate) fn mix(self, other: Surface, t: f32) -> Surface {
        let lerp = |a: f32, b: f32| a + (b - a) * t;
        let lerp3 =
            |a: [f32; 3], b: [f32; 3]| [lerp(a[0], b[0]), lerp(a[1], b[1]), lerp(a[2], b[2])];
        Surface {
            albedo: lerp3(self.albedo, other.albedo),
            normal: lerp3(self.normal, other.normal),
            near: lerp(self.near, other.near),
            far: lerp(self.far, other.far),
            front: lerp(self.front, other.front),
            glow: lerp(self.glow, other.glow),
            heat: lerp(self.heat, other.heat),
            ember_light: lerp(self.ember_light, other.ember_light),
            gas: lerp(self.gas, other.gas),
        }
    }
}

/// A log seen from the front: a cylinder lying in the plane of the picture, from `a`
/// along `axis` for `length`, cut square at both ends, `radius` thick give or take its
/// `girth`. A log that points at the viewer shows only its cut end, a disc at `a`.
/// `grain` keys its cracks, so the log looks the same in every layout that holds it.
#[derive(Clone, Copy, PartialEq, Debug)]
struct Log {
    a: [f32; 2],
    axis: [f32; 2],
    length: f32,
    radius: f32,
    /// Radius at the ends and at the thirds of the length, as a share of `radius`.
    girth: [f32; 4],
    end_on: bool,
    grain: i64,
}

impl Log {
    fn new(a: [f32; 2], b: [f32; 2], radius: f32, grain: i64, rng: &mut Rng) -> Self {
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let length = (dx * dx + dy * dy).sqrt().max(1e-6);
        Self {
            a,
            axis: [dx / length, dy / length],
            length,
            radius,
            girth: std::array::from_fn(|_| 1.0 + rng.uniform(-GIRTH, GIRTH)),
            end_on: false,
            grain,
        }
    }

    /// A log that points at the viewer, its cut end centered at `a`.
    fn end_on(a: [f32; 2], radius: f32, grain: i64) -> Self {
        Self {
            a,
            axis: [1.0, 0.0],
            length: 1e-6,
            radius,
            girth: [1.0; 4],
            end_on: true,
            grain,
        }
    }

    /// Radius `along` the axis from `a`.
    fn girth_at(&self, along: f32) -> f32 {
        let t = 3.0 * (along / self.length).clamp(0.0, 1.0);
        let i = (t as usize).min(2);
        let f = smooth(t - i as f32);
        self.radius * (self.girth[i] + (self.girth[i + 1] - self.girth[i]) * f)
    }

    /// The point in the log's own frame: distance along the axis from `a`, distance
    /// across it (positive on the upper side), and distance outside the surface.
    fn local(&self, [x, y]: [f32; 2]) -> (f32, f32, f32) {
        let (dx, dy) = (x - self.a[0], y - self.a[1]);
        let along = dx * self.axis[0] + dy * self.axis[1];
        let across = dy * self.axis[0] - dx * self.axis[1];
        let r = self.girth_at(along);
        if self.end_on {
            return (along, across, (along * along + across * across).sqrt() - r);
        }
        // A box with rounded corners, in the frame of the log.
        let c = CORNER * r;
        let ex = (along - 0.5 * self.length).abs() - 0.5 * self.length + c;
        let ey = across.abs() - r + c;
        let outside = ex.max(0.0).hypot(ey.max(0.0)) + ex.max(ey).min(0.0) - c;
        (along, across, outside)
    }

    /// Whether `(x, y)` lies under the log: within its span, below its axis.
    fn below(&self, x: f32, y: f32) -> bool {
        if self.end_on {
            return (x - self.a[0]).abs() < self.radius && y < self.a[1];
        }
        let b = self.a[0] + self.axis[0] * self.length;
        if x < self.a[0].min(b) || x > self.a[0].max(b) {
            return false;
        }
        let t = (x - self.a[0]) / (self.axis[0] * self.length);
        y < self.a[1] + t * self.axis[1] * self.length
    }

    /// Height of the upper surface of a log lying in the picture at `x`, if the log
    /// spans `x`.
    fn top(&self, x: f32) -> Option<f32> {
        let b = self.a[0] + self.axis[0] * self.length;
        if x < self.a[0].min(b) || x > self.a[0].max(b) {
            return None;
        }
        let t = ((x - self.a[0]) / (self.axis[0] * self.length)).clamp(0.0, 1.0);
        let along = t * self.length;
        let center = self.a[1] + t * self.axis[1] * self.length;
        let r = self.girth_at(along);
        let c = CORNER * r;
        let into = (c - along.min(self.length - along)).max(0.0);
        Some(center + r - c + (c * c - into * into).sqrt())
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
    logs: Vec<Log>,
    lumps: Noise,
    pieces: Noise,
    blocks: Noise,
    bricks: Noise,
    breath: Noise,
    /// What each pixel shows, row 0 at the top.
    surfaces: Vec<Surface>,
}

impl Scene {
    /// The hearth for a frame of `width` by `height` pixels, each `aspect` as wide as it
    /// is tall, that shows `view_height` meters, with a bed as wide as `spread` asks. The
    /// same key, shape and spread give the same hearth.
    pub(crate) fn new(
        key: u64,
        (width, height, aspect): (usize, usize, f32),
        view_height: f32,
        spread: f32,
    ) -> Self {
        let mut rng = Rng::new(key);
        let pitch = view_height / height.max(1) as f32;
        let across = pitch * aspect;
        let bed_half = bed_half(width as f32 * across, spread);
        let mut scene = Self {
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
            breath: Noise::new(&mut rng),
            surfaces: Vec::new(),
        };
        scene.logs = scene.stack();
        let left = -0.5 * width as f32 * across;
        scene.surfaces = (0..width * height)
            .map(|k| {
                let x = left + ((k % width) as f32 + 0.5) * across;
                let y = (height - k / width) as f32 * pitch - 0.5 * pitch;
                scene.surface(x, y)
            })
            .collect();
        scene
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

    pub(crate) fn surfaces(&self) -> &[Surface] {
        &self.surfaces
    }

    /// Temperature of the embers below each column of the frame at time `t`, kelvin.
    /// They breathe with the air drawn through the bed, which follows how restless
    /// the room's air is.
    /// Embers past `reach` have gone cold.
    pub(crate) fn ember_temps(&self, t: f64, unrest: f32, reach: f32, out: &mut Vec<f32>) {
        let left = -self.half_width();
        let whole = self.breath.at(-17.0, t / (1.5 * BREATH_LIFE));
        out.clear();
        out.extend((0..self.width).map(|i| {
            let x = left + (i as f32 + 0.5) * self.across;
            let local = self.breath.at(f64::from(x) / BREATH_SIZE, t / BREATH_LIFE);
            EMBER_TEMP + BREATH * unrest * (0.6 * local + 0.4 * whole)
                - CHAR_COOL * (1.0 - burning(x, reach))
        }));
    }

    /// The hearth on a simulation grid of `nx` by `ny` cells of `h` meters, centered
    /// on the frame: which cells are solid, and the cells of air that wood and
    /// embers feed.
    pub(crate) fn ground(&self, nx: usize, ny: usize, h: f32) -> (Vec<bool>, Vec<Source>) {
        let layer = LAYER.max(1.5 * h);
        let reach = EMBER_REACH.max(1.5 * h);
        let inset = INSET.max(h);
        let mut solid = vec![false; nx * ny];
        let mut sources = Vec::new();
        for j in 0..ny {
            for i in 0..nx {
                let (x, y) = ((i as f32 + 0.5 - 0.5 * nx as f32) * h, (j as f32 + 0.5) * h);
                let above_bed = y - FLOOR - self.bed_depth(x);
                let logs = self.logs.iter().map(|log| log.local([x, y]).2 + inset);
                if above_bed < 0.0 || logs.clone().any(|d| d < 0.0) {
                    solid[j * nx + i] = true;
                    continue;
                }
                // The nearest hot face feeds the cell, the next nearest heats that face.
                // Each face is as distant as it is and as warm as it is: the bed cools
                // toward its ends, the wood is warm where the fire heats it.
                let bed = if self.bed_depth(x) > 0.0 {
                    (above_bed, self.bed_edge(x), false)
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
                let under = self.logs.iter().any(|log| log.below(x, y));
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

    /// Lays the logs on the bed: a row along it with gaps where the flames rise, a
    /// thin log pointing at the viewer in each gap beside the middle log, and a shorter
    /// log leaning from the outer end of each other log of the row, into the gap to the
    /// next one, or onto the bed past the end of the pile where it has room. A bed too
    /// short for a log holds one short piece of wood.
    /// No log leans on the middle one. The flow sees a log as a wall as deep as the
    /// fire, so two logs leaning there, their high ends together on the middle log,
    /// would lead the gas of both gaps up into one column over the middle, and that
    /// column would draw in every flame around it.
    /// The logs lie on a lattice centered on the middle of the hearth, each place of
    /// the lattice keys its own log, and the logs rest on the bed as deep as it is at
    /// its widest. So a wider bed adds logs at the ends and leaves the others as they
    /// are, and a fire that spreads or draws back keeps burning on the same wood.
    fn stack(&self) -> Vec<Log> {
        let rest = |x: f32, lift: f32, radius: f32| self.full_top(x) + (1.0 - SINK + lift) * radius;
        let half = (self.bed_half / LOG_SLOT - 0.47).floor();
        if half < 0.0 {
            let (mut rng, grain) = self.place(0, 3);
            let radius = LOG_RADIUS.0.min(0.4 * self.bed_half);
            let x1 = (0.6 * self.bed_half - radius) * rng.uniform(0.8, 1.0);
            let lift = rng.uniform(0.0, 0.3);
            let (a, b) = (
                [-x1, rest(-x1, 0.3 - lift, radius)],
                [x1, rest(x1, lift, radius)],
            );
            return vec![Log::new(a, b, radius, grain, &mut rng)];
        }
        let half = half as i64;
        let mut logs = Vec::new();
        for m in -half..=half {
            let (mut rng, grain) = self.place(m, 0);
            let radius = rng.uniform(LOG_RADIUS.0, LOG_RADIUS.1);
            let length = LOG_SLOT * rng.uniform(0.72, 0.84) - radius;
            let mid = (m as f32 + rng.uniform(-0.05, 0.05)) * LOG_SLOT;
            let (x0, x1) = (mid - 0.5 * length, mid + 0.5 * length);
            let (l0, l1) = (rng.uniform(0.0, 0.4), rng.uniform(0.0, 0.4));
            let (a, b) = ([x0, rest(x0, l0, radius)], [x1, rest(x1, l1, radius)]);
            logs.push(Log::new(a, b, radius, grain, &mut rng));
        }
        // A leaning log rests on whatever lies highest under each of its ends, of the
        // bed and the logs of the row as far out as `j` from the middle. A log laid
        // later farther out may touch it, at another depth, but never lifts it.
        let bottom = logs.clone();
        let support = |x: f32, j: i64| {
            bottom[(half - j) as usize..=(half + j) as usize]
                .iter()
                .filter_map(|log| log.top(x))
                .fold(self.full_top(x), f32::max)
        };
        // Now and then a log points at the viewer and rests on the bed in the gap.
        let lay = |(mut rng, grain): (Rng, i64), at: f32, j: i64| {
            let radius = rng.uniform(LOG_RADIUS.0, LOG_RADIUS.1);
            let length = LOG_SLOT * rng.uniform(0.49, 0.61) - radius;
            let mid = at + rng.uniform(-0.04, 0.04) * LOG_SLOT;
            let (x0, x1) = (mid - 0.5 * length, mid + 0.5 * length);
            let lift = (1.0 - TOP_SINK) * radius;
            let (a, b) = ([x0, support(x0, j) + lift], [x1, support(x1, j) + lift]);
            let log = Log::new(a, b, radius, grain, &mut rng);
            if rng.uniform(0.0, 1.0) < END_ON {
                Log::end_on([mid, rest(mid, 0.0, radius)], radius, grain)
            } else {
                log
            }
        };
        let room = |j: i64| (j as f32 + 0.74) * LOG_SLOT <= self.bed_half;
        for j in (0..=half).take_while(|&j| room(j)) {
            for side in [-1, 1] {
                let place = self.place(side * (j + 1), 2);
                logs.push(if j == 0 {
                    // Thin and in the middle of the gap, it leaves the gas a way up on
                    // either side.
                    let at = side as f32 * 0.5 * LOG_SLOT;
                    Log::end_on([at, rest(at, 0.0, LOG_RADIUS.0)], LOG_RADIUS.0, place.1)
                } else {
                    lay(place, side as f32 * (j as f32 + 0.4) * LOG_SLOT, j)
                });
            }
        }
        if half == 0 && !room(0) {
            let (mut rng, grain) = self.place(0, 1);
            let side = if rng.uniform(-1.0, 1.0) < 0.0 {
                -1.0
            } else {
                1.0
            };
            logs.push(lay((rng, grain), 0.22 * side * LOG_SLOT, 0));
        }
        logs
    }

    /// The random draws of the log at place `m` of row `row`, and the key of its grain.
    fn place(&self, m: i64, row: u64) -> (Rng, i64) {
        let rng = Rng::new(
            self.key
                ^ (m as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15)
                ^ row.wrapping_mul(0xD1B5_4A32_D192_ED03),
        );
        (rng, 4 * m + row as i64)
    }

    /// 0 past the ends of the bed, rising to 1 where it is full.
    fn bed_edge(&self, x: f32) -> f32 {
        smooth((self.bed_half - x.abs()) / self.bed_slope.max(1e-6))
    }

    fn bed_depth(&self, x: f32) -> f32 {
        self.bed_edge(x) * (self.full_top(x) - FLOOR)
    }

    /// Height of the bed's top where it is full, whatever its width.
    fn full_top(&self, x: f32) -> f32 {
        let lumps = 0.75 + 0.25 * self.lumps.at(f64::from(x / (1.5 * CHUNK)), 0.5);
        FLOOR + BED_DEPTH * lumps
    }

    fn bed_top(&self, x: f32) -> f32 {
        FLOOR + self.bed_depth(x)
    }

    /// How much of the pixel at `(x, y)` in front of the bed its spilled pieces cover.
    /// Each piece of the bed lies out to its own distance, so fewer lie farther out.
    fn spilled(&self, x: f32, y: f32) -> f32 {
        let out = (FLOOR - y) / (SPILL * self.bed_edge(x)).max(1e-6);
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
    /// logs other than `own`.
    fn exposure(&self, x: f32, y: f32, own: Option<usize>) -> f32 {
        let bed = if self.bed_depth(x) > 0.0 {
            (y - self.bed_top(x)).max(0.0)
        } else {
            f32::INFINITY
        };
        let nearest = self
            .logs
            .iter()
            .enumerate()
            .filter(|&(n, _)| Some(n) != own)
            .map(|(_, log)| log.local([x, y]).2.max(0.0))
            .fold(bed, f32::min);
        (-nearest / WARMTH).exp()
    }

    /// The pixel at `(x, y)`: the wall or the floor, then the bed, then the logs in
    /// front, each covering what is behind by how much of the pixel it fills.
    fn surface(&self, x: f32, y: f32) -> Surface {
        let mut s = if y < FLOOR {
            self.floor(x, y)
        } else {
            self.wall(x, y)
        };
        let fill = |d: f32| (d / self.pitch + 0.5).clamp(0.0, 1.0);
        let bed = fill(self.bed_top(x) - y) * fill(y - FLOOR).max(self.spilled(x, y));
        if bed > 0.0 && self.bed_depth(x) > 0.0 {
            s = s.mix(self.bed(x, y), bed);
        }
        let mut gas = fill(y - self.bed_top(x));
        for (n, log) in self.logs.iter().enumerate() {
            let (along, across, outside) = log.local([x, y]);
            let cover = fill(-outside);
            if cover > 0.0 {
                s = s.mix(self.wood(n, x, y, along, across), cover);
            }
            gas *= fill(outside + INSET);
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
        Surface {
            albedo,
            normal: [0.0, 0.0, 1.0],
            near: 0.0,
            far: WALL_LIGHT,
            front: 1.0,
            glow: 0.0,
            heat: 0.0,
            ember_light: 0.0,
            gas: 1.0,
        }
    }

    /// The top of the hearth stone in front of the bed. The fire's light reaches it as
    /// from a long line of flame `LIGHT_HEIGHT` up, so it fades with the distance d
    /// from the bed as h² / (h² + d²), down to the bottom edge of the frame. The front
    /// of the bed, `FRONT_HEIGHT` tall, lights it by the view factor of a long face.
    fn floor(&self, x: f32, y: f32) -> Surface {
        let slab = self.bricks.lattice((x / 0.3).floor() as i64, -7);
        let d = (FLOOR - y).max(0.0) / FORESHORTEN;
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
    fn bed(&self, x: f32, y: f32) -> Surface {
        let (near, next, key) = self.pieces.cells(x / CHUNK, (y - FLOOR) / (0.5 * CHUNK));
        let apart = 0.25 * (next - near) * CHUNK;
        let seam =
            (1.0 - apart / self.pitch.max(CRACK)).max(0.0) * (2.0 * CRACK / self.pitch).min(1.0);
        let near_logs = self.log_exposure(x, y);
        let open = 1.0 - smooth((y - FLOOR + SPILL) / (2.0 * SPILL));
        let crust = smooth(4.0 * (key + 0.1 - 0.7 * near_logs)).max(open) * (1.0 - seam);
        Surface {
            albedo: [0, 1, 2].map(|c| CHAR[c] + (ASH[c] - CHAR[c]) * crust),
            normal: [0.0, 0.6, 0.8],
            near: 1.0,
            far: 1.0,
            front: 0.5,
            glow: EMISSIVITY * (1.0 - 0.9 * crust),
            heat: VEIN_HEAT * seam + PIECE_HEAT * key
                - ASH_COOL * crust
                - CHAR_COOL * (1.0 - self.bed_edge(x))
                - 0.4 * CHAR_COOL * (1.0 - near_logs + open),
            ember_light: 0.0,
            gas: 1.0,
        }
    }

    /// How near the logs are to a point, 0 to 1, as `exposure` counts it.
    fn log_exposure(&self, x: f32, y: f32) -> f32 {
        let nearest = self
            .logs
            .iter()
            .map(|log| log.local([x, y]).2.max(0.0))
            .fold(f32::INFINITY, f32::min);
        (-nearest / WARMTH).exp()
    }

    /// Charred wood: near black and cracked into irregular blocks, grey with ash where
    /// it faces up and the fire has burnt it out, and glowing in the cracks and along
    /// the edges where hot faces are near. A log that points at the viewer shows its
    /// cut end.
    fn wood(&self, n: usize, x: f32, y: f32, along: f32, across: f32) -> Surface {
        let log = &self.logs[n];
        if log.end_on {
            return self.end_grain(n, x, y, along, across);
        }
        // Around the log the surface turns away from the viewer, and over the rounded
        // edge of a cut end it turns along the axis.
        let r = log.girth_at(along);
        let c = CORNER * r;
        let middle = along - 0.5 * log.length;
        let a = ((middle.abs() - 0.5 * log.length + c).max(0.0) / c).min(1.0) * middle.signum();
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
        let (near, next, key) = self.blocks.cells(along / BLOCK.0 + lane, around / BLOCK.1);
        let apart = 0.5 * (next - near) * BLOCK.1 * normal[2].max(0.3);
        // Some cracks run deep and glow, others stay shallow and dark.
        let deep = smooth(
            1.5 * self.blocks.at(
                f64::from(along / (2.0 * BLOCK.0) + lane),
                f64::from(around / (2.0 * BLOCK.1)) + 50.0,
            ) + 0.5,
        );
        let width = CRACK * (0.4 + 1.2 * deep);
        let crack =
            (1.0 - apart / self.pitch.max(width)).max(0.0) * (2.0 * width / self.pitch).min(1.0);

        // The underside glows block by block where it faces the embers, brightest at
        // the edges, and the cracks glow wherever hot faces are near.
        let hot = self.exposure(x, y, Some(n));
        let below = smooth(0.5 - 2.0 * normal[1]);
        let blocks = below * hot * (0.7 + 0.3 * key);
        let ash = ASHEN * smooth(2.0 * normal[1]) * smooth(2.0 * key + 0.4) * (1.0 - hot);
        let tone = (0.8 + 0.25 * key) * (1.0 - 0.6 * crack);
        Surface {
            albedo: [0, 1, 2].map(|i| tone * (CHAR[i] + (ASH[i] - CHAR[i]) * ash)),
            normal,
            near: 1.0,
            far: LOG_FAR_LIGHT,
            front: 0.2,
            glow: EMISSIVITY * (crack * deep).max(blocks).max(0.15 * hot),
            heat: PIECE_HEAT * key - CHAR_COOL * (1.0 - hot.sqrt()),
            ember_light: 0.0,
            gas: 1.0,
        }
    }

    /// The cut end of a log that points at the viewer: charred end grain with faint
    /// growth rings, checks that split it from near the pith out to the bark, and a
    /// rim of bark that glows where the fire is near. `dx` and `dy` lead from the
    /// middle of the end to the point.
    fn end_grain(&self, n: usize, x: f32, y: f32, dx: f32, dy: f32) -> Surface {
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
        let hot = self.exposure(x, y, Some(n));
        let key = self.blocks.lattice(lane, 9100);
        let tone = (0.85 + 0.25 * ring) * (1.0 - 0.6 * check);
        let dome = 0.25 / r;
        let len = (1.0 + dome * dome * (dx * dx + dy * dy)).sqrt();
        Surface {
            albedo: [0, 1, 2].map(|i| tone * (END_GRAIN[i] + (CHAR[i] - END_GRAIN[i]) * bark)),
            normal: [dome * dx / len, dome * dy / len, 1.0 / len],
            near: 1.0,
            far: LOG_FAR_LIGHT,
            front: 0.3,
            glow: EMISSIVITY
                * check
                    .max(bark * hot * (0.7 + 0.3 * key))
                    .max(0.15 * hot * hot),
            heat: PIECE_HEAT * key - CHAR_COOL * (1.0 - hot),
            ember_light: 0.0,
            gas: 1.0,
        }
    }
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
                let scene = Scene::new(5, (width, 80, 1.0), VIEW, spread);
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
            let narrow = Scene::new(5, (width, 80, 1.0), VIEW, 0.5);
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
            let full = Scene::new(5, (width, height, 1.0), VIEW, 1.0);
            for x in [-half - MARGIN, -half, half, half + MARGIN] {
                let (bed, fire) = (full.bed_edge(x), burning(x, full.reach(1.0)));
                assert!(bed > 0.999, "{width}x{height}: the bed thins at {x}");
                assert!(fire > 0.999, "{width}x{height}: the fire dies down at {x}");
            }
            let below = 1.0 - LAST_STEP;
            let step = Scene::new(5, (width, height, 1.0), VIEW, below);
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
            let mut last = Scene::new(key, (width, height, 1.0), VIEW, 0.0).logs;
            for tenths in 1..=10 {
                let logs = Scene::new(key, (width, height, 1.0), VIEW, tenths as f32 / 10.0).logs;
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
        let scene = Scene::new(3, (120, 80, 1.0), VIEW, 0.7);
        for ny in [32, 80, 160] {
            let h = VIEW / ny as f32;
            let nx = ny * 3 / 2;
            let (solid, sources) = scene.ground(nx, ny, h);
            assert!(sources.iter().all(|s| !solid[s.cell]));
            let log = scene.logs[0];
            let center = [log.a[0] + 0.5 * log.length * log.axis[0], log.a[1]];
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
                .filter(|s| scene.log_exposure(s.x, s.y) > (-LAYER.max(1.5 * h) / GAP).exp())
                .map(|s| s.gas * h * h)
                .sum();
            let total: f32 = sources.iter().map(|s| s.gas * h * h).sum();
            assert!(from_wood > 0.6 * total, "{ny} rows: {from_wood} of {total}");
        }
    }
}
