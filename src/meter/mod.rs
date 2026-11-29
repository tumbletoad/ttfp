//! The meter: red segment digits on a dark face in a corner of the picture. It shows the
//! power the machine draws, which is the real heat the fireplace gives off, and in full
//! also the frame rate, the frame time, and the processor and graphics load.
//!
//! The readings come from the operating system once a second, on a thread of their own,
//! so the frame loop never waits for them. A reading the machine cannot give shows
//! dashes, never an estimate, and [`Meter::why`] says why for the settings.

#[cfg(target_os = "linux")]
mod linux;
mod look;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

#[cfg(target_os = "linux")]
use linux as os;
#[cfg(target_os = "macos")]
use macos as os;
#[cfg(windows)]
use windows as os;

use std::sync::mpsc::{self, Receiver, TryRecvError};
use std::time::{Duration, Instant};

use ttfp::frame::Frame;

use crate::bench::Cpu;
use look::{Cell, Look};

/// How often the readings and the digits change.
const TICK: Duration = Duration::from_secs(1);

/// What the meter shows.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Mode {
    #[default]
    Off,
    /// The power the machine draws.
    Power,
    /// The power, the frames sent per second, the frame time, and the load.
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

/// What the machine gave over the last second: power in watts, load from 0 to 1.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Sample {
    /// The whole machine, while a source of that scope is valid.
    pub system: Reading,
    /// The processor package, with any graphics inside it.
    pub package: Reading,
    /// The discrete graphics cards, together. Never a graphics unit inside the package,
    /// which would count it twice.
    pub cards: Reading,
    /// How busy the processors are, all of them.
    pub cpu: Reading,
    /// How busy the busiest engine of any graphics adapter is.
    pub gpu: Reading,
    /// TTFP's own processor time, in cores: 0.05 is 5% of one core.
    pub process: Reading,
}

impl Sample {
    pub const WAITING: Sample = Sample {
        system: Err(Missing::Waiting),
        package: Err(Missing::Waiting),
        cards: Err(Missing::Waiting),
        cpu: Err(Missing::Waiting),
        gpu: Err(Missing::Waiting),
        process: Err(Missing::Waiting),
    };
}

/// What a power reading covers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Scope {
    /// The whole machine.
    System,
    /// The processor package and the discrete graphics cards.
    CpuGpu,
    Cpu,
    Gpu,
}

impl Scope {
    pub fn label(self) -> &'static str {
        match self {
            Scope::System => "SYS W",
            Scope::CpuGpu => "CPU+GPU W",
            Scope::Cpu => "CPU W",
            Scope::Gpu => "GPU W",
        }
    }
}

/// The power to show and what it covers: the whole machine where that reading is
/// valid, else the sum of the parts that are. Where no part is, the package's reason
/// stands for them. A part still waiting for its first reading holds the sum back, so
/// that the label does not change a second after the meter turns on.
pub fn power(sample: &Sample) -> Result<(f32, Scope), Missing> {
    if let Ok(watts) = sample.system {
        return Ok((watts, Scope::System));
    }
    match (sample.package, sample.cards) {
        (Err(Missing::Waiting), _) | (_, Err(Missing::Waiting)) => Err(Missing::Waiting),
        (Ok(cpu), Ok(gpu)) => Ok((cpu + gpu, Scope::CpuGpu)),
        (Ok(cpu), Err(_)) => Ok((cpu, Scope::Cpu)),
        (Err(_), Ok(gpu)) => Ok((gpu, Scope::Gpu)),
        (Err(why), Err(_)) => Err(why),
    }
}

/// The frames sent over the last second.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Frames {
    /// Frames sent per second.
    pub rate: Reading,
    /// The mean time from the start of a frame's step to the end of its write, in
    /// milliseconds.
    pub time: Reading,
}

impl Frames {
    pub const WAITING: Frames = Frames {
        rate: Err(Missing::Waiting),
        time: Err(Missing::Waiting),
    };
}

