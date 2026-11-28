//! The fire: simulation and rendering. No I/O, no knowledge of terminals.
//!
//! A fluid solver burns fuel gas released along a bed at the floor, and a renderer
//! turns the temperature and soot it leaves into light. Sizes and times are physical:
//! the frame always shows the same height of hearth, and a wider frame shows a wider
//! fire.

mod life;
mod noise;
mod pressure;
mod render;
mod sim;
mod spectrum;

use crate::frame::Frame;
use crate::params::Params;
use life::Life;
use noise::Rng;
use render::Renderer;
use sim::{DT, Sim};

/// Height of the hearth the frame shows, meters.
const VIEW_HEIGHT: f32 = 0.8;
/// Most simulation cells, whatever the frame size. Bounds the work per step.
const MAX_CELLS: usize = 40_000;
/// Most simulation cells per frame pixel along each axis: past this, small frames
/// gain nothing visible.
const MAX_CELLS_PER_PIXEL: f32 = 1.0;
/// Fewest cells along each axis, so even a tiny frame holds a fire.
const MIN_ROWS: usize = 32;
const MIN_COLS: usize = 16;
/// Grid sizes are multiples of this, so the pressure solver can halve them four times.
const GRID_STEP: usize = 16;
/// Longest stretch of time one call to `step` catches up on, seconds. After a longer
/// pause the fire goes on from where it was.
const MAX_CATCH_UP: f32 = 0.25;

/// A burning fire. The same seed, sizes, parameters, and calls give the same frames.
pub struct Fire {
    life: Life,
    sim: Sim,
    renderer: Renderer,
    steps: u64,
    pending: f32,
}

impl Fire {
    pub fn new(seed: u64) -> Self {
        let mut rng = Rng::new(seed);
        let (nx, ny) = grid_for(120, 80);
        Self {
            life: Life::new(&mut rng),
            sim: Sim::new(nx, ny, VIEW_HEIGHT / ny as f32),
            renderer: Renderer::new(),
            steps: 0,
            pending: 0.0,
        }
    }

    /// Advances the fire by `dt` seconds.
    pub fn step(&mut self, dt: f32, params: &Params) {
        self.pending = (self.pending + dt.max(0.0)).min(MAX_CATCH_UP);
        while self.pending >= DT {
            self.pending -= DT;
            let t = self.steps as f64 * f64::from(DT);
            let weather = self.life.weather(t, params);
            self.life.fill_bed(&mut self.sim, t, weather.release);
            self.life.fill_eddies(&mut self.sim, t, weather.unrest);
            self.sim.step(&weather);
            self.steps += 1;
        }
    }

    /// Draws the fire into `frame`, at the frame's size. The fire keeps burning
    /// when the size differs from the previous call.
    pub fn render(&mut self, frame: &mut Frame) {
        let (w, h) = (frame.width(), frame.height());
        if w == 0 || h == 0 {
            return;
        }
        let (nx, ny) = grid_for(w, h);
        if (nx, ny) != (self.sim.nx, self.sim.ny) {
            self.sim = self.sim.resampled(nx, ny, VIEW_HEIGHT / ny as f32);
        }
        self.renderer.render(&self.sim, frame);
    }
}

/// The simulation grid for a frame: square cells, about the frame's aspect, as fine
/// as the cell budget allows.
fn grid_for(width: usize, height: usize) -> (usize, usize) {
    let per_pixel = (MAX_CELLS as f32 / (width * height) as f32)
        .sqrt()
        .min(MAX_CELLS_PER_PIXEL);
    let snap = |n: f32| (n / GRID_STEP as f32).round() as usize * GRID_STEP;
    let ny = snap(height as f32 * per_pixel)
        .clamp(MIN_ROWS, MAX_CELLS / MIN_COLS / GRID_STEP * GRID_STEP);
    let most_cols = MAX_CELLS / ny / GRID_STEP * GRID_STEP;
    let nx = snap(width as f32 / height as f32 * ny as f32).clamp(MIN_COLS, most_cols);
    (nx, ny)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Over a long burn at the corners of the controls, every field stays a real
    /// number in its physical range, and the flow neither gains nor loses volume
    /// beyond what the fire releases.
    #[test]
    fn fields_stay_finite_and_bounded() {
        for (intensity, draft) in [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.4, 1.0)] {
            let params = Params {
                intensity,
                draft,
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
                    "{intensity} {draft}"
                );
                assert!(sim.max_divergence() < 0.05, "{}", sim.max_divergence());
            }
        }
    }
}
