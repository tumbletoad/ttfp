use std::io;
use std::ptr::null;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicI32, Ordering};
use std::time::Instant;

use windows_sys::Win32::Foundation::{
    CloseHandle, FALSE, HANDLE, INVALID_HANDLE_VALUE, TRUE, WAIT_FAILED,
};
use windows_sys::Win32::Storage::FileSystem::WriteFile;
use windows_sys::Win32::System::Console::{
    CONSOLE_SCREEN_BUFFER_INFO, ENABLE_EXTENDED_FLAGS, ENABLE_MOUSE_INPUT, ENABLE_PROCESSED_OUTPUT,
    ENABLE_VIRTUAL_TERMINAL_PROCESSING, GetConsoleMode, GetConsoleOutputCP,
    GetConsoleScreenBufferInfo, GetConsoleWindow, GetNumberOfConsoleInputEvents, GetStdHandle,
    INPUT_RECORD, KEY_EVENT, MOUSE_EVENT, MOUSE_WHEELED, ReadConsoleInputW, STD_INPUT_HANDLE,
    STD_OUTPUT_HANDLE, SetConsoleCtrlHandler, SetConsoleMode, SetConsoleOutputCP,
};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::Threading::{
    CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, CreateWaitableTimerExW, GetCurrentProcessId, INFINITE,
    OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
    SetWaitableTimer, Sleep, TIMER_ALL_ACCESS, WaitForMultipleObjects,
};
use windows_sys::Win32::UI::WindowsAndMessaging::GetClassNameW;
use windows_sys::core::BOOL;

use super::keys::{Key, Parser};
use super::{ENTER, LEAVE};

const UTF8: u32 = 65001;
const VK_LEFT: u16 = 0x25;
const VK_UP: u16 = 0x26;
const VK_RIGHT: u16 = 0x27;
const VK_DOWN: u16 = 0x28;
/// How far a mouse event says the wheel turned for one notch.
const WHEEL_DELTA: i32 = 120;

struct Saved {
    input_mode: u32,
    output_mode: u32,
    code_page: u32,
}

/// The console settings from before `enter`. `Some` while the console is taken over.
static ORIGINAL: Mutex<Option<Saved>> = Mutex::new(None);
/// Set by the console control handler. Holds 2, like SIGINT, so exit codes match Unix.
static SIGNAL: AtomicI32 = AtomicI32::new(0);
static RESTORED: AtomicBool = AtomicBool::new(false);
/// Whether the program still has to finish something after the console is given back.
static HELD: AtomicBool = AtomicBool::new(false);

/// The terminal, taken over. Dropping it gives the terminal back.
pub struct Terminal {
    input: HANDLE,
    output: HANDLE,
    /// Wakes the frame loop on time. Plain waits round up to the 15.6 ms system tick.
    timer: HANDLE,
    keys: Parser,
    wheel: Wheel,
}

impl Terminal {
    /// Switches to virtual terminal processing, UTF-8 output, raw input, the alternate
    /// screen and a hidden cursor.
    pub fn enter() -> io::Result<Terminal> {
        let (input, output) = unsafe {
            (
                GetStdHandle(STD_INPUT_HANDLE),
                GetStdHandle(STD_OUTPUT_HANDLE),
            )
        };
        let (mut input_mode, mut output_mode) = (0, 0);
        check(unsafe { GetConsoleMode(output, &mut output_mode) })?;
        check(unsafe { GetConsoleMode(input, &mut input_mode) })?;
        let code_page = unsafe { GetConsoleOutputCP() };
        let vt = output_mode | ENABLE_PROCESSED_OUTPUT | ENABLE_VIRTUAL_TERMINAL_PROCESSING;
        check(unsafe { SetConsoleMode(output, vt) })?;
        *saved() = Some(Saved {
            input_mode,
            output_mode,
            code_page,
        });
        let timer = unsafe {
            CreateWaitableTimerExW(
                null(),
                null(),
                CREATE_WAITABLE_TIMER_HIGH_RESOLUTION,
                TIMER_ALL_ACCESS,
            )
        };
        if timer.is_null() {
            let error = io::Error::last_os_error();
            restore();
            return Err(error);
        }
        let terminal = Terminal {
            input,
            output,
            timer,
            keys: Parser::default(),
            wheel: Wheel::default(),
        };

        // No line input, echo or Ctrl+C signal, so Ctrl+C arrives as a key. No quick edit,
        // so a click in the window does not freeze the output. Mouse input, so the wheel
        // comes as a mouse event: from the console's own window, and from a pseudo
        // console, which asks its terminal for the mouse when a program takes it.
        let mode = ENABLE_EXTENDED_FLAGS | ENABLE_MOUSE_INPUT;
        check(unsafe { SetConsoleMode(input, mode) })?;
        check(unsafe { SetConsoleOutputCP(UTF8) })?;
        check(unsafe { SetConsoleCtrlHandler(Some(on_control), TRUE) })?;
        write_all(output, ENTER)?;
        Ok(terminal)
    }

