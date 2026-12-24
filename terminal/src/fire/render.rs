//! Light: what the hot gas gives off, the glow around it, the hearth it lights, and
//! the picture a camera in a dark room takes of it. All light is linear and unbounded
//! until the tone curve.

use super::scene::{Surface, Surfaces, WALL};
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
    /// The same on their way to the frame: the flames with their cover, the near light,
    /// and the far light, on its own or with the glow.
    flames: Strip<4>,
    near: Strip<1>,
    far: Strip<1>,
    halo: Strip<4>,
    row: Row,
    /// Light at each pixel of the frame, row 0 at the top.
    light: [Vec<f32>; 3],
    blur: [Vec<f32>; 5],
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
    soft: [Filter; 2],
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
            flames: Default::default(),
            near: Default::default(),
            far: Default::default(),
            halo: Default::default(),
            row: Default::default(),
            light: Default::default(),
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
        hearth: &Surfaces,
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
        self.paint(hearth, embers, w, h);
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
            Filter::Tent(Tent::new(sim.nx, sim.h, sim_left, w, across, frame_left)),
            Filter::Tent(Tent::new(sim.ny, sim.h, 0.0, h, down, 0.0)),
        ];
        let sharp = match fine {
            true => [
                Filter::Cubic(Cubic::new(sim.nx, sim.h, sim_left, w, across, frame_left)),
                Filter::Cubic(Cubic::new(sim.ny, sim.h, 0.0, h, down, 0.0)),
            ],
            false => soft.clone(),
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
        for light in &mut self.light {
            light.resize(w * h, 0.0);
        }
        for cells in (self.emitted.iter_mut())
            .chain(&mut self.glow)
            .chain(&mut self.blur)
        {
            cells.resize(sim.nx * sim.ny, 0.0);
        }
        self.row = Row::new(w);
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
        let [a, b, wide, narrow, turned] = &mut self.blur;
        let s = &mut self.sums;
        let [r, g, bl, _, near, far] = &mut self.emitted;
        let mixing = span(Stage::GlowMix);
        for (k, l) in narrow.iter_mut().enumerate() {
            *l = 0.2126 * r[k] + 0.7152 * g[k] + 0.0722 * bl[k];
        }
        transpose(narrow, turned, w, h);
        drop(mixing);
        let timer = span(Stage::GlowNear);
        gaussian(turned, near, a, b, s, (w, h), layout.near);
        drop(timer);
        let mixing = span(Stage::GlowMix);
        far.fill(0.0);
        drop(mixing);
        let stages = [Stage::GlowFar0, Stage::GlowFar1, Stage::GlowFar2];
        for ((&radius, (_, share)), stage) in layout.far.iter().zip(FAR_FALLOFF).zip(stages) {
            let timer = span(stage);
            gaussian(turned, wide, a, b, s, (w, h), radius);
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
            transpose(light, turned, w, h);
            gaussian(turned, narrow, a, b, s, (w, h), radii[0]);
            drop(timer);
            let timer = span(Stage::GlowWide);
            gaussian(turned, wide, a, b, s, (w, h), radii[1]);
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

    /// Draws the flames, the light they cast and their glow over the hearth, a row of the
    /// frame at a time from the top. What a row takes stays in the processor's nearest
    /// memory from the first pass over it to the last.
    ///
    /// Each surface reflects the fire light and the embers' light that reach it and glows
    /// by its own heat, and the flames hide it by their cover. Neither the flames nor their
    /// glow show where the bed or the wood among and before them fills a pixel.
    fn paint(&mut self, hearth: &Surfaces, embers: &[f32], w: usize, h: usize) {
        let layout = self.layout.as_ref().expect("prepared");
        let (sharp, soft) = (&layout.sharp, &layout.soft);
        let nx = layout.key.0;
        self.flames.start(sharp, nx, w);
        self.near.start(soft, nx, w);
        self.far.start(soft, nx, w);
        self.halo.start(soft, nx, w);
        let [r, g, b, cover, near, far] = &self.emitted;
        let flames = [&r[..], g, b, cover];
        let [r, g, b] = &self.glow;
        let halo = [&far[..], r, g, b];
        let row = &mut self.row;
        for (held, _) in &mut row.near {
            *held = usize::MAX;
        }

        let scale = (SOOT_TABLE_LEN - 1) as f32 / MAX_TEMP;
        let shine = |temp: f32| {
            let t = (temp.max(0.0) * scale).min((SOOT_TABLE_LEN - 1) as f32);
            self.soot[t as usize]
        };
        for (x, &temp) in embers.iter().enumerate().take(w) {
            for (embers, c) in row.embers.iter_mut().zip(shine(temp)) {
                embers[x] = c;
            }
        }

        let [r, g, b] = self.light.each_mut().map(|light| light.chunks_exact_mut(w));
        for (y, ((r, g), b)) in r.zip(g).zip(b).enumerate() {
            let timer = span(Stage::Resample);
            // The simulation counts its rows from the floor.
            let up = |y: usize| h - 1 - y;
            let light = [&mut *r, &mut *g, &mut *b, &mut row.cover];
            self.flames.fill(sharp, flames, up(y), light);
            if layout.fine {
                let [r, g, b] = &mut row.halo;
                self.halo.fill(soft, halo, up(y), [&mut row.far, r, g, b]);
            } else {
                self.far.fill(soft, [far], up(y), [&mut row.far]);
            }
            // The near light does not reach the wall. Elsewhere its slope takes the rows above
            // and below as well.
            let bare = hearth.is_bare(y);
            let around = [y.saturating_sub(1), y, (y + 1).min(h - 1)];
            for y in around.into_iter().filter(|_| !bare) {
                let (held, light) = &mut row.near[y % 3];
                if *held != y {
                    self.near.fill(soft, [near], up(y), [&mut light[1..=w]]);
                    (light[0], light[w + 1]) = (light[1], light[w]);
                    *held = y;
                }
            }
            drop(timer);

            let _t = span(Stage::Light);
            let s = hearth.row(y);
            let light = [r, g, b].into_iter().zip(self.tint).enumerate();
            if bare {
                for (c, (light, tint)) in light {
                    light_wall(light, &row.halo[c], &row.cover, &row.far, s.albedo[c], tint);
                }
                continue;
            }
            let near = around.map(|y| &row.near[y % 3].1[..]);
            reflect(&mut row.lit, &s, near, &row.far, layout.pitch);
            for glow in &mut row.glow {
                glow.fill(0.0);
            }
            for x in (0..w).filter(|&x| s.glow[x] > 0.0) {
                for (glow, c) in row.glow.iter_mut().zip(shine(embers[x] + s.heat[x])) {
                    glow[x] = c * s.glow[x];
                }
            }
            for (cover, gas) in row.cover.iter_mut().zip(s.gas) {
                *cover *= gas;
            }
            for (c, (light, tint)) in light {
                if layout.fine {
                    for ((light, halo), gas) in light.iter_mut().zip(&row.halo[c]).zip(s.gas) {
                        *light = gas * (*light + halo);
                    }
                } else {
                    for (light, gas) in light.iter_mut().zip(s.gas) {
                        *light *= gas;
                    }
                }
                light_hearth(light, row, &s, c, tint);
            }
        }
    }

    /// Exposure, a filmic tone curve, sRGB encoding, and a fixed dither that hides
    /// banding in dark gradients and leaves pure black black.
    fn expose(&mut self, frame: &mut Frame) {
        let w = frame.width();
        let (first, tone) = (self.tone_first, &self.tone[..]);
        let ends = [TONE_STOPS.0, TONE_STOPS.1].map(|stop| (2.0f32).powi(stop));
        let place = |c: f32| (least(most(c, ends[0]), ends[1]).to_bits() >> TONE_SHIFT) - first;
        let ([r, g, b], row) = (&self.light, &mut self.row);
        for (y, pixels) in frame.pixels_mut().chunks_exact_mut(w).enumerate() {
            let span = y * w..(y + 1) * w;
            let (r, g, b) = (&r[span.clone()], &g[span.clone()], &b[span]);
            let [tr, tg, tb] = row.tones.each_mut().map(|tones| &mut tones[..w]);
            let dithers = &mut row.dither[..w];
            for x in 0..w {
                let rgb = [r[x], g[x], b[x]].map(|c| c * EXPOSURE);
                let luma = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
                let [r, g, b] = rgb.map(|c| place(c + INSET * (luma - c)));
                (tr[x], tg[x], tb[x]) = (r, g, b);
            }
            for (x, d) in dithers.iter_mut().enumerate() {
                *d = dither(x as i32, y as i32);
            }
            for (x, pixel) in pixels.iter_mut().enumerate() {
                let code = |place: u32| (tone[place as usize] + dithers[x]).min(255.0) as u8;
                *pixel = [code(tr[x]), code(tg[x]), code(tb[x])];
            }
        }
    }
}

/// One row of the frame while it is drawn: what each of its pixels takes from the flames
/// and from the hearth, before the light goes into the picture.
#[derive(Default)]
struct Row {
    cover: Vec<f32>,
    far: Vec<f32>,
    /// The glow, or nothing where the flames already hold it, see `Renderer::emitted`.
    halo: [Vec<f32>; 3],
    /// The near light on this row and the ones above and below, each with its number and in
    /// the place of that modulo 3, and carried on by a pixel past both ends.
    near: [(usize, Vec<f32>); 3],
    /// Fire light that the surfaces reflect.
    lit: Vec<f32>,
    /// Light of the embers below each column, and of the surfaces by their own heat.
    embers: [Vec<f32>; 3],
    glow: [Vec<f32>; 3],
    /// Where each color is in the tone table, and the dither.
    tones: [Vec<u32>; 3],
    dither: Vec<f32>,
}

impl Row {
    fn new(w: usize) -> Self {
        let row = || vec![0.0; w];
        let rows = || [row(), row(), row()];
        Self {
            cover: row(),
            far: row(),
            halo: rows(),
            near: [0; 3].map(|_| (usize::MAX, vec![0.0; w + 2])),
            lit: row(),
            embers: rows(),
            glow: rows(),
            tones: [0; 3].map(|_| vec![0; w]),
            dither: row(),
        }
    }
}

/// Puts a row of the wall behind one color of the flames, under their glow. Only the far
/// light reaches it.
fn light_wall(
    light: &mut [f32],
    halo: &[f32],
    cover: &[f32],
    far: &[f32],
    albedo: &[f32],
    tint: f32,
) {
    let w = light.len();
    let (halo, cover, far, albedo) = (&halo[..w], &cover[..w], &far[..w], &albedo[..w]);
    let share = WALL.far * FAR_LIGHT;
    for (x, light) in light.iter_mut().enumerate() {
        let clear = 1.0 - least(most(cover[x], 0.0), 1.0);
        let lit = share * most(far[x], 0.0);
        *light = *light + halo[x] + clear * (albedo[x] * (tint * lit));
    }
}

/// Puts a row of the hearth behind color `c` of the flames, by what `row` holds.
fn light_hearth(light: &mut [f32], row: &Row, s: &Surface<&[f32]>, c: usize, tint: f32) {
    let w = light.len();
    let (cover, lit) = (&row.cover[..w], &row.lit[..w]);
    let (embers, glow) = (&row.embers[c][..w], &row.glow[c][..w]);
    let (albedo, share) = (&s.albedo[c][..w], &s.ember_light[..w]);
    for (x, light) in light.iter_mut().enumerate() {
        let clear = 1.0 - least(most(cover[x], 0.0), 1.0);
        // Rounding can leave a face that looks straight up with a share just below 0.
        let ember = embers[x] * most(share[x], 0.0);
        *light += clear * (albedo[x] * (tint * lit[x] + ember) + glow[x]);
    }
}

/// The fire light that a row of surfaces reflects. `near` holds the near light on the row
/// above, on this one and on the one below, `pitch` the meters per pixel.
fn reflect(
    lit: &mut [f32],
    s: &Surface<&[f32]>,
    [above, here, below]: [&[f32]; 3],
    far: &[f32],
    [across, down]: [f32; 2],
) {
    let w = lit.len();
    let (above, here, below) = (&above[..w + 2], &here[..w + 2], &below[..w + 2]);
    let ([nx, ny, nz], far) = (s.normal.map(|n| &n[..w]), &far[..w]);
    let (share_near, share_far, front) = (&s.near[..w], &s.far[..w], &s.front[..w]);
    for (x, lit) in lit.iter_mut().enumerate() {
        // The near light's gradient, per meter, points to where it comes from.
        let gx = 0.5 * (here[x + 2] - here[x]) / across;
        let gy = 0.5 * (above[x + 1] - below[x + 1]) / down;
        let (i_near, i_far) = (most(here[x + 1], 0.0), most(far[x], 0.0));
        let span = most((gx * gx + gy * gy).sqrt(), i_near / LIGHT_SPAN) + 1e-9;
        let toward = most(nx[x] * gx + ny[x] * gy, 0.0) / span;
        let front = front[x] * nz[x];
        *lit = share_near[x] * NEAR_LIGHT.1 * i_near * most(front + toward, 0.0)
            + share_far[x] * FAR_LIGHT * i_far * (front.abs() + most(ny[x], 0.0));
    }
}

/// The larger and the smaller of two numbers. Unlike `f32::max` and `f32::min` they do
/// not look for a NaN, so on the baseline x86-64 target each is a single instruction.
fn most(a: f32, b: f32) -> f32 {
    if a > b { a } else { b }
}

fn least(a: f32, b: f32) -> f32 {
    if a < b { a } else { b }
}

/// Fields of the simulation on their way to the frame's pixels through the same filters,
/// a row of the frame at a time. It holds only the rows of cells that a row of the frame
/// is made of, already filtered to the frame's columns.
#[derive(Default)]
struct Strip<const N: usize> {
    /// Each row is in the place of its number modulo how many there are, which is the
    /// second.
    rows: Vec<[Vec<f32>; N]>,
    held: Vec<usize>,
    /// A row of cells and what it becomes, the values of each side by side.
    cells: Vec<[f32; N]>,
    wide: Vec<[f32; N]>,
}

impl<const N: usize> Strip<N> {
    /// Forgets the last frame, for one `w` wide of a simulation `nx` cells wide.
    fn start(&mut self, [_, down]: &[Filter; 2], nx: usize, w: usize) {
        let deep = down.reach();
        self.cells.resize(nx, [0.0; N]);
        self.wide.resize(w, [0.0; N]);
        self.held.clear();
        self.held.resize(deep, usize::MAX);
        self.rows
            .resize_with(deep, || std::array::from_fn(|_| Vec::new()));
        for row in self.rows.iter_mut().flatten() {
            row.resize(w, 0.0);
        }
    }

    /// Filters `fields` to row `o` of the frame, counted from the floor.
    fn fill(
        &mut self,
        [across, down]: &[Filter; 2],
        fields: [&[f32]; N],
        o: usize,
        out: [&mut [f32]; N],
    ) {
        let (nx, deep) = (self.cells.len(), self.held.len());
        for j in down.inputs(o) {
            if self.held[j % deep] == j {
                continue;
            }
            let rows = fields.map(|field| &field[j * nx..(j + 1) * nx]);
            for (i, cell) in self.cells.iter_mut().enumerate() {
                *cell = std::array::from_fn(|n| rows[n][i]);
            }
            across.across(&self.cells, &mut self.wide);
            for (n, row) in self.rows[j % deep].iter_mut().enumerate() {
                for (value, wide) in row.iter_mut().zip(&self.wide) {
                    *value = wide[n];
                }
            }
            self.held[j % deep] = j;
        }
        for (n, out) in out.into_iter().enumerate() {
            down.down(|j| &self.rows[j % deep][n], o, out);
        }
    }
}

/// How the samples of one grid become those of another, along one axis.
#[derive(Clone)]
enum Filter {
    Tent(Tent),
    Cubic(Cubic),
}

impl Filter {
    /// The input samples that output sample `o` is made of, from the first to the last.
    fn inputs(&self, o: usize) -> std::ops::RangeInclusive<usize> {
        match self {
            Filter::Tent(tent) => {
                let taps = tent.taps(o);
                taps[0].0..=taps[taps.len() - 1].0
            }
            Filter::Cubic(cubic) => cubic.0[o].0[0]..=cubic.0[o].0[3],
        }
    }

    /// The most input samples that an output sample is made of.
    fn reach(&self) -> usize {
        let outputs = match self {
            Filter::Tent(tent) => tent.spans.len(),
            Filter::Cubic(cubic) => cubic.0.len(),
        };
        let reach = |o| self.inputs(o).count();
        (0..outputs).map(reach).max().unwrap_or(0)
    }

    /// Filters a row of input samples into rows of output samples, one for each value.
    fn across<const N: usize>(&self, src: &[[f32; N]], out: &mut [[f32; N]]) {
        match self {
            Filter::Tent(tent) => tent.across(src, out),
            Filter::Cubic(cubic) => cubic.across(src, out),
        }
    }

    /// Fills `out`, output row `o`, from the input rows.
    fn down<'a>(&self, row: impl Fn(usize) -> &'a [f32], o: usize, out: &mut [f32]) {
        match self {
            Filter::Tent(tent) => tent.down(row, o, out),
            Filter::Cubic(cubic) => cubic.down(row, o, out),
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

    fn across<const N: usize>(&self, src: &[[f32; N]], out: &mut [[f32; N]]) {
        for (x, out) in out.iter_mut().enumerate() {
            // Enlarging, nearly every output lies between two inputs.
            *out = if let &[(i, a), (j, b)] = self.taps(x) {
                lanes(src[i], src[j], |s, t| a * s + b * t)
            } else {
                let taps = self.taps(x).iter();
                taps.fold([0.0; N], |sum, &(i, wt)| {
                    lanes(sum, src[i], |sum, s| sum + wt * s)
                })
            };
        }
    }

    fn down<'a>(&self, row: impl Fn(usize) -> &'a [f32], o: usize, out: &mut [f32]) {
        // Enlarging, nearly every row lies between two others.
        if let &[(a, wa), (b, wb)] = self.taps(o) {
            for ((o, a), b) in out.iter_mut().zip(row(a)).zip(row(b)) {
                *o = wa * a + wb * b;
            }
            return;
        }
        out.fill(0.0);
        for &(j, wt) in self.taps(o) {
            for (o, s) in out.iter_mut().zip(row(j)) {
                *o += wt * s;
            }
        }
    }
}

/// A Catmull-Rom cubic that enlarges, sharper than the tent: for each output sample, the
/// four nearest inputs and their weights. The output stays between the middle two, the
/// nearest, so it neither rings nor overshoots.
#[derive(Clone)]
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

    fn across<const N: usize>(&self, src: &[[f32; N]], out: &mut [[f32; N]]) {
        for (out, (i, wt)) in out.iter_mut().zip(&self.0) {
            let [a, b, c, d] = i.map(|i| src[i]);
            let v = lanes(a, b, |a, b| wt[0] * a + wt[1] * b);
            let v = lanes(v, c, |v, c| v + wt[2] * c);
            let v = lanes(v, d, |v, d| v + wt[3] * d);
            let v = lanes(v, lanes(b, c, least), most);
            *out = lanes(v, lanes(b, c, most), least);
        }
    }

    fn down<'a>(&self, row: impl Fn(usize) -> &'a [f32], o: usize, out: &mut [f32]) {
        let (i, wt) = &self.0[o];
        let [a, b, c, d] = i.map(row);
        let rows = a.iter().zip(b).zip(c).zip(d);
        for (out, (((a, b), c), d)) in out.iter_mut().zip(rows) {
            let v = wt[0] * a + wt[1] * b + wt[2] * c + wt[3] * d;
            *out = least(most(v, least(*b, *c)), most(*b, *c));
        }
    }
}

