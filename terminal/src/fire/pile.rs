//! The wood on the bed: which logs lie where. The layout is in meters, x from the middle
//! of the frame and y up from its bottom edge.

use super::noise::Rng;
use super::scene::smooth;

/// Logs lie along the bed this far apart, meters, and their radii range so.
const LOG_SLOT: f32 = 0.3;
const LOG_RADIUS: (f32, f32) = (0.038, 0.055);
/// Share of its radius by which a log sinks into the embers, and into the logs a top
/// log rests on, as seen from the front.
const SINK: f32 = 0.3;
const TOP_SINK: f32 = 0.1;
/// A log is cut square, its edges burnt round over this share of its radius, and its
/// girth wanders by up to this share along its length.
pub(crate) const CORNER: f32 = 0.7;
const GIRTH: f32 = 0.12;
/// Share of the leaning logs that lie pointing at the viewer instead, their cut end
/// facing out of the fire.
const END_ON: f32 = 0.35;

/// A log seen from the front: a cylinder lying in the plane of the picture, from `a`
/// along `axis` for `length`, cut square at both ends, `radius` thick give or take its
/// `girth`. A log that points at the viewer shows only its cut end, a disc at `a`.
/// `grain` keys its cracks, so the log looks the same in every layout that holds it.
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) struct Log {
    pub(crate) a: [f32; 2],
    pub(crate) axis: [f32; 2],
    pub(crate) length: f32,
    pub(crate) radius: f32,
    /// Radius at the ends and at the thirds of the length, as a share of `radius`.
    pub(crate) girth: [f32; 4],
    pub(crate) end_on: bool,
    pub(crate) grain: i64,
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
    pub(crate) fn girth_at(&self, along: f32) -> f32 {
        let t = 3.0 * (along / self.length).clamp(0.0, 1.0);
        let i = (t as usize).min(2);
        let f = smooth(t - i as f32);
        self.radius * (self.girth[i] + (self.girth[i + 1] - self.girth[i]) * f)
    }

    /// The point in the log's own frame: distance along the axis from `a`, distance
    /// across it (positive on the upper side), and distance outside the surface.
    pub(crate) fn local(&self, [x, y]: [f32; 2]) -> (f32, f32, f32) {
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
    pub(crate) fn below(&self, x: f32, y: f32) -> bool {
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
pub(crate) fn stack(key: u64, bed_half: f32, full_top: impl Fn(f32) -> f32) -> Vec<Log> {
    let rest = |x: f32, lift: f32, radius: f32| full_top(x) + (1.0 - SINK + lift) * radius;
    let half = (bed_half / LOG_SLOT - 0.47).floor();
    if half < 0.0 {
        let (mut rng, grain) = place(key, 0, 3);
        let radius = LOG_RADIUS.0.min(0.4 * bed_half);
        let x1 = (0.6 * bed_half - radius) * rng.uniform(0.8, 1.0);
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
        let (mut rng, grain) = place(key, m, 0);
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
            .fold(full_top(x), f32::max)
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
    let room = |j: i64| (j as f32 + 0.74) * LOG_SLOT <= bed_half;
    for j in (0..=half).take_while(|&j| room(j)) {
        for side in [-1, 1] {
            let place = place(key, side * (j + 1), 2);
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
        let (mut rng, grain) = place(key, 0, 1);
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
fn place(key: u64, m: i64, row: u64) -> (Rng, i64) {
    let rng = Rng::new(
        key ^ (m as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15)
            ^ row.wrapping_mul(0xD1B5_4A32_D192_ED03),
    );
    (rng, 4 * m + row as i64)
}
