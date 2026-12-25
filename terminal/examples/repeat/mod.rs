//! How far the fire repeats itself: beads along the flames, a rhythm at a point, and the
//! picture coming back to itself seconds later. Each measure averages over the whole
//! run, so seeds and settings compare by their means.

use ttfp::fire::Fire;

/// Seconds per frame of the dump.
const FRAME: f32 = 1.0 / 30.0;
/// Beads: the light up columns this far apart, meters, sampled this finely over this
/// many samples from this far above the bed, every this many frames.
const BEAD_X: f32 = 0.005;
const BEAD_STEP: f32 = 0.0025;
const BEAD_SAMPLES: usize = 128;
const BEAD_FROM: f32 = 0.02;
const BEAD_EVERY: usize = 2;
/// A column shows flame where its mean light is at least this.
const LUMINOUS: f32 = 0.05;
/// Wavenumbers, in cycles over the samples, of the beads, about 1.2 to 3.2 cm, and of
/// the flames' coarser shapes, 4 to 16 cm.
const FINE: (usize, usize) = (10, 27);
const COARSE: (usize, usize) = (2, 8);
/// Points: a grid this far apart, meters, from `BEAD_FROM` up to this far above the bed.
const POINT: f32 = 0.02;
const POINTS_TOP: f32 = 0.3;
/// A point's rhythm: periodograms of this many frames, between these frequencies, Hz,
/// and the peak counts this many bins to either side.
const SEGMENT: usize = 256;
const RHYTHM: (f32, f32) = (1.0, 12.0);
const PEAK_BINS: usize = 2;
/// The fast swing at a point is what is left after its mean over this long, seconds,
/// and its memory is looked at over these lags, seconds.
const FAST: f32 = 1.0;
const MEMORY: (f32, f32) = (1.0, 10.0);
/// The picture is compared with itself this many seconds later.
pub const LAGS: [f32; 3] = [5.0, 10.0, 20.0];

pub struct Repeat {
    left: f32,
    from: f32,
    /// The light up each column when last sampled, and the power of its change since
    /// at each wavenumber, summed over the columns and samples that show flame. The
    /// change leaves out what stands still, such as the edge of a log.
    last: Vec<[f32; BEAD_SAMPLES]>,
    beads: Vec<f64>,
    /// The light at each point, frame after frame.
    grid: (usize, usize),
    points: Vec<f32>,
    frames: usize,
}

/// What `Repeat` measured, for averaging over runs.
pub struct Measures {
    /// Power of the moving light up the flames at the beads' wavelengths, for each unit
    /// at the flames' coarser shapes.
    pub fine: f32,
    /// Share of a point's fast swing within its strongest rhythm, and how far that
    /// swing still correlates with itself 1 to 10 s later, rms, where the run is long
    /// enough to tell and a point shows flame.
    pub rhythm: Option<f32>,
    pub memory: Option<f32>,
    /// How far the picture correlates with itself `LAGS` later, and its fast swing,
    /// where the run is long enough to tell.
    pub same: [Option<f32>; 3],
    pub swing_same: [Option<f32>; 3],
}

impl Repeat {
    /// Measures the fire within `reach` of the middle, over a bed whose top is `bed`.
    pub fn new(reach: f32, bed: f32) -> Self {
        let columns = ((2.0 * reach / BEAD_X) as usize).max(1);
        let across = ((2.0 * reach / POINT) as usize).max(1);
        let up = ((POINTS_TOP - BEAD_FROM) / POINT) as usize;
        Self {
            left: -reach,
            from: bed + BEAD_FROM,
            last: vec![[0.0; BEAD_SAMPLES]; columns],
            beads: vec![0.0; BEAD_SAMPLES / 2 + 1],
            grid: (across, up),
            points: Vec::new(),
            frames: 0,
        }
    }

