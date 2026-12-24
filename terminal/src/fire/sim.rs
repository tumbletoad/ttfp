//! The air in front of the hearth: a grid that moves, burns, and cools.
//!
//! Velocities live on cell faces (a MAC grid), everything else at cell centers.
//! Row 0 is at the floor. Lengths are in meters, times in seconds, temperatures in
//! kelvin, so the fire keeps its proportions at any resolution.
//!
//! The grid is the fire seen from the front, so each cell stands for the whole depth
//! of flame behind it. Air reaches the burning gas from the front and back as well
//! as from the sides, so fuel burns throughout a tongue of flame at the rate air
//! mixes in, not only along its edges. The gas need not fill that depth: where the
//! air drawn in from in front and behind narrows it, it keeps its own heat and fuel,
//! and lifts and shows only as much as it fills.

use super::life::Weather;
use super::pressure::{self, Pressure};
use super::spectrum::MAX_TEMP;
use crate::profile::{self, span};
use std::ops::Range;

/// Seconds per internal step. Fixed, so the fire does not depend on the frame rate.
pub(crate) const DT: f32 = 1.0 / super::STEPS_PER_SECOND as f32;
/// Temperature of the room, kelvin.
pub(crate) const AMBIENT: f32 = 300.0;
/// Temperature rise the fields may reach, so the light table covers every value.
const MAX_HEAT: f32 = MAX_TEMP - AMBIENT - 1.0;
/// The thinnest share of the depth gas fills, so the soot of its own stays a number.
const THINNEST: f32 = 1e-3;

const GRAVITY: f32 = 9.81;
/// Strength of vorticity confinement, per second. It returns the small eddies that
/// the grid smooths away in the hot gas, where they show. It makes up for the grid,
/// not for the room, so the draft leaves it alone: much stronger, and it would spin
/// up the grid's own noise faster than the grid damps it. In the slow, cold air
/// around the fire the grid damps too little to hold it at all.
const CONFINEMENT: f32 = 8.0;
/// How fast the air of a row takes on the sideways speed of the room, per second.
const WIND_PULL: f32 = 1.5;
/// Drag on all motion, per second. Flames rise through the window in well under a
/// second and hardly feel it. It stops the slow eddies that span the window, which a
/// flow in two dimensions keeps feeding, from pulling the flames into one column.
const DRAG: f32 = 0.5;

/// Temperature rise of the gas as it leaves the wood above the embers.
const GAS_HEAT: f32 = 500.0;
/// Temperatures between which the fuel gas ignites, kelvin.
const IGNITION: (f32, f32) = (550.0, 850.0);
/// How fast lit fuel burns as air mixes in, per second.
const BURN_RATE: f32 = 3.0;
/// Temperature rise from burning a cell of pure fuel gas, kelvin.
const HEAT_OF_COMBUSTION: f32 = 4000.0;
/// Temperature rise of a burning flame sheet. Burning gas approaches it and does not
/// pass it: more fuel makes the flame larger, not hotter.
const FLAME_HEAT: f32 = 1350.0;
/// Fuel turns into soot where it is this hot, kelvin, at this rate per second.
const SOOTING: (f32, f32) = (1100.0, 1500.0);
const SOOT_RATE: f32 = 3.0;
/// Soot burns away where it is this hot, kelvin, at this rate per second, as long
/// as the fuel around it no longer takes all the air.
const SOOT_BURNING: (f32, f32) = (1100.0, 1450.0);
const SOOT_BURN_RATE: f32 = 6.0;
/// Glowing soot sheds heat as light, kelvin per second at 1000 K per unit soot.
const RADIATION: f32 = 1500.0;
/// Air from in front and behind mixes into the moving gas, per volume and second
/// for each m/s of its speed: a plume entrains through its faces at about a tenth of
/// its speed, over a bed about 0.2 m deep. The air dilutes the gas and adds its
/// volume. Without the volume every plume would draw all its air from the sides, and
/// the sides would pull neighboring flames into one. This is the base rate. The fire's
/// puffing swings it, see `side`, and the gusts and the folds of the air scale it, see
/// `Sim`. The folds raise it by about a fifth on average.
const ENTRAINMENT: f32 = 1.5;
/// Gas this much hotter than the room is half hot gas and half room air, kelvin.
const PLUME_HEAT: f32 = 100.0;
/// Heat, fuel, and soot diffuse through hot gas at about this rate, m²/s: the thermal
/// diffusivity of air near 1000 K. Transport alone mixes nothing where the gas
/// stands still, and there every cell would ignite and smoke on its own.
const DIFFUSIVITY: f32 = 2e-4;
/// Share of the expansion of heated gas that shows in the plane of the picture. The
/// rest swells the flame toward and away from the viewer.
const EXPANSION: f32 = 0.5;
/// Depth of the fire from front to back, meters. Air reaches it from the room in
/// front and behind as well as from the sides.
pub(crate) const DEPTH: f32 = 0.25;
/// Mean speed at which the chimney draws the gas up out of the top of the picture,
/// m/s: the strong end of the pull of a hearth's chimney. Much more, and the steady
/// stream calms the puffing of the flames.
const DRAW: f32 = 0.5;
/// Width of the narrowest throat, as a share of the width of the hearth.
const NARROWEST: f32 = 0.1;
/// A change of the chimney reaches the draft over this many steps: one second.
const DRAFT_EASE: u32 = 60;
/// V-cycles that solve the draft from nothing, to within 0.1 mm/s.
const DRAFT_CYCLES: usize = 10;

