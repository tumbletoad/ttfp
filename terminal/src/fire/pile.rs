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
/// A new log comes up from below the picture, over this long, seconds, and passes this far
/// over its place, meters.
pub(crate) const BRINGING: f32 = 1.0;
const OVER: f32 = 0.055;

/// Logs lie along the bed this far apart, meters, and their radii range so, those of the
/// row by more.
const LOG_SLOT: f32 = 0.3;
const LOG_RADIUS: (f32, f32) = (0.038, 0.055);
const ROW_RADIUS: (f32, f32) = (0.034, 0.06);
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
/// Share of its radius by which a log sinks into the embers.
const SINK: f32 = 0.3;
/// The outline of a log that leans overlaps that of the log it lies on by this much, meters,
/// and by as much more as flames lap over either, so no light shows between what fire has
/// left of the two.
const OVERLAP: f32 = 0.01;
/// A log less than this high over the embers holds up less and less, meters.
const DOWN: f32 = 0.03;
/// The underside of a log that lies on the bed is at least this share of its radius down in
/// the embers, all along.
const DEEP: f32 = 0.1;
/// The edges of a cut end are round over this share of the radius, on a fresh log and on one
/// that has burnt down. The girth of a log wanders by up to this share along it, and its
/// middle lies up to this many radii over or under the line between its ends.
const CORNER: (f32, f32) = (0.3, 0.8);
const GIRTH: f32 = 0.14;
const BOW: (f32, f32) = (-0.3, 0.5);
/// A log is sawn off at a slant of this many radii. By the time it snaps its ends have
/// burnt back by up to this many, most along the edges, and where it snaps the wood tears by
/// up to this many.
const SLANT: (f32, f32) = (0.15, 0.45);
const WORN: f32 = 0.9;
const SPLINTER: f32 = 0.4;
/// Farther in than this many radii, no end shapes the surface of a log.
const FROM_END: f32 = 3.0;
/// More than rounding can put a distance off, meters, and again for each meter of it.
const ROUNDING: f32 = 1e-6;
/// A piece that points at the viewer is out of round by up to this share, as split wood is.
const SPLIT: f32 = 0.3;
/// Logs of the row lie turned toward the viewer or away, so that a cut end shows, see
/// `Log::faces`: about a third of them hardly. The near end lies lower in the picture than
/// the far one by this share of the length for a face that shows in full.
const ROW_TURNED: (f32, f32) = (-0.3, 0.65);
const NEARER: f32 = 0.22;
/// Share of the leaning logs that lie pointing at the viewer instead, their cut end
/// facing out of the fire.
const END_ON: f32 = 0.35;

/// The flow sees each log thinner by this much, meters, or by one cell, whichever is more,
/// and flames lap this far over the edges of one among them. Logs that touch in the picture
/// lie at different depths, and air and flame pass between them.
pub(crate) const INSET: f32 = 0.005;

