//! The wood on the bed: which logs lie where, and how they burn down. The layout is in
//! meters, x from the middle of the frame and y up from its bottom edge.
//!
//! Every place on the bed holds one log after another. A log is laid, chars, burns
//! thinner, snaps, and its pieces sink into the embers, and by then a new one is laid. The
//! wood keeps a clock of its own, which runs faster in a hotter fire, and the pile is a
//! function of the seed and that clock alone. So a new size or a wider bed finds the wood
//! as it was, and nothing about it needs to be carried over.

use super::noise::Rng;
use super::scene::smooth;

/// A place gets a new log after this long, seconds on the wood's clock.
const TURN: (f32, f32) = (2400.0, 3400.0);
/// A log that leans on another is laid this share of the turn after it.
const LATER: (f32, f32) = (0.1, 0.3);
/// Share of its turn after which a log of the row snaps, and a log leaning on it.
const SNAPS: [(f32, f32); 2] = [(0.7, 0.9), (0.6, 0.78)];
/// How thick a log is when it is laid and when it snaps, as a share of its usual radius,
/// and its pieces when the next log comes, as a share of that.
const FRESH: f32 = 1.12;
const SPENT: f32 = 0.7;
const SCRAP: f32 = 0.5;
/// The pieces sink to this many radii below where they would lie, out of sight.
const SUNK: f32 = 2.1;
/// A log snaps this far along it, and its halves drop to the bed over this long, seconds.
/// The ends draw this far apart, meters.
const SNAP_AT: (f32, f32) = (0.36, 0.64);
const FALL: f32 = 0.4;
const APART: f32 = 0.01;
/// Burnt down this far, the pieces fall apart until none is left.
const CRUMBLES: f32 = 0.93;
/// Bark burns to char within about this long, seconds.
const CHARRING: f32 = 180.0;
/// The torn ends of a log that snapped glow for about this long, seconds.
const TORN: f32 = 60.0;
/// A new log comes from in front of the hearth, over this long, seconds, and passes this
/// far over its place, meters.
pub(crate) const BRINGING: f32 = 1.0;
const OVER: f32 = 0.055;

/// Logs lie along the bed this far apart, meters, and their radii range so.
const LOG_SLOT: f32 = 0.3;
const LOG_RADIUS: (f32, f32) = (0.038, 0.055);
/// Radius and length of the thicker logs that lean on the row from behind and from in
/// front, meters.
const BACK_LOG: [(f32, f32); 2] = [(0.05, 0.066), (0.34, 0.5)];
const FRONT_LOG: [(f32, f32); 2] = [(0.046, 0.062), (0.24, 0.36)];
/// They reach at most this far along the bed from the log they lean on, meters.
const REACH: f32 = 0.4;
/// The foot of a log behind lies this much higher in the picture than the row, meters, as
/// the bed is seen from above, and that of a log in front this much lower, on the slope of
/// the bed. The other end lies at most this much over the foot.
const BEHIND: f32 = 0.02;
const BEFORE: f32 = 0.04;
const PROPPED: f32 = 0.15;
/// The cut end of a log in front turns this far to the viewer, see `Log::faces`.
const TURNED: (f32, f32) = (0.2, 0.7);
/// A log that leans on another is shorter, and thinner by this factor.
const SLIM: f32 = 0.85;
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
    /// How far its cut ends turn to the viewer, at `a` and at the other end: the width of
    /// the oval they show, as a share of its height.
    pub(crate) faces: [f32; 2],
    pub(crate) grain: i64,
    /// Distance along the log it was cut or broken from to `a`, meters, so the pieces keep
    /// its cracks.
    pub(crate) start: f32,
    /// How far its bark has charred, and how far it has burnt down, 0 to 1.
    pub(crate) charred: f32,
    pub(crate) burnt: f32,
    /// How hard the ends still glow where the log snapped, 0 to 1: at `a`, and at the
    /// other end.
    pub(crate) torn: [f32; 2],
    /// Whether it is on its way to the bed, in front of the fire.
    pub(crate) carried: bool,
    pub(crate) depth: Depth,
}

