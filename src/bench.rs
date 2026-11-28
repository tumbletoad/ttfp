//! `--bench`: a fixed fire through the same stages as a normal run, timed, and a report
//! of what TTFP itself sees. A finished write means the terminal took the bytes, not
//! that it has drawn them.

use std::io;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use ttfp::fire::{Fire, OPENING};
use ttfp::frame::Frame;
use ttfp::params::Params;
use ttfp::term::{self, Encoder, Key, Terminal};

use crate::controls::{self, Action};

pub const NAMES: [&str; 3] = ["quick", "standard", "heavy"];

/// The seed of every benchmark fire.
const SEED: u64 = 1;
/// The frame rate cap of the paced run. The other run has none.
const CAP: u32 = 30;
/// Seconds of fire in every frame of both runs, so a frame costs the same solver work
/// at any frame rate: the fire of a run at 30 frames per second.
const FRAME_SECONDS: f32 = 1.0 / 30.0;
/// Frames sent and not measured before the measured ones. The first frame redraws
/// every cell.
const WARM_FRAMES: usize = 30;

/// A named benchmark: one fire, the same on every machine.
#[derive(Debug, PartialEq)]
pub struct Profile {
    pub name: &'static str,
    params: Params,
    /// Frames each run measures.
    frames: usize,
    /// The window of a headless run, in cells: columns, rows.
    cells: (usize, usize),
}

pub fn profile(name: &str) -> Option<Profile> {
    let fire = Params::default();
    let (name, params, frames, cells) = match name {
        "quick" => ("quick", fire, 150, (120, 40)),
        "standard" => ("standard", fire, 900, (320, 100)),
        "heavy" => {
            let heavy = Params {
                intensity: 1.0,
                sparks: 1.0,
                ..fire
            };
            ("heavy", heavy, 900, (430, 90))
        }
        _ => return None,
    };
    Some(Profile {
        name,
        params,
        frames,
        cells,
    })
}

#[derive(Debug, PartialEq)]
pub struct Options {
    pub profile: Profile,
    /// No terminal: every frame is encoded and none is sent.
    pub headless: bool,
    pub report: Option<PathBuf>,
}

/// Runs the profile at the cap and then uncapped, gives the terminal back, and returns
/// the report. `None` if a key or a signal stopped it first.
pub fn run(options: &Options) -> io::Result<Option<String>> {
    let terminal = match options.headless {
        true => None,
        false => Some(Terminal::enter()?),
    };
    let mut screen = Screen {
        terminal,
        cells: options.profile.cells,
        pixels: None,
    };
    if let Some(terminal) = &mut screen.terminal {
        terminal.write(term::ASK_PIXELS)?;
    }
    let mut runs = Vec::new();
    for cap in [Some(CAP), None] {
        match measure(&mut screen, &options.profile, cap)? {
            Some(run) => runs.push(run),
            None => return Ok(None),
        }
    }
    let pixels = screen.pixels;
    drop(screen);
    Ok(Some(report(options, pixels, &runs)))
}

/// Where the frames go: the terminal, or nowhere in a headless run.
struct Screen {
    terminal: Option<Terminal>,
    /// The window of a headless run.
    cells: (usize, usize),
    /// The window in pixels, once the terminal has said.
    pixels: Option<(usize, usize)>,
}

impl Screen {
    fn size(&self) -> io::Result<(usize, usize)> {
        match &self.terminal {
            Some(terminal) => terminal.size(),
            None => Ok(self.cells),
        }
    }

    /// Waits until `deadline` and reads the keys that come in meanwhile. False if a key
    /// or a signal asks to stop.
    fn wait(&mut self, deadline: Instant, keys: &mut Vec<Key>) -> io::Result<bool> {
        let Some(terminal) = &mut self.terminal else {
            std::thread::sleep(deadline.saturating_duration_since(Instant::now()));
            return Ok(true);
        };
        loop {
            terminal.wait(deadline, keys)?;
            for key in keys.drain(..) {
                match key {
                    Key::WindowPixels(width, height) => self.pixels = Some((width, height)),
                    key if controls::action(key) == Some(Action::Quit) => return Ok(false),
                    _ => {}
                }
            }
            if term::interrupted().is_some() {
                return Ok(false);
            }
            if Instant::now() >= deadline {
                return Ok(true);
            }
        }
    }

