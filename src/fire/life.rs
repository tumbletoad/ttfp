//! The slow life of the fire: where the wood gives off gas and how much, and how the
//! air of the room moves. Each is smooth noise over time, keyed from the fire's seed.

use super::noise::{Noise, Rng};
use super::scene::{BED_TOP, Source, burning, burning_length};
use super::sim::{DEPTH, Sim};
use crate::params::Params;

/// Gas the wood releases at full intensity, volume per volume of a fully open vent
/// per second, on average over the vents.
const RELEASE: f32 = 36.0;
/// Cross-section of fully open vent the wood offers per meter of burning bed, square
/// meters per meter: about what a row of logs with a gap every 0.3 m offers. Fuel is
/// given per meter of bed, so the flames stand as tall over any layout of the wood and
/// at any width, and the wood only decides where the gas comes off.
const VENTS: f32 = 0.01;
/// Share of that gas the wood still gives off at intensity 0, where it smoulders.
const IDLE_RELEASE: f32 = 0.12;
/// Gas that comes off too slowly holds no flame: it leaves unburnt with the smoke.
/// A flame holds on the stretch of wood that gives off the most gas, and on the
/// stretches that give off nearly as much: at least e to the minus how strongly the
/// fire flames, as a share of the most. The fire's heat sets that. It is this much at
/// intensity 0 and climbs by this much for each unit of intensity, so from about 0.5
/// on the fire flames on all but a trace of its gas. Where the fire smoulders, its
/// flaming rises now and then, for the whole fire at once, to this many times how far
/// a slow noise passes this level. The noise changes over about this many seconds.
/// So smouldering wood flames now and then, for a moment and mostly in one place,
/// however wide the bed. Over this much flaming a stretch's flame grows from nothing
/// to its full gas.
const FLAMING: f32 = -0.6;
const FLAMING_RISE: f32 = 12.0;
const FLARE_SWING: f32 = 3.0;
const FLARE_FROM: f32 = 0.3;
const FLARE_LIFE: f64 = 2.0;
const FLAME_RAMP: f32 = 1.0;
/// How fast the embers bring the gas above them to their temperature, per second.
const EMBER_RATE: f32 = 12.0;
/// A vent opens as the wood's noise plus this bias climbs from 0 to the ramp. A higher
/// bias opens more of the wood.
const VENT_BIAS: f32 = 0.5;
const VENT_RAMP: f32 = 0.4;
/// Faces stacked above one another vent apart: the noise runs along a slant this
/// steep, meters across per meter up.
const VENT_SLANT: f32 = 0.6;
/// Typical distance between vents, meters, and the time a layout of vents lasts, seconds.
const VENT_SPACING: f64 = 0.06;
const VENT_LIFE: f64 = 20.0;
/// Size of the stretches of wood that burn well or poorly, about one source of flame
/// each, meters, how long they last, seconds, and how far their share of the gas
/// wanders, as the log of a factor. The sources take turns being the tallest.
const PATCH_SPACING: f64 = 0.12;
const PATCH_LIFE: f64 = 6.0;
const PATCH_SWING: f32 = 1.5;
/// Where the wood burns poorly all over, the stretches that burn best give off at
/// most this many times their usual gas.
const MOST_GATHERED: f32 = 20.0;
/// Size and time scale of the puffs within a vent.
const PUFF_SPACING: f64 = 0.04;
const PUFF_LIFE: f64 = 1.2;
/// How far the fuel supply of the whole fire wanders, as the log of a factor, and
/// over how many seconds.
const SUPPLY_SPREAD: f32 = 0.2;
const SUPPLY_LIFE: f64 = 70.0;
/// Sideways air speed of a gust at full draft, m/s, and how long a gust lasts.
const WIND: f32 = 0.35;
const GUST_LIFE: f64 = 5.0;
/// Strength of the eddies of restless air near the bed at full draft, m/s², their
/// size, how fast they rise, and up to what share of the height they reach.
const STIR: f32 = 2.0;
const EDDY_SIZE: f64 = 0.05;
const EDDY_RISE: f64 = 0.3;
const EDDY_REACH: f32 = 0.5;
/// A fire puffs across its depth at about 1.5 / sqrt(depth) Hz, measured on pool fires
/// from 3 cm to 50 m across: here 3 Hz. The air drawn in from in front and behind
/// rolls up against the rising gas into a vortex, which pinches the flame off and rises
/// with it, a new one about every fire's depth up. The picture is a slice through the
/// fire and cannot hold vortices that turn about its own plane, so the air they mix in
/// follows their phase instead: this share of it comes and goes with each puff. Low
/// over the ember bed the flame burns steadily, and only its upper part comes and
/// goes: the pinch starts half a depth above the bed and is full from one depth. From
/// one and a half depths the vortex breaks up, gone by two. A pinch much stronger or
/// lower dims and brightens the bright lower flames of a stretch together, and a small
/// fire's whole picture pulses with them.
const PUFF_RATE: f32 = 3.0;
const PINCH: f32 = 0.4;
/// A stretch of bed about as long as the fire is deep puffs on its own. Neighbouring
/// stretches drift in and out of step over about this many seconds.
const PINCH_DRIFT: f64 = 3.0;
/// Restlessness of the air in a still room, and over how many seconds it wanders.
const STILL_AIR: f32 = 0.15;
const UNREST_LIFE: f64 = 40.0;

