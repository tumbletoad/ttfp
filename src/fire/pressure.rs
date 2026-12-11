//! Pressure projection: removes the part of the flow that would compress the air,
//! by multigrid V-cycles on a cell-centered Poisson problem.
//!
//! Every face carries a weight, 1 where air passes and 0 at a wall. An open face at
//! the edge of the grid opens onto still air at ambient pressure. Obstacles close
//! more faces without changing the solver.
//!
//! The picture is a slice through a fire of some depth, open to the room in front and
//! behind. Where the pressure in the slice drops, air flows in from there, in
//! proportion to the drop. That screens the pressure: a difference fades over a
//! distance about the depth over pi, the slowest mode across the depth.

/// Weight of each Jacobi update. 4/5 damps the fine-scale error fastest in 2D.
#[cfg(feature = "profile")]
use crate::profile::{Stage, span};

const OMEGA: f32 = 0.8;
const PRE_SWEEPS: usize = 2;
const POST_SWEEPS: usize = 2;
const COARSE_SWEEPS: usize = 100;
/// V-cycles per step. The pressure changes little from one step to the next, so a
/// warm start needs few.
pub(crate) const CYCLES: usize = 2;

pub(crate) struct Pressure {
    levels: Vec<Level>,
}

/// One grid of the hierarchy. Arrays are padded by one ghost cell on every side, so
/// the stencil needs no branches. Ghosts hold 0 while smoothing: the pull of the
/// ambient pressure at an open edge is part of the diagonal.
struct Level {
    nx: usize,
    ny: usize,
    /// Air drawn in from in front and behind per unit of pressure drop, in the units
    /// of the face weights.
    leak: f32,
    west: Vec<f32>,
    east: Vec<f32>,
    south: Vec<f32>,
    north: Vec<f32>,
    diag: Vec<f32>,
    inv_diag: Vec<f32>,
    q: Vec<f32>,
    b: Vec<f32>,
    r: Vec<f32>,
    scratch: Vec<f32>,
    /// The stage this level's work is timed as, if any.
    #[cfg(feature = "profile")]
    stage: Option<Stage>,
}

impl Level {
    /// Times this level's work until the guard drops.
    #[cfg(feature = "profile")]
    fn timed(&self) -> Option<crate::profile::Span> {
        self.stage.map(span)
    }

    fn stride(&self) -> usize {
        self.nx + 2
    }

    fn at(&self, i: usize, j: usize) -> usize {
        (j + 1) * self.stride() + i + 1
    }

    fn empty(nx: usize, ny: usize, leak: f32) -> Self {
        let len = (nx + 2) * (ny + 2);
        let zeros = || vec![0.0; len];
        Self {
            nx,
            ny,
            leak,
            west: zeros(),
            east: zeros(),
            south: zeros(),
            north: zeros(),
            diag: zeros(),
            inv_diag: zeros(),
            q: zeros(),
            b: zeros(),
            r: zeros(),
            scratch: zeros(),
            #[cfg(feature = "profile")]
            stage: None,
        }
    }

    /// The ambient pressure sits on the outer faces, half a cell from the outer cells,
    /// at the same place on every level. That doubles the weight of an open outer face.
    fn finish(mut self) -> Self {
        for j in 0..self.ny {
            for i in 0..self.nx {
                let k = self.at(i, j);
                let mut diag = self.west[k] + self.east[k] + self.south[k] + self.north[k];
                diag += if i == 0 { self.west[k] } else { 0.0 };
                diag += if i == self.nx - 1 { self.east[k] } else { 0.0 };
                diag += if j == 0 { self.south[k] } else { 0.0 };
                diag += if j == self.ny - 1 { self.north[k] } else { 0.0 };
                if diag > 0.0 {
                    diag += self.leak;
                }
                self.diag[k] = diag;
                self.inv_diag[k] = if diag > 0.0 { 1.0 / diag } else { 0.0 };
            }
        }
        self
    }

