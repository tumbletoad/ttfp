//! Light: what the hot gas gives off, the glow around it, the hearth it lights, and
//! the picture a camera in a dark room takes of it. All light is linear and unbounded
//! until the tone curve.

use super::scene::Surface;
use super::sim::{AMBIENT, Sim};
use super::sparks::Sparks;
use super::spectrum::{self, MAX_TEMP};
use crate::frame::Frame;
use crate::profile::{Stage, span};

const SOOT_TABLE_LEN: usize = 2048;
/// Optical depth of the flame per unit of soot. Thin flame lets the dark through,
/// dense soot glows like a solid body.
const OPACITY: f32 = 20.0;
/// Light of the flame front per unit of fuel burnt per second. It shows only where
/// the wood gives off gas, and fades in as the gas comes off faster than this, per
/// second: the blue sits in the first centimeters of a flame, before soot forms.
const FRONT: f32 = 0.002;
const ROOT_RELEASE: f32 = 10.0;
/// Share of the fire light that soot scatters toward the viewer: the smoke above the
/// flames shows as a faint warm haze, not as a dark cloud.
const HAZE: f32 = 0.25;
/// The glow around bright flame: width in meters and strength of each blur added.
const GLOW: [(f32, f32); 2] = [(0.010, 0.10), (0.045, 0.06)];
/// The fire lights the hearth with a near light, as wide as a tongue of flame, its
/// width in meters and its strength, and with a far light that fills the hearth.
const NEAR_LIGHT: (f32, f32) = (0.03, 1.5);
const FAR_LIGHT: f32 = 1.5;
/// The far light falls on a wall about 0.2 m behind the flames, so a point of flame
/// lights it as z / (r² + z²)^(3/2) at a distance r along it. That falloff has a long
/// tail, which carries a faint light to the top and the sides of the hearth. These
/// Gaussians, widths in meters and shares, follow it within 12% out to 1 m.
const FAR_FALLOFF: [(f32, f32); 3] = [(0.14, 0.38), (0.35, 0.33), (0.8, 0.18)];
/// Near light changes over about this distance where no flame is close, meters. A
/// steeper change shows the direction the light comes from.
const LIGHT_SPAN: f32 = 0.05;
/// Temperature of the flame whose color the fire light takes, kelvin.
const LIGHT_TEMP: f32 = 1450.0;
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
    /// Color of the fire light, luminance 1.
    tint: [f32; 3],
    /// sRGB code value of exposed light, indexed by its float bits.
    tone: Vec<f32>,
    tone_first: u32,
    layout: Option<Layout>,
    /// Light of the flames at each cell of the simulation, row 0 at the floor, then
    /// how much of what is behind the flames they hide, then the near and far fire
    /// light that reaches the hearth.
    emitted: [Vec<f32>; 6],
    /// The glow of the flames, on its own: in the first three of `emitted` only with
    /// the frame's pixels as coarse as the cells, see `render`.
    glow: [Vec<f32>; 3],
    /// The same filtered to the frame's columns, still on the simulation's rows.
    wide: Vec<f32>,
    /// The same at each pixel of the frame, row 0 at the top.
    light: [Vec<f32>; 6],
    /// The glow at each pixel of the frame, with finer pixels than the cells.
    halo: [Vec<f32>; 3],
    blur: [Vec<f32>; 4],
    /// The running sums of a box blur.
    sums: Vec<f32>,
}

/// The filters and sizes that depend only on the grid and the frame: the sizes, the
/// bits of the frame's pixel aspect, and whether its pixels are finer than the cells.
struct Layout {
    key: (usize, usize, usize, usize, u32, bool),
    /// Whether the frame's pixels are finer than the cells, see `render`.
    fine: bool,
    /// From the simulation's cells to the frame's pixels, across and down: `sharp` for
    /// the flames, `soft` for the light they cast and their glow, which are smooth.
    sharp: [Filter; 2],
    soft: [Tent; 2],
    glow: [usize; 2],
    near: usize,
    far: [usize; 3],
    /// Meters per pixel of the frame, across and down.
    pitch: [f32; 2],
}

