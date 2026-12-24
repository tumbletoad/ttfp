//! The fire: simulation and rendering. No I/O, no knowledge of terminals.
//!
//! A fluid solver burns the fuel gas that hot logs and embers give off in a hearth,
//! and a renderer turns the temperature and soot it leaves into light, over the
//! hearth that light falls on. Sizes and times are physical: the frame always shows
//! the same height of hearth, and a wider frame shows a wider fire on more logs.

mod glow;
mod life;
mod noise;
mod pile;
mod pressure;
mod render;
mod scene;
mod side;
mod sim;
mod sparks;
mod spectrum;

use crate::profile::{Stage, span};
use std::ops::Range;

pub use life::gas_per_meter;

use crate::frame::Frame;
use crate::params::Params;
use glow::Glow;
use life::{Flare, Life};
use noise::Rng;
use pile::{Beat, What};
use render::Renderer;
use scene::{Scene, Source, Surfaces};
use side::Sides;
use sim::{DT, Sim};
use sparks::Sparks;

/// Steps the fire takes in a second of its own time, at any frame rate.
pub const STEPS_PER_SECOND: u32 = 60;
/// Height of the hearth the frame shows, meters.
pub const VIEW_HEIGHT: f32 = 0.8;
/// Frame the fire starts with, before the first call to `render`: width and height
/// in pixels, and how wide a pixel is for its height.
const FIRST_FRAME: (usize, usize, f32) = (120, 80, 1.0);
/// How fast the fire spreads along its bed or draws back, in spread per second.
const SPREAD_RATE: f32 = 0.15;
/// Most simulation cells, whatever the frame size. Bounds the work per step, and
/// still gives a cell to about every 1.4 frame pixels up to an ultrawide window.
const MAX_CELLS: usize = 52_000;
/// Most simulation rows per row of the frame's cells. The flow is solved as fine as
/// two pixels to a cell show it. Finer pixels draw the hearth, the sparks and the edges
/// of the flames sharper, and the step costs the same.
const MAX_ROWS_PER_CELL: usize = 2;
/// Fewest cells along each axis, so even a tiny frame holds a fire.
const MIN_ROWS: usize = 32;
const MIN_COLS: usize = 16;
/// Grid sizes are multiples of this, so the pressure solver can halve them four times.
const GRID_STEP: usize = 16;
/// Longest stretch of time one call to `step` catches up on, seconds. After a longer
/// pause the fire goes on from where it was.
const MAX_CATCH_UP: f32 = 0.25;
/// A change of layout fades into the picture over this long, seconds, and only then
/// changes the flow. Meanwhile the flame where new wood will lie dies down, faster
/// and faster, up to this rate per second, so the wood does not cut a burning flame
/// in one frame, and wood a narrower bed drops stays in the flow.
const LAYING: f32 = 1.0;
const LAYING_QUENCH: f32 = 12.0;
/// A fresh fire opens over its first this many seconds, then holds its settings. The
/// wood lies at the full width from the start, as in a hearth laid before it was lit,
/// and the flames catch across it from the middle outward, see `caught`, while the
/// heat builds from smouldering embers, see `kindled`.
pub const OPENING: f32 = KINDLED;
/// How far from the middle a fresh fire burns at first, meters.
const FIRST_REACH: f32 = 0.15;
/// The flames have caught across this share of the bed by `KNEE` seconds, and across
/// all of it by `CAUGHT`.
const KNEE_SHARE: f32 = 0.7;
const KNEE: f32 = 1.5;
const CAUGHT: f32 = 4.0;
/// The intensity eases in over this many seconds and out over as many, and reaches
/// its setting at `KINDLED`.
const KINDLING: f32 = 3.0;
const KINDLED: f32 = 8.0;

/// How fast the wood's clock runs against the fire's while the wood smoulders, and how
/// much faster in a roaring fire: about as fast at the usual intensity.
const WOOD_CLOCK: (f32, f32) = (0.25, 1.25);
/// The wood's clock stands still this long after the fire is lit, seconds, so the wood
/// stays as it was laid while the fire takes hold.
const QUIET: f32 = 60.0;
/// The flow takes the wood anew once the surface of a log has burnt this many of the flow's
/// cells away from where the flow has it. It looks every `WALL_CHECK` steps.
const WALL_DRIFT: f32 = 0.5;
const WALL_CHECK: u64 = STEPS_PER_SECOND as u64;
/// Sparks the wood throws at full `sparks` as a log snaps, and as a new one lands.
const SNAP_SPARKS: f32 = 45.0;
const LAID_SPARKS: f32 = 25.0;

/// A burning fire. The same seed, sizes, parameters, and calls give the same frames.
/// A new one opens, see `OPENING`.
pub struct Fire {
    life: Life,
    /// Key of the hearth's layout, the same at every frame size.
    hearth: u64,
    scene: Scene,
    /// How long the wood has burnt, seconds on its own clock, see `pile`, when what moves
    /// of it comes to rest, when the next thing happens to it, and the time whose wood the
    /// flow has or takes next.
    wood: f64,
    rests: f64,
    beat: Beat,
    walled: f64,
    flares: Vec<Flare>,
    sources: Vec<Source>,
    /// The sources that fed the flow when the layout last changed, how far the fuel
    /// has passed from them to `sources` since, 0 to 1, and the sources in between
    /// that feed it now.
    was: Vec<Source>,
    handover: f32,
    fuel: Vec<Source>,
    sim: Sim,
    /// The fire seen from the side, stretch by stretch, which puffs it.
    sides: Sides,
    sparks: Sparks,
    renderer: Renderer,
    /// The frame's height in pixels two to a cell, the most rows of the simulation grid.
    rows: usize,
    /// How hot the glowing char and embers are.
    glow: Glow,
    /// How far the fire has spread, and how far the controls ask it to.
    spread: f32,
    aim: f32,
    /// The aim the fuel sources were laid out for.
    fed: f32,
    embers: Vec<f32>,
    /// Cells of air that wood just laid will fill once it enters the flow, and how
    /// long ago it was laid, seconds.
    laying: Vec<usize>,
    laid_for: f32,
    /// The cells the wood fills, while the flow still holds the wood as it lay before,
    /// until the picture has faded and the flame where new wood lies has died down.
    unlaid: Option<Vec<bool>>,
    /// What the picture showed of the hearth when the bed last narrowed, and how far
    /// it has faded to the narrower layout since, 0 to 1. Empty when nothing fades.
    fading: Surfaces,
    faded: f32,
    blended: Surfaces,
    steps: u64,
    pending: f32,
    /// Seconds since the fire was lit: those of its steps, and those a long pause left
    /// the solver short of, so the opening keeps the viewer's time.
    age: f32,
}

impl Fire {
    pub fn new(seed: u64) -> Self {
        let mut rng = Rng::new(seed);
        let life = Life::new(&mut rng);
        let hearth = rng.next_u64();
        let (nx, ny) = grid_for(FIRST_FRAME, FIRST_FRAME.1);
        let Params {
            spread, chimney, ..
        } = Params::default();
        let scene = Scene::new(hearth, FIRST_FRAME, VIEW_HEIGHT, spread, 0.0);
        let mut fire = Self {
            life,
            hearth,
            wood: 0.0,
            rests: 0.0,
            beat: scene.next_beat(0.0),
            walled: 0.0,
            flares: Vec::new(),
            scene,
            sources: Vec::new(),
            was: Vec::new(),
            handover: 1.0,
            fuel: Vec::new(),
            sim: Sim::new(nx, ny, VIEW_HEIGHT / ny as f32, chimney),
            sides: Sides::new(),
            sparks: Sparks::new(rng.next_u64()),
            renderer: Renderer::new(),
            rows: FIRST_FRAME.1,
            glow: Glow::new(),
            spread,
            aim: spread,
            fed: spread,
            embers: Vec::new(),
            laying: Vec::new(),
            laid_for: 0.0,
            unlaid: None,
            fading: Surfaces::default(),
            faded: 0.0,
            blended: Surfaces::default(),
            steps: 0,
            pending: 0.0,
            age: 0.0,
        };
        fire.settle(false);
        fire
    }

    /// Lays out the hearth for a frame of `shape`, its width and height in pixels and
    /// how wide a pixel is for its height, and the spread asked for, and puts it into
    /// the simulation grid. A wider bed is laid out at once and the fire grows into it.
    /// A narrower one waits until the fire has drawn back, and meanwhile only its wood
    /// gives fuel.
    fn fit(&mut self, shape: (usize, usize, f32)) {
        let drawing_back = self.spread > self.aim + 1e-3;
        let spread = if drawing_back {
            self.scene.spread().max(self.aim)
        } else {
            self.aim
        };
        let mut moved = self.fed != self.aim;
        self.fed = self.aim;
        let resized = self.scene.shape() != shape;
        if resized || self.scene.spread() != spread {
            // The picture fades from what it shows now, even halfway through an
            // earlier fade, so no change of layout jumps. A new size, or the fire's
            // first layout, is drawn at once.
            self.fading = if !resized && self.steps > 0 {
                let shown = if self.blend_hearth() {
                    std::mem::take(&mut self.blended)
                } else {
                    self.scene.surfaces().clone()
                };
                self.faded = 0.0;
                shown
            } else {
                Surfaces::default()
            };
            self.scene = Scene::new(self.hearth, shape, VIEW_HEIGHT, spread, self.wood);
            moved = true;
        }
        let (nx, ny) = grid_for(shape, self.rows);
        if (nx, ny) != (self.sim.nx, self.sim.ny) {
            self.sim = self.sim.resampled(nx, ny, VIEW_HEIGHT / ny as f32);
            moved = true;
        }
        if moved {
            self.settle(!resized && self.steps > 0);
        }
    }