    pub fn record(&mut self, fire: &Fire) {
        if self.frames % BEAD_EVERY == 0 {
            let (mut re, mut im) = ([0.0; BEAD_SAMPLES], [0.0; BEAD_SAMPLES]);
            for (i, last) in self.last.iter_mut().enumerate() {
                let x = self.left + (i as f32 + 0.5) * BEAD_X;
                let mut now = [0.0; BEAD_SAMPLES];
                for (n, l) in now.iter_mut().enumerate() {
                    *l = fire.gas(x, self.from + n as f32 * BEAD_STEP).light;
                }
                let before = std::mem::replace(last, now);
                if self.frames == 0 || mean(&now) < LUMINOUS {
                    continue;
                }
                for ((r, a), b) in re.iter_mut().zip(&now).zip(&before) {
                    *r = a - b;
                }
                detrend(&mut re);
                im.fill(0.0);
                fft(&mut re, &mut im);
                for (k, p) in self.beads.iter_mut().enumerate() {
                    *p += f64::from(re[k] * re[k] + im[k] * im[k]);
                }
            }
        }
        let (across, up) = self.grid;
        for j in 0..up {
            let y = self.from + (j as f32 + 0.5) * POINT;
            for i in 0..across {
                let x = self.left + (i as f32 + 0.5) * POINT;
                self.points.push(fire.gas(x, y).light);
            }
        }
        self.frames += 1;
    }

    pub fn measures(&self) -> Measures {
        let band = |(a, b): (usize, usize)| self.beads[a..=b].iter().sum::<f64>();
        let coarse = band(COARSE);
        let fine = if coarse > 0.0 {
            band(FINE) / coarse
        } else {
            0.0
        };
        let n = self.grid.0 * self.grid.1;
        let series: Vec<Vec<f32>> = (0..n)
            .map(|p| self.points.iter().skip(p).step_by(n).copied().collect())
            .collect();
        let swings: Vec<Vec<f32>> = series.iter().map(|s| fast(s)).collect();
        let lit: Vec<bool> = series.iter().map(|s| mean(s) >= 0.2 * LUMINOUS).collect();
        let (rhythm, memory) = rhythm_and_memory(&swings, &lit);
        Measures {
            fine: fine as f32,
            rhythm,
            memory,
            same: LAGS.map(|lag| self.same(&series, lag)),
            swing_same: LAGS.map(|lag| self.same(&swings, lag)),
        }
    }

    /// How far the picture of `series`, point by point, correlates with itself `lag`
    /// seconds later, on average over every half second. None when the run is too
    /// short for a pair of pictures that far apart.
    fn same(&self, series: &[Vec<f32>], lag: f32) -> Option<f32> {
        let lag = (lag / FRAME).round() as usize;
        let starts: Vec<usize> = (0..self.frames.saturating_sub(lag)).step_by(15).collect();
        if starts.is_empty() {
            return None;
        }
        let picture = |t: usize| -> Vec<f32> { series.iter().map(|s| s[t]).collect() };
        let sum: f32 = (starts.iter())
            .map(|&t| correlation(&picture(t), &picture(t + lag)))
            .sum();
        Some(sum / starts.len() as f32)
    }
}

/// The swing faster than `FAST`: each value less the mean around it.
fn fast(s: &[f32]) -> Vec<f32> {
    let half = (0.5 * FAST / FRAME).round() as usize;
    (0..s.len())
        .map(|n| s[n] - mean(&s[n.saturating_sub(half)..(n + half + 1).min(s.len())]))
        .collect()
}