impl Renderer {
    pub(crate) fn new() -> Self {
        let soot = spectrum::soot_table(SOOT_TABLE_LEN);
        let flame = soot[(LIGHT_TEMP / MAX_TEMP * (SOOT_TABLE_LEN - 1) as f32) as usize];
        let luma = 0.2126 * flame[0] + 0.7152 * flame[1] + 0.0722 * flame[2];
        Self {
            tint: flame.map(|c| c / luma),
            soot,
            front: spectrum::flame_front(),
            tone: tone_table(),
            tone_first: tone_first(),
            layout: None,
            emitted: Default::default(),
            glow: Default::default(),
            wide: Default::default(),
            light: Default::default(),
            halo: Default::default(),
            blur: Default::default(),
            sums: Vec::new(),
        }
    }

    /// Luminance of the flame where the gas is `heat` above the room and carries
    /// `soot`, after exposure: 1 is display white.
    pub(crate) fn flame_light(&self, heat: f32, soot: f32) -> f32 {
        let t = ((AMBIENT + heat) / MAX_TEMP * (SOOT_TABLE_LEN - 1) as f32) as usize;
        let [r, g, b] = self.soot[t.min(SOOT_TABLE_LEN - 1)];
        let cover = 1.0 - (-OPACITY * soot).exp();
        EXPOSURE * cover * (0.2126 * r + 0.7152 * g + 0.0722 * b)
    }

    /// Draws the fire in its hearth. `hearth` holds what each pixel of the frame shows
    /// behind the flames, and `embers` the embers' temperature below each column.
    /// The sparks fly in front of it all. With `fine`, the frame's pixels are finer than
    /// the simulation's cells can be: the flames come up sharply between the cells and
    /// their glow softly, and the edges where the flames meet the wood and the bed come
    /// from the hearth.
    pub(crate) fn render(
        &mut self,
        sim: &Sim,
        hearth: &[Surface],
        embers: &[f32],
        sparks: &Sparks,
        frame: &mut Frame,
        fine: bool,
    ) {
        let (w, h) = (frame.width(), frame.height());
        let timer = span(Stage::Prepare);
        self.prepare(sim, w, h, frame.aspect(), fine);
        drop(timer);
        let timer = span(Stage::Emit);
        self.emit(sim);
        drop(timer);
        let timer = span(Stage::AddGlow);
        self.add_glow(sim.nx, sim.ny, fine);
        drop(timer);
        if fine {
            let timer = span(Stage::Rim);
            self.fill_rim(sim);
            drop(timer);
        }
        let timer = span(Stage::Resample);
        self.resample(sim.nx, w, h);
        drop(timer);
        let timer = span(Stage::Light);
        self.light_hearth(hearth, embers, w, h);
        drop(timer);
        let pitch = self.layout.as_ref().expect("prepared").pitch;
        let timer = span(Stage::SparksDraw);
        sparks.draw(&mut self.light, w, h, pitch, &self.soot);
        drop(timer);
        let timer = span(Stage::Expose);
        self.expose(frame);
        drop(timer);
    }

