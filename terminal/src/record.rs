//! `--record`: how a normal run went, frame by frame, written as one JSON file when the run
//! ends. It only watches. The run burns, paces and draws as it does without it.
//!
//! Late and dropped frames follow the benchmark's slot rule, [`bench::missed`]: a frame
//! that fills a later slot than the one after the frame before it is late, and the slots
//! it skipped are dropped. The slots of an interval are those of the rate that scheduled
//! it, the rate of the frame that begins it, and a run of intervals at one rate lays its
//! slots from the frame that begins the run.

use std::io;
use std::time::{Duration, Instant, SystemTime};

use ttfp::frame::Glyphs;
use ttfp::term::Sent;

use crate::bench::{self, Cpu, Setup, number, text};
use crate::controls::Controls;
use crate::pace::Rate;
use crate::settings::{fps_name, glyphs_name};

/// Names the shape of the file. A change to the shape changes it.
const SCHEMA: &str = "ttfp-record-1";

/// How a run ended.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Ended {
    Seconds,
    Frames,
    /// A key put the fire out.
    Quit,
    /// A signal or a closed window.
    Signal,
}

impl Ended {
    fn name(self) -> &'static str {
        match self {
            Ended::Seconds => "seconds",
            Ended::Frames => "frames",
            Ended::Quit => "quit",
            Ended::Signal => "signal",
        }
    }
}

/// One frame as it was handed over to be written.
pub struct Shown {
    /// When the frame was due, and when it began, after the wait.
    pub due: Instant,
    pub woke: Instant,
    pub rate: Rate,
    pub bytes: usize,
    pub cells: (usize, usize),
    pub glyphs: Glyphs,
    pub grid: (usize, usize),
    /// The time and calls of each stage since the frame before was handed over.
    #[cfg(feature = "profile")]
    pub stages: [ttfp::profile::Tally; ttfp::profile::COUNT],
}

/// The window and the fire's grid from a frame on.
struct Size {
    frame: usize,
    cells: (usize, usize),
    glyphs: Glyphs,
    grid: (usize, usize),
}

/// The run so far.
pub struct Record {
    began: Instant,
    unix_ms: u128,
    cpu: Cpu,
    setup: Setup,
    start: String,
    /// Per frame: when it was due and when its write ended, since `began`, the time from
    /// its wake to the end, its rate and its bytes.
    due: Vec<Duration>,
    done: Vec<Duration>,
    busy: Vec<Duration>,
    rates: Vec<Rate>,
    bytes: Vec<usize>,
    sizes: Vec<Size>,
    /// Per frame, the time and calls of each stage since the frame before. Its room is
    /// reserved for the frames a bounded run asks for, so only a run without
    /// `--seconds` or `--frames`, or one that outruns the room, allocates as it records.
    #[cfg(feature = "profile")]
    stages: Vec<[ttfp::profile::Tally; ttfp::profile::COUNT]>,
    /// Whether the record also holds each stage's time in every frame.
    #[cfg(feature = "profile")]
    trace: bool,
}

impl Record {
    /// Starts the record of a run from `controls`, now, with room for `frames`.
    pub fn new(controls: &Controls, frames: usize) -> Record {
        let unix_ms = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .map_or(0, |d| d.as_millis());
        Record {
            began: Instant::now(),
            unix_ms,
            cpu: Cpu::now(),
            setup: Setup::now(),
            start: settings(controls),
            due: Vec::with_capacity(frames),
            done: Vec::with_capacity(frames),
            busy: Vec::with_capacity(frames),
            rates: Vec::with_capacity(frames),
            bytes: Vec::with_capacity(frames),
            sizes: Vec::new(),
            #[cfg(feature = "profile")]
            stages: Vec::with_capacity(frames),
            #[cfg(feature = "profile")]
            trace: std::env::var_os("TTFP_TRACE").is_some(),
        }
    }

