//! The fire seen from the side. A fire puffs across its depth: the air drawn in from
//! in front and behind rolls up against the rising gas into vortices that turn about
//! lines along the bed, pinch the flame off and rise with it. The picture is a slice
//! from the front and cannot hold them. So each stretch of bed burns again in a slice
//! across the depth of the fire, on the gas its wood gives off, and the air that
//! slice draws in sets how the air from in front and behind comes and goes in the
//! picture. No clock sets the rhythm. The slices puff at their own rate, near the
//! 1.5 / sqrt(depth) Hz measured on pool fires.

use super::life::Weather;
use super::scene::{BED_TOP, Source};
use super::sim::{DEPTH, DT, Sim};
use crate::profile::{Stage, span};

/// Cell size of the side slices, meters: fine enough for the vortices to roll up. A
/// slice spans this many cells from the front to the back, the room's air in front of
/// and behind the fire included, and this many up from the bed.
const CELL: f32 = 0.0125;
const ACROSS: usize = 40;
const UP: usize = 36;
/// Rows of a slice over which its wood gives off gas: the gaps and faces of the logs.
const VENTS: usize = 4;
/// Length of bed a slice stands for, meters. A stretch about as long as the fire is
/// deep puffs as one.
const STRETCH: f32 = DEPTH;
/// The air a slice draws in at each height swings about its mean over this many
/// seconds, several puffs.
const MEMORY: f32 = 2.0;
/// Share of that swing the picture takes. A slice holds its vortices straight along
/// its whole stretch, as on a bed of endless length, and in two dimensions nothing
/// breaks them up. Along a real bed they bend and come apart. With much more of the
/// swing, the whole picture pulses with the puffs.
const SHARE: f32 = 0.2;
/// Low over the bed the flame burns steadily: the puffing shows from half a depth above
/// the bed and fully from one depth. Over the top quarter of a slice it fades, as the
/// vortices break up there, and it is gone at the slice's top, 1.8 depths up.
const STEADY: f32 = 0.5 * DEPTH;
const FULL: f32 = DEPTH;
/// A slice whose stretch gives off no gas burns out. Once no part of it is this many
/// kelvin above the room it is cold and goes, so a stretch lit again starts from
/// still air.
const COLD: f32 = 1.0;

/// The slices burn in still air. The eddies of the hearth's restless air stir the
/// picture, and in a slice they would swamp the puffing at any draft.
const STILL: Weather = Weather {
    release: 0.0,
    flaming: 1.0,
    wind: [0.0; 2],
    unrest: 0.0,
};

pub(crate) struct Sides {
    /// The slices from left to right, and the place of the first one's stretch,
    /// counted in stretches from the one around the middle of the bed. A stretch has
    /// a slice from when its wood first gives off gas until it is cold again.
    slices: Vec<Option<Slice>>,
    first: i32,
    /// The gas, the embers' heat and the cells hot with embers of each stretch.
    fed: Vec<(f32, f32, u32)>,
    /// For each column of the picture, the slice to the left of it and how far the
    /// column lies toward the next one, for a picture of `laid` columns of that size.
    along: Vec<(usize, f32)>,
    laid: (usize, f32),
    /// The swing of each slice at one height.
    swings: Vec<f32>,
}

struct Slice {
    sim: Sim,
    /// Air the gas over the bed draws in at each row, per second, and its mean.
    drawn: Vec<f32>,
    mean: Vec<f32>,
    /// Steps the slice has burnt, and whether its wood gives off gas now.
    steps: u32,
    burning: bool,
}

impl Slice {
    fn new() -> Self {
        Self {
            sim: Sim::side(ACROSS, UP, CELL),
            drawn: vec![0.0; UP],
            mean: vec![0.0; UP],
            steps: 0,
            burning: false,
        }
    }

    /// Burns one step on `gas`, the volume of gas the stretch's wood gives off per
    /// second, with embers that heat the gas at `embers` per second. Without gas the
    /// embers have gone out too.
    fn burn(&mut self, gas: f32, embers: f32) {
        self.burning = gas > 0.0;
        let embers = if self.burning { embers } else { 0.0 };
        let (front, back) = faces();
        let release = gas / ((VENTS * (back - front)) as f32 * CELL * CELL * STRETCH);
        for row in self.sim.release.chunks_exact_mut(ACROSS).take(VENTS) {
            row[front..back].fill(release);
        }
        for row in self.sim.embers.chunks_exact_mut(ACROSS).take(VENTS) {
            row[front..back].fill(embers);
        }
        self.sim.step(&STILL);
        self.steps += 1;
        let keep = (DT / MEMORY).max(1.0 / self.steps as f32);
        for j in 0..UP {
            let drawn = self.sim.drawn_in(j, front, back) / DEPTH;
            self.drawn[j] = drawn;
            self.mean[j] += keep * (drawn - self.mean[j]);
        }
    }

    fn cold(&self) -> bool {
        !self.burning && self.sim.heat.iter().all(|&t| t < COLD)
    }