pub(crate) struct Life {
    supply: Noise,
    patches: Noise,
    vents: Noise,
    puffs: Noise,
    drift: Noise,
    unrest: Noise,
    gust: Noise,
    shear: Noise,
    eddies: Noise,
    pinches: Noise,
    flares: Noise,
}

/// What the slow processes ask of the simulation for one step.
pub(crate) struct Weather {
    /// Gas a fully open vent releases now.
    pub(crate) release: f32,
    /// How strongly the fire flames now, see `FLAMING`.
    pub(crate) flaming: f32,
    /// Sideways speed of the room's air at the floor and at the top, m/s.
    pub(crate) wind: [f32; 2],
    /// How restless the air is now, around 1 at full draft.
    pub(crate) unrest: f32,
}

impl Life {
    pub(crate) fn new(rng: &mut Rng) -> Self {
        let [
            supply,
            patches,
            vents,
            puffs,
            drift,
            unrest,
            gust,
            shear,
            eddies,
        ] = std::array::from_fn(|_| Noise::new(rng));
        Self {
            supply,
            patches,
            vents,
            puffs,
            drift,
            unrest,
            gust,
            shear,
            eddies,
            pinches: eddies.derived(1),
            flares: supply.derived(1),
        }
    }

    pub(crate) fn weather(&self, t: f64, params: &Params) -> Weather {
        let intensity = params.intensity.clamp(0.0, 1.0);
        let draft = params.draft.clamp(0.0, 1.0);
        let supply = (SUPPLY_SPREAD * self.supply.fbm(t / SUPPLY_LIFE, 3)).exp();
        let unrest = STILL_AIR + draft * (1.0 + 0.5 * self.unrest.fbm(t / UNREST_LIFE, 2));
        let gust = self.gust.fbm(t / GUST_LIFE, 3);
        let shear = self.shear.fbm(t / (1.7 * GUST_LIFE), 2);
        let flare = self.flares.fbm(t / FLARE_LIFE, 2);
        Weather {
            release: RELEASE * (IDLE_RELEASE + (1.0 - IDLE_RELEASE) * intensity) * supply,
            flaming: (FLAMING + FLAMING_RISE * intensity).max(FLARE_SWING * (flare - FLARE_FROM)),
            wind: [
                unrest * WIND * (gust - 0.3 * shear),
                unrest * WIND * (gust + shear),
            ],
            unrest,
        }
    }

    /// Writes the stream function of the eddies near the bed, which rise and turn
    /// over. It is 0 at the floor, so no air passes through it.
    pub(crate) fn fill_eddies(&self, sim: &mut Sim, t: f64, unrest: f32) {
        let (nx, ny, h) = (sim.nx, sim.ny, sim.h);
        let reach = EDDY_REACH * ny as f32;
        let top = (reach.ceil() as usize).min(ny + 1);
        let amp = STIR * unrest * EDDY_SIZE as f32;
        let left = f64::from(-0.5 * nx as f32 * h) / EDDY_SIZE;
        let step = f64::from(h) / EDDY_SIZE;
        for j in 0..top {
            let up = j as f32 / reach;
            let gain = amp * (1.0 - up) * (8.0 * up).min(1.0);
            let y = f64::from(j as f32) * step - t * EDDY_RISE / EDDY_SIZE;
            let row = &mut sim.eddies[j * (nx + 1)..(j + 1) * (nx + 1)];
            self.eddies.row(left, step, y, row);
            for psi in row {
                *psi *= gain;
            }
        }
    }