/// `f` of each pair of values.
fn lanes<const N: usize>(a: [f32; N], b: [f32; N], f: impl Fn(f32, f32) -> f32) -> [f32; N] {
    let mut out = [0.0; N];
    for n in 0..N {
        out[n] = f(a[n], b[n]);
    }
    out
}

/// Radius of the box that, applied three times, blurs like a Gaussian of `sigma` cells.
fn box_radius(sigma: f32) -> usize {
    (((4.0 * sigma * sigma + 1.0).sqrt() - 1.0) * 0.5).round() as usize
}

/// A Gaussian blur from three box blurs along each axis. Light beyond the edge is dark.
/// The blurs along the rows run down the columns of the field turned on its side, `turned`:
/// a running sum along a row waits on itself, and the sums of many rows run side by side.
fn gaussian(
    turned: &[f32],
    out: &mut [f32],
    a: &mut [f32],
    b: &mut [f32],
    s: &mut Vec<f32>,
    (w, h): (usize, usize),
    r: usize,
) {
    box_cols(turned, b, s, h, w, r);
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
    sum.resize(2 * w, 0.0);
    // Past the edges, a row of nothing enters and leaves the sums.
    let (sum, none) = sum.split_at_mut(w);
    for row in src.chunks_exact(w).take(r + 1) {
        for (s, v) in sum.iter_mut().zip(row) {
            *s += v;
        }
    }
    let row = |y: usize| src.get(y * w..(y + 1) * w).unwrap_or(none);
    for (y, dst) in dst.chunks_exact_mut(w).take(h).enumerate() {
        let (enter, leave) = (row(y + r + 1), y.checked_sub(r).map_or(&*none, row));
        let rows = dst.iter_mut().zip(sum.iter_mut()).zip(enter).zip(leave);
        for (((d, s), enter), leave) in rows {
            *d = *s * inv;
            *s = *s + enter - leave;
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
fn dither(x: i32, y: i32) -> f32 {
    // Adding 2^23 rounds a smaller number to the nearest whole one. The baseline x86-64
    // target has no instruction for `fract`, and a checked cast takes a pixel at a time.
    let fract = |v: f32| {
        let nearest = (v + 8_388_608.0) - 8_388_608.0;
        v - if nearest > v { nearest - 1.0 } else { nearest }
    };
    fract(52.982_918 * fract(0.067_110_56 * x as f32 + 0.005_837_15 * y as f32))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fire::Fire;
    use crate::frame::Glyphs;

    /// The dither is the noise it stands for, to the last bit, without its costly steps.
    #[test]
    fn the_dither_is_interleaved_gradient_noise() {
        for (x, y) in (0..400).flat_map(|n| [(n, 3 * n), (7 * n, n), (4000 - n, 5)]) {
            let f = 0.067_110_56 * x as f32 + 0.005_837_15 * y as f32;
            assert_eq!(dither(x, y), (52.982_918 * f.fract()).fract(), "{x},{y}");
        }
    }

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
        let hearth = Surfaces::from_pixels(w, &hearth);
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

    /// A log lies before the foot of a flame that rises over it. In pixels of any size the log
    /// hides the flame, its face stays dark and its upper edge catches the light. Only what
    /// comes back off the room lights the face. The same log behind the flame is lit there.
    #[test]
    fn a_log_before_the_flames_is_lit_along_its_edge() {
        for glyphs in Glyphs::ALL {
            let n = 32;
            let mut sim = Sim::new(n, n, crate::fire::VIEW_HEIGHT / n as f32, 0.8);
            for k in (0..n * n).filter(|k| (12..20).contains(&(k / n))) {
                sim.heat[k] = 1000.0;
                sim.soot[k] = 0.05;
            }
            let mut frame = Frame::new(0, 0);
            frame.resize(n, n / 2, glyphs);
            let (w, h) = (frame.width(), frame.height());
            // The log fills the rows from 8 to 14 cells up, and the flame goes on over it.
            let (top, bottom) = (h - 14 * h / n, h - 8 * h / n);
            let mut draw = |front: f32, far: f32| {
                let hearth: Vec<Surface> = (0..w * h)
                    .map(|p| {
                        let row = (p / w) as f32 + 0.5 - top as f32;
                        let up = 1.0 - 2.0 * row / (bottom - top) as f32;
                        if up.abs() >= 1.0 {
                            return Surface {
                                gas: 1.0,
                                ..Surface::default()
                            };
                        }
                        Surface {
                            albedo: [0.5; 3],
                            normal: [0.0, up, (1.0 - up * up).sqrt()],
                            near: 1.0,
                            far,
                            front,
                            gas: 0.0,
                            ..Surface::default()
                        }
                    })
                    .collect();
                let hearth = Surfaces::from_pixels(w, &hearth);
                let (embers, sparks) = (vec![0.0; w], Sparks::new(1));
                let fine = glyphs == Glyphs::Sextant;
                let mut renderer = Renderer::new();
                renderer.render(&sim, &hearth, &embers, &sparks, &mut frame, fine);
                let luma = |y: usize| {
                    let [r, g, b] = frame.row(y)[w / 2].map(f32::from);
                    0.2126 * r + 0.7152 * g + 0.0722 * b
                };
                [top - 2, top, (top + bottom) / 2].map(luma)
            };
            let [flame, edge, face] = draw(-0.5, 0.0);
            assert!(
                edge < 0.3 * flame && face < 0.05 * flame,
                "{glyphs:?}: an edge of {edge} and a face of {face} by {flame}"
            );
            assert!(edge > 2.0 * face + 5.0, "{glyphs:?}: {edge} by {face}");
            let [.., room] = draw(-0.5, 1.0);
            assert!(room > face + 2.0, "{glyphs:?}: {room} by {face}");
            // Behind the flames, but for their own light.
            let [.., lit] = draw(0.9, 0.0);
            assert!(
                lit > 2.0 * face + 5.0,
                "{glyphs:?}: {lit} behind, {face} before"
            );
        }
    }

    /// A real hearth, an even flame in all its air: on each row of the wood the flow
    /// takes for solid, the flames run up to the edge the hearth draws at full strength,
    /// and do not show over the wood. So the hearth's share of gas and the flow's solids
    /// agree.
    #[test]
    fn flames_meet_the_logs_of_the_hearth() {
        let mut edges = 0;
        for seed in 1..=6 {
            let mut fire = Fire::new(seed);
            let mut frame = Frame::new(0, 0);
            frame.resize(120, 40, Glyphs::Sextant);
            fire.render(&mut frame);
            let (w, h) = (frame.width(), frame.height());
            assert_eq!(fire.scene.shape(), (w, h, frame.aspect()));
            fire.scene.keep_the_fuel();
            let sim = &mut fire.sim;
            let (nx, ny, cell) = (sim.nx, sim.ny, sim.h);
            sim.set_solid(&fire.scene.ground((nx, ny, cell), 0.0).0);
            for k in 0..nx * ny {
                let air = sim.air[k] > 0.0;
                sim.heat[k] = if air { 1000.0 } else { 0.0 };
                sim.soot[k] = if air { 0.05 } else { 0.0 };
            }
            // Only the hearth's share of gas: the light of the wood itself would hide it.
            let hearth: Vec<Surface> = (fire.scene.surfaces().pixels())
                .map(|s| Surface {
                    gas: s.gas,
                    ..Surface::default()
                })
                .collect();
            let embers = vec![0.0; w];
            let sparks = Sparks::new(1);
            let (renderer, sim) = (&mut fire.renderer, &fire.sim);
            let surfaces = Surfaces::from_pixels(w, &hearth);
            renderer.render(sim, &surfaces, &embers, &sparks, &mut frame, true);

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
                                step(i, d)
                                    .is_some_and(|i| (j - 1..=j + 1).all(|j| solid(i, j) == wood))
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
                        let edge =
                            edge.unwrap_or_else(|| panic!("seed {seed}: no edge before {x},{y}"));
                        assert!(
                            edge > 0.95 * open,
                            "seed {seed}: the flame fades at the wood at {x},{y}: {edge} of {open}"
                        );
                        for a in (x..w).take_while(|&a| i_at(a) == i) {
                            let over = luma(x_at(a), y);
                            assert!(
                                over < 0.5 * open,
                                "seed {seed}: flame over the wood at {a},{y}: {over} of {open}"
                            );
                        }
                        edges += 1;
                    }
                }
            }
        }
        assert!(edges >= 48, "only {edges} edges of wood");
    }
}