pub(crate) struct Sim {
    pub(crate) nx: usize,
    pub(crate) ny: usize,
    /// Cell size, meters.
    pub(crate) h: f32,
    /// Horizontal velocity on the vertical faces, (nx + 1) by ny.
    u: Vec<f32>,
    /// Vertical velocity on the horizontal faces, nx by (ny + 1).
    v: Vec<f32>,
    /// How freely air passes each face, 1 open and 0 a wall, laid out like `u` and `v`.
    open_u: Vec<f32>,
    open_v: Vec<f32>,
    /// 1 in cells of air, 0 in solid cells, which hold no gas.
    pub(crate) air: Vec<f32>,
    /// Solid cells next to air, with their neighbors of air. Before transport they
    /// take on the gas beside them, so gas that flows along a wall does not mix
    /// with the empty inside of the wall.
    pub(crate) rim: Vec<(usize, Vec<usize>)>,
    /// Temperature above ambient.
    pub(crate) heat: Vec<f32>,
    /// Share of the gas that is unburnt fuel.
    pub(crate) fuel: Vec<f32>,
    /// Soot carried by the gas, as a share of the depth of the fire: what the light
    /// passes through.
    pub(crate) soot: Vec<f32>,
    /// Share of the depth of the fire the gas has given up to room air drawn in from
    /// in front and behind, see `neck`. Room air, also past the edges, gives up none.
    thinned: Vec<f32>,
    /// Fuel burnt per second in the last step.
    pub(crate) burn: Vec<f32>,
    /// The fuel source map: volume of gas released per volume per second.
    pub(crate) release: Vec<f32>,
    /// How fast embers below bring the gas to their temperature, per second.
    pub(crate) embers: Vec<f32>,
    /// How strongly room air comes in through the front of the hearth before each
    /// column, as a share of its mean: the gusts at the opening. The draft, the air the
    /// gas entrains and the air that reaches the wood follow it.
    pub(crate) inflow: Vec<f32>,
    /// How strongly the air from in front and behind mixes into the gas of each cell, as a
    /// multiple of `ENTRAINMENT`: it folds in between the tongues of a flame.
    pub(crate) folds: Vec<f32>,
    /// Stream function of the stirring of restless air, at the cell corners,
    /// (nx + 1) by (ny + 1), in m²/s². Its curl is the force, so it adds no divergence.
    pub(crate) eddies: Vec<f32>,
    /// Air from in front and behind that mixes into the gas per volume and second for
    /// each m/s of its speed, and the share of the expansion of burning gas that shows
    /// in the plane of the grid. A slice from the front takes `ENTRAINMENT` and
    /// `EXPANSION`. A slice from the side takes no air across its plane and holds all
    /// of the expansion.
    entrainment: f32,
    expansion: f32,
    /// Air from in front and behind that the puffing of the fire draws into each cell
    /// of gas on top of its usual air, per volume and second, or holds back where it
    /// is negative.
    pub(crate) puffing: Vec<f32>,
    /// Volume the gas gains per volume per second: released by the bed, and
    /// expanded by the heat of burning.
    swell: Vec<f32>,
    pressure: Pressure,
    /// The chimney's draft at the faces, laid out like `u` and `v`: room air that the
    /// flue draws in through the open front and up through its throat. The gas moves
    /// with it as well as with its own flow. It eases toward the draft of `chimney`,
    /// which it reaches in `easing` steps. Meanwhile the top stays open over the
    /// throat of `opened`, the widest chimney the draft may still leave through.
    draft: [Vec<f32>; 2],
    drawing: [Vec<f32>; 2],
    chimney: f32,
    pub(crate) easing: u32,
    opened: f32,
    /// The draft and the gas's own flow together, laid out like `u` and `v`.
    moving: [Vec<f32>; 2],
    scratch_u: Vec<f32>,
    scratch_v: Vec<f32>,
    scratch: [Vec<f32>; 4],
    /// Where the air of each cell was one step ago, as an offset from the cell's
    /// middle, in cells.
    departed: Vec<(f32, f32)>,
}

impl Sim {
    /// An empty grid of `nx` by `ny` cells `h` meters wide, below a chimney as wide as
    /// `chimney` asks.
    pub(crate) fn new(nx: usize, ny: usize, h: f32, chimney: f32) -> Self {
        let cells = nx * ny;
        // The frame is a window onto a hearth that goes on past it, so the sides of
        // the grid are walls: the fire beyond them draws its own air from in front
        // and behind, and none comes along the bed from there.
        let mut open_u = vec![1.0; (nx + 1) * ny];
        for row in open_u.chunks_exact_mut(nx + 1) {
            row[0] = 0.0;
            row[nx] = 0.0;
        }
        let mut open_v = vec![0.0; nx * (ny + 1)];
        open_v[nx..ny * nx].fill(1.0);
        open_v[ny * nx..][throat(nx, chimney)].fill(1.0);
        let pressure = Pressure::new(nx, ny, &open_u, &open_v, h, DEPTH);
        let faces = || [vec![0.0; (nx + 1) * ny], vec![0.0; nx * (ny + 1)]];
        Self {
            nx,
            ny,
            h,
            u: vec![0.0; (nx + 1) * ny],
            v: vec![0.0; nx * (ny + 1)],
            open_u,
            open_v,
            air: vec![1.0; cells],
            rim: Vec::new(),
            heat: vec![0.0; cells],
            fuel: vec![0.0; cells],
            soot: vec![0.0; cells],
            thinned: vec![0.0; cells],
            burn: vec![0.0; cells],
            release: vec![0.0; cells],
            embers: vec![0.0; cells],
            inflow: vec![1.0; nx],
            folds: vec![1.0; cells],
            eddies: vec![0.0; (nx + 1) * (ny + 1)],
            entrainment: ENTRAINMENT,
            expansion: EXPANSION,
            puffing: vec![0.0; cells],
            swell: vec![0.0; cells],
            pressure,
            draft: faces(),
            drawing: faces(),
            chimney,
            easing: 0,
            opened: chimney,
            moving: faces(),
            scratch_u: vec![0.0; (nx + 1) * ny],
            scratch_v: vec![0.0; nx * (ny + 1)],
            scratch: std::array::from_fn(|_| vec![0.0; cells]),
            departed: vec![(0.0, 0.0); cells],
        }
    }

    /// The fire over a stretch of bed seen from the side: `nz` cells of `h` meters
    /// from the front of the hearth to the back, and `ny` up from the bed. Room air
    /// comes in from in front, from behind and from above. The bed burns on beside the
    /// stretch, so no air comes across the slice, nothing screens its pressure, and
    /// burning gas expands within it.
    pub(crate) fn side(nz: usize, ny: usize, h: f32) -> Self {
        let mut sim = Sim::new(nz, ny, h, 1.0);
        sim.open_u.fill(1.0);
        sim.open_v[ny * nz..].fill(1.0);
        sim.pressure = Pressure::new(nz, ny, &sim.open_u, &sim.open_v, h, f32::INFINITY);
        sim.entrainment = 0.0;
        sim.expansion = 1.0;
        sim
    }

    /// Air that comes in through the faces of column `front` and goes out through
    /// those of column `back` in row `j`, m/s: what the gas between them draws in.
    pub(crate) fn drawn_in(&self, j: usize, front: usize, back: usize) -> f32 {
        let row = &self.u[j * (self.nx + 1)..(j + 1) * (self.nx + 1)];
        row[front] - row[back]
    }

    /// The same fire on a grid of another size: every field is sampled at the same
    /// place in meters, measured from the middle of the floor.
    pub(crate) fn resampled(&self, nx: usize, ny: usize, h: f32) -> Self {
        let mut next = Sim::new(nx, ny, h, self.chimney);
        let d = self.dims();
        let scale = h / self.h;
        let shift_x = 0.5 * self.nx as f32 - 0.5 * nx as f32 * scale;
        // A point at (x, y) in the new grid's cell units sits here in the old one.
        let old = |x: f32, y: f32| (shift_x + x * scale, y * scale);
        for j in 0..ny {
            for i in 0..=nx {
                let (x, y) = old(i as f32, j as f32 + 0.5);
                next.u[j * (nx + 1) + i] = d.u(&self.u, x, y);
            }
        }
        for j in 1..=ny {
            for i in 0..nx {
                let (x, y) = old(i as f32 + 0.5, j as f32);
                next.v[j * nx + i] = d.v(&self.v, x, y);
            }
        }
        for j in 0..ny {
            for i in 0..nx {
                let (x, y) = old(i as f32 + 0.5, j as f32 + 0.5);
                let taps = d.cell(x, y);
                let k = j * nx + i;
                next.heat[k] = taps.of(&self.heat);
                next.fuel[k] = taps.of(&self.fuel);
                next.soot[k] = taps.of(&self.soot);
                next.thinned[k] = taps.of(&self.thinned);
                next.burn[k] = taps.of(&self.burn);
            }
        }
        // The new grid's walls stand where the old grid had air.
        next.close_walls();
        next
    }

