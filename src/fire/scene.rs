//! The hearth the fire burns in: the floor, a bed of embers, a few logs, and the
//! back wall. The layout is in meters, x from the middle of the frame and y up from
//! its bottom edge, so one layout serves both the picture and the simulation grid.
//!
//! The simulation sees the bed and the logs as walls, and the air at their hot faces
//! as where the fuel gas comes from. The picture sees each surface as the fire light
//! it reflects and the glow it gives off.

use super::noise::{Noise, Rng};

/// Height of the strip of hearth floor in front of the bed, meters.
const FLOOR: f32 = 0.035;
/// Width of the bed of embers at spread 0, meters, and the share of the frame's width
/// it covers at spread 1.
const COMPACT_BED: f32 = 0.45;
const WIDE_BED: f32 = 0.92;
/// Greatest depth of the bed, meters.
const BED_DEPTH: f32 = 0.035;
/// The bed thins out to nothing over this distance at each end, meters.
const BED_SLOPE: f32 = 0.1;
/// The fire dies down over this distance toward the edge of where it burns, meters.
const FIRE_EDGE: f32 = 0.08;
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
/// Charring wood cracks into blocks: their length along the grain and their width
/// around the log, meters, and the width of a crack.
const BLOCK: (f32, f32) = (0.05, 0.022);
const CRACK: f32 = 0.003;
/// Hot faces heat each other: a face is as hot as another hot face is near, within
/// about this distance, meters.
const GAP: f32 = 0.07;
/// Thickness of the layer of air into which hot wood and embers give off gas, meters.
const LAYER: f32 = 0.03;
/// Gas from a face of wood with another hot face right across, from one with nothing
/// across, and from embers with no log near, as a share of what a fully open vent
/// gives off. A narrow gap gives off as much as a vent can.
const GAP_GAS: f32 = 1.6;
const WOOD_GAS: f32 = 0.1;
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
/// The veins between pieces of charcoal run this much hotter than the embers, an ash
/// crust this much cooler, and char far from any hot face this much cooler, kelvin.
const VEIN_HEAT: f32 = 90.0;
const ASH_COOL: f32 = 110.0;
const CHAR_COOL: f32 = 480.0;
/// Emissivity of glowing char and embers.
const EMISSIVITY: f32 = 0.8;

/// Reflectance of char, ash, hearth stone, sooted firebrick, and mortar, linear sRGB.
const CHAR: [f32; 3] = [0.05, 0.042, 0.036];
const ASH: [f32; 3] = [0.12, 0.11, 0.1];
const STONE: [f32; 3] = [0.1, 0.085, 0.07];
const BRICK: [f32; 3] = [0.2, 0.11, 0.07];
const MORTAR: [f32; 3] = [0.14, 0.12, 0.1];
/// Firebrick with its joint, meters, and the joint's width.
const BRICK_SIZE: (f32, f32) = (0.23, 0.07);
const JOINT: f32 = 0.008;
/// Share of the fire's far light that reaches the back wall, well behind the flames.
const WALL_LIGHT: f32 = 0.3;
/// Share of the far light that reaches the logs. Most of it lands on the wall and floor.
const LOG_FAR_LIGHT: f32 = 0.4;

/// What one pixel of the hearth shows, before the flames.
#[derive(Clone, Copy, Default)]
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
}

impl Surface {
    fn mix(self, other: Surface, t: f32) -> Surface {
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
        }
    }
}

/// A log seen from the front: a cylinder lying in the plane of the picture, drawn as
/// the segment from `a` along `axis` for `length`, thickened by `radius`. `grain`
/// keys its cracks, so the log looks the same in every layout that holds it.
#[derive(Clone, Copy, PartialEq, Debug)]
struct Log {
    a: [f32; 2],
    axis: [f32; 2],
    length: f32,
    radius: f32,
    grain: i64,
}

