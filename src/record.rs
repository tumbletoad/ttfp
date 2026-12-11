//! `--record`: how a normal run went, frame by frame, written as one JSON file when the run
//! ends. It only watches. The run burns, paces and draws as it does without it.
//!
//! A frame is late when its write ends after the next frame was due, as the pace counts it,
//! and each whole period past its own due time is a frame dropped. The benchmark's slot
//! rule, [`bench::missed`], is given beside them, and miscounts here: it lays its slots
//! from the first frame, and frames that drift half a period off that grid fall into the
//! next slot and back with a jitter far smaller than a period, which counts drops that
//! never happened.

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
}

impl Record {
    /// Starts the record of a run from `controls`, now.
    pub fn new(controls: &Controls) -> Record {
        let unix_ms = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .map_or(0, |d| d.as_millis());
        Record {
            began: Instant::now(),
            unix_ms,
            cpu: Cpu::now(),
            setup: Setup::now(),
            start: settings(controls),
            due: Vec::new(),
            done: Vec::new(),
            busy: Vec::new(),
            rates: Vec::new(),
            bytes: Vec::new(),
            sizes: Vec::new(),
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
        let missed = missed(&self.due, &self.done, &self.rates);
        let slots = slot_missed(&self.done, &self.rates);
        let late = |missed: &[usize]| missed.iter().filter(|&&m| m > 0).count().to_string();
        let dropped = |missed: &[usize]| missed.iter().sum::<usize>().to_string();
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
            ("late", late(&missed)),
            ("dropped", dropped(&missed)),
            ("slot_late", late(&slots)),
            ("slot_dropped", dropped(&slots)),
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
        format!("{{\n{}\n}}\n", lines.join(",\n"))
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
/// as doubles, which do not keep every 64-bit seed.
fn settings(controls: &Controls) -> String {
    let s = &controls.settings;
    let p = &s.params;
    object(&[
        ("seed", text(&controls.seed.to_string())),
        ("intensity", number(p.intensity.into())),
        ("spread", number(p.spread.into())),
        ("draft", number(p.draft.into())),
        ("chimney", number(p.chimney.into())),
        ("sparks", number(p.sparks.into())),
        ("fps", text(fps_name(s.fps))),
        ("glyphs", text(glyphs_name(s.glyphs))),
        ("meter", text(s.meter.name())),
    ])
}

/// The frames each frame dropped: the whole periods at its rate from when it was due to the
/// end of its write. The pace starts its schedule over from a late frame, so the frame
/// after it does not count them again.
fn missed(due: &[Duration], done: &[Duration], rates: &[Rate]) -> Vec<usize> {
    let periods = |((due, done), rate): ((&Duration, &Duration), &Rate)| {
        (done.saturating_sub(*due).as_nanos() / rate.period().as_nanos()) as usize
    };
    due.iter().zip(done).zip(rates).map(periods).collect()
}

/// The slots each frame left empty before it, by the benchmark's slot rule at its own
/// rate. A run of frames at one rate counts from the frame before it.
fn slot_missed(done: &[Duration], rates: &[Rate]) -> Vec<usize> {
    let mut missed = vec![0; done.len()];
    let mut start = 0;
    while start < done.len() {
        let rate = rates[start];
        let end = (start..done.len())
            .find(|&i| rates[i] != rate)
            .unwrap_or(done.len());
        let from = start.saturating_sub(1);
        let since: Vec<Duration> = done[from..end].iter().map(|&t| t - done[from]).collect();
        let first = end - since.len() + 1;
        for (i, m) in bench::missed(&since, rate.fps()).enumerate() {
            missed[first + i] = m;
        }
        start = end;
    }
    missed
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(ms: &[u64]) -> Vec<Duration> {
        ms.iter().map(|&ms| Duration::from_millis(ms)).collect()
    }

    /// A frame written after the next was due dropped one, and a stall as many as the
    /// periods it lasted. The pace's schedule starts again from a late frame.
    #[test]
    fn a_frame_drops_the_periods_it_runs_past_its_due_time() {
        let due = at(&[0, 17, 33, 50, 117, 133]);
        let done = at(&[8, 25, 41, 117, 125, 141]);
        let missed = missed(&due, &done, &[Rate::Sixty; 6]);
        assert_eq!(missed, [0, 0, 0, 4, 0, 0]);
    }

    /// Frames that run a little past half a period count nothing, wherever they fall
    /// against the slots of the first frame.
    #[test]
    fn jitter_short_of_a_period_drops_nothing() {
        let due: Vec<Duration> = (0..60).map(|n| Duration::from_micros(16_667 * n)).collect();
        // The first frame is quick, and the rest sit half a period after its slots.
        let busy = |n: u64| match n {
            0 => Duration::from_millis(1),
            n if n % 2 == 0 => Duration::from_micros(8_500),
            _ => Duration::from_micros(10_000),
        };
        let done: Vec<Duration> = (0..60).map(|n| due[n as usize] + busy(n)).collect();
        let done_from_first: Vec<Duration> = done.iter().map(|&t| t - done[0]).collect();
        assert_eq!(missed(&due, &done, &[Rate::Sixty; 60]), [0; 60]);
        let slots = slot_missed(&done_from_first, &[Rate::Sixty; 60]);
        assert!(
            slots.iter().sum::<usize>() > 0,
            "the slot rule counts drops here"
        );
    }

    /// A frame late by more than half a period skips its slot, and a stall skips many.
    #[test]
    fn late_frames_skip_slots() {
        let done = at(&[0, 17, 33, 67, 83, 183]);
        let missed = slot_missed(&done, &[Rate::Sixty; 6]);
        assert_eq!(missed, [0, 0, 0, 1, 0, 5]);
    }

    /// After a change of rate the slots are those of the new rate, counted from the last
    /// frame at the old one.
    #[test]
    fn a_new_rate_counts_its_own_slots() {
        let done = at(&[0, 17, 33, 67, 100, 167, 200]);
        let rates = [
            Rate::Sixty,
            Rate::Sixty,
            Rate::Sixty,
            Rate::Thirty,
            Rate::Thirty,
            Rate::Thirty,
            Rate::Thirty,
        ];
        assert_eq!(slot_missed(&done, &rates), [0, 0, 0, 0, 0, 1, 0]);
    }
}