    fn prepare(&mut self, sim: &Sim, w: usize, h: usize, aspect: f32, fine: bool) {
        let key = (sim.nx, sim.ny, w, h, aspect.to_bits(), fine);
        if self.layout.as_ref().is_some_and(|l| l.key == key) {
            return;
        }
        // The frame shows the full height of the simulation and is centered on it.
        let down = sim.ny as f32 * sim.h / h as f32;
        let across = down * aspect;
        let sim_left = -0.5 * sim.nx as f32 * sim.h;
        let frame_left = -0.5 * w as f32 * across;
        let soft = [
            Tent::new(sim.nx, sim.h, sim_left, w, across, frame_left),
            Tent::new(sim.ny, sim.h, 0.0, h, down, 0.0),
        ];
        let sharp = match fine {
            true => [
                Filter::Cubic(Cubic::new(sim.nx, sim.h, sim_left, w, across, frame_left)),
                Filter::Cubic(Cubic::new(sim.ny, sim.h, 0.0, h, down, 0.0)),
            ],
            false => soft.clone().map(Filter::Tent),
        };
        self.layout = Some(Layout {
            key,
            fine,
            sharp,
            soft,
            glow: GLOW.map(|(width, _)| box_radius(width / sim.h)),
            near: box_radius(NEAR_LIGHT.0 / sim.h),
            far: FAR_FALLOFF.map(|(width, _)| box_radius(width / sim.h)),
            pitch: [across, down],
        });
        for c in 0..6 {
            self.emitted[c].resize(sim.nx * sim.ny, 0.0);
            self.light[c].resize(w * h, 0.0);
        }
        for halo in &mut self.halo {
            halo.resize(if fine { w * h } else { 0 }, 0.0);
        }
        self.wide.resize(sim.ny * w, 0.0);
        for b in self.blur.iter_mut().chain(&mut self.glow) {
            b.resize(sim.nx * sim.ny, 0.0);
        }
    }

    /// Soot glows by its temperature and covers what is behind it by its density.
    /// The flame front adds the faint blue of burning gas.
    fn emit(&mut self, sim: &Sim) {
        let scale = (SOOT_TABLE_LEN - 1) as f32 / MAX_TEMP;
        let [r, g, b, cover_of, ..] = &mut self.emitted;
        for k in 0..sim.heat.len() {
            let t = (AMBIENT + sim.heat[k]) * scale;
            let i = (t as usize).min(SOOT_TABLE_LEN - 2);
            let f = t - i as f32;
            let (lo, hi) = (self.soot[i], self.soot[i + 1]);
            let cover = 1.0 - (-OPACITY * sim.soot[k]).exp();
            // Soot hides the blue of the flame front behind it.
            let root = (sim.release[k] / ROOT_RELEASE).min(1.0);
            let front = FRONT * sim.burn[k] * root * (1.0 - cover);
            r[k] = cover * (lo[0] + (hi[0] - lo[0]) * f) + front * self.front[0];
            g[k] = cover * (lo[1] + (hi[1] - lo[1]) * f) + front * self.front[1];
            b[k] = cover * (lo[2] + (hi[2] - lo[2]) * f) + front * self.front[2];
            cover_of[k] = cover;
        }
    }

    /// Filters every field from the simulation grid to the frame, columns first: the
    /// flames and their cover sharp, the light they cast and, with finer pixels, the
    /// glow soft.
    fn resample(&mut self, nx: usize, w: usize, h: usize) {
        let layout = self.layout.as_ref().expect("prepared");
        let wide = &mut self.wide;
        let fields = self.emitted.iter().zip(&mut self.light).enumerate();
        let glow = self
            .glow
            .iter()
            .zip(&mut self.halo)
            .filter(|(_, halo)| !halo.is_empty());
        for (soft, (src, light)) in fields
            .map(|(c, f)| (c >= 4, f))
            .chain(glow.map(|f| (true, f)))
        {
            for (src_row, wide_row) in src.chunks_exact(nx).zip(wide.chunks_exact_mut(w)) {
                match soft {
                    true => layout.soft[0].across(src_row, wide_row),
                    false => layout.sharp[0].across(src_row, wide_row),
                }
            }
            for (y, out) in light.chunks_exact_mut(w).enumerate() {
                match soft {
                    true => layout.soft[1].down(wide, w, h - 1 - y, out),
                    false => layout.sharp[1].down(wide, w, h - 1 - y, out),
                }
            }
        }
    }