    /// How far the air drawn in at the height of row `r`, between rows, is above its
    /// mean, per second.
    fn swing(&self, r: f32) -> f32 {
        if !self.burning {
            return 0.0;
        }
        let low = (r as usize).min(UP - 2);
        let at = |j: usize| self.drawn[j] - self.mean[j];
        at(low) + (r - low as f32) * (at(low + 1) - at(low))
    }
}

/// The columns of the slices' faces in front of and behind the fire.
fn faces() -> (usize, usize) {
    let front = ((0.5 * ACROSS as f32 * CELL - 0.5 * DEPTH) / CELL).round() as usize;
    (front, ACROSS - front)
}

/// How much of the puffing shows `above` meters above the bed, 0 to 1.
fn shown(above: f32) -> f32 {
    let top = UP as f32 * CELL;
    let rise = (above - STEADY) / (FULL - STEADY);
    let fade = (top - above) / (0.25 * top);
    rise.min(fade).clamp(0.0, 1.0)
}

impl Sides {
    pub(crate) fn new() -> Self {
        Self {
            slices: Vec::new(),
            first: 0,
            fed: Vec::new(),
            along: Vec::new(),
            laid: (0, 0.0),
            swings: Vec::new(),
        }
    }

    /// Burns each slice one step on the gas the `sources` of its stretch give off in
    /// `main`, and writes into `main` the air the fire's puffing adds. The picture
    /// shows `seen` meters to either side of the middle.
    pub(crate) fn step(&mut self, main: &mut Sim, sources: &[Source], seen: f32) {
        let (nx, h) = (main.nx, main.h);
        self.fit(seen);
        self.fed.clear();
        self.fed.resize(self.slices.len(), (0.0, 0.0, 0));
        for s in sources {
            let n = (s.x / STRETCH).round() as i32 - self.first;
            let fed = usize::try_from(n).ok().and_then(|n| self.fed.get_mut(n));
            if let Some((gas, heat, hot)) = fed {
                *gas += main.release[s.cell];
                if main.embers[s.cell] > 0.0 {
                    *heat += main.embers[s.cell];
                    *hot += 1;
                }
            }
        }
        // The wood's gas, volume per second: each cell of the picture is h by h and
        // the fire's depth deep.
        for (place, &(gas, heat, hot)) in self.slices.iter_mut().zip(&self.fed) {
            if place.is_none() && gas > 0.0 {
                *place = Some(Slice::new());
            }
            if let Some(slice) = place {
                let timer = span(Stage::SideBurn);
                slice.burn(gas * h * h * DEPTH, heat / hot.max(1) as f32);
                drop(timer);
                let timer = span(Stage::SideCold);
                let cold = slice.cold();
                drop(timer);
                if cold {
                    *place = None;
                }
            }
        }
        let _t = span(Stage::SidePuff);

        if self.laid != (nx, h) || self.along.len() != nx {
            self.laid = (nx, h);
            let last = (self.slices.len() - 1) as f32;
            self.along = (0..nx)
                .map(|i| {
                    let x = (i as f32 + 0.5 - 0.5 * nx as f32) * h;
                    let at = (x / STRETCH - self.first as f32).clamp(0.0, last);
                    let left = (at as usize).min(self.slices.len() - 2);
                    (left, at - left as f32)
                })
                .collect();
        }
        for (j, row) in main.puffing.chunks_exact_mut(nx).enumerate() {
            let above = (j as f32 + 0.5) * h - BED_TOP;
            let share = SHARE * shown(above);
            if share == 0.0 {
                row.fill(0.0);
                continue;
            }
            let r = (above / CELL - 0.5).clamp(0.0, (UP - 1) as f32);
            self.swings.clear();
            let swing = |s: &Option<Slice>| s.as_ref().map_or(0.0, |s| s.swing(r));
            self.swings.extend(self.slices.iter().map(swing));
            let swings = &self.swings;
            for (p, &(left, f)) in row.iter_mut().zip(&self.along) {
                *p = share * (swings[left] + f * (swings[left + 1] - swings[left]));
            }
        }
    }