    /// Puts the hearth into the simulation grid. With `gently`, wood that would fill
    /// cells of air waits to enter the flow, see `LAYING`.
    fn settle(&mut self, gently: bool) {
        let sim = &mut self.sim;
        let grid = (sim.nx, sim.ny, sim.h);
        // The flow takes the wood as it will lie when it enters, and a log that is falling
        // or on its way as it will come to rest.
        self.rests = self.scene.rests(self.wood);
        self.walled = if gently {
            self.rests.max(self.wood + f64::from(LAYING + 2.0 * DT))
        } else {
            self.rests
        };
        let (solid, mut sources) = self.scene.ground(grid, self.walled);
        // Gently, the fuel passes from the old layout's sources to the new ones, so no
        // source starts or stops in one step.
        self.was = if gently {
            std::mem::take(&mut self.fuel)
        } else {
            Vec::new()
        };
        self.handover = if gently { 0.0 } else { 1.0 };
        let mut laying = Vec::new();
        if gently {
            // Air that the new wood cuts off goes with it, so it fades too.
            let sealed = sim::sealed(sim.nx, sim.ny, &solid);
            laying.extend((0..solid.len()).filter(|&k| sealed[k] && sim.air[k] > 0.0));
        }
        // A change that leaves the wood where it was, such as a new aim while the fire
        // draws back, keeps the flame dying down on the same clock.
        if laying != self.laying {
            self.laid_for = 0.0;
        }
        self.laying = laying;
        // No wood enters or leaves the flow while the picture fades.
        self.unlaid = if gently && !(self.laying.is_empty() && self.fading.is_empty()) {
            Some(solid)
        } else {
            sim.set_solid(&solid);
            None
        };
        // While the fire draws back, only the wood of the narrower layout gives fuel,
        // so the logs about to go burn down before they go.
        if self.aim != self.scene.spread() {
            let fuel = Scene::plan(self.hearth, self.scene.shape(), VIEW_HEIGHT, self.aim);
            sources = fuel.ground(grid, self.walled).1;
        }
        // Laid at once, the fuel is the new sources from now on. A gentle change that
        // follows hands over from these, which index the current grid.
        if !gently {
            blend(&[], &sources, 1.0, &sim.air, &mut self.fuel);
        }
        self.sources = sources;
        self.beat = self.scene.next_beat(self.wood);
    }

    /// Advances the fire by `dt` seconds, in its fixed steps. Time short of a step waits for
    /// the next call, and a call catches up on `MAX_CATCH_UP` at most.
    pub fn step(&mut self, dt: f32, params: &Params) {
        let owed = self.pending + dt.max(0.0);
        self.pending = owed.min(MAX_CATCH_UP);
        let mut steps = 0;
        while self.pending >= DT {
            self.pending -= DT;
            steps += 1;
        }
        self.age += owed - owed.min(MAX_CATCH_UP);
        self.steps(steps, params);
    }

    /// Advances the fire by exactly `steps` of its fixed steps, `1 / STEPS_PER_SECOND` s
    /// each. Each step starts as a call of its own would, so the fire is the same however
    /// a caller groups its steps.
    pub fn steps(&mut self, steps: u32, params: &Params) {
        let timer = span(Stage::Heed);
        self.heed(params);
        drop(timer);
        for _ in 0..steps {
            let timer = span(Stage::Heed);
            self.heed(params);
            drop(timer);
            self.tick(params);
        }
    }

    /// Takes up the controls. Doing it again with the same ones changes nothing.
    fn heed(&mut self, params: &Params) {
        let aim = if params.spread.is_finite() {
            params.spread.clamp(0.0, 1.0)
        } else {
            self.aim
        };
        // The first fire is laid at its width. Later it spreads or draws back.
        if self.steps == 0 {
            self.spread = aim;
        }
        self.aim = aim;
        self.fit(self.scene.shape());
        if params.chimney.is_finite() {
            let chimney = params.chimney.clamp(0.0, 1.0);
            self.sim.set_chimney(chimney, self.steps == 0);
        }
    }

    /// One fixed step of the fire.
    fn tick(&mut self, params: &Params) {
        let timer = span(Stage::Weather);
        self.age += DT;
        let t = self.steps as f64 * f64::from(DT);
        self.spread += (self.aim - self.spread).clamp(-SPREAD_RATE * DT, SPREAD_RATE * DT);
        // The wood gives off gas for the bed as it has spread so far.
        let opening = Params {
            intensity: params.intensity * kindled(self.age),
            spread: self.spread,
            ..*params
        };
        let weather = self.life.weather(t, &opening);
        let reach = self.reach();
        self.handover = (self.handover + DT / LAYING).min(1.0);
        drop(timer);
        let air = &self.sim.air;
        let timer = span(Stage::Fuel);
        blend(&self.was, &self.sources, self.handover, air, &mut self.fuel);
        drop(timer);
        let timer = span(Stage::Gusts);
        self.life.fill_gusts(&mut self.sim, t, weather.unrest);
        self.life.fill_folds(&mut self.sim, t);
        drop(timer);
        let timer = span(Stage::Sources);
        let bed = self
            .life
            .fill_sources(&mut self.sim, &self.fuel, t, &weather, reach);
        self.life
            .fill_flares(&mut self.sim, &self.fuel, &mut self.flares, &weather, reach);
        drop(timer);
        let timer = span(Stage::Eddies);
        self.life.fill_eddies(&mut self.sim, t, weather.unrest);
        drop(timer);
        let (w, h, aspect) = self.scene.shape();
        let seen = 0.5 * w as f32 * VIEW_HEIGHT / h as f32 * aspect;
        let timer = span(Stage::Sides);
        self.sides.step(&mut self.sim, &self.fuel, seen);
        drop(timer);
        let timer = span(Stage::Front);
        self.sim.step(&weather);
        drop(timer);
        let timer = span(Stage::Glow);
        self.glow.step(&self.sim);
        drop(timer);
        let burning = opening.intensity * bed;
        let timer = span(Stage::Sparks);
        self.sparks
            .step(&self.sim, &self.fuel, params.sparks, burning);
        drop(timer);
        let _t = span(Stage::Tail);
        if !self.fading.is_empty() {
            self.faded += DT / LAYING;
            if self.faded >= 1.0 {
                self.fading = Surfaces::default();
            }
        }
        if !self.laying.is_empty() {
            self.laid_for += DT;
            if self.laid_for >= LAYING {
                self.laying.clear();
            } else {
                let rate = LAYING_QUENCH * self.laid_for / LAYING;
                self.sim.quench(&self.laying, (-rate * DT).exp());
            }
        }
        // Only the wood changes then. The fuel goes on passing to the newest
        // sources at its own pace.
        if self.fading.is_empty() && self.laying.is_empty() {
            if let Some(solid) = self.unlaid.take() {
                self.sim.set_solid(&solid);
            }
        }
        self.steps += 1;
        self.burn_wood(opening.intensity, params.sparks);
    }

    /// Burns the wood for one step of a fire at `intensity`. Now and then a log snaps and
    /// settles into the embers: it throws sparks, and the flames flare up where it broke.
    /// Later a new log is laid there. While the wood moves, its clock keeps the fire's time,
    /// so it falls as fast in a small fire as in a big one.
    fn burn_wood(&mut self, intensity: f32, sparks: f32) {
        let rate = if self.age < QUIET {
            0.0
        } else if self.wood < self.rests {
            1.0
        } else {
            wood_rate(intensity)
        };
        self.wood += f64::from(DT * rate);
        let Beat { at, what, x, reach } = self.beat;
        if self.wood < at {
            if self.steps % WALL_CHECK == 0 && self.walls_lag() {
                self.settle(true);
            }
            return;
        }
        // Wood past the end of a fire that has not caught or has drawn back lies cold.
        let lit = scene::burning(x, self.reach());
        let bed = [x, self.scene.bed_top(x)];
        if lit > 0.0 && what == What::Snapped {
            self.flares.push(Flare::snapped(x));
            self.sparks.burst(bed, reach, SNAP_SPARKS * lit, sparks);
        } else if lit > 0.0 && what == What::Laid {
            self.flares.push(Flare::caught(x));
            self.sparks.burst(bed, reach, LAID_SPARKS * lit, sparks);
        }
        if what == What::Laid {
            self.beat = self.scene.next_beat(self.wood);
        } else {
            self.settle(true);
        }
    }