    /// The window size in cells: columns, rows.
    pub fn size(&self) -> io::Result<(usize, usize)> {
        let mut info: CONSOLE_SCREEN_BUFFER_INFO = unsafe { std::mem::zeroed() };
        check(unsafe { GetConsoleScreenBufferInfo(self.output, &mut info) })?;
        let window = info.srWindow;
        let columns = (window.Right - window.Left + 1).max(0) as usize;
        let rows = (window.Bottom - window.Top + 1).max(0) as usize;
        Ok((columns, rows))
    }

    /// Waits until `deadline`, or less if input arrives, and appends the keys and turns of
    /// the wheel read.
    pub fn wait(&mut self, deadline: Instant, keys: &mut Vec<Key>) -> io::Result<()> {
        let deadline = self.keys.deadline().map_or(deadline, |d| d.min(deadline));
        let remaining = deadline.saturating_duration_since(Instant::now());
        if !remaining.is_zero() {
            // Negative means relative, in units of 100 ns.
            let due = -((remaining.as_nanos() / 100).max(1) as i64);
            check(unsafe { SetWaitableTimer(self.timer, &due, 0, None, null(), FALSE) })?;
            let handles = [self.input, self.timer];
            if unsafe { WaitForMultipleObjects(2, handles.as_ptr(), FALSE, INFINITE) }
                == WAIT_FAILED
            {
                return Err(io::Error::last_os_error());
            }
        }
        let mut pending = 0;
        check(unsafe { GetNumberOfConsoleInputEvents(self.input, &mut pending) })?;
        let mut records = [INPUT_RECORD::default(); 32];
        let mut read = 0;
        if pending > 0 {
            check(unsafe {
                ReadConsoleInputW(
                    self.input,
                    records.as_mut_ptr(),
                    records.len() as u32,
                    &mut read,
                )
            })?;
        }
        // Characters go through the parser, because some consoles send arrows as escape
        // sequences. Others send them as key events with no character. A pseudo console
        // turns the terminal's mouse sequences into mouse events.
        let mut bytes = Vec::new();
        let now = Instant::now();
        for record in &records[..read as usize] {
            if u32::from(record.EventType) == MOUSE_EVENT {
                let event = unsafe { record.Event.MouseEvent };
                if event.dwEventFlags & MOUSE_WHEELED != 0 {
                    // The high word is the signed distance turned, away from the person.
                    let notches = self.wheel.turn((event.dwButtonState >> 16) as i16);
                    self.keys.parse(&bytes, now, keys);
                    bytes.clear();
                    let key = if notches > 0 {
                        Key::WheelUp
                    } else {
                        Key::WheelDown
                    };
                    keys.extend(std::iter::repeat_n(key, notches.unsigned_abs() as usize));
                }
                continue;
            }
            if u32::from(record.EventType) != KEY_EVENT {
                continue;
            }
            let event = unsafe { record.Event.KeyEvent };
            if event.bKeyDown == 0 {
                continue;
            }
            // A held key can arrive as one record that counts its repeats.
            let repeats = usize::from(event.wRepeatCount.max(1));
            let unit = unsafe { event.uChar.UnicodeChar };
            if let Some(c) = char::from_u32(unit.into()).filter(|&c| c != '\0') {
                bytes.extend_from_slice(c.to_string().repeat(repeats).as_bytes());
                continue;
            }
            let arrow = match event.wVirtualKeyCode {
                VK_UP => Key::Up,
                VK_DOWN => Key::Down,
                VK_LEFT => Key::Left,
                VK_RIGHT => Key::Right,
                _ => continue,
            };
            self.keys.parse(&bytes, now, keys);
            bytes.clear();
            keys.extend(std::iter::repeat_n(arrow, repeats));
        }
        self.keys.parse(&bytes, now, keys);
        Ok(())
    }

    /// Writes all of `bytes`, and returns how many: all of them.
    pub fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        write_all(self.output, bytes).map(|()| bytes.len())
    }
}

/// Counts the notches the wheel turns from the distances its mouse events report. A
/// fine wheel reports a notch in parts. A pseudo console reports each notch of its
/// terminal as one event of a little more than a notch.
#[derive(Default)]
struct Wheel {
    turned: i32,
}

impl Wheel {
    /// The notches, up or down, that a turn of `distance` completes. Once a notch is
    /// complete what is left over is dropped, so an event of a little more than a notch
    /// counts once, and a turn the other way starts afresh.
    fn turn(&mut self, distance: i16) -> i32 {
        let distance = i32::from(distance);
        if self.turned.signum() == -distance.signum() {
            self.turned = 0;
        }
        self.turned += distance;
        let notches = self.turned / WHEEL_DELTA;
        if notches != 0 {
            self.turned = 0;
        }
        notches
    }
}

impl Drop for Terminal {
    fn drop(&mut self) {
        restore();
        unsafe { CloseHandle(self.timer) };
    }
}

/// Gives the console back as it was before `enter`. Does nothing if it was not taken over
/// or was already given back, so the panic hook and `Drop` may both call it.
pub fn restore() {
    let Some(saved) = saved().take() else {
        return;
    };
    unsafe {
        let output = GetStdHandle(STD_OUTPUT_HANDLE);
        let _ = write_all(output, LEAVE);
        SetConsoleMode(output, saved.output_mode);
        SetConsoleMode(GetStdHandle(STD_INPUT_HANDLE), saved.input_mode);
        SetConsoleOutputCP(saved.code_page);
    }
    RESTORED.store(true, Ordering::SeqCst);
}