impl Log {
    fn new(a: [f32; 2], b: [f32; 2], radius: f32, grain: i64) -> Self {
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let length = (dx * dx + dy * dy).sqrt().max(1e-6);
        Self {
            a,
            axis: [dx / length, dy / length],
            length,
            radius,
            grain,
        }
    }

    /// The point in the log's own frame: distance along the axis from `a`, distance
    /// across it (positive on the upper side), and distance outside the surface.
    fn local(&self, [x, y]: [f32; 2]) -> (f32, f32, f32) {
        let (dx, dy) = (x - self.a[0], y - self.a[1]);
        let along = dx * self.axis[0] + dy * self.axis[1];
        let across = dy * self.axis[0] - dx * self.axis[1];
        let beyond = along - along.clamp(0.0, self.length);
        let outside = (beyond * beyond + across * across).sqrt() - self.radius;
        (along, across, outside)
    }

    /// Whether `(x, y)` lies under the log: within its span, below its axis.
    fn below(&self, x: f32, y: f32) -> bool {
        let b = self.a[0] + self.axis[0] * self.length;
        if x < self.a[0].min(b) || x > self.a[0].max(b) {
            return false;
        }
        let t = (x - self.a[0]) / (self.axis[0] * self.length);
        y < self.a[1] + t * self.axis[1] * self.length
    }

    /// Height of the log's upper surface at `x`, if the log spans `x`.
    fn top(&self, x: f32) -> Option<f32> {
        let b = self.a[0] + self.axis[0] * self.length;
        let (x0, x1) = (self.a[0].min(b), self.a[0].max(b));
        let past = (x0 - x).max(x - x1);
        if past >= self.radius {
            return None;
        }
        let t = ((x - self.a[0]) / (self.axis[0] * self.length)).clamp(0.0, 1.0);
        let center = self.a[1] + t * self.axis[1] * self.length;
        let past = past.max(0.0);
        Some(center + (self.radius * self.radius - past * past).sqrt())
    }
}