    /// Keeps `share` of the heat, fuel and soot in `cells`.
    pub(crate) fn quench(&mut self, cells: &[usize], share: f32) {
        for &k in cells {
            self.heat[k] *= share;
            self.fuel[k] *= share;
            self.soot[k] *= share;
        }
    }

    /// Makes the marked cells solid: no air passes their faces and no gas stays in
    /// them. Air cut off from the top by solids counts as solid too.
    pub(crate) fn set_solid(&mut self, solid: &[bool]) {
        let (nx, ny) = (self.nx, self.ny);
        let sealed = sealed(nx, ny, solid);
        let same = self
            .air
            .iter()
            .zip(&sealed)
            .all(|(&air, &s)| s == (air == 0.0));
        let open = |i: usize, j: usize| if sealed[j * nx + i] { 0.0 } else { 1.0 };
        for j in 0..ny {
            for i in 0..=nx {
                let west = if i > 0 { open(i - 1, j) } else { 0.0 };
                let east = if i < nx { open(i, j) } else { 0.0 };
                self.open_u[j * (nx + 1) + i] = west * east;
            }
        }
        for j in 0..=ny {
            for i in 0..nx {
                let south = if j > 0 { open(i, j - 1) } else { 0.0 };
                let north = if j < ny { open(i, j) } else { 1.0 };
                self.open_v[j * nx + i] = south * north;
            }
        }
        for (k, air) in self.air.iter_mut().enumerate() {
            *air = open(k % nx, k / nx);
        }
        self.rim = (0..nx * ny)
            .filter(|&k| sealed[k])
            .map(|k| {
                let (i, j) = (k % nx, k / nx);
                let neighbors = [
                    (i > 0).then(|| k - 1),
                    (i + 1 < nx).then(|| k + 1),
                    (j > 0).then(|| k - nx),
                    (j + 1 < ny).then(|| k + nx),
                ];
                let air = neighbors.into_iter().flatten().filter(|&n| !sealed[n]);
                (k, air.collect::<Vec<_>>())
            })
            .filter(|(_, air)| !air.is_empty())
            .collect();
        for field in [
            &mut self.heat,
            &mut self.fuel,
            &mut self.soot,
            &mut self.burn,
        ] {
            for (x, air) in field.iter_mut().zip(&self.air) {
                *x *= air;
            }
        }
        self.release.fill(0.0);
        self.embers.fill(0.0);
        if same && self.easing > 0 {
            // The draft of the same wood still holds, so a change of the chimney under
            // way goes on as it was.
            self.open_top(self.opened);
        } else {
            self.set_chimney(self.chimney, true);
        }
    }

    /// Lets the chimney draw through a throat as wide as `chimney` asks, 0 to 1. The
    /// top of the picture is open over the throat and closed elsewhere, for the gas
    /// as for the draft. The draft changes over `DRAFT_EASE`, or `at_once`.
    pub(crate) fn set_chimney(&mut self, chimney: f32, at_once: bool) {
        if chimney == self.chimney && !at_once {
            return;
        }
        self.chimney = chimney;
        self.drawing = self.draw(throat(self.nx, chimney));
        if at_once {
            self.draft.clone_from(&self.drawing);
            self.easing = 0;
            self.open_top(chimney);
        } else {
            self.easing = DRAFT_EASE;
            // A narrower throat closes only once the draft there has eased away.
            self.open_top(chimney.max(self.opened));
        }
    }

    /// Opens the top of the picture over the throat of a chimney as wide as `chimney`
    /// asks and closes it elsewhere.
    fn open_top(&mut self, chimney: f32) {
        let (nx, ny) = (self.nx, self.ny);
        let throat = throat(nx, chimney);
        for (i, open) in self.open_v[ny * nx..].iter_mut().enumerate() {
            *open = if throat.contains(&i) {
                self.air[(ny - 1) * nx + i]
            } else {
                0.0
            };
        }
        self.opened = chimney;
        self.close_walls();
        self.pressure = Pressure::new(nx, ny, &self.open_u, &self.open_v, self.h, DEPTH);
    }

    /// Stops the gas's own flow through every closed face. The draft passes none, as
    /// `draw` makes it.
    fn close_walls(&mut self) {
        for (u, open) in self.u.iter_mut().zip(&self.open_u) {
            *u *= open;
        }
        for (v, open) in self.v.iter_mut().zip(&self.open_v) {
            *v *= open;
        }
    }

    /// The draft of a chimney with this `throat`: the flow of room air that enters the
    /// hearth through its open front, most of it low down, goes around the logs, and
    /// leaves through the throat at the top of the picture, evenly over its width. Its
    /// speed there is `DRAW` on average over the width of the hearth. Most of this air
    /// passes the flames, in front of them and behind: a chimney draws far more air
    /// than a fire burns. So it mixes into the gas only as the gas's own motion
    /// entrains it, see `react`.
    fn draw(&self, throat: Range<usize>) -> [Vec<f32>; 2] {
        let (nx, ny, h) = (self.nx, self.ny, self.h);
        let [mut u, mut v] = [vec![0.0; (nx + 1) * ny], vec![0.0; nx * (ny + 1)]];
        let width = throat.len();
        v[ny * nx..][throat].fill(DRAW * nx as f32 / width as f32);
        // The draft passes no wall and no log, and leaves through the throat at the
        // flow set above.
        let mut open_v = self.open_v.clone();
        open_v[ny * nx..].fill(0.0);
        // Room air comes in under the hot gas, so the lower the more of it, and none
        // at the top.
        let mut inflow: Vec<f32> = (0..nx * ny)
            .map(|k| self.air[k] * (1.0 - ((k / nx) as f32 + 0.5) / ny as f32))
            .collect();
        let scale = DRAW * nx as f32 / (h * inflow.iter().sum::<f32>());
        for x in &mut inflow {
            *x *= scale;
        }
        // The draft moves the air in front of the picture and behind it alike, so
        // none of it passes in or out there: no depth screens it.
        let open_u = &self.open_u;
        let mut solver = Pressure::new(nx, ny, open_u, &open_v, h, f32::INFINITY);
        solver.project(&mut u, &mut v, &inflow, h, open_u, &open_v, DRAFT_CYCLES);
        [u, v]
    }

