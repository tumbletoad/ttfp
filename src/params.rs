/// The controls of the fire. Each one is a physical input to the simulation.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Params {
    /// How much fuel burns: 0 is glowing embers, 1 is a roaring fire.
    pub intensity: f32,
    /// How wide the fire is: 0 is a compact fire of one or two logs in the middle, 1 is
    /// a bed of embers and logs across the full width, on past the sides.
    pub spread: f32,
    /// How restless the air is: 0 is a still room, 1 is a gusty chimney.
    pub draft: f32,
    /// How wide the throat is that the chimney draws the hot gas up through: 0 is a
    /// narrow flue over the middle, which pulls the flames together, 1 is a throat as
    /// wide as the hearth, which lets each source rise on its own.
    pub chimney: f32,
    /// How many sparks fly: 0 is none, 1 is many.
    pub sparks: f32,
    /// Gas the wood gives off, litres a second per meter of burning bed, at the ends of
    /// the spread and the intensity: `gas[spread][intensity]`. Between them the fire
    /// follows its intensity's curve and a curve that tapers off toward wide beds.
    pub gas: [[f32; 2]; 2],
}

/// The gas of `Params::default`.
pub const GAS: [[f32; 2]; 2] = [[2.5, 150.0], [0.9, 200.0]];

impl Default for Params {
    fn default() -> Self {
        Self {
            intensity: 0.6,
            spread: 1.0,
            draft: 0.3,
            chimney: 0.8,
            sparks: 0.4,
            gas: GAS,
        }
    }
}
