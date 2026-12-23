//! Sparks: glowing bits of char that the burning wood and the embers throw into the
//! air. The gas carries each one by its drag, its weight pulls it down, it burns and
//! cools, and it goes out. Small sparks follow the gas into its eddies, larger ones
//! keep their own way and arc. Now and then a log pops and throws a handful at once.
//!
//! Sparks take nothing from the flow, so the fire burns the same with or without them.

use std::f32::consts::{FRAC_PI_2, TAU};

use super::noise::Rng;
use super::scene::Source;
use super::sim::{AMBIENT, DT, Sim};
use super::spectrum::MAX_TEMP;

/// Most sparks in the air at once. Even a roaring fire on a wide screen throws fewer,
/// so the bound only caps the work.
const MOST: usize = 256;
/// Sparks thrown per second at full `sparks`, per meter of bed that burns at full
/// intensity: a fire that burns harder throws more. They rise with the flames that loft
/// them, and the flames grow about in step with the intensity while the gas behind them
/// grows 500-fold, so the sparks follow the intensity. The control counts as its square,
/// which spans a spark or two in sight to a lively stream that stays calm to watch.
const RATE: f32 = 109.0;
/// Log pops per second at full `sparks`, per meter of bed that burns at full intensity,
/// and how many sparks one throws.
const POP_RATE: f32 = 0.058;
const POP_SPARKS: (f32, f32) = (4.0, 12.0);
/// Speed at which a spark leaves the wood, m/s, beside the speed of the gas there,
/// and the speed of the sparks a pop throws. Both scatter around straight up by
/// about this angle, radians.
const THROW: (f32, f32) = (0.5, 2.0);
const POP_THROW: (f32, f32) = (1.5, 4.0);
const SCATTER: f32 = 0.6;
/// Share of the sparks that break off the glowing char of the embers and the logs,
/// wherever it is hot. The rest come from the wood where it gives off gas fastest,
/// in the roots of the flames.
const FROM_EMBERS: f32 = 0.5;
/// Diameter of a spark: most are under a millimeter, a few are larger. A log-normal
/// spread with this median and log spread, within these limits, meters.
const SIZE: f32 = 0.5e-3;
const SIZE_SPREAD: f32 = 0.6;
const SIZES: (f32, f32) = (0.12e-3, 2.0e-3);
/// A pop breaks larger pieces off the log, by this factor.
const POP_SIZE: f32 = 1.6;
/// Wood that breaks or lands on the embers throws its sparks over about this long, seconds.
const BURST: f32 = 0.12;
/// Char: density, kg/m³, heat capacity, J/(kg K), and emissivity.
const DENSITY: f32 = 300.0;
const HEAT_CAPACITY: f32 = 1400.0;
const EMISSIVITY: f32 = 0.9;
const STEFAN: f32 = 5.67e-8;
const GRAVITY: f32 = 9.81;
/// Air at room temperature: viscosity, Pa s, density, kg/m³, and conductivity,
/// W/(m K). Viscosity and conductivity grow with temperature by about the 0.7th and
/// 0.8th power.
const AIR_VISCOSITY: f32 = 1.85e-5;
const AIR_DENSITY: f32 = 1.16;
const AIR_CONDUCTIVITY: f32 = 0.026;
/// Temperature at which a spark leaves the wood or the embers, kelvin.
const BIRTH_TEMP: (f32, f32) = (1300.0, 1500.0);
/// Seconds a spark 1 mm across takes to burn its char in room air. Burning char
/// shrinks by the d² law, so smaller sparks burn out sooner, by the square of their
/// size. Sparks differ by up to this factor either way.
const BURN_TIME: f32 = 2.0;
const BURN_SPREAD: f32 = 1.5;
/// Temperature rise of gas that has burnt all its oxygen. Burning releases about
/// 13 MJ per kg of oxygen it takes, so air whose oxygen all burnt would be 2800 K
/// hotter, less the share of the heat the flame radiates away. Hotter gas holds less
/// oxygen, so a spark burns less in the flame than above it and in the open air.
const BURNT: f32 = 2000.0;
/// A spark this cool gives too little light to see, kelvin.
const DARK: f32 = 1000.0;
/// A spark is a flake that tumbles a few to fifteen times a second, and shows the
/// viewer more or less of its glowing face as it turns: its light swings by up to
/// this share around the mean.
const SPIN: (f32, f32) = (3.0, 15.0);
const FLICKER: (f32, f32) = (0.3, 0.8);
/// The grid damps the eddies of the rising gas that are smaller than several of its
/// cells. A spark still rides them: air that moves at random by this share of the
/// gas speed, in eddies about this large, meters.
const TURBULENCE: f32 = 0.3;
const EDDY: f32 = 0.05;
/// Each step of the simulation moves the sparks in this many parts, so a fast spark
/// follows the curves of the flow.
const PARTS: usize = 2;
/// The picture shows each spark along the path it took over the last this many
/// parts of a step: a frame's exposure at 30 frames per second.
const TRAIL: usize = 2 * PARTS;
/// A spark is far smaller than a pixel, but the eye sees it as a point of light. At
/// rest it shows this much light, summed over the pixels it lights, at the median
/// size and 1500 K, where a pixel is `PITCH` meters across. Its light grows with its
/// area. A finer frame spreads a moving spark over more pixels and gives it as much
/// more light, so its trail looks the same in any size of window.
const LIGHT: f32 = 4.0;
const PITCH: f32 = 0.01;
/// The eye holds the light of a moving point for a moment and lets it fade over
/// about this long, seconds, so a trail is brightest at its head.
const AFTERGLOW: f32 = 0.02;
/// The eye scatters this share of a spark's light into a glow this wide, meters.
const GLOW: (f32, f32) = (0.25, 0.01);