    /// The solids of the simulation hold no gas, so the cells of air around them would
    /// fade the flames toward them over a whole cell of the frame. The solids next to
    /// the air take on the flames beside them, and the pixels that the wood and the
    /// bed fill hide them again, as finely as the hearth is drawn.
    fn fill_rim(&mut self, sim: &Sim) {
        for field in &mut self.emitted[..4] {
            for (k, air) in &sim.rim {
                field[*k] = air.iter().map(|&n| field[n]).sum::<f32>() / air.len() as f32;
            }
        }
    }

    /// Bright flame scatters in the air and the eye: a soft glow around it. The glow
    /// is smooth, so the simulation grid carries it as well as the frame would. The
    /// fire light that reaches the hearth is the flames' brightness, spread wider.
    /// With `fine`, the glow stays out of the flames, to be filtered on its own.
    fn add_glow(&mut self, w: usize, h: usize, fine: bool) {
        let layout = self.layout.as_ref().expect("prepared");
        let radii = layout.glow;
        let [a, b, wide, narrow] = &mut self.blur;
        let s = &mut self.sums;
        let [r, g, bl, _, near, far] = &mut self.emitted;
        let mixing = span(Stage::GlowMix);
        for (k, l) in narrow.iter_mut().enumerate() {
            *l = 0.2126 * r[k] + 0.7152 * g[k] + 0.0722 * bl[k];
        }
        drop(mixing);
        let timer = span(Stage::GlowNear);
        gaussian(narrow, near, a, b, s, (w, h), layout.near);
        drop(timer);
        let mixing = span(Stage::GlowMix);
        far.fill(0.0);
        drop(mixing);
        let stages = [Stage::GlowFar0, Stage::GlowFar1, Stage::GlowFar2];
        for ((&radius, (_, share)), stage) in layout.far.iter().zip(FAR_FALLOFF).zip(stages) {
            let timer = span(stage);
            gaussian(narrow, wide, a, b, s, (w, h), radius);
            drop(timer);
            let _t = span(Stage::GlowMix);
            for (f, l) in far.iter_mut().zip(wide.iter()) {
                *f += share * l;
            }
        }
        let mixing = span(Stage::GlowMix);
        let (lights, rest) = self.emitted.split_at_mut(3);
        let (cover, far) = (&rest[0], &rest[2]);
        for (c, light) in lights.iter_mut().enumerate() {
            let tint = HAZE * self.tint[c];
            for ((l, cover), far) in light.iter_mut().zip(cover).zip(far) {
                *l += tint * cover * far;
            }
        }
        drop(mixing);
        for (light, glow) in self.emitted[..3].iter_mut().zip(&mut self.glow) {
            let timer = span(Stage::GlowNarrow);
            gaussian(light, narrow, a, b, s, (w, h), radii[0]);
            drop(timer);
            let timer = span(Stage::GlowWide);
            gaussian(light, wide, a, b, s, (w, h), radii[1]);
            drop(timer);
            let _t = span(Stage::GlowMix);
            for (((l, g), n), wd) in light.iter_mut().zip(glow).zip(&*narrow).zip(&*wide) {
                *g = GLOW[0].1 * n + GLOW[1].1 * wd;
                if !fine {
                    *l += *g;
                }
            }
        }
    }