    pub(crate) fn step(&mut self, weather: &Weather) {
        // Only a timed build tells the views apart: without timers the passes name nothing.
        #[cfg(feature = "profile")]
        let passes = match self.pressure.screens() {
            true => &profile::FRONT,
            false => &profile::SIDE,
        };
        #[cfg(not(feature = "profile"))]
        let passes = &profile::FRONT;
        let timer = span(passes.easing);
        if self.easing > 0 {
            let share = 1.0 / self.easing as f32;
            for (now, aim) in self.draft.iter_mut().zip(&self.drawing) {
                for (x, &to) in now.iter_mut().zip(aim) {
                    *x += share * (to - *x);
                }
            }
            self.easing -= 1;
            if self.easing == 0 && self.opened != self.chimney {
                self.open_top(self.chimney);
            }
        }
        drop(timer);
        {
            let _t = span(passes.advect);
            self.advect();
        }
        {
            let _t = span(passes.diffuse);
            self.diffuse();
        }
        {
            let _t = span(passes.react);
            self.react();
        }
        {
            let _t = span(passes.lift);
            self.lift();
        }
        {
            let _t = span(passes.confine);
            self.confine(CONFINEMENT);
        }
        {
            let _t = span(passes.blow);
            self.blow(weather.wind);
        }
        let timer = span(passes.drag);
        let keep = 1.0 - DRAG * DT;
        for x in self.u.iter_mut().chain(self.v.iter_mut()) {
            *x *= keep;
        }
        drop(timer);
        {
            let _t = span(passes.stir);
            self.stir();
        }
        {
            let _t = span(passes.walls);
            self.close_walls();
        }
        let timer = span(passes.pressure);
        #[cfg(feature = "profile")]
        self.pressure.time_levels(&passes.levels);
        self.pressure.project(
            &mut self.u,
            &mut self.v,
            &self.swell,
            self.h,
            &self.open_u,
            &self.open_v,
            pressure::CYCLES,
        );
        drop(timer);
        if self.pressure.screens() {
            {
                let _t = span(passes.neck);
                self.neck();
            }
        }
    }

    /// The gas narrows across the depth of the fire where the pressure in the slice
    /// draws room air in from in front and behind, as a flame necks where it speeds
    /// up. It widens again, up to the whole depth, where the pressure pushes gas out
    /// there. Either way it keeps its own heat and fuel, and the soot the light passes
    /// through narrows and widens with it. The room air drawn in stays room air.
    fn neck(&mut self) {
        let drawn = &mut self.scratch[0];
        self.pressure.drawn_in(self.h, drawn);
        for (k, &drawn) in drawn.iter().enumerate() {
            let th = self.heat[k];
            let x = th / (th + PLUME_HEAT) * drawn * DT;
            let d = 1.0 - self.thinned[k];
            let r = if x > 0.0 { 1.0 / (1.0 + x) } else { 1.0 - x };
            let r = r.min(1.0 / d);
            self.thinned[k] = 1.0 - (d * r).max(THINNEST);
            self.soot[k] *= r;
        }
    }

    fn dims(&self) -> Dims {
        Dims {
            nx: self.nx,
            ny: self.ny,
        }
    }

    /// Semi-Lagrangian transport of the velocity and of every cell field. Each cell is
    /// traced back once, and each face departs from the mean of its two cells'
    /// departures.
    fn advect(&mut self) {
        for field in [
            &mut self.heat,
            &mut self.fuel,
            &mut self.soot,
            &mut self.thinned,
        ] {
            for (k, air) in &self.rim {
                field[*k] = air.iter().map(|&n| field[n]).sum::<f32>() / air.len() as f32;
            }
        }
        let (d, nx, ny) = (self.dims(), self.nx, self.ny);
        let c = DT / self.h;
        // The gusts at the opening strengthen and weaken the draft column by column.
        let inflow = &self.inflow;
        let across = |i: usize| between(inflow, i);
        let [moving_u, moving_v] = &mut self.moving;
        let [draft_u, draft_v] = &self.draft;
        let rows = moving_u
            .chunks_exact_mut(nx + 1)
            .zip(self.u.chunks_exact(nx + 1));
        for ((moving, own), draft) in rows.zip(draft_u.chunks_exact(nx + 1)) {
            for (i, ((x, &a), &b)) in moving.iter_mut().zip(own).zip(draft).enumerate() {
                *x = a + across(i) * b;
            }
        }
        let rows = moving_v.chunks_exact_mut(nx).zip(self.v.chunks_exact(nx));
        for ((moving, own), draft) in rows.zip(draft_v.chunks_exact(nx)) {
            for (((x, &a), &b), &f) in moving.iter_mut().zip(own).zip(draft).zip(inflow) {
                *x = a + f * b;
            }
        }
        // The gas moves with the draft, but only its own flow is carried along.
        let [u, v] = &self.moving;
        let (u, v): (&[f32], &[f32]) = (u, v);
        let (own_u, own_v): (&[f32], &[f32]) = (&self.u, &self.v);
        let mut speed = vec![(0.0, 0.0); nx];
        for (j, row) in self.departed.chunks_exact_mut(nx).enumerate() {
            let across = &u[j * (nx + 1)..(j + 1) * (nx + 1)];
            let (below, above) = (&v[j * nx..(j + 1) * nx], &v[(j + 1) * nx..(j + 2) * nx]);
            for (i, p) in row.iter_mut().enumerate() {
                *p = (
                    0.5 * (across[i] + across[i + 1]),
                    0.5 * (below[i] + above[i]),
                );
            }
            d.trace(c, u, v, (0.5, j as u32 as f32 + 0.5), row, &mut speed);
            for (i, p) in row.iter_mut().enumerate() {
                *p = (p.0 - (i as u32 as f32 + 0.5), p.1 - (j as u32 as f32 + 0.5));
            }
        }
        let departed = &self.departed;
        for (j, out) in self.scratch_u.chunks_exact_mut(nx + 1).enumerate() {
            let row = &departed[j * nx..(j + 1) * nx];
            let y = j as u32 as f32 + 0.5;
            for (i, out) in out.iter_mut().enumerate() {
                let (l, r) = (row[i.saturating_sub(1)], row[i.min(nx - 1)]);
                let x = i as u32 as f32;
                *out = d.u(own_u, x + 0.5 * (l.0 + r.0), y + 0.5 * (l.1 + r.1));
            }
        }
        for (j, out) in self.scratch_v.chunks_exact_mut(nx).enumerate().skip(1) {
            let below = &departed[(j - 1) * nx..j * nx];
            let above = &departed[j.min(ny - 1) * nx..(j.min(ny - 1) + 1) * nx];
            let y = j as u32 as f32;
            for (i, (out, (b, a))) in out.iter_mut().zip(below.iter().zip(above)).enumerate() {
                let x = i as u32 as f32 + 0.5;
                *out = d.v(own_v, x + 0.5 * (b.0 + a.0), y + 0.5 * (b.1 + a.1));
            }
        }
        let fields: [&[f32]; 4] = [&self.heat, &self.fuel, &self.soot, &self.thinned];
        let [heat, fuel, soot, thinned] = &mut self.scratch;
        for (j, row) in departed.chunks_exact(nx).enumerate() {
            let y = j as u32 as f32 + 0.5;
            for (i, &(dx, dy)) in row.iter().enumerate() {
                let taps = d.cell(i as u32 as f32 + 0.5 + dx, y + dy);
                let k = j * nx + i;
                heat[k] = taps.of(fields[0]);
                fuel[k] = taps.of(fields[1]);
                soot[k] = taps.of(fields[2]);
                thinned[k] = taps.of(fields[3]);
            }
        }
        std::mem::swap(&mut self.u, &mut self.scratch_u);
        std::mem::swap(&mut self.v, &mut self.scratch_v);
        std::mem::swap(&mut self.heat, &mut self.scratch[0]);
        std::mem::swap(&mut self.fuel, &mut self.scratch[1]);
        std::mem::swap(&mut self.soot, &mut self.scratch[2]);
        std::mem::swap(&mut self.thinned, &mut self.scratch[3]);
    }

