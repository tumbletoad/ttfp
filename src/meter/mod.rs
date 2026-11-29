//! The meter: red segment digits in the top corners of the picture. On the right, the
//! power the machine draws, which is the real heat the fireplace gives off. In full, on
//! the left, also the frames sent per second, the frame time, and TTFP's own share of
//! one processor core.
//!
//! The power comes from the operating system once a second, on a thread of its own, so
//! the frame loop never waits for it. A power the machine cannot give shows dashes, never
//! an estimate. [`Meter::note`] tells the settings what the power covers, or why it has
//! dashes.

#[cfg(target_os = "linux")]
mod linux;
mod look;
#[cfg(windows)]
mod windows;

#[cfg(target_os = "linux")]
use linux as os;
#[cfg(windows)]
use windows as os;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread::Thread;
use std::time::{Duration, Instant};

use ttfp::frame::Frame;

use crate::bench::Cpu;
use look::Look;

/// How often the readings and the digits change.
const TICK: Duration = Duration::from_secs(1);

/// What the meter shows.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Mode {
    #[default]
    Off,
    /// The power the machine draws.
    Power,
    /// The power, and the frames sent per second, the frame time and TTFP's share of a
    /// core.
    Full,
}

impl Mode {
    /// The modes in the order the settings step through them.
    pub const ALL: [Mode; 3] = [Mode::Off, Mode::Power, Mode::Full];

    pub fn name(self) -> &'static str {
        match self {
            Mode::Off => "off",
            Mode::Power => "power",
            Mode::Full => "full",
        }
    }

    pub fn named(name: &str) -> Option<Mode> {
        Mode::ALL.into_iter().find(|m| m.name() == name)
    }
}

/// Why a reading shows dashes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Missing {
    /// The first readings have not come in yet.
    Waiting,
    /// The machine has no counter for it, or the counter gave nothing valid.
    #[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
    NoCounter,
    /// The counter is there, but only root may read it.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    RootOnly,
    /// TTFP does not read it on this operating system.
    #[cfg_attr(windows, allow(dead_code))]
    NotRead,
}

impl Missing {
    /// What the settings say, if anything: waiting lasts only a second.
    fn why(self) -> Option<&'static str> {
        match self {
            Missing::Waiting => None,
            Missing::NoCounter => Some("no counter"),
            Missing::RootOnly => Some("root only"),
            Missing::NotRead => Some(NOT_READ),
        }
    }
}

#[cfg(target_os = "linux")]
const NOT_READ: &str = "not read on Linux";
#[cfg(target_os = "macos")]
const NOT_READ: &str = "not read on macOS";
#[cfg(not(any(target_os = "linux", target_os = "macos")))]
const NOT_READ: &str = "not read here";

/// A value, or why there is none.
pub type Reading = Result<f32, Missing>;

/// The power the machine gave over the last second, in watts, from each source.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Sample {
    /// The whole machine, while a source of that scope is valid.
    pub system: Reading,
    /// The processor package, with any graphics inside it.
    pub package: Reading,
    /// The discrete graphics cards, together. Never a graphics unit inside the package,
    /// which would count it twice.
    pub cards: Reading,
}

impl Sample {
    pub const WAITING: Sample = Sample {
        system: Err(Missing::Waiting),
        package: Err(Missing::Waiting),
        cards: Err(Missing::Waiting),
    };
}

/// What a power reading covers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Scope {
    System,
    /// The processor package and the discrete graphics cards.
    CpuGpu,
    Cpu,
    Gpu,
}

impl Scope {
    fn name(self) -> &'static str {
        match self {
            Scope::System => "whole machine",
            Scope::CpuGpu => "CPU+GPU",
            Scope::Cpu => "CPU",
            Scope::Gpu => "GPU",
        }
    }
}

