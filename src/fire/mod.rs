//! The fire: simulation and rendering. No I/O, no knowledge of terminals.

use crate::frame::Frame;
use crate::params::Params;

/// A burning fire. The same seed, sizes, and parameters give the same frames.
pub struct Fire {
    time: f32,
}

impl Fire {
    pub fn new(_seed: u64) -> Self {
        Self { time: 0.0 }
    }

    /// Advances the fire by `dt` seconds.
    pub fn step(&mut self, dt: f32, _params: &Params) {
        self.time += dt;
    }

    /// Draws the fire into `frame`, at the frame's size. The fire keeps burning
    /// when the size differs from the previous call.
    pub fn render(&mut self, frame: &mut Frame) {
        // Placeholder until the solver lands: a pulsing red gradient.
        let (width, height) = (frame.width(), frame.height());
        let pulse = 0.75 + 0.25 * (self.time * 2.0).sin();
        for (i, pixel) in frame.pixels_mut().iter_mut().enumerate() {
            let y = i / width.max(1);
            let heat = (y as f32 / height.max(1) as f32).powi(2) * pulse;
            *pixel = [(heat * 255.0) as u8, (heat * heat * 140.0) as u8, 0];
        }
    }
}