/// The bands of readings the meter shows in `mode`, top to bottom, each a row of cells.
fn cells(mode: Mode, sample: &Sample, frames: &Frames) -> Vec<Vec<Cell>> {
    let watts = match power(sample) {
        Ok((watts, scope)) => Cell::new(digits(Ok(watts), true), scope.label()),
        Err(why) => Cell::new(digits(Err(why), true), "W"),
    };
    let percent = |load: Reading| digits(load.map(|l| 100.0 * l), true);
    match mode {
        Mode::Off => Vec::new(),
        Mode::Power => vec![vec![watts]],
        Mode::Full => vec![
            vec![
                watts,
                Cell::new(percent(sample.cpu), "CPU"),
                Cell::new(percent(sample.gpu), "GPU"),
            ],
            vec![
                Cell::new(digits(frames.rate, false), "FPS"),
                Cell::new(digits(frames.time, true), "MS"),
                Cell::new(percent(sample.process), "TTFP"),
            ],
        ],
    }
}

/// A reading as the digits show it: whole numbers, with one decimal below 10 where
/// `tenths`, and dashes where there is none.
fn digits(reading: Reading, tenths: bool) -> String {
    match reading {
        Ok(value) if tenths && value < 9.95 => {
            let tenths = (value.max(0.0) * 10.0).round() as u32;
            format!("{}.{}", tenths / 10, tenths % 10)
        }
        Ok(value) => (value.max(0.0).round() as u32).to_string(),
        Err(_) => "---".into(),
    }
}

/// Why readings that `mode` shows have dashes, such as "power: root only", or `None`
/// when none has.
pub fn why(mode: Mode, sample: &Sample) -> Option<String> {
    let power = ("power", power(sample).map(|(watts, _)| watts));
    let readings = match mode {
        Mode::Off => vec![],
        Mode::Power => vec![power],
        Mode::Full => vec![power, ("CPU", sample.cpu), ("GPU", sample.gpu)],
    };
    let reasons: Vec<String> = readings
        .into_iter()
        .filter_map(|(name, reading)| Some(format!("{name}: {}", reading.err()?.why()?)))
        .collect();
    (!reasons.is_empty()).then(|| reasons.join(", "))
}

/// The readings of the machine and this process, taken together once a tick.
struct Source {
    os: os::Source,
    /// TTFP's processor time at the last sample, and when it was taken.
    process: Option<(Instant, Cpu)>,
}

impl Source {
    fn new() -> Source {
        Source {
            os: os::Source::new(),
            process: None,
        }
    }

    /// The readings since the last call. The first call starts the counters, so the
    /// readings that are rates wait for the second.
    fn sample(&mut self) -> Sample {
        let mut sample = self.os.sample();
        let now = (Instant::now(), Cpu::now());
        sample.process = match self.process.replace(now) {
            Some((at, cpu)) => {
                Ok(now.1.since(cpu).total().as_secs_f32() / (now.0 - at).as_secs_f32().max(1e-3))
            }
            None => Err(Missing::Waiting),
        };
        sample
    }
}

/// Takes a sample of a fresh [`Source`] every tick on a thread of its own, until the
/// receiver is dropped.
fn sample_on_a_thread() -> Receiver<Sample> {
    let (send, receive) = mpsc::channel();
    let spawned = std::thread::Builder::new()
        .name("meter".into())
        .spawn(move || {
            let mut source = Source::new();
            let mut next = Instant::now();
            while send.send(source.sample()).is_ok() {
                next += TICK;
                std::thread::sleep(next.saturating_duration_since(Instant::now()));
            }
        });
    // Without the thread the readings keep their dashes, and the fire burns on.
    drop(spawned);
    receive
}