/// The power to show and what it covers: the whole machine where that reading is
/// valid, else the sum of the parts that are. Where no part is, the package's reason
/// stands for them.
pub fn power(sample: &Sample) -> Result<(f32, Scope), Missing> {
    if let Ok(watts) = sample.system {
        return Ok((watts, Scope::System));
    }
    match (sample.package, sample.cards) {
        (Ok(cpu), Ok(gpu)) => Ok((cpu + gpu, Scope::CpuGpu)),
        (Ok(cpu), Err(_)) => Ok((cpu, Scope::Cpu)),
        (Err(_), Ok(gpu)) => Ok((gpu, Scope::Gpu)),
        (Err(why), Err(_)) => Err(why),
    }
}

/// How TTFP itself ran over the last second.
struct Profile {
    /// Frames sent per second.
    rate: Reading,
    /// The mean time from the start of a frame's step to the end of its write, in
    /// milliseconds.
    time: Reading,
    /// TTFP's processor time over the time that passed: 0.05 is 5% of one core.
    cpu: Reading,
}

impl Profile {
    const WAITING: Profile = Profile {
        rate: Err(Missing::Waiting),
        time: Err(Missing::Waiting),
        cpu: Err(Missing::Waiting),
    };
}

/// The lines the meter shows in `mode`: the profiling line for the left, if any, and
/// the power for the right. A number keeps the same places for its digits as it
/// changes, so the line keeps its width, and a gap of three spaces parts the readings.
fn lines(mode: Mode, power: Reading, profile: &Profile) -> (Option<String>, String) {
    let left = (mode == Mode::Full).then(|| {
        let whole = |reading: Reading| digits(reading, 2, false);
        let (rate, time) = (whole(profile.rate), whole(profile.time));
        let percent = whole(profile.cpu.map(|share| 100.0 * share));
        format!("{rate} FPS   {time} ms   {percent}% CPU")
    });
    (left, format!("{} W", digits(power, 3, true)))
}

/// A reading as the digits show it, right-aligned in at least `places` digits, `_`
/// for an unlit one: whole numbers, with one decimal below 10 where `tenths`, and
/// dashes where there is none.
fn digits(reading: Reading, places: usize, tenths: bool) -> String {
    let shown = match reading {
        Ok(value) if tenths && value < 9.95 => {
            let tenths = (value.max(0.0) * 10.0).round() as u32;
            format!("{}.{}", tenths / 10, tenths % 10)
        }
        Ok(value) => (value.max(0.0).round() as u32).to_string(),
        Err(_) => "-".repeat(places),
    };
    let used = shown.chars().filter(|&c| c != '.').count();
    "_".repeat(places.saturating_sub(used)) + &shown
}

/// What the settings say after the meter: what the power covers or why it has dashes,
/// and whether a line does not fit the window.
fn note(power: Result<(f32, Scope), Missing>, fits: bool) -> Option<String> {
    let power = match power {
        Ok((_, scope)) => Some(scope.name()),
        Err(why) => why.why(),
    };
    let window = (!fits).then_some("needs a larger window");
    match (power, window) {
        (Some(power), Some(window)) => Some(format!("power: {power}, {window}")),
        (Some(power), None) => Some(format!("power: {power}")),
        (None, window) => window.map(str::to_owned),
    }
}

/// The power readings, taken on a thread of their own once a tick until this is
/// dropped. The thread owns the source, so the source's cleanup runs there.
struct Worker {
    shared: Arc<Shared>,
    thread: Option<Thread>,
}

/// What the frame loop and the meter's thread share: the latest sample, and whether
/// the thread should stop.
struct Shared {
    sample: Mutex<Sample>,
    stop: AtomicBool,
}

