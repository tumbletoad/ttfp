//! When frames come and how far each one steps the fire. A frame comes every 1, 2 or 3
//! of the fire's steps, 60, 30 or 20 times a second, and steps the fire by exactly that
//! many, so the fire moves the same between any two frames. On auto the rate is the
//! fastest the machine keeps up.

use std::time::{Duration, Instant};

use ttfp::fire::STEPS_PER_SECOND;

/// A frame rate: a frame every so many of the fire's steps.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rate {
    Sixty = 1,
    Thirty = 2,
    Twenty = 3,
}

impl Rate {
    /// From the fastest to the slowest.
    pub const ALL: [Rate; 3] = [Rate::Sixty, Rate::Thirty, Rate::Twenty];

    /// The fire's steps in each frame.
    pub const fn steps(self) -> u32 {
        self as u32
    }

    pub fn fps(self) -> u32 {
        STEPS_PER_SECOND / self.steps()
    }

    pub fn period(self) -> Duration {
        Duration::from_secs(1) * self.steps() / STEPS_PER_SECOND
    }

    fn faster(self) -> Option<Rate> {
        Rate::ALL
            .into_iter()
            .rev()
            .find(|r| r.steps() < self.steps())
    }

    fn slower(self) -> Option<Rate> {
        Rate::ALL.into_iter().find(|r| r.steps() > self.steps())
    }

    /// When auto steps down from this rate: after this many seconds in a row that lost
    /// more than this share of their time, all told, to late frames. From 60 that is a
    /// second below 54 frames a second. From 30 it is 3 s that average below 25, because
    /// 20 moves less evenly than 30 with a few frames dropped, and a passing slow second
    /// would hold it there for long.
    fn strain(self) -> (usize, f32) {
        match self {
            Rate::Sixty => (1, 0.1),
            Rate::Thirty | Rate::Twenty => (3, 1.0 / 6.0),
        }
    }
}

/// Auto judges the frames of each second on their own.
const VERDICT: Duration = Duration::from_secs(1);
/// It steps up after `HOLD` seconds in a row in which at most `TIGHT` of the frames would
/// have taken more than `ROOM` of a frame at the faster rate. Those frames would lose at
/// most `TIGHT` of the time there, short of what steps down, as `Rate::strain` gives it.
const ROOM: f32 = 0.75;
const TIGHT: f32 = 0.05;
const HOLD: u32 = 3;
/// A step up undone by seconds that began within its hold doubles the hold, up to this.
/// A machine that keeps the faster rate only for a moment so tries it 6 times, then once
/// in 192 s, for a second at 60 or 3 s at 30 each time. That bounds the swing and does
/// not rule it out: a load that changes more slowly than the hold can still swing it.
const MOST_HOLD: u32 = 192;

/// The clock of the frame loop: when the next frame is due, and at what rate.
pub struct Pace {
    rate: Rate,
    /// The next frame's slot, and when it is due: then, or later while the write under
    /// way holds it.
    slot: Instant,
    due: Instant,
    /// When the last frame was handed over to be written, and the time the last write
    /// took from there, beside the work.
    handed: Instant,
    write: Duration,
    /// On auto, what the frames say about the rate. `None` at a fixed rate.
    auto: Option<Auto>,
}

impl Pace {
    /// Frames at `fps`, or on auto from 60 frames a second, the first due at `now`.
    pub fn new(fps: Option<Rate>, now: Instant) -> Pace {
        Pace {
            rate: fps.unwrap_or(Rate::Sixty),
            slot: now,
            due: now,
            handed: now,
            write: Duration::ZERO,
            auto: fps.is_none().then(|| Auto::new(now)),
        }
    }

    /// Goes on at `fps`, or on auto, if the settings changed it. The next frame stays due
    /// when it was.
    pub fn set(&mut self, fps: Option<Rate>, now: Instant) {
        let asked = match self.auto {
            Some(_) => None,
            None => Some(self.rate),
        };
        if fps != asked {
            *self = Pace {
                slot: self.slot,
                due: self.due,
                handed: self.handed,
                write: self.write,
                ..Pace::new(fps, now)
            };
        }
    }

    pub fn due(&self) -> Instant {
        self.due
    }

    /// The rate frames come at now.
    pub fn rate(&self) -> Rate {
        self.rate
    }

    /// The fire's steps in a frame at `now`, or `None` before the next frame is due.
    pub fn frame(&self, now: Instant) -> Option<u32> {
        (now >= self.due).then_some(self.rate.steps())
    }