    /// Half the cells per axis. A coarse face is open as much as the fine faces it
    /// covers, and a coarse cell draws in the air of the four fine cells it covers.
    fn coarsen(&self) -> Self {
        let mut c = Level::empty(self.nx.div_ceil(2), self.ny.div_ceil(2), 4.0 * self.leak);
        for jc in 0..c.ny {
            let (j0, j1) = (2 * jc, (2 * jc + 1).min(self.ny - 1));
            for ic in 0..c.nx {
                let (i0, i1) = (2 * ic, (2 * ic + 1).min(self.nx - 1));
                let k = c.at(ic, jc);
                c.west[k] = 0.5 * (self.west[self.at(i0, j0)] + self.west[self.at(i0, j1)]);
                c.east[k] = 0.5 * (self.east[self.at(i1, j0)] + self.east[self.at(i1, j1)]);
                c.south[k] = 0.5 * (self.south[self.at(i0, j0)] + self.south[self.at(i1, j0)]);
                c.north[k] = 0.5 * (self.north[self.at(i0, j1)] + self.north[self.at(i1, j1)]);
            }
        }
        c.finish()
    }

    /// Sets each ghost so the outer face sees ambient pressure where it is open and
    /// no gradient where it is a wall.
    fn fill_ghosts(&mut self) {
        let (nx, ny, s) = (self.nx, self.ny, self.stride());
        let mirror = |w: f32| 1.0 - 2.0 * w;
        for j in 0..ny {
            let (first, last) = (self.at(0, j), self.at(nx - 1, j));
            self.q[first - 1] = self.q[first] * mirror(self.west[first]);
            self.q[last + 1] = self.q[last] * mirror(self.east[last]);
        }
        for pi in 0..s {
            let i = pi.clamp(1, nx) - 1;
            let (bottom, top) = (self.at(i, 0), self.at(i, ny - 1));
            self.q[pi] = self.q[s + pi] * mirror(self.south[bottom]);
            self.q[(ny + 1) * s + pi] = self.q[ny * s + pi] * mirror(self.north[top]);
        }
    }

    fn clear_ghosts(&mut self) {
        let (nx, ny, s) = (self.nx, self.ny, self.stride());
        self.q[..s].fill(0.0);
        self.q[(ny + 1) * s..].fill(0.0);
        for j in 1..=ny {
            self.q[j * s] = 0.0;
            self.q[j * s + nx + 1] = 0.0;
        }
    }

    /// The span of the padded arrays from the first cell to the last. The ghosts at
    /// the sides of the rows in between have no faces and no right-hand side, so
    /// they stay 0 when a pass runs over them, and the rows run as one loop.
    fn cells(&self) -> std::ops::Range<usize> {
        let s = self.stride();
        s + 1..self.ny * s + self.nx + 1
    }

    fn smooth(&mut self, sweeps: usize) {
        let (s, span) = (self.stride(), self.cells());
        let (lo, hi) = (span.start, span.end);
        let (w, e) = (&self.west[span.clone()], &self.east[span.clone()]);
        let (so, n) = (&self.south[span.clone()], &self.north[span.clone()]);
        let (inv, b) = (&self.inv_diag[span.clone()], &self.b[span]);
        for _ in 0..sweeps {
            let q = &self.q;
            let (qc, qw, qe) = (&q[lo..hi], &q[lo - 1..hi - 1], &q[lo + 1..hi + 1]);
            let (qs, qn) = (&q[lo - s..hi - s], &q[lo + s..hi + s]);
            let out = &mut self.scratch[lo..hi];
            for i in 0..out.len() {
                let jacobi =
                    (w[i] * qw[i] + e[i] * qe[i] + so[i] * qs[i] + n[i] * qn[i] - b[i]) * inv[i];
                out[i] = qc[i] + OMEGA * (jacobi - qc[i]);
            }
            std::mem::swap(&mut self.q, &mut self.scratch);
        }
    }

