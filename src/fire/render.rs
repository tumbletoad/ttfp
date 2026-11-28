//! Light: what the hot gas gives off, the glow around it, and the picture a camera in
//! a dark room takes of it. All light is linear and unbounded until the tone curve.

use super::sim::{AMBIENT, Sim};
use super::spectrum::{self, MAX_TEMP};
use crate::frame::Frame;

const SOOT_TABLE_LEN: usize = 2048;
/// Optical depth of the flame per unit of soot. Thin flame lets the dark through,
/// dense soot glows like a solid body.
const OPACITY: f32 = 40.0;
/// Light of the flame front per unit of fuel burnt per second.
const FRONT: f32 = 0.002;
/// The glow around bright flame: width in meters and strength of each blur added.
const GLOW: [(f32, f32); 2] = [(0.010, 0.10), (0.045, 0.06)];
/// Linear light is multiplied by this before the tone curve.
const EXPOSURE: f32 = 4.0;
/// Share by which each channel moves toward the luminance before the curve, so the
/// brightest flame runs to white as it does on film.
const INSET: f32 = 0.08;
/// The tone table covers exposed light between these powers of two. Below is black,
/// above is white.
const TONE_STOPS: (i32, i32) = (-14, 5);
/// The tone table has 2 to the (23 - this) entries per stop, read straight from the
/// bits of a float.
const TONE_SHIFT: u32 = 15;

pub(crate) struct Renderer {
    soot: Vec<[f32; 3]>,
    front: [f32; 3],
    /// sRGB code value of exposed light, indexed by its float bits.
    tone: Vec<f32>,
    tone_first: u32,
    layout: Option<Layout>,
    /// Light at each cell of the simulation, row 0 at the floor.
    emitted: [Vec<f32>; 3],
    /// Light filtered to the frame's columns, still on the simulation's rows.
    wide: [Vec<f32>; 3],
    /// Light at each pixel of the frame, row 0 at the top.
    light: [Vec<f32>; 3],
    blur: [Vec<f32>; 4],
}

/// The filters and sizes that depend only on the grid and frame sizes.
struct Layout {
    key: (usize, usize, usize, usize),
    cols: Filter,
    rows: Filter,
    glow: [usize; 2],
}

impl Renderer {
    pub(crate) fn new() -> Self {
        Self {
            soot: spectrum::soot_table(SOOT_TABLE_LEN),
            front: spectrum::flame_front(),
            tone: tone_table(),
            tone_first: tone_first(),
            layout: None,
            emitted: Default::default(),
            wide: Default::default(),
            light: Default::default(),
            blur: Default::default(),
        }
    }

    pub(crate) fn render(&mut self, sim: &Sim, frame: &mut Frame) {
        let (w, h) = (frame.width(), frame.height());
        self.prepare(sim, w, h);
        self.emit(sim);
        self.add_glow(sim.nx, sim.ny);
        self.resample(sim.nx, w, h);
        self.expose(frame);
    }

    fn prepare(&mut self, sim: &Sim, w: usize, h: usize) {
        let key = (sim.nx, sim.ny, w, h);
        if self.layout.as_ref().is_some_and(|l| l.key == key) {
            return;
        }
        // The frame shows the full height of the simulation and is centered on it.
        let pitch = sim.ny as f32 * sim.h / h as f32;
        let sim_left = -0.5 * sim.nx as f32 * sim.h;
        let frame_left = -0.5 * w as f32 * pitch;
        self.layout = Some(Layout {
            key,
            cols: Filter::tent(sim.nx, sim.h, sim_left, w, pitch, frame_left),
            rows: Filter::tent(sim.ny, sim.h, 0.0, h, pitch, 0.0),
            glow: GLOW.map(|(width, _)| box_radius(width / sim.h)),
        });
        for c in 0..3 {
            self.emitted[c].resize(sim.nx * sim.ny, 0.0);
            self.wide[c].resize(sim.ny * w, 0.0);
            self.light[c].resize(w * h, 0.0);
        }
        for b in &mut self.blur {
            b.resize(sim.nx * sim.ny, 0.0);
        }
    }