    /// Puts the hearth behind the flames: each surface reflects the fire light and the
    /// embers' light that reach it and glows by its own heat, and the flames hide it
    /// by their cover. In finer pixels, the flames do not show where the wood or the
    /// bed fills a pixel, and their glow lies over all.
    fn light_hearth(&mut self, hearth: &[Surface], embers: &[f32], w: usize, h: usize) {
        let scale = (SOOT_TABLE_LEN - 1) as f32 / MAX_TEMP;
        let layout = self.layout.as_ref().expect("prepared");
        let [across, down] = layout.pitch;
        let [r, g, b, cover, near, far] = &mut self.light;
        // Row by row, so no pixel divides its index by the width.
        for (y, row) in hearth.chunks_exact(w).enumerate() {
            for (x, s) in row.iter().enumerate() {
                let p = y * w + x;
                if layout.fine {
                    for (light, halo) in [&mut *r, &mut *g, &mut *b].into_iter().zip(&self.halo) {
                        light[p] = s.gas * light[p] + halo[p];
                    }
                    cover[p] *= s.gas;
                }
                let n = s.normal;
                // The near light's gradient, per meter, points to where it comes from.
                let at = |x: usize, y: usize| near[y * w + x];
                let gx = 0.5 * (at((x + 1).min(w - 1), y) - at(x.saturating_sub(1), y)) / across;
                let gy = 0.5 * (at(x, y.saturating_sub(1)) - at(x, (y + 1).min(h - 1))) / down;
                let (i_near, i_far) = (near[p].max(0.0), far[p].max(0.0));
                let span = (gx * gx + gy * gy).sqrt().max(i_near / LIGHT_SPAN) + 1e-9;
                let toward = (n[0] * gx + n[1] * gy).max(0.0) / span;
                let lit = s.near * NEAR_LIGHT.1 * i_near * (s.front * n[2] + toward)
                    + s.far * FAR_LIGHT * i_far * (s.front * n[2] + n[1].max(0.0));
                let (mut ember, mut glow) = ([0.0; 3], [0.0; 3]);
                if s.ember_light > 0.0 {
                    let t = (embers[x].max(0.0) * scale).min((SOOT_TABLE_LEN - 1) as f32);
                    ember = self.soot[t as usize].map(|c| c * s.ember_light);
                }
                if s.glow > 0.0 {
                    let t =
                        ((embers[x] + s.heat).max(0.0) * scale).min((SOOT_TABLE_LEN - 1) as f32);
                    glow = self.soot[t as usize].map(|c| c * s.glow);
                }
                let clear = 1.0 - cover[p].clamp(0.0, 1.0);
                r[p] += clear * (s.albedo[0] * (self.tint[0] * lit + ember[0]) + glow[0]);
                g[p] += clear * (s.albedo[1] * (self.tint[1] * lit + ember[1]) + glow[1]);
                b[p] += clear * (s.albedo[2] * (self.tint[2] * lit + ember[2]) + glow[2]);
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
        let [r, g, b, ..] = &self.light;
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

/// How the samples of one grid become those of another, along one axis.
enum Filter {
    Tent(Tent),
    Cubic(Cubic),
}

impl Filter {
    /// Filters a row of input samples into a row of output samples.
    fn across(&self, src: &[f32], out: &mut [f32]) {
        match self {
            Filter::Tent(tent) => tent.across(src, out),
            Filter::Cubic(cubic) => cubic.across(src, out),
        }
    }

    /// Fills `out`, output row `o`, from the rows of `wide`, each `w` long.
    fn down(&self, wide: &[f32], w: usize, o: usize, out: &mut [f32]) {
        match self {
            Filter::Tent(tent) => tent.down(wide, w, o, out),
            Filter::Cubic(cubic) => cubic.down(wide, w, o, out),
        }
    }
}

/// For each output sample, the input samples it averages and their weights.
#[derive(Clone)]
struct Tent {
    spans: Vec<(usize, usize)>,
    taps: Vec<(usize, f32)>,
}

impl Tent {
    /// A tent as wide as the coarser of the two spacings: it interpolates when it
    /// enlarges and averages when it shrinks. Samples are `pitch` meters apart from
    /// `start`. The light goes on past the input as it is at its edge, so the edge of
    /// the output is as bright as the edge of the input.
    fn new(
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
                if weight > 0.0 && (0..n_in as i64).contains(&i) {
                    total += weight;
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

    fn across(&self, src: &[f32], out: &mut [f32]) {
        for (x, out) in out.iter_mut().enumerate() {
            *out = self.taps(x).iter().map(|&(i, wt)| wt * src[i]).sum();
        }
    }

    fn down(&self, wide: &[f32], w: usize, o: usize, out: &mut [f32]) {
        out.fill(0.0);
        for &(j, wt) in self.taps(o) {
            for (o, s) in out.iter_mut().zip(&wide[j * w..(j + 1) * w]) {
                *o += wt * s;
            }
        }
    }
}

/// A Catmull-Rom cubic that enlarges, sharper than the tent: for each output sample, the
/// four nearest inputs and their weights. The output stays between the middle two, the
/// nearest, so it neither rings nor overshoots.
struct Cubic(Vec<([usize; 4], [f32; 4])>);

impl Cubic {
    /// Samples are `pitch` meters apart from `start`, and the input goes on past its
    /// edges as it is there.
    fn new(
        n_in: usize,
        in_pitch: f32,
        in_start: f32,
        n_out: usize,
        pitch: f32,
        start: f32,
    ) -> Self {
        let last = n_in as i64 - 1;
        Self(
            (0..n_out)
                .map(|o| {
                    let at = (start + (o as f32 + 0.5) * pitch - in_start) / in_pitch - 0.5;
                    let i = at.floor() as i64;
                    let t = at - i as f32;
                    let (t2, t3) = (t * t, t * t * t);
                    let weights = [
                        0.5 * (-t3 + 2.0 * t2 - t),
                        0.5 * (3.0 * t3 - 5.0 * t2 + 2.0),
                        0.5 * (-3.0 * t3 + 4.0 * t2 + t),
                        0.5 * (t3 - t2),
                    ];
                    let inputs = [-1, 0, 1, 2].map(|d| (i + d).clamp(0, last) as usize);
                    (inputs, weights)
                })
                .collect(),
        )
    }

    fn across(&self, src: &[f32], out: &mut [f32]) {
        for (out, (i, wt)) in out.iter_mut().zip(&self.0) {
            let v = wt[0] * src[i[0]] + wt[1] * src[i[1]] + wt[2] * src[i[2]] + wt[3] * src[i[3]];
            *out = between(v, src[i[1]], src[i[2]]);
        }
    }

    fn down(&self, wide: &[f32], w: usize, o: usize, out: &mut [f32]) {
        let (i, wt) = &self.0[o];
        let [a, b, c, d] = i.map(|j| &wide[j * w..(j + 1) * w]);
        let rows = a.iter().zip(b).zip(c).zip(d);
        for (out, (((a, b), c), d)) in out.iter_mut().zip(rows) {
            let v = wt[0] * a + wt[1] * b + wt[2] * c + wt[3] * d;
            *out = between(v, *b, *c);
        }
    }
}

/// `v` kept between `a` and `b`.
fn between(v: f32, a: f32, b: f32) -> f32 {
    v.max(a.min(b)).min(a.max(b))
}

/// Radius of the box that, applied three times, blurs like a Gaussian of `sigma` cells.
fn box_radius(sigma: f32) -> usize {
    (((4.0 * sigma * sigma + 1.0).sqrt() - 1.0) * 0.5).round() as usize
}

/// A Gaussian blur from three box blurs along each axis. Light beyond the edge is dark.
/// The blurs along the rows run down the columns of the field turned on its side: a
/// running sum along a row waits on itself, and the sums of many rows run side by side.
fn gaussian(
    src: &[f32],
    out: &mut [f32],
    a: &mut [f32],
    b: &mut [f32],
    s: &mut Vec<f32>,
    (w, h): (usize, usize),
    r: usize,
) {
    transpose(src, a, w, h);
    box_cols(a, b, s, h, w, r);
    box_cols(b, a, s, h, w, r);
    box_cols(a, b, s, h, w, r);
    transpose(b, a, h, w);
    box_cols(a, b, s, w, h, r);
    box_cols(b, a, s, w, h, r);
    box_cols(a, out, s, w, h, r);
}

/// Writes `src`, `w` wide and `h` tall, into `dst` with its rows as columns. It goes in
/// tiles, so both sides stay in the cache.
fn transpose(src: &[f32], dst: &mut [f32], w: usize, h: usize) {
    const TILE: usize = 16;
    for y0 in (0..h).step_by(TILE) {
        for x0 in (0..w).step_by(TILE) {
            for y in y0..(y0 + TILE).min(h) {
                for x in x0..(x0 + TILE).min(w) {
                    dst[x * h + y] = src[y * w + x];
                }
            }
        }
    }
}

/// A box blur down the columns of `src`, `w` wide and `h` tall, with `sum` for its
/// running sums.
fn box_cols(src: &[f32], dst: &mut [f32], sum: &mut Vec<f32>, w: usize, h: usize, r: usize) {
    let inv = 1.0 / (2 * r + 1) as f32;
    sum.clear();
    sum.resize(w, 0.0);
    for row in src.chunks_exact(w).take(r + 1) {
        for (s, v) in sum.iter_mut().zip(row) {
            *s += v;
        }
    }
    for y in 0..h {
        for (d, s) in dst[y * w..(y + 1) * w].iter_mut().zip(sum.iter()) {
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::frame::Glyphs;

    /// Sextant pixels are finer than the simulation's cells. A block of wood stands in an
    /// even flame: the flame runs up to its edge at full strength, and no flame shows
    /// over it, only the glow.
    #[test]
    fn flames_meet_the_wood_at_its_edge() {
        let (n, block) = (32, 12..20);
        let mut sim = Sim::new(n, n, crate::fire::VIEW_HEIGHT / n as f32, 0.8);
        let solid: Vec<bool> = (0..n * n)
            .map(|k| block.contains(&(k % n)) && k / n < 16)
            .collect();
        sim.set_solid(&solid);
        for k in (0..n * n).filter(|&k| !solid[k]) {
            sim.heat[k] = 1000.0;
            sim.soot[k] = 0.05;
        }
        let mut frame = Frame::new(0, 0);
        frame.resize(n, n / 2, Glyphs::Sextant);
        let (w, h) = (frame.width(), frame.height());
        // Two pixels to a cell across: the wood fills the pixels over the solid cells.
        let wood = |p: usize| block.contains(&(p % w / 2)) && p / w >= h / 2;
        let hearth: Vec<Surface> = (0..w * h)
            .map(|p| Surface {
                albedo: [0.0; 3],
                normal: [0.0, 0.0, 1.0],
                near: 0.0,
                far: 0.0,
                front: 1.0,
                glow: 0.0,
                heat: 0.0,
                ember_light: 0.0,
                gas: if wood(p) { 0.0 } else { 1.0 },
            })
            .collect();
        let mut renderer = Renderer::new();
        let embers = vec![0.0; w];
        renderer.render(&sim, &hearth, &embers, &Sparks::new(1), &mut frame, true);

        let luma = |x: usize, y: usize| {
            let [r, g, b] = frame.row(y)[x].map(f32::from);
            0.2126 * r + 0.7152 * g + 0.0722 * b
        };
        let y = 3 * h / 4;
        let open = luma(4, y);
        let (left, right) = (2 * block.start, 2 * block.end);
        for x in [left - 1, right] {
            let edge = luma(x, y);
            assert!(
                edge > 0.95 * open,
                "the flame fades at the wood: {edge} of {open}"
            );
        }
        for x in left..right {
            let over = luma(x, y);
            assert!(
                over < 0.5 * open,
                "flame over the wood at {x}: {over} of {open}"
            );
        }
    }

    /// A real hearth, an even flame in all its air: on each row of the wood the flow
    /// takes for solid, the flames run up to the edge the hearth draws at full strength,
    /// and do not show over the wood. So the hearth's share of gas and the flow's solids
    /// agree.
    #[test]
    fn flames_meet_the_logs_of_the_hearth() {
        let mut fire = crate::fire::Fire::new(1);
        let mut frame = Frame::new(0, 0);
        frame.resize(120, 40, Glyphs::Sextant);
        fire.render(&mut frame);
        let (w, h) = (frame.width(), frame.height());
        assert_eq!(fire.scene.shape(), (w, h, frame.aspect()));
        let sim = &mut fire.sim;
        let (nx, ny, cell) = (sim.nx, sim.ny, sim.h);
        sim.set_solid(&fire.scene.ground((nx, ny, cell), 0.0).0);
        for k in 0..nx * ny {
            let air = sim.air[k] > 0.0;
            sim.heat[k] = if air { 1000.0 } else { 0.0 };
            sim.soot[k] = if air { 0.05 } else { 0.0 };
        }
        // Only the hearth's share of gas: the light of the wood itself would hide it.
        let hearth: Vec<Surface> = (fire.scene.surfaces().iter())
            .map(|s| Surface {
                gas: s.gas,
                ..Surface::default()
            })
            .collect();
        let embers = vec![0.0; w];
        let sparks = Sparks::new(1);
        let (renderer, sim) = (&mut fire.renderer, &fire.sim);
        renderer.render(sim, &hearth, &embers, &sparks, &mut frame, true);

        let luma = |x: usize, y: usize| {
            let [r, g, b] = frame.row(y)[x].map(f32::from);
            0.2126 * r + 0.7152 * g + 0.0722 * b
        };
        // The cell of the flow at the middle of each pixel, as the renderer lays it.
        let down = ny as f32 * cell / h as f32;
        let across = down * frame.aspect();
        let left = 0.5 * nx as f32 * cell - 0.5 * w as f32 * across;
        let column = |x: usize| ((left + (x as f32 + 0.5) * across) / cell) as usize;
        let solid = |i: usize, j: usize| sim.air[j * nx + i] == 0.0;
        let mut edges = 0;
        for y in 0..h {
            let j = ((h - y) as f32 - 0.5) * down / cell;
            let j = j as usize;
            if (j as f32) * cell < crate::fire::scene::BED_TOP + 2.0 * cell || j + 1 >= ny {
                continue;
            }
            for flip in [false, true] {
                let x_at = |x: usize| if flip { w - 1 - x } else { x };
                let i_at = |x: usize| column(x_at(x));
                let step = |i: usize, d: i64| {
                    let i = if flip { i as i64 - d } else { i as i64 + d };
                    usize::try_from(i).ok().filter(|&i| i < nx)
                };
                // Three cells of air, then two of wood, alike in the rows around.
                let wood_from = |x: usize| {
                    let i = i_at(x);
                    let kinds = [(-3, false), (-2, false), (-1, false), (0, true), (1, true)];
                    i_at(x - 1) != i
                        && kinds.iter().all(|&(d, wood)| {
                            step(i, d).is_some_and(|i| (j - 1..=j + 1).all(|j| solid(i, j) == wood))
                        })
                };
                for x in (1..w).filter(|&x| wood_from(x)) {
                    let i = i_at(x);
                    let open_cell = step(i, -3).expect("checked");
                    let open = (0..x)
                        .filter(|&a| i_at(a) == open_cell)
                        .map(|a| luma(x_at(a), y))
                        .fold(0.0, f32::max);
                    let gas = |a: usize| hearth[y * w + x_at(a)].gas;
                    let edge = (0..x).rev().find(|&a| gas(a) >= 1.0);
                    let edge = edge.filter(|&a| i_at(a) != open_cell);
                    let edge = edge.map(|a| luma(x_at(a), y));
                    let edge = edge.unwrap_or_else(|| panic!("no edge before {x},{y}"));
                    assert!(
                        edge > 0.95 * open,
                        "the flame fades at the wood at {x},{y}: {edge} of {open}"
                    );
                    for a in (x..w).take_while(|&a| i_at(a) == i) {
                        let over = luma(x_at(a), y);
                        assert!(
                            over < 0.5 * open,
                            "flame over the wood at {a},{y}: {over} of {open}"
                        );
                    }
                    edges += 1;
                }
            }
        }
        assert!(edges >= 8, "only {edges} edges of wood");
    }
}
