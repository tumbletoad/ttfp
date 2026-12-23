use std::io;
use std::mem::MaybeUninit;
use std::sync::Mutex;
use std::sync::atomic::{AtomicI32, Ordering};
use std::time::Instant;

use super::keys::{Key, Parser};
use super::{ENTER, LEAVE, Sent};

const INPUT: libc::c_int = libc::STDIN_FILENO;
const OUTPUT: libc::c_int = libc::STDOUT_FILENO;

/// The terminal settings from before `enter`. `Some` while the terminal is taken over.
static ORIGINAL: Mutex<Option<libc::termios>> = Mutex::new(None);
/// The last quit signal that arrived, or 0.
static SIGNAL: AtomicI32 = AtomicI32::new(0);

/// The terminal, taken over. Dropping it gives the terminal back.
pub struct Terminal {
    keys: Parser,
    sent: Option<Sent>,
}

impl Terminal {
    /// Switches to raw mode, the alternate screen and a hidden cursor.
    pub fn enter() -> io::Result<Terminal> {
        let original = unsafe {
            let mut t = MaybeUninit::<libc::termios>::uninit();
            check(libc::tcgetattr(INPUT, t.as_mut_ptr()))?;
            t.assume_init()
        };
        let mut raw = original;
        unsafe { libc::cfmakeraw(&mut raw) };
        check(unsafe { libc::tcsetattr(INPUT, libc::TCSANOW, &raw) })?;
        *saved() = Some(original);
        let terminal = Terminal {
            keys: Parser::default(),
            sent: None,
        };

        // No SA_RESTART: a signal must interrupt a blocked read or write so the loop can quit.
        let handler = on_signal as extern "C" fn(libc::c_int) as libc::sighandler_t;
        for signal in [libc::SIGINT, libc::SIGTERM, libc::SIGHUP] {
            unsafe {
                let mut action: libc::sigaction = std::mem::zeroed();
                action.sa_sigaction = handler;
                libc::sigemptyset(&mut action.sa_mask);
                check(libc::sigaction(signal, &action, std::ptr::null_mut()))?;
            }
        }
        write_all(ENTER)?;
        Ok(terminal)
    }

    /// The window size in cells: columns, rows.
    pub fn size(&self) -> io::Result<(usize, usize)> {
        let mut size: libc::winsize = unsafe { std::mem::zeroed() };
        check(unsafe { libc::ioctl(OUTPUT, libc::TIOCGWINSZ, &mut size) })?;
        Ok((size.ws_col.into(), size.ws_row.into()))
    }

    /// Waits until `deadline`, or less if a key or a signal arrives, and appends the keys
    /// read. No frame is under way here, so nothing is `held`.
    pub fn wait(&mut self, deadline: Instant, _held: bool, keys: &mut Vec<Key>) -> io::Result<()> {
        let deadline = self.keys.deadline().map_or(deadline, |d| d.min(deadline));
        let timeout = deadline.saturating_duration_since(Instant::now());
        let mut timeout = libc::timeval {
            tv_sec: timeout.as_secs() as _,
            tv_usec: timeout.subsec_micros() as _,
        };
        // select, not poll: poll does not support terminal devices on macOS.
        let ready = unsafe {
            let mut set = MaybeUninit::<libc::fd_set>::uninit();
            libc::FD_ZERO(set.as_mut_ptr());
            libc::FD_SET(INPUT, set.as_mut_ptr());
            let null = std::ptr::null_mut();
            libc::select(INPUT + 1, set.as_mut_ptr(), null, null, &mut timeout)
        };
        let mut buf = [0u8; 64];
        let n = match ready {
            0 => 0,
            n if n < 0 => return interrupted_is_ok(io::Error::last_os_error()),
            _ => match unsafe { libc::read(INPUT, buf.as_mut_ptr().cast(), buf.len()) } {
                0 => return Err(io::ErrorKind::UnexpectedEof.into()),
                n if n < 0 => return interrupted_is_ok(io::Error::last_os_error()),
                n => n as usize,
            },
        };
        self.keys.parse(&buf[..n], Instant::now(), keys);
        Ok(())
    }

    /// Writes all of `bytes`, or stops early when a quit signal has arrived, so a terminal
    /// that has stopped reading cannot hold up the exit. Returns how many were written.
    pub fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        write_until(bytes, || interrupted().is_some())
    }

    /// Writes a frame, as [`Self::write`] does. A signal has to interrupt the write, so it
    /// stays on the thread that takes the signals. Takes the buffer as Windows does, which
    /// keeps it.
    #[allow(clippy::ptr_arg)]
    pub fn send(&mut self, bytes: &mut Vec<u8>) -> io::Result<()> {
        let began = Instant::now();
        let bytes = self.write(bytes)?;
        let done = Instant::now();
        self.sent = Some(Sent { bytes, began, done });
        Ok(())
    }

    /// The frame last sent, once.
    pub fn sent(&mut self) -> io::Result<Option<Sent>> {
        Ok(self.sent.take())
    }

    /// The frame last sent, once: no write is ever under way.
    pub fn finish(&mut self) -> io::Result<Option<Sent>> {
        self.sent()
    }
}

impl Drop for Terminal {
    fn drop(&mut self) {
        restore();
    }
}

/// Gives the terminal back as it was before `enter`. Does nothing if it was not taken over
/// or was already given back, so the panic hook and `Drop` may both call it.
pub fn restore() {
    let Some(original) = saved().take() else {
        return;
    };
    // The input mode first: it cannot block, and the write can when the terminal is not reading.
    unsafe { libc::tcsetattr(INPUT, libc::TCSANOW, &original) };
    let _ = write_all(LEAVE);
}

/// The signal that asked the program to quit, if one did.
pub fn interrupted() -> Option<i32> {
    Some(SIGNAL.load(Ordering::Relaxed)).filter(|&s| s != 0)
}

/// Does nothing: a quit signal does not end the process here, so the program finishes
/// what it writes after the terminal is given back.
pub fn hold(_: bool) {}

extern "C" fn on_signal(signal: libc::c_int) {
    SIGNAL.store(signal, Ordering::Relaxed);
}

fn saved() -> std::sync::MutexGuard<'static, Option<libc::termios>> {
    ORIGINAL.lock().unwrap_or_else(|e| e.into_inner())
}

fn write_all(bytes: &[u8]) -> io::Result<()> {
    write_until(bytes, || false).map(drop)
}

/// Writes `bytes` until all are written or `stop` says to give up, and returns how many
/// were written.
fn write_until(bytes: &[u8], stop: impl Fn() -> bool) -> io::Result<usize> {
    let mut rest = bytes;
    while !rest.is_empty() && !stop() {
        let n = unsafe { libc::write(OUTPUT, rest.as_ptr().cast(), rest.len()) };
        if n < 0 {
            let error = io::Error::last_os_error();
            if error.kind() == io::ErrorKind::Interrupted {
                continue;
            }
            return Err(error);
        }
        rest = &rest[n as usize..];
    }
    Ok(bytes.len() - rest.len())
}

fn interrupted_is_ok(error: io::Error) -> io::Result<()> {
    match error.kind() {
        io::ErrorKind::Interrupted => Ok(()),
        _ => Err(error),
    }
}

fn check(result: libc::c_int) -> io::Result<()> {
    match result {
        -1 => Err(io::Error::last_os_error()),
        _ => Ok(()),
    }
}
