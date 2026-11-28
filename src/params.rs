/// What burns.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fuel {
    Wood,
    Gas,
}

/// The controls of the fire. Each one is a physical input to the simulation.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Params {
    /// How much fuel burns: 0 is glowing embers, 1 is a roaring fire.
    pub intensity: f32,
    /// How restless the air is: 0 is a still room, 1 is a gusty chimney.
    pub draft: f32,
    /// How many sparks fly: 0 is none, 1 is many.
    pub sparks: f32,
    pub fuel: Fuel,
}

impl Default for Params {
    fn default() -> Self {
        Self {
            intensity: 0.6,
            draft: 0.3,
            sparks: 0.3,
            fuel: Fuel::Wood,
        }
    }
}