/// The sparks in the air, and the generator that throws and stirs them.
pub(crate) struct Sparks {
    rng: Rng,
    live: Vec<Spark>,
    bursts: Vec<Burst>,
}

/// Sparks that wood still throws where it broke or landed: the middle of the place, how
/// far it reaches to either side, and how many are left.
struct Burst {
    at: [f32; 2],
    reach: f32,
    left: f32,
}

struct Spark {
    /// Place, meters from the middle and up from the floor, and velocity, m/s.
    at: [f32; 2],
    velocity: [f32; 2],
    size: f32,
    temp: f32,
    /// Share of its char still to burn, the time it takes to burn all of it in room
    /// air, seconds, and the heat its burning gives per square meter, W/m², with all
    /// of it left and the air all around.
    char: f32,
    burn_time: f32,
    burn_heat: f32,
    /// Turning rate, radians per second, the angle turned, and the depth of the flicker.
    spin: f32,
    angle: f32,
    flicker: f32,
    /// Velocity of the air in the eddies around the spark that the grid does not hold.
    eddy: [f32; 2],
    /// Where it was at the end of each of the last parts of a step, oldest first.
    trail: [Mark; TRAIL + 1],
}

#[derive(Clone, Copy)]
struct Mark {
    at: [f32; 2],
    temp: f32,
    angle: f32,
}

impl Sparks {
    pub(crate) fn new(seed: u64) -> Self {
        Self {
            rng: Rng::new(seed),
            live: Vec::new(),
            bursts: Vec::new(),
        }
    }

    /// Sparks in the air now.
    pub(crate) fn count(&self) -> usize {
        self.live.len()
    }

    /// Throws new sparks from `sources` as `sparks` asks, for `burning` meters of bed
    /// that burn at full intensity, and moves every spark one step through the flow.
    pub(crate) fn step(&mut self, sim: &Sim, sources: &[Source], sparks: f32, burning: f32) {
        let sparks = if sparks.is_finite() {
            sparks.clamp(0.0, 1.0)
        } else {
            0.0
        };
        let flow = sources.iter().map(|s| sim.release[s.cell]).sum::<f32>();
        if sparks > 0.0 && burning > 0.0 && flow > 0.0 {
            let born = self.poisson(RATE * sparks * sparks * burning * DT);
            for _ in 0..born {
                let field = if self.rng.uniform(0.0, 1.0) < FROM_EMBERS {
                    &sim.embers
                } else {
                    &sim.release
                };
                let at = self.pick(sim, sources, field);
                let speed = self.rng.uniform(THROW.0, THROW.1);
                self.throw(sim, at, speed, 1.0);
            }
            if self.rng.uniform(0.0, 1.0) < POP_RATE * sparks * burning * DT {
                let at = self.pick(sim, sources, &sim.release);
                let count = self.rng.uniform(POP_SPARKS.0, POP_SPARKS.1 + 1.0) as usize;
                for _ in 0..count {
                    let speed = self.rng.uniform(POP_THROW.0, POP_THROW.1);
                    self.throw(sim, at, speed, POP_SIZE);
                }
            }
        }
        self.throw_bursts(sim);
        let rng = &mut self.rng;
        self.live.retain_mut(|s| s.fly(sim, rng));
    }