    /// Heat, fuel, and soot spread to the neighboring cells of air.
    fn diffuse(&mut self) {
        let (nx, ny) = (self.nx, self.ny);
        // Explicit diffusion is stable below a quarter per step. Grids that fine see
        // the gas move further than a cell per step anyway.
        let rate = (DIFFUSIVITY * DT / (self.h * self.h)).min(0.2);
        let air: &[f32] = &self.air;
        for (field, out) in [&mut self.heat, &mut self.fuel, &mut self.soot]
            .into_iter()
            .zip(&mut self.scratch)
        {
            let f: &[f32] = field;
            // Inside the grid each cell has all four neighbors, so its rows run without
            // a test per cell.
            let m = nx - 2;
            fn run(a: &[f32], from: usize, m: usize) -> &[f32] {
                &a[from..from + m]
            }
            for j in 1..ny - 1 {
                let k = j * nx + 1;
                let at = |a, from| run(a, from, m);
                let (c, w, e) = (at(f, k), at(f, k - 1), at(f, k + 1));
                let (s, n) = (at(f, k - nx), at(f, k + nx));
                let (ac, aw, ae) = (at(air, k), at(air, k - 1), at(air, k + 1));
                let (a_s, an) = (at(air, k - nx), at(air, k + nx));
                for (i, o) in out[k..k + m].iter_mut().enumerate() {
                    let mut flow = 0.0;
                    flow += aw[i] * (w[i] - c[i]);
                    flow += ae[i] * (e[i] - c[i]);
                    flow += a_s[i] * (s[i] - c[i]);
                    flow += an[i] * (n[i] - c[i]);
                    *o = c[i] + rate * ac[i] * flow;
                }
            }
            // The cells along the walls, the floor and the top, with the neighbors
            // they have.
            let rows = (0..nx).flat_map(|i| [(i, 0), (i, ny - 1)]);
            let columns = (1..ny - 1).flat_map(|j| [(0, j), (nx - 1, j)]);
            for (i, j) in rows.chain(columns) {
                let k = j * nx + i;
                let at = |n: usize| air[n] * (f[n] - f[k]);
                let mut flow = 0.0;
                if i > 0 {
                    flow += at(k - 1);
                }
                if i + 1 < nx {
                    flow += at(k + 1);
                }
                if j > 0 {
                    flow += at(k - nx);
                }
                if j + 1 < ny {
                    flow += at(k + nx);
                }
                out[k] = f[k] + rate * air[k] * flow;
            }
            std::mem::swap(field, out);
        }
    }

    /// Gas leaves the bed, ignites, burns, makes soot, glows, and cools.
    fn react(&mut self) {
        let (nx, ny) = (self.nx, self.ny);
        let speed = &mut self.scratch[0];
        for j in 0..ny {
            for i in 0..nx {
                let u = 0.5 * (self.u[j * (nx + 1) + i] + self.u[j * (nx + 1) + i + 1]);
                let v = 0.5 * (self.v[j * nx + i] + self.v[(j + 1) * nx + i]);
                let k = j * nx + i;
                speed[k] = (u * u + v * v).sqrt() * self.inflow[i] * self.folds[k];
            }
        }
        burn_cells(
            &mut self.heat,
            &mut self.fuel,
            &mut self.soot,
            &mut self.thinned,
            &mut self.burn,
            &mut self.swell,
            &self.release,
            &self.embers,
            &self.air,
            &self.scratch[0],
            &self.puffing,
            (self.entrainment, self.expansion),
        );
    }

    /// Hot gas is lighter than the air around it and rises. The lift on a volume is
    /// gravity times the density it lacks, and the hot gas it lifts weighs T_room / T
    /// of room air, so it accelerates at gravity times (T - T_room) / T_room. Flames
    /// then rise and puff at the speeds and rates measured on real fires. Gas that
    /// fills only part of the depth lifts the slice only that much.
    fn lift(&mut self) {
        let (nx, ny) = (self.nx, self.ny);
        let accel = DT * GRAVITY;
        for j in 1..=ny {
            let (low, high) = ((j - 1) * nx, j.min(ny - 1) * nx);
            let (heat, thinned) = (&self.heat, &self.thinned);
            let lifted = |k: usize| heat[k] * (1.0 - thinned[k]);
            for (i, v) in self.v[j * nx..(j + 1) * nx].iter_mut().enumerate() {
                let th = 0.5 * (lifted(low + i) + lifted(high + i));
                *v += accel * th / AMBIENT;
            }
        }
    }

    /// Vorticity confinement: spins up the eddies of the hot gas to make up for
    /// numerical damping.
    fn confine(&mut self, strength: f32) {
        let (nx, ny, h) = (self.nx, self.ny, self.h);
        let [cu, cv, curl, _] = &mut self.scratch;
        for j in 0..ny {
            for i in 0..nx {
                let k = j * nx + i;
                cu[k] = 0.5 * (self.u[j * (nx + 1) + i] + self.u[j * (nx + 1) + i + 1]);
                cv[k] = 0.5 * (self.v[j * nx + i] + self.v[(j + 1) * nx + i]);
            }
        }
        let inv = 0.5 / h;
        curl.fill(0.0);
        for j in 1..ny - 1 {
            for i in 1..nx - 1 {
                let k = j * nx + i;
                curl[k] = ((cv[k + 1] - cv[k - 1]) - (cu[k + nx] - cu[k - nx])) * inv;
            }
        }
        // The force on each cell, in the buffers that held the cell velocities.
        let (fx, fy) = (cu, cv);
        fx.fill(0.0);
        fy.fill(0.0);
        let gain = strength * h;
        for j in 2..ny - 2 {
            for i in 2..nx - 2 {
                let k = j * nx + i;
                let gx = curl[k + 1].abs() - curl[k - 1].abs();
                let gy = curl[k + nx].abs() - curl[k - nx].abs();
                let len = (gx * gx + gy * gy).sqrt() + 1e-6;
                let hot = self.heat[k] / (self.heat[k] + PLUME_HEAT);
                fx[k] = hot * gain * gy / len * curl[k];
                fy[k] = -hot * gain * gx / len * curl[k];
            }
        }
        for j in 0..ny {
            for i in 1..nx {
                let k = j * nx + i;
                self.u[j * (nx + 1) + i] += DT * 0.5 * (fx[k - 1] + fx[k]);
            }
        }
        for j in 1..ny {
            for i in 0..nx {
                let k = j * nx + i;
                self.v[j * nx + i] += DT * 0.5 * (fy[k - nx] + fy[k]);
            }
        }
    }

