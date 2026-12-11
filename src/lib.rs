//! TTFP, a fireplace for your terminal.
//!
//! The program is a pipeline: `fire` simulates and renders into a [`frame::Frame`],
//! `term` encodes that frame into terminal bytes and presents it.

pub mod fire;
pub mod frame;
pub mod params;
pub mod profile;
pub mod term;