    /// Soot glows by its temperature and covers what is behind it by its density.
    /// The flame front adds the faint blue of burning gas.
    fn emit(&mut self, sim: &Sim) {
        let scale = (SOOT_TABLE_LEN - 1) as f32 / MAX_TEMP;
        let [r, g, b] = &mut self.emitted;
        for k in 0..sim.heat.len() {
            let t = (AMBIENT + sim.heat[k]) * scale;
            let i = (t as usize).min(SOOT_TABLE_LEN - 2);
            let f = t - i as f32;
            let (lo, hi) = (self.soot[i], self.soot[i + 1]);
            let cover = 1.0 - (-OPACITY * sim.soot[k]).exp();
            let front = FRONT * sim.burn[k];
            r[k] = cover * (lo[0] + (hi[0] - lo[0]) * f) + front * self.front[0];
            g[k] = cover * (lo[1] + (hi[1] - lo[1]) * f) + front * self.front[1];
            b[k] = cover * (lo[2] + (hi[2] - lo[2]) * f) + front * self.front[2];
        }
    }

    /// Filters the light from the simulation grid to the frame, columns first.
    fn resample(&mut self, nx: usize, w: usize, h: usize) {
        let layout = self.layout.as_ref().expect("prepared");
        for c in 0..3 {
            let (src, wide) = (&self.emitted[c], &mut self.wide[c]);
            for (src_row, wide_row) in src.chunks_exact(nx).zip(wide.chunks_exact_mut(w)) {
                for (x, out) in wide_row.iter_mut().enumerate() {
                    *out = layout
                        .cols
                        .taps(x)
                        .iter()
                        .map(|&(i, wt)| wt * src_row[i])
                        .sum();
                }
            }
            let light = &mut self.light[c];
            for (y, out) in light.chunks_exact_mut(w).enumerate() {
                out.fill(0.0);
                for &(j, wt) in layout.rows.taps(h - 1 - y) {
                    for (o, s) in out.iter_mut().zip(&wide[j * w..(j + 1) * w]) {
                        *o += wt * s;
                    }
                }
            }
        }
    }

    /// Bright flame scatters in the air and the eye: a soft glow around it. The glow
    /// is smooth, so the simulation grid carries it as well as the frame would.
    fn add_glow(&mut self, w: usize, h: usize) {
        let radii = self.layout.as_ref().expect("prepared").glow;
        let [a, b, wide, narrow] = &mut self.blur;
        for light in &mut self.emitted {
            gaussian(light, narrow, a, b, w, h, radii[0]);
            gaussian(light, wide, a, b, w, h, radii[1]);
            for ((l, n), wd) in light.iter_mut().zip(narrow.iter()).zip(wide.iter()) {
                *l += GLOW[0].1 * n + GLOW[1].1 * wd;
            }
        }
    }

    /// Exposure, a filmic tone curve, sRGB encoding, and a fixed dither that hides
    /// banding in dark gradients and leaves pure black black.
    fn expose(&self, frame: &mut Frame) {
        let w = frame.width();
        let last = self.tone.len() as u32 - 1;
        let tone = |c: f32| {
            let bits = c.max(0.0).to_bits() & 0x7fff_ffff;
            let i = (bits >> TONE_SHIFT)
                .saturating_sub(self.tone_first)
                .min(last);
            self.tone[i as usize]
        };
        let [r, g, b] = &self.light;
        for (y, pixels) in frame.pixels_mut().chunks_exact_mut(w).enumerate() {
            let span = y * w..(y + 1) * w;
            let (r, g, b) = (&r[span.clone()], &g[span.clone()], &b[span]);
            for (x, pixel) in pixels.iter_mut().enumerate() {
                let rgb = [r[x], g[x], b[x]].map(|c| c * EXPOSURE);
                let luma = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
                let dither = dither(x, y);
                *pixel = rgb.map(|c| (tone(c + INSET * (luma - c)) + dither).min(255.0) as u8);
            }
        }
    }
}

/// For each output sample, the input samples it averages and their weights.
struct Filter {
    spans: Vec<(usize, usize)>,
    taps: Vec<(usize, f32)>,
}

impl Filter {
    /// A tent as wide as the coarser of the two spacings: it interpolates when it
    /// enlarges and averages when it shrinks. Samples are `pitch` meters apart from
    /// `start`. Light beyond the input is dark, so the weights are normalized as if
    /// the input went on.
    fn tent(
        n_in: usize,
        in_pitch: f32,
        in_start: f32,
        n_out: usize,
        pitch: f32,
        start: f32,
    ) -> Self {
        let radius = in_pitch.max(pitch);
        let mut spans = Vec::with_capacity(n_out);
        let mut taps = Vec::new();
        for o in 0..n_out {
            let center = start + (o as f32 + 0.5) * pitch;
            let index = |x: f32| (x - in_start) / in_pitch - 0.5;
            let lo = index(center - radius).floor() as i64;
            let hi = index(center + radius).ceil() as i64;
            let first = taps.len();
            let mut total = 0.0;
            for i in lo..=hi {
                let x = in_start + (i as f32 + 0.5) * in_pitch;
                let weight = (1.0 - (x - center).abs() / radius).max(0.0);
                total += weight;
                if weight > 0.0 && (0..n_in as i64).contains(&i) {
                    taps.push((i as usize, weight));
                }
            }
            for tap in &mut taps[first..] {
                tap.1 /= total;
            }
            spans.push((first, taps.len()));
        }
        Self { spans, taps }
    }