    /// Adds a frame, now that its write has ended as `sent` says.
    pub fn frame(&mut self, shown: Shown, sent: Sent) {
        let size = Size {
            frame: self.done.len(),
            cells: shown.cells,
            glyphs: shown.glyphs,
            grid: shown.grid,
        };
        let same = |last: &Size| {
            (last.cells, last.glyphs, last.grid) == (size.cells, size.glyphs, size.grid)
        };
        if !self.sizes.last().is_some_and(same) {
            self.sizes.push(size);
        }
        self.due
            .push(shown.due.saturating_duration_since(self.began));
        self.done.push(sent.done - self.began);
        self.busy.push(sent.done - shown.woke);
        self.rates.push(shown.rate);
        self.bytes.push(shown.bytes);
        #[cfg(feature = "profile")]
        {
            let mut stages = shown.stages;
            stages[ttfp::profile::Stage::Write as usize] = ttfp::profile::Tally {
                nanos: (sent.done - sent.began).as_nanos() as u64,
                calls: 1,
            };
            self.stages.push(stages);
        }
    }

    /// The record as JSON, once the run has ended as `ended` says, with `controls` as they
    /// were at the end. `asked` is the seconds and the frames the flags asked for.
    pub fn json(
        &self,
        controls: &Controls,
        ended: &io::Result<Ended>,
        asked: (Option<u64>, Option<u64>),
    ) -> String {
        let wall = self.began.elapsed();
        let cpu = Cpu::now().since(self.cpu);
        let setup = &self.setup;
        let (ended, errors) = match ended {
            Ok(ended) => (ended.name(), String::new()),
            Err(error) => ("error", text(&error.to_string())),
        };
        let optional = |n: Option<u64>| n.map_or("null".into(), |n| n.to_string());
        let ms = |d: &Duration| number(bench::ms(*d));
        let list = |values: Vec<String>| format!("[{}]", values.join(","));
        let pair = |(a, b): (usize, usize)| format!("[{a},{b}]");
        let sizes = self.sizes.iter().map(|s| {
            let (w, h) = s.glyphs.cell();
            format!(
                "{{\"frame\":{},\"cells\":{},\"glyphs\":{},\"pixels\":{},\"grid\":{}}}",
                s.frame,
                pair(s.cells),
                text(s.glyphs.name()),
                pair((s.cells.0 * w, s.cells.1 * h)),
                pair(s.grid),
            )
        });
        let missed = missed(&self.done, &self.rates);
        let frames = [
            ("due_ms", list(self.due.iter().map(ms).collect())),
            ("done_ms", list(self.done.iter().map(ms).collect())),
            ("busy_ms", list(self.busy.iter().map(ms).collect())),
            (
                "fps",
                list(self.rates.iter().map(|r| r.fps().to_string()).collect()),
            ),
            (
                "steps",
                list(self.rates.iter().map(|r| r.steps().to_string()).collect()),
            ),
            (
                "bytes",
                list(self.bytes.iter().map(usize::to_string).collect()),
            ),
            (
                "missed",
                list(missed.iter().map(usize::to_string).collect()),
            ),
        ];
        let span = match (self.done.first(), self.done.last()) {
            (Some(&first), Some(&last)) => last - first,
            _ => Duration::ZERO,
        };
        let spread = |times: Vec<f64>| {
            let times = bench::sorted(times);
            let p = |q| number(bench::percentile(&times, q));
            format!(
                "{{\"p50\":{},\"p95\":{},\"p99\":{},\"max\":{}}}",
                p(0.5),
                p(0.95),
                p(0.99),
                p(1.0)
            )
        };
        let intervals = self.done.windows(2).map(|w| bench::ms(w[1] - w[0]));
        let total: usize = self.bytes.iter().sum();
        let summary = [
            ("frames", self.done.len().to_string()),
            ("span_s", number(span.as_secs_f64())),
            (
                "fps",
                number((self.done.len() as f64 - 1.0) / span.as_secs_f64()),
            ),
            (
                "late",
                missed.iter().filter(|&&m| m > 0).count().to_string(),
            ),
            ("dropped", missed.iter().sum::<usize>().to_string()),
            ("interval_ms", spread(intervals.collect())),
            (
                "busy_ms",
                spread(self.busy.iter().map(|d| bench::ms(*d)).collect()),
            ),
            ("bytes_total", total.to_string()),
            (
                "bytes_mean",
                number(total as f64 / self.bytes.len().max(1) as f64),
            ),
            (
                "bytes_max",
                self.bytes.iter().max().copied().unwrap_or(0).to_string(),
            ),
            ("wall_s", number(wall.as_secs_f64())),
            ("cpu_user_s", number(cpu.user.as_secs_f64())),
            ("cpu_system_s", number(cpu.system.as_secs_f64())),
            (
                "cpu_share",
                number(cpu.total().as_secs_f64() / wall.as_secs_f64()),
            ),
        ];
        let (version, commit) = setup
            .version
            .split_once(' ')
            .unwrap_or((&setup.version, ""));
        let fields = [
            ("schema", text(SCHEMA)),
            ("version", text(version)),
            ("commit", text(commit)),
            ("os", text(&setup.os)),
            ("processor", text(&setup.processor)),
            ("cores", setup.cores.to_string()),
            ("term_program", text(&setup.term_program)),
            ("term_program_version", text(&setup.term_version)),
            ("term", text(&setup.term)),
            ("started_unix_ms", self.unix_ms.to_string()),
            ("seconds", optional(asked.0)),
            ("frames_asked", optional(asked.1)),
            ("ended", text(ended)),
            ("errors", format!("[{errors}]")),
            ("start", self.start.clone()),
            ("end", settings(controls)),
            ("sizes", list(sizes.collect())),
            ("frames", object(&frames)),
            ("summary", object(&summary)),
        ];
        let lines: Vec<String> = fields
            .iter()
            .map(|(key, value)| format!("\"{key}\":{value}"))
            .collect();
        #[cfg(feature = "profile")]
        let lines = {
            let gaps: Vec<Duration> = self.done.windows(2).map(|w| w[1] - w[0]).collect();
            let profile = profile(&self.stages, &gaps, self.trace);
            let mut lines = lines;
            lines.push(format!("\"profile\":{profile}"));
            lines
        };
        format!("{{\n{}\n}}\n", lines.join(",\n"))
    }
}