    fn residual(&mut self) {
        let (s, span) = (self.stride(), self.cells());
        let (lo, hi) = (span.start, span.end);
        let (w, e) = (&self.west[span.clone()], &self.east[span.clone()]);
        let (so, n) = (&self.south[span.clone()], &self.north[span.clone()]);
        let (diag, b) = (&self.diag[span.clone()], &self.b[span]);
        let q = &self.q;
        let (qc, qw, qe) = (&q[lo..hi], &q[lo - 1..hi - 1], &q[lo + 1..hi + 1]);
        let (qs, qn) = (&q[lo - s..hi - s], &q[lo + s..hi + s]);
        let out = &mut self.r[lo..hi];
        for i in 0..out.len() {
            let lap = w[i] * qw[i] + e[i] * qe[i] + so[i] * qs[i] + n[i] * qn[i] - diag[i] * qc[i];
            out[i] = b[i] - lap;
        }
    }
}

fn vcycle(levels: &mut [Level]) {
    let (fine, rest) = levels.split_first_mut().expect("at least one level");
    #[cfg(feature = "profile")]
    let timer = fine.timed();
    let Some(coarse) = rest.first_mut() else {
        fine.smooth(COARSE_SWEEPS);
        return;
    };
    fine.smooth(PRE_SWEEPS);
    fine.residual();
    // The coarse operator spans cells twice as wide, so it is four times the fine
    // one: the coarse right-hand side is the sum of the fine residuals, not the mean.
    // A level has a coarser one only if its sides are even, so each coarse cell
    // covers four fine ones.
    let (fs, cs) = (fine.stride(), coarse.stride());
    for jc in 0..coarse.ny {
        let low = &fine.r[(2 * jc + 1) * fs + 1..][..fine.nx];
        let high = &fine.r[(2 * jc + 2) * fs + 1..][..fine.nx];
        let k = (jc + 1) * cs + 1;
        let b = &mut coarse.b[k..k + coarse.nx];
        for (ic, b) in b.iter_mut().enumerate() {
            let mut sum = 0.0;
            sum += low[2 * ic];
            sum += low[2 * ic + 1];
            sum += high[2 * ic];
            sum += high[2 * ic + 1];
            *b = sum;
        }
        coarse.q[k..k + coarse.nx].fill(0.0);
    }
    #[cfg(feature = "profile")]
    drop(timer);
    vcycle(rest);
    #[cfg(feature = "profile")]
    let _t = fine.timed();
    let coarse = &mut rest[0];
    coarse.fill_ghosts();
    // Each fine cell takes the error of the coarse cell it lies in and of the three
    // nearest beside it.
    for j in 0..fine.ny {
        let row = (j / 2 + 1) * cs;
        let beside = if j % 2 == 0 { row - cs } else { row + cs };
        let (near, far) = (&coarse.q[row..row + cs], &coarse.q[beside..beside + cs]);
        let out = &mut fine.q[(j + 1) * fs + 1..][..fine.nx];
        for (ic, pair) in out.chunks_exact_mut(2).enumerate() {
            let c = ic + 1;
            pair[0] += 0.5625 * near[c] + 0.1875 * (near[c - 1] + far[c]) + 0.0625 * far[c - 1];
            pair[1] += 0.5625 * near[c] + 0.1875 * (near[c + 1] + far[c]) + 0.0625 * far[c + 1];
        }
    }
    coarse.clear_ghosts();
    fine.smooth(POST_SWEEPS);
}

impl Pressure {
    /// `open_u` and `open_v` hold the weight of each vertical and horizontal face, in
    /// the layout of the velocity fields. Cells `h` meters wide lie in a slice
    /// through a fire `depth` meters deep.
    pub(crate) fn new(
        nx: usize,
        ny: usize,
        open_u: &[f32],
        open_v: &[f32],
        h: f32,
        depth: f32,
    ) -> Self {
        let leak = (std::f32::consts::PI * h / depth).powi(2);
        let mut fine = Level::empty(nx, ny, leak);
        for j in 0..ny {
            for i in 0..nx {
                let k = fine.at(i, j);
                fine.west[k] = open_u[j * (nx + 1) + i];
                fine.east[k] = open_u[j * (nx + 1) + i + 1];
                fine.south[k] = open_v[j * nx + i];
                fine.north[k] = open_v[(j + 1) * nx + i];
            }
        }
        let mut levels = vec![fine.finish()];
        while let Some(last) = levels
            .last()
            .filter(|l| l.nx % 2 == 0 && l.ny % 2 == 0 && l.nx > 2 && l.ny > 2)
        {
            let coarse = last.coarsen();
            levels.push(coarse);
        }
        Self { levels }
    }