    /// Schedules the frame after the one that was due, which spent `step` in the fire and
    /// was handed over to be written at `handed`, `waited` of that only for the write
    /// before its own to end. Where the loop writes its own frames, a frame is handed over
    /// once it is written.
    ///
    /// The next frame's slot is one period after this one was due. A frame handed over
    /// past that is late: the next slot is at once and the schedule starts again from
    /// there, so frames never bunch up to make up for it, and the fire falls behind by
    /// that much. A write that takes longer than the work on a frame holds the next frame
    /// past its slot, until it would be ready as the write ends. Begun sooner it would
    /// only wait, and show an older fire and older keys.
    ///
    /// On auto, the frames with `counted` set tell the rate: not those that drew a new
    /// window size, which cost more than the frames that follow.
    pub fn sent(&mut self, step: Duration, handed: Instant, waited: Duration, counted: bool) {
        let period = self.rate.period();
        let next = self.due + period;
        let used = handed.saturating_duration_since(self.due + waited);
        let held = self.due - self.slot;
        let late = held + handed.saturating_duration_since(next);
        self.handed = handed;
        self.slot = next.max(handed);
        self.due = self.slot.max(handed + self.write.saturating_sub(used));
        if let Some(auto) = &mut self.auto {
            let frame = Timing {
                used,
                step,
                write: self.write,
                late: late.min(period),
            };
            self.rate = match counted {
                true => auto.count(self.rate, frame, handed),
                false => {
                    auto.restart(handed);
                    self.rate
                }
            };
        }
    }

    /// Learns that the write of the frame last handed over ended at `done`. A frame held
    /// for longer is due then.
    pub fn wrote(&mut self, done: Instant) {
        self.write = done.saturating_duration_since(self.handed);
        self.due = self.due.min(self.slot.max(done));
    }

    /// Whether the write under way holds the next frame past its slot.
    pub fn held(&self) -> bool {
        self.due > self.slot
    }
}

/// One frame, as auto counts it.
struct Timing {
    /// The time from when it was due until it was handed over, without its wait for the
    /// write before.
    used: Duration,
    /// The time its steps of the fire took.
    step: Duration,
    /// The time the last write beside the work took.
    write: Duration,
    /// How long after its slot it began and was handed over, all told, up to a period.
    late: Duration,
}

/// What auto keeps: the tally of this second's frames, and how the seconds before went.
struct Auto {
    tally: Tally,
    /// The last seconds at this rate, as many as `Rate::strain` looks at.
    recent: Vec<Second>,
    /// Seconds in a row with room for the faster rate.
    roomy: u32,
    /// Seconds with room it takes to step up.
    hold: u32,
    /// When it last stepped up.
    raised: Option<Instant>,
}

/// The frames since `since`.
struct Tally {
    since: Instant,
    frames: u32,
    /// The time the frames lost by ending late.
    late: Duration,
    /// Frames that would have taken more than `ROOM` of a frame at the faster rate.
    tight: u32,
}

/// A second of frames, judged.
struct Second {
    since: Instant,
    /// The time its frames lost by ending late, and its length.
    lost: Duration,
    spent: Duration,
}

impl Tally {
    fn new(since: Instant) -> Tally {
        Tally {
            since,
            frames: 0,
            late: Duration::ZERO,
            tight: 0,
        }
    }
}

impl Auto {
    fn new(now: Instant) -> Auto {
        Auto {
            tally: Tally::new(now),
            recent: Vec::new(),
            roomy: 0,
            hold: HOLD,
            raised: None,
        }
    }

    /// Starts over, as after a new window size, where the seconds before tell nothing.
    fn restart(&mut self, now: Instant) {
        self.tally = Tally::new(now);
        self.recent.clear();
        self.roomy = 0;
    }

