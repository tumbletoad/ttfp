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

use ttfp::frame::{Frame, Glyphs};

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

/// One frame as it was written.
pub struct Shown<'a> {
    /// When the frame was due, and when it began, after the wait.
    pub due: Instant,
    pub woke: Instant,
    /// When its write finished.
    pub done: Instant,
    pub rate: Rate,
    pub bytes: usize,
    pub frame: &'a Frame,
    pub grid: (usize, usize),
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
    /// Per frame, the time and calls of each stage since the frame before.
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

    pub fn frame(&mut self, shown: Shown) {
        let size = Size {
            frame: self.done.len(),
            cells: shown.frame.cells(),
            glyphs: shown.frame.glyphs(),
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
        self.done.push(shown.done - self.began);
        self.busy.push(shown.done - shown.woke);
        self.rates.push(shown.rate);
        self.bytes.push(shown.bytes);
        #[cfg(feature = "profile")]
        self.stages.push(ttfp::profile::take());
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
        #[allow(unused_mut)]
        let mut fields = vec![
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
        #[cfg(feature = "profile")]
        fields.push(("profile", self.profile()));
        let lines: Vec<String> = fields
            .iter()
            .map(|(key, value)| format!("\"{key}\":{value}"))
            .collect();
        format!("{{\n{}\n}}\n", lines.join(",\n"))
    }
}

#[cfg(feature = "profile")]
impl Record {
    /// Each stage's time per frame, how its stages add up to the span that encloses them,
    /// and, if asked, each stage's time in every frame. Frames from the second on: the
    /// first has no frame before it, and its tallies hold the start.
    fn profile(&self) -> String {
        use ttfp::profile::STAGES;
        let frames = self.stages.len().saturating_sub(1);
        let stages = self.stages.get(1..).unwrap_or_default();
        let intervals: Vec<f64> = self
            .done
            .windows(2)
            .map(|w| bench::ms(w[1] - w[0]))
            .collect();
        let wall: f64 = intervals.iter().sum();
        let ms = |nanos: u64| nanos as f64 / 1e6;
        let per_frame = |i: usize| -> Vec<f64> { stages.iter().map(|f| ms(f[i].nanos)).collect() };
        let total = |i: usize| -> f64 { per_frame(i).iter().sum() };
        let rows = STAGES.iter().enumerate().map(|(i, (name, parent))| {
            let times = bench::sorted(per_frame(i));
            let p = |q| number(bench::percentile(&times, q));
            let calls: u64 = stages.iter().map(|f| f[i].calls).sum();
            let sum: f64 = times.iter().sum();
            format!(
                "{{\"stage\":{},\"parent\":{},\"calls\":{calls},\"mean_ms\":{},\"p50_ms\":{},\"p95_ms\":{},\"p99_ms\":{},\"max_ms\":{},\"share\":{}}}",
                text(name),
                parent.map_or("null".into(), |p| text(STAGES[p as usize].0)),
                number(sum / frames.max(1) as f64),
                p(0.5),
                p(0.95),
                p(0.99),
                p(1.0),
                number(sum / wall),
            )
        });
        // The frame encloses the stages with no parent; every other span is a stage.
        let parents = std::iter::once(None).chain(
            STAGES
                .iter()
                .enumerate()
                .filter(|(i, _)| {
                    STAGES
                        .iter()
                        .any(|(_, p)| p.map(|p| p as usize) == Some(*i))
                })
                .map(|(i, _)| Some(i)),
        );
        let spans = parents.map(|parent| {
            let (name, span) = match parent {
                None => ("frame", wall),
                Some(i) => (STAGES[i].0, total(i)),
            };
            let children: f64 = (0..STAGES.len())
                .filter(|&c| STAGES[c].1.map(|p| p as usize) == parent)
                .map(total)
                .sum();
            format!(
                "{{\"span\":{},\"span_ms\":{},\"children_ms\":{},\"untimed\":{}}}",
                text(name),
                number(span),
                number(children),
                number((span - children) / span),
            )
        });
        let trace = match self.trace {
            true => {
                let lists = STAGES.iter().enumerate().map(|(i, (name, _))| {
                    let times: Vec<String> = per_frame(i).into_iter().map(number).collect();
                    format!("{}:[{}]", text(name), times.join(","))
                });
                format!("{{{}}}", lists.collect::<Vec<_>>().join(","))
            }
            false => "null".into(),
        };
        let list = |items: Vec<String>| format!("[{}]", items.join(","));
        object(&[
            ("frames", frames.to_string()),
            ("stages", list(rows.collect())),
            ("spans", list(spans.collect())),
            ("trace", trace),
        ])
    }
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
        let frame = Frame::new(8, 8);
        let began = record.began;
        let done = [0, 17, 33, 67, 83, 183, 200, 250];
        let rates = [Rate::Sixty; 7].into_iter().chain([Rate::Thirty]);
        for (&ms, rate) in done.iter().zip(rates) {
            let done = began + Duration::from_millis(ms + 5);
            record.frame(Shown {
                due: done,
                woke: done,
                done,
                rate,
                bytes: 10,
                frame: &frame,
                grid: (4, 4),
            });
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