/// One stage over the frames of a run, times in milliseconds.
#[cfg(feature = "profile")]
#[derive(Debug, PartialEq)]
pub struct Row {
    /// The frames it ran in, and those it did not.
    pub frames: usize,
    pub idle: usize,
    pub calls: u64,
    /// Its time per frame, over every frame, so a stage's children add up to it.
    pub mean: f64,
    /// Nearest-rank percentiles and the most of its time in a frame, over the frames it
    /// ran in.
    pub p50: f64,
    pub p95: f64,
    pub p99: f64,
    pub max: f64,
    /// Its time in the frames with an interval before them, over those intervals.
    pub share: f64,
}

/// Each stage's [`Row`], from the tallies of each frame and the intervals between the
/// ends of the frames: `intervals[i]` ends frame `i + 1`, and the first frame has none.
#[cfg(feature = "profile")]
pub fn rows(
    stages: &[[ttfp::profile::Tally; ttfp::profile::COUNT]],
    intervals: &[Duration],
) -> Vec<Row> {
    let wall: f64 = intervals.iter().map(|d| bench::ms(*d)).sum();
    let paced = stages.get(1..).unwrap_or_default();
    (0..ttfp::profile::COUNT)
        .map(|i| {
            let ran: Vec<f64> = stages
                .iter()
                .filter(|f| f[i].calls > 0)
                .map(|f| nanos_ms(f[i].nanos))
                .collect();
            let all: u64 = stages.iter().map(|f| f[i].nanos).sum();
            let ran = bench::sorted(ran);
            let p = |q| bench::percentile(&ran, q);
            Row {
                frames: ran.len(),
                idle: stages.len() - ran.len(),
                calls: stages.iter().map(|f| f[i].calls).sum(),
                mean: nanos_ms(all) / stages.len() as f64,
                p50: p(0.5),
                p95: p(0.95),
                p99: p(0.99),
                max: p(1.0),
                share: paced.iter().map(|f| nanos_ms(f[i].nanos)).sum::<f64>() / wall,
            }
        })
        .collect()
}

#[cfg(feature = "profile")]
fn nanos_ms(nanos: u64) -> f64 {
    nanos as f64 / 1e6
}

/// A time in milliseconds or a ratio, as a JSON number to the nanosecond, or null.
#[cfg(feature = "profile")]
fn fine(v: f64) -> String {
    match v.is_finite() {
        true => format!("{v:.6}"),
        false => "null".into(),
    }
}

