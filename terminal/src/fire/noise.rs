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

    /// Another noise, independent of this one, keyed from it by `n`.
    pub(crate) fn derived(self, n: u64) -> Self {
        Self(mix(self.0 ^ mix(n)))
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
        self.along(x0, dx, out, |ix| {
            lerp(self.lattice(ix, iy), self.lattice(ix, iy + 1), sy)
        });
    }

    /// As `row`, for noise that lives over the time `y`, with each column of the lattice on
    /// its own clock. In a `row` all of them reach their next value at the same time, so
    /// what follows the noise would pulse as one.
    pub(crate) fn lively_row(self, x0: f64, dx: f64, y: f64, out: &mut [f32]) {
        self.along(x0, dx, out, |ix| {
            let y = y + f64::from(self.lattice(ix, i64::MIN));
            let fy = y.floor();
            let (iy, sy) = (fy as i64, fade((y - fy) as f32));
            lerp(self.lattice(ix, iy), self.lattice(ix, iy + 1), sy)
        });
    }

    /// A row of noise from the value of each `column` of the lattice.
    fn along(self, x0: f64, dx: f64, out: &mut [f32], column: impl Fn(i64) -> f32) {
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

    /// Cellular noise: one point in each unit cell of the lattice, placed at random.
    /// The distances from `(x, y)` to the nearest point and to the next nearest, and
    /// a value in [-1, 1] that keys the nearest point. Where the two distances meet,
    /// the plane splits into irregular cells, like cracked char or pieces of coal.
    pub(crate) fn cells(self, x: f32, y: f32) -> (f32, f32, f32) {
        let (ix, iy) = (x.floor() as i64, y.floor() as i64);
        let (mut near, mut next, mut key) = (f32::MAX, f32::MAX, 0.0);
        for cy in iy - 1..=iy + 1 {
            for cx in ix - 1..=ix + 1 {
                let px = cx as f32 + 0.5 + 0.45 * self.lattice(cx, 2 * cy);
                let py = cy as f32 + 0.5 + 0.45 * self.lattice(cx, 2 * cy + 1);
                let d = ((x - px) * (x - px) + (y - py) * (y - py)).sqrt();
                if d < near {
                    (next, near, key) = (near, d, self.lattice(cx ^ 0x5bd1, cy));
                } else if d < next {
                    next = d;
                }
            }
        }
        (near, next, key)
    }

    /// The line cut into pieces of about one unit, at places keyed by `row`: the piece that
    /// holds `x`, and how far `x` lies past its start and before its end.
    pub(crate) fn pieces(self, x: f32, row: i64) -> (i64, f32, f32) {
        let cut = |n: i64| n as f32 + 0.35 * self.lattice(n, row);
        let n = x.floor() as i64;
        let (first, start) = if x < cut(n) {
            (n - 1, None)
        } else {
            (n, Some(cut(n)))
        };
        let end = cut(first + 1);
        if x < end {
            let start = start.unwrap_or_else(|| cut(first));
            (first, x - start, end - x)
        } else {
            (first + 1, x - end, cut(first + 2) - x)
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

#[cfg(test)]
mod tests {
    use super::*;

    /// Pieces fill the line from end to end, none much shorter or longer than one unit, and
    /// another row cuts it elsewhere.
    #[test]
    fn pieces_fill_the_line() {
        let noise = Noise::new(&mut Rng::new(7));
        let mut last = noise.pieces(-40.0, 3);
        let mut elsewhere = 0;
        for n in 1..=80_000 {
            let x = -40.0 + 0.001 * n as f32;
            let (piece, past, left) = noise.pieces(x, 3);
            assert!(past >= 0.0 && left > 0.0, "{x}: {past} and {left}");
            assert!(
                (0.29..1.71).contains(&(past + left)),
                "{x}: {past} + {left}"
            );
            if piece == last.0 {
                assert!((past - last.1 - 0.001).abs() < 1e-4, "{x}: {past}");
            } else {
                assert_eq!(piece, last.0 + 1, "{x}");
                assert!(past + last.2 < 0.0011, "{x}: {past} and {}", last.2);
            }
            elsewhere += usize::from((noise.pieces(x, 4).1 - past).abs() > 0.05);
            last = (piece, past, left);
        }
        assert!(elsewhere > 40_000, "{elsewhere}");
    }
}