/// The share of each lit point's fast swing in its strongest rhythm, and the rms memory
/// of that swing over `MEMORY`, both weighted by the point's swing.
fn rhythm_and_memory(swings: &[Vec<f32>], lit: &[bool]) -> (Option<f32>, Option<f32>) {
    let window: Vec<f32> = (0..SEGMENT)
        .map(|n| {
            (std::f32::consts::PI * n as f32 / SEGMENT as f32)
                .sin()
                .powi(2)
        })
        .collect();
    let bin = |f: f32| (f * FRAME * SEGMENT as f32).round() as usize;
    let (lo, hi) = (bin(RHYTHM.0), bin(RHYTHM.1));
    let lags = (MEMORY.0 / FRAME).round() as usize..=(MEMORY.1 / FRAME).round() as usize;
    let (mut peaks, mut bands, mut memories, mut weights) = (0.0, 0.0, 0.0, 0.0);
    for (swing, _) in swings.iter().zip(lit).filter(|&(_, &lit)| lit) {
        let var = swing.iter().map(|&x| f64::from(x * x)).sum::<f64>() / swing.len().max(1) as f64;
        if var <= 0.0 {
            continue;
        }
        if swing.len() >= SEGMENT {
            let mut power = vec![0.0f64; SEGMENT / 2 + 1];
            for start in (0..=swing.len() - SEGMENT).step_by(SEGMENT / 2) {
                let (mut re, mut im) = (vec![0.0; SEGMENT], vec![0.0; SEGMENT]);
                for (n, r) in re.iter_mut().enumerate() {
                    *r = swing[start + n] * window[n];
                }
                fft(&mut re, &mut im);
                for (k, p) in power.iter_mut().enumerate() {
                    *p += f64::from(re[k] * re[k] + im[k] * im[k]);
                }
            }
            let band: f64 = power[lo..=hi].iter().sum();
            if band > 0.0 {
                let top = (lo..=hi).max_by(|&a, &b| power[a].total_cmp(&power[b]));
                let top = top.unwrap_or(lo);
                let near = top.saturating_sub(PEAK_BINS).max(lo)..=(top + PEAK_BINS).min(hi);
                peaks += power[near].iter().sum::<f64>();
                bands += band;
            }
        }
        if swing.len() > *lags.end() {
            let squares: f64 = (lags.clone())
                .map(|lag| {
                    let pairs = swing.iter().zip(&swing[lag..]);
                    let c = pairs.map(|(&a, &b)| f64::from(a * b)).sum::<f64>();
                    (c / (swing.len() - lag) as f64 / var).powi(2)
                })
                .sum();
            memories += var * (squares / lags.clone().count() as f64).sqrt();
            weights += var;
        }
    }
    let share = |a: f64, b: f64| if b > 0.0 { Some((a / b) as f32) } else { None };
    (share(peaks, bands), share(memories, weights))
}

/// Takes away the mean and the slope, and tapers the ends.
fn detrend(x: &mut [f32]) {
    let n = x.len() as f32;
    let m = mean(x);
    let c = 0.5 * (n - 1.0);
    let spread: f32 = (0..x.len()).map(|i| (i as f32 - c).powi(2)).sum();
    let slope = (x.iter().enumerate())
        .map(|(i, v)| (i as f32 - c) * (v - m))
        .sum::<f32>()
        / spread;
    for (i, v) in x.iter_mut().enumerate() {
        let taper = (std::f32::consts::PI * i as f32 / n).sin().powi(2);
        *v = (*v - m - slope * (i as f32 - c)) * taper;
    }
}

/// An in-place radix-2 FFT. The length is a power of two.
fn fft(re: &mut [f32], im: &mut [f32]) {
    let n = re.len();
    let mut j = 0;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j |= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let mut len = 2;
    while len <= n {
        let angle = -std::f32::consts::TAU / len as f32;
        for start in (0..n).step_by(len) {
            for k in 0..len / 2 {
                let (s, c) = (angle * k as f32).sin_cos();
                let (a, b) = (start + k, start + k + len / 2);
                let (tr, ti) = (re[b] * c - im[b] * s, re[b] * s + im[b] * c);
                re[b] = re[a] - tr;
                im[b] = im[a] - ti;
                re[a] += tr;
                im[a] += ti;
            }
        }
        len <<= 1;
    }
}

fn mean(values: &[f32]) -> f32 {
    values.iter().sum::<f32>() / values.len().max(1) as f32
}

fn correlation(a: &[f32], b: &[f32]) -> f32 {
    let (ma, mb) = (mean(a), mean(b));
    let (mut ab, mut aa, mut bb) = (0.0, 0.0, 0.0);
    for (x, y) in a.iter().zip(b) {
        ab += (x - ma) * (y - mb);
        aa += (x - ma) * (x - ma);
        bb += (y - mb) * (y - mb);
    }
    if aa > 0.0 && bb > 0.0 {
        ab / (aa * bb).sqrt()
    } else {
        0.0
    }
}
