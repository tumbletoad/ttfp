//! Per-stage timers, built in with the cargo feature `profile` and compiled to nothing
//! without it. Each stage of the pipeline is named once, in the table below, with the
//! stage whose span encloses it, so a stage's children can be checked against it.
//!
//! A stage is timed with a guard: `let timer = span(Stage::Advect);` adds the time until
//! the guard drops to the stage's tally on this thread. Without the feature a guard is an
//! empty value with no drop, and a stage is a guard rather than a closure: a closure or
//! a drop, even an empty one, changes what the optimizer inlines, and the build without
//! the feature would no longer be the code that ships. `take` hands over the tallies since
//! the last call and starts them again, once a frame. The tallies are a fixed array, so
//! timing allocates nothing.

/// The stages: name, the label a report gives it, and the stage that encloses it (`-` for
/// one that only the frame encloses: the time between the ends of two frames' writes).
macro_rules! stages {
    ($($stage:ident $name:literal $parent:tt,)*) => {
        /// A stage of the pipeline, as the table in `profile.rs` lists them.
        #[derive(Clone, Copy, Debug, PartialEq, Eq)]
        pub enum Stage {
            $($stage,)*
        }

        /// Every stage in the order of the table: its label and its enclosing stage.
        pub const STAGES: &[(&str, Option<Stage>)] = &[$(($name, stages!(@parent $parent)),)*];

        /// How many stages there are.
        pub const COUNT: usize = STAGES.len();
    };
    (@parent -) => { None };
    (@parent $parent:ident) => { Some(Stage::$parent) };
}

stages! {
    // The loop around a frame, in `main.rs`.
    Wait "wait" -,
    Act "act" -,
    Pace "pace" -,
    Size "size" -,
    Burn "burn" -,
    Resize "burn.resize" Burn,
    LayOut "burn.lay_out" Burn,
    Steps "burn.steps" Burn,
    Heed "step.heed" Steps,
    Weather "step.weather" Steps,
    Fuel "step.fuel" Steps,
    Gusts "step.gusts" Steps,
    Sources "step.sources" Steps,
    Eddies "step.eddies" Steps,
    Sides "step.sides" Steps,
    SideBurn "side.burn" Sides,
    SideEasing "side.easing" SideBurn,
    SideAdvect "side.advect" SideBurn,
    SideDiffuse "side.diffuse" SideBurn,
    SideReact "side.react" SideBurn,
    SideLift "side.lift" SideBurn,
    SideConfine "side.confine" SideBurn,
    SideBlow "side.blow" SideBurn,
    SideDrag "side.drag" SideBurn,
    SideStir "side.stir" SideBurn,
    SideWalls "side.walls" SideBurn,
    SidePressure "side.pressure" SideBurn,
    SideLevel0 "side.pressure.0" SidePressure,
    SideLevel1 "side.pressure.1" SidePressure,
    SideLevel2 "side.pressure.2" SidePressure,
    SideLevel3 "side.pressure.3" SidePressure,
    SideLevel4 "side.pressure.4" SidePressure,
    SideLevel5 "side.pressure.5" SidePressure,
    SideNeck "side.neck" SideBurn,
    SideCold "side.cold" Sides,
    SidePuff "side.puff" Sides,
    Front "step.front" Steps,
    FrontEasing "front.easing" Front,
    FrontAdvect "front.advect" Front,
    FrontDiffuse "front.diffuse" Front,
    FrontReact "front.react" Front,
    FrontLift "front.lift" Front,
    FrontConfine "front.confine" Front,
    FrontBlow "front.blow" Front,
    FrontDrag "front.drag" Front,
    FrontStir "front.stir" Front,
    FrontWalls "front.walls" Front,
    FrontPressure "front.pressure" Front,
    FrontLevel0 "front.pressure.0" FrontPressure,
    FrontLevel1 "front.pressure.1" FrontPressure,
    FrontLevel2 "front.pressure.2" FrontPressure,
    FrontLevel3 "front.pressure.3" FrontPressure,
    FrontLevel4 "front.pressure.4" FrontPressure,
    FrontLevel5 "front.pressure.5" FrontPressure,
    FrontNeck "front.neck" Front,
    Glow "step.glow" Steps,
    Sparks "step.sparks" Steps,
    Tail "step.tail" Steps,
    Render "burn.render" Burn,
    RenderLayOut "render.lay_out" Render,
    Embers "render.embers" Render,
    Blend "render.blend" Render,
    Prepare "render.prepare" Render,
    Emit "render.emit" Render,
    AddGlow "render.glow" Render,
    GlowNear "glow.near" AddGlow,
    GlowFar0 "glow.far.0" AddGlow,
    GlowFar1 "glow.far.1" AddGlow,
    GlowFar2 "glow.far.2" AddGlow,
    GlowNarrow "glow.narrow" AddGlow,
    GlowWide "glow.wide" AddGlow,
    GlowMix "glow.mix" AddGlow,
    Rim "render.rim" Render,
    Resample "render.resample" Render,
    Light "render.light" Render,
    SparksDraw "render.sparks" Render,
    Expose "render.expose" Render,
    Meter "meter" -,
    Overlay "overlay" -,
    Encode "encode" -,
    Fit "encode.fit" Encode,
    Text "encode.text" Encode,
    Diff "encode.diff" Encode,
    HandOver "hand_over" -,
    // Beside the other stages where a thread of its own writes, as on Windows, and part
    // of handing over elsewhere.
    Write "write" -,
}

