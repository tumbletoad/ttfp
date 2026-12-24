//! The slow life of the fire: where the wood gives off gas and how much, and how the
//! air of the room moves. Each is smooth noise over time, keyed from the fire's seed.

use super::noise::{Noise, Rng};
use super::scene::{BED_GAS, BED_TOP, Source, burning, burning_length, layer};
use super::sim::{DEPTH, DT, Sim};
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
/// The stretches that burn well creep back and forth along the wood, by up to this far,
/// meters, over stretches of this size, meters, in this many seconds: a log's glowing
/// char flares where air reaches it, and moves on as it burns through.
const WANDER: f64 = 0.1;
const WANDER_SIZE: f64 = 0.4;
const WANDER_LIFE: f64 = 8.0;
/// Where the wood burns poorly all over, the stretches that burn best give off at
/// most this many times their usual gas.
const MOST_GATHERED: f32 = 20.0;
/// A face of wood gives off its gas only so fast: no faster than it leaves across the
/// layer of air it comes off into at this speed, m/s. Where the fire asks for more,
/// more of the wood flames, as the flaming zone of a real fire grows with its burning
/// rate, instead of a few cells filling with gas too rich to burn.
pub(crate) const EXIT: f32 = 2.0;
/// Size and time scale of the puffs within a vent.
const PUFF_SPACING: f64 = 0.04;
const PUFF_LIFE: f64 = 1.2;
/// Low flames lick over the embers in the gaps between the tall ones, now here, now there:
/// this far apart, meters, for about this long, seconds, on this share of the gas of an open
/// vent. They come up where the noise is over the bias, in full from the ramp on. Wider or
/// more of them would draw together into tall flames.
const LICK: f32 = 0.2;
const LICK_SPACING: f64 = 0.08;
const LICK_LIFE: f64 = 1.6;
const LICK_BIAS: f32 = 0.3;
const LICK_RAMP: f32 = 0.35;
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
/// Room air comes in through the open front of the hearth in gusts: the stream the
/// chimney draws through the opening is turbulent even in a still room, and the room's
/// own air moves. Along the bed the inflow swings about its mean by up to this share in
/// a still room, and this much more per unit of unrest, in eddies of these sizes,
/// meters, and lives, seconds, weighted so. The largest are about as large as the
/// opening is tall.
const GUST_STILL: f32 = 0.15;
const GUST_SWING: f32 = 0.25;
const GUSTS: [(f64, f64, f32); 3] = [(0.4, 2.5, 1.0), (0.2, 1.0, 0.7), (0.1, 0.4, 0.45)];
/// The air drawn in from in front and behind does not close on a broad flame as a flat
/// sheet. It folds in between the tongues, in pockets about this far apart, meters, that
/// last about this long, seconds. There it mixes in more strongly than the base rate, by up
/// to this share of it, and into the tongues between them more weakly, down to the least
/// share. That floor cuts off only the weak side, so on average about a fifth more air mixes
/// in than at the base rate. Pockets that come and go faster than this drown the puffing of
/// the flames.
const FOLD_SIZE: f64 = 0.07;
const FOLD_LIFE: f64 = 1.2;
const FOLD_SWING: f32 = 2.0;
const FOLD_LEAST: f32 = 0.6;
/// The pockets creep along the bed at this speed, m/s, so that over minutes no place has
/// more of them than another.
const FOLD_CREEP: f64 = 0.02;
/// They form over this height above the bed, meters, and rise with the gas. In the flames
/// it rises at the first of these speeds at the bed, m/s, and at the second faster for each
/// meter above it: about 1 m/s at 6 cm and 4 at 40.
const FOLD_FROM: f32 = 0.03;
const FOLD_RISE: (f32, f32) = (0.4, 9.5);
/// The pockets are worked out at the bed this often, seconds. Each height shows those that
/// left the bed when its gas did.
const FOLD_EVERY: f32 = 0.05;
/// Restlessness of the air in a still room, and over how many seconds it wanders.
const STILL_AIR: f32 = 0.15;
const UNREST_LIFE: f64 = 40.0;