    /// Throws about `count` sparks at full `sparks` over the next moments, from as far as
    /// `reach` to either side of `at`, where the wood breaks or lands on the embers.
    pub(crate) fn burst(&mut self, at: [f32; 2], reach: f32, count: f32, sparks: f32) {
        if sparks > 0.0 && count > 0.0 {
            self.bursts.push(Burst {
                at,
                reach,
                left: count * sparks.min(1.0),
            });
        }
    }

    /// Throws the next sparks of each burst.
    fn throw_bursts(&mut self, sim: &Sim) {
        let mut bursts = std::mem::take(&mut self.bursts);
        for Burst { at, reach, left } in &mut bursts {
            let now = *left * DT / BURST;
            *left -= now;
            for _ in 0..self.poisson(now) {
                let x = at[0] + self.rng.uniform(-*reach, *reach);
                let speed = self.rng.uniform(THROW.0, POP_THROW.1);
                self.throw(sim, [x, at[1]], speed, POP_SIZE);
            }
        }
        bursts.retain(|burst| burst.left > 0.1);
        self.bursts = bursts;
    }

    /// A point in a source cell, picked by the weight `field` gives the cell.
    fn pick(&mut self, sim: &Sim, sources: &[Source], field: &[f32]) -> [f32; 2] {
        let total: f32 = sources.iter().map(|s| field[s.cell]).sum();
        let mut left = self.rng.uniform(0.0, total);
        let source = sources
            .iter()
            .find(|s| {
                left -= field[s.cell];
                left <= 0.0
            })
            .or(sources.last())
            .expect("the fire has sources");
        let half = 0.5 * sim.h;
        [
            source.x + self.rng.uniform(-half, half),
            source.y + self.rng.uniform(-half, half),
        ]
    }

    /// Throws one spark from `at` with the gas there, plus `speed` m/s, `scale` times
    /// as large as usual.
    fn throw(&mut self, sim: &Sim, at: [f32; 2], speed: f32, scale: f32) {
        if self.live.len() >= MOST {
            return;
        }
        let rng = &mut self.rng;
        let size = (scale * SIZE * (SIZE_SPREAD * normal(rng)).exp()).clamp(SIZES.0, SIZES.1);
        let aim = SCATTER * normal(rng);
        let [u, v] = sim.velocity(at[0], at[1]);
        let temp = rng.uniform(BIRTH_TEMP.0, BIRTH_TEMP.1);
        let mm = 1e3 * size;
        let burn_time = BURN_TIME * mm * mm * BURN_SPREAD.powf(rng.uniform(-1.0, 1.0));
        // Burning in still room air at birth holds a spark at the temperature it left
        // the fire at. The chemistry of burning char balances on a knife-edge in a
        // model this small, where a spark either goes out at once or runs away to
        // 2500 K, so the heat is set by the temperature real sparks burn at.
        let (convection, _) = exchange(size, temp, AMBIENT, 0.0);
        let burn_heat = convection * (temp - AMBIENT) + radiation(temp);
        let angle = rng.uniform(0.0, TAU);
        self.live.push(Spark {
            at,
            velocity: [u + speed * aim.sin(), v + speed * aim.cos()],
            size,
            temp,
            char: 1.0,
            burn_time,
            burn_heat,
            spin: TAU * rng.uniform(SPIN.0, SPIN.1),
            angle,
            flicker: rng.uniform(FLICKER.0, FLICKER.1),
            eddy: [0.0; 2],
            trail: [Mark { at, temp, angle }; TRAIL + 1],
        });
    }

    /// A count drawn from the Poisson distribution with mean `mean`.
    fn poisson(&mut self, mean: f32) -> usize {
        let floor = (-mean).exp();
        let (mut count, mut p) = (0, self.rng.uniform(0.0, 1.0));
        while p > floor && count < MOST {
            count += 1;
            p *= self.rng.uniform(0.0, 1.0);
        }
        count
    }

