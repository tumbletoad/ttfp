//! The slow life of the fire: where the bed gives off gas and how much, and how the
//! air of the room moves. Each is smooth noise over time, keyed from the fire's seed.

use super::noise::{Noise, Rng};
use super::sim::Sim;
use crate::params::Params;

/// Gas a fully open vent releases at full intensity, volume per volume per second.
const RELEASE: f32 = 22.0;
/// Share of that gas the bed still gives off at intensity 0, where only the embers
/// glow and small flames lick up now and then.
const IDLE_RELEASE: f32 = 0.12;
/// The bed releases gas up to this height above the floor, meters.
const BED_DEPTH: f32 = 0.035;
/// Share of the width the bed covers.
const BED_WIDTH: f32 = 0.72;
/// How fast the embers bring the gas above them to their temperature, per second.
const EMBER_RATE: f32 = 12.0;
/// A vent opens as the bed's noise plus this bias climbs from 0 to the ramp. A higher
/// bias opens more of the bed.
const VENT_BIAS: f32 = 0.35;
const VENT_RAMP: f32 = 0.4;
/// Gas from a vent spreads this far to each side before it leaves the bed, meters.
const GAS_SPREAD: f32 = 0.015;
/// Typical distance between vents, meters, and the time a layout of vents lasts, seconds.
const VENT_SPACING: f64 = 0.06;
const VENT_LIFE: f64 = 20.0;
/// Size of the stretches of bed that burn well or poorly, meters, and how long they last.
const PATCH_SPACING: f64 = 0.25;
const PATCH_LIFE: f64 = 60.0;
/// Size and time scale of the puffs within a vent.
const PUFF_SPACING: f64 = 0.04;
const PUFF_LIFE: f64 = 1.2;
/// How far the fuel supply wanders, as a factor, and over how many seconds.
const SUPPLY_SPREAD: f32 = 0.45;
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
}

/// What the slow processes ask of the simulation for one step.
pub(crate) struct Weather {
    /// Gas a fully open vent releases now.
    pub(crate) release: f32,
    /// Sideways speed of the room's air at the floor and at the top, m/s.
    pub(crate) wind: [f32; 2],
    /// How restless the air is now, around 1 at full draft.
    pub(crate) unrest: f32,
}

impl Life {
    pub(crate) fn new(rng: &mut Rng) -> Self {
        Self {
            supply: Noise::new(rng),
            patches: Noise::new(rng),
            vents: Noise::new(rng),
            puffs: Noise::new(rng),
            drift: Noise::new(rng),
            unrest: Noise::new(rng),
            gust: Noise::new(rng),
            shear: Noise::new(rng),
            eddies: Noise::new(rng),
        }
    }

    pub(crate) fn weather(&self, t: f64, params: &Params) -> Weather {
        let intensity = params.intensity.clamp(0.0, 1.0);
        let draft = params.draft.clamp(0.0, 1.0);
        let supply = (SUPPLY_SPREAD * self.supply.fbm(t / SUPPLY_LIFE, 3)).exp();
        let unrest = STILL_AIR + draft * (1.0 + 0.5 * self.unrest.fbm(t / UNREST_LIFE, 2));
        let gust = self.gust.fbm(t / GUST_LIFE, 3);
        let shear = self.shear.fbm(t / (1.7 * GUST_LIFE), 2);
        Weather {
            release: RELEASE * (IDLE_RELEASE + (1.0 - IDLE_RELEASE) * intensity) * supply,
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

    /// Writes the fuel source map and the ember heat along the floor.
    pub(crate) fn fill_bed(&self, sim: &mut Sim, t: f64, release: f32) {
        let (nx, h) = (sim.nx, sim.h);
        let half = 0.5 * BED_WIDTH * nx as f32 * h;
        let rows = ((BED_DEPTH / h).ceil() as usize).clamp(1, sim.ny);
        let drift = 1.5 * f64::from(self.drift.fbm(t / (4.0 * VENT_LIFE), 2));
        let x_at = |i: usize| (i as f32 + 0.5 - 0.5 * nx as f32) * h;
        let vents: Vec<f32> = (0..nx)
            .map(|i| {
                let x = f64::from(x_at(i));
                let patch = self.patches.at(x / PATCH_SPACING, t / PATCH_LIFE);
                let vent = self.vents.at(x / VENT_SPACING + drift, t / VENT_LIFE);
                let puff = self.puffs.at(x / PUFF_SPACING, t / PUFF_LIFE);
                let sum = vent + 0.5 * patch + 0.3 * puff;
                smooth_edge((sum + VENT_BIAS) / VENT_RAMP)
            })
            .collect();
        let vents = spread(&vents, (GAS_SPREAD / h).round() as usize);
        for (i, open) in vents.iter().enumerate() {
            let edge = smooth_edge(4.0 * (1.0 - x_at(i).abs() / half.max(1e-6)));
            for j in 0..rows {
                let depth = 1.0 - j as f32 / rows as f32;
                let k = j * nx + i;
                sim.release[k] = release * open * edge * depth;
                sim.embers[k] = EMBER_RATE * edge * depth;
            }
        }
    }
}

/// Each value averaged with its neighbors up to `r` away, twice over, which spreads
/// it like a tent. Past the ends, the end value goes on.
fn spread(values: &[f32], r: usize) -> Vec<f32> {
    let average = |v: &[f32]| -> Vec<f32> {
        let last = v.len() as isize - 1;
        (0..v.len() as isize)
            .map(|i| {
                let sum: f32 = (i - r as isize..=i + r as isize)
                    .map(|j| v[j.clamp(0, last) as usize])
                    .sum();
                sum / (2 * r + 1) as f32
            })
            .collect()
    };
    average(&average(values))
}

/// 0 below 0, 1 above 1, smooth between.
fn smooth_edge(x: f32) -> f32 {
    let t = x.clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}