/// A cell of air next to hot wood or embers.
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
    /// Meters per pixel.
    pitch: f32,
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
    /// The hearth for a frame of `width` by `height` pixels that shows `view_height`
    /// meters, with a bed as wide as `spread` asks. The same key, size and spread give
    /// the same hearth.
    pub(crate) fn new(
        key: u64,
        width: usize,
        height: usize,
        view_height: f32,
        spread: f32,
    ) -> Self {
        let mut rng = Rng::new(key);
        let pitch = view_height / height.max(1) as f32;
        let bed_half = bed_half(width as f32 * pitch, spread);
        let mut scene = Self {
            key,
            width,
            height,
            pitch,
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
        let left = -0.5 * width as f32 * pitch;
        scene.surfaces = (0..width * height)
            .map(|k| {
                let x = left + ((k % width) as f32 + 0.5) * pitch;
                let y = (height - k / width) as f32 * pitch - 0.5 * pitch;
                scene.surface(x, y)
            })
            .collect();
        scene
    }

    pub(crate) fn size(&self) -> (usize, usize) {
        (self.width, self.height)
    }

    pub(crate) fn spread(&self) -> f32 {
        self.spread
    }

    /// How far from the middle the fire burns when it has spread as far as `spread`,
    /// meters. The bed and the logs may reach farther, cold, while the fire grows
    /// into them or draws back from them.
    pub(crate) fn reach(&self, spread: f32) -> f32 {
        bed_half(self.width as f32 * self.pitch, spread)
    }

    pub(crate) fn surfaces(&self) -> &[Surface] {
        &self.surfaces
    }

    /// Temperature of the embers below each column of the frame at time `t`, kelvin.
    /// They breathe with the air drawn through the bed, which follows how restless
    /// the room's air is.
    /// Embers past `reach` have gone cold.
    pub(crate) fn ember_temps(&self, t: f64, unrest: f32, reach: f32, out: &mut Vec<f32>) {
        let left = -0.5 * self.width as f32 * self.pitch;
        let whole = self.breath.at(-17.0, t / (1.5 * BREATH_LIFE));
        out.clear();
        out.extend((0..self.width).map(|i| {
            let x = left + (i as f32 + 0.5) * self.pitch;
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
                let bed = if self.bed_depth(x) > 0.0 {
                    above_bed
                } else {
                    f32::INFINITY
                };
                let (mut first, mut second, mut wood) = (bed, f32::INFINITY, false);
                for d in logs {
                    if d < first {
                        (first, second, wood) = (d, first, true);
                    } else {
                        second = second.min(d);
                    }
                }
                // Gas from under a log leaves toward the front and back, out of the
                // picture. Here it could only run along the log and outline it.
                let under = self.logs.iter().any(|log| log.below(x, y));
                let base = if wood { WOOD_GAS } else { BED_GAS };
                let gas = f32::from(u8::from(!under))
                    * (1.0 - first / layer).max(0.0)
                    * (LAYER / layer)
                    * (base + GAP_GAS * (-second / GAP).exp()).min(1.0);
                // Glowing faces heat the gas beside them, so it lights as one layer.
                let hot = if wood {
                    (WOOD_HEAT + (1.0 - WOOD_HEAT) * (-second / GAP).exp()).min(1.0)
                } else {
                    self.bed_edge(x)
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

    /// Lays the logs on the bed: a row along it with gaps where the flames rise, and
    /// a shorter log leaning from the outer end of each log of the row, into the gap
    /// to the next one, or onto the bed past the end of the pile where it has room.
    /// A bed too short for a log holds one short piece of wood.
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
            return vec![Log::new(
                [-x1, rest(-x1, 0.3 - lift, radius)],
                [x1, rest(x1, lift, radius)],
                radius,
                grain,
            )];
        }
        let half = half as i64;
        let mut logs = Vec::new();
        for m in -half..=half {
            let (mut rng, grain) = self.place(m, 0);
            let radius = rng.uniform(LOG_RADIUS.0, LOG_RADIUS.1);
            let length = LOG_SLOT * rng.uniform(0.72, 0.84) - 2.0 * radius;
            let mid = (m as f32 + rng.uniform(-0.05, 0.05)) * LOG_SLOT;
            let (x0, x1) = (mid - 0.5 * length, mid + 0.5 * length);
            let (l0, l1) = (rng.uniform(0.0, 0.4), rng.uniform(0.0, 0.4));
            logs.push(Log::new(
                [x0, rest(x0, l0, radius)],
                [x1, rest(x1, l1, radius)],
                radius,
                grain,
            ));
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
        let mut lay = |(mut rng, grain): (Rng, i64), at: f32, j: i64| {
            let radius = rng.uniform(LOG_RADIUS.0, LOG_RADIUS.1);
            let length = LOG_SLOT * rng.uniform(0.49, 0.61) - 2.0 * radius;
            let mid = at + rng.uniform(-0.04, 0.04) * LOG_SLOT;
            let (x0, x1) = (mid - 0.5 * length, mid + 0.5 * length);
            let lift = (1.0 - TOP_SINK) * radius;
            logs.push(Log::new(
                [x0, support(x0, j) + lift],
                [x1, support(x1, j) + lift],
                radius,
                grain,
            ));
        };
        let room = |j: i64| (j as f32 + 0.74) * LOG_SLOT <= self.bed_half;
        for j in (0..=half).take_while(|&j| room(j)) {
            for side in [-1, 1] {
                lay(
                    self.place(side * (j + 1), 2),
                    side as f32 * (j as f32 + 0.4) * LOG_SLOT,
                    j,
                );
            }
        }
        if half == 0 && !room(0) {
            let (mut rng, grain) = self.place(0, 1);
            let side = if rng.uniform(-1.0, 1.0) < 0.0 {
                -1.0
            } else {
                1.0
            };
            lay((rng, grain), 0.22 * side * LOG_SLOT, 0);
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
        (-nearest / GAP).exp()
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
        let bed = fill(self.bed_top(x) - y) * fill(y - FLOOR);
        if bed > 0.0 && self.bed_depth(x) > 0.0 {
            s = s.mix(self.bed(x, y), bed);
        }
        for (n, log) in self.logs.iter().enumerate() {
            let (along, across, outside) = log.local([x, y]);
            let cover = fill(-outside);
            if cover > 0.0 {
                s = s.mix(self.wood(n, x, y, along, across), cover);
            }
        }
        s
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
        }
    }

    /// The top of the hearth stone, seen at a low angle: the light fades toward the
    /// front edge, farther from the fire.
    fn floor(&self, x: f32, y: f32) -> Surface {
        let slab = self.bricks.lattice((x / 0.3).floor() as i64, -7);
        let front = (y / FLOOR).clamp(0.0, 1.0);
        Surface {
            albedo: STONE.map(|c| c * (0.85 + 0.15 * slab)),
            normal: [0.0, 0.8, 0.6],
            near: front,
            far: 0.6 * front * front,
            front: 0.5,
            glow: 0.0,
            heat: 0.0,
        }
    }

    /// Charcoal under patches of ash, with hot veins along the cracks between them.
    /// The ash lies thicker away from the logs, where the embers burn down.
    fn bed(&self, x: f32, y: f32) -> Surface {
        let n = self
            .pieces
            .at(f64::from(x / CHUNK), f64::from((y - FLOOR) / CHUNK));
        let near_logs = self.log_exposure(x, y);
        let ash_line = 0.3 - 0.6 * near_logs;
        let crust = smooth(4.0 * (ash_line - n) + 0.5);
        // The veins follow a line of the noise through the open charcoal. The noise
        // changes by about one unit per chunk, so its distance is about this in meters.
        let off = (n - ash_line - 0.35).abs() * CHUNK;
        let vein = (1.0 - off / self.pitch.max(2.0 * CRACK)).max(0.0) * (1.0 - crust);
        Surface {
            albedo: [0, 1, 2].map(|c| CHAR[c] + (ASH[c] - CHAR[c]) * crust),
            normal: [0.0, 0.6, 0.8],
            near: 1.0,
            far: 1.0,
            front: 0.5,
            glow: EMISSIVITY * (1.0 - 0.9 * crust),
            heat: VEIN_HEAT * vein
                - ASH_COOL * crust
                - CHAR_COOL * (1.0 - self.bed_edge(x))
                - 0.4 * CHAR_COOL * (1.0 - near_logs),
        }
    }

    /// How near the logs are to a point, 0 to 1, as `exposure` counts it.
    fn log_exposure(&self, x: f32, y: f32) -> f32 {
        let nearest = self
            .logs
            .iter()
            .map(|log| log.local([x, y]).2.max(0.0))
            .fold(f32::INFINITY, f32::min);
        (-nearest / GAP).exp()
    }

    /// Charred wood: near black, cracked into blocks, glowing in the cracks and along
    /// the edges where hot faces are near.
    fn wood(&self, n: usize, x: f32, y: f32, along: f32, across: f32) -> Surface {
        let log = &self.logs[n];
        let r = log.radius;
        let beyond = along - along.clamp(0.0, log.length);
        let (a, b) = ((beyond / r).clamp(-1.0, 1.0), (across / r).clamp(-1.0, 1.0));
        let flat = (a * a + b * b).min(1.0);
        let up = [-log.axis[1], log.axis[0]];
        let normal = [
            a * log.axis[0] + b * up[0],
            a * log.axis[1] + b * up[1],
            (1.0 - flat).sqrt(),
        ];

        // The blocks on the unrolled surface: rings around the log, each cut across
        // the grain at uneven spacing, and split from the next ring here and there.
        // Around the log the surface turns away, so a crack there looks narrower by
        // the cosine of the turn.
        let around = b.asin() * r / BLOCK.1;
        let ring = around.floor();
        let lane = log.grain * 64 + ring as i64;
        let u = along / BLOCK.0 + 0.5 * self.blocks.lattice(lane, 0);
        let block = u.floor() as i64;
        let mut gap_along = f32::INFINITY;
        for c in block - 1..=block + 1 {
            if self.blocks.lattice(lane, 2 * c + 1) > -0.5 {
                let at = c as f32 + 0.5 + 0.4 * self.blocks.lattice(lane, 2 * c);
                gap_along = gap_along.min((u - at).abs() * BLOCK.0);
            }
        }
        let split = self.blocks.lattice(lane + 32, block) > 0.0;
        let gap_around = if split {
            (around - ring).min(1.0 + ring - around) * BLOCK.1 * normal[2]
        } else {
            f32::INFINITY
        };
        let crack = (1.0 - gap_along.min(gap_around) / self.pitch).max(0.0)
            * (2.5 * CRACK / self.pitch).min(1.0);

        // The edges glow where they face down, toward the embers.
        let hot = self.exposure(x, y, Some(n));
        let rim = smooth((flat - 0.75) / 0.25) * smooth(-2.0 * normal[1]) * hot;
        let tone = 0.85 + 0.15 * self.blocks.lattice(lane, block + 4099);
        Surface {
            albedo: CHAR.map(|c| c * tone),
            normal,
            near: 1.0,
            far: LOG_FAR_LIGHT,
            front: 0.2,
            glow: EMISSIVITY * crack.max(rim).max(0.15 * hot * hot),
            heat: -CHAR_COOL * (1.0 - hot),
        }
    }
}

/// Half the width of the bed at `spread`, in a frame `width` meters wide.
fn bed_half(width: f32, spread: f32) -> f32 {
    let wide = WIDE_BED * width;
    0.5 * (COMPACT_BED.min(wide) + (wide - COMPACT_BED).max(0.0) * spread.clamp(0.0, 1.0))
}

/// 1 where the fire burns at `x` with the fire reaching `reach` from the middle,
/// falling to 0 at the edge.
pub(crate) fn burning(x: f32, reach: f32) -> f32 {
    smooth((reach - x.abs()) / FIRE_EDGE)
}

/// 0 below 0, 1 above 1, smooth between.
fn smooth(x: f32) -> f32 {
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

    /// A wider window and a wider spread each hold a wider fire with more logs, and
    /// every log lies within the frame, on the hearth, below the middle of the window.
    #[test]
    fn logs_fit_the_frame() {
        for spread in [0.0, 0.7, 1.0] {
            let mut last = 0;
            for width in [4, 40, 80, 120, 240, 480, 960] {
                let scene = Scene::new(5, width, 80, VIEW, spread);
                let half = 0.5 * width as f32 * VIEW / 80.0;
                assert!(scene.logs.len() >= last, "{width}: {}", scene.logs.len());
                last = scene.logs.len();
                for log in &scene.logs {
                    for [x, y] in ends(log) {
                        assert!(x.abs() + log.radius < half, "{width}: {x}");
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
        for width in [20, 30] {
            let narrow = Scene::new(5, width, 80, VIEW, 1.0);
            assert_eq!(
                narrow.logs.len(),
                1,
                "a narrow pane burns one piece of wood"
            );
        }
    }

    /// A step of the spread either way keeps every log that both layouts hold where it
    /// was, with the same grain, and only adds or takes away logs at the ends.
    #[test]
    fn spreading_keeps_the_logs_in_place() {
        for (key, width, height) in [(1, 120, 80), (9, 320, 200), (9, 480, 200)] {
            let mut last = Scene::new(key, width, height, VIEW, 0.0).logs;
            for tenths in 1..=10 {
                let logs = Scene::new(key, width, height, VIEW, tenths as f32 / 10.0).logs;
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
        let scene = Scene::new(3, 120, 80, VIEW, 0.7);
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