    /// Adds the light of the sparks to the linear red, green and blue light of a
    /// frame `w` by `h` pixels, each `pitch` meters across and down, centered on the
    /// hearth with its bottom row on the floor. `colors` holds the light of hot char from
    /// 0 K to `MAX_TEMP`, luminance 1 at 1500 K.
    pub(crate) fn draw(
        &self,
        rgb: &mut [Vec<f32>],
        w: usize,
        h: usize,
        [across, down]: [f32; 2],
        colors: &[[f32; 3]],
    ) {
        let [r, g, b, ..] = rgb else {
            return;
        };
        let mut out = Canvas {
            rgb: [r, g, b],
            w,
            h,
        };
        let pixel = |[x, y]: [f32; 2]| [x / across + 0.5 * w as f32, h as f32 - y / down];
        let glow = [(GLOW.1 / across).max(0.7), (GLOW.1 / down).max(0.7)];
        let color = |temp: f32| {
            let i = (temp * (colors.len() - 1) as f32 / MAX_TEMP) as usize;
            colors[i.min(colors.len() - 1)]
        };
        let part = DT / PARTS as f32;
        let exposure = TRAIL as f32 * part;
        let mean_fade = AFTERGLOW / exposure * (1.0 - (-exposure / AFTERGLOW).exp());
        for spark in &self.live {
            let area = (spark.size / SIZE).powi(2);
            let light = LIGHT * area * PITCH / down / (TRAIL as f32 * mean_fade);
            for (n, pair) in spark.trail.windows(2).enumerate() {
                let (from, to) = (pair[0], pair[1]);
                let (a, z) = (pixel(from.at), pixel(to.at));
                // The place and light of the spark `t` of the way along this part.
                let at = |t: f32| {
                    let age = ((TRAIL - n) as f32 - t) * part;
                    let angle = from.angle + (to.angle - from.angle) * t;
                    let turn = 1.0 - spark.flicker + spark.flicker * FRAC_PI_2 * angle.cos().abs();
                    let shine = turn * (-age / AFTERGLOW).exp() * light;
                    let c = color(from.temp + (to.temp - from.temp) * t);
                    let p = [a[0] + (z[0] - a[0]) * t, a[1] + (z[1] - a[1]) * t];
                    (p, c.map(|c| c * shine))
                };
                // Samples half a pixel apart draw a smooth trail. The glow is wider and
                // needs fewer.
                let length = (z[0] - a[0]).hypot(z[1] - a[1]);
                let samples = (2.0 * length).ceil().max(1.0) as usize;
                for k in 0..samples {
                    let (p, c) = at((k as f32 + 0.5) / samples as f32);
                    out.point(p, c.map(|c| c / samples as f32));
                }
                let glows = (length / glow[0].min(glow[1])).ceil().max(1.0) as usize;
                for k in 0..glows {
                    let (p, c) = at((k as f32 + 0.5) / glows as f32);
                    out.blob(p, glow, c.map(|c| c * GLOW.0 / glows as f32));
                }
            }
        }
    }
}