    /// Restless air pushes the gas around: the curl of the eddies' stream function.
    fn stir(&mut self) {
        let (nx, ny) = (self.nx, self.ny);
        let gain = DT / self.h;
        let psi = &self.eddies;
        for j in 0..ny {
            let (low, high) = (&psi[j * (nx + 1)..], &psi[(j + 1) * (nx + 1)..]);
            let u = &mut self.u[j * (nx + 1)..(j + 1) * (nx + 1)];
            for i in 0..=nx {
                u[i] += gain * (high[i] - low[i]);
            }
        }
        for j in 1..ny {
            let row = &psi[j * (nx + 1)..(j + 1) * (nx + 1)];
            let v = &mut self.v[j * nx..(j + 1) * nx];
            for i in 0..nx {
                v[i] -= gain * (row[i + 1] - row[i]);
            }
        }
    }

    /// The room's air drifts sideways. Each row is nudged as a whole toward the wind
    /// at its height, which leaves its eddies alone and adds no divergence.
    fn blow(&mut self, wind: [f32; 2]) {
        let row_len = self.nx + 1;
        for (j, row) in self.u.chunks_exact_mut(row_len).enumerate() {
            let height = (j as f32 + 0.5) / self.ny as f32;
            let target = wind[0] + (wind[1] - wind[0]) * height;
            let mean = row.iter().sum::<f32>() / row_len as f32;
            let push = DT * WIND_PULL * (target - mean);
            for u in row {
                *u += push;
            }
        }
    }

    /// Temperature rise, the gas's sideways and upward speed with the draft, and soot
    /// at a point `x` meters from the middle and `y` meters above the floor.
    pub(crate) fn sample(&self, x: f32, y: f32) -> (f32, [f32; 2], f32) {
        let d = self.dims();
        let (x, y) = (x / self.h + 0.5 * self.nx as f32, y / self.h);
        let taps = d.cell(x, y);
        // The draft with the gusts, face by face, as it moves the gas.
        let (nx, inflow) = (self.nx, &self.inflow);
        let [du, dv] = &self.draft;
        let draft = [
            d.u_taps(x, y).of_by(du, |k| between(inflow, k % (nx + 1))),
            d.v_taps(x, y).of_by(dv, |k| inflow[k % nx]),
        ];
        let flow = [d.u(&self.u, x, y) + draft[0], d.v(&self.v, x, y) + draft[1]];
        (taps.of(&self.heat), flow, taps.of(&self.soot))
    }

    /// Velocity of the gas, its own flow with the draft, at a point `x` meters from
    /// the middle and `y` meters above the floor, m/s.
    pub(crate) fn velocity(&self, x: f32, y: f32) -> [f32; 2] {
        self.sample(x, y).1
    }

    /// How far gas `heat` kelvin over the room burns above the heat the embers give it,
    /// from 0 to 1 for a flame at its full heat.
    pub(crate) fn flaming(heat: f32) -> f32 {
        ((heat - GAS_HEAT) * (1.0 / (FLAME_HEAT - GAS_HEAT))).clamp(0.0, 1.0)
    }

    /// Speed of the chimney's draft through cell `k`, with the gusts, m/s.
    pub(crate) fn draft_speed(&self, k: usize) -> f32 {
        let (nx, [du, dv]) = (self.nx, &self.draft);
        let (i, j) = (k % nx, k / nx);
        let u = 0.5 * (du[j * (nx + 1) + i] + du[j * (nx + 1) + i + 1]);
        let v = 0.5 * (dv[j * nx + i] + dv[(j + 1) * nx + i]);
        (u * u + v * v).sqrt() * self.inflow[i]
    }

    /// Sets the whole flow blowing sideways at `u` m/s.
    #[cfg(test)]
    pub(crate) fn set_wind(&mut self, u: f32) {
        self.u.fill(u);
        self.v.fill(0.0);
        for draft in &mut self.draft {
            draft.fill(0.0);
        }
    }

    /// The speeds at the faces: the gas's own flow, then the draft.
    #[cfg(test)]
    pub(crate) fn velocities(&self) -> impl Iterator<Item = f32> + '_ {
        let [du, dv] = &self.draft;
        self.u.iter().chain(&self.v).chain(du).chain(dv).copied()
    }

    /// The fastest flow through a closed face, the gas's own with the draft, m/s.
    #[cfg(test)]
    pub(crate) fn leak(&self) -> f32 {
        let [du, dv] = &self.draft;
        let u = self.u.iter().zip(du).zip(&self.open_u);
        let v = self.v.iter().zip(dv).zip(&self.open_v);
        u.chain(v)
            .filter(|&(_, &open)| open == 0.0)
            .fold(0.0, |m: f32, ((own, draft), _)| m.max((own + draft).abs()))
    }

    #[cfg(test)]
    pub(crate) fn max_divergence(&mut self) -> f32 {
        self.pressure.max_residual()
    }
}

