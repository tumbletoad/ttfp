//! `--bench`: a fixed fire through the same stages as a normal run, timed, and a report
//! of what TTFP itself sees. A finished write means the terminal took the bytes, not
//! that it has drawn them. The stages come one after another, so each has its own time.
//! A normal run on Windows works on a frame while it writes the one before.

use std::io;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use ttfp::fire::{Fire, OPENING, STEPS_PER_SECOND};
use ttfp::frame::{Frame, Glyphs};
use ttfp::params::Params;
use ttfp::profile::{Stage, span};
use ttfp::term::{self, Encoder, Key, Terminal};

use crate::controls;
use crate::meter::{Meter, Mode};
use crate::pace::{Pace, Rate};

pub const NAMES: [&str; 3] = ["quick", "standard", "heavy"];

/// The seed of every benchmark fire.
const SEED: u64 = 1;
/// The frame rate of the paced run, which a normal run's pace sets. The other run starts
/// each frame once the last is written.
const PACED: Rate = Rate::Thirty;
/// The fire's steps in every frame of both runs, so a frame costs the same solver work
/// in each: those of a frame at 30 a second.
const STEPS: u32 = PACED.steps();
/// Frames sent and not measured before the measured ones. The first frame redraws
/// every cell.
const WARM_FRAMES: usize = 30;
/// How long after the pixel size query an Esc may be the start of its reply, cut off
/// from the rest, and does not stop the benchmark.
const REPLY_WAIT: Duration = Duration::from_secs(1);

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
    /// The meter drawn in every frame, and its readings taken, as in a normal run.
    pub meter: Mode,
    /// The glyphs of every frame, or `None` for those a normal run would choose.
    pub glyphs: Option<Glyphs>,
}

/// Runs the profile at 30 frames a second and then uncapped, gives the terminal back, and
/// returns the report. `None` if a key or a signal stopped it first.
pub fn run(options: &Options) -> io::Result<Option<String>> {
    let terminal = match options.headless {
        true => None,
        false => Some(Terminal::enter()?),
    };
    // No window has size zero, so the first size read in a terminal asks for the pixels.
    let cells = match options.headless {
        true => options.profile.cells,
        false => (0, 0),
    };
    let mut screen = Screen {
        terminal,
        cells,
        pixels: None,
        asked: None,
        drawn: term::glyphs(),
    };
    let mut runs = Vec::new();
    for rate in [Some(PACED), None] {
        match measure(&mut screen, options, rate)? {
            Some(run) => runs.push(run),
            None => return Ok(None),
        }
    }
    drop(screen);
    Ok(Some(report(options, &runs)))
}

/// Where the frames go: the terminal, or nowhere in a headless run.
struct Screen {
    terminal: Option<Terminal>,
    /// The window in cells: the profile's headless, else the size last read.
    cells: (usize, usize),
    /// The window in pixels, once the terminal has replied for its current size.
    pixels: Option<(usize, usize)>,
    /// When the pixel size was asked for, until the reply comes.
    asked: Option<Instant>,
    /// The glyphs the terminal draws itself, as far as its environment tells.
    drawn: Glyphs,
}

impl Screen {
    /// The window in cells. A new size asks the terminal for its pixels again.
    fn size(&mut self) -> io::Result<(usize, usize)> {
        let Some(terminal) = &mut self.terminal else {
            return Ok(self.cells);
        };
        let _t = span(Stage::Size);
        let cells = terminal.size()?;
        if cells != self.cells {
            self.cells = cells;
            self.pixels = None;
            self.asked = Some(Instant::now());
            terminal.write(term::ASK_PIXELS)?;
        }
        Ok(cells)
    }