/// A log that snaps bares fresh faces to the fire, and a log just laid is slow to catch, and
/// then its bark burns. Either gives off as much gas as this many meters of bed beside the
/// rest of the fire, at most, and takes the first of these times to flare up and the second
/// to die down, seconds.
const SNAPPED: (f32, (f32, f32)) = (0.35, (0.5, 7.0));
const CAUGHT: (f32, (f32, f32)) = (0.4, (20.0, 30.0));
/// A flare reaches about this far to either side, meters.
const FLARE_REACH: f32 = 0.06;

/// Flames that flare up over the wood in one place, beside the rest of the fire.
pub(crate) struct Flare {
    /// Where, meters from the middle, and how long ago it began, seconds.
    x: f32,
    age: f32,
    /// Its gas and its times, as for `SNAPPED`.
    gas: f32,
    times: (f32, f32),
}

impl Flare {
    pub(crate) fn snapped(x: f32) -> Self {
        let (gas, times) = SNAPPED;
        Self {
            x,
            age: 0.0,
            gas,
            times,
        }
    }

    pub(crate) fn caught(x: f32) -> Self {
        let (gas, times) = CAUGHT;
        Self {
            x,
            age: 0.0,
            gas,
            times,
        }
    }
}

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
    gusts: Noise,
    wander: Noise,
    folds: Noise,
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
        // Keyed from another noise, so the draws of the fire's generator, and the hearth
        // a seed lays, stay as they were.
        let gusts = gust.derived(1);
        let wander = patches.derived(1);
        let folds = eddies.derived(1);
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
            gusts,
            wander,
            folds,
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

    /// Writes how strongly room air comes in through the front of the hearth before each
    /// column of `sim`, as a share of the mean, as the gusts at the opening have it now.
    pub(crate) fn fill_gusts(&self, sim: &mut Sim, t: f64, unrest: f32) {
        let (nx, h) = (sim.nx, sim.h);
        let swing = GUST_STILL + GUST_SWING * unrest;
        let total = GUSTS.iter().map(|g| g.2 * g.2).sum::<f32>().sqrt();
        let mut octave = vec![0.0; nx];
        sim.inflow.fill(0.0);
        for (n, &(size, life, weight)) in GUSTS.iter().enumerate() {
            let left = f64::from((0.5 - 0.5 * nx as f32) * h) / size;
            let y = t / life + 100.0 * n as f64;
            self.gusts.row(left, f64::from(h) / size, y, &mut octave);
            for (f, g) in sim.inflow.iter_mut().zip(&octave) {
                *f += weight * g;
            }
        }
        for f in &mut sim.inflow {
            *f = (1.0 + swing * *f / total).max(0.1);
        }
    }

    /// Writes how strongly the air from in front and behind mixes into the gas of each cell of
    /// `sim`, as a multiple of the base rate. Where the pockets have formed it averages about 1.2.
    pub(crate) fn fill_folds(&self, sim: &mut Sim, t: f64) {
        let (nx, ny, h) = (sim.nx, sim.ny, sim.h);
        let above = |j: usize| ((j as f32 + 0.5) * h - BED_TOP).max(0.0);
        // How long ago the gas of a row left the bed.
        let (start, gain) = FOLD_RISE;
        let age = |j: usize| (1.0 + above(j) * gain / start).ln() / gain;
        // The pockets at the bed, from now back to when the gas at the top left it.
        let count = (age(ny - 1) / FOLD_EVERY) as usize + 2;
        let mut pockets = vec![0.0; count * nx];
        let left = f64::from((0.5 - 0.5 * nx as f32) * h) + FOLD_CREEP * t;
        let (left, step) = (left / FOLD_SIZE, f64::from(h) / FOLD_SIZE);
        for (n, row) in pockets.chunks_exact_mut(nx).enumerate() {
            let y = (t - f64::from(n as f32 * FOLD_EVERY)) / FOLD_LIFE;
            self.folds.lively_row(left, step, y, row);
            for p in row {
                *p = (1.0 + FOLD_SWING * *p).max(FOLD_LEAST);
            }
        }
        for (j, row) in sim.folds.chunks_exact_mut(nx).enumerate() {
            let formed = (above(j) / FOLD_FROM).min(1.0);
            let at = age(j) / FOLD_EVERY;
            let (n, f) = (at as usize, at.fract());
            let (now, before) = pockets[n * nx..(n + 2) * nx].split_at(nx);
            for ((x, now), before) in row.iter_mut().zip(now).zip(before) {
                *x = 1.0 + formed * (now + f * (before - now) - 1.0);
            }
        }
    }

    /// Writes the stream function of the eddies near the bed, which rise and turn
    /// over. It is 0 at the floor, so no air passes through it. Air that comes in
    /// harder brings livelier eddies.
    pub(crate) fn fill_eddies(&self, sim: &mut Sim, t: f64, unrest: f32) {
        let (nx, ny, h) = (sim.nx, sim.ny, sim.h);
        let reach = EDDY_REACH * ny as f32;
        let top = (reach.ceil() as usize).min(ny + 1);
        let amp = STIR * unrest * EDDY_SIZE as f32;
        let left = f64::from(-0.5 * nx as f32 * h) / EDDY_SIZE;
        let step = f64::from(h) / EDDY_SIZE;
        // The inflow at each corner of the cells, between the columns.
        let inflow = &sim.inflow;
        let corners: Vec<f32> = (0..=nx)
            .map(|i| 0.5 * (inflow[i.saturating_sub(1)] + inflow[i.min(nx - 1)]))
            .collect();
        for j in 0..top {
            let up = j as f32 / reach;
            let gain = amp * (1.0 - up) * (8.0 * up).min(1.0);
            let y = f64::from(j as f32) * step - t * EDDY_RISE / EDDY_SIZE;
            let row = &mut sim.eddies[j * (nx + 1)..(j + 1) * (nx + 1)];
            self.eddies.row(left, step, y, row);
            for (psi, inflow) in row.iter_mut().zip(&corners) {
                *psi *= gain * inflow;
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
        // How far the stretches of wood that burn well have crept along the bed, for each
        // column of the grid.
        let nx = sim.nx;
        let mut wander = vec![0.0; nx];
        let left = f64::from((0.5 - 0.5 * nx as f32) * sim.h) / WANDER_SIZE;
        let step = f64::from(sim.h) / WANDER_SIZE;
        self.wander.row(left, step, t / WANDER_LIFE, &mut wander);
        for s in sources {
            let lit = burning(s.x, reach);
            let x = f64::from(s.x + VENT_SLANT * s.y);
            let column = (s.x / sim.h + 0.5 * nx as f32) as usize;
            let w = WANDER * f64::from(wander[column.min(nx - 1)]);
            let patch = self.patches.at((x + w) / PATCH_SPACING, t / PATCH_LIFE);
            let vent = self.vents.at(x / VENT_SPACING + drift, t / VENT_LIFE);
            let puff = self.puffs.at((x + w) / PUFF_SPACING, t / PUFF_LIFE);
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
        let room = |s: &Source| burning(s.x, reach) * s.gas;
        let most = EXIT / layer(sim.h);
        spread_out(sources, &mut sim.release, most, room);
        for s in sources.iter().filter(|s| s.heat > 0.0) {
            // Far along the noise from the stretches that burn well.
            let x = f64::from(s.x) / LICK_SPACING + 1000.0;
            let lick = smooth_edge((self.patches.at(x, t / LICK_LIFE) - LICK_BIAS) / LICK_RAMP);
            let gas = LICK * flaming * weather.release * lick * burning(s.x, reach);
            let gas = gas * (s.gas / BED_GAS).min(1.0);
            sim.release[s.cell] = sim.release[s.cell].max(gas.min(most));
        }
        length
    }

    /// Adds the gas of the `flares` to what `fill_sources` gave the wood around them, each
    /// a step older, and drops those that have burnt out.
    pub(crate) fn fill_flares(
        &self,
        sim: &mut Sim,
        sources: &[Source],
        flares: &mut Vec<Flare>,
        weather: &Weather,
        reach: f32,
    ) {
        let most = EXIT / layer(sim.h);
        for flare in flares.iter_mut() {
            flare.age += DT;
            let (rise, fall) = flare.times;
            let near = |s: &Source| {
                let d = (s.x - flare.x) / FLARE_REACH;
                burning(s.x, reach) * s.gas * (-d * d).exp()
            };
            let whole: f32 = sources.iter().map(near).sum();
            let now = (1.0 - (-flare.age / rise).exp()) * (-flare.age / fall).exp();
            let gas = weather.release * now * VENTS * flare.gas / (sim.h * sim.h);
            for s in sources {
                let r = &mut sim.release[s.cell];
                *r = (*r + gas * near(s) / whole.max(1e-9)).min(most.max(*r));
            }
        }
        flares.retain(|flare| flare.age < 5.0 * flare.times.1);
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
pub(crate) fn fraction(x: f32) -> f32 {
    if x.is_nan() { 0.0 } else { x.clamp(0.0, 1.0) }
}

/// Keeps the gas of each of the `sources` in `release` at or below `most`, and gives
/// what that holds back to the others, so the wood gives off as much in all: first to
/// the sources that give off gas now, in proportion to it, then to the wood that could,
/// in proportion to its `room`, and only where all of that is full alike to every
/// source that can give off gas at all.
fn spread_out(sources: &[Source], release: &mut [f32], most: f32, room: impl Fn(&Source) -> f32) {
    let (mut total, mut most_given) = (0.0f64, 0.0f32);
    for s in sources {
        total += f64::from(release[s.cell]);
        most_given = most_given.max(release[s.cell]);
    }
    if most_given <= most {
        return;
    }
    let weights: Vec<f32> = sources.iter().map(|s| release[s.cell]).collect();
    let mut left = 0.0f64;
    for s in sources {
        let r = &mut release[s.cell];
        left += f64::from((*r - most).max(0.0));
        *r = r.min(most);
    }
    left = fill(sources, release, &weights, most, left);
    let rooms: Vec<f32> = sources.iter().map(&room).collect();
    left = fill(sources, release, &rooms, most, left);
    if left > 0.0 {
        let able = rooms.iter().filter(|&&r| r > 0.0).count().max(1);
        let each = (left / able as f64) as f32;
        for (s, &r) in sources.iter().zip(&rooms) {
            if r > 0.0 {
                release[s.cell] += each;
            }
        }
    }
    debug_assert!({
        let now: f64 = sources.iter().map(|s| f64::from(release[s.cell])).sum();
        (now - total).abs() <= 1e-3 * total.max(1.0)
    });
}

/// Gives `left` of gas to the `sources` in proportion to their `weights`, none past
/// `most`, and returns what did not fit. Each round fills at least one source to
/// `most` or gives out the rest.
fn fill(sources: &[Source], release: &mut [f32], weights: &[f32], most: f32, mut left: f64) -> f64 {
    while left > 1e-9 {
        let weight: f64 = (sources.iter().zip(weights))
            .filter(|&(s, &w)| w > 0.0 && release[s.cell] < most)
            .map(|(_, &w)| f64::from(w))
            .sum();
        if weight <= 0.0 {
            break;
        }
        let per = left / weight;
        let mut given = 0.0;
        for (s, &w) in sources.iter().zip(weights) {
            let r = &mut release[s.cell];
            if w > 0.0 && *r < most {
                let more = (per * f64::from(w)).min(f64::from(most - *r));
                *r += more as f32;
                given += more;
            }
        }
        left -= given;
        if given <= 1e-12 {
            break;
        }
    }
    left.max(0.0)
}

/// 0 below 0, 1 above 1, smooth between.
fn smooth_edge(x: f32) -> f32 {
    let t = x.clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `count` sources of wood that can each give off gas, one cell each.
    fn wood(count: usize) -> Vec<Source> {
        (0..count)
            .map(|cell| Source {
                cell,
                x: 0.0,
                y: 0.0,
                gas: 1.0,
                heat: 1.0,
            })
            .collect()
    }

    /// Spreads `release` out over `sources` under a limit of 1, and returns the gas
    /// asked for, the gas given off, and the most any source gives off.
    fn spread(sources: &[Source], mut release: Vec<f32>) -> (f32, f32, f32) {
        let asked: f32 = release.iter().sum();
        spread_out(sources, &mut release, 1.0, |s| s.gas);
        let most = release.iter().fold(0.0f32, |m, &r| m.max(r));
        (asked, release.iter().sum(), most)
    }

    /// No face of wood gives off more than the limit while the wood around it has room,
    /// also wood that gives off nothing now, and the wood gives off all the gas it is
    /// asked for: when only some of it has room, and when none has.
    #[test]
    fn the_gas_spreads_over_the_wood_and_none_is_lost() {
        let sources = wood(96);
        // 15 hot spots ask for 0.8 of what all 96 can give.
        let hot: Vec<f32> = (0..96)
            .map(|k| if k % 6 == 0 { 0.8 * 96.0 / 16.0 } else { 0.0 })
            .collect();
        // A long tail: each source asks a little more than the last.
        let tail: Vec<f32> = (0..96).map(|k| 0.01 * 1.06f32.powi(k)).collect();
        for (case, release) in [("hot spots", hot), ("a long tail", tail)] {
            let (asked, given, most) = spread(&sources, release);
            assert!(asked < 96.0, "{case}: the wood has no room");
            assert!(most <= 1.0 + 1e-5, "{case}: a face gives off {most}");
            assert!(
                (given - asked).abs() <= 1e-4 * asked,
                "{case}: {asked} asked, {given} given"
            );
        }
        // More than all the wood can give: it all comes off, alike over the wood.
        let full: Vec<f32> = (0..96).map(|k| if k < 10 { 20.0 } else { 0.0 }).collect();
        let (asked, given, most) = spread(&sources, full);
        assert!(
            (given - asked).abs() <= 1e-4 * asked,
            "{asked} asked, {given} given"
        );
        assert!(
            (most - asked / 96.0).abs() <= 1e-4 * most,
            "the wood gives off unevenly: {most}"
        );
    }

    /// Between the tall flames, embers with no wood near give off a little gas here and there:
    /// each stretch of them now and then, never most of them at once. The tall flames get no
    /// more for it, and a smouldering fire has none.
    #[test]
    fn low_flames_come_and_go_over_the_embers() {
        let sources: Vec<Source> = (0..160)
            .map(|cell| Source {
                cell,
                x: (cell as f32 + 0.5) * 0.01 - 0.8,
                y: 0.1,
                gas: BED_GAS,
                heat: 1.0,
            })
            .collect();
        let life = Life::new(&mut Rng::new(1));
        let mut sim = Sim::new(160, 80, 0.01, 0.8);
        let mut burn = |t: f64, flaming: f32| {
            let weather = Weather {
                release: 1.0,
                flaming,
                ..life.weather(t, &Params::default())
            };
            let without = {
                let cold: Vec<Source> =
                    sources.iter().map(|s| Source { heat: 0.0, ..*s }).collect();
                life.fill_sources(&mut sim, &cold, t, &weather, 2.0);
                sim.release.clone()
            };
            life.fill_sources(&mut sim, &sources, t, &weather, 2.0);
            for (with, without) in sim.release.iter().zip(&without) {
                assert!(with == without || *with <= LICK, "{without} rose to {with}");
            }
            let low = sim.release[..160].iter().zip(&without);
            low.map(|(a, b)| a - b > 0.05).collect::<Vec<bool>>()
        };
        // How often each stretch of 0.2 m has a low flame.
        let mut lit = [0; 8];
        for n in 0..240 {
            let low = burn(f64::from(n) * 0.5, 1.0);
            let burning = low.iter().filter(|&&low| low).count();
            assert!(burning < 80, "{burning} of 160 cells burn low at once");
            for (lit, low) in lit.iter_mut().zip(low.chunks(20)) {
                *lit += usize::from(low.contains(&true));
            }
        }
        assert!(
            lit.iter().all(|n| (20..220).contains(n)),
            "burning {lit:?} times of 240"
        );
        assert!(!burn(30.0, 0.0).contains(&true));
    }

    /// The air folds in all along the bed, each pocket at a place and a time of its own. As
    /// much comes in at every phase of the pockets' life, so the fire does not pulse to a
    /// clock, and at every place between two of them, so the tongues stand in no comb.
    #[test]
    fn the_air_folds_in_with_no_beat_and_no_comb() {
        const PHASES: usize = 6;
        let life = Life::new(&mut Rng::new(1));
        let (nx, h) = (1600, FOLD_SIZE as f32 / PHASES as f32);
        let mut sim = Sim::new(nx, 32, h, 0.8);
        let (mut beat, mut comb) = ([0.0; PHASES], [0.0; PHASES]);
        for n in 0..3000 {
            life.fill_folds(&mut sim, n as f64 * FOLD_LIFE / PHASES as f64);
            for (i, x) in sim.folds[31 * nx..].iter().enumerate() {
                beat[n % PHASES] += f64::from(*x);
                comb[i % PHASES] += f64::from(*x);
            }
        }
        for (name, phases) in [("beat", beat), ("comb", comb)] {
            let least = phases.iter().fold(f64::MAX, |a, &b| a.min(b));
            let most = phases.iter().fold(0.0, |a: f64, &b| a.max(b));
            assert!(
                most < 1.02 * least,
                "a {name} in the air: {phases:?} by phase"
            );
        }
    }

    /// The gusts at the opening that a fire of `seed` has at `t` seconds, column by
    /// column of a grid 1.6 m wide.
    fn gusts(seed: u64, t: f64) -> Vec<f32> {
        let life = Life::new(&mut Rng::new(seed));
        let mut sim = Sim::new(160, 80, 0.01, 0.8);
        life.fill_gusts(&mut sim, t, 0.5);
        sim.inflow
    }

    /// Room air comes in through the opening in gusts that the fire's seed repeats.
    /// Along the bed and from one second to the next they differ, and over minutes the
    /// air comes in as hard as on average.
    #[test]
    fn gusts_repeat_with_their_seed_and_vary() {
        assert!(gusts(1, 30.0) == gusts(1, 30.0), "a seed gave two gusts");
        assert!(gusts(1, 30.0) != gusts(2, 30.0), "two seeds gave one gust");
        let now = gusts(1, 30.0);
        let range = |v: &[f32]| {
            v.iter().fold(f32::MIN, |a, &b| a.max(b)) - v.iter().fold(f32::MAX, |a, &b| a.min(b))
        };
        assert!(
            range(&now) > 0.1,
            "along the bed the gusts differ by {}",
            range(&now)
        );
        let later = gusts(1, 31.0);
        let change = now
            .iter()
            .zip(&later)
            .map(|(a, b)| (a - b).abs())
            .fold(0.0, f32::max);
        assert!(change > 0.05, "in a second the gusts change by {change}");
        let minutes: Vec<f32> = (0..600)
            .map(|n| gusts(3, f64::from(n)).iter().sum::<f32>() / 160.0)
            .collect();
        let mean = minutes.iter().sum::<f32>() / minutes.len() as f32;
        assert!(
            (mean - 1.0).abs() < 0.03,
            "the air comes in at {mean} of its mean"
        );
    }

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