/// The meter as the frame loop keeps it: the readings coming in, the frames counted, and
/// the look drawn for them.
pub struct Meter {
    /// The readings while the meter is on.
    readings: Option<Receiver<Sample>>,
    sample: Sample,
    frames: Frames,
    /// Frames sent and their total time since `since`, the last tick.
    sent: u32,
    busy: Duration,
    since: Instant,
    look: Look,
    /// Whether the last frame had room for the meter.
    shown: bool,
}

impl Meter {
    pub fn new(now: Instant) -> Meter {
        Meter {
            readings: None,
            sample: Sample::WAITING,
            frames: Frames::WAITING,
            sent: 0,
            busy: Duration::ZERO,
            since: now,
            look: Look::default(),
            shown: false,
        }
    }

    /// Draws the meter for `mode` into the top right corner of `frame`, with the latest
    /// readings. A meter that does not fit the window is not drawn. Off, it takes no
    /// readings.
    pub fn draw(&mut self, mode: Mode, now: Instant, frame: &mut Frame) {
        if mode == Mode::Off {
            *self = Meter::new(now);
            return;
        }
        let readings = self.readings.get_or_insert_with(sample_on_a_thread);
        loop {
            match readings.try_recv() {
                Ok(sample) => self.sample = sample,
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => {
                    self.sample = Sample::WAITING;
                    break;
                }
            }
        }
        let elapsed = now.saturating_duration_since(self.since);
        if elapsed >= TICK {
            self.frames = Frames {
                rate: Ok(self.sent as f32 / elapsed.as_secs_f32()),
                time: match self.sent {
                    0 => Err(Missing::Waiting),
                    n => Ok(self.busy.as_secs_f32() * 1e3 / n as f32),
                },
            };
            (self.sent, self.busy, self.since) = (0, Duration::ZERO, now);
        }
        self.shown = self
            .look
            .draw(&cells(mode, &self.sample, &self.frames), frame);
    }

    /// Counts a frame sent, which took from `start`, the start of its step, to `sent`,
    /// the end of its write.
    pub fn sent(&mut self, start: Instant, sent: Instant) {
        self.sent += 1;
        self.busy += sent.saturating_duration_since(start);
    }

    /// Why the meter `mode` shows has dashes, or does not show at all, for the
    /// settings.
    pub fn why(&self, mode: Mode) -> Option<String> {
        match mode != Mode::Off && !self.shown {
            true => Some("too large for this window".into()),
            false => why(mode, &self.sample),
        }
    }
}