    fn taps(&self, out: usize) -> &[(usize, f32)] {
        let (a, b) = self.spans[out];
        &self.taps[a..b]
    }
}

/// Radius of the box that, applied three times, blurs like a Gaussian of `sigma` cells.
fn box_radius(sigma: f32) -> usize {
    (((4.0 * sigma * sigma + 1.0).sqrt() - 1.0) * 0.5).round() as usize
}

/// A Gaussian blur from three box blurs along each axis. Light beyond the edge is dark.
fn gaussian(
    src: &[f32],
    out: &mut [f32],
    a: &mut [f32],
    b: &mut [f32],
    w: usize,
    h: usize,
    r: usize,
) {
    box_rows(src, a, w, r);
    box_rows(a, b, w, r);
    box_rows(b, a, w, r);
    box_cols(a, b, w, h, r);
    box_cols(b, a, w, h, r);
    box_cols(a, out, w, h, r);
}

fn box_rows(src: &[f32], dst: &mut [f32], w: usize, r: usize) {
    let inv = 1.0 / (2 * r + 1) as f32;
    for (s, d) in src.chunks_exact(w).zip(dst.chunks_exact_mut(w)) {
        let mut sum: f32 = s[..(r + 1).min(w)].iter().sum();
        for i in 0..w {
            d[i] = sum * inv;
            if i + r + 1 < w {
                sum += s[i + r + 1];
            }
            if i >= r {
                sum -= s[i - r];
            }
        }
    }
}

fn box_cols(src: &[f32], dst: &mut [f32], w: usize, h: usize, r: usize) {
    let inv = 1.0 / (2 * r + 1) as f32;
    let mut sum = vec![0.0; w];
    for row in src.chunks_exact(w).take(r + 1) {
        for (s, v) in sum.iter_mut().zip(row) {
            *s += v;
        }
    }
    for y in 0..h {
        for (d, s) in dst[y * w..(y + 1) * w].iter_mut().zip(&sum) {
            *d = s * inv;
        }
        if y + r + 1 < h {
            for (s, v) in sum.iter_mut().zip(&src[(y + r + 1) * w..(y + r + 2) * w]) {
                *s += v;
            }
        }
        if y >= r {
            for (s, v) in sum.iter_mut().zip(&src[(y - r) * w..(y - r + 1) * w]) {
                *s -= v;
            }
        }
    }
}

fn tone_first() -> u32 {
    (2.0f32).powi(TONE_STOPS.0).to_bits() >> TONE_SHIFT
}

/// sRGB code values, 0 to 255, of exposed light through the tone curve. The first
/// entry stands for all light below the table, and is black.
fn tone_table() -> Vec<f32> {
    let end = (2.0f32).powi(TONE_STOPS.1).to_bits() >> TONE_SHIFT;
    let mut table: Vec<f32> = (tone_first()..=end)
        .map(|i| 255.0 * srgb(filmic(f32::from_bits(i << TONE_SHIFT))))
        .collect();
    table[0] = 0.0;
    table
}

/// Filmic curve fitted to the ACES reference (Narkowicz 2015): a toe that keeps the
/// dark dark and a shoulder that rolls highlights off softly.
fn filmic(x: f32) -> f32 {
    ((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14)).clamp(0.0, 1.0)
}

fn srgb(linear: f32) -> f32 {
    if linear <= 0.003_130_8 {
        12.92 * linear
    } else {
        1.055 * linear.powf(1.0 / 2.4) - 0.055
    }
}

/// Interleaved gradient noise (Jimenez 2014), in [0, 1). Fixed per pixel, so a still
/// picture stays still.
fn dither(x: usize, y: usize) -> f32 {
    let f = 0.067_110_56 * x as f32 + 0.005_837_15 * y as f32;
    (52.982_918 * f.fract()).fract()
}