    fn write(&mut self, bytes: &[u8]) -> io::Result<()> {
        match &mut self.terminal {
            Some(terminal) => terminal.write(bytes),
            None => Ok(()),
        }
    }
}

/// One run of a profile, over its measured frames.
struct Run {
    cap: Option<u32>,
    frames: Vec<Sample>,
    cpu: Cpu,
    wall: Duration,
    cells: (usize, usize),
    grid: (usize, usize),
    resized: bool,
}

struct Sample {
    /// Fire step, render, encode, write.
    stages: [Duration; 4],
    /// When the write finished.
    sent: Instant,
    bytes: usize,
}

/// Burns a fresh fire through its opening, sends the warm-up frames, then measures the
/// profile's frames. The stages and the pacing are those of a normal run.
fn measure(screen: &mut Screen, profile: &Profile, cap: Option<u32>) -> io::Result<Option<Run>> {
    let params = &profile.params;
    let (columns, rows) = screen.size()?;
    let mut frame = Frame::new(columns, 2 * rows);
    let mut fire = Fire::new(SEED);
    fire.render(&mut frame);
    for _ in 0..(OPENING / FRAME_SECONDS).ceil() as usize {
        fire.step(FRAME_SECONDS, params);
    }
    let mut encoder = Encoder::new();
    let mut bytes = Vec::new();
    let mut keys = Vec::new();
    let period = cap.map_or(Duration::ZERO, |fps| Duration::from_secs(1) / fps);
    let mut frames = Vec::with_capacity(profile.frames);
    let mut resized = false;
    let mut began = (Instant::now(), Cpu::now());
    let mut next = Instant::now();

    for n in 0..WARM_FRAMES + profile.frames {
        if n == WARM_FRAMES {
            began = (Instant::now(), Cpu::now());
        }
        if !screen.wait(next, &mut keys)? {
            return Ok(None);
        }
        let start = Instant::now();
        fire.step(FRAME_SECONDS, params);
        let stepped = Instant::now();
        let (columns, rows) = screen.size()?;
        if (frame.width(), frame.height()) != (columns, 2 * rows) {
            frame.resize(columns, 2 * rows);
            resized |= n >= WARM_FRAMES;
        }
        fire.render(&mut frame);
        let rendered = Instant::now();
        bytes.clear();
        encoder.encode(&frame, None, &mut bytes);
        let encoded = Instant::now();
        screen.write(&bytes)?;
        let sent = Instant::now();
        if n >= WARM_FRAMES {
            frames.push(Sample {
                stages: [
                    stepped - start,
                    rendered - stepped,
                    encoded - rendered,
                    sent - encoded,
                ],
                sent,
                bytes: bytes.len(),
            });
        }
        next = (next + period).max(Instant::now());
    }
    Ok(Some(Run {
        cap,
        frames,
        cpu: Cpu::now().since(began.1),
        wall: began.0.elapsed(),
        cells: (frame.width(), frame.height() / 2),
        grid: fire.grid(),
        resized,
    }))
}

/// What a run comes to, in milliseconds where it is a time.
struct Stats {
    sent_per_second: f64,
    /// p50, p95, p99, max of the time from the step to the end of the write.
    frame: [f64; 4],
    /// Mean and p99 of how far the intervals between sends stray from the cap, or from
    /// their mean without one.
    jitter: [f64; 2],
    /// Slots of the cap that passed with no frame sent. None without a cap.
    dropped: Option<usize>,
    /// Mean and p99 of each stage.
    stages: [[f64; 2]; 4],
    bytes: [f64; 2],
    /// CPU time over wall time, as a share of one core.
    cpu: f64,
}

const STAGES: [&str; 4] = ["step", "render", "encode", "write"];