    /// Whether the wood has burnt away from the walls the flow has for it. Walls about to
    /// enter the flow come first, and so does a draft that still changes, as new walls would
    /// finish it at once.
    fn walls_lag(&self) -> bool {
        self.unlaid.is_none()
            && self.sim.easing == 0
            && self.wood > self.walled
            && self.scene.drift(self.walled, self.wood) > WALL_DRIFT * self.sim.h
    }

    /// Draws the fire into `frame`, at the frame's size and with its pixels' aspect.
    /// The fire keeps burning when the frame differs from the previous call.
    pub fn render(&mut self, frame: &mut Frame) {
        let (w, h) = (frame.width(), frame.height());
        if w == 0 || h == 0 {
            return;
        }
        let timer = span(Stage::RenderLayOut);
        self.lay_out(frame);
        drop(timer);
        let (_, per_cell) = frame.glyphs().cell();
        let timer = span(Stage::Embers);
        let reach = self.reach();
        let glow = &self.glow;
        self.scene
            .ember_temps(reach, |x| glow.at(x), &mut self.embers);
        drop(timer);
        let timer = span(Stage::Blend);
        self.scene.burn_to(self.wood);
        let blended = self.blend_hearth();
        drop(timer);
        let hearth = if blended {
            &self.blended
        } else {
            self.scene.surfaces()
        };
        // Pixels finer than the flow is ever solved draw the light smoothly between its
        // cells, and the flames' edges from the hearth.
        let fine = per_cell > MAX_ROWS_PER_CELL;
        self.renderer
            .render(&self.sim, hearth, &self.embers, &self.sparks, frame, fine);
    }

    /// Lays the fire out for `frame`, its size and its pixels, as `render` does. Steps
    /// taken after either burn at that size, so a caller that steps a fresh fire, or one
    /// in a new frame, lays it out first.
    pub fn lay_out(&mut self, frame: &Frame) {
        let (w, h) = (frame.width(), frame.height());
        if w == 0 || h == 0 {
            return;
        }
        let (_, per_cell) = frame.glyphs().cell();
        self.rows = h * MAX_ROWS_PER_CELL / per_cell;
        self.fit((w, h, frame.aspect()));
    }

    /// How far from the middle the fire burns now, meters: as far as it has spread,
    /// once it has caught across its bed.
    fn reach(&self) -> f32 {
        let full = self.scene.reach(self.spread);
        let first = FIRST_REACH.min(full);
        first + (full - first) * caught(self.age)
    }

    /// Blends the hearth the picture fades from into the current layout, if it is
    /// fading, and says whether it did.
    fn blend_hearth(&mut self) -> bool {
        if self.fading.is_empty() {
            return false;
        }
        self.blended
            .blend(&self.fading, self.scene.surfaces(), self.faded);
        true
    }

    /// How far from the middle the fire burns now within the frame, meters, and the
    /// heights of the bottom and the top of the bed of embers in the frame. For
    /// measuring the fire.
    pub fn extent(&self) -> (f32, Range<f32>) {
        let reach = self.reach().min(self.scene.half_width());
        (reach, scene::BED_BOTTOM..scene::BED_TOP)
    }

    /// The size of the simulation grid in cells: columns, rows. For measuring the fire.
    pub fn grid(&self) -> (usize, usize) {
        (self.sim.nx, self.sim.ny)
    }

    /// How many sparks are in the air. For measuring the fire.
    pub fn sparks(&self) -> usize {
        self.sparks.count()
    }

    /// Burns the fire for `seconds`. With a `stir` above 0 it is later in the evening: the
    /// wood burns on at once first, so that a second after this a log in sight snaps or is
    /// brought, for the `stir`th time that leaves room for the `seconds`. For watching the
    /// fire.
    pub fn warm_up(&mut self, seconds: f32, stir: usize, params: &Params) {
        // The wood is laid for the spread before it burns on.
        self.steps(0, params);
        if stir == 0 {
            self.steps((seconds / DT).round() as u32, params);
            return;
        }
        let rate = f64::from(wood_rate(params.intensity));
        let before = rate * f64::from(seconds + 1.0);
        let half = self.scene.half_width();
        let (mut at, mut left) = (self.wood + before, stir);
        while left > 0 {
            let beat = self.scene.next_beat(at);
            at = beat.at;
            left -= usize::from(beat.what != What::Laid && beat.x.abs() < half);
        }
        self.burn_on(at - before);
        // Wood that moves meanwhile keeps the fire's time, so only the clock tells when to
        // stop.
        while self.wood + rate < at {
            self.steps(1, params);
        }
    }

    /// Burns the wood on to `clock` at once, under a fire that has taken hold.
    fn burn_on(&mut self, clock: f64) {
        self.age = self.age.max(QUIET);
        self.wood = clock;
        self.settle(false);
    }

    /// Fuel gas the flames within the frame burn now, cubic meters per second over the
    /// fire's depth. The heat the fire releases follows it. For measuring the fire.
    pub fn fuel_burnt(&self) -> f32 {
        let (nx, cell) = (self.sim.nx, self.sim.h);
        let half = self.scene.half_width();
        let seen = |k: &usize| ((k % nx) as f32 + 0.5 - 0.5 * nx as f32).abs() * cell < half;
        let burnt: f32 = (0..self.sim.burn.len())
            .filter(seen)
            .map(|k| self.sim.burn[k])
            .sum();
        burnt * cell * cell * sim::DEPTH
    }

    /// The gas `x` meters from the middle and `y` meters above the floor of the
    /// hearth. For measuring the fire.
    pub fn gas(&self, x: f32, y: f32) -> Gas {
        let (heat, [drift, rise], soot) = self.sim.sample(x, y);
        Gas {
            temperature: sim::AMBIENT + heat,
            drift,
            rise,
            light: self.renderer.flame_light(heat, soot),
        }
    }
}

/// The gas at one point of the fire.
pub struct Gas {
    /// Kelvin.
    pub temperature: f32,
    /// Speed to the right, meters per second.
    pub drift: f32,
    /// Upward speed, meters per second.
    pub rise: f32,
    /// Luminance of the flame's own light after exposure, before the glow and the
    /// tone curve: 1 shows as display white.
    pub light: f32,
}

/// How fast the clock of wood at rest runs against the time of a fire at `intensity`.
fn wood_rate(intensity: f32) -> f32 {
    WOOD_CLOCK.0 + WOOD_CLOCK.1 * life::fraction(intensity)
}

/// How far the flames have caught across the bed `age` seconds into the opening, 0 to
/// 1: a short ease-in, a quick climb to `KNEE_SHARE` at `KNEE`, and a long ease-out to
/// all of it at `CAUGHT`. The two pieces meet at the same slope, so the flames never
/// speed up or slow down with a jolt.
fn caught(age: f32) -> f32 {
    let slope = 2.0 * (1.0 - KNEE_SHARE) / (CAUGHT - KNEE);
    if age < KNEE {
        // From rest to the knee's height and slope, as a cubic Hermite curve.
        let s = age.max(0.0) / KNEE;
        KNEE_SHARE * s * s * (3.0 - 2.0 * s) + slope * KNEE * s * s * (s - 1.0)
    } else {
        let left = 1.0 - ((age - KNEE) / (CAUGHT - KNEE)).min(1.0);
        1.0 - (1.0 - KNEE_SHARE) * left * left
    }
}

/// The share of its intensity the fire burns at `age` seconds into the opening, from 0
/// to 1. It gathers speed evenly for `KINDLING` seconds, climbs steadily, and slows as
/// evenly to its setting at `KINDLED`.
fn kindled(age: f32) -> f32 {
    let top = 1.0 / (KINDLED - KINDLING);
    let t = age.clamp(0.0, KINDLED);
    if t < KINDLING {
        0.5 * top * t * t / KINDLING
    } else if t < KINDLED - KINDLING {
        top * (t - 0.5 * KINDLING)
    } else {
        1.0 - 0.5 * top * (KINDLED - t).powi(2) / KINDLING
    }
}

/// The sources `f` of the way from `was` to `now`, cell by cell, in the cells of air.
/// Both list their cells in order.
fn blend(was: &[Source], now: &[Source], f: f32, air: &[f32], out: &mut Vec<Source>) {
    out.clear();
    let (mut a, mut b) = (was.iter().peekable(), now.iter().peekable());
    loop {
        let (old, new) = match (a.peek(), b.peek()) {
            (None, None) => break,
            (Some(o), Some(n)) if o.cell == n.cell => (a.next(), b.next()),
            (Some(o), Some(n)) if o.cell < n.cell => (a.next(), None),
            (Some(_), None) => (a.next(), None),
            _ => (None, b.next()),
        };
        let mix = |pick: fn(&Source) -> f32| {
            (1.0 - f) * old.map_or(0.0, pick) + f * new.map_or(0.0, pick)
        };
        let s = Source {
            gas: mix(|s| s.gas),
            heat: mix(|s| s.heat),
            ..*new.or(old).unwrap()
        };
        if air[s.cell] > 0.0 {
            out.push(s);
        }
    }
}