/// The cells' part of `Sim::react`. Each field comes in on its own, so the compiler
/// knows that none overlaps another and burns several cells at once.
#[allow(clippy::too_many_arguments)]
fn burn_cells(
    heat: &mut [f32],
    fuel: &mut [f32],
    soot: &mut [f32],
    thinned: &mut [f32],
    burn: &mut [f32],
    swell: &mut [f32],
    release: &[f32],
    embers: &[f32],
    air: &[f32],
    speed: &[f32],
    puffing: &[f32],
    (entrainment, expansion): (f32, f32),
) {
    let n = heat.len();
    let (fuel, soot, thinned) = (&mut fuel[..n], &mut soot[..n], &mut thinned[..n]);
    let (burn, swell) = (&mut burn[..n], &mut swell[..n]);
    let (release, embers, air) = (&release[..n], &embers[..n], &air[..n]);
    let (speed, puffing) = (&speed[..n], &puffing[..n]);
    for k in 0..n {
        let (mut th, mut f, mut s) = (heat[k], fuel[k], soot[k]);
        let mut d = 1.0 - thinned[k];

        // Gas from the wood, and the embers' heat. Neither cools a flame that
        // already burns: seen from the front, the burning sheath hides the
        // fresh gas inside it. A cell full of fresh gas takes no more.
        let fresh = release[k] * DT / (1.0 + release[k] * DT);
        f += fresh * (1.0 - f);
        s -= fresh * s;
        d += fresh * (1.0 - d);
        th += fresh * (GAS_HEAT - th).max(0.0);
        th += (embers[k] * DT).min(1.0) * (GAS_HEAT - th).max(0.0);

        let rate = BURN_RATE * DT * smoothstep(IGNITION, AMBIENT + th);
        let burned = f * rate / (1.0 + rate);
        f -= burned;
        let near = (th / FLAME_HEAT).min(1.0);
        let heated = HEAT_OF_COMBUSTION * burned * (1.0 - near * near * near);
        th += heated;
        let plume = th / (th + PLUME_HEAT);
        let entrained = (entrainment * speed[k] + puffing[k]).max(0.0);
        swell[k] = air[k]
            * (release[k] + d * expansion * heated / (DT * (AMBIENT + th)) + entrained * plume);

        let t = AMBIENT + th;
        let formed = f * (SOOT_RATE * DT * smoothstep(SOOTING, t)).min(1.0);
        f -= formed;
        s += d * formed;
        s -= s * (SOOT_BURN_RATE * DT * (1.0 - f) * smoothstep(SOOT_BURNING, t)).min(1.0);

        let glow = (t * 1e-3) * (t * 1e-3);
        th -= RADIATION * DT * s / d * (glow * glow - 0.0081);

        let keep = (1.0 - (entrained * DT).min(0.5)) * air[k];
        heat[k] = (th * keep).clamp(0.0, MAX_HEAT);
        fuel[k] = (f * keep).clamp(0.0, 1.0);
        soot[k] = (s * keep).clamp(0.0, 1.0);
        thinned[k] = 1.0 - d;
        burn[k] = air[k] * d * burned / DT;
    }
}

/// Grid size, for sampling the fields at points given in cell units, with the origin
/// at the bottom left corner of the grid.
#[derive(Clone, Copy)]
struct Dims {
    nx: usize,
    ny: usize,
}

impl Dims {
    fn u(self, u: &[f32], x: f32, y: f32) -> f32 {
        self.u_taps(x, y).of(u)
    }

    fn v(self, v: &[f32], x: f32, y: f32) -> f32 {
        self.v_taps(x, y).of(v)
    }

    fn u_taps(self, x: f32, y: f32) -> Taps {
        Taps::new(x, y - 0.5, self.nx + 1, self.ny)
    }

    fn v_taps(self, x: f32, y: f32) -> Taps {
        Taps::new(x - 0.5, y, self.nx, self.ny + 1)
    }

    fn cell(self, x: f32, y: f32) -> Taps {
        Taps::new(x - 0.5, y - 0.5, self.nx, self.ny)
    }

    /// Where the air at points of a row was one step ago: two half steps back along the
    /// flow, each by the midpoint rule, the second starting from the velocity the first
    /// found at its midpoint. The points lie one cell apart from `(x, y)`, and `row`
    /// holds the velocity at each on entry and where it traces back to on return.
    /// `c` converts a velocity to cells per step, and `speed` holds a row's velocities
    /// between the halves. Each stage runs over the whole row before the next, so the
    /// points need not wait on each other.
    ///
    /// In the flames the gas moves several cells a step, and its speed changes across a
    /// few. One midpoint step over the whole step then lands off the path, and the
    /// velocity carried along the edges of the flames picks up errors cell by cell, which
    /// roll up into chains of small eddies about a step's travel apart: beads up the
    /// flames.
    fn trace(
        self,
        c: f32,
        u: &[f32],
        v: &[f32],
        (x, y): (f32, f32),
        row: &mut [(f32, f32)],
        speed: &mut [(f32, f32)],
    ) {
        // Small counts convert to floats in one instruction through u32.
        let at = |i: usize| x + i as u32 as f32;
        let (half, quarter) = (0.5 * c, 0.25 * c);
        for (i, p) in row.iter_mut().enumerate() {
            *p = (at(i) - quarter * p.0, y - quarter * p.1);
        }
        for (i, (p, s)) in row.iter_mut().zip(speed.iter_mut()).enumerate() {
            let (mx, my) = *p;
            *s = (self.u(u, mx, my), self.v(v, mx, my));
            *p = (at(i) - half * s.0, y - half * s.1);
        }
        for (p, s) in row.iter_mut().zip(speed.iter()) {
            let (mx, my) = (p.0 - quarter * s.0, p.1 - quarter * s.1);
            *p = (
                p.0 - half * self.u(u, mx, my),
                p.1 - half * self.v(v, mx, my),
            );
        }
    }
}

/// The gusts at the vertical faces of column `i`, between the columns of `inflow`.
fn between(inflow: &[f32], i: usize) -> f32 {
    0.5 * (inflow[i.saturating_sub(1)] + inflow[i.min(inflow.len() - 1)])
}

/// The columns of the throat of a chimney as wide as `chimney` asks, 0 to 1, over
/// the middle of `nx` columns: at least the middle two.
fn throat(nx: usize, chimney: f32) -> Range<usize> {
    let half = 0.5 * nx as f32 * (NARROWEST + (1.0 - NARROWEST) * chimney);
    let first = (0.5 * nx as f32 - half - 0.5).ceil().max(0.0) as usize;
    let first = first.min((nx / 2).saturating_sub(1));
    first..nx - first
}