fn stats(run: &Run) -> Stats {
    let ms = |d: Duration| d.as_secs_f64() * 1e3;
    let intervals: Vec<f64> = run
        .frames
        .windows(2)
        .map(|w| ms(w[1].sent - w[0].sent))
        .collect();
    let mean = |v: &[f64]| v.iter().sum::<f64>() / v.len().max(1) as f64;
    let span: f64 = intervals.iter().sum();
    let target = match run.cap {
        Some(fps) => 1e3 / f64::from(fps),
        None => mean(&intervals),
    };
    let jitter = sorted(intervals.iter().map(|i| (i - target).abs()).collect());
    let frame = sorted(
        run.frames
            .iter()
            .map(|f| ms(f.stages.iter().sum()))
            .collect(),
    );
    let stages = std::array::from_fn(|i| {
        let times = sorted(run.frames.iter().map(|f| ms(f.stages[i])).collect());
        [mean(&times), percentile(&times, 0.99)]
    });
    let bytes = sorted(run.frames.iter().map(|f| f.bytes as f64).collect());
    Stats {
        sent_per_second: intervals.len() as f64 / span * 1e3,
        frame: [
            percentile(&frame, 0.5),
            percentile(&frame, 0.95),
            percentile(&frame, 0.99),
            percentile(&frame, 1.0),
        ],
        jitter: [mean(&jitter), percentile(&jitter, 0.99)],
        dropped: run
            .cap
            .map(|_| ((span / target).round() as usize).saturating_sub(intervals.len())),
        stages,
        bytes: [mean(&bytes), percentile(&bytes, 1.0)],
        cpu: run.cpu.total().as_secs_f64() / run.wall.as_secs_f64(),
    }
}

fn sorted(mut values: Vec<f64>) -> Vec<f64> {
    values.sort_by(f64::total_cmp);
    values
}

/// The nearest-rank percentile `p`, 0 to 1, of sorted values.
fn percentile(sorted: &[f64], p: f64) -> f64 {
    let rank = (p * sorted.len() as f64).ceil() as usize;
    sorted
        .get(rank.clamp(1, sorted.len().max(1)) - 1)
        .copied()
        .unwrap_or(f64::NAN)
}

/// The machine, the terminal and the build a report comes from.
struct Setup {
    version: String,
    os: String,
    processor: String,
    cores: usize,
    term_program: String,
    term_version: String,
    wt_session: bool,
    term: String,
}

impl Setup {
    fn now() -> Setup {
        let var = |name| std::env::var(name).unwrap_or_default();
        Setup {
            version: format!(
                "{} {}",
                env!("CARGO_PKG_VERSION"),
                option_env!("TTFP_COMMIT").unwrap_or("unknown")
            ),
            os: os(),
            processor: processor().unwrap_or_else(|| "unknown".into()),
            cores: std::thread::available_parallelism().map_or(0, |n| n.get()),
            term_program: var("TERM_PROGRAM"),
            term_version: var("TERM_PROGRAM_VERSION"),
            wt_session: std::env::var_os("WT_SESSION").is_some(),
            term: var("TERM"),
        }
    }
}