impl Spark {
    /// Moves the spark through one step of the flow, burns and cools it, and says
    /// whether it still glows in the air.
    fn fly(&mut self, sim: &Sim, rng: &mut Rng) -> bool {
        let dt = DT / PARTS as f32;
        for _ in 0..PARTS {
            let [x, y] = self.at;
            let (heat, ..) = sim.sample(x, y);
            let temp = AMBIENT + heat;
            // The small eddies change at random over the time the gas takes to cross
            // one, as fast as it moves.
            let mut gas = sim.velocity(x, y);
            let spread = TURBULENCE * gas[0].hypot(gas[1]);
            let keep = (-dt * spread / EDDY).exp();
            let kick = spread * (1.0 - keep * keep).sqrt();
            for (eddy, gas) in self.eddy.iter_mut().zip(&mut gas) {
                *eddy = *eddy * keep + kick * normal(rng);
                *gas += *eddy;
            }
            let slip = (gas[0] - self.velocity[0]).hypot(gas[1] - self.velocity[1]);
            let (convection, reynolds) = exchange(self.size, self.temp, temp, slip);

            // Drag pulls the spark toward the speed of the gas, less the speed at which
            // it would fall through still air, over its relaxation time: short for a
            // small spark, which follows the gas, long for a large one.
            let viscosity = AIR_VISCOSITY * (temp / AMBIENT).powf(0.7);
            let drag = 1.0 + 0.15 * reynolds.powf(0.687);
            let relax = DENSITY * self.size * self.size / (18.0 * viscosity * drag);
            let target = [gas[0], gas[1] - GRAVITY * relax];
            let keep = (-dt / relax).exp();
            let carried = relax * (1.0 - keep);
            for ((at, velocity), target) in self.at.iter_mut().zip(&mut self.velocity).zip(target) {
                *at += target * dt + (*velocity - target) * carried;
                *velocity = target + (*velocity - target) * keep;
            }

            // The char burns as far as the gas holds oxygen, and its heat goes into
            // the spark. The spark loses heat to the gas and by its glow, both taken
            // at the end of the part, so a small spark does not overshoot.
            let oxygen = (1.0 - heat / BURNT).clamp(0.0, 1.0);
            let burning = self.burn_heat * self.char * oxygen;
            let capacity = DENSITY * HEAT_CAPACITY * self.size / (6.0 * dt);
            let t = self.temp;
            let glow = EMISSIVITY * STEFAN * t * t * t;
            self.temp = (capacity * t
                + burning
                + convection * temp
                + 3.0 * glow * t
                + EMISSIVITY * STEFAN * AMBIENT.powi(4))
                / (capacity + convection + 4.0 * glow);
            self.char = (self.char - dt * oxygen / self.burn_time).max(0.0);
            self.angle += self.spin * dt;
            self.trail.copy_within(1.., 0);
            self.trail[TRAIL] = Mark {
                at: self.at,
                temp: self.temp,
                angle: self.angle,
            };

            // A spark that leaves the window goes, and one that reaches the wood or the
            // bed lands there and goes out.
            match cell(sim, self.at) {
                Some(k) if self.temp >= DARK && sim.air[k] > 0.0 => {}
                _ => return false,
            }
        }
        true
    }
}

/// The grid cell at `at`, or none past the grid's sides, top or floor. The test is
/// in cells, as the lookup is: in meters, a place at the top edge passes and then
/// rounds into a row past the grid. A NaN is in no cell.
fn cell(sim: &Sim, [x, y]: [f32; 2]) -> Option<usize> {
    let (i, j) = (x / sim.h + 0.5 * sim.nx as f32, y / sim.h);
    let inside = (0.0..sim.nx as f32).contains(&i) && (0.0..sim.ny as f32).contains(&j);
    inside.then(|| j as usize * sim.nx + i as usize)
}

/// Heat a spark of `size` at `temp` exchanges with gas at `gas` per kelvin of
/// difference, W/(m² K), when the gas passes it at `slip` m/s, and the Reynolds
/// number of that flow.
fn exchange(size: f32, temp: f32, gas: f32, slip: f32) -> (f32, f32) {
    let film = 0.5 * (temp + gas) / AMBIENT;
    let viscosity = AIR_VISCOSITY * film.powf(0.7);
    let density = AIR_DENSITY * AMBIENT / gas;
    let reynolds = density * slip * size / viscosity;
    // Ranz and Marshall, with the Prandtl number of air.
    let nusselt = 2.0 + 0.53 * reynolds.sqrt();
    (nusselt * AIR_CONDUCTIVITY * film.powf(0.8) / size, reynolds)
}

/// Heat a spark at `temp` loses by its glow to a dark room, W/m².
fn radiation(temp: f32) -> f32 {
    EMISSIVITY * STEFAN * (temp.powi(4) - AMBIENT.powi(4))
}

/// A number from the standard normal distribution (Box and Muller).
fn normal(rng: &mut Rng) -> f32 {
    let u = rng.uniform(0.0, 1.0).max(1e-7);
    let turn = rng.uniform(0.0, TAU);
    (-2.0 * u.ln()).sqrt() * turn.cos()
}

/// The red, green and blue light of a frame, row 0 at the top.
struct Canvas<'a> {
    rgb: [&'a mut Vec<f32>; 3],
    w: usize,
    h: usize,
}