/// A log seen from the front: a cylinder lying in the plane of the picture, from `a`
/// along `axis` for `length`, less what its `tips` have lost, `radius` thick give or take its
/// `girth`. A log that points at the viewer shows only its cut end, roughly a disc at `a`.
/// `grain` keys its cracks, so the log looks the same in every layout that holds it.
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) struct Log {
    pub(crate) a: [f32; 2],
    pub(crate) axis: [f32; 2],
    pub(crate) length: f32,
    pub(crate) radius: f32,
    /// Radius at the ends and at the thirds of the length, as a share of `radius`. For a log
    /// that points at the viewer, to the right, up, to the left and down.
    pub(crate) girth: [f32; 4],
    /// How far its middle lies over the line between its ends, in radii.
    pub(crate) bow: f32,
    /// How far each end is cut, torn or burnt back at four heights, from its underside up, in
    /// radii: at `a`, and at the other end.
    pub(crate) tips: [[f32; 4]; 2],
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
            bow: 0.0,
            tips: [[0.0; 4]; 2],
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

    /// How unlike `other` the log looks in a picture that shows no less than `fine` meters: up
    /// to 1 they look the same.
    pub(crate) fn unlike(&self, other: &Log, fine: f32) -> f32 {
        let same = self.grain == other.grain
            && self.depth == other.depth
            && self.end_on == other.end_on
            && self.carried == other.carried;
        if !same {
            return f32::INFINITY;
        }
        let (b, d) = (self.b(), other.b());
        let off = [
            (self.start - other.start) / fine,
            (self.radius - other.radius) / fine,
            (self.a[0] - other.a[0]) / fine,
            (self.a[1] - other.a[1]) / fine,
            (b[0] - d[0]) / fine,
            (b[1] - d[1]) / fine,
            (self.charred - other.charred) / 0.02,
            (self.burnt - other.burnt) / 0.02,
            (self.crumbled() - other.crumbled()) / 0.05,
            (self.torn[0] - other.torn[0]) / 0.04,
            (self.torn[1] - other.torn[1]) / 0.04,
        ];
        off.iter().fold(0.0, |most, off| off.abs().max(most))
    }

    /// How far what is left of the log has fallen apart among the embers, 0 to 1.
    pub(crate) fn crumbled(&self) -> f32 {
        smooth((self.burnt - CRUMBLES) / (1.0 - CRUMBLES))
    }

    /// How much farther back the ends of the log lie than those of `other`, the same log at
    /// another time, or the other way around, meters, at most.
    fn worn(&self, other: &Log) -> f32 {
        let ends = self.tips.iter().flatten().zip(other.tips.iter().flatten());
        self.radius * ends.map(|(a, b)| (a - b).abs()).fold(0.0, f32::max)
    }

    /// How far the surface of the log lies from that of `other`, the same log at another
    /// time, meters, at most.
    pub(crate) fn drift(&self, other: &Log) -> f32 {
        let far = |p: [f32; 2], q: [f32; 2]| (p[0] - q[0]).hypot(p[1] - q[1]);
        far(self.a, other.a).max(far(self.b(), other.b()))
            + (1.0 + GIRTH + self.bow.abs()) * (self.radius - other.radius).abs()
            + self.worn(other)
    }

    /// The least box around the log: left, right, bottom and top.
    pub(crate) fn bounds(&self) -> [f32; 4] {
        let (a, b, r) = (self.a, self.b(), (1.0 + GIRTH) * self.radius);
        let bow = self.bow * self.radius;
        let (aside, up) = (-bow * self.axis[1], bow * self.axis[0]);
        [
            a[0].min(b[0]) + aside.min(0.0) - r,
            a[0].max(b[0]) + aside.max(0.0) + r,
            a[1].min(b[1]) + up.min(0.0) - r,
            a[1].max(b[1]) + up.max(0.0) + r,
        ]
    }

    /// Puts the log `done` of the way along its path to where it lies, 0 to 1: up from below
    /// the picture, level over its place, and down. It keeps to its own depth all the way.
    fn bring(&mut self, done: f32) {
        let (a, b) = (self.a, self.b());
        let (lift, put) = (smooth(done / 0.55), smooth((done - 0.6) / 0.4));
        let peak = a[1].max(b[1]) + OVER;
        let path = |y: f32| lerp(lerp(-2.0 * self.radius, peak, lift), y, put);
        let ends = [[a[0], path(a[1])], [b[0], path(b[1])]];
        if self.end_on {
            self.a = ends[0];
        } else {
            let level = Self::new(ends, self.radius, self.girth, self.grain);
            (self.a, self.axis, self.length) = (level.a, level.axis, level.length);
        }
        self.carried = true;
    }

    /// Radius `along` the axis from `a`.
    pub(crate) fn girth_at(&self, along: f32) -> f32 {
        self.radius * wander(self.girth, along / self.length)
    }

    /// Radius of a log that points at the viewer, toward `(dx, dy)` from its middle.
    pub(crate) fn round(&self, dx: f32, dy: f32) -> f32 {
        let [right, up, left, down] = self.girth;
        let level = if dx > 0.0 { right } else { left };
        let upright = if dy > 0.0 { up } else { down };
        let part = dy.abs() / (dx.abs() + dy.abs()).max(1e-6);
        self.radius * lerp(level, upright, smooth(part))
    }

    /// How far in from an end its edges are round, as a share of the radius there. A crack
    /// opens sharp.
    pub(crate) fn corner(&self, end: usize) -> f32 {
        lerp(CORNER.0, CORNER.1, self.burnt) * (1.0 - self.torn[end])
    }

    /// How far the middle of the log lies over the line between its ends at `along`, meters.
    fn bowed(&self, along: f32) -> f32 {
        let t = (along / self.length).clamp(0.0, 1.0);
        4.0 * t * (1.0 - t) * self.bow * self.radius
    }

    /// How far a point lies in from an end of the log, at `a` for 0, meters, where its radius
    /// is `r`.
    pub(crate) fn within(&self, end: usize, along: f32, across: f32, r: f32) -> f32 {
        let back = r * wander(self.tips[end], 0.5 + 0.5 * across / r);
        [along, self.length - along][end] - back
    }

    /// The point in the log's own frame: distance along the axis from `a`, distance from its
    /// middle there (positive on the upper side), and distance outside the surface.
    pub(crate) fn local(&self, [x, y]: [f32; 2]) -> (f32, f32, f32) {
        let (dx, dy) = (x - self.a[0], y - self.a[1]);
        let along = dx * self.axis[0] + dy * self.axis[1];
        let across = dy * self.axis[0] - dx * self.axis[1];
        if self.end_on {
            let outside = along.hypot(across) - self.round(along, across);
            return (along, across, outside);
        }
        let across = across - self.bowed(along);
        let r = self.girth_at(along);
        // A box in the frame of the log, its corners round but where a cut end shows as an
        // oval.
        let (mut ex, mut c) = (f32::NEG_INFINITY, 0.0);
        for (n, face) in self.faces.into_iter().enumerate() {
            let end = [along, self.length - along][n];
            if end > FROM_END * r {
                continue;
            }
            if face == 0.0 {
                let corner = self.corner(n) * r;
                let into = corner - self.within(n, along, across, r);
                if into > ex {
                    (ex, c) = (into, corner);
                }
            } else if end < face * r {
                let u = r - end / face;
                let from_middle = u.hypot(across);
                let slope = (u / face).hypot(across) / from_middle.max(1e-6);
                // The slope says too little of a point far over or under a thin oval, which lies
                // at least as far out as from the side of the log.
                let outside = ((from_middle - r) / slope.max(1.0)).max(across.abs() - r);
                return (along, across, outside);
            }
        }
        let ey = across.abs() - r + c;
        let outside = ex.max(0.0).hypot(ey.max(0.0)) + ex.max(ey).min(0.0) - c;
        (along, across, outside)
    }

    /// How far an end is cut, torn or burnt back in the mean, in radii.
    fn back(&self, end: usize) -> f32 {
        0.25 * self.tips[end].iter().sum::<f32>()
    }

    /// Whether `(x, y)` lies under the log: within the span of what is left of it, below its
    /// axis.
    pub(crate) fn below(&self, x: f32, y: f32) -> bool {
        if self.end_on {
            return (x - self.a[0]).abs() < self.radius && y < self.a[1];
        }
        let along = (x - self.a[0]) / self.axis[0];
        let [from, to] = [0, 1].map(|end| self.back(end) * self.radius);
        (from..=self.length - to).contains(&along) && y < self.a[1] + along * self.axis[1]
    }

    /// How far in from an end the log is as high as it gets there, meters: past the round of
    /// a face that shows, or past where the end is cut, torn or burnt back to, see `tapers`.
    fn shoulder(&self, end: usize) -> f32 {
        let back = 2.0 * self.back(end).max(0.0);
        let face = self.faces[end];
        self.radius * if face > 0.0 { face } else { back }
    }

    /// Height of the upper surface of a log lying in the picture at `x`, if the log
    /// spans `x`.
    #[cfg(test)]
    fn top(&self, x: f32) -> Option<f32> {
        let along = (x - self.a[0]) / self.axis[0];
        let spans = (0.0..=self.length).contains(&along);
        spans.then(|| self.top_at(along))
    }

    /// Height of the upper surface `along` the axis from `a`, on what is left of the log.
    fn top_at(&self, along: f32) -> f32 {
        let center = self.a[1] + along * self.axis[1] + self.bowed(along);
        let ends = [along, self.length - along];
        let over = [0, 1].map(|end| tapers(ends[end], self.shoulder(end)));
        center + self.girth_at(along) * over[0].min(over[1])
    }
}