fn report(options: &Options, pixels: Option<(usize, usize)>, runs: &[Run]) -> String {
    let profile = &options.profile;
    let p = &profile.params;
    let setup = Setup::now();
    let stats: Vec<Stats> = runs.iter().map(stats).collect();
    let (columns, rows) = runs[0].cells;
    let (grid_x, grid_y) = runs[0].grid;
    let shown = |s: &str| if s.is_empty() { "-" } else { s }.to_string();
    let window = match (options.headless, pixels) {
        (true, _) => "headless".to_string(),
        (false, Some((w, h))) => format!("{w}x{h} px"),
        (false, None) => "pixels unknown".to_string(),
    };
    let mut lines = vec![
        format!("ttfp benchmark, profile {}", profile.name),
        format!(
            "fire      seed {SEED}, intensity {}, spread {}, draft {}, chimney {}, sparks {}",
            p.intensity, p.spread, p.draft, p.chimney, p.sparks
        ),
        format!(
            "          {} frames a run, 1/30 s of fire each, after the {OPENING} s opening and {WARM_FRAMES} unmeasured frames",
            profile.frames
        ),
        format!("ttfp      {}", setup.version),
        format!(
            "machine   {}, {}, {} logical cores",
            setup.os, setup.processor, setup.cores
        ),
        format!(
            "terminal  TERM_PROGRAM {}, WT_SESSION {}, TERM {}",
            shown(format!("{} {}", setup.term_program, setup.term_version).trim()),
            if setup.wt_session { "set" } else { "-" },
            shown(&setup.term)
        ),
        format!(
            "window    {columns}x{rows} cells, {window}, frame {columns}x{} px, simulation grid {grid_x}x{grid_y}",
            2 * rows
        ),
    ];
    if runs.iter().any(|r| r.resized || r.cells != runs[0].cells) {
        lines.push("warning   the window changed size during the benchmark".into());
    }

    let two = |[a, b]: [f64; 2]| format!("{a:.2} / {b:.2}");
    let mut table: Vec<(String, Vec<String>)> = Vec::new();
    let mut row = |label: String, value: &dyn Fn(&Stats) -> String| {
        table.push((label, stats.iter().map(value).collect()));
    };
    row("frames sent per second".into(), &|s| {
        format!("{:.1}", s.sent_per_second)
    });
    for (i, name) in ["p50", "p95", "p99", "max"].into_iter().enumerate() {
        row(format!("frame time, ms, {name}"), &|s| {
            format!("{:.2}", s.frame[i])
        });
    }
    row("send jitter, ms, mean / p99".into(), &|s| two(s.jitter));
    row("dropped frames".into(), &|s| {
        s.dropped.map_or("-".into(), |d| d.to_string())
    });
    for (i, name) in STAGES.into_iter().enumerate() {
        row(format!("{name}, ms, mean / p99"), &|s| two(s.stages[i]));
    }
    row("bytes per frame, mean / max".into(), &|s| {
        format!("{:.0} / {:.0}", s.bytes[0], s.bytes[1])
    });
    row("CPU, % of one core".into(), &|s| {
        format!("{:.1}", 100.0 * s.cpu)
    });
    let header: String = runs.iter().map(|r| format!("{:>18}", name(r))).collect();
    lines.push(String::new());
    lines.push(format!("{:<28}{header}", ""));
    for (label, values) in table {
        let values: String = values.iter().map(|v| format!("{v:>18}")).collect();
        lines.push(format!("{label:<28}{values}"));
    }
    lines.extend(
        [
            "",
            "Frame time runs from the start of the fire step to the end of the write. A send is a",
            "finished write: the terminal took the bytes, which says nothing of when it drew them.",
            "Jitter is how far the intervals between sends stray from the cap, or uncapped from",
            "their mean. CPU is ttfp's own user and system time over wall time.",
            "",
        ]
        .map(String::from),
    );
    for (run, s) in runs.iter().zip(&stats) {
        lines.push(json(options, &setup, pixels, run, s));
    }
    lines.join("\n") + "\n"
}

fn name(run: &Run) -> String {
    match run.cap {
        Some(fps) => format!("cap{fps}"),
        None => "uncapped".into(),
    }
}

