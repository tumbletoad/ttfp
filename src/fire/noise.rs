//! The fire's one random generator, and the smooth noise keyed from it.

/// SplitMix64. Every key and random draw of the fire comes from one of these.
pub(crate) struct Rng(u64);

impl Rng {
    pub(crate) fn new(seed: u64) -> Self {
        Self(seed)
    }

    pub(crate) fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        mix(self.0)
    }

    /// A number drawn evenly from `lo` to `hi`.
    pub(crate) fn uniform(&mut self, lo: f32, hi: f32) -> f32 {
        lo + (hi - lo) * (self.next_u64() >> 40) as f32 / 16_777_216.0
    }
}

fn mix(mut z: u64) -> u64 {
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

/// Smooth value noise in [-1, 1] with features about one unit apart.
#[derive(Clone, Copy)]
pub(crate) struct Noise(u64);

impl Noise {
    pub(crate) fn new(rng: &mut Rng) -> Self {
        Self(rng.next_u64())
    }

    /// A value in [-1, 1] for each point of the integer lattice, without smoothing.
    pub(crate) fn lattice(self, x: i64, y: i64) -> f32 {
        let h = mix(self.0 ^ mix(x as u64 ^ mix(y as u64)));
        (h >> 40) as f32 * (2.0 / 16_777_216.0) - 1.0
    }

    pub(crate) fn at(self, x: f64, y: f64) -> f32 {
        let (fx, fy) = (x.floor(), y.floor());
        let (ix, iy) = (fx as i64, fy as i64);
        let (sx, sy) = (fade((x - fx) as f32), fade((y - fy) as f32));
        let low = lerp(self.lattice(ix, iy), self.lattice(ix + 1, iy), sx);
        let high = lerp(self.lattice(ix, iy + 1), self.lattice(ix + 1, iy + 1), sx);
        lerp(low, high, sy)
    }

    /// The noise at `x0`, `x0 + dx`, `x0 + 2 dx`, ... along the line at `y`, into
    /// `out`. Each lattice point is hashed once, so a row costs far less than its
    /// points one by one. `dx` is positive.
    pub(crate) fn row(self, x0: f64, dx: f64, y: f64, out: &mut [f32]) {
        let fy = y.floor();
        let (iy, sy) = (fy as i64, fade((y - fy) as f32));
        let column = |ix: i64| lerp(self.lattice(ix, iy), self.lattice(ix, iy + 1), sy);
        let mut cell = i64::MIN;
        let (mut left, mut right) = (0.0, 0.0);
        for (n, value) in out.iter_mut().enumerate() {
            let x = x0 + dx * n as f64;
            let fx = x.floor();
            let ix = fx as i64;
            if ix != cell {
                left = if ix == cell + 1 { right } else { column(ix) };
                right = column(ix + 1);
                cell = ix;
            }
            *value = lerp(left, right, fade((x - fx) as f32));
        }
    }

    /// Octaves along one axis, each half the size and half the weight of the last,
    /// rescaled so the result spans about the same range as one octave.
    pub(crate) fn fbm(self, x: f64, octaves: u32) -> f32 {
        let (mut sum, mut weight, mut total, mut scale) = (0.0, 1.0, 0.0, 1.0);
        for octave in 0..octaves {
            sum += weight * self.at(x * scale, octave as f64 * 31.7);
            total += weight * weight;
            weight *= 0.5;
            scale *= 2.0;
        }
        sum / total.sqrt()
    }
}

fn fade(t: f32) -> f32 {
    t * t * t * (t * (t * 6.0 - 15.0) + 10.0)
}

fn lerp(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}