/// Where in the fire a log lies, from the back wall to the viewer.
#[derive(Clone, Copy, PartialEq, PartialOrd, Debug)]
pub(crate) enum Depth {
    /// Behind the flames, which light its face.
    Back,
    /// Among the flames. Only these logs are in the way of the gas.
    Middle,
    /// Before the flames, dark against them.
    Front,
}

impl Log {
    /// A log of char from `a` to `b`.
    fn new([a, b]: [[f32; 2]; 2], radius: f32, girth: [f32; 4], grain: i64) -> Self {
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let length = (dx * dx + dy * dy).sqrt().max(1e-6);
        Self {
            a,
            axis: [dx / length, dy / length],
            length,
            radius,
            girth,
            end_on: false,
            faces: [0.0; 2],
            grain,
            start: 0.0,
            charred: 1.0,
            burnt: 0.0,
            torn: [0.0; 2],
            carried: false,
            depth: Depth::Middle,
        }
    }

    /// The end of the log away from `a`.
    fn b(&self) -> [f32; 2] {
        [0, 1].map(|c| self.a[c] + self.length * self.axis[c])
    }

    /// Whether the log would look the same as `other` in a picture that shows no less
    /// than `fine` meters.
    pub(crate) fn looks_like(&self, other: &Log, fine: f32) -> bool {
        let near = |a: f32, b: f32, by: f32| (a - b).abs() <= by;
        let (b, d) = (self.b(), other.b());
        self.grain == other.grain
            && self.end_on == other.end_on
            && self.carried == other.carried
            && near(self.start, other.start, fine)
            && near(self.radius, other.radius, fine)
            && (0..2).all(|c| near(self.a[c], other.a[c], fine) && near(b[c], d[c], fine))
            && near(self.charred, other.charred, 0.02)
            && near(self.burnt, other.burnt, 0.02)
            && near(self.crumbled(), other.crumbled(), 0.05)
            && (0..2).all(|c| near(self.torn[c], other.torn[c], 0.04))
    }

    /// How far what is left of the log has fallen apart among the embers, 0 to 1.
    pub(crate) fn crumbled(&self) -> f32 {
        smooth((self.burnt - CRUMBLES) / (1.0 - CRUMBLES))
    }

    /// How far the surface of the log lies from that of `other`, the same log at another
    /// time, meters, at most.
    pub(crate) fn drift(&self, other: &Log) -> f32 {
        let far = |p: [f32; 2], q: [f32; 2]| (p[0] - q[0]).hypot(p[1] - q[1]);
        far(self.a, other.a).max(far(self.b(), other.b()))
            + (1.0 + GIRTH) * (self.radius - other.radius).abs()
    }

    /// The least box around the log: left, right, bottom and top.
    pub(crate) fn bounds(&self) -> [f32; 4] {
        let (b, r) = (self.b(), (1.0 + GIRTH) * self.radius);
        [
            self.a[0].min(b[0]) - r,
            self.a[0].max(b[0]) + r,
            self.a[1].min(b[1]) - r,
            self.a[1].max(b[1]) + r,
        ]
    }