/// The stages of a run as JSON: each stage's [`Row`], how the stages under each span add
/// up to it, and, with `trace`, each stage's nanoseconds in every frame beside the
/// intervals. The frame is the span of the stages with no parent, over the intervals.
#[cfg(feature = "profile")]
pub fn profile(
    stages: &[[ttfp::profile::Tally; ttfp::profile::COUNT]],
    intervals: &[Duration],
    trace: bool,
) -> String {
    use ttfp::profile::STAGES;
    let rows = rows(stages, intervals);
    let wall: f64 = intervals.iter().map(|d| bench::ms(*d)).sum();
    let paced = stages.get(1..).unwrap_or_default();
    let total = |i: usize, frames: &[[ttfp::profile::Tally; ttfp::profile::COUNT]]| {
        nanos_ms(frames.iter().map(|f| f[i].nanos).sum())
    };
    let parent = |i: usize| STAGES[i].1.map(|p| p as usize);
    let list = |items: Vec<String>| format!("[{}]", items.join(","));
    let lines = rows.iter().zip(STAGES).map(|(r, (name, up))| {
        format!(
            "{{\"stage\":{},\"parent\":{},\"frames\":{},\"idle\":{},\"calls\":{},\"mean_ms\":{},\"p50_ms\":{},\"p95_ms\":{},\"p99_ms\":{},\"max_ms\":{},\"share\":{}}}",
            text(name),
            up.map_or("null".into(), |p| text(STAGES[p as usize].0)),
            r.frames,
            r.idle,
            r.calls,
            fine(r.mean),
            fine(r.p50),
            fine(r.p95),
            fine(r.p99),
            fine(r.max),
            fine(r.share),
        )
    });
    // The frame encloses the stages with no parent, over the frames with an interval.
    let parents = std::iter::once(None).chain(
        (0..STAGES.len())
            .filter(|&i| (0..STAGES.len()).any(|c| parent(c) == Some(i)))
            .map(Some),
    );
    let spans = parents.map(|span| {
        let (name, frames, time) = match span {
            None => ("frame", paced, wall),
            Some(i) => (STAGES[i].0, stages, total(i, stages)),
        };
        let children: f64 = (0..STAGES.len())
            .filter(|&c| parent(c) == span)
            .map(|c| total(c, frames))
            .sum();
        format!(
            "{{\"span\":{},\"span_ms\":{},\"children_ms\":{},\"untimed\":{}}}",
            text(name),
            fine(time),
            fine(children),
            fine((time - children) / time),
        )
    });
    let trace = match trace {
        true => {
            let gaps = std::iter::once("null".to_string())
                .chain(intervals.iter().map(|d| d.as_nanos().to_string()));
            let lists = STAGES.iter().enumerate().map(|(i, (name, _))| {
                let times = stages.iter().map(|f| f[i].nanos.to_string()).collect();
                format!("{}:{}", text(name), list(times))
            });
            let lists =
                std::iter::once(format!("\"interval_ns\":{}", list(gaps.collect()))).chain(lists);
            format!("{{{}}}", lists.collect::<Vec<_>>().join(","))
        }
        false => "null".into(),
    };
    object(&[
        ("frames", stages.len().to_string()),
        // One frame has no interval, so no wall time to share.
        (
            "wall_ms",
            match intervals.is_empty() {
                true => "null".into(),
                false => fine(wall),
            },
        ),
        ("stages", list(lines.collect())),
        ("spans", list(spans.collect())),
        ("trace", trace),
    ])
}

fn object(fields: &[(&str, String)]) -> String {
    let fields: Vec<String> = fields
        .iter()
        .map(|(key, value)| format!("\"{key}\":{value}"))
        .collect();
    format!("{{{}}}", fields.join(","))
}