/// One run as one line of JSON, with all it takes to compare it with another.
fn json(
    options: &Options,
    setup: &Setup,
    pixels: Option<(usize, usize)>,
    run: &Run,
    s: &Stats,
) -> String {
    let text = |v: &str| {
        let mut out = String::from("\"");
        for c in v.chars() {
            match c {
                '"' | '\\' => out.extend(['\\', c]),
                c if c.is_control() => out += &format!("\\u{:04x}", c as u32),
                c => out.push(c),
            }
        }
        out + "\""
    };
    let number = |v: f64| match v.is_finite() {
        true => format!("{v:.3}"),
        false => "null".into(),
    };
    let pixel = |axis: fn((usize, usize)) -> usize| {
        pixels
            .filter(|_| !options.headless)
            .map_or("null".into(), |p| axis(p).to_string())
    };
    let p = &options.profile.params;
    let mut body = Vec::new();
    let mut field = |key: &str, value: String| body.push(format!("\"{key}\":{value}"));
    field("profile", text(options.profile.name));
    field("run", text(&name(run)));
    field("version", text(&setup.version));
    field("os", text(&setup.os));
    field("processor", text(&setup.processor));
    field("cores", setup.cores.to_string());
    field("term_program", text(&setup.term_program));
    field("term_program_version", text(&setup.term_version));
    field("wt_session", setup.wt_session.to_string());
    field("term", text(&setup.term));
    field("headless", options.headless.to_string());
    field("columns", run.cells.0.to_string());
    field("rows", run.cells.1.to_string());
    field("pixels_x", pixel(|p| p.0));
    field("pixels_y", pixel(|p| p.1));
    field("grid_x", run.grid.0.to_string());
    field("grid_y", run.grid.1.to_string());
    field("resized", run.resized.to_string());
    field("seed", SEED.to_string());
    field("intensity", number(p.intensity.into()));
    field("spread", number(p.spread.into()));
    field("draft", number(p.draft.into()));
    field("chimney", number(p.chimney.into()));
    field("sparks", number(p.sparks.into()));
    field("frames", run.frames.len().to_string());
    field("sent_per_second", number(s.sent_per_second));
    for (name, value) in ["p50", "p95", "p99", "max"].iter().zip(s.frame) {
        field(&format!("frame_ms_{name}"), number(value));
    }
    field("jitter_ms_mean", number(s.jitter[0]));
    field("jitter_ms_p99", number(s.jitter[1]));
    let dropped = s.dropped.map_or("null".into(), |d| d.to_string());
    field("dropped", dropped);
    for (name, [mean, p99]) in STAGES.iter().zip(s.stages) {
        field(&format!("{name}_ms_mean"), number(mean));
        field(&format!("{name}_ms_p99"), number(p99));
    }
    field("bytes_mean", number(s.bytes[0]));
    field("bytes_max", number(s.bytes[1]));
    field("cpu_user_s", number(run.cpu.user.as_secs_f64()));
    field("cpu_system_s", number(run.cpu.system.as_secs_f64()));
    field("wall_s", number(run.wall.as_secs_f64()));
    field("cpu_share", number(s.cpu));
    format!("{{{}}}", body.join(","))
}

/// The program's own processor time.
#[derive(Clone, Copy)]
struct Cpu {
    user: Duration,
    system: Duration,
}

impl Cpu {
    fn since(self, earlier: Cpu) -> Cpu {
        Cpu {
            user: self.user.saturating_sub(earlier.user),
            system: self.system.saturating_sub(earlier.system),
        }
    }

    fn total(self) -> Duration {
        self.user + self.system
    }

    #[cfg(windows)]
    fn now() -> Cpu {
        use windows_sys::Win32::Foundation::FILETIME;
        use windows_sys::Win32::System::Threading::{GetCurrentProcess, GetProcessTimes};
        let zero = FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        };
        let [mut created, mut exited, mut system, mut user] = [zero; 4];
        unsafe {
            GetProcessTimes(
                GetCurrentProcess(),
                &mut created,
                &mut exited,
                &mut system,
                &mut user,
            )
        };
        // In units of 100 ns.
        let time = |t: FILETIME| {
            let ticks = (u64::from(t.dwHighDateTime) << 32) | u64::from(t.dwLowDateTime);
            Duration::from_nanos(100 * ticks)
        };
        Cpu {
            user: time(user),
            system: time(system),
        }
    }

    #[cfg(unix)]
    fn now() -> Cpu {
        let mut usage: libc::rusage = unsafe { std::mem::zeroed() };
        unsafe { libc::getrusage(libc::RUSAGE_SELF, &mut usage) };
        let time = |t: libc::timeval| Duration::new(t.tv_sec as u64, t.tv_usec as u32 * 1000);
        Cpu {
            user: time(usage.ru_utime),
            system: time(usage.ru_stime),
        }
    }
}

#[cfg(unix)]
fn os() -> String {
    let mut name: libc::utsname = unsafe { std::mem::zeroed() };
    if unsafe { libc::uname(&mut name) } != 0 {
        return std::env::consts::OS.into();
    }
    let text = |field: &[libc::c_char]| {
        let bytes: Vec<u8> = field
            .iter()
            .take_while(|&&c| c != 0)
            .map(|&c| c as u8)
            .collect();
        String::from_utf8_lossy(&bytes).into_owned()
    };
    let arch = std::env::consts::ARCH;
    format!("{} {} {arch}", text(&name.sysname), text(&name.release))
}

#[cfg(not(unix))]
fn os() -> String {
    format!("{} {}", std::env::consts::OS, std::env::consts::ARCH)
}