    /// Writes how much of its usual air from in front and behind each cell mixes in
    /// at time `t`, as the fire puffs across its depth.
    pub(crate) fn fill_pinches(&self, sim: &mut Sim, t: f64) {
        let (nx, h) = (sim.nx, sim.h);
        let tau = std::f32::consts::TAU;
        let left = f64::from(-0.5 * nx as f32 * h / DEPTH);
        let mut phase = vec![0.0; nx];
        self.pinches
            .row(left, f64::from(h / DEPTH), t / PINCH_DRIFT, &mut phase);
        // Over the whole time, the phase of each stretch.
        let turn = (t * f64::from(PUFF_RATE)).fract() as f32;
        let along: Vec<(f32, f32)> = phase
            .iter()
            .map(|&p| (tau * (turn + p)).sin_cos())
            .collect();
        for (j, row) in sim.pinch.chunks_exact_mut(nx).enumerate() {
            let y = (j as f32 + 0.5) * h;
            let above = (y - BED_TOP) / DEPTH;
            let grown = (2.0 * above - 1.0).min(4.0 - 2.0 * above).clamp(0.0, 1.0);
            // Each puff rises one depth of fire in one period.
            let (up_sin, up_cos) = (tau * y / DEPTH).sin_cos();
            for (pinch, &(s, c)) in row.iter_mut().zip(&along) {
                *pinch = 1.0 + PINCH * grown * (s * up_cos - c * up_sin);
            }
        }
    }

    /// Writes the gas that the hot wood and embers give off into the cells that
    /// `sources` names, and the embers' heat, as far as `reach` from the middle.
    /// The whole fire heats the wood, so the gas of all the sources together follows
    /// `release` and the length of bed that burns, and only its share among them
    /// wanders. Of that gas, only what comes off fast enough to hold a flame as the
    /// fire flames now, `flaming`, enters the flow.
    pub(crate) fn fill_sources(
        &self,
        sim: &mut Sim,
        sources: &[Source],
        t: f64,
        weather: &Weather,
        reach: f32,
    ) {
        let drift = 1.5 * f64::from(self.drift.fbm(t / (4.0 * VENT_LIFE), 2));
        let (mut shares, mut whole, mut most) = (0.0, 0.0, 0.0f32);
        for s in sources {
            let lit = burning(s.x, reach);
            let x = f64::from(s.x + VENT_SLANT * s.y);
            let patch = self.patches.at(x / PATCH_SPACING, t / PATCH_LIFE);
            let vent = self.vents.at(x / VENT_SPACING + drift, t / VENT_LIFE);
            let puff = self.puffs.at(x / PUFF_SPACING, t / PUFF_LIFE);
            let open = smooth_edge((vent + 0.3 * puff + VENT_BIAS) / VENT_RAMP);
            let share = lit * open * (PATCH_SWING * patch).exp() * s.gas;
            sim.release[s.cell] = share;
            sim.embers[s.cell] = lit * EMBER_RATE * s.heat;
            shares += share;
            whole += lit * s.gas;
            most = most.max(share);
        }
        // The fire may burn on past the grid, where it feeds no source.
        let half = 0.5 * sim.nx as f32 * sim.h;
        let length = burning_length(reach) - burning_length(reach - half);
        let vents = VENTS * length / (sim.h * sim.h);
        let scale = weather.release * vents / shares.max(whole / MOST_GATHERED).max(1e-9);
        for s in sources {
            let share = sim.release[s.cell];
            let flames = if share > 0.0 {
                smooth_edge(((share / most).ln() + weather.flaming) / FLAME_RAMP)
            } else {
                0.0
            };
            sim.release[s.cell] = share * scale * flames;
        }
    }
}

/// 0 below 0, 1 above 1, smooth between.
fn smooth_edge(x: f32) -> f32 {
    let t = x.clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}