    /// Makes room for a slice under each stretch of bed that reaches into the `seen`
    /// meters to either side of the middle, and at least three, keeping the slices of
    /// stretches that were already there. Past the middle of the outermost ones, at
    /// the edges of the picture and beyond, the fire puffs with them.
    fn fit(&mut self, seen: f32) {
        let reach = ((seen / STRETCH + 0.5).ceil() as i32 - 1).max(1);
        if self.first == -reach && self.slices.len() == (2 * reach + 1) as usize {
            return;
        }
        let mut old = std::mem::take(&mut self.slices);
        let was = self.first;
        self.slices = (-reach..=reach)
            .map(|s| {
                usize::try_from(s - was)
                    .ok()
                    .and_then(|n| old.get_mut(n))
                    .and_then(Option::take)
            })
            .collect();
        self.first = -reach;
        self.along.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A stretch of bed that gives off a steady stream of gas puffs by itself: the air
    /// its slice draws in one depth above the bed comes and goes in one clear rhythm a
    /// few times a second, as on real fires about as deep, and nothing but the flow
    /// sets it. A slice too coarse for the vortices to roll up only flickers.
    #[test]
    fn a_steady_stretch_puffs_by_itself() {
        let mut slice = Slice::new();
        let row = (FULL / CELL) as usize;
        let mut drawn = Vec::new();
        for n in 0..(12.0 / DT) as usize {
            // About the gas of a stretch of the default fire, m³/s, and its embers.
            slice.burn(0.015, 3.5);
            if n as f32 * DT >= 2.0 {
                drawn.push(slice.drawn[row]);
            }
        }
        let mean = drawn.iter().sum::<f32>() / drawn.len() as f32;
        // The power of the swing every quarter hertz from 0.5 to 8 Hz.
        let power: Vec<f32> = (2..=32)
            .map(|k| {
                let w = std::f32::consts::TAU * 0.25 * k as f32 * DT;
                let (mut re, mut im) = (0.0, 0.0);
                for (n, x) in drawn.iter().enumerate() {
                    re += (x - mean) * (w * n as f32).cos();
                    im += (x - mean) * (w * n as f32).sin();
                }
                re * re + im * im
            })
            .collect();
        let peak = (1..power.len() - 1)
            .max_by(|&a, &b| power[a].total_cmp(&power[b]))
            .unwrap();
        let rate = 0.25 * (peak + 2) as f32;
        let held = power[peak - 1..=peak + 1].iter().sum::<f32>() / power.iter().sum::<f32>();
        let swing = (drawn.iter().map(|x| (x - mean).powi(2)).sum::<f32>() / drawn.len() as f32)
            .sqrt()
            / mean;
        assert!(
            (2.0..=5.0).contains(&rate),
            "the stretch puffs at {rate} Hz"
        );
        assert!(held > 0.5, "the puffing holds {held} of the swing");
        assert!(
            swing > 0.3,
            "the air drawn in swings by {swing} of its mean"
        );
    }

    /// A picture 2 m wide and 0.8 m tall, in cells of 2 cm, with no wood burning.
    fn picture() -> Sim {
        Sim::new(100, 40, 0.02, 0.8)
    }

    /// Lights wood `x` meters from the middle of `main`'s bed that gives off about
    /// the gas of a stretch of the default fire.
    fn light(main: &mut Sim, x: f32) -> Source {
        let i = (x / main.h + 0.5 * main.nx as f32) as usize;
        let cell = (BED_TOP / main.h) as usize * main.nx + i;
        main.release[cell] = 0.015 / (main.h * main.h * DEPTH);
        main.embers[cell] = 3.5;
        Source {
            cell,
            x,
            y: BED_TOP,
            gas: 1.0,
            heat: 1.0,
        }
    }

    /// The most air the puffing adds anywhere over the column `x` meters from the
    /// middle of `main`.
    fn puffing_over(main: &Sim, x: f32) -> f32 {
        let i = (x / main.h + 0.5 * main.nx as f32) as usize;
        let column = main.puffing.iter().skip(i).step_by(main.nx);
        column.fold(0.0, |most, p| p.abs().max(most))
    }

    /// Flames at the very edge of the picture puff on their own wood, before and
    /// after the picture is made wider.
    #[test]
    fn flames_at_the_edge_of_the_picture_puff() {
        let mut sides = Sides::new();
        let mut main = picture();
        for seen in [0.4, 0.72] {
            main.release.fill(0.0);
            main.embers.fill(0.0);
            let x = seen - 0.02;
            let wood = [light(&mut main, x)];
            for _ in 0..(2.0 / DT) as usize {
                sides.step(&mut main, &wood, seen);
            }
            let puffing = puffing_over(&main, x);
            assert!(
                puffing > 0.0,
                "{seen} m to either side, the flames {x} m out do not puff"
            );
        }
    }

    /// A stretch whose wood goes out and lights again a minute later puffs as if it
    /// had been lit for the first time, not with the vortices it had when it went out.
    #[test]
    fn a_stretch_lit_again_starts_afresh() {
        let seen = 0.5;
        let mut main = picture();
        let wood = [light(&mut main, 0.0)];
        let mut relit = Sides::new();
        for _ in 0..(3.0 / DT) as usize {
            relit.step(&mut main, &wood, seen);
        }
        for _ in 0..(60.0 / DT) as usize {
            relit.step(&mut main, &[], seen);
        }
        let mut fresh = Sides::new();
        let mut first = picture();
        light(&mut first, 0.0);
        for _ in 0..(1.0 / DT) as usize {
            relit.step(&mut main, &wood, seen);
            fresh.step(&mut first, &wood, seen);
        }
        assert!(
            puffing_over(&first, 0.0) > 0.0,
            "the stretch does not puff at all"
        );
        assert!(
            main.puffing == first.puffing,
            "the stretch lit again puffs with the vortices it had"
        );
    }
}