/// The simulation grid for a frame of `width` by `height` pixels, each `aspect` as wide
/// as it is tall: square cells, at most `rows` of them down and as fine as the cell
/// budget allows, over the frame's height and at least its width and the hearth past
/// its sides.
fn grid_for((width, height, aspect): (usize, usize, f32), rows: usize) -> (usize, usize) {
    let span = width as f32 * aspect / height as f32 + 2.0 * scene::MARGIN / VIEW_HEIGHT;
    let cols = |ny: usize| {
        let n = (span * ny as f32 / GRID_STEP as f32).ceil() as usize * GRID_STEP;
        n.max(MIN_COLS)
    };
    let finest = (rows as f32 / GRID_STEP as f32).round() as usize;
    let ny = (MIN_ROWS / GRID_STEP..=finest)
        .rev()
        .map(|n| n * GRID_STEP)
        .find(|&ny| cols(ny) * ny <= MAX_CELLS)
        .unwrap_or(MIN_ROWS);
    (cols(ny).min(MAX_CELLS / ny / GRID_STEP * GRID_STEP), ny)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::frame::Glyphs;

    /// Finer glyphs draw more pixels, but the flow is solved on the same grid as with
    /// half blocks, so every mode costs the same to step.
    #[test]
    fn every_glyph_mode_steps_the_same_grid() {
        for (columns, rows) in [(80, 24), (120, 40), (205, 62), (320, 100)] {
            let grids: Vec<_> = Glyphs::ALL
                .iter()
                .map(|&glyphs| {
                    let mut fire = Fire::new(1);
                    let mut frame = Frame::new(0, 0);
                    frame.resize(columns, rows, glyphs);
                    fire.render(&mut frame);
                    fire.grid()
                })
                .collect();
            assert!(
                grids.iter().all(|&grid| grid == grids[0]),
                "{columns}x{rows}: {grids:?}"
            );
        }
    }

    /// The flame in the cells new wood will fill dies down before the wood enters
    /// the flow, so the wood does not cut it off. Fed by its neighbors, that flame
    /// holds or grows over the second without the quench. Neighbors that burn hard can
    /// feed it back in one fire or another, so the fires of four seeds count together.
    #[test]
    fn new_wood_puts_out_the_flame_where_it_will_lie() {
        let held = Params {
            spread: 0.6,
            ..Params::default()
        };
        let wider = Params {
            spread: 0.7,
            ..held
        };
        let kept: Vec<(f32, f32)> = std::thread::scope(|s| {
            let burning: Vec<_> = (1..=4)
                .map(|seed| {
                    s.spawn(move || {
                        let mut fire = Fire::new(seed);
                        fire.render(&mut Frame::new(120, 80));
                        for _ in 0..180 {
                            fire.step(1.0 / 30.0, &held);
                        }
                        fire.step(1.0 / 30.0, &wider);
                        let cells = fire.laying.clone();
                        let heat =
                            |fire: &Fire| cells.iter().map(|&k| fire.sim.heat[k]).sum::<f32>();
                        let at_laying = heat(&fire);
                        while fire.laid_for < LAYING - 2.0 * DT {
                            fire.step(1.0 / 30.0, &wider);
                        }
                        (at_laying, heat(&fire))
                    })
                })
                .collect();
            burning.into_iter().map(|b| b.join().unwrap()).collect()
        });
        assert!(
            kept.iter().all(|&(at_laying, _)| at_laying > 0.0),
            "no flame where the new wood lies: {kept:?}"
        );
        let share = kept.iter().map(|&(laid, entry)| entry / laid).sum::<f32>() / kept.len() as f32;
        assert!(
            share < 0.5,
            "the flame where the wood enters the flow keeps {share} of its heat: {kept:?}"
        );
    }

    /// A bed that narrows again while it still fades starts its new fade from the
    /// picture shown, not from where the first fade began.
    #[test]
    fn a_second_narrowing_fades_from_the_picture_shown() {
        let at = |spread| Params {
            spread,
            ..Params::default()
        };
        let mut fire = Fire::new(2);
        fire.render(&mut Frame::new(120, 80));
        for _ in 0..300 {
            fire.step(1.0 / 30.0, &at(0.7));
        }
        for _ in 0..60 {
            if !fire.fading.is_empty() && fire.faded >= 0.4 {
                break;
            }
            fire.step(1.0 / 30.0, &at(0.6));
        }
        assert!(
            fire.blend_hearth() && fire.faded >= 0.4,
            "the bed did not fade"
        );
        let shown = fire.blended.clone();
        // The fire has drawn back to the next spread, so the bed narrows now.
        fire.aim = 0.55;
        fire.spread = 0.55;
        fire.fit((120, 80, 1.0));
        assert_eq!(fire.faded, 0.0, "the new fade did not start");
        assert!(fire.fading == shown, "the hearth jumped");
    }

    /// When the picture has faded to a wider bed, its wood enters the flow, but a
    /// handover of the fuel that began since goes on at its own pace: no source
    /// stops at once.
    #[test]
    fn laying_wood_leaves_a_newer_fuel_handover_alone() {
        let at = |spread| Params {
            spread,
            ..Params::default()
        };
        let mut fire = Fire::new(2);
        fire.render(&mut Frame::new(120, 80));
        for _ in 0..300 {
            fire.step(1.0 / 30.0, &at(0.6));
        }
        fire.step(1.0 / 30.0, &at(0.7));
        for _ in 0..120 {
            if fire.faded >= 1.0 - 3.0 * DT / LAYING {
                break;
            }
            fire.step(DT, &at(0.7));
        }
        assert!(
            fire.faded >= 1.0 - 3.0 * DT / LAYING,
            "the bed did not fade"
        );
        // Back to the narrower bed just before the wider one is laid.
        fire.step(DT, &at(0.6));
        assert!(fire.unlaid.is_some() && fire.handover < 0.1);
        for _ in 0..3 {
            fire.step(DT, &at(0.6));
        }
        assert!(
            fire.unlaid.is_none(),
            "the wider bed's wood did not enter the flow"
        );
        assert!(fire.handover < 0.2, "the fuel handover jumped");
    }

    /// The same steps give the same fire however they are grouped, as frames at 60, 30
    /// and 20 a second group them: through the opening, and through a narrower bed laid
    /// out while the fire draws back.
    #[test]
    fn steps_burn_alike_in_any_group() {
        let at = |spread| Params {
            spread,
            ..Params::default()
        };
        let burn = |group: u32| {
            let mut fire = Fire::new(1);
            let mut frame = Frame::new(120, 80);
            fire.render(&mut frame);
            let mut shown = Vec::new();
            for n in (0..240).step_by(group as usize) {
                let spread = if n < 60 { 0.6 } else { 0.5 };
                fire.steps(group, &at(spread));
                if (n + group) % 6 == 0 {
                    fire.render(&mut frame);
                    shown.push(frame.clone());
                }
            }
            shown
        };
        let one = burn(1);
        for group in [2, 3] {
            let other = burn(group);
            assert_eq!(one.len(), other.len());
            for (k, (a, b)) in one.iter().zip(&other).enumerate() {
                assert!(a == b, "in groups of {group}, step {} differs", 6 * (k + 1));
            }
        }
    }

    /// The opening runs on the caller's clock: a fire stepped once a second has
    /// opened after eight seconds, though the solver caught up on less of them.
    #[test]
    fn a_slow_frame_rate_opens_on_time() {
        let params = Params {
            spread: 0.6,
            ..Params::default()
        };
        let mut fire = Fire::new(23);
        fire.render(&mut Frame::new(120, 80));
        for _ in 0..OPENING as usize {
            fire.step(1.0, &params);
        }
        assert_eq!(kindled(fire.age), 1.0);
        assert_eq!(fire.reach(), fire.scene.reach(fire.spread));
    }

    /// The flames catch across about 70% of the bed by 1.5 s, while the heat has barely
    /// begun to build. Both climb from rest, never fall back, come to rest at their
    /// setting and hold it, and their slope never jumps.
    #[test]
    fn the_opening_climbs_smoothly_and_the_heat_lags() {
        assert!((caught(1.5) - 0.7).abs() < 0.05, "{}", caught(1.5));
        assert!(kindled(1.5) < 0.1, "{}", kindled(1.5));
        assert!((caught(4.0) - 1.0).abs() < 1e-6, "{}", caught(4.0));
        assert!((kindled(4.0) - 0.5).abs() < 0.05, "{}", kindled(4.0));
        assert!(kindled(7.0) < 1.0, "the heat settles before 8 s");
        let ms = 1e-3;
        for (name, curve) in [("caught", caught as fn(f32) -> f32), ("kindled", kindled)] {
            let slopes: Vec<f32> = (0..(OPENING + 2.0) as usize * 1000)
                .map(|k| (curve((k + 1) as f32 * ms) - curve(k as f32 * ms)) / ms)
                .collect();
            assert_eq!(curve(0.0), 0.0, "{name} starts above 0");
            assert_eq!(curve(OPENING), 1.0, "{name} ends short of 1");
            assert!(slopes.iter().all(|&s| s >= 0.0), "{name} falls back");
            assert!(slopes[0] < 0.01, "{name} starts with a jolt");
            assert!(
                slopes[(OPENING * 1000.0) as usize - 1] < 0.01,
                "{name} stops with a jolt"
            );
            for (k, pair) in slopes.windows(2).enumerate() {
                assert!(
                    (pair[1] - pair[0]).abs() < 0.01,
                    "{name}: a kink at {k} ms, from {} to {} a second",
                    pair[0],
                    pair[1]
                );
            }
            assert!(
                slopes[(OPENING * 1000.0) as usize..]
                    .iter()
                    .all(|&s| s == 0.0),
                "{name} moves after the opening"
            );
        }
    }

    /// Over a long burn at the corners of the controls, every field stays a real
    /// number in its physical range, and the flow neither gains nor loses volume
    /// beyond what the fire releases, but for the little the pressure solve leaves.
    #[test]
    fn fields_stay_finite_and_bounded() {
        for (intensity, draft, chimney) in [
            (0.0, 0.0, 0.0),
            (1.0, 0.0, 1.0),
            (1.0, 1.0, 0.0),
            (0.4, 1.0, 1.0),
            (1.0, 1.0, 1.0),
        ] {
            let params = Params {
                intensity,
                draft,
                chimney,
                ..Params::default()
            };
            let mut fire = Fire::new(11);
            fire.render(&mut Frame::new(40, 24));
            for _ in 0..25 {
                for _ in 0..30 {
                    fire.step(1.0 / 30.0, &params);
                }
                let sim = &mut fire.sim;
                let hottest = spectrum::MAX_TEMP - sim::AMBIENT;
                assert!(sim.heat.iter().all(|t| (0.0..hottest).contains(t)));
                assert!(
                    sim.fuel
                        .iter()
                        .chain(&sim.soot)
                        .all(|x| (0.0..=1.0).contains(x))
                );
                assert!(
                    sim.velocities().all(|v| v.abs() < 30.0),
                    "{intensity} {draft} {chimney}"
                );
                assert!(sim.max_divergence() < 0.05, "{}", sim.max_divergence());
            }
        }
    }

    /// The pockets of air between the tongues rise with the gas: one low in the flames is high
    /// in them after about as long as the gas there takes for the same way.
    #[test]
    fn the_folds_rise_with_the_gas() {
        let mut fire = Fire::new(1);
        fire.render(&mut Frame::new(160, 80));
        let params = Params::default();
        fire.step(0.0, &params);
        fire.steps(STEPS_PER_SECOND * 10, &params);
        let (nx, h) = (fire.sim.nx, fire.sim.h);
        let row = |y: f32| ((scene::BED_TOP + y) / h) as usize * nx;
        let (low, high) = (row(0.05), row(0.35));
        // The speed of the burning gas every 2 cm between them, and the folds at both.
        let mut speeds = [(0.0, 0.0f32); 15];
        let mut folds = Vec::new();
        for _ in 0..600 {
            fire.steps(1, &params);
            for (n, (rise, count)) in speeds.iter_mut().enumerate() {
                for i in 0..nx {
                    let x = (i as f32 + 0.5 - 0.5 * nx as f32) * h;
                    let gas = fire.gas(x, scene::BED_TOP + 0.06 + 0.02 * n as f32);
                    if gas.light > 0.12 {
                        *rise += gas.rise;
                        *count += 1.0;
                    }
                }
            }
            let of = |k: usize| fire.sim.folds[k..k + nx].to_vec();
            folds.push((of(low), of(high)));
        }
        let gas: f32 = speeds.iter().map(|(rise, count)| 0.02 * count / rise).sum();
        let apart = |later: usize| -> f32 {
            let pairs = folds[later..].iter().zip(&folds[..600 - 40]);
            let cells = pairs.flat_map(|((_, high), (low, _))| high.iter().zip(low));
            cells.map(|(a, b)| (a - b).powi(2)).sum()
        };
        let took = (0..40).min_by(|&a, &b| apart(a).total_cmp(&apart(b)));
        let took = took.unwrap() as f32 * DT;
        assert!(
            (took / gas - 1.0).abs() < 0.35,
            "the gas takes {gas} s, the folds {took} s"
        );
    }

    /// A fresh fire of `seed` burns in a frame of `size` pixels, a frame every
    /// thirtieth of a second, through its opening and on for `warmup` seconds in all.
    /// Then, ten times a second for `seconds`, whether a flame shows anywhere above the
    /// bed: whether at least two points of a grid 2 cm apart glow a dim red or brighter.
    fn flame_in_sight(
        seed: u64,
        size: (usize, usize),
        params: &Params,
        warmup: usize,
        seconds: usize,
    ) -> Vec<bool> {
        let (width, height) = size;
        let mut fire = Fire::new(seed);
        fire.render(&mut Frame::new(width, height));
        let half = 0.5 * width as f32 * VIEW_HEIGHT / height as f32;
        let bed = fire.extent().1.end;
        let rows = ((VIEW_HEIGHT - bed) / 0.02) as usize;
        let points: Vec<(f32, f32)> = (0..(2.0 * half / 0.02) as usize)
            .flat_map(|i| (0..rows).map(move |j| (i as f32, j as f32)))
            .map(|(i, j)| (0.02 * i + 0.01 - half, 0.02 * j + 0.01 + bed))
            .collect();
        for _ in 0..30 * warmup {
            fire.step(1.0 / 30.0, params);
        }
        (0..10 * seconds)
            .map(|_| {
                fire.step(0.1, params);
                let glowing = points
                    .iter()
                    .filter(|&&(x, y)| fire.gas(x, y).light >= 0.05);
                glowing.count() >= 2
            })
            .collect()
    }

    /// How often a flame shows over a bed of `spread` at `intensity`, watched in a frame
    /// of 96 by 64 pixels for 20 seconds after it has opened, one window for each of
    /// `seeds`, each watched on a thread of its own.
    fn watch(intensity: f32, spread: f32, seeds: std::ops::Range<u64>) -> Vec<Vec<bool>> {
        let params = Params {
            intensity,
            spread,
            ..Params::default()
        };
        std::thread::scope(|s| {
            let burning: Vec<_> = seeds
                .map(|seed| {
                    s.spawn(move || {
                        flame_in_sight(seed, (96, 64), &params, OPENING as usize + 1, 20)
                    })
                })
                .collect();
            burning.into_iter().map(|b| b.join().unwrap()).collect()
        })
    }

    /// The share of `windows` in which a flame shows.
    fn shown(windows: &[Vec<bool>]) -> f32 {
        let lit = windows.iter().flatten().filter(|&&l| l).count();
        lit as f32 / windows.iter().map(Vec::len).sum::<usize>() as f32
    }

    /// At 0% the wood smoulders: `windows` over a bed of `spread` are dark nearly all the
    /// time, with stretches of seconds with no flame. Its gas comes off too lean to hold
    /// a flame except where it gathers, now and then.
    fn assert_dark(windows: &[Vec<bool>], spread: f32) {
        for lit in windows {
            let dark = lit.split(|&l| l).map(<[bool]>::len).max().unwrap_or(0);
            assert!(dark >= 30, "never 3 s without a flame at spread {spread}");
        }
        let shown = shown(windows);
        assert!(
            shown < 0.1,
            "a flame shows {shown} of the time at spread {spread}"
        );
    }

    #[test]
    fn a_compact_smouldering_bed_is_dark_nearly_all_the_time() {
        assert_dark(&watch(0.0, 0.0, 1..4), 0.0);
    }

    /// Above smouldering the flames come in over the low end of the intensity, so its
    /// first percents are a fine control: on a full bed, averaged over seeds, a flame
    /// shows more of the time at 2% than at 0%, and at 20%, the least a fresh fire
    /// draws, nearly all the time.
    #[test]
    fn the_flames_come_in_over_the_low_end() {
        let windows = [0.0, 0.02, 0.2].map(|i| watch(i, 1.0, 1..5));
        assert_dark(&windows[0], 1.0);
        let [none, few, fifth] = windows.map(|w| shown(&w));
        assert!(
            none < 0.05 && none < few && few < 0.9 && fifth > 0.95,
            "a flame shows {none} of the time at 0%, {few} at 2% and {fifth} at 20%"
        );
    }

    /// Fuel the flames of a fresh fire of `seed` burn per meter of the bed in sight,
    /// m³/s, in a frame of `size` pixels, on average over `seconds` after it has
    /// opened.
    fn burnt_per_meter(seed: u64, size: (usize, usize), params: &Params, seconds: usize) -> f32 {
        let (width, height) = size;
        let mut fire = Fire::new(seed);
        fire.render(&mut Frame::new(width, height));
        for _ in 0..30 * (OPENING as usize + 1) {
            fire.step(1.0 / 30.0, params);
        }
        let mut burnt = 0.0;
        for _ in 0..10 * seconds {
            fire.step(0.1, params);
            burnt += fire.fuel_burnt();
        }
        let half = 0.5 * width as f32 * VIEW_HEIGHT / height as f32;
        let reach = fire.reach();
        let bed = scene::burning_length(reach) - scene::burning_length(reach - half);
        burnt / (10 * seconds) as f32 / bed
    }

    /// At the top of the scale on a compact bed, no face of wood gives off gas faster
    /// than its limit, though only some of the wood gives off gas at any moment.
    #[test]
    fn a_compact_bed_at_the_top_keeps_its_gas_within_the_limit() {
        let params = Params {
            intensity: 1.0,
            spread: 0.0,
            ..Params::default()
        };
        let mut fire = Fire::new(5);
        fire.render(&mut Frame::new(32, 60));
        for _ in 0..44 * 30 {
            fire.step(1.0 / 30.0, &params);
        }
        let limit = life::EXIT / scene::layer(fire.sim.h);
        let most = fire.sim.release.iter().fold(0.0f32, |m, &r| m.max(r));
        assert!(
            most <= limit * (1.0 + 1e-5),
            "a face gives off {most} against {limit}"
        );
    }

    /// The light of the flames of a fresh fire of `seed`, opened, in a frame 160 by 90
    /// pixels, on average over `seconds`: summed over points 1 cm apart over the bed.
    fn flame_light(seed: u64, params: &Params, seconds: usize) -> f32 {
        let mut fire = Fire::new(seed);
        fire.render(&mut Frame::new(160, 90));
        for _ in 0..30 * (OPENING as usize + 1) {
            fire.step(1.0 / 30.0, params);
        }
        let half = 0.5 * 160.0 * VIEW_HEIGHT / 90.0;
        let bed = fire.extent().1.end;
        let mut light = 0.0;
        for _ in 0..10 * seconds {
            fire.step(0.1, params);
            for i in 0..(2.0 * half / 0.01) as usize {
                for j in 0..((VIEW_HEIGHT - bed) / 0.01) as usize {
                    let (x, y) = (0.01 * i as f32 - half, bed + 0.01 * j as f32);
                    light += fire.gas(x, y).light;
                }
            }
        }
        light / (10 * seconds) as f32
    }

    /// The top of the scale roars: from 80% to 100% the wood gives off 2.5 times the
    /// gas, and the flames shine far brighter for it, on a wide bed and a compact one.
    #[test]
    fn the_top_of_the_scale_roars() {
        let at = |intensity, spread| Params {
            intensity,
            spread,
            ..Params::default()
        };
        let light: Vec<(f32, f32)> = std::thread::scope(|s| {
            let burning: Vec<_> = [0.0, 1.0]
                .map(|spread| {
                    s.spawn(move || {
                        let strong = flame_light(1, &at(0.8, spread), 6);
                        let top = flame_light(1, &at(1.0, spread), 6);
                        (strong, top)
                    })
                })
                .into_iter()
                .collect();
            burning.into_iter().map(|b| b.join().unwrap()).collect()
        });
        for (strong, top) in light {
            assert!(
                top > 1.4 * strong,
                "the flames shine {strong} at 80% and {top} at 100%"
            );
        }
    }

    /// A meter of bed gives off the same gas at every spread, and burns alike: a compact
    /// bed and a bed across the whole frame burn about the same fuel per meter, so they
    /// release about the same heat. A compact bed draws in more air at its ends, so it
    /// may burn a little less.
    #[test]
    fn a_meter_of_bed_burns_alike_at_every_spread() {
        let at = |spread| Params {
            spread,
            ..Params::default()
        };
        let beds: Vec<(f32, f32)> = std::thread::scope(|s| {
            let burning: Vec<_> = [1, 2, 3]
                .map(|seed| {
                    s.spawn(move || {
                        let compact = burnt_per_meter(seed, (96, 64), &at(0.0), 6);
                        let full = burnt_per_meter(seed, (96, 64), &at(1.0), 6);
                        (compact, full)
                    })
                })
                .into_iter()
                .collect();
            burning.into_iter().map(|b| b.join().unwrap()).collect()
        });
        let compact = beds.iter().map(|b| b.0).sum::<f32>();
        let full = beds.iter().map(|b| b.1).sum::<f32>();
        let ratio = compact / full;
        assert!(
            (0.75..=1.25).contains(&ratio),
            "a compact bed burns {ratio} of the fuel per meter of a full one: {beds:?}"
        );
    }

    /// At the default intensity a flame always shows.
    #[test]
    fn the_default_fire_flames_all_the_time() {
        let lit = flame_in_sight(6, (96, 64), &Params::default(), OPENING as usize + 1, 15);
        assert!(lit.iter().all(|&l| l), "the flames go out at the default");
    }

    /// A fresh fire of `seed` in a frame `width` pixels wide and 80 tall, opened and
    /// then burning for `seconds`: for each column of the frame, ten times a second,
    /// how hot the embers below it glow and the light of the flames just over the bed.
    fn embers_and_flames(
        seed: u64,
        params: &Params,
        width: usize,
        seconds: usize,
    ) -> Vec<(f32, f32)> {
        let mut fire = Fire::new(seed);
        let mut frame = Frame::new(width, 80);
        fire.render(&mut frame);
        for _ in 0..30 * (OPENING as usize + 2) {
            fire.step(1.0 / 30.0, params);
        }
        let half = 0.5 * width as f32 * VIEW_HEIGHT / 80.0;
        let bed = fire.extent().1.end;
        let mut seen = Vec::new();
        for _ in 0..10 * seconds {
            fire.step(0.1, params);
            fire.render(&mut frame);
            for (i, &ember) in fire.embers.iter().enumerate() {
                let x = (i as f32 + 0.5) / width as f32 * 2.0 * half - half;
                let flame: f32 = (1..=4)
                    .map(|k| fire.gas(x, bed + 0.01 * k as f32).light)
                    .sum();
                seen.push((ember, flame));
            }
        }
        seen
    }

    /// Embers under a flame glow hotter, on average, than embers far from any flame:
    /// the flames heat the wood they burn against.
    #[test]
    fn the_embers_glow_hotter_under_the_flames() {
        let width = 120;
        let seen = embers_and_flames(5, &Params::default(), width, 6);
        let mean = |column: usize, part: fn(&(f32, f32)) -> f32| {
            let samples = seen.iter().skip(column).step_by(width);
            samples.map(part).sum::<f32>() / (seen.len() / width) as f32
        };
        let mut columns: Vec<usize> = (0..width).collect();
        columns.sort_by(|&a, &b| mean(a, |s| s.1).total_cmp(&mean(b, |s| s.1)));
        let quarter = width / 4;
        let glow = |columns: &[usize]| {
            columns.iter().map(|&i| mean(i, |s| s.0)).sum::<f32>() / columns.len() as f32
        };
        let (dark, lit) = (glow(&columns[..quarter]), glow(&columns[width - quarter..]));
        assert!(
            lit > dark + 3.0,
            "embers under the flames glow at {lit} K, far from them at {dark} K"
        );
    }

    /// At intensity 0 no flame heats the embers, and they breathe with the air: each
    /// stretch of the bed warms and cools on its own, by some kelvin, not all at once.
    #[test]
    fn smouldering_embers_breathe_stretch_by_stretch() {
        let width = 120;
        let params = Params {
            intensity: 0.0,
            ..Params::default()
        };
        let seen = embers_and_flames(2, &params, width, 20);
        let column =
            |i: usize| -> Vec<f32> { seen.iter().skip(i).step_by(width).map(|s| s.0).collect() };
        let frames = seen.len() / width;
        let bed: Vec<f32> = (0..frames)
            .map(|n| {
                seen[n * width..(n + 1) * width]
                    .iter()
                    .map(|s| s.0)
                    .sum::<f32>()
                    / width as f32
            })
            .collect();
        let spread = |v: &[f32]| {
            let m = v.iter().sum::<f32>() / v.len() as f32;
            (v.iter().map(|x| (x - m) * (x - m)).sum::<f32>() / v.len() as f32).sqrt()
        };
        let swings: Vec<f32> = (0..width).map(|i| spread(&column(i))).collect();
        let swing = swings.iter().sum::<f32>() / width as f32;
        assert!(swing > 3.0, "the embers swing by {swing} K");
        let together = spread(&bed) / swing;
        assert!(
            together < 0.7,
            "the whole bed swings by {together} of a stretch: it breathes as one"
        );
    }

    /// At intensity 0 the embers glow about half as brightly as under a fire at the default
    /// intensity, which lights them too and burns down among them. Over four fires.
    #[test]
    fn smouldering_embers_glow() {
        let bed = |seed, intensity| {
            let params = Params {
                intensity,
                ..Params::default()
            };
            let (w, h) = (80, 48);
            let mut fire = Fire::new(seed);
            let mut frame = Frame::new(w, h);
            fire.render(&mut frame);
            for _ in 0..180 {
                fire.step(1.0 / 30.0, &params);
            }
            fire.render(&mut frame);
            let row = |height: f32| ((VIEW_HEIGHT - height) / VIEW_HEIGHT * h as f32) as usize;
            let bed = fire.extent().1;
            let pixels = (row(bed.end)..row(bed.start)).flat_map(|y| frame.row(y));
            pixels.flatten().map(|&c| f32::from(c)).sum::<f32>()
        };
        let of = |intensity| (1..=4).map(|seed| bed(seed, intensity)).sum::<f32>();
        let (smouldering, burning) = (of(0.0), of(Params::default().intensity));
        assert!(
            smouldering > 0.5 * burning,
            "the bed shows {smouldering} at intensity 0 and {burning} at the default"
        );
    }

    /// Wood that a narrower bed drops stays in the flow while the picture still shows
    /// it: no gas enters its cells until the hearth has faded to the narrower bed.
    #[test]
    fn dropped_wood_holds_no_gas_while_it_shows() {
        let at = |spread| Params {
            spread,
            sparks: 0.0,
            ..Params::default()
        };
        let mut fire = Fire::new(2);
        fire.render(&mut Frame::new(120, 80));
        for _ in 0..300 {
            fire.step(1.0 / 30.0, &at(0.7));
        }
        let (nx, ny, h) = (fire.sim.nx, fire.sim.ny, fire.sim.h);
        let ground = |spread| {
            Scene::plan(fire.hearth, (120, 80, 1.0), VIEW_HEIGHT, spread)
                .ground((nx, ny, h), fire.wood)
        };
        let (wide, narrow) = (ground(0.7).0, ground(0.6).0);
        let dropped: Vec<usize> = (0..nx * ny).filter(|&k| wide[k] && !narrow[k]).collect();
        assert!(!dropped.is_empty(), "the narrower bed drops no wood");
        let gas = |fire: &Fire| dropped.iter().map(|&k| fire.sim.heat[k]).sum::<f32>();
        for n in 0..90 {
            fire.step(1.0 / 30.0, &at(0.6));
            let shown = fire.scene.spread() > 0.6 || !fire.fading.is_empty();
            if shown {
                assert_eq!(gas(&fire), 0.0, "frame {n}: gas in wood the picture shows");
            }
        }
        assert!(gas(&fire) > 0.0, "the dropped wood never left the flow");
    }

    /// The fire burns on as wood enters the flow and as it leaves: the gas keeps its heat
    /// from one step to the next.
    #[test]
    fn the_fire_burns_on_as_its_wood_changes() {
        let at = |spread| Params {
            spread,
            ..Params::default()
        };
        let mut fire = Fire::new(2);
        fire.render(&mut Frame::new(120, 80));
        fire.steps(360, &at(0.6));
        let heat = |fire: &Fire| fire.sim.heat.iter().sum::<f32>();
        for spread in [0.7, 0.6] {
            let air = fire.sim.air.clone();
            for n in 0..150 {
                let before = heat(&fire);
                fire.steps(1, &at(spread));
                let after = heat(&fire);
                assert!(
                    after > 0.9 * before,
                    "to spread {spread}, step {n}: the heat fell from {before} to {after}"
                );
            }
            assert!(fire.sim.air != air, "to spread {spread}: no wood changed");
        }
    }

    /// A narrower chimney closes the top beside its throat, and no air passes the top
    /// where it is closed, during the change or after it.
    #[test]
    fn a_narrowing_chimney_passes_no_air_where_the_top_is_closed() {
        let at = |chimney| Params {
            chimney,
            ..Params::default()
        };
        let mut fire = Fire::new(2);
        fire.render(&mut Frame::new(160, 60));
        for _ in 0..150 {
            fire.step(1.0 / 30.0, &at(1.0));
        }
        let beside = 0.6;
        assert!(
            fire.gas(beside, VIEW_HEIGHT).rise > 0.1,
            "nothing leaves beside"
        );
        for n in 0..45 {
            fire.step(1.0 / 30.0, &at(0.0));
            let leak = fire.sim.leak();
            assert!(leak == 0.0, "frame {n}: {leak} m/s through a closed face");
        }
        let rise = fire.gas(beside, VIEW_HEIGHT).rise;
        assert_eq!(rise, 0.0, "{rise} m/s leave beside the narrowed throat");
    }

    /// A resize keeps the walls closed, before the next step as after it.
    #[test]
    fn a_resize_passes_no_air_through_the_walls() {
        let mut fire = Fire::new(2);
        fire.render(&mut Frame::new(320, 200));
        for _ in 0..150 {
            fire.step(1.0 / 30.0, &Params::default());
        }
        fire.render(&mut Frame::new(120, 120));
        let leak = fire.sim.leak();
        assert!(leak == 0.0, "{leak} m/s through a wall after the resize");
        fire.step(1.0 / 30.0, &Params::default());
        let leak = fire.sim.leak();
        assert!(leak == 0.0, "{leak} m/s through a wall a step later");
    }

    /// On the finest grid the solver allows, in the most restless air, the flow stays
    /// within the speeds a fire reaches.
    #[test]
    fn the_finest_grid_stays_bounded() {
        let params = Params {
            draft: 1.0,
            ..Params::default()
        };
        let mut fire = Fire::new(1);
        fire.render(&mut Frame::new(320, 200));
        let cells = fire.sim.nx * fire.sim.ny;
        assert!(
            cells > MAX_CELLS * 9 / 10,
            "the grid is at its cap: {cells}"
        );
        for _ in 0..16 {
            for _ in 0..15 {
                fire.step(1.0 / 30.0, &params);
            }
            // `f32::max` passes over a NaN, so the bound is checked on every speed.
            let fastest = fire.sim.velocities().fold(0.0, |m: f32, v| m.max(v.abs()));
            assert!(
                fire.sim.velocities().all(|v| v.abs() < 30.0),
                "{fastest} m/s, or not a number"
            );
        }
    }

    /// A fire that has opened in a frame 120 by 80 pixels and whose wood has burnt on to
    /// `before` seconds before the first log in sight that does `what`.
    fn about_to(what: What, seed: u64, before: f32) -> Fire {
        let mut fire = Fire::new(seed);
        fire.render(&mut Frame::new(120, 80));
        fire.steps(600, &Params::default());
        while fire.beat.what != what || fire.beat.x.abs() > 0.4 {
            fire.beat = fire.scene.next_beat(fire.beat.at);
        }
        fire.burn_on(fire.beat.at - f64::from(before));
        fire
    }

    /// Cells of the flow that hold wood where the hearth at `clock` has air, or air where it
    /// has wood.
    fn missing(fire: &Fire, clock: f64) -> usize {
        let sim = &fire.sim;
        let (solid, _) = fire.scene.ground((sim.nx, sim.ny, sim.h), clock);
        let sealed = sim::sealed(sim.nx, sim.ny, &solid);
        let cells = sealed.iter().zip(&sim.air);
        cells.filter(|&(&s, &air)| s != (air == 0.0)).count()
    }

    /// The wood goes on burning after the flow takes it, by a cell here and there.
    fn assert_flow_holds_the_wood(fire: &Fire) {
        let missing = missing(fire, fire.wood);
        assert!(
            missing < 5,
            "the flow has {missing} cells of the wood wrong"
        );
    }

    /// Around a log that snaps the fire burns more fuel for some seconds. Over six fires,
    /// as the flames also rise and fall on their own.
    #[test]
    fn a_log_that_snaps_flares_up() {
        let burnt: Vec<[f32; 2]> = std::thread::scope(|s| {
            let fires: Vec<_> = (1..=6)
                .map(|seed| {
                    s.spawn(move || {
                        let mut fire = about_to(What::Snapped, seed, 4.0);
                        let x = fire.beat.x;
                        let mut over = |seconds: u32| {
                            let steps = (0..seconds * 60).map(|_| {
                                fire.steps(1, &Params::default());
                                let (nx, h) = (fire.sim.nx, fire.sim.h);
                                let at = |k: usize| ((k % nx) as f32 + 0.5 - 0.5 * nx as f32) * h;
                                let burn = fire.sim.burn.iter().enumerate();
                                let near = burn.filter(|&(k, _)| (at(k) - x).abs() < 0.12);
                                near.map(|(_, burn)| burn).sum::<f32>()
                            });
                            steps.sum::<f32>() / (seconds * 60) as f32
                        };
                        let calm = over(4);
                        [calm, over(5)]
                    })
                })
                .collect();
            fires.into_iter().map(|f| f.join().unwrap()).collect()
        });
        let [calm, flared] = [0, 1].map(|n| burnt.iter().map(|b| b[n]).sum::<f32>());
        assert!(flared > 1.25 * calm, "{calm}, then {flared}: {burnt:?}");
    }

    /// The fire is the same however its steps are grouped while a new log comes and lands,
    /// and it burns on around the log.
    #[test]
    fn a_new_log_lands_alike_in_any_group() {
        let burn = |group: u32| {
            let mut fire = about_to(What::Brought, 3, 0.5);
            let mut frame = Frame::new(120, 80);
            let mut shown = Vec::new();
            for n in (0..240).step_by(group as usize) {
                let before = fire.sim.heat.iter().sum::<f32>();
                fire.steps(group, &Params::default());
                let after = fire.sim.heat.iter().sum::<f32>();
                assert!(after > 0.7 * before, "step {n}: {before} then {after}");
                if (n + group) % 6 == 0 {
                    fire.render(&mut frame);
                    shown.push(frame.clone());
                }
            }
            shown
        };
        let one = burn(1);
        for group in [2, 3] {
            assert!(one == burn(group), "in groups of {group} the fire differs");
        }
    }

    /// In a fire that just burns on in one window, the picture shows a log on its way and as
    /// it falls apart. The flow has a new log as it lands, a second after it set out, and
    /// the halves of a log a second after it snapped.
    #[test]
    fn the_picture_and_the_flow_have_the_wood_as_it_lands() {
        for what in [What::Brought, What::Snapped] {
            let mut fire = about_to(what, 3, 0.1);
            let mut frame = Frame::new(120, 80);
            let lands = fire.beat.at + f64::from(LAYING);
            while fire.wood < lands + f64::from(DT) {
                fire.steps(1, &Params::default());
                fire.render(&mut frame);
                let shape = fire.scene.shape();
                let whole = Scene::new(fire.hearth, shape, VIEW_HEIGHT, 1.0, fire.wood);
                let lit = |s: scene::Surface| s.glow + 4.0 * s.albedo[1] + s.gas;
                let shown = fire.scene.surfaces().pixels();
                let pixels = shown.zip(whole.surfaces().pixels());
                // It draws a log again once that has moved by a part of a pixel.
                let old = pixels.filter(|&(a, b)| (lit(a) - lit(b)).abs() > 0.3);
                let old = old.count();
                assert!(old < 10, "{what:?}: {old} pixels show the wood as it was");
            }
            assert_flow_holds_the_wood(&fire);
        }
    }

    /// The rows that show only the wall take a shorter way through the light than others, to
    /// the same picture: while a new log comes down past the wall, and while the bed fades to
    /// another width.
    #[test]
    fn a_row_of_wall_is_lit_like_any_other() {
        for glyphs in Glyphs::ALL {
            let mut fire = about_to(What::Brought, 2, 0.1);
            let mut frame = Frame::new(0, 0);
            frame.resize(120, 40, glyphs);
            let (w, h) = (frame.width(), frame.height());
            let (mut bare, mut fading) = (Vec::new(), 0);
            for n in 0..180 {
                let params = Params {
                    spread: if n < 120 { 1.0 } else { 0.5 },
                    ..Params::default()
                };
                if n == 120 {
                    (fire.aim, fire.spread) = (0.5, 0.5);
                }
                fire.steps(1, &params);
                fire.render(&mut frame);
                let hearth = if fire.blend_hearth() {
                    fading += 1;
                    &fire.blended
                } else {
                    fire.scene.surfaces()
                };
                bare.push((0..h).filter(|&y| hearth.is_bare(y)).count());
                // The same hearth with no row known to be bare.
                let pixels: Vec<scene::Surface> = hearth.pixels().collect();
                let plain = Surfaces::from_pixels(w, &pixels);
                let mut other = frame.clone();
                let fine = glyphs == Glyphs::Sextant;
                let (sim, embers, sparks) = (&fire.sim, &fire.embers, &fire.sparks);
                (fire.renderer).render(sim, &plain, embers, sparks, &mut other, fine);
                assert!(frame == other, "{glyphs:?}: the wall differs at step {n}");
            }
            let (least, most) = (bare[..120].iter().min(), bare[..120].iter().max());
            assert!(
                most > Some(&(h / 3)),
                "{glyphs:?}: hardly any wall: {bare:?}"
            );
            assert!(least < most, "{glyphs:?}: no log came: {bare:?}");
            assert!(fading > 0, "{glyphs:?}: the bed did not fade");
        }
    }

    /// A window that changes size while a new log is on its way still gets the log, in the
    /// picture and in the flow.
    #[test]
    fn a_resize_keeps_a_log_that_is_on_its_way() {
        let mut coming = 0;
        for seed in 2..=5 {
            let mut fire = about_to(What::Brought, seed, 0.5);
            fire.steps(60, &Params::default());
            coming += missing(&fire, fire.wood + 1.0);
            fire.render(&mut Frame::new(160, 100));
            fire.steps(120, &Params::default());
            assert_flow_holds_the_wood(&fire);
        }
        assert!(
            coming > 200,
            "the logs already lie in the flow: {coming} cells"
        );
    }

    /// A wider window can show a place on the bed whose log is on its way there. The log
    /// lands as fast as any, even over a smouldering bed, and enters the flow.
    #[test]
    fn a_wider_window_finds_a_log_on_its_way() {
        let mut fire = Fire::new(3);
        fire.render(&mut Frame::new(60, 80));
        let wide = Scene::plan(fire.hearth, (160, 80, 1.0), VIEW_HEIGHT, 1.0);
        let mut beat = wide.next_beat(100.0);
        while beat.what != What::Brought || !(0.5..0.7).contains(&beat.x.abs()) {
            beat = wide.next_beat(beat.at);
        }
        fire.burn_on(beat.at + 0.5);
        assert_eq!(
            fire.rests, fire.wood,
            "the narrow window has the log in sight"
        );
        fire.render(&mut Frame::new(160, 80));
        let smoulder = Params {
            intensity: 0.0,
            ..Params::default()
        };
        fire.steps(32, &smoulder);
        assert!(fire.wood > beat.at + 1.0, "the log hangs in the air");
        assert_flow_holds_the_wood(&fire);
    }

    /// No log hangs in the air or stands half fallen while a fresh fire leaves its wood as
    /// it was laid, and the flow holds all of it, then and once the wood burns.
    #[test]
    fn a_fresh_fire_lies_still_until_its_wood_burns() {
        for seed in [1963, 4175, 2780, 3287] {
            let mut fire = Fire::new(seed);
            fire.render(&mut Frame::new(120, 60));
            let moves = fire.scene.drift(fire.wood, fire.wood + 0.001);
            assert!(moves < 1e-5, "seed {seed}: a log hangs in the air");
            assert_flow_holds_the_wood(&fire);
            fire.age = QUIET;
            fire.steps(120, &Params::default());
            assert_flow_holds_the_wood(&fire);
        }
    }

    /// While nothing happens to the wood it still burns thinner, and the flow follows it.
    #[test]
    fn the_flow_follows_the_wood_as_it_burns_away() {
        let compact = Params {
            spread: 0.0,
            ..Params::default()
        };
        let mut stale = 0;
        for seed in 4..=7 {
            let mut fire = Fire::new(seed);
            fire.render(&mut Frame::new(120, 80));
            fire.steps(0, &compact);
            while fire.beat.at - fire.wood < 400.0 {
                fire.burn_on(fire.beat.at + 1.0);
            }
            fire.wood += 350.0;
            stale += missing(&fire, fire.wood);
            fire.steps(150, &compact);
            assert_flow_holds_the_wood(&fire);
        }
        assert!(stale > 80, "the wood hardly burnt: {stale} cells");
    }

    /// A fire warmed up to watch its wood stops about a second before a log in sight snaps
    /// or is brought, however fast the wood burns.
    #[test]
    fn a_warm_up_ends_just_before_the_wood_stirs() {
        for intensity in [0.0, 0.6, 1.0] {
            for stir in [1, 3] {
                let mut fire = Fire::new(1);
                fire.render(&mut Frame::new(30, 30));
                let params = Params {
                    intensity,
                    ..Params::default()
                };
                fire.warm_up(5.0, stir, &params);
                assert!(fire.rests <= fire.wood, "the wood moves already");
                let mut waited = 0;
                while fire.wood >= fire.rests {
                    fire.steps(1, &params);
                    waited += 1;
                    assert!(waited < 90, "at {intensity}, {stir}: nothing happens");
                }
                assert!(waited > 30, "at {intensity}, {stir}: {waited} steps");
            }
        }
    }

    /// A small fire burns its wood slowly and a roaring one fast, and a fresh one leaves it
    /// as it was laid until it has taken hold.
    #[test]
    fn wood_lasts_longer_in_a_smaller_fire() {
        let after = |intensity: f32, seconds: u32| {
            let mut fire = Fire::new(5);
            fire.render(&mut Frame::new(16, 16));
            let params = Params {
                intensity,
                ..Params::default()
            };
            fire.steps(60 * seconds, &params);
            fire.wood
        };
        assert_eq!(after(1.0, 50), 0.0);
        let [low, usual, high] = [0.0, 0.6, 1.0].map(|i| after(i, 80));
        assert!(0.0 < low && 3.0 * low < usual && 1.3 * usual < high);
    }
}