fn smoothstep((lo, hi): (f32, f32), x: f32) -> f32 {
    let t = ((x - lo) / (hi - lo)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// The four grid points around a sample point and their bilinear weights. Beyond
/// the sides and the top every field is 0: no air crosses the walls, and above the
/// throat lies still air at room temperature. Below the floor, fields keep their
/// value at the floor.
#[derive(Clone, Copy)]
struct Taps {
    k: [usize; 4],
    w: [f32; 4],
}

impl Taps {
    /// `gx` and `gy` count grid points from the first one, of `w` by `h`.
    fn new(gx: f32, gy: f32, w: usize, h: usize) -> Self {
        if gx >= 0.0 && gy >= 0.0 && gx < (w - 1) as f32 && gy < (h - 1) as f32 {
            // SAFETY: both are finite, at least 0 and below the grid's size, which is
            // far below i32::MAX (the front grid is capped at 52,000 cells, a side
            // slice is 40x36), so they fit an i32. A checked cast costs a fifth of the
            // transport.
            let (i0, j0): (i32, i32) = unsafe { (gx.to_int_unchecked(), gy.to_int_unchecked()) };
            let (fx, fy) = (gx - i0 as f32, gy - j0 as f32);
            let k = j0 as usize * w + i0 as usize;
            return Self {
                k: [k, k + 1, k + w, k + w + 1],
                w: [
                    (1.0 - fx) * (1.0 - fy),
                    fx * (1.0 - fy),
                    (1.0 - fx) * fy,
                    fx * fy,
                ],
            };
        }
        let gx = gx.clamp(-1.0, w as f32);
        let gy = gy.clamp(0.0, h as f32);
        // Truncation is the floor here, as neither can be below -1, and it is far
        // cheaper than a call to floor on the baseline x86-64 target.
        let i0 = (gx + 1.0) as isize - 1;
        let j0 = gy as isize;
        let (fx, fy) = (gx - i0 as f32, gy - j0 as f32);
        let inside = |i: isize, n: usize| if (i as usize) < n { 1.0 } else { 0.0 };
        let (wx0, wx1) = ((1.0 - fx) * inside(i0, w), fx * inside(i0 + 1, w));
        let (wy0, wy1) = ((1.0 - fy) * inside(j0, h), fy * inside(j0 + 1, h));
        let col = |i: isize| i.clamp(0, w as isize - 1) as usize;
        let row = |j: isize| j.min(h as isize - 1) as usize * w;
        let (c0, c1, r0, r1) = (col(i0), col(i0 + 1), row(j0), row(j0 + 1));
        Self {
            k: [r0 + c0, r0 + c1, r1 + c0, r1 + c1],
            w: [wx0 * wy0, wx1 * wy0, wx0 * wy1, wx1 * wy1],
        }
    }

    /// The field `f` with each sample scaled by `by` of its index.
    fn of_by(&self, f: &[f32], by: impl Fn(usize) -> f32) -> f32 {
        (0..4)
            .map(|n| self.w[n] * f[self.k[n]] * by(self.k[n]))
            .sum()
    }

    fn of(&self, f: &[f32]) -> f32 {
        self.w[0] * f[self.k[0]]
            + self.w[1] * f[self.k[1]]
            + self.w[2] * f[self.k[2]]
            + self.w[3] * f[self.k[3]]
    }
}

/// The cells no air reaches once `solid` is laid: the solid cells, and air cut off
/// from the top by them. The sides and the floor are walls, so air that the wood
/// traps against them has no way out to the chimney.
pub(crate) fn sealed(nx: usize, ny: usize, solid: &[bool]) -> Vec<bool> {
    let mut sealed = vec![true; nx * ny];
    let mut todo: Vec<usize> = ((ny - 1) * nx..ny * nx).filter(|&k| !solid[k]).collect();
    for &k in &todo {
        sealed[k] = false;
    }
    while let Some(k) = todo.pop() {
        let (i, j) = (k % nx, k / nx);
        let neighbors = [
            (i > 0).then(|| k - 1),
            (i + 1 < nx).then(|| k + 1),
            (j > 0).then(|| k - nx),
            (j + 1 < ny).then(|| k + nx),
        ];
        for n in neighbors.into_iter().flatten() {
            if sealed[n] && !solid[n] {
                sealed[n] = false;
                todo.push(n);
            }
        }
    }
    sealed
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A change of the chimney reaches the draft evenly over a second, with no jump.
    #[test]
    fn a_chimney_change_eases_the_draft() {
        let (nx, ny) = (64, 48);
        let h = 0.8 / ny as f32;
        let still = Weather {
            release: 0.0,
            wind: [0.0; 2],
            unrest: 0.0,
            flaming: 1.0,
        };
        let points = [(-0.3, 0.1), (0.3, 0.3), (-0.2, 0.5), (0.25, 0.78)];
        let flow = |sim: &Sim| points.map(|(x, y)| sim.velocity(x, y));
        let drawing = |chimney| {
            let mut sim = Sim::new(nx, ny, h, chimney);
            sim.set_chimney(chimney, true);
            sim
        };
        let target = flow(&drawing(0.0));
        let mut sim = drawing(1.0);
        let start = flow(&sim);
        sim.set_chimney(0.0, false);
        let mut last = start;
        for n in 0..60 {
            sim.step(&still);
            let now = flow(&sim);
            for p in 0..points.len() {
                for axis in 0..2 {
                    let whole = (target[p][axis] - start[p][axis]).abs();
                    let step = (now[p][axis] - last[p][axis]).abs();
                    assert!(
                        step <= 1.5 * whole / 60.0 + 1e-4,
                        "step {n}, point {p}: {step} m/s of {whole}"
                    );
                }
            }
            last = now;
        }
        for (now, aim) in last.iter().flatten().zip(target.iter().flatten()) {
            assert!(
                (now - aim).abs() < 1e-4,
                "the draft is {now} m/s, not {aim}"
            );
        }
    }

    /// Laying the same wood again, as narrowing the spread does while the old logs
    /// still lie, leaves a chimney change under way to ease on.
    #[test]
    fn the_same_wood_keeps_a_chimney_change_easing() {
        let (nx, ny) = (64, 48);
        let still = Weather {
            release: 0.0,
            wind: [0.0; 2],
            unrest: 0.0,
            flaming: 1.0,
        };
        let mut sim = Sim::new(nx, ny, 0.8 / ny as f32, 1.0);
        sim.set_chimney(1.0, true);
        let beside = (0.3, 0.78);
        let start = sim.velocity(beside.0, beside.1)[1];
        sim.set_chimney(0.0, false);
        sim.step(&still);
        sim.set_solid(&vec![false; nx * ny]);
        let after = sim.velocity(beside.0, beside.1)[1];
        assert!(
            after > 0.9 * start,
            "the draft beside the throat fell from {start} to {after} m/s at once"
        );
        let top = &sim.open_v[ny * nx..];
        let i = ((beside.0 / sim.h) + 0.5 * nx as f32) as usize;
        assert_eq!(
            top[i], 1.0,
            "the top beside the throat closed before its draft eased"
        );
        for _ in 0..DRAFT_EASE {
            sim.step(&still);
        }
        assert_eq!(
            sim.open_v[ny * nx + i],
            0.0,
            "the top beside the throat never closed"
        );
    }

    /// Air that a log traps against a side wall has no way out to the chimney, like
    /// air trapped between logs: it holds no gas, and the draft moves none of it.
    #[test]
    fn air_trapped_against_a_wall_is_sealed() {
        let (nx, ny) = (64, 48);
        let mut sim = Sim::new(nx, ny, 0.8 / ny as f32, 0.8);
        // A log over the left end of the floor, propped on a block at its far end.
        let mut solid = vec![false; nx * ny];
        for j in 0..10 {
            for i in 0..10 {
                solid[j * nx + i] = j == 9 || i == 9;
            }
        }
        let pocket = 4 * nx + 4;
        sim.heat[pocket] = 500.0;
        sim.set_solid(&solid);
        let (x, y) = ((4.5 - 0.5 * nx as f32) * sim.h, 4.5 * sim.h);
        let (heat, flow, _) = sim.sample(x, y);
        assert_eq!(heat, 0.0, "gas in the pocket");
        assert_eq!(flow, [0.0, 0.0], "the draft moves the pocket's air");
    }
}
