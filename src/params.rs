/// The controls of the fire. Each one is a physical input to the simulation.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Params {
    /// How much fuel burns: 0 is smouldering wood, 1 is a roaring fire. The wood gives
    /// off gas that grows slowly at the low end and steeply toward the top, see
    /// [`gas_per_meter`](crate::fire::gas_per_meter). People give it in percent, see
    /// [`Params::intensity_from`].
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
}

impl Params {
    /// The intensity in `text`, from 0 to 1, as people give it: a whole percent from 0 to
    /// 100, with or without `%`. A number of 1 or less with a decimal point is the
    /// intensity itself, as older versions took it: `1` is 1%, and `0.6` is 60% and `1.0`
    /// 100%.
    pub fn intensity_from(text: &str) -> Option<f32> {
        if text.contains('.') {
            let x: f32 = text.parse().ok()?;
            return (0.0..=1.0)
                .contains(&x)
                .then(|| (x * 100.0).round() / 100.0);
        }
        let n: u8 = text.strip_suffix('%').unwrap_or(text).parse().ok()?;
        (n <= 100).then(|| f32::from(n) / 100.0)
    }
}

impl Default for Params {
    fn default() -> Self {
        Self {
            intensity: 0.6,
            spread: 1.0,
            draft: 0.3,
            chimney: 0.8,
            sparks: 0.4,
        }
    }
}