/// The solver's passes for the front view or for a side view.
pub(crate) struct Passes {
    pub easing: Stage,
    pub advect: Stage,
    pub diffuse: Stage,
    pub react: Stage,
    pub lift: Stage,
    pub confine: Stage,
    pub blow: Stage,
    pub drag: Stage,
    pub stir: Stage,
    pub walls: Stage,
    pub pressure: Stage,
    /// The pressure solver's levels, finest first. The last holds it and every coarser.
    #[cfg(feature = "profile")]
    pub levels: [Stage; 6],
    pub neck: Stage,
}

pub(crate) const FRONT: Passes = Passes {
    easing: Stage::FrontEasing,
    advect: Stage::FrontAdvect,
    diffuse: Stage::FrontDiffuse,
    react: Stage::FrontReact,
    lift: Stage::FrontLift,
    confine: Stage::FrontConfine,
    blow: Stage::FrontBlow,
    drag: Stage::FrontDrag,
    stir: Stage::FrontStir,
    walls: Stage::FrontWalls,
    pressure: Stage::FrontPressure,
    #[cfg(feature = "profile")]
    levels: [
        Stage::FrontLevel0,
        Stage::FrontLevel1,
        Stage::FrontLevel2,
        Stage::FrontLevel3,
        Stage::FrontLevel4,
        Stage::FrontLevel5,
    ],
    neck: Stage::FrontNeck,
};

#[cfg(feature = "profile")]
pub(crate) const SIDE: Passes = Passes {
    easing: Stage::SideEasing,
    advect: Stage::SideAdvect,
    diffuse: Stage::SideDiffuse,
    react: Stage::SideReact,
    lift: Stage::SideLift,
    confine: Stage::SideConfine,
    blow: Stage::SideBlow,
    drag: Stage::SideDrag,
    stir: Stage::SideStir,
    walls: Stage::SideWalls,
    pressure: Stage::SidePressure,
    #[cfg(feature = "profile")]
    levels: [
        Stage::SideLevel0,
        Stage::SideLevel1,
        Stage::SideLevel2,
        Stage::SideLevel3,
        Stage::SideLevel4,
        Stage::SideLevel5,
    ],
    neck: Stage::SideNeck,
};

/// What a stage took since the last `take`: nanoseconds and calls.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Tally {
    pub nanos: u64,
    pub calls: u64,
}

#[cfg(feature = "profile")]
pub use timing::take;
pub use timing::{Span, clear, span};

#[cfg(feature = "profile")]
mod timing {
    use std::cell::Cell;
    use std::time::Instant;

    use super::{COUNT, Stage, Tally};

    thread_local! {
        static TALLIES: [Cell<Tally>; COUNT] = const { [const { Cell::new(Tally { nanos: 0, calls: 0 }) }; COUNT] };
    }

    /// Times its stage until it drops.
    pub struct Span {
        stage: Stage,
        start: Instant,
    }

    #[inline(always)]
    pub fn span(stage: Stage) -> Span {
        Span {
            stage,
            start: Instant::now(),
        }
    }

    impl Drop for Span {
        #[inline(always)]
        fn drop(&mut self) {
            let nanos = self.start.elapsed().as_nanos() as u64;
            TALLIES.with(|t| {
                let cell = &t[self.stage as usize];
                let tally = cell.get();
                cell.set(Tally {
                    nanos: tally.nanos + nanos,
                    calls: tally.calls + 1,
                });
            });
        }
    }

    /// The tallies of this thread since the last call, by stage, and starts them again.
    pub fn take() -> [Tally; COUNT] {
        TALLIES.with(|t| std::array::from_fn(|i| t[i].take()))
    }

    /// Starts the tallies of this thread again.
    pub fn clear() {
        take();
    }
}

#[cfg(not(feature = "profile"))]
mod timing {
    use super::Stage;

    /// Times nothing: the build has no timers.
    pub struct Span;

    #[inline(always)]
    pub fn span(_: Stage) -> Span {
        Span
    }

    #[inline(always)]
    pub fn clear() {}
}

#[cfg(all(test, feature = "profile"))]
mod tests {
    use super::*;

    /// Every stage but the frame's own has its enclosing stage listed before it.
    #[test]
    fn each_stage_follows_its_enclosing_stage() {
        for (i, (name, parent)) in STAGES.iter().enumerate() {
            if let Some(parent) = parent {
                assert!((*parent as usize) < i, "{name}");
            }
        }
    }

    /// A span adds its time and one call to its stage, and `take` starts over.
    #[test]
    fn a_span_tallies_its_stage() {
        take();
        {
            let _t = span(Stage::Emit);
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
        let tallies = take();
        let emit = tallies[Stage::Emit as usize];
        assert_eq!(emit.calls, 1);
        assert!(emit.nanos >= 2_000_000, "{emit:?}");
        assert_eq!(take()[Stage::Emit as usize], Tally::default());
    }
}