    /// Makes the flow out of every cell match the volume its gas gains, in `cycles`
    /// V-cycles. `swell` is in volume per volume per second, `h` is the cell size in
    /// meters. The pressure of the last call is the first guess.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn project(
        &mut self,
        u: &mut [f32],
        v: &mut [f32],
        swell: &[f32],
        h: f32,
        open_u: &[f32],
        open_v: &[f32],
        cycles: usize,
    ) {
        let fine = &mut self.levels[0];
        #[cfg(feature = "profile")]
        let timer = fine.timed();
        let (nx, ny) = (fine.nx, fine.ny);
        let s = fine.stride();
        for j in 0..ny {
            let across = &u[j * (nx + 1)..(j + 1) * (nx + 1)];
            let (below, above) = (&v[j * nx..(j + 1) * nx], &v[(j + 1) * nx..(j + 2) * nx]);
            let swell = &swell[j * nx..(j + 1) * nx];
            let b = &mut fine.b[(j + 1) * s + 1..][..nx];
            for (i, b) in b.iter_mut().enumerate() {
                let outflow = across[i + 1] - across[i] + above[i] - below[i];
                *b = outflow - swell[i] * h;
            }
        }
        #[cfg(feature = "profile")]
        drop(timer);
        for _ in 0..cycles {
            vcycle(&mut self.levels);
        }
        let fine = &mut self.levels[0];
        #[cfg(feature = "profile")]
        let _t = fine.timed();
        fine.fill_ghosts();
        for j in 0..ny {
            let q = &fine.q[(j + 1) * s..(j + 2) * s];
            let row = j * (nx + 1);
            for i in 0..=nx {
                u[row + i] -= open_u[row + i] * (q[i + 1] - q[i]);
            }
        }
        for j in 0..=ny {
            let below = &fine.q[j * s + 1..j * s + 1 + nx];
            let above = &fine.q[(j + 1) * s + 1..(j + 1) * s + 1 + nx];
            let row = j * nx;
            for i in 0..nx {
                v[row + i] -= open_v[row + i] * (above[i] - below[i]);
            }
        }
        fine.clear_ghosts();
    }

    /// Air the last projection drew into each cell from in front and behind, volume per
    /// volume per second, where the pressure in the slice dropped. It is negative where
    /// the pressure rose and pushed gas out there. `h` is the cell size in meters.
    pub(crate) fn drawn_in(&self, h: f32, out: &mut [f32]) {
        let fine = &self.levels[0];
        for j in 0..fine.ny {
            for i in 0..fine.nx {
                let k = fine.at(i, j);
                let open = fine.diag[k] > 0.0;
                out[j * fine.nx + i] = if open {
                    -fine.leak * fine.q[k] / h
                } else {
                    0.0
                };
            }
        }
    }

    /// Times each level's work as `stages`, finest first, the last for it and every
    /// coarser. The finest also takes the flow's divergence and the pressure's gradient.
    #[cfg(feature = "profile")]
    pub(crate) fn time_levels(&mut self, stages: &[Stage]) {
        for (k, level) in self.levels.iter_mut().enumerate() {
            level.stage = Some(stages[k.min(stages.len() - 1)]);
        }
    }

    /// Whether the slice has a depth for air to come in through, in front and behind.
    pub(crate) fn screens(&self) -> bool {
        self.levels[0].leak > 0.0
    }

    /// Largest divergence the last projection left, m/s.
    #[cfg(test)]
    pub(crate) fn max_residual(&mut self) -> f32 {
        let fine = &mut self.levels[0];
        fine.residual();
        fine.r.iter().fold(0.0, |m: f32, r| m.max(r.abs()))
    }
}