    /// Counts a frame at `rate` handed over at `done`, and returns the rate to go on at.
    fn count(&mut self, rate: Rate, frame: Timing, done: Instant) -> Rate {
        let tally = &mut self.tally;
        tally.frames += 1;
        tally.late += frame.late;
        if let Some(faster) = rate.faster() {
            // At the faster rate a frame takes fewer of the fire's steps and the same rest.
            // A write beside the work needs the same room.
            let saved = frame.step * (rate.steps() - faster.steps()) / rate.steps();
            let would = frame.used.saturating_sub(saved).max(frame.write);
            tally.tight += u32::from(would > faster.period().mul_f32(ROOM));
        }
        let spent = done.saturating_duration_since(tally.since);
        if spent < VERDICT {
            return rate;
        }
        let tight = tally.tight as f32 / tally.frames as f32;
        let second = Second {
            since: tally.since,
            lost: tally.late,
            spent,
        };
        self.tally = Tally::new(done);
        let (seconds, most) = rate.strain();
        self.recent.push(second);
        if self.recent.len() > seconds {
            self.recent.remove(0);
        }
        let lost: Duration = self.recent.iter().map(|s| s.lost).sum();
        let spent: Duration = self.recent.iter().map(|s| s.spent).sum();
        if self.recent.len() == seconds && lost.as_secs_f32() > most * spent.as_secs_f32() {
            self.roomy = 0;
            let Some(slower) = rate.slower() else {
                return rate;
            };
            let began = self.recent[0].since;
            self.recent.clear();
            let held = Duration::from_secs(self.hold.into());
            if self
                .raised
                .is_some_and(|at| began.saturating_duration_since(at) < held)
            {
                self.hold = (2 * self.hold).min(MOST_HOLD);
            }
            return slower;
        }
        let Some(faster) = rate.faster().filter(|_| tight <= TIGHT) else {
            self.roomy = 0;
            return rate;
        };
        self.roomy += 1;
        if self.roomy < self.hold {
            return rate;
        }
        self.roomy = 0;
        self.recent.clear();
        self.raised = Some(done);
        faster
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MS: Duration = Duration::from_millis(1);

    /// A frame of a simulated run: when it began, its steps and its rate.
    struct Shown {
        start: Instant,
        steps: u32,
        rate: Rate,
    }

    /// Runs `pace` from `clock` for `seconds`, with a loop that writes its own frames, as
    /// on Unix. Each frame wakes `wake(n)` after it is due
    /// and takes `work(rate, n)` to write, a millisecond of it for each step of the fire.
    fn burn(
        pace: &mut Pace,
        clock: &mut Instant,
        seconds: f32,
        wake: impl Fn(usize) -> Duration,
        work: impl Fn(Rate, usize) -> Duration,
    ) -> Vec<Shown> {
        let end = *clock + Duration::from_secs_f32(seconds);
        let mut shown = Vec::new();
        while *clock < end {
            let n = shown.len();
            let start = pace.due().max(*clock) + wake(n);
            let rate = pace.rate();
            let steps = pace.frame(start).expect("due");
            let step = MS * steps;
            let done = start + work(rate, n).max(step);
            pace.sent(step, done, Duration::ZERO, true);
            pace.wrote(done);
            shown.push(Shown { start, steps, rate });
            *clock = done;
        }
        shown
    }

    /// Up to 3 ms, in no pattern, as an operating system wakes a thread.
    fn jitter(n: usize) -> Duration {
        Duration::from_micros((n as u64 * 2_654_435_761) % 3_000)
    }

    #[test]
    fn every_frame_steps_the_same_and_keeps_its_time() {
        for rate in Rate::ALL {
            let t = Instant::now();
            let mut clock = t;
            let mut pace = Pace::new(Some(rate), t);
            let work = |_, n| MS * (2 + (n % 5) as u32);
            let shown = burn(&mut pace, &mut clock, 20.0, jitter, work);
            assert!(shown.iter().all(|f| f.steps == rate.steps()), "{rate:?}");
            for (n, frame) in shown.iter().enumerate() {
                let due = t + rate.period() * n as u32;
                let wait = frame.start - due;
                assert!(wait < 3 * MS, "{rate:?}: frame {n} began {wait:?} late");
            }
            let frames = 20 * rate.fps() as usize;
            assert!(shown.len().abs_diff(frames) <= 1, "{rate:?}");
        }
    }

    /// A frame of a simulated run whose writes go on beside the work: when it began, when
    /// its write ended, and its rate.
    struct Written {
        start: Instant,
        done: Instant,
        rate: Rate,
    }

    /// Runs `pace` for `seconds` as the frame loop does with a writer beside it. Frame `n`
    /// takes `work(n)` until it can be handed over, a millisecond of it for each step of
    /// the fire, and `write(n)` to write once the write before has ended.
    fn beside(
        pace: &mut Pace,
        clock: &mut Instant,
        seconds: f32,
        work: impl Fn(usize) -> Duration,
        write: impl Fn(usize) -> Duration,
    ) -> Vec<Written> {
        let end = *clock + Duration::from_secs_f32(seconds);
        let mut shown = Vec::new();
        let mut under_way = None;
        while *clock < end {
            let n = shown.len();
            if let Some(done) = under_way.filter(|&done| pace.held() && done < pace.due()) {
                pace.wrote(done);
                under_way = None;
            }
            let start = pace.due().max(*clock);
            let rate = pace.rate();
            let step = MS * pace.frame(start).expect("due");
            let ready = start + work(n);
            let mut handed = ready;
            if let Some(done) = under_way {
                pace.wrote(done);
                handed = ready.max(done);
            }
            let done = handed + write(n);
            under_way = Some(done);
            pace.sent(step, handed, handed - ready, true);
            shown.push(Written { start, done, rate });
            *clock = handed;
        }
        shown
    }

    /// Work and a write that fit a period each, and not together, keep auto at 60 frames a
    /// second with every frame on time.
    #[test]
    fn a_write_beside_the_work_keeps_60() {
        let t = Instant::now();
        let mut pace = Pace::new(None, t);
        let shown = beside(&mut pace, &mut t.clone(), 20.0, |_| 12 * MS, |_| 11 * MS);
        let period = Rate::Sixty.period();
        for (n, frame) in shown.iter().enumerate() {
            assert_eq!(frame.start, t + period * n as u32, "frame {n}");
            assert_eq!(frame.done - frame.start, 23 * MS, "frame {n}");
        }
        assert_eq!(pace.rate(), Rate::Sixty);
    }

    /// Behind a terminal that takes longer for a frame than the work on one, a frame is
    /// begun in time to be ready as the write before ends. It never waits for that write
    /// with a picture that grows old.
    #[test]
    fn a_slow_terminal_adds_no_wait() {
        let t = Instant::now();
        let mut pace = Pace::new(Some(Rate::Sixty), t);
        let shown = beside(&mut pace, &mut t.clone(), 10.0, |_| 5 * MS, |_| 25 * MS);
        for (n, pair) in shown.windows(2).enumerate().skip(1) {
            assert_eq!(pair[1].done - pair[0].done, 25 * MS, "frame {n}");
            assert_eq!(pair[1].done - pair[1].start, 30 * MS, "frame {n}");
        }
    }

    /// One write that stalls holds up the frame that was already on its way, and no more:
    /// the one after begins as the stall ends, and the pace goes on from there.
    #[test]
    fn a_stalled_write_holds_up_one_frame() {
        let t = Instant::now();
        let mut pace = Pace::new(Some(Rate::Sixty), t);
        let write = |n| if n == 50 { 200 * MS } else { 2 * MS };
        let shown = beside(&mut pace, &mut t.clone(), 5.0, |_| 5 * MS, write);
        let stall = shown[50].done;
        assert!(shown[51].start < stall, "on its way");
        assert_eq!(shown[51].done, stall + 2 * MS);
        assert_eq!(shown[52].start, shown[51].done, "at once");
        for (n, pair) in shown.windows(2).enumerate().skip(52) {
            let gap = pair[1].start - pair[0].start;
            assert_eq!(gap, Rate::Sixty.period(), "frame {n}");
        }
    }

    /// Auto counts a write beside the work: one too long for the rate steps it down, and
    /// it steps back up only once the write has room as well.
    #[test]
    fn auto_heeds_the_write_beside_the_work() {
        let t = Instant::now();
        let mut clock = t;
        let mut pace = Pace::new(None, t);
        let shown = beside(&mut pace, &mut clock, 3.0, |_| 5 * MS, |_| 20 * MS);
        let left = shown
            .iter()
            .find(|f| f.rate != Rate::Sixty)
            .expect("steps down");
        assert!(left.start - t < Duration::from_millis(1100));
        assert_eq!(pace.rate(), Rate::Thirty);
        beside(&mut pace, &mut clock, 10.0, |_| 5 * MS, |_| 14 * MS);
        assert_eq!(
            pace.rate(),
            Rate::Thirty,
            "14 ms leave too little room at 60"
        );
        beside(&mut pace, &mut clock, 5.0, |_| 5 * MS, |_| 8 * MS);
        assert_eq!(pace.rate(), Rate::Sixty);
    }

    /// A frame written after the next was due is not made up with a burst: the next comes
    /// at once, still a frame's steps, and the frames after it come a period apart.
    #[test]
    fn a_late_frame_is_not_made_up() {
        let t = Instant::now();
        let mut pace = Pace::new(Some(Rate::Thirty), t);
        let period = Rate::Thirty.period();
        pace.sent(MS, t + 3 * period + MS, Duration::ZERO, true);
        let late = t + 3 * period + MS;
        assert_eq!(pace.due(), late, "the next comes at once");
        assert_eq!(pace.frame(late), Some(2));
        pace.sent(MS, late + 5 * MS, Duration::ZERO, true);
        assert_eq!(pace.due(), late + period);
        pace.sent(MS, late + period + 5 * MS, Duration::ZERO, true);
        assert_eq!(pace.due(), late + 2 * period);
    }

    #[test]
    fn auto_steps_down_while_frames_are_late() {
        let t = Instant::now();
        let mut clock = t;
        let mut pace = Pace::new(None, t);
        let shown = burn(&mut pace, &mut clock, 3.0, jitter, |_, _| 20 * MS);
        assert_eq!(shown[0].rate, Rate::Sixty);
        assert_eq!(pace.rate(), Rate::Thirty, "20 ms frames fit 30 a second");
        let shown = burn(&mut pace, &mut clock, 4.0, jitter, |_, _| 40 * MS);
        assert_eq!(shown.last().unwrap().rate, Rate::Twenty);
        let steps: Vec<u32> = shown.iter().map(|f| f.steps).collect();
        assert!(steps.windows(2).all(|w| w[0] <= w[1]), "{steps:?}");
    }

    /// The first frame at a rate other than `from`, seconds after `t`.
    fn left(shown: &[Shown], from: Rate, t: Instant) -> Option<f32> {
        let frame = shown.iter().find(|f| f.rate != from)?;
        Some((frame.start - t).as_secs_f32())
    }

    /// Frames that each end a hair past their slot keep 60 frames a second all but whole,
    /// so auto stays there.
    #[test]
    fn auto_keeps_60_by_a_hair() {
        let t = Instant::now();
        let mut clock = t;
        let mut pace = Pace::new(None, t);
        let work = |_, _| Duration::from_micros(16_680);
        let shown = burn(&mut pace, &mut clock, 30.0, |_| Duration::ZERO, work);
        assert_eq!(left(&shown, Rate::Sixty, t), None);
        let fps = shown.len() as f32 / 30.0;
        assert!(fps > 59.9, "{fps} frames a second");
    }

    /// Frames that lose a sixth of the time, or a quarter of them twice as long as a
    /// period, step auto down to 30 within about a second.
    #[test]
    fn auto_steps_down_within_a_second() {
        let slow = |_: Rate, _: usize| 20 * MS;
        let some = |_: Rate, n: usize| match n % 4 {
            0 => 2 * Rate::Sixty.period(),
            _ => 5 * MS,
        };
        for (name, work) in [
            ("20 ms each", &slow as &dyn Fn(Rate, usize) -> Duration),
            ("a quarter twice as long", &some),
        ] {
            let t = Instant::now();
            let mut clock = t;
            let mut pace = Pace::new(None, t);
            let shown = burn(&mut pace, &mut clock, 3.0, jitter, work);
            let at = left(&shown, Rate::Sixty, t).expect(name);
            assert!(at < 1.1, "{name}: left 60 after {at} s");
            assert_eq!(pace.rate(), Rate::Thirty, "{name}");
        }
    }

    /// Frames written every `ms`, on time to the microsecond: `1000 / ms` a second at 30.
    fn every(ms: f32) -> impl Fn(Rate, usize) -> Duration {
        move |_, _| Duration::from_secs_f32(ms / 1e3)
    }

    /// At 30, a terminal that takes 28.5 frames a second, and once only 26.7, keeps 30: 20
    /// would be less even. One that falls to 24 steps down to 20 within 3 s.
    #[test]
    fn auto_keeps_30_through_a_slow_second() {
        let t = Instant::now();
        let mut clock = t;
        let mut pace = Pace::new(None, t);
        burn(&mut pace, &mut clock, 2.0, jitter, |_, _| 20 * MS);
        assert_eq!(pace.rate(), Rate::Thirty);
        let on_time = |_| Duration::ZERO;
        let mut shown = burn(&mut pace, &mut clock, 5.0, on_time, every(1e3 / 28.5));
        shown.extend(burn(&mut pace, &mut clock, 1.0, on_time, every(1e3 / 26.7)));
        shown.extend(burn(
            &mut pace,
            &mut clock,
            20.0,
            on_time,
            every(1e3 / 28.5),
        ));
        assert!(shown.iter().all(|f| f.rate == Rate::Thirty));
        let slow = clock;
        let shown = burn(&mut pace, &mut clock, 5.0, on_time, every(1e3 / 24.0));
        let at = left(&shown, Rate::Thirty, slow).expect("steps down");
        assert!(at < 3.2, "left 30 after {at} s");
        assert_eq!(pace.rate(), Rate::Twenty);
    }

    #[test]
    fn auto_keeps_its_rate_through_one_slow_frame() {
        let t = Instant::now();
        let mut clock = t;
        let mut pace = Pace::new(None, t);
        let work = |_, n| if n == 100 { 300 * MS } else { 5 * MS };
        let shown = burn(&mut pace, &mut clock, 10.0, jitter, work);
        assert!(shown.iter().all(|f| f.rate == Rate::Sixty));
    }

    #[test]
    fn auto_steps_up_once_there_is_room_for_seconds() {
        let t = Instant::now();
        let mut clock = t;
        let mut pace = Pace::new(None, t);
        burn(&mut pace, &mut clock, 5.0, jitter, |_, _| 40 * MS);
        assert_eq!(pace.rate(), Rate::Twenty);
        let shown = burn(&mut pace, &mut clock, 2.5, jitter, |_, _| 6 * MS);
        assert!(shown.iter().all(|f| f.rate == Rate::Twenty), "not yet");
        burn(&mut pace, &mut clock, 2.0, jitter, |_, _| 6 * MS);
        assert_eq!(pace.rate(), Rate::Thirty);
        burn(&mut pace, &mut clock, 4.0, jitter, |_, _| 6 * MS);
        assert_eq!(pace.rate(), Rate::Sixty);
    }

    /// Frames that fit at 60 with little room to spare keep auto at 60 while it is there,
    /// and at 30 once it is there.
    #[test]
    fn auto_holds_its_rate_in_between() {
        let t = Instant::now();
        let mut clock = t;
        let mut pace = Pace::new(None, t);
        let changes = |shown: &[Shown]| shown.windows(2).filter(|w| w[0].rate != w[1].rate).count();
        let between = |rate: Rate, _| MS * (12 + rate.steps());
        let shown = burn(&mut pace, &mut clock, 60.0, jitter, between);
        assert_eq!((changes(&shown), pace.rate()), (0, Rate::Sixty));
        burn(&mut pace, &mut clock, 2.0, jitter, |_, _| 20 * MS);
        assert_eq!(pace.rate(), Rate::Thirty);
        let shown = burn(&mut pace, &mut clock, 60.0, jitter, between);
        assert_eq!((changes(&shown), pace.rate()), (0, Rate::Thirty));
    }

    /// A machine that only seems to have room, such as one whose terminal keeps up at 30
    /// frames a second and falls behind at 60, tries 60 ever more rarely.
    #[test]
    fn auto_does_not_swing_between_two_rates() {
        let t = Instant::now();
        let mut clock = t;
        let mut pace = Pace::new(None, t);
        let work = |rate, _| match rate {
            Rate::Sixty => 20 * MS,
            _ => 5 * MS,
        };
        let shown = burn(&mut pace, &mut clock, 600.0, jitter, work);
        let ups: Vec<f32> = shown
            .windows(2)
            .filter(|w| w[1].rate == Rate::Sixty && w[0].rate != Rate::Sixty)
            .map(|w| (w[1].start - t).as_secs_f32())
            .collect();
        assert!(ups.len() <= 8, "{ups:?}");
        assert!(ups.iter().filter(|&&s| s > 300.0).count() <= 2, "{ups:?}");
        let at_sixty = shown.iter().filter(|f| f.rate == Rate::Sixty).count();
        let seconds = at_sixty as f32 / 50.0;
        assert!(seconds < 15.0, "{seconds} s at 60 frames a second");
    }

    #[test]
    fn a_new_setting_takes_over_at_the_next_frame() {
        let t = Instant::now();
        let mut pace = Pace::new(None, t);
        pace.sent(MS, t + MS, Duration::ZERO, true);
        let due = pace.due();
        assert_eq!(
            pace.frame(due - Duration::from_nanos(1)),
            None,
            "not before it is due"
        );
        pace.set(Some(Rate::Twenty), t + 2 * MS);
        assert_eq!((pace.rate(), pace.due()), (Rate::Twenty, due));
        assert_eq!(pace.frame(due), Some(3));
        pace.set(None, t + 3 * MS);
        assert_eq!(pace.rate(), Rate::Sixty, "auto starts at 60");
    }
}
