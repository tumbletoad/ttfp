//! The terminal: encodes a frame into bytes and presents it. No knowledge of fire.
//!
//! [`Terminal`] takes over the window and gives it back on drop. [`restore`] gives it back
//! from anywhere else, such as a panic hook. A quit signal or console close event does not
//! end the process: [`interrupted`] reports it, and the frame loop ends and restores.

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
pub use unix::{Terminal, interrupted, restore};
#[cfg(windows)]
pub use windows::{Terminal, interrupted, restore};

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
/// Alternate screen, hidden cursor.
const ENTER: &[u8] = b"\x1b[?1049h\x1b[?25l";
/// Undoes `ENTER`, and ends a synchronized update and resets colors in case a frame was cut off.
const LEAVE: &[u8] = b"\x1b[?2026l\x1b[0m\x1b[?25h\x1b[?1049l";