    /// Puts the log `done` of the way along its path to where it lies, 0 to 1: up from below
    /// the picture, level over its place, and down.
    fn bring(&mut self, done: f32) {
        let (a, b) = (self.a, self.b());
        let (lift, put) = (smooth(done / 0.55), smooth((done - 0.6) / 0.4));
        let peak = a[1].max(b[1]) + OVER;
        let path = |y: f32| lerp(lerp(-2.0 * self.radius, peak, lift), y, put);
        let ends = [[a[0], path(a[1])], [b[0], path(b[1])]];
        if self.end_on {
            self.a = ends[0];
        } else {
            *self = Self {
                // It passes before the fire, and goes down where it belongs.
                depth: if put == 0.0 { Depth::Front } else { self.depth },
                faces: self.faces,
                ..Self::new(ends, self.radius, self.girth, self.grain)
            };
        }
        self.carried = true;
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
        // A box in the frame of the log, its corners round but where a cut end shows as an
        // oval.
        let c = CORNER * r;
        let mut ex = f32::NEG_INFINITY;
        for (face, end) in self.faces.into_iter().zip([along, self.length - along]) {
            if face == 0.0 {
                ex = ex.max(c - end);
            } else if end < face * r {
                let u = r - end / face;
                let from_middle = u.hypot(across);
                let slope = (u / face).hypot(across) / from_middle.max(1e-6);
                return (along, across, (from_middle - r) / slope.max(1.0));
            }
        }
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
    pub(crate) fn top(&self, x: f32) -> Option<f32> {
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

/// Where wood lies on the bed. The places are a lattice centered on the middle of the
/// hearth: a row of logs along the bed with gaps where the flames rise, a thin log pointing
/// at the viewer in each gap beside the middle log, and a shorter log leaning from the
/// outer end of each other log of the row, into the gap to the next one, or onto the bed
/// past the end of the pile where it has room. A bed too short for a log holds one short
/// piece of wood.
/// No log leans on the middle one. The flow sees a log as a wall as deep as the
/// fire, so two logs leaning there, their high ends together on the middle log,
/// would lead the gas of both gaps up into one column over the middle, and that
/// column would draw in every flame around it.
/// Thicker logs lean on the row outside the flow, by turns from behind the flames and from
/// in front of them, so the fire burns in the depth of a pile.
/// A wider bed adds places at the ends and leaves the others as they are, so a fire that
/// spreads or draws back keeps burning on the same wood.
#[derive(Clone, Copy)]
struct Place {
    kind: Kind,
    /// What the draws of its logs are keyed by.
    m: i64,
    row: u64,
    /// The number its turns are keyed by. A leaning log takes its turns after the log of
    /// the row it leans on.
    turns: i64,
    /// How far out it lies: only logs of the row up to here from the middle carry it.
    out: i64,
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    /// The one piece of wood of a short bed.
    Piece,
    Row,
    Thin,
    Leaning,
    Back,
    Front,
}

impl Kind {
    fn depth(self) -> Depth {
        match self {
            Kind::Back => Depth::Back,
            Kind::Front => Depth::Front,
            _ => Depth::Middle,
        }
    }
}

fn places(bed_half: f32) -> Vec<Place> {
    let place = |kind, m, row, turns, out| Place {
        kind,
        m,
        row,
        turns,
        out,
    };
    let half = (bed_half / LOG_SLOT - 0.47).floor() as i64;
    if half < 0 {
        return vec![place(Kind::Piece, 0, 3, 0, 0)];
    }
    let mut places: Vec<_> = (-half..=half)
        .map(|m| place(Kind::Row, m, 0, 2 * m, 0))
        .collect();
    let room = |j: i64| (j as f32 + 0.74) * LOG_SLOT <= bed_half;
    for j in (0..=half).take_while(|&j| room(j)) {
        for side in [-1, 1] {
            places.push(match j {
                0 => place(Kind::Thin, side, 2, side, 0),
                _ => place(Kind::Leaning, side * (j + 1), 2, 2 * side * j, j),
            });
        }
    }
    if half == 0 && !room(0) {
        places.push(place(Kind::Leaning, 0, 1, 0, 0));
    }
    for m in (-half..=half).filter(|m| m.abs() as f32 * LOG_SLOT + REACH <= bed_half) {
        let (kind, row) = [(Kind::Back, 4), (Kind::Front, 5)][m.rem_euclid(2) as usize];
        places.push(place(kind, m, row, 2 * m, m.abs()));
    }
    places
}

impl Place {
    /// Whether its logs rest on a log of the row, and are laid after it.
    fn leans(&self) -> bool {
        matches!(self.kind, Kind::Leaning | Kind::Back | Kind::Front)
    }

    /// The random draws of the `n`th log here.
    fn draws(&self, key: u64, n: i64) -> Rng {
        Rng::new(
            key ^ (self.m as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15)
                ^ self.row.wrapping_mul(0xD1B5_4A32_D192_ED03)
                ^ (n as u64).wrapping_mul(0xA24B_AED4_963E_E407),
        )
    }

    /// The turn of the `n`th log here. A fire is lit over wood at rest: what would be moving
    /// at 0 on the wood's clock has just come to lie by then.
    fn turn(&self, key: u64, n: i64) -> Turn {
        let moving = [0, 1].map(|n| self.drawn(key, n).rests(0.0));
        let early = moving.into_iter().flatten().fold(0.0, f64::max);
        let turn = self.drawn(key, n);
        Turn {
            n,
            laid: turn.laid - early,
            snaps: turn.snaps - early,
            gone: turn.gone - early,
        }
    }

    /// The same as the seed alone draws it.
    fn drawn(&self, key: u64, n: i64) -> Turn {
        // When the fire is lit the places are spread evenly over their turns, so the pile
        // holds fresh and burnt wood and never burns down as one: steps of the golden
        // ratio, from a point the seed draws.
        let mut rng = Rng::new(key.rotate_left(17));
        let first = f64::from(rng.uniform(0.0, 1.0)) + 0.618_034 * self.turns as f64;
        let mut rng = Rng::new(key.rotate_left(29) ^ (self.turns as u64).wrapping_mul(0x9FB2_1C65));
        let length = f64::from(rng.uniform(TURN.0, TURN.1));
        let leans = self.leans();
        let mut later = || f64::from(rng.uniform(LATER.0, LATER.1));
        // Two logs that lean on the same one each come in their own time.
        let later = match self.kind {
            Kind::Leaning => later(),
            Kind::Back | Kind::Front => (later(), later()).1,
            _ => 0.0,
        };
        let laid = |n: i64| length * (n as f64 + later - first.rem_euclid(1.0));
        let (soonest, latest) = SNAPS[usize::from(leans)];
        let mut rng = self.draws(key ^ 0x5EED, n);
        Turn {
            n,
            laid: laid(n),
            snaps: laid(n) + length * f64::from(rng.uniform(soonest, latest)),
            gone: laid(n + 1),
        }
    }

    /// The turn under way here at `clock`, if a log was laid yet, and the next one.
    fn turns_at(&self, key: u64, clock: f64) -> [Option<Turn>; 2] {
        let first = self.turn(key, 0);
        let n = ((clock - first.laid) / (first.gone - first.laid)).floor() as i64;
        [n, n + 1].map(|n| (n >= 0).then(|| self.turn(key, n)))
    }

    /// The `n`th log here as it was cut.
    fn cut(&self, key: u64, n: i64, bed_half: f32) -> Cut {
        let mut rng = self.draws(key, n);
        // The grain only keys noise. It stays small, where floats are fine enough for it.
        let grain = (6 * self.m + self.row as i64 + 61 * n) % 256;
        let mut radius = rng.uniform(LOG_RADIUS.0, LOG_RADIUS.1);
        let (mut mid, mut length, mut lift) = (0.0, 0.0, [0.0; 2]);
        let (mut faces, mut propped) = ([0.0; 2], None);
        match self.kind {
            Kind::Piece => {
                radius = LOG_RADIUS.0.min(0.4 * bed_half);
                length = 2.0 * (0.6 * bed_half - radius) * rng.uniform(0.8, 1.0);
                let up = rng.uniform(0.0, 0.3);
                lift = [0.3 - up, up];
            }
            Kind::Row => {
                length = LOG_SLOT * rng.uniform(0.72, 0.84) - radius;
                mid = (self.m as f32 + rng.uniform(-0.05, 0.05)) * LOG_SLOT;
                lift = [rng.uniform(0.0, 0.4), rng.uniform(0.0, 0.4)];
            }
            // Thin and in the middle of the gap, it leaves the gas a way up on either side.
            Kind::Thin => {
                radius = LOG_RADIUS.0;
                mid = 0.5 * self.m as f32 * LOG_SLOT;
            }
            Kind::Leaning => {
                radius *= SLIM;
                length = LOG_SLOT * rng.uniform(0.49, 0.61) - radius;
                let at = match self.out {
                    0 => 0.22 * rng.uniform(-1.0, 1.0).signum(),
                    out => self.m.signum() as f32 * (out as f32 + 0.4),
                };
                mid = (at + rng.uniform(-0.04, 0.04)) * LOG_SLOT;
            }
            Kind::Back | Kind::Front => {
                let back = self.kind == Kind::Back;
                let [thick, long] = if back { BACK_LOG } else { FRONT_LOG };
                radius = rng.uniform(thick.0, thick.1);
                length = rng.uniform(long.0, long.1);
                let high = usize::from(rng.uniform(0.0, 1.0) < 0.5);
                // How far the high end reaches past the middle of the log it rests on.
                let past = if back {
                    rng.uniform(0.3, 0.45) * length
                } else {
                    rng.uniform(-0.03, 0.08)
                };
                mid = self.m as f32 * LOG_SLOT - [-1.0, 1.0][high] * (0.5 * length - past);
                if !back {
                    faces[1 - high] = rng.uniform(TURNED.0, TURNED.1);
                }
                propped = Some(high);
            }
        }
        let girth = std::array::from_fn(|_| 1.0 + rng.uniform(-GIRTH, GIRTH));
        // Now and then a log that would lean points at the viewer and rests on the bed in
        // the gap.
        let turned = rng.uniform(0.0, 1.0) < END_ON;
        Cut {
            grain,
            radius,
            ends: [mid - 0.5 * length, mid + 0.5 * length],
            lift,
            girth,
            end_on: self.kind == Kind::Thin || self.kind == Kind::Leaning && turned,
            depth: self.kind.depth(),
            faces,
            propped,
            snaps_at: rng.uniform(SNAP_AT.0, SNAP_AT.1),
        }
    }
}

/// One log's time at its place, on the wood's clock: when it is laid, when it snaps, and
/// when the next one is laid.
#[derive(Clone, Copy)]
struct Turn {
    n: i64,
    laid: f64,
    snaps: f64,
    gone: f64,
}

impl Turn {
    /// When the log comes to rest, if it is on its way to the bed or falls at `clock`.
    fn rests(&self, clock: f64) -> Option<f64> {
        let coming = self.laid - f64::from(BRINGING)..self.laid;
        let falling = self.snaps..self.snaps + f64::from(FALL);
        let moves = [coming, falling].into_iter().find(|m| m.contains(&clock));
        moves.map(|m| m.end)
    }
}

/// A log before it burns.
struct Cut {
    grain: i64,
    radius: f32,
    /// Where its ends lie along the bed, and how far each lies above the bed, in radii.
    ends: [f32; 2],
    lift: [f32; 2],
    girth: [f32; 4],
    end_on: bool,
    faces: [f32; 2],
    /// Which end of a log behind or before the row lies up on it. The other is its foot.
    propped: Option<usize>,
    depth: Depth,
    /// How far along it snaps.
    snaps_at: f32,
}

/// The logs on a bed that reaches `bed_half` from the middle, and one on its way there, at
/// `clock` on the wood's own clock, the ones laid last in front. The same `key` lays the
/// same logs. `full_top` is the height of the bed where it is as deep as at its widest, so
/// the logs lie as high on any bed.
pub(crate) fn stack(
    key: u64,
    bed_half: f32,
    clock: f64,
    full_top: impl Fn(f32) -> f32,
) -> Vec<Log> {
    let places = places(bed_half);
    // The row first, as other logs lean on it.
    let mut logs: Vec<(f64, i64, Log)> = Vec::with_capacity(2 * places.len());
    for leaning in [false, true] {
        let row = if leaning { logs.clone() } else { Vec::new() };
        for place in places.iter().filter(|place| place.leans() == leaning) {
            for turn in place.turns_at(key, clock).into_iter().flatten() {
                if clock < turn.laid - f64::from(BRINGING) {
                    continue;
                }
                // A leaning log rests on the logs of the row that lay there before it. One
                // farther out may touch it, at another depth, but never lifts it.
                let carried_by = |x: f32| {
                    row.iter()
                        .filter(|(laid, m, log)| {
                            *laid < turn.laid && m.abs() <= place.out && !log.carried
                        })
                        .filter_map(|(.., log)| log.top(x))
                        .fold(full_top(x), f32::max)
                };
                let cut = place.cut(key, turn.n, bed_half);
                let lies = Lies {
                    leans: leaning,
                    top: &full_top,
                    support: &carried_by,
                };
                let burnt = cut.burnt(turn, clock, &lies);
                let m = if place.kind == Kind::Row {
                    place.m
                } else {
                    i64::MAX
                };
                logs.extend(burnt.into_iter().map(|log| (turn.laid, m, log)));
            }
        }
    }
    logs.sort_by(|a, b| {
        let depth = a.2.depth.partial_cmp(&b.2.depth).expect("ordered");
        depth.then(a.0.total_cmp(&b.0))
    });
    logs.into_iter().map(|(.., log)| log).collect()
}

/// What a log lies on: the bed, and for one that leans, whatever holds it up.
struct Lies<'a> {
    leans: bool,
    top: &'a dyn Fn(f32) -> f32,
    support: &'a dyn Fn(f32) -> f32,
}

impl Cut {
    /// The log at `clock`, whole or in two pieces.
    fn burnt(&self, turn: Turn, clock: f64, on: &Lies) -> Vec<Log> {
        let share = |from: f64, to: f64| ((clock - from) / (to - from)).clamp(0.0, 1.0) as f32;
        let whole = share(turn.laid, turn.snaps);
        let gone = share(turn.snaps, turn.gone);
        let since = (clock - turn.snaps).max(0.0) as f32;
        // The halves fall freely, so they start slowly and land hard.
        let fallen = (since / FALL).min(1.0).powi(2);
        let radius = self.radius * lerp(FRESH, SPENT, whole) * lerp(1.0, SCRAP, gone);
        // Most of the time the pieces lie in sight, and then sink away.
        let sink = lerp(SINK, SUNK, gone * gone);
        let behind = if self.depth == Depth::Back {
            BEHIND
        } else {
            0.0
        };
        let bed = |x: f32| (on.top)(x) + behind + (1.0 - sink) * radius;
        let over = |x: f32| (on.support)(x) + (1.0 - TOP_SINK) * radius;
        let lies = |end: usize| {
            let x = self.ends[end];
            let y = if let Some(high) = self.propped {
                // The foot of a log in front lies before the row, and so does the near part
                // of it.
                let front = self.depth == Depth::Front;
                let (low, from) = if front { (BEFORE, 0.6) } else { (0.0, 0.35) };
                let foot = self.ends[1 - high];
                let at_foot = bed(foot) - low;
                if end == high {
                    // It lies straight over whatever holds it up the most.
                    let up = (0..=8).map(|n| {
                        let t = lerp(from, 1.0, n as f32 / 8.0);
                        (over(lerp(foot, x, t)) - at_foot) / t
                    });
                    let up = at_foot + up.fold(0.0, f32::max).min(PROPPED);
                    lerp(up.max(bed(x)), bed(x), smooth(gone / 0.6))
                } else {
                    at_foot
                }
            } else if on.leans {
                lerp(over(x), bed(x), smooth(gone / 0.6))
            } else {
                bed(x) + self.lift[end] * radius * (1.0 - gone)
            };
            [x, y]
        };
        let looks = |log: Log| Log {
            charred: ((clock - turn.laid) as f32 / CHARRING).clamp(0.0, 1.0),
            burnt: 0.7 * whole + 0.3 * gone,
            depth: if log.carried { log.depth } else { self.depth },
            ..log
        };
        let mut log = if self.end_on {
            let x = 0.5 * (self.ends[0] + self.ends[1]);
            // Seen from its end, a log that breaks up drops and crumbles.
            let r = radius * (1.0 - 0.2 * fallen);
            let at = [x, bed(x) - 0.4 * r * fallen];
            Log {
                axis: [1.0, 0.0],
                end_on: true,
                ..Log::new([at, at], r, [1.0; 4], self.grain)
            }
        } else {
            Log {
                faces: self.faces,
                ..Log::new([lies(0), lies(1)], radius, self.girth, self.grain)
            }
        };
        if clock < turn.laid {
            log.bring(1.0 - (turn.laid - clock) as f32 / BRINGING);
        }
        if fallen == 0.0 || self.end_on {
            return vec![looks(log)];
        }
        let torn = (-since / TORN).exp();
        let at = self.snaps_at * log.length;
        let (a, b) = (log.a, log.b());
        let x = lerp(a[0], b[0], self.snaps_at);
        // The torn ends drop into the embers.
        let y = lerp(
            lerp(a[1], b[1], self.snaps_at),
            bed(x) - 0.5 * radius,
            fallen,
        );
        let gap = APART * fallen;
        let piece = |ends, from: f32, to: f32| {
            let girth =
                [0.0, 1.0, 2.0, 3.0].map(|k| log.girth_at(lerp(from, to, k / 3.0)) / radius);
            Log::new(ends, radius, girth, self.grain)
        };
        vec![
            looks(Log {
                torn: [0.0, torn],
                faces: [self.faces[0], 0.0],
                ..piece([a, [x - gap, y]], 0.0, at)
            }),
            looks(Log {
                start: at,
                torn: [torn, 0.0],
                faces: [0.0, self.faces[1]],
                ..piece([[x + gap, y], b], at, log.length)
            }),
        ]
    }
}

/// Something that happens to the wood.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Beat {
    /// When, on the wood's clock.
    pub(crate) at: f64,
    pub(crate) what: What,
    /// Where, meters from the middle, and how far it reaches to either side.
    pub(crate) x: f32,
    pub(crate) reach: f32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum What {
    /// A new log sets out for the bed. It lies there `BRINGING` later.
    Brought,
    Laid,
    Snapped,
}

/// When all wood that moves at `clock` on a bed that reaches `bed_half` from the middle has
/// come to rest: `clock` itself when none does.
pub(crate) fn rests(key: u64, bed_half: f32, clock: f64) -> f64 {
    places(bed_half)
        .iter()
        .flat_map(|place| place.turns_at(key, clock))
        .filter_map(|turn| turn?.rests(clock))
        .fold(clock, f64::max)
}

/// The first thing to happen after `clock` to the wood on a bed that reaches `bed_half`
/// from the middle.
pub(crate) fn next_beat(key: u64, bed_half: f32, clock: f64) -> Beat {
    places(bed_half)
        .iter()
        .flat_map(|place| {
            let turns = place.turns_at(key, clock).into_iter().flatten();
            turns.flat_map(|turn| {
                let cut = place.cut(key, turn.n, bed_half);
                let along = |t: f32| lerp(cut.ends[0], cut.ends[1], t);
                let reach = 0.5 * (cut.ends[1] - cut.ends[0]) + cut.radius;
                let beat = |at, what, x, reach| Beat { at, what, x, reach };
                [
                    beat(
                        turn.laid - f64::from(BRINGING),
                        What::Brought,
                        along(0.5),
                        reach,
                    ),
                    beat(turn.laid, What::Laid, along(0.5), reach),
                    beat(turn.snaps, What::Snapped, along(cut.snaps_at), cut.radius),
                ]
            })
        })
        .filter(|beat| beat.at > clock)
        .min_by(|a, b| a.at.total_cmp(&b.at))
        .expect("every place gets another log")
}

fn lerp(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}

#[cfg(test)]
mod tests {
    use super::*;

    const BED: f32 = 0.9;
    const TOP: f32 = 0.09;

    fn wood(key: u64, clock: f64) -> Vec<Log> {
        stack(key, BED, clock, |_| TOP)
    }

    /// Over an evening every place gets several logs. A log is never far from where it was
    /// a step before, comes from below the picture, and is gone only once it has sunk out
    /// of sight or has fallen apart.
    #[test]
    fn logs_come_burn_down_and_go_without_a_jump() {
        const STEP: f64 = 1.0 / 60.0;
        for key in 1..=4 {
            let mut beat = next_beat(key, BED, 0.0);
            let mut happened = [0usize; 3];
            while beat.at < 4.0 * 3600.0 {
                happened[beat.what as usize] += 1;
                let from = beat.at - 0.1;
                let mut last = wood(key, from);
                for n in 1..=90 {
                    let now = wood(key, from + STEP * f64::from(n));
                    let ends = |log: &Log| [log.a, log.b()];
                    let same = |a: &Log, b: &Log| a.grain == b.grain && a.start == b.start;
                    for log in &now {
                        let Some(was) = last.iter().find(|was| same(was, log)) else {
                            // One piece of a log that snaps goes on as the log.
                            let broke = last.iter().any(|was| was.grain == log.grain);
                            let hidden = log.a[1] + log.radius < 0.0;
                            assert!(broke || hidden, "{log:?} appeared in sight");
                            continue;
                        };
                        if was.torn == [0.0; 2] && log.torn != [0.0; 2] {
                            continue;
                        }
                        for (a, b) in ends(was).iter().zip(&ends(log)) {
                            let far = (a[0] - b[0]).hypot(a[1] - b[1]);
                            assert!(far < 0.025, "{log:?} jumped {far} m from {was:?}");
                        }
                    }
                    for was in &last {
                        let gone = !now.iter().any(|log| log.grain == was.grain);
                        let top = was.a[1].max(was.b()[1]) + was.radius;
                        let hidden = top < TOP + 0.003 || was.crumbled() > 0.99;
                        assert!(!gone || hidden, "{was:?} vanished in sight");
                    }
                    last = now;
                }
                beat = next_beat(key, BED, beat.at);
            }
            let [brought, laid, snapped] = happened;
            assert!(brought.abs_diff(laid) <= 1 && laid.abs_diff(snapped) <= 12);
            assert!(laid > 4 * places(BED).len(), "{laid} logs in four hours");
        }
    }

    /// The logs behind and before the flames never hang in the air: while one is whole, the
    /// half of it away from its foot touches a log of the row or the bed.
    #[test]
    fn a_log_that_leans_on_the_row_rests_on_it() {
        let (mut seen, mut up) = ([0, 0], [0, 0]);
        for (key, n) in (1..=60).flat_map(|key| (0..8).map(move |n| (key, n))) {
            let logs = wood(key, 900.0 * f64::from(n));
            let row = |x: f32| {
                let row = logs.iter().filter(|log| log.depth == Depth::Middle);
                row.filter_map(|log| log.top(x))
                    .fold(TOP + BEHIND, f32::max)
            };
            let whole = |log: &&Log| log.torn == [0.0; 2] && log.burnt < 0.4 && !log.carried;
            let leaning = logs.iter().filter(|log| log.depth != Depth::Middle);
            for log in leaning.filter(whole) {
                let [a, b] = [log.a, log.b()];
                let (foot, high) = if a[1] < b[1] { (a, b) } else { (b, a) };
                let gaps = (0..=20).map(|n| {
                    let t = lerp(0.3, 1.0, n as f32 / 20.0);
                    let [x, y] = [0, 1].map(|c| lerp(foot[c], high[c], t));
                    y - log.radius - row(x)
                });
                let gap = gaps.fold(f32::INFINITY, f32::min);
                assert!(gap < 0.005, "seed {key}: {log:?} hangs {gap} m up");
                let before = usize::from(log.depth == Depth::Front);
                seen[before] += 1;
                up[before] += usize::from(high[1] - foot[1] > 0.06);
            }
        }
        for n in 0..2 {
            assert!(
                up[n] > seen[n] / 2 && seen[n] > 150,
                "{up:?} of {seen:?} lean"
            );
        }
    }

    /// A fire is lit over wood at rest, on a bed of any width: nothing is on its way or
    /// falls, as nothing moves the wood for the first minute.
    #[test]
    fn the_first_wood_lies_still() {
        for key in 1..=3000 {
            for bed in [0.3, BED, 3.0] {
                // A log may well set out or snap right after.
                if next_beat(key, bed, 0.0).at < 0.001 {
                    continue;
                }
                let [now, soon] = [0.0, 0.001].map(|clock| stack(key, bed, clock, |_| TOP));
                assert_eq!(now.len(), soon.len(), "seed {key}");
                for (log, then) in now.iter().zip(&soon) {
                    let far = log.drift(then);
                    assert!(!log.carried && far < 1e-5, "seed {key}: {log:?} moves");
                }
            }
        }
    }

    /// The wood stirs every few minutes, not all at once and not after a long wait: in any
    /// quarter of an hour a log snaps or a new one is laid, and seldom two in a minute.
    #[test]
    fn the_wood_stirs_every_few_minutes() {
        for key in 1..=20 {
            let mut clock = 0.0;
            let mut waits = Vec::new();
            while clock < 6.0 * 3600.0 {
                let beat = next_beat(key, BED, clock);
                if beat.what != What::Laid {
                    waits.push(beat.at - waits.iter().sum::<f64>());
                }
                clock = beat.at;
            }
            let longest = waits.iter().copied().fold(0.0, f64::max);
            let mean = waits.iter().sum::<f64>() / waits.len() as f64;
            assert!(longest < 900.0, "seed {key}: nothing for {longest} s");
            assert!((60.0..240.0).contains(&mean), "seed {key}: every {mean} s");
        }
    }
}