impl Worker {
    /// Starts a thread that makes its source with `source` and then calls it every
    /// `tick`. Without the thread the power keeps its dashes, and the fire burns on.
    fn start<F>(tick: Duration, source: impl FnOnce() -> F + Send + 'static) -> Worker
    where
        F: FnMut() -> Sample,
    {
        let shared = Arc::new(Shared {
            sample: Mutex::new(Sample::WAITING),
            stop: AtomicBool::new(false),
        });
        let theirs = shared.clone();
        let spawned = std::thread::Builder::new()
            .name("meter".into())
            .spawn(move || {
                let mut sample = source();
                let mut next = Instant::now();
                let running = || !theirs.stop.load(Ordering::Relaxed);
                while running() {
                    let latest = sample();
                    *theirs.sample.lock().unwrap_or_else(PoisonError::into_inner) = latest;
                    next += tick;
                    // After a slow read or a suspension, the ticks missed are skipped,
                    // so each reading still covers a tick.
                    let now = Instant::now();
                    if next < now {
                        next = now + tick;
                    }
                    while running() && Instant::now() < next {
                        std::thread::park_timeout(next.saturating_duration_since(Instant::now()));
                    }
                }
            });
        Worker {
            shared,
            thread: spawned.ok().map(|thread| thread.thread().clone()),
        }
    }

    fn sample(&self) -> Sample {
        let sample = self.shared.sample.lock();
        *sample.unwrap_or_else(PoisonError::into_inner)
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.shared.stop.store(true, Ordering::Relaxed);
        if let Some(thread) = &self.thread {
            thread.unpark();
        }
    }
}

/// The meter while it is on.
struct On {
    worker: Worker,
    sample: Sample,
    profile: Profile,
    /// Frames sent and their total time since `since`, the last tick, and TTFP's
    /// processor time then.
    sent: u32,
    busy: Duration,
    since: Instant,
    cpu: Cpu,
    look: Look,
    /// Whether every line fit the last frame.
    fits: bool,
}

impl On {
    fn new(now: Instant) -> On {
        On {
            worker: Worker::start(TICK, || {
                let mut source = os::Source::new();
                move || source.sample()
            }),
            sample: Sample::WAITING,
            profile: Profile::WAITING,
            sent: 0,
            busy: Duration::ZERO,
            since: now,
            cpu: Cpu::now(),
            look: Look::default(),
            fits: true,
        }
    }
}

/// The meter as the frame loop keeps it. Off, it holds nothing and does nothing.
#[derive(Default)]
pub struct Meter {
    on: Option<On>,
}

impl Meter {
    /// Draws the meter for `mode` into `frame`, with the latest readings. A line that
    /// does not fit the window is not drawn.
    pub fn draw(&mut self, mode: Mode, now: Instant, frame: &mut Frame) {
        if mode == Mode::Off {
            self.on = None;
            return;
        }
        let on = self.on.get_or_insert_with(|| On::new(now));
        on.sample = on.worker.sample();
        let elapsed = now.saturating_duration_since(on.since);
        if elapsed >= TICK {
            let cpu = Cpu::now();
            let seconds = elapsed.as_secs_f32();
            on.profile = Profile {
                rate: Ok(on.sent as f32 / seconds),
                time: match on.sent {
                    0 => Err(Missing::Waiting),
                    n => Ok(on.busy.as_secs_f32() * 1e3 / n as f32),
                },
                cpu: Ok(cpu.since(on.cpu).total().as_secs_f32() / seconds),
            };
            (on.sent, on.busy, on.since, on.cpu) = (0, Duration::ZERO, now, cpu);
        }
        let watts = power(&on.sample).map(|(watts, _)| watts);
        let (left, right) = lines(mode, watts, &on.profile);
        on.fits = on.look.draw(left.as_deref(), &right, frame);
    }

    /// Counts a frame whose step began at `start` and whose write has just ended.
    pub fn sent(&mut self, start: Instant) {
        if let Some(on) = &mut self.on {
            on.sent += 1;
            on.busy += start.elapsed();
        }
    }

    /// What the settings say after the meter, if anything.
    pub fn note(&self) -> Option<String> {
        let on = self.on.as_ref()?;
        note(power(&on.sample), on.fits)
    }
}

/// Elsewhere TTFP reads no power.
#[cfg(not(any(windows, target_os = "linux")))]
mod os {
    use super::{Missing, Sample};

