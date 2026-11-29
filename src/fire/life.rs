//! The slow life of the fire: where the wood gives off gas and how much, and how the
//! air of the room moves. Each is smooth noise over time, keyed from the fire's seed.

use super::noise::{Noise, Rng};
use super::scene::{Source, burning, burning_length};
use super::sim::{DEPTH, Sim};
use crate::params::Params;

/// Cross-section of fully open vent the wood offers per meter of burning bed, square
/// meters per meter: about what a row of logs with a gap every 0.3 m offers. Fuel is
/// given per meter of bed, so the flames stand as tall over any layout of the wood and
/// at any width, and the wood only decides where the gas comes off.
const VENTS: f32 = 0.01;
/// Gas the wood gives off, litres a second per meter of burning bed, at intensity 0,
/// where it smoulders, at a half, and at 1, where it roars. The same gas comes off a
/// meter of bed at every spread.
const GAS: [f32; 3] = [1.0, 50.0, 500.0];
/// Up to this intensity the wood passes smoothly from smouldering, where its gas comes
/// off only where air reaches the char, to flaming, where the flames heat it all over.
const FLAMING_FROM: f32 = 0.1;
/// Smouldering char glows only as fast as air reaches it: the room air the chimney
/// draws past. In a stream slower than this, m/s, the wood gives off gas about in step
/// with its speed, and at this speed half of what a fast stream would draw. A crack or
/// a corner the stream misses gives off little, so no gas gathers there to hold a flame.
const SMOULDERING_AIR: f32 = 1.0;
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
    /// How far the wood flames rather than smoulders, 0 to 1.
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
        }
    }

    pub(crate) fn weather(&self, t: f64, params: &Params) -> Weather {
        let intensity = fraction(params.intensity);
        let draft = params.draft.clamp(0.0, 1.0);
        let supply = (SUPPLY_SPREAD * self.supply.fbm(t / SUPPLY_LIFE, 3)).exp();
        let flaming = smooth_edge(intensity / FLAMING_FROM);
        // Litres a second per meter of bed, as volume per volume of open vent.
        let per_vent = 1e-3 / (VENTS * DEPTH);
        let wood = gas_per_meter(intensity) * per_vent;
        let unrest = STILL_AIR + draft * (1.0 + 0.5 * self.unrest.fbm(t / UNREST_LIFE, 2));
        let gust = self.gust.fbm(t / GUST_LIFE, 3);
        let shear = self.shear.fbm(t / (1.7 * GUST_LIFE), 2);
        Weather {
            release: wood * supply,
            flaming,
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

    /// Writes the gas that the hot wood and embers give off into the cells that
    /// `sources` names, and the embers' heat, as far as `reach` from the middle.
    /// The whole fire heats the wood, so the gas of all the sources together follows
    /// `weather.release` and the length of bed that burns, and only its share among
    /// them wanders. Wood that smoulders gives off its share where air reaches it.
    /// Returns that length within the grid, meters.
    pub(crate) fn fill_sources(
        &self,
        sim: &mut Sim,
        sources: &[Source],
        t: f64,
        weather: &Weather,
        reach: f32,
    ) -> f32 {
        let drift = 1.5 * f64::from(self.drift.fbm(t / (4.0 * VENT_LIFE), 2));
        let flaming = weather.flaming;
        let (mut shares, mut whole) = (0.0, 0.0);
        for s in sources {
            let lit = burning(s.x, reach);
            let x = f64::from(s.x + VENT_SLANT * s.y);
            let patch = self.patches.at(x / PATCH_SPACING, t / PATCH_LIFE);
            let vent = self.vents.at(x / VENT_SPACING + drift, t / VENT_LIFE);
            let puff = self.puffs.at(x / PUFF_SPACING, t / PUFF_LIFE);
            let open = smooth_edge((vent + 0.3 * puff + VENT_BIAS) / VENT_RAMP);
            let fed = if flaming < 1.0 {
                let air = sim.draft_speed(s.cell);
                flaming + (1.0 - flaming) * air / (air + SMOULDERING_AIR)
            } else {
                1.0
            };
            let share = lit * open * (PATCH_SWING * patch).exp() * s.gas * fed;
            sim.release[s.cell] = share;
            sim.embers[s.cell] = lit * EMBER_RATE * s.heat;
            shares += share;
            whole += lit * s.gas;
        }
        // The fire may burn on past the grid, where it feeds no source.
        let half = 0.5 * sim.nx as f32 * sim.h;
        let length = burning_length(reach) - burning_length(reach - half);
        let vents = VENTS * length / (sim.h * sim.h);
        let scale = weather.release * vents / shares.max(whole / MOST_GATHERED).max(1e-9);
        for s in sources {
            sim.release[s.cell] *= scale;
        }
        length
    }
}

/// Gas the wood gives off at `intensity`, from 0 to 1, in litres a second per meter of
/// burning bed: through the three of `GAS` along `g = low + a (x^(2i) - 1)`. It grows
/// slowly at the low end, as a logarithm would, so the small flames get fine steps, and
/// steeply toward the top.
pub fn gas_per_meter(intensity: f32) -> f32 {
    let [low, half, high] = GAS;
    // The growth over half the range, which puts the curve through all three.
    let x = (high - low) / (half - low) - 1.0;
    let a = (half - low) / (x - 1.0);
    low + a * (x.powf(2.0 * fraction(intensity)) - 1.0)
}

/// `x` within 0 and 1, and 0 for a NaN.
fn fraction(x: f32) -> f32 {
    if x.is_nan() { 0.0 } else { x.clamp(0.0, 1.0) }
}

/// 0 below 0, 1 above 1, smooth between.
fn smooth_edge(x: f32) -> f32 {
    let t = x.clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The gas runs through 1 litre a second per meter at intensity 0, 50 at a half and
    /// 500 at 1, rises with every percent, and by more with each percent than with the
    /// one before, so the low end is the finest.
    #[test]
    fn the_gas_runs_through_its_three_ends_and_rises_ever_faster() {
        for (intensity, want) in [(0.0, 1.0), (0.5, 50.0), (1.0, 500.0)] {
            let got = gas_per_meter(intensity);
            assert!(
                (got / want - 1.0).abs() < 1e-4,
                "{intensity}: {got}, not {want}"
            );
        }
        let gas: Vec<f32> = (0..=100u8)
            .map(|p| gas_per_meter(f32::from(p) / 100.0))
            .collect();
        let steps: Vec<f32> = gas.windows(2).map(|g| g[1] - g[0]).collect();
        assert!(steps.iter().all(|&s| s > 0.0), "{gas:?}");
        assert!(steps.windows(2).all(|s| s[1] > s[0]), "{steps:?}");
        assert_eq!(gas_per_meter(-1.0), 1.0);
        assert_eq!(gas_per_meter(f32::NAN), 1.0);
        assert_eq!(gas_per_meter(2.0), gas_per_meter(1.0));
    }
}