/// Holds a closed window's exit after the console is given back, while `held`, so that a
/// record still being written is not cut off. The exit waits as long as before at most.
pub fn hold(held: bool) {
    HELD.store(held, Ordering::SeqCst);
}

/// The signal that asked the program to quit, if one did.
pub fn interrupted() -> Option<i32> {
    Some(SIGNAL.load(Ordering::SeqCst)).filter(|&s| s != 0)
}

/// Runs on its own thread for Ctrl+Break, a closed window, logoff and shutdown. Windows
/// ends the process when this returns, so it gives the frame loop time to restore first.
unsafe extern "system" fn on_control(_event: u32) -> BOOL {
    SIGNAL.store(2, Ordering::SeqCst);
    for _ in 0..200 {
        if RESTORED.load(Ordering::SeqCst) && !HELD.load(Ordering::SeqCst) {
            break;
        }
        unsafe { Sleep(10) };
    }
    TRUE
}

/// The program file of the Windows Terminal this program runs in: the nearest process
/// above it named `WindowsTerminal.exe`, a few levels up at most. `None` where there is
/// none, or where it cannot be read.
pub fn host_terminal() -> Option<String> {
    // Each process: its id, its parent's, and whether it is a Windows Terminal.
    let mut processes = Vec::new();
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return None;
        }
        let mut entry = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut more = Process32FirstW(snapshot, &mut entry) != 0;
        while more {
            let name = &entry.szExeFile;
            let len = name.iter().position(|&c| c == 0).unwrap_or(name.len());
            let name = String::from_utf16_lossy(&name[..len]);
            let terminal = name.eq_ignore_ascii_case("WindowsTerminal.exe");
            processes.push((entry.th32ProcessID, entry.th32ParentProcessID, terminal));
            more = Process32NextW(snapshot, &mut entry) != 0;
        }
        CloseHandle(snapshot);
    }
    let mut id = unsafe { GetCurrentProcessId() };
    for _ in 0..8 {
        let &(_, parent, _) = processes.iter().find(|p| p.0 == id)?;
        let &(_, _, terminal) = processes.iter().find(|p| p.0 == parent)?;
        if terminal {
            return image_path(parent);
        }
        id = parent;
    }
    None
}

/// Whether this program runs in the legacy console: the console host's own window, not a
/// pseudo console that a terminal such as Windows Terminal draws. A pseudo console has a
/// window too, of another class.
pub fn legacy_console() -> bool {
    let mut class = [0u16; 32];
    let len = unsafe {
        let window = GetConsoleWindow();
        if window.is_null() {
            return false;
        }
        GetClassNameW(window, class.as_mut_ptr(), class.len() as i32)
    };
    let class = &class[..usize::try_from(len).unwrap_or(0)];
    String::from_utf16_lossy(class) == "ConsoleWindowClass"
}

/// The full path of the program file of process `id`.
fn image_path(id: u32) -> Option<String> {
    let mut path = [0u16; 1024];
    let mut len = path.len() as u32;
    let read = unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, id);
        if process.is_null() {
            return None;
        }
        let read =
            QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, path.as_mut_ptr(), &mut len);
        CloseHandle(process);
        read
    };
    (read != 0).then(|| String::from_utf16_lossy(&path[..len as usize]))
}

fn saved() -> std::sync::MutexGuard<'static, Option<Saved>> {
    ORIGINAL.lock().unwrap_or_else(|e| e.into_inner())
}

fn write_all(output: HANDLE, mut bytes: &[u8]) -> io::Result<()> {
    while !bytes.is_empty() {
        let mut written = 0;
        let len = bytes.len().min(u32::MAX as usize) as u32;
        check(unsafe {
            WriteFile(
                output,
                bytes.as_ptr(),
                len,
                &mut written,
                std::ptr::null_mut(),
            )
        })?;
        bytes = &bytes[written as usize..];
    }
    Ok(())
}

fn check(result: BOOL) -> io::Result<()> {
    match result {
        0 => Err(io::Error::last_os_error()),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Parts of a notch add up to one, a turn of two notches counts twice, and the 128 a
    /// pseudo console reports for each notch of its terminal counts once.
    #[test]
    fn the_wheel_counts_notches() {
        let count = |distances: &[i16]| {
            let mut wheel = Wheel::default();
            distances.iter().map(|&d| wheel.turn(d)).collect::<Vec<_>>()
        };
        assert_eq!(count(&[60, 60]), [0, 1]);
        assert_eq!(count(&[30, 30, 30, 30]), [0, 0, 0, 1]);
        assert_eq!(count(&[240]), [2]);
        assert_eq!(count(&[-240]), [-2]);
        assert_eq!(count(&[128; 16]), [1; 16]);
        assert_eq!(count(&[-128, -128]), [-1, -1]);
        assert_eq!(count(&[60, -128]), [0, -1], "a turn back starts afresh");
    }
}