/// A plain shape around a log, to tell what lies far from it without `Log::local`, which costs
/// far more.
pub(crate) struct Hull {
    a: [f32; 2],
    axis: [f32; 2],
    length: f32,
    end_on: bool,
    /// The radius of the log where it is thickest, and how far from its axis its surface lies
    /// at most, as it bows, meters.
    thick: f32,
    aside: f32,
    /// How far each end sticks out past where the axis ends, meters.
    past: [f32; 2],
}

impl Hull {
    pub(crate) fn new(log: &Log) -> Self {
        let thick = log.radius * log.girth.into_iter().fold(0.0, f32::max);
        let past = [0, 1].map(|end| {
            let far = 1 - end;
            // The face of the far end covers all of so short a log.
            if log.length <= log.faces[far] * thick {
                return f32::INFINITY;
            }
            let splinter = log.tips[end]
                .into_iter()
                .fold(0.0, |out, tip| f32::max(out, -tip));
            // On a stub `local` can take the far end for the nearer one, and with it the
            // rounder corner.
            let rounder = (log.corner(far) - log.corner(end)).max(0.0);
            (splinter + rounder) * thick
        });
        Self {
            a: log.a,
            axis: log.axis,
            length: log.length,
            end_on: log.end_on,
            thick,
            aside: log.bow.abs() * log.radius + thick,
            past,
        }
    }

    /// At least how far outside the surface `Log::local` finds a point to lie, meters.
    pub(crate) fn apart(&self, [x, y]: [f32; 2]) -> f32 {
        let (dx, dy) = (x - self.a[0], y - self.a[1]);
        if self.end_on {
            return rounded(dx.abs().max(dy.abs()) - self.thick);
        }
        let along = dx * self.axis[0] + dy * self.axis[1];
        let across = dy * self.axis[0] - dx * self.axis[1];
        let ends = [along, self.length - along];
        let past = (-ends[0] - self.past[0]).max(-ends[1] - self.past[1]);
        let over = across.abs() - self.aside;
        // How far in from an end a point lies says nothing of how deep in the wood.
        rounded(if past > 0.0 { over.max(past) } else { over })
    }
}

/// A little less than `distance`, by more than rounding can put it off.
fn rounded(distance: f32) -> f32 {
    distance - ROUNDING * (1.0 + distance.abs())
}