/// Elsewhere TTFP reads only its own processor time.
#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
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
                cpu: none,
                gpu: none,
                process: Err(Missing::Waiting),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A sample with every reading missing for `why`.
    fn missing(why: Missing) -> Sample {
        Sample {
            system: Err(why),
            package: Err(why),
            cards: Err(why),
            cpu: Err(why),
            gpu: Err(why),
            process: Err(why),
        }
    }

    const READY: Frames = Frames {
        rate: Ok(30.0),
        time: Ok(4.25),
    };

    /// The digits and legend of each cell, band by band.
    fn shown(mode: Mode, sample: &Sample) -> Vec<Vec<(String, &'static str)>> {
        cells(mode, sample, &READY)
            .into_iter()
            .map(|band| band.into_iter().map(Cell::parts).collect())
            .collect()
    }

    /// The whole machine wins over its parts, and a sum of parts is named for what it
    /// holds.
    #[test]
    fn power_is_labelled_by_its_scope() {
        let parts = Sample {
            package: Ok(90.0),
            cards: Ok(45.0),
            ..missing(Missing::NoCounter)
        };
        let label = |sample: &Sample| power(sample).map(|(w, scope)| (w, scope.label()));
        assert_eq!(label(&parts), Ok((135.0, "CPU+GPU W")));
        let laptop = Sample {
            system: Ok(18.0),
            ..parts
        };
        assert_eq!(label(&laptop), Ok((18.0, "SYS W")));
        let cpu = Sample {
            cards: Err(Missing::NoCounter),
            ..parts
        };
        assert_eq!(label(&cpu), Ok((90.0, "CPU W")));
        let gpu = Sample {
            package: Err(Missing::RootOnly),
            ..parts
        };
        assert_eq!(label(&gpu), Ok((45.0, "GPU W")));
    }

    /// With no part readable the package's reason stands for the power, and a part that
    /// has not come in yet holds the sum back rather than show a smaller scope.
    #[test]
    fn power_without_a_valid_part_is_missing() {
        let none = Sample {
            package: Err(Missing::RootOnly),
            cards: Err(Missing::NotRead),
            ..missing(Missing::NoCounter)
        };
        assert_eq!(power(&none), Err(Missing::RootOnly));
        let starting = Sample {
            package: Err(Missing::Waiting),
            cards: Ok(45.0),
            ..missing(Missing::NoCounter)
        };
        assert_eq!(power(&starting), Err(Missing::Waiting));
    }

    #[test]
    fn each_mode_shows_its_readings() {
        let sample = Sample {
            system: Err(Missing::NoCounter),
            package: Ok(97.3),
            cards: Ok(46.1),
            cpu: Ok(0.14),
            gpu: Ok(0.123),
            process: Ok(0.043),
        };
        assert!(shown(Mode::Off, &sample).is_empty());
        assert_eq!(
            shown(Mode::Power, &sample),
            [[("143".to_string(), "CPU+GPU W")]]
        );
        let full = shown(Mode::Full, &sample);
        let flat: Vec<(&str, &str)> = full
            .iter()
            .flatten()
            .map(|(d, l)| (d.as_str(), *l))
            .collect();
        assert_eq!(
            flat,
            [
                ("143", "CPU+GPU W"),
                ("14", "CPU"),
                ("12", "GPU"),
                ("30", "FPS"),
                ("4.3", "MS"),
                ("4.3", "TTFP"),
            ]
        );
    }

    /// A reading the machine cannot give shows dashes, never a number, and the settings
    /// name each missing reading of the mode with its reason.
    #[test]
    fn a_missing_reading_shows_dashes_and_why() {
        let sample = Sample {
            package: Err(Missing::RootOnly),
            cards: Err(Missing::NoCounter),
            cpu: Ok(0.2),
            gpu: Err(Missing::NotRead),
            process: Ok(0.05),
            ..missing(Missing::NoCounter)
        };
        assert_eq!(shown(Mode::Power, &sample), [[("---".to_string(), "W")]]);
        let full = shown(Mode::Full, &sample);
        assert_eq!(full[0][2], ("---".to_string(), "GPU"));
        assert_eq!(
            why(Mode::Power, &sample).as_deref(),
            Some("power: root only")
        );
        assert_eq!(
            why(Mode::Full, &sample),
            Some(format!("power: root only, GPU: {NOT_READ}"))
        );
        assert_eq!(why(Mode::Off, &sample), None, "off reads nothing");
    }

    /// Readings that have not come in yet show dashes for a moment, with nothing to
    /// explain.
    #[test]
    fn waiting_shows_dashes_without_a_reason() {
        let readings = shown(Mode::Full, &Sample::WAITING);
        let machine = readings
            .iter()
            .flatten()
            .filter(|(_, l)| *l != "FPS" && *l != "MS");
        assert!(machine.clone().count() == 4 && machine.into_iter().all(|(d, _)| d == "---"));
        assert_eq!(why(Mode::Full, &Sample::WAITING), None);
    }

    #[test]
    fn small_values_keep_a_decimal_and_frames_are_whole() {
        assert_eq!(digits(Ok(8.46), true), "8.5");
        assert_eq!(digits(Ok(9.96), true), "10");
        assert_eq!(digits(Ok(143.4), true), "143");
        assert_eq!(digits(Ok(1234.0), true), "1234");
        assert_eq!(digits(Ok(7.6), false), "8");
        assert_eq!(digits(Err(Missing::NoCounter), true), "---");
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
