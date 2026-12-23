//! How hot the glowing char and embers are. Each column of the bed, with the wood over
//! it, has a surface temperature. The flames that stand over the wood heat it, and so
//! does the air that reaches it: char burns faster where more air comes past, about as the
//! square root of the air's speed. Radiation and the air drawn past cool it. The surface
//! holds its heat for a second or so, so it brightens as a flame or a gust washes over
//! it and dims slowly after, column by column.

use super::scene::BED_TOP;
use super::sim::{DT, Sim};

/// Heat the char gains, kelvin, as the air that reaches it goes from its mean to twice
/// as fast, along the square root.
const AIRED: f32 = 150.0;
/// Heat the char gains, kelvin, where all the gas over it burns as hot as a flame, up to
/// this high over the bed, meters: about as high as the wood lies.
const LICKED: f32 = 60.0;
const OVER: f32 = 0.1;
/// Seconds the surface takes to come most of the way to the heat it is given, as it
/// warms, and as it cools.
const WARMING: f32 = 0.8;
const COOLING: f32 = 2.5;
/// A flame heats the wood within about this far along the bed, meters.
const REACH: f32 = 0.015;

pub(crate) struct Glow {
    /// Temperature of the glowing surfaces over the embers' mean in each column of the
    /// grid, kelvin, and the grid's width and cell size, meters.
    heat: Vec<f32>,
    grid: (usize, f32),
    /// How hot the gas over the wood is, 0 to 1, summed in each column, and the cells
    /// of air it was summed over.
    flame: Vec<f32>,
    cells: Vec<f32>,
}

impl Glow {
    pub(crate) fn new() -> Self {
        Self {
            heat: Vec::new(),
            grid: (0, 0.0),
            flame: Vec::new(),
            cells: Vec::new(),
        }
    }

    /// Takes one step of the surfaces under the gas of `sim`.
    pub(crate) fn step(&mut self, sim: &Sim) {
        let (nx, h) = (sim.nx, sim.h);
        if self.grid != (nx, h) {
            self.heat = (0..nx).map(|i| self.at(column_x(i, nx, h))).collect();
            self.grid = (nx, h);
        }
        self.flame.clear();
        self.flame.resize(nx, 0.0);
        self.cells.clear();
        self.cells.resize(nx, 0.0);
        // The cells right by the wood hold fresh gas, too rich to burn, so the flame
        // that heats the wood is the one that stands over it.
        let rows = (((BED_TOP + OVER) / h) as usize).min(sim.ny);
        let rows = sim
            .heat
            .chunks_exact(nx)
            .zip(sim.air.chunks_exact(nx))
            .take(rows);
        for (heat, air) in rows {
            let columns = self
                .flame
                .iter_mut()
                .zip(&mut self.cells)
                .zip(heat)
                .zip(air);
            for (((flame, cells), &heat), &air) in columns {
                *flame += air * Sim::flaming(heat);
                *cells += air;
            }
        }
        let r = (REACH / h).round() as usize;
        let near = |v: &[f32], i: usize| {
            v[i.saturating_sub(r)..(i + r + 1).min(nx)]
                .iter()
                .sum::<f32>()
        };
        for (i, heat) in self.heat.iter_mut().enumerate() {
            let cells = near(&self.cells, i);
            let flame = if cells > 0.0 {
                near(&self.flame, i) / cells
            } else {
                0.0
            };
            let aim = AIRED * (sim.inflow[i].sqrt() - 1.0) + LICKED * flame;
            let time = if aim > *heat { WARMING } else { COOLING };
            *heat += (aim - *heat) * (DT / time).min(1.0);
        }
    }

    /// Temperature of the glowing surfaces over the embers' mean `x` meters from the
    /// middle, kelvin.
    pub(crate) fn at(&self, x: f32) -> f32 {
        let (nx, h) = self.grid;
        if nx == 0 {
            return 0.0;
        }
        let at = (x / h + 0.5 * nx as f32 - 0.5).clamp(0.0, (nx - 1) as f32);
        let i = (at as usize).min(nx.saturating_sub(2));
        let f = at - i as f32;
        let next = self.heat[(i + 1).min(nx - 1)];
        self.heat[i] + f * (next - self.heat[i])
    }
}

/// The middle of column `i` of a grid `nx` columns of `h` meters wide, meters from its
/// middle.
fn column_x(i: usize, nx: usize, h: f32) -> f32 {
    (i as f32 + 0.5 - 0.5 * nx as f32) * h
}