/// Share of its radius that a log reaches up or down `out` from an end, which is cut, torn or
/// burnt back to half of `shoulder` in the mean. It slopes through there, so whatever lies on
/// it comes down bit by bit.
fn tapers(out: f32, shoulder: f32) -> f32 {
    let out = out.max(0.0);
    if out < shoulder {
        2.0 * out / shoulder - 1.0
    } else {
        1.0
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
                // The gaps beside the middle log hold a piece of wood, and stay as wide.
                let (long, aside) = if self.m == 0 {
                    (0.84, 0.05)
                } else {
                    (0.92, 0.07)
                };
                radius = lerp(
                    ROW_RADIUS.0,
                    ROW_RADIUS.1,
                    (radius - LOG_RADIUS.0) / (LOG_RADIUS.1 - LOG_RADIUS.0),
                );
                length = LOG_SLOT * rng.uniform(0.58, long) - radius;
                mid = (self.m as f32 + rng.uniform(-aside, aside)) * LOG_SLOT;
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
                    out => self.m.signum() as f32 * (out as f32 + 0.34),
                };
                mid = (at + rng.uniform(-0.04, 0.04)) * LOG_SLOT;
                propped = Some(usize::from(at < 0.0));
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
        let end_on = self.kind == Kind::Thin || self.kind == Kind::Leaning && turned;
        let snaps_at = rng.uniform(SNAP_AT.0, SNAP_AT.1);
        let girth = if end_on {
            girth.map(|_| 1.0 + rng.uniform(-SPLIT, GIRTH))
        } else {
            girth
        };
        let bow = rng.uniform(BOW.0, BOW.1);
        if self.kind == Kind::Row {
            let near = usize::from(rng.uniform(0.0, 1.0) < 0.5);
            faces[near] = rng.uniform(ROW_TURNED.0, ROW_TURNED.1).max(0.0);
            let nearer = 0.5 * NEARER * faces[near] * length / radius;
            lift[near] -= nearer;
            lift[1 - near] += nearer;
        }
        if self.kind.depth() == Depth::Middle {
            // Neither its turn nor its bow lifts it out of the embers.
            let under = (0..4).map(|k| {
                let t = k as f32 / 3.0;
                lerp(lift[0], lift[1], t) + 4.0 * t * (1.0 - t) * bow + 1.0 - girth[k]
            });
            let hangs = under.fold(0.0, f32::max) - SINK + DEEP;
            lift = lift.map(|lift| lift - hangs.max(0.0));
        }
        // An end that turns away shows as half an oval, the other way around.
        let away = [faces[1], faces[0]];
        let sawn = away.map(|away| {
            let slant = rng.uniform(-1.0, 1.0);
            let slant = lerp(SLANT.0, SLANT.1, slant.abs()).copysign(slant);
            let tip = |k: usize| (slant * (k as f32 / 3.0)).max(slant * (k as f32 / 3.0 - 1.0));
            std::array::from_fn(|k| tip(k) + away * [0.8, 0.0, 0.0, 0.8][k])
        });
        let worn = [0, 1].map(|_| {
            [(0.4, 1.0), (0.0, 0.5), (0.0, 0.5), (0.4, 1.0)].map(|(a, b)| WORN * rng.uniform(a, b))
        });
        let tears = [0, 1, 2, 3].map(|_| rng.uniform(-SPLINTER, SPLINTER));
        Cut {
            grain,
            radius,
            ends: [mid - 0.5 * length, mid + 0.5 * length],
            lift,
            girth,
            bow,
            sawn,
            worn,
            tears,
            end_on,
            depth: self.kind.depth(),
            faces,
            propped,
            snaps_at,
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
    bow: f32,
    /// How far its ends are cut back, how much farther they burn back by the time it snaps,
    /// and how far one half sticks out where it tears, see `Log::tips`.
    sawn: [[f32; 4]; 2],
    worn: [[f32; 4]; 2],
    tears: [f32; 4],
    end_on: bool,
    faces: [f32; 2],
    /// Which end of a leaning log lies up on the row. The other is its foot.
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
                let holds = row.iter().filter(|(laid, m, log)| {
                    *laid < turn.laid && m.abs() <= place.out && !log.carried
                });
                let holds: Vec<&Log> = holds.map(|(.., log)| log).collect();
                let cut = place.cut(key, turn.n, bed_half);
                let lies = Lies {
                    top: &full_top,
                    holds: &holds,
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

/// What a log lies on: the bed, and for one that leans, the logs that may hold it up.
struct Lies<'a> {
    top: &'a dyn Fn(f32) -> f32,
    holds: &'a [&'a Log],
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
        // The ends of either piece leave some of it between them, also while it is still
        // whole, and more of it as it burns down to a stub.
        let length = self.ends[1] - self.ends[0];
        let most = [self.snaps_at, 1.0 - self.snaps_at]
            .map(|share| lerp(0.4, 0.25, smooth(2.0 * gone)) * share * length / radius);
        let tips: [[f32; 4]; 2] = [0, 1].map(|n| {
            let (sawn, worn) = (self.sawn[n], self.worn[n]);
            std::array::from_fn(|k| (sawn[k] + whole * worn[k]).min(most[n]))
        });
        let bed = |x: f32| (on.top)(x) + behind + (1.0 - sink) * radius;
        let lies = || {
            let lying =
                [0, 1].map(|end| bed(self.ends[end]) + self.lift[end] * radius * (1.0 - gone));
            let Some(up) = self.propped else {
                return lying;
            };
            let x = [self.ends[1 - up], self.ends[up]];
            let back = |end: usize| 0.25 * tips[end].iter().sum::<f32>() * radius / length;
            // The foot of a log in front lies before the row, on the slope of the bed, and so
            // does the near part of it. Any other log stands on the edge of what is left of
            // its foot. From there it lies straight over whatever holds it up the most.
            let (before, stands, from) = if self.depth == Depth::Front {
                (BEFORE, 0.0, 0.6)
            } else {
                let stands = back(1 - up) + 0.5 * radius / length;
                (0.0, stands, (stands + 0.2).max(0.35))
            };
            let foot = lying[1 - up] - before;
            let shoulder = 2.0 * back(up);
            let among = self.depth == Depth::Middle;
            let laps = INSET * if among { 2.0 } else { 1.0 };
            // It lies on another log over the stretch where both are at their full height, or
            // between the shoulders of the two where they only just meet. That stretch moves
            // with the wood, and nothing holds it up at its tip, near its foot or from down in
            // the embers, so whatever gives way lets it down bit by bit.
            let along = |at: f32| (at - x[0]) / (x[1] - x[0]);
            let rises = on.holds.iter().map(|log| {
                let ends = [log.a[0], log.b()[0]];
                let full = [0, 1].map(|end| {
                    let inward = [1.0, -1.0][end] * log.shoulder(end);
                    along(ends[end] + inward)
                });
                let (start, stop) = (full[1 - up].max(from + 0.1), full[up].min(1.0 - shoulder));
                let rises = [0.0, 0.5, 1.0].map(|n| {
                    let at = lerp(x[0], x[1], lerp(start, stop, n)).clamp(ends[0], ends[1]);
                    let t = along(at);
                    let top = log.top_at((at - log.a[0]) / log.axis[0]);
                    let girth = wander(self.girth, [1.0 - t, t][up]);
                    let bowed = 4.0 * t * (1.0 - t) * self.bow * radius;
                    let under = radius * girth * tapers(1.0 - t, shoulder) - bowed;
                    let holds = ((top - (on.top)(at)) / DOWN).min((t - from) / 0.1);
                    let holds = smooth(holds.min((1.0 - t) / 0.05));
                    holds * (top + under - OVERLAP - laps - foot) / (t - stands)
                });
                rises.into_iter().fold(0.0, f32::max)
            });
            let falls = smooth(gone / 0.6);
            let rise = rises.fold(0.0, f32::max).min(PROPPED);
            let mut y = lying;
            y[1 - up] = foot - stands * rise * (1.0 - falls);
            y[up] = lerp((foot + (1.0 - stands) * rise).max(y[up]), y[up], falls);
            y
        };
        let looks = |log: Log| Log {
            charred: ((clock - turn.laid) as f32 / CHARRING).clamp(0.0, 1.0),
            burnt: 0.7 * whole + 0.3 * gone,
            depth: self.depth,
            ..log
        };
        let mut log = if self.end_on {
            let x = 0.5 * (self.ends[0] + self.ends[1]);
            // Seen from its end, a log that breaks up drops and crumbles.
            let r = radius * (1.0 - 0.2 * fallen);
            let at = [x, bed(x) - (1.0 - self.girth[3] + 0.4 * fallen) * r];
            Log {
                axis: [1.0, 0.0],
                end_on: true,
                ..Log::new([at, at], r, self.girth, self.grain)
            }
        } else {
            let y = lies();
            let log = Log::new(
                [[self.ends[0], y[0]], [self.ends[1], y[1]]],
                radius,
                self.girth,
                self.grain,
            );
            Log {
                faces: self.faces,
                bow: self.bow,
                tips,
                ..log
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
            lerp(a[1], b[1], self.snaps_at) + log.bowed(at),
            bed(x) - 0.5 * radius,
            fallen,
        );
        let gap = APART * fallen;
        let piece = |ends, from: f32, to: f32| {
            let girth =
                [0.0, 1.0, 2.0, 3.0].map(|k| log.girth_at(lerp(from, to, k / 3.0)) / radius);
            Log {
                bow: self.bow * ((to - from) / log.length).powi(2),
                ..Log::new(ends, radius, girth, self.grain)
            }
        };
        // Where one torn end gives way the other sticks out. The halves of a log that bends lie
        // along lines of their own, and its ends stay as they were cut.
        let most = most[0].min(most[1]);
        let tears = self.tears.map(|tear| fallen * tear.clamp(-most, most));
        let turned = |n: usize, end: usize| {
            let turn = log.bowed(at) / [at, log.length - at][n];
            let sign = [1.0, -1.0][usize::from(n != end)];
            std::array::from_fn(|k| {
                let tip = if n == end {
                    log.tips[n][k]
                } else {
                    [1.0, -1.0][n] * tears[k]
                };
                tip + sign * turn * (k as f32 / 1.5 - 1.0)
            })
        };
        vec![
            looks(Log {
                torn: [0.0, torn],
                faces: [self.faces[0], 0.0],
                tips: [turned(0, 0), turned(0, 1)],
                ..piece([a, [x - gap, y]], 0.0, at)
            }),
            looks(Log {
                start: at,
                torn: [torn, 0.0],
                faces: [0.0, self.faces[1]],
                tips: [turned(1, 0), turned(1, 1)],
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

/// The value `t` of the way through `values`, 0 to 1, smooth from each to the next.
fn wander(values: [f32; 4], t: f32) -> f32 {
    let t = 3.0 * t.clamp(0.0, 1.0);
    let i = (t as usize).min(2);
    lerp(values[i], values[i + 1], smooth(t - i as f32))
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

    /// The logs of these kinds that lie whole on a bed as wide as `bed`.
    fn whole(kinds: &[Kind], key: u64, bed: f32, clock: f64) -> Vec<Log> {
        let places = places(bed).into_iter();
        let places = places.filter(|place| kinds.contains(&place.kind));
        let turns = places.flat_map(|place| place.turns_at(key, clock).map(|turn| (place, turn)));
        let grains: Vec<i64> = turns
            .filter_map(|(place, turn)| Some(place.cut(key, turn?.n, bed).grain))
            .collect();
        let mut logs = stack(key, bed, clock, |_| TOP);
        logs.retain(|log| grains.contains(&log.grain) && log.torn == [0.0; 2] && !log.carried);
        logs
    }

    /// Over an evening every place gets several logs. A log is never far from where it was
    /// a step before nor at another depth, comes from below the picture, and is gone only
    /// once it has sunk out of sight or has fallen apart.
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
                        assert_eq!(was.depth, log.depth, "{log:?} jumped from {was:?}");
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

    /// A log goes down with what it lies on, and never drops at once: neither when a crack opens
    /// under it and the halves part, nor when the wood below has worn away or has sunk, which
    /// takes minutes.
    #[test]
    fn a_log_follows_what_gives_way_under_it() {
        let whole = |log: &&Log| log.torn == [0.0; 2] && !log.end_on && !log.carried;
        // Fires in which a log dropped at once, in some of them away from any crack.
        for key in [11, 17, 27, 32, 38, 50, 53, 63, 107, 210] {
            let (mut clock, mut last) = (0.0, wood(key, 0.0));
            while clock < 5400.0 {
                let rests = rests(key, BED, clock) == clock;
                let (step, most) = if rests && next_beat(key, BED, clock).at > clock + 1.0 {
                    (1.0, 0.003)
                } else {
                    (1.0 / 60.0, 0.01)
                };
                clock += step;
                let now = wood(key, clock);
                for log in now.iter().filter(whole) {
                    let same = |was: &&Log| was.grain == log.grain && was.start == log.start;
                    let Some(was) = last.iter().filter(whole).find(same) else {
                        continue;
                    };
                    let [a, b] = [log.a[1] - was.a[1], log.b()[1] - was.b()[1]].map(f32::abs);
                    assert!(
                        a.max(b) < most,
                        "seed {key}: {a} and {b} m in {step} s at {clock}: {log:?}"
                    );
                }
                last = now;
            }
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
                    let x = lerp(foot[0], high[0], lerp(0.3, 1.0, n as f32 / 20.0));
                    log.local([x, row(x)]).2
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

    /// Nor do those in the gaps of the row: the foot lies in the embers, and the other end
    /// on a log or in the embers too, also once they are bent and burnt.
    #[test]
    fn a_log_in_a_gap_rests_at_both_ends() {
        let mut seen = [0, 0];
        for (key, n) in (1..=60).flat_map(|key| (0..8).map(move |n| (key, n))) {
            let clock = 900.0 * f64::from(n);
            let logs = wood(key, clock);
            let leaning = whole(&[Kind::Leaning], key, BED, clock).into_iter();
            for log in leaning.filter(|log| !log.end_on) {
                let others = logs.iter().filter(|other| other.grain != log.grain);
                let others = others.filter(|other| other.depth == Depth::Middle);
                let held = |x: f32| {
                    let tops = others.clone().filter_map(|other| other.top(x));
                    tops.fold(TOP, f32::max)
                };
                let [a, b] = [log.a, log.b()];
                let (foot, high) = if a[0].abs() > b[0].abs() {
                    (a, b)
                } else {
                    (b, a)
                };
                let gap = |from: f32, to: f32, held: &dyn Fn(f32) -> f32| {
                    let gaps = (0..=20).map(|n| {
                        let x = lerp(foot[0], high[0], lerp(from, to, n as f32 / 20.0));
                        log.local([x, held(x)]).2
                    });
                    gaps.fold(f32::INFINITY, f32::min)
                };
                let gaps = [gap(0.0, 0.5, &|_| TOP), gap(0.35, 1.0, &held)];
                assert!(
                    gaps.iter().all(|&gap| gap < 0.006),
                    "seed {key}: {log:?} hangs {gaps:?} m up"
                );
                let lies = high[1] - foot[1] < 0.015;
                if lies {
                    let under = [0.3, 0.4, 0.5, 0.6, 0.7].map(|t| {
                        let x = lerp(foot[0], high[0], t);
                        log.local([x, TOP]).2
                    });
                    let light = under.into_iter().fold(f32::NEG_INFINITY, f32::max);
                    assert!(
                        light < 0.005,
                        "seed {key}: {light} m of light under {log:?}"
                    );
                }
                seen[usize::from(!lies)] += 1;
            }
        }
        assert!(seen[0] > 20 && seen[1] > 550, "{seen:?} lie and lean");
    }

    /// The logs of the row lie in the embers, and so does the only one on a narrow bed: however
    /// they are turned, bent and burnt, no light shows under a whole one away from its ends.
    #[test]
    fn the_row_lies_in_the_embers() {
        let mut seen = [0, 0];
        for (key, n) in (1..=60).flat_map(|key| (0..8).map(move |n| (key, n))) {
            let clock = 900.0 * f64::from(n);
            let lying = [BED, 0.1].map(|bed| whole(&[Kind::Row, Kind::Piece], key, bed, clock));
            for (n, log) in (0..2).flat_map(|n| lying[n].iter().map(move |log| (n, log))) {
                for step in 0..=10 {
                    let end = (1.8 * log.radius).min(0.5 * log.length);
                    let along = lerp(end, log.length - end, step as f32 / 10.0);
                    let gap = log.local([log.a[0] + along * log.axis[0], TOP]).2;
                    assert!(gap < 0.002, "seed {key}: {gap} m of light under {log:?}");
                }
                seen[n] += 1;
            }
        }
        assert!(seen.iter().all(|&n| n > 300), "{seen:?} logs");
    }

    /// What lies on a log lies on the outline the picture shows, also where it is thinner or
    /// bends, and comes down to where the ends are cut or burnt back.
    #[test]
    fn the_top_of_a_log_is_its_outline() {
        let (mut seen, mut high) = ([0, 0], 0);
        for (key, n) in (1..=40).flat_map(|key| (0..8).map(move |n| (key, n))) {
            for log in whole(&[Kind::Row, Kind::Piece], key, BED, 900.0 * f64::from(n)) {
                let [left, right, bottom, top] = log.bounds();
                for n in 0..=40 {
                    let x = lerp(left, right, n as f32 / 40.0);
                    let Some(y) = log.top(x) else { continue };
                    let heights = (0..=100).map(|n| lerp(top, bottom, n as f32 / 100.0));
                    let mut wood = heights.filter(|&y| log.local([x, y]).2 < 0.0);
                    let wood = wood.next().unwrap_or(bottom).max(TOP);
                    let over = (y.max(TOP) - wood) / log.radius;
                    let along = (x - log.a[0]) / log.axis[0];
                    let end = along.min(log.length - along) < 1.8 * log.radius;
                    seen[usize::from(end)] += 1;
                    high += usize::from(end && over > 0.3);
                    assert!(
                        end || over.abs() < 0.15,
                        "seed {key}: {over} radii over {log:?} at {x}"
                    );
                }
            }
        }
        assert!(seen[0] > 5000 && seen[1] > 5000, "{seen:?} places");
        assert!(high < seen[1] / 25, "{high} of {seen:?} hang over an end");
    }

    /// No point lies nearer to a log than its hull says, on any bed and through the whole life
    /// of the log. The hull does tell most wood that lies well out of reach.
    #[test]
    fn a_hull_holds_its_log() {
        let (mut far, mut passed) = (0, 0);
        // Shorter than the face it shows, as no hearth lays them.
        let sliver = Log {
            faces: [0.7, 0.0],
            ..Log::new([[0.0, TOP], [0.02, TOP]], 0.05, [1.0; 4], 1)
        };
        for key in 1..=24 {
            let bed = [0.06, 0.13, 0.2, 0.35, 0.6, 0.9][key as usize % 6];
            let mut beat = next_beat(key, bed, 0.0);
            for n in 0..24 {
                // As it lies, and while the next log comes, falls and has just broken.
                let clock = beat.at + [-1.0, 0.1, 0.5, 1.5][n % 4];
                if n % 4 == 3 {
                    beat = next_beat(key, bed, beat.at);
                }
                let logs = stack(key, bed, clock, |_| TOP);
                for log in logs.into_iter().chain([sliver]) {
                    let ([left, right, bottom, top], hull) = (log.bounds(), Hull::new(&log));
                    for n in 0..880 {
                        let (i, j) = ((n % 40) as f32 / 39.0, (n / 40) as f32 / 19.0);
                        // The last lie as far off as in a window of 1000 columns and one row.
                        let wide = if n < 800 { 0.2 } else { 400.0 };
                        let p = [
                            lerp(left - wide, right + wide, i),
                            lerp(bottom - 0.2, top + 0.2, j),
                        ];
                        let (apart, outside) = (hull.apart(p), log.local(p).2);
                        assert!(
                            apart <= outside,
                            "{key} at {clock}: {apart} of {outside} at {p:?} from {log:?}"
                        );
                        if outside > 0.1 && n < 800 {
                            far += 1;
                            passed += usize::from(apart > 0.03);
                        }
                    }
                }
            }
        }
        assert!(20 * passed > 19 * far, "{passed} of {far}");
    }

    /// A point that seems near a log is near its wood, also far over or under a cut end that
    /// shows as a thin oval.
    #[test]
    fn a_cut_end_warms_only_what_lies_beside_it() {
        let mut thin = 0;
        for key in 1..=12 {
            for log in wood(key, 300.0 * key as f64) {
                if log.faces == [0.0; 2] {
                    continue;
                }
                thin += usize::from(log.faces.iter().any(|&face| face > 0.0 && face < 0.15));
                let [left, right, bottom, top] = log.bounds();
                let over = |far: f32, n: usize| {
                    let (i, j) = ((n % 40) as f32 / 39.0, (n / 40) as f32 / 29.0);
                    let x = lerp(left - far, right + far, i);
                    [x, lerp(bottom - far, top + far, j)]
                };
                let points = (0..1200).map(|n| over(0.0, n));
                let solid: Vec<[f32; 2]> = points.filter(|&p| log.local(p).2 < 0.0).collect();
                for p in (0..1200).map(|n| over(0.2, n)) {
                    let outside = log.local(p).2;
                    let to = |q: &[f32; 2]| (p[0] - q[0]).hypot(p[1] - q[1]);
                    let nearest = solid.iter().map(to).fold(f32::INFINITY, f32::min);
                    // The points lie up to 2 cm apart.
                    assert!(
                        nearest < 2.0 * outside.max(0.0) + 0.02,
                        "{key}: {nearest} seems {outside} at {p:?} from {log:?}"
                    );
                }
            }
        }
        assert!(thin > 5, "{thin}");
    }

    /// Where an end has burnt away no wood lies over the embers, and their gas feeds the fire.
    #[test]
    fn embers_beside_a_burnt_end_are_not_under_the_log() {
        let (mut bare, mut under) = (0, 0);
        for (key, n) in (1..=40).flat_map(|key| (0..8).map(move |n| (key, n))) {
            for log in whole(&[Kind::Row, Kind::Piece], key, BED, 900.0 * f64::from(n)) {
                let [_, _, bottom, top] = log.bounds();
                for n in 0..=60 {
                    let x = lerp(log.a[0], log.b()[0], n as f32 / 60.0);
                    let mut heights = (0..=60).map(|n| lerp(bottom, top, n as f32 / 60.0));
                    if !heights.any(|y| log.local([x, y]).2 < 0.0) {
                        bare += 1;
                        under += usize::from(log.below(x, TOP));
                    }
                }
            }
        }
        assert!(bare > 500, "{bare} places");
        assert!(
            under < bare / 20,
            "{under} of {bare} places are under wood that is gone"
        );
    }

    /// The flow takes over the wood once its surface has drifted far enough, so no part of a
    /// log burns back farther than that says.
    #[test]
    fn a_log_burns_back_no_farther_than_it_drifts() {
        let mut seen = 0;
        for (key, n) in (1..=40).flat_map(|key| (0..8).map(move |n| (key, n))) {
            let clock = 900.0 * f64::from(n);
            let later = whole(&[Kind::Row, Kind::Piece], key, BED, clock + 300.0);
            // The distance to a cut end turned to the viewer is only a rough one.
            let square = |log: &Log| log.faces == [0.0; 2];
            for log in whole(&[Kind::Row, Kind::Piece], key, BED, clock)
                .into_iter()
                .filter(square)
            {
                let Some(then) = later.iter().find(|then| then.grain == log.grain) else {
                    continue;
                };
                let [left, right, bottom, top] = log.bounds();
                for n in 0..32 * 32 {
                    let [i, j] = [n % 32, n / 32].map(|k| k as f32 / 31.0);
                    let at = [lerp(left, right, i), lerp(bottom, top, j)];
                    let [was, now] = [&log, then].map(|log| log.local(at).2);
                    let (moved, drift) = ((now - was).abs(), log.drift(then));
                    assert!(moved <= drift, "seed {key}: {moved} of {drift} m, {log:?}");
                }
                seen += 1;
            }
        }
        assert!(seen > 300, "{seen} logs");
    }

    /// A log that snaps breaks within its own outline: right after, its halves cover what it
    /// covered right before, but for the edges of the crack. Once they have landed they still
    /// hold nearly all of its wood.
    #[test]
    fn a_log_snaps_within_its_outline() {
        let (mut jumps, mut left) = (Vec::new(), Vec::new());
        for key in 1..=40 {
            let mut beat = next_beat(key, BED, 0.0);
            for _ in 0..12 {
                let fall = f64::from(FALL) + 0.001;
                let [was, now, landed] = [-0.001, 0.001, fall].map(|by| wood(key, beat.at + by));
                let torn = |log: &&Log| log.torn[1] > 0.99;
                for half in now.iter().filter(torn) {
                    let same = |log: &&Log| log.grain == half.grain;
                    let whole = was.iter().find(same).unwrap();
                    let [left_x, right_x, bottom, top] = whole.bounds();
                    let low = bottom - whole.radius;
                    let covers = |logs: &[Log], n: usize| {
                        let [i, j] = [n % 64, n / 64].map(|k| (k as f32 + 0.5) / 64.0);
                        let at = [lerp(left_x, right_x, i), lerp(low, top, j)];
                        logs.iter().filter(same).any(|log| log.local(at).2 < 0.0)
                    };
                    let count = |held: &dyn Fn(usize) -> bool| {
                        (0..64 * 64).filter(|&n| held(n)).count() as f32
                    };
                    let held = count(&|n| covers(&was, n));
                    let jumped = count(&|n| covers(&was, n) != covers(&now, n)) / held;
                    assert!(jumped < 0.13, "seed {key}: {jumped} of {whole:?} jumped");
                    jumps.push(jumped);
                    left.push(count(&|n| covers(&landed, n)) / held);
                }
                beat = next_beat(key, BED, beat.at);
            }
        }
        let mean = |of: &[f32]| of.iter().sum::<f32>() / of.len() as f32;
        assert!(jumps.len() > 100, "{} logs snapped", jumps.len());
        assert!(mean(&jumps) < 0.025, "{} of a log jumps", mean(&jumps));
        assert!(mean(&left) > 0.88, "{} of a log is left", mean(&left));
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