/// The processor's brand string, from the processor itself.
#[cfg(target_arch = "x86_64")]
fn processor() -> Option<String> {
    use std::arch::x86_64::__cpuid;
    let mut bytes = Vec::new();
    // `__cpuid` is unsafe in older Rust and safe in newer.
    #[allow(unused_unsafe)]
    unsafe {
        if __cpuid(0x8000_0000).eax < 0x8000_0004 {
            return None;
        }
        for leaf in 0x8000_0002..=0x8000_0004 {
            let r = __cpuid(leaf);
            for word in [r.eax, r.ebx, r.ecx, r.edx] {
                bytes.extend(word.to_le_bytes());
            }
        }
    }
    let brand = String::from_utf8_lossy(&bytes);
    Some(brand.trim_matches(|c| c == '\0' || c == ' ').to_string())
}

#[cfg(all(target_vendor = "apple", target_arch = "aarch64"))]
fn processor() -> Option<String> {
    let mut buffer = [0u8; 128];
    let mut len = buffer.len();
    let name = c"machdep.cpu.brand_string";
    let result = unsafe {
        libc::sysctlbyname(
            name.as_ptr(),
            buffer.as_mut_ptr().cast(),
            &mut len,
            std::ptr::null_mut(),
            0,
        )
    };
    let brand = std::ffi::CStr::from_bytes_until_nul(&buffer).ok()?;
    (result == 0).then(|| brand.to_string_lossy().into_owned())
}

#[cfg(not(any(
    target_arch = "x86_64",
    all(target_vendor = "apple", target_arch = "aarch64")
)))]
fn processor() -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Frames that each come a little late add up to the slots of the cap they miss.
    #[test]
    fn late_frames_are_dropped_frames() {
        let start = Instant::now();
        let at = |ms: u64| Sample {
            stages: [Duration::ZERO; 4],
            sent: start + Duration::from_millis(ms),
            bytes: 0,
        };
        let run = |frames: Vec<Sample>| Run {
            cap: Some(30),
            frames,
            cpu: Cpu {
                user: Duration::ZERO,
                system: Duration::ZERO,
            },
            wall: Duration::from_secs(1),
            cells: (1, 1),
            grid: (1, 1),
            resized: false,
        };
        let steady = stats(&run((0..31).map(|n| at(n * 100 / 3)).collect()));
        assert_eq!(steady.dropped, Some(0));
        let slow = stats(&run((0..31).map(|n| at(n * 40)).collect()));
        assert_eq!(slow.dropped, Some(6), "30 frames over 1.2 s at a cap of 30");
        let gap = stats(&run((0..31)
            .map(|n| at(n * 100 / 3 + 100 * (n / 20)))
            .collect()));
        assert_eq!(gap.dropped, Some(3), "one gap of 0.1 s");
    }

    #[test]
    fn every_profile_has_its_name() {
        for name in NAMES {
            assert_eq!(profile(name).map(|p| p.name), Some(name));
        }
        assert_eq!(profile("fast"), None);
    }

    /// A headless benchmark measures every frame of both runs and gives each run one
    /// line of JSON, and the run at the cap sends at about the cap.
    #[test]
    fn headless_run_reports_both_runs() {
        let options = Options {
            profile: Profile {
                frames: 20,
                cells: (40, 12),
                ..profile("quick").unwrap()
            },
            headless: true,
            report: None,
        };
        let report = run(&options).unwrap().unwrap();
        let lines: Vec<&str> = report.lines().filter(|l| l.starts_with('{')).collect();
        assert_eq!(lines.len(), 2, "{report}");
        assert!(lines[0].contains("\"run\":\"cap30\""), "{}", lines[0]);
        assert!(lines[1].contains("\"run\":\"uncapped\""), "{}", lines[1]);
        for line in &lines {
            assert!(line.contains("\"columns\":40,\"rows\":12,"), "{line}");
            assert!(line.contains("\"frames\":20,"), "{line}");
        }
        let rate: f64 = lines[0]
            .split("\"sent_per_second\":")
            .nth(1)
            .and_then(|rest| rest.split(',').next())
            .and_then(|v| v.parse().ok())
            .unwrap();
        assert!(
            (20.0..=31.0).contains(&rate),
            "{rate} sends a second at a cap of 30"
        );
    }
}