/// The seed and the settings, as JSON. The seed is a string: a JSON reader may hold numbers
/// as doubles, which do not keep every 64-bit seed. A knob is written in the fewest digits
/// that read back as the same `f32`, so a run can be repeated from its record.
fn settings(controls: &Controls) -> String {
    let s = &controls.settings;
    let p = &s.params;
    let knob = |v: f32| match v.is_finite() {
        true => v.to_string(),
        false => "null".into(),
    };
    object(&[
        ("seed", text(&controls.seed.to_string())),
        ("intensity", knob(p.intensity)),
        ("spread", knob(p.spread)),
        ("draft", knob(p.draft)),
        ("chimney", knob(p.chimney)),
        ("sparks", knob(p.sparks)),
        ("fps", text(fps_name(s.fps))),
        ("glyphs", text(glyphs_name(s.glyphs))),
        ("meter", text(s.meter.name())),
    ])
}

/// The slots each frame left empty before it, by the benchmark's slot rule. The interval
/// before a frame counts in slots of the rate that scheduled it, the rate of the frame
/// before, and a run of intervals at one rate counts from the frame that begins it.
fn missed(done: &[Duration], rates: &[Rate]) -> Vec<usize> {
    let mut missed = vec![0; done.len()];
    let mut from = 0;
    while from + 1 < done.len() {
        let rate = rates[from];
        let end = (from + 1..done.len() - 1)
            .find(|&i| rates[i] != rate)
            .unwrap_or(done.len() - 1);
        let since: Vec<Duration> = done[from..=end].iter().map(|&t| t - done[from]).collect();
        for (i, m) in bench::missed(&since, rate.fps()).enumerate() {
            missed[from + 1 + i] = m;
        }
        from = end;
    }
    missed
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::args;
    use crate::settings::Settings;

    /// Four frames of a stage at 1 to 4 ms, two calls each, and a fifth without it,
    /// with 10 ms between the ends of the frames.
    #[cfg(feature = "profile")]
    fn tallied() -> Vec<[ttfp::profile::Tally; ttfp::profile::COUNT]> {
        use ttfp::profile::{COUNT, Stage, Tally};
        let mut stages = vec![[Tally::default(); COUNT]; 5];
        for (frame, ms) in stages.iter_mut().zip(1..=4) {
            frame[Stage::Emit as usize] = Tally {
                nanos: ms * 1_000_000,
                calls: 2,
            };
        }
        stages
    }

    /// The statistics of a stage: its mean over every frame, nearest-rank percentiles and
    /// the most over the frames it ran in, and its share of the intervals, which the
    /// first frame has none of.
    #[cfg(feature = "profile")]
    #[test]
    fn the_stage_statistics_follow_the_tallies() {
        let rows = rows(&tallied(), &at(&[10, 10, 10, 10]));
        let emit = &rows[ttfp::profile::Stage::Emit as usize];
        assert_eq!(
            *emit,
            Row {
                frames: 4,
                idle: 1,
                calls: 8,
                mean: 2.0,
                p50: 2.0,
                p95: 4.0,
                p99: 4.0,
                max: 4.0,
                share: (2.0 + 3.0 + 4.0) / 40.0,
            }
        );
        let wait = &rows[ttfp::profile::Stage::Wait as usize];
        assert_eq!((wait.frames, wait.idle, wait.mean), (0, 5, 0.0));
        assert!(wait.p50.is_nan() && wait.max.is_nan());
    }

    /// The trace holds each stage's nanoseconds in every frame, the first frame's too,
    /// in line with the intervals, of which the first frame has none.
    #[cfg(feature = "profile")]
    #[test]
    fn the_trace_lines_up_with_the_frames() {
        let json = profile(&tallied(), &at(&[10, 10, 10, 10]), true);
        let interval = "\"interval_ns\":[null,10000000,10000000,10000000,10000000]";
        assert!(json.contains(interval), "{json}");
        let emit = "\"render.emit\":[1000000,2000000,3000000,4000000,0]";
        assert!(json.contains(emit), "{json}");
        let one = profile(&tallied()[..1], &[], true);
        assert!(one.contains("\"frames\":1,\"wall_ms\":null,"), "{one}");
        assert!(one.contains("\"interval_ns\":[null],"), "{one}");
        assert!(one.contains("\"render.emit\":[1000000]"), "{one}");
        let emit = one.split("{\"stage\":\"render.emit\"").nth(1).unwrap();
        assert!(emit.contains("\"mean_ms\":1.000000,"), "{emit}");
        assert!(
            emit.split('}').next().unwrap().ends_with("\"share\":null"),
            "{emit}"
        );
    }

    fn at(ms: &[u64]) -> Vec<Duration> {
        ms.iter().map(|&ms| Duration::from_millis(ms)).collect()
    }

    /// A frame late by more than half a period skips its slot, and a stall skips many.
    #[test]
    fn late_frames_skip_slots() {
        let done = at(&[0, 17, 33, 67, 83, 183]);
        assert_eq!(missed(&done, &[Rate::Sixty; 6]), [0, 0, 0, 1, 0, 5]);
    }

    /// After a change of rate the slots are those of the new rate, counted from the last
    /// frame at the old one.
    #[test]
    fn a_new_rate_counts_its_own_slots() {
        use Rate::{Sixty, Thirty};
        let done = at(&[0, 17, 33, 50, 83, 150, 183]);
        let rates = [Sixty, Sixty, Sixty, Thirty, Thirty, Thirty, Thirty];
        assert_eq!(missed(&done, &rates), [0, 0, 0, 0, 0, 1, 0]);
    }

    /// The first frame at a faster rate comes one period of the slower rate after the
    /// frame before, as the pace scheduled it, and drops nothing.
    #[test]
    fn a_frame_on_time_at_a_faster_rate_drops_nothing() {
        use Rate::{Thirty, Twenty};
        let done = at(&[0, 50, 100, 150, 183, 217]);
        let rates = [Twenty, Twenty, Twenty, Thirty, Thirty, Thirty];
        assert_eq!(missed(&done, &rates), [0; 6]);
    }

    /// The record's frames add up to its summary: the frames each dropped to the frames
    /// dropped, and those that dropped any to the late ones.
    #[test]
    fn the_frames_add_up_to_the_summary() {
        let controls = Controls::new(Settings::default(), 1);
        let mut record = Record::new(&controls, 8);
        let began = record.began;
        let done = [0, 17, 33, 67, 83, 183, 200, 250];
        let rates = [Rate::Sixty; 7].into_iter().chain([Rate::Thirty]);
        for (&ms, rate) in done.iter().zip(rates) {
            let done = began + Duration::from_millis(ms + 5);
            let shown = Shown {
                due: done,
                woke: done,
                rate,
                bytes: 10,
                cells: (4, 2),
                glyphs: Glyphs::Half,
                grid: (4, 4),
                #[cfg(feature = "profile")]
                stages: [Default::default(); ttfp::profile::COUNT],
            };
            let sent = Sent {
                bytes: 10,
                began: done,
                done,
            };
            record.frame(shown, sent);
        }
        let json = record.json(&controls, &Ok(Ended::Frames), (None, None));
        let field = |key: &str| {
            json.split(&format!("\"{key}\":"))
                .nth(1)
                .unwrap()
                .to_string()
        };
        let missed = field("missed");
        let missed: Vec<usize> = missed[1..missed.find(']').unwrap()]
            .split(',')
            .map(|m| m.parse().unwrap())
            .collect();
        let number = |key: &str| {
            field(key)
                .split(',')
                .next()
                .unwrap()
                .parse::<usize>()
                .unwrap()
        };
        assert_eq!(missed, [0, 0, 0, 1, 0, 5, 0, 2]);
        assert_eq!(number("dropped"), missed.iter().sum::<usize>());
        assert_eq!(number("late"), missed.iter().filter(|&&m| m > 0).count());
    }

    /// A knob a flag sets to more decimals than three is recorded as the value the fire
    /// burns with.
    #[test]
    fn the_knobs_are_recorded_as_they_burn() {
        let flags = ["--draft", "0.12345", "--chimney", "0.3333333"];
        let Ok(args::Command::Run(options)) =
            args::parse(flags.map(std::ffi::OsString::from), Settings::default())
        else {
            panic!("flags rejected");
        };
        let json = settings(&Controls::new(options.settings, 1));
        let value = |key: &str| -> f32 {
            let v = json.split(&format!("\"{key}\":")).nth(1).unwrap();
            v[..v.find(',').unwrap()].parse().unwrap()
        };
        let p = options.settings.params;
        assert_eq!(
            (value("draft"), value("chimney")),
            (p.draft, p.chimney),
            "{json}"
        );
    }
}