impl Canvas<'_> {
    /// Adds `light` at a point given in pixels, spread over the four nearest pixels.
    fn point(&mut self, [x, y]: [f32; 2], light: [f32; 3]) {
        let (x, y) = (x - 0.5, y - 0.5);
        let (fx, fy) = (x.floor(), y.floor());
        let (i, j) = (fx as isize, fy as isize);
        let (sx, sy) = (x - fx, y - fy);
        for (dj, wy) in [(0, 1.0 - sy), (1, sy)] {
            for (di, wx) in [(0, 1.0 - sx), (1, sx)] {
                self.add(i + di, j + dj, light.map(|c| c * wx * wy));
            }
        }
    }

    /// Adds `light` at a point given in pixels, spread over a Gaussian `sigma` pixels
    /// wide across and down.
    fn blob(&mut self, [x, y]: [f32; 2], sigma: [f32; 2], light: [f32; 3]) {
        const MOST_REACH: usize = 16;
        let reach = sigma.map(|s| ((2.5 * s).ceil() as usize).min(MOST_REACH));
        let n = reach.map(|r| 2 * r + 1);
        let (ci, cj) = (
            x.floor() as isize - reach[0] as isize,
            y.floor() as isize - reach[1] as isize,
        );
        let weights = |first: isize, center: f32, sigma: f32, n: usize| {
            let mut w = [0.0f32; 2 * MOST_REACH + 1];
            for (k, w) in w[..n].iter_mut().enumerate() {
                let d = (first + k as isize) as f32 + 0.5 - center;
                *w = (-0.5 * d * d / (sigma * sigma)).exp();
            }
            let sum: f32 = w.iter().sum();
            w.map(|w| w / sum)
        };
        let wx = weights(ci, x, sigma[0], n[0]);
        let wy = weights(cj, y, sigma[1], n[1]);
        for (dj, wy) in wy[..n[1]].iter().enumerate() {
            for (di, wx) in wx[..n[0]].iter().enumerate() {
                let share = wx * wy;
                self.add(ci + di as isize, cj + dj as isize, light.map(|c| c * share));
            }
        }
    }

    fn add(&mut self, i: isize, j: isize, light: [f32; 3]) {
        if (0..self.w as isize).contains(&i) && (0..self.h as isize).contains(&j) {
            let k = j as usize * self.w + i as usize;
            for (channel, c) in self.rgb.iter_mut().zip(light) {
                channel[k] += c;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// How far sideways a spark thrown at rest drifts in a tenth of a second, in a
    /// flow that blows sideways at `wind` m/s.
    fn drift(wind: f32) -> f32 {
        let mut sim = Sim::new(64, 64, 0.8 / 64.0, 1.0);
        sim.set_wind(wind);
        let mut sparks = Sparks::new(5);
        sparks.throw(&sim, [0.0, 0.4], 0.0, 1.0);
        let Sparks { live, rng, .. } = &mut sparks;
        let spark = &mut live[0];
        spark.velocity = [0.0; 2];
        for _ in 0..(0.1 / DT).round() as usize {
            if !spark.fly(&sim, rng) {
                break;
            }
        }
        spark.at[0]
    }

    /// Sparks ride the gas: a sideways flow carries a spark sideways, and still air
    /// does not.
    #[test]
    fn the_flow_carries_a_spark() {
        let (still, blown) = (drift(0.0), drift(1.0));
        assert!(still.abs() < 1e-3, "a spark drifted {still} m in still air");
        assert!(blown > 0.02, "a 1 m/s flow carried a spark only {blown} m");
    }

    /// Places at and around the edges of the grid, and NaN, map to no cell past it.
    #[test]
    fn no_place_maps_past_the_grid() {
        let sim = Sim::new(80, 48, 0.8 / 48.0, 1.0);
        let (top, side) = (48.0 * sim.h, 40.0 * sim.h);
        // The neighbouring floats on either side of a nonzero `v`, without `next_up`,
        // which is newer than the crate's minimum Rust.
        let near = |v: f32| {
            let bits = v.to_bits();
            [
                f32::from_bits(bits.wrapping_sub(1)),
                v,
                f32::from_bits(bits + 1),
            ]
        };
        let zero = [-f32::from_bits(1), 0.0, f32::from_bits(1)];
        let ys = [near(0.8), near(top), zero].concat();
        let xs = [near(-side), zero, near(side)].concat();
        for y in ys.into_iter().chain([f32::NAN]) {
            for &x in xs.iter().chain(&[f32::NAN]) {
                if let Some(k) = cell(&sim, [x, y]) {
                    assert!(k < sim.air.len(), "{x} m, {y} m maps past the grid");
                }
            }
        }
    }
}
