//! TTFireplace for Terminal, a wood fire simulated on the CPU.
//!
//! The program is a pipeline: `fire` simulates and renders into a [`frame::Frame`],
//! `term` encodes that frame into terminal bytes and presents it.

// Without the profiler a span is an empty value with no drop, so the build has nothing
// of the timers left; its spans still end with `drop` where the timed build ends them.
#![cfg_attr(not(feature = "profile"), allow(clippy::drop_non_drop))]

pub mod fire;
pub mod frame;
pub mod params;
pub mod profile;
pub mod term;
