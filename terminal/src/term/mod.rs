//! The terminal: encodes a frame into bytes and presents it. No knowledge of fire.
//!
//! [`Terminal`] takes over the window and gives it back on drop. [`restore`] gives it back
//! from anywhere else, such as a panic hook. A quit signal or console close event does not
//! end the process: [`interrupted`] reports it, and the frame loop ends and restores.

use std::time::Instant;

mod detect;
mod encode;
mod fit;
mod keys;
#[cfg(unix)]
mod unix;
#[cfg(windows)]
mod windows;

pub use encode::{Encoder, Text};
pub use keys::Key;
#[cfg(unix)]
pub use unix::{Terminal, hold, interrupted, restore};
#[cfg(windows)]
pub use windows::{Terminal, hold, interrupted, restore};

/// A frame whose write has ended.
#[derive(Clone, Copy, Debug)]
pub struct Sent {
    /// How many of its bytes went out: all, unless the program was asked to end.
    pub bytes: usize,
    /// When it was handed over to be written, and when its write ended.
    pub began: Instant,
    pub done: Instant,
}

/// The glyphs for the terminal: sextants, unless it is known not to draw them itself.
pub fn glyphs() -> crate::frame::Glyphs {
    #[cfg(windows)]
    let (host, console) = (windows::host_terminal, windows::legacy_console());
    #[cfg(unix)]
    let (host, console) = (|| None, false);
    detect::glyphs(|name| std::env::var(name).ok(), host, console)
}

/// Asks the terminal for the size of its window in pixels. A terminal that knows the
/// query replies, and the reply comes in as [`Key::WindowPixels`].
pub const ASK_PIXELS: &[u8] = b"[14t";
/// Alternate screen, hidden cursor, and the mouse buttons and wheel reported in the SGR
/// encoding, so the wheel comes as itself and not as arrow keys. A terminal without the
/// SGR encoding sends the oldest one, and one that reports no mouse still has the keys.
const ENTER: &[u8] = b"\x1b[?1049h\x1b[?25l\x1b[?1006h\x1b[?1000h";
/// Undoes `ENTER`, and ends a synchronized update and resets colors in case a frame was
/// cut off. The mouse stops before its encoding goes back, so no event comes in the
/// oldest one.
const LEAVE: &[u8] = b"\x1b[?2026l\x1b[0m\x1b[?1000l\x1b[?1006l\x1b[?25h\x1b[?1049l";