    pub struct Source;

    impl Source {
        pub fn new() -> Source {
            Source
        }

        pub fn sample(&mut self) -> Sample {
            let none = Err(Missing::NotRead);
            Sample {
                system: none,
                package: none,
                cards: none,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    const NONE: Sample = Sample {
        system: Err(Missing::NoCounter),
        package: Err(Missing::NoCounter),
        cards: Err(Missing::NoCounter),
    };

    /// The whole machine wins over its parts, and a sum of parts is named for what it
    /// holds.
    #[test]
    fn power_is_named_by_its_scope() {
        let parts = Sample {
            package: Ok(90.0),
            cards: Ok(45.0),
            ..NONE
        };
        assert_eq!(power(&parts), Ok((135.0, Scope::CpuGpu)));
        let laptop = Sample {
            system: Ok(18.0),
            ..parts
        };
        assert_eq!(power(&laptop), Ok((18.0, Scope::System)));
        let cpu = Sample {
            cards: Err(Missing::NoCounter),
            ..parts
        };
        assert_eq!(power(&cpu), Ok((90.0, Scope::Cpu)));
        let gpu = Sample {
            package: Err(Missing::RootOnly),
            ..parts
        };
        assert_eq!(power(&gpu), Ok((45.0, Scope::Gpu)));
        assert_eq!(note(power(&parts), true).as_deref(), Some("power: CPU+GPU"));
        assert_eq!(
            note(power(&laptop), true).as_deref(),
            Some("power: whole machine")
        );
    }

    /// A card's power shows at once, while the package's counter waits for its second
    /// reading.
    #[test]
    fn a_ready_part_does_not_wait_for_another() {
        let starting = Sample {
            package: Err(Missing::Waiting),
            cards: Ok(45.0),
            ..NONE
        };
        assert_eq!(power(&starting), Ok((45.0, Scope::Gpu)));
        let (_, right) = lines(Mode::Power, Ok(45.0), &Profile::WAITING);
        assert_eq!(right, "_45 W");
    }

    /// With no part readable the package's reason stands for the power: the power shows
    /// dashes and the settings say why.
    #[test]
    fn a_missing_power_shows_dashes_and_why() {
        let none = Sample {
            package: Err(Missing::RootOnly),
            cards: Err(Missing::NotRead),
            ..NONE
        };
        assert_eq!(power(&none), Err(Missing::RootOnly));
        let (_, right) = lines(Mode::Power, Err(Missing::RootOnly), &Profile::WAITING);
        assert_eq!(right, "--- W");
        assert_eq!(
            note(power(&none), true).as_deref(),
            Some("power: root only")
        );
        assert_eq!(
            note(power(&none), false).as_deref(),
            Some("power: root only, needs a larger window")
        );
        assert_eq!(note(power(&Sample::WAITING), true), None, "a second's wait");
    }

    #[test]
    fn each_mode_shows_its_lines() {
        let profile = Profile {
            rate: Ok(30.0),
            time: Ok(4.25),
            cpu: Ok(0.134),
        };
        assert_eq!(
            lines(Mode::Power, Ok(143.4), &profile),
            (None, "143 W".into())
        );
        let (left, right) = lines(Mode::Full, Ok(143.4), &profile);
        assert_eq!(left.as_deref(), Some("30 FPS   _4 ms   13% CPU"));
        assert_eq!(right, "143 W");
        let (left, _) = lines(Mode::Full, Ok(143.4), &Profile::WAITING);
        assert_eq!(left.as_deref(), Some("-- FPS   -- ms   --% CPU"));
    }

    /// Off, the meter draws nothing, says nothing and keeps no worker.
    #[test]
    fn off_does_nothing() {
        let mut meter = Meter::default();
        let mut frame = Frame::new(120, 80);
        let blank = frame.clone();
        let now = Instant::now();
        meter.draw(Mode::Off, now, &mut frame);
        meter.sent(now);
        assert_eq!(frame, blank);
        assert_eq!(meter.note(), None);
        meter.draw(Mode::Power, now, &mut frame);
        assert_ne!(frame, blank);
        meter.draw(Mode::Off, now, &mut frame);
        assert!(meter.on.is_none());
    }

    /// Small values keep a decimal where asked, and a number fills its places from the
    /// right.
    #[test]
    fn numbers_keep_their_places() {
        assert_eq!(digits(Ok(8.46), 3, true), "_8.5");
        assert_eq!(digits(Ok(9.96), 3, true), "_10");
        assert_eq!(digits(Ok(143.4), 3, true), "143");
        assert_eq!(digits(Ok(1234.0), 3, true), "1234");
        assert_eq!(digits(Ok(7.6), 2, false), "_8");
        assert_eq!(digits(Err(Missing::NoCounter), 3, true), "---");
    }

    /// A stopped worker takes no further sample, and its source is dropped on its own
    /// thread.
    #[test]
    fn a_stopped_worker_samples_no_more_and_cleans_up() {
        struct Source(Arc<AtomicUsize>, Arc<AtomicUsize>);
        impl Drop for Source {
            fn drop(&mut self) {
                self.1.fetch_add(1, Ordering::SeqCst);
            }
        }
        let (samples, dropped) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        let (s, d) = (samples.clone(), dropped.clone());
        let worker = Worker::start(Duration::from_secs(60), move || {
            let source = Source(s, d);
            move || {
                source.0.fetch_add(1, Ordering::SeqCst);
                Sample::WAITING
            }
        });
        let start = Instant::now();
        while samples.load(Ordering::SeqCst) == 0 {
            assert!(start.elapsed() < Duration::from_secs(10), "no sample");
            std::thread::yield_now();
        }
        drop(worker);
        while dropped.load(Ordering::SeqCst) == 0 {
            assert!(start.elapsed() < Duration::from_secs(10), "still waiting");
            std::thread::yield_now();
        }
        assert_eq!(samples.load(Ordering::SeqCst), 1);
    }

    /// A slow first read is not made up for with a burst of readings: the next ones
    /// still come about a tick apart.
    #[test]
    fn a_slow_read_skips_the_ticks_it_missed() {
        // A tick well above the 15.6 ms timer step on Windows: a wake that comes late
        // by a step shortens the next gap by as much, which must not read as a burst.
        let tick = Duration::from_millis(100);
        let starts = Arc::new(Mutex::new(Vec::new()));
        let finished = Arc::new(Mutex::new(None));
        let (theirs, slow) = (starts.clone(), finished.clone());
        let worker = Worker::start(tick, move || {
            move || {
                let mut starts = theirs.lock().unwrap();
                starts.push(Instant::now());
                if starts.len() == 1 {
                    std::thread::sleep(5 * tick);
                    *slow.lock().unwrap() = Some(Instant::now());
                }
                Sample::WAITING
            }
        });
        let begun = Instant::now();
        while starts.lock().unwrap().len() < 4 {
            assert!(
                begun.elapsed() < Duration::from_secs(10),
                "too few readings"
            );
            std::thread::sleep(tick);
        }
        drop(worker);
        let starts = starts.lock().unwrap();
        let after = starts[1] - finished.lock().unwrap().expect("the slow read ended");
        assert!(after >= tick / 2, "read again {after:?} after the slow one");
        for pair in starts.windows(2) {
            let gap = pair[1] - pair[0];
            assert!(gap >= tick / 2, "readings {gap:?} apart: {starts:?}");
        }
    }

    #[test]
    fn modes_have_names() {
        for mode in Mode::ALL {
            assert_eq!(Mode::named(mode.name()), Some(mode));
        }
        assert_eq!(Mode::named("on"), None);
        assert_eq!(Mode::default(), Mode::Off);
    }
}