    /// Waits until `deadline` and reads the keys that come in meanwhile. False if a key
    /// or a signal asks to stop.
    fn wait(&mut self, deadline: Instant, keys: &mut Vec<Key>) -> io::Result<bool> {
        let Some(terminal) = &mut self.terminal else {
            std::thread::sleep(deadline.saturating_duration_since(Instant::now()));
            return Ok(true);
        };
        loop {
            terminal.wait(deadline, false, keys)?;
            for key in keys.drain(..) {
                match key {
                    Key::WindowPixels(width, height) => {
                        self.pixels = Some((width, height));
                        self.asked = None;
                    }
                    Key::Esc if self.asked.is_some_and(|at| at.elapsed() < REPLY_WAIT) => {}
                    key if controls::quits(key) => return Ok(false),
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

    /// Writes the bytes and returns when the write finished. None headless, where nothing
    /// is written.
    fn write(&mut self, bytes: &[u8]) -> io::Result<Option<Instant>> {
        let Some(terminal) = &mut self.terminal else {
            return Ok(None);
        };
        let _t = span(Stage::Write);
        terminal.write(bytes)?;
        Ok(Some(Instant::now()))
    }
}

/// One run of a profile, over its measured frames.
struct Run {
    /// The frame rate, or `None` uncapped.
    rate: Option<Rate>,
    /// The last warm-up send, where the first measured interval starts.
    before: Option<Instant>,
    frames: Vec<Sample>,
    cpu: Cpu,
    wall: Duration,
    cells: (usize, usize),
    glyphs: Glyphs,
    pixels: Option<(usize, usize)>,
    grid: (usize, usize),
    resized: bool,
    /// Per measured frame, the time and calls of each stage since the frame before.
    #[cfg(feature = "profile")]
    stages: Vec<[ttfp::profile::Tally; ttfp::profile::COUNT]>,
}

struct Sample {
    /// Fire step, render, encode.
    stages: [Duration; 3],
    /// When the encode finished.
    encoded: Instant,
    /// When the write finished. None headless.
    sent: Option<Instant>,
    bytes: usize,
}

impl Sample {
    fn write(&self) -> Duration {
        self.sent.map_or(Duration::ZERO, |sent| sent - self.encoded)
    }
}

/// Burns a fresh fire through its opening, sends the warm-up frames, then measures the
/// profile's frames. The stages and the pacing are those of a normal run. The meter's
/// drawing counts in the render.
fn measure(screen: &mut Screen, options: &Options, rate: Option<Rate>) -> io::Result<Option<Run>> {
    let profile = &options.profile;
    let params = &profile.params;
    let (columns, rows) = screen.size()?;
    let glyphs = |screen: &Screen| options.glyphs.unwrap_or(screen.drawn);
    let mut frame = Frame::new(0, 0);
    frame.resize(columns, rows, glyphs(screen));
    let mut fire = Fire::new(SEED);
    fire.render(&mut frame);
    for _ in 0..(OPENING * PACED.fps() as f32).ceil() as usize {
        fire.steps(STEPS, params);
    }
    let mut encoder = Encoder::new();
    let mut meter = Meter::default();
    let mut bytes = Vec::new();
    let mut keys = Vec::new();
    let mut frames = Vec::with_capacity(profile.frames);
    #[cfg(feature = "profile")]
    let mut stages = Vec::with_capacity(profile.frames);
    let mut resized = false;
    let mut before = None;
    let mut began = (Instant::now(), Cpu::now());
    let mut pace = rate.map(|rate| Pace::new(Some(rate), Instant::now()));

    for n in 0..WARM_FRAMES + profile.frames {
        if n == WARM_FRAMES {
            began = (Instant::now(), Cpu::now());
        }
        let due = pace.as_ref().map_or_else(Instant::now, Pace::due);
        let waiting = span(Stage::Wait);
        if !screen.wait(due, &mut keys)? {
            return Ok(None);
        }
        drop(waiting);
        // The size is read before the timed stages: a console call that measures the
        // console, not the fire.
        let (columns, rows) = screen.size()?;
        let burning = span(Stage::Burn);
        let was = (frame.cells(), frame.glyphs());
        let timer = span(Stage::Resize);
        frame.resize(columns, rows, glyphs(screen));
        drop(timer);
        resized |= n >= WARM_FRAMES && (frame.cells(), frame.glyphs()) != was;
        let timer = span(Stage::LayOut);
        fire.lay_out(&frame);
        drop(timer);
        let start = Instant::now();
        let timer = span(Stage::Steps);
        fire.steps(STEPS, params);
        drop(timer);
        let stepped = Instant::now();
        let timer = span(Stage::Render);
        fire.render(&mut frame);
        drop(timer);
        drop(burning);
        let timer = span(Stage::Meter);
        meter.draw(options.meter, stepped, &mut frame);
        drop(timer);
        let rendered = Instant::now();
        bytes.clear();
        let timer = span(Stage::Encode);
        encoder.encode(&frame, None, &mut bytes);
        drop(timer);
        let encoded = Instant::now();
        let sent = screen.write(&bytes)?;
        meter.sent(start.elapsed());
        if n < WARM_FRAMES {
            before = sent;
        } else {
            frames.push(Sample {
                stages: [stepped - start, rendered - stepped, encoded - rendered],
                encoded,
                sent,
                bytes: bytes.len(),
            });
        }
        if let Some(pace) = &mut pace {
            let timer = span(Stage::Pace);
            pace.sent(stepped - start, Instant::now(), Duration::ZERO, true);
            drop(timer);
        }
        // The warm-up's tallies are dropped, so the first measured frame's are its own.
        #[cfg(feature = "profile")]
        {
            let tallies = ttfp::profile::take();
            if n >= WARM_FRAMES {
                stages.push(tallies);
            }
        }
    }
    Ok(Some(Run {
        rate,
        before,
        frames,
        cpu: Cpu::now().since(began.1),
        wall: began.0.elapsed(),
        cells: frame.cells(),
        glyphs: frame.glyphs(),
        pixels: screen.pixels,
        grid: fire.grid(),
        resized,
        #[cfg(feature = "profile")]
        stages,
    }))
}

/// What a run comes to, in milliseconds where it is a time.
struct Stats {
    encoded_per_second: f64,
    /// p50, p95, p99, max of the time from the step to the end of the write, or of the
    /// encode headless.
    frame: [f64; 4],
    /// Mean and p99 of each stage before the write.
    stages: [[f64; 2]; 3],
    /// None headless, where nothing is sent.
    sends: Option<Sends>,
    bytes: [f64; 2],
    /// CPU time over wall time, as a share of one core.
    cpu: f64,
}

/// How the frames went out to the terminal, in milliseconds where it is a time.
struct Sends {
    per_second: f64,
    /// p99 and max of the intervals between sends.
    interval: [f64; 2],
    /// Mean and p99 of how far the intervals between sends stray from the frame period, or
    /// from their mean uncapped.
    jitter: [f64; 2],
    /// Frame periods that passed with no frame sent. None uncapped.
    dropped: Option<usize>,
    /// Mean and p99 of the write.
    write: [f64; 2],
}

const STAGES: [&str; 3] = ["step", "render", "encode"];

fn stats(run: &Run) -> Stats {
    let frame = sorted(
        run.frames
            .iter()
            .map(|f| ms(f.stages.iter().sum::<Duration>() + f.write()))
            .collect(),
    );
    let stages = std::array::from_fn(|i| {
        let times = sorted(run.frames.iter().map(|f| ms(f.stages[i])).collect());
        [mean(&times), percentile(&times, 0.99)]
    });
    let encoded: Vec<Instant> = run.frames.iter().map(|f| f.encoded).collect();
    let sent: Option<Vec<Instant>> = run.frames.iter().map(|f| f.sent).collect();
    // A stall before the first measured send counts too.
    let sent = sent.map(|sent| run.before.into_iter().chain(sent).collect::<Vec<_>>());
    let bytes = sorted(run.frames.iter().map(|f| f.bytes as f64).collect());
    Stats {
        encoded_per_second: rate(&encoded),
        frame: [
            percentile(&frame, 0.5),
            percentile(&frame, 0.95),
            percentile(&frame, 0.99),
            percentile(&frame, 1.0),
        ],
        stages,
        sends: sent.map(|sent| sends(run, &sent)),
        bytes: [mean(&bytes), percentile(&bytes, 1.0)],
        cpu: run.cpu.total().as_secs_f64() / run.wall.as_secs_f64(),
    }
}

fn sends(run: &Run, sent: &[Instant]) -> Sends {
    let since: Vec<Duration> = sent.iter().map(|&t| t - sent[0]).collect();
    let times: Vec<f64> = since.iter().map(|&t| ms(t)).collect();
    let intervals: Vec<f64> = times.windows(2).map(|w| w[1] - w[0]).collect();
    let target = match run.rate {
        Some(rate) => 1e3 / f64::from(rate.fps()),
        None => mean(&intervals),
    };
    let jitter = sorted(intervals.iter().map(|i| (i - target).abs()).collect());
    let intervals = sorted(intervals);
    let write = sorted(run.frames.iter().map(|f| ms(f.write())).collect());
    Sends {
        per_second: rate(sent),
        interval: [percentile(&intervals, 0.99), percentile(&intervals, 1.0)],
        jitter: [mean(&jitter), percentile(&jitter, 0.99)],
        dropped: run.rate.map(|rate| dropped(&since, rate.fps())),
        write: [mean(&write), percentile(&write, 0.99)],
    }
}

/// The slots of `fps` frames a second with no send, from the first send to the last, given the
/// sends' times since the first. A send fills the slot nearest to it, so a send less than
/// half a period early or late still fills its own, and one exactly half way fills the
/// later one.
fn dropped(times: &[Duration], fps: u32) -> usize {
    missed(times, fps).sum()
}

/// The slots left empty before each send after the first, by the rule of [`dropped`].
pub fn missed(times: &[Duration], fps: u32) -> impl Iterator<Item = usize> {
    let slot =
        move |t: Duration| (t.as_nanos() * u128::from(fps) * 2 + 1_000_000_000) / 2_000_000_000;
    times
        .windows(2)
        .map(move |w| slot(w[1]).saturating_sub(slot(w[0]) + 1) as usize)
}

/// Events per second over the span from the first to the last.
fn rate(times: &[Instant]) -> f64 {
    match (times.first(), times.last()) {
        (Some(&first), Some(&last)) => (times.len() - 1) as f64 / (last - first).as_secs_f64(),
        _ => f64::NAN,
    }
}

pub fn ms(d: Duration) -> f64 {
    d.as_secs_f64() * 1e3
}

fn mean(values: &[f64]) -> f64 {
    values.iter().sum::<f64>() / values.len().max(1) as f64
}

pub fn sorted(mut values: Vec<f64>) -> Vec<f64> {
    values.sort_by(f64::total_cmp);
    values
}

/// The nearest-rank percentile `p`, 0 to 1, of sorted values.
pub fn percentile(sorted: &[f64], p: f64) -> f64 {
    let rank = (p * sorted.len() as f64).ceil() as usize;
    sorted
        .get(rank.clamp(1, sorted.len().max(1)) - 1)
        .copied()
        .unwrap_or(f64::NAN)
}

/// The machine, the terminal and the build a report comes from.
pub struct Setup {
    pub version: String,
    pub os: String,
    pub processor: String,
    pub cores: usize,
    pub term_program: String,
    pub term_version: String,
    pub wt_session: bool,
    pub term: String,
}

impl Setup {
    pub fn now() -> Setup {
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

fn report(options: &Options, runs: &[Run]) -> String {
    let profile = &options.profile;
    let p = &profile.params;
    let setup = Setup::now();
    let stats: Vec<Stats> = runs.iter().map(stats).collect();
    let (columns, rows) = runs[0].cells;
    let glyphs = runs[0].glyphs;
    let (frame_x, frame_y) = (columns * glyphs.cell().0, rows * glyphs.cell().1);
    let (grid_x, grid_y) = runs[0].grid;
    let shown = |s: &str| if s.is_empty() { "-" } else { s }.to_string();
    let window = match (options.headless, runs[0].pixels) {
        (true, _) => "headless".to_string(),
        (false, Some((w, h))) => format!("{w}x{h} px"),
        (false, None) => "pixels unknown".to_string(),
    };
    let mut lines = vec![
        format!("ttfp benchmark, profile {}", profile.name),
        format!(
            "fire      seed {SEED}, intensity {}%, spread {}, draft {}, chimney {}, sparks {}",
            crate::settings::percents(p.intensity),
            p.spread,
            p.draft,
            p.chimney,
            p.sparks
        ),
        format!("meter     {}", options.meter.name()),
        format!(
            "glyphs    {}{}",
            glyphs.name(),
            if options.glyphs.is_none() {
                ", auto"
            } else {
                ""
            }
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
            "window    {columns}x{rows} cells, {window}, frame {frame_x}x{frame_y} px, simulation grid {grid_x}x{grid_y}"
        ),
    ];
    if runs.iter().any(|r| {
        r.resized || (r.cells, r.glyphs, r.pixels) != (runs[0].cells, glyphs, runs[0].pixels)
    }) {
        lines.push("warning   the window changed size during the benchmark".into());
    }

    fn two([a, b]: [f64; 2]) -> String {
        format!("{a:.2} / {b:.2}")
    }
    let mut table: Vec<(String, Vec<String>)> = Vec::new();
    let mut row = |label: String, value: &dyn Fn(&Stats) -> String| {
        table.push((label, stats.iter().map(value).collect()));
    };
    let sent =
        |value: fn(&Sends) -> String| move |s: &Stats| s.sends.as_ref().map_or("-".into(), value);
    match options.headless {
        true => row("frames encoded per second".into(), &|s| {
            format!("{:.1}", s.encoded_per_second)
        }),
        false => row(
            "frames sent per second".into(),
            &sent(|s| format!("{:.1}", s.per_second)),
        ),
    }
    for (i, name) in ["p50", "p95", "p99", "max"].into_iter().enumerate() {
        row(format!("frame time, ms, {name}"), &|s| {
            format!("{:.2}", s.frame[i])
        });
    }
    row(
        "send interval, ms, p99 / max".into(),
        &sent(|s| two(s.interval)),
    );
    row(
        "send jitter, ms, mean / p99".into(),
        &sent(|s| two(s.jitter)),
    );
    row(
        "dropped frames".into(),
        &sent(|s| s.dropped.map_or("-".into(), |d| d.to_string())),
    );
    for (i, name) in STAGES.into_iter().enumerate() {
        row(format!("{name}, ms, mean / p99"), &|s| two(s.stages[i]));
    }
    row("write, ms, mean / p99".into(), &sent(|s| two(s.write)));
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
            "Frame time runs from the start of the fire step to the end of the write, or headless",
            "to the end of the encode. A send is a finished write: the terminal took the bytes,",
            "which says nothing of when it drew them. Headless sends nothing. Jitter is how far",
            "the intervals between sends stray from 1/30 s, or uncapped from their mean. A",
            "dropped frame is a slot of 1/30 s with no send. CPU is ttfp's own user and system",
            "time over wall time.",
            "cap30 paces its frames as a normal run at 30 frames per second does. Uncapped starts",
            "each frame once the last is written. Every frame of both takes two steps of the",
            "fire, 1/30 s, so runs compare across machines. A normal run takes one step a frame",
            "at 60 frames per second, two at 30 and three at 20: at 60 its frames do half the",
            "solver work measured here.",
            "",
        ]
        .map(String::from),
    );
    for (run, s) in runs.iter().zip(&stats) {
        lines.push(json(options, &setup, run, s));
    }
    #[cfg(feature = "profile")]
    for run in runs {
        lines.extend(stage_table(run));
    }
    lines.join("\n") + "\n"
}

/// A run's stages: a table, then one line of JSON with the record's statistics, and
/// each stage's time in every frame if `TTFP_TRACE` is set. The intervals run between
/// the ends of the writes, or of the encodes headless.
#[cfg(feature = "profile")]
fn stage_table(run: &Run) -> Vec<String> {
    use crate::record;
    use ttfp::profile::STAGES;
    let ends: Vec<Instant> = run
        .frames
        .iter()
        .map(|f| f.sent.unwrap_or(f.encoded))
        .collect();
    let gaps: Vec<Duration> = ends.windows(2).map(|w| w[1] - w[0]).collect();
    let depth = |mut i: usize| {
        let mut depth = 0;
        while let Some(up) = STAGES[i].1 {
            (i, depth) = (up as usize, depth + 1);
        }
        depth
    };
    let mut lines = vec![
        String::new(),
        format!(
            "{:<36}{:>7}{:>7}{:>9}{:>9}{:>9}{:>9}{:>9}{:>8}",
            format!("stages of {}, ms per frame", name(run)),
            "frames",
            "calls",
            "mean",
            "p50",
            "p95",
            "p99",
            "max",
            "share"
        ),
    ];
    // A stage that never ran has no percentiles.
    let ms = |v: f64| match v.is_finite() {
        true => format!("{v:.3}"),
        false => "-".into(),
    };
    for (i, row) in record::rows(&run.stages, &gaps).iter().enumerate() {
        let label = format!("{}{}", "  ".repeat(depth(i)), STAGES[i].0);
        lines.push(format!(
            "{label:<36}{:>7}{:>7}{:>9}{:>9}{:>9}{:>9}{:>9}{:>7.2}%",
            row.frames,
            row.calls,
            ms(row.mean),
            ms(row.p50),
            ms(row.p95),
            ms(row.p99),
            ms(row.max),
            100.0 * row.share
        ));
    }
    let trace = std::env::var_os("TTFP_TRACE").is_some();
    lines.push(String::new());
    lines.push(format!(
        "{{\"run\":{},\"profile\":{}}}",
        text(&name(run)),
        record::profile(&run.stages, &gaps, trace)
    ));
    lines
}

fn name(run: &Run) -> String {
    match run.rate {
        Some(rate) => format!("cap{}", rate.fps()),
        None => "uncapped".into(),
    }
}

/// One run as one line of JSON, with all it takes to compare it with another.
fn json(options: &Options, setup: &Setup, run: &Run, s: &Stats) -> String {
    let pixel = |axis: fn((usize, usize)) -> usize| {
        run.pixels.map_or("null".into(), |p| axis(p).to_string())
    };
    let sent = |value: fn(&Sends) -> f64| s.sends.as_ref().map_or(f64::NAN, value);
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
    field("meter", text(options.meter.name()));
    field("glyphs", text(run.glyphs.name()));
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
    let seconds = f64::from(STEPS) / f64::from(STEPS_PER_SECOND);
    field("fire_s_per_frame", number(seconds));
    field("frames", run.frames.len().to_string());
    field("encoded_per_second", number(s.encoded_per_second));
    field("sent_per_second", number(sent(|s| s.per_second)));
    for (name, value) in ["p50", "p95", "p99", "max"].iter().zip(s.frame) {
        field(&format!("frame_ms_{name}"), number(value));
    }
    field("interval_ms_p99", number(sent(|s| s.interval[0])));
    field("interval_ms_max", number(sent(|s| s.interval[1])));
    field("jitter_ms_mean", number(sent(|s| s.jitter[0])));
    field("jitter_ms_p99", number(sent(|s| s.jitter[1])));
    let dropped = s.sends.as_ref().and_then(|s| s.dropped);
    field("dropped", dropped.map_or("null".into(), |d| d.to_string()));
    for (name, [mean, p99]) in STAGES.iter().zip(s.stages) {
        field(&format!("{name}_ms_mean"), number(mean));
        field(&format!("{name}_ms_p99"), number(p99));
    }
    field("write_ms_mean", number(sent(|s| s.write[0])));
    field("write_ms_p99", number(sent(|s| s.write[1])));
    field("bytes_mean", number(s.bytes[0]));
    field("bytes_max", number(s.bytes[1]));
    field("cpu_user_s", number(run.cpu.user.as_secs_f64()));
    field("cpu_system_s", number(run.cpu.system.as_secs_f64()));
    field("wall_s", number(run.wall.as_secs_f64()));
    field("cpu_share", number(s.cpu));
    format!("{{{}}}", body.join(","))
}

/// `v` as a JSON string.
pub fn text(v: &str) -> String {
    let mut out = String::from("\"");
    for c in v.chars() {
        match c {
            '"' | '\\' => out.extend(['\\', c]),
            c if c.is_control() => out += &format!("\\u{:04x}", c as u32),
            c => out.push(c),
        }
    }
    out + "\""
}

/// `v` as a JSON number to three decimals, or null if it is not finite.
pub fn number(v: f64) -> String {
    match v.is_finite() {
        true => format!("{v:.3}"),
        false => "null".into(),
    }
}

/// The program's own processor time.
#[derive(Clone, Copy)]
pub struct Cpu {
    pub user: Duration,
    pub system: Duration,
}

impl Cpu {
    pub fn since(self, earlier: Cpu) -> Cpu {
        Cpu {
            user: self.user.saturating_sub(earlier.user),
            system: self.system.saturating_sub(earlier.system),
        }
    }

    pub fn total(self) -> Duration {
        self.user + self.system
    }

    #[cfg(windows)]
    pub fn now() -> Cpu {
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
    pub fn now() -> Cpu {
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

    /// The sends of a run at 30 frames a second, at these milliseconds.
    fn sends_at(ms: impl IntoIterator<Item = u64>) -> Sends {
        sends_after(None, ms)
    }

    /// The same, after a last warm-up send at `before` milliseconds.
    fn sends_after(before: Option<u64>, ms: impl IntoIterator<Item = u64>) -> Sends {
        let start = Instant::now();
        let frames = ms
            .into_iter()
            .map(|ms| Sample {
                stages: [Duration::ZERO; 3],
                encoded: start + Duration::from_millis(ms),
                sent: Some(start + Duration::from_millis(ms)),
                bytes: 0,
            })
            .collect();
        let run = Run {
            rate: Some(Rate::Thirty),
            before: before.map(|ms| start + Duration::from_millis(ms)),
            frames,
            cpu: Cpu {
                user: Duration::ZERO,
                system: Duration::ZERO,
            },
            wall: Duration::from_secs(1),
            cells: (1, 1),
            glyphs: Glyphs::Sextant,
            pixels: None,
            grid: (1, 1),
            resized: false,
            #[cfg(feature = "profile")]
            stages: Vec::new(),
        };
        stats(&run).sends.unwrap()
    }

    /// Frames that each come a little late add up to the slots they miss.
    #[test]
    fn late_frames_are_dropped_frames() {
        let steady = sends_at((0..31).map(|n| n * 100 / 3));
        assert_eq!(steady.dropped, Some(0));
        assert!(
            (steady.per_second - 30.0).abs() < 0.01,
            "{}",
            steady.per_second
        );
        let slow = sends_at((0..31).map(|n| n * 40));
        assert_eq!(slow.dropped, Some(6), "30 frames over 1.2 s at 30 a second");
        assert!((slow.per_second - 25.0).abs() < 0.01, "{}", slow.per_second);
        let gap = sends_at((0..31).map(|n| n * 100 / 3 + 100 * (n / 20)));
        assert_eq!(gap.dropped, Some(3), "one gap of 0.1 s");
        assert_eq!(gap.interval[1], 133.0, "the gap is the longest interval");
    }

    /// Sends that come close together after a stall do not make up for the slot it left
    /// empty.
    #[test]
    fn a_stall_is_a_dropped_frame_after_close_sends() {
        let stall = sends_at([10, 80, 84, 120]);
        assert_eq!(stall.dropped, Some(1));
        assert_eq!(stall.interval[1], 70.0);
    }

    /// A stall between the warm-up and the first measured frame is measured too.
    #[test]
    fn a_stall_before_the_first_measured_frame_counts() {
        let stall = sends_after(Some(0), [500, 533, 567, 600]);
        assert_eq!(stall.dropped, Some(14));
        assert_eq!(stall.interval[1], 500.0);
    }

    /// A send exactly half way between two slots fills the later one, whatever the
    /// numbers.
    #[test]
    fn a_send_half_way_fills_the_later_slot() {
        assert_eq!(sends_at([0, 50]).dropped, Some(1));
        assert_eq!(sends_at([0, 250]).dropped, Some(7));
    }

    #[test]
    fn every_profile_has_its_name() {
        for name in NAMES {
            assert_eq!(profile(name).map(|p| p.name), Some(name));
        }
        assert_eq!(profile("fast"), None);
    }

    /// A headless benchmark measures every frame of both runs and gives each run one
    /// line of JSON, with no numbers for the sends it does not make.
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
            meter: Mode::Off,
            glyphs: Some(Glyphs::Sextant),
        };
        let report = run(&options).unwrap().unwrap();
        assert!(report.contains("glyphs    sextant\n"), "{report}");
        assert!(report.contains("frame 80x36 px"), "{report}");
        let lines: Vec<&str> = report
            .lines()
            .filter(|l| l.starts_with("{\"profile\":"))
            .collect();
        assert_eq!(lines.len(), 2, "{report}");
        // A timed build also gives each run's stages, over every measured frame.
        let staged = report.lines().filter(|l| l.starts_with("{\"run\":"));
        for (line, run) in staged.zip(["cap30", "uncapped"]) {
            let head = format!("{{\"run\":\"{run}\",\"profile\":{{\"frames\":20,");
            assert!(line.starts_with(&head), "{line}");
        }
        let staged = report
            .lines()
            .filter(|l| l.starts_with("{\"run\":"))
            .count();
        assert_eq!(staged, if cfg!(feature = "profile") { 2 } else { 0 });
        assert!(lines[0].contains("\"run\":\"cap30\""), "{}", lines[0]);
        assert!(lines[1].contains("\"run\":\"uncapped\""), "{}", lines[1]);
        for line in &lines {
            assert!(line.contains("\"columns\":40,\"rows\":12,"), "{line}");
            assert!(line.contains("\"frames\":20,"), "{line}");
            assert!(!line.contains("\"encoded_per_second\":null"), "{line}");
            for key in [
                "sent_per_second",
                "interval_ms_max",
                "dropped",
                "write_ms_mean",
            ] {
                assert!(line.contains(&format!("\"{key}\":null")), "{key}: {line}");
            }
        }
        assert!(report.contains("frames encoded per second"), "{report}");
        assert!(!report.contains("frames sent per second"), "{report}");
    }
}
