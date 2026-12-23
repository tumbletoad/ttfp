// Without the profiler a span is an empty value with no drop, so the build has nothing
// of the timers left; its spans still end with `drop` where the timed build ends them.
#![cfg_attr(not(feature = "profile"), allow(clippy::drop_non_drop))]

use std::fs;
use std::io::{self, IsTerminal};
use std::path::Path;
use std::process::ExitCode;
use std::time::{Duration, Instant};

use ttfp::fire::Fire;
use ttfp::frame::{Frame, Glyphs};
use ttfp::params::Params;
use ttfp::profile::{self, Stage, span};
use ttfp::term::{self, Encoder, Key, Sent, Terminal};

use controls::{Controls, Press};
use meter::Meter;
use pace::Pace;
use record::{Ended, Record, Shown};
use settings::Settings;

mod args;
mod bench;
mod controls;
mod meter;
mod pace;
mod panel;
mod record;
mod settings;

fn main() -> ExitCode {
    let file = settings::path();
    let kept = file
        .as_deref()
        .map_or_else(Settings::default, settings::load);
    let command = match args::parse(std::env::args_os().skip(1), kept) {
        Ok(args::Command::Help) => {
            print!("{}", args::HELP);
            return ExitCode::SUCCESS;
        }
        Ok(args::Command::Version) => {
            println!("ttfp {}", env!("CARGO_PKG_VERSION"));
            return ExitCode::SUCCESS;
        }
        Ok(command) => command,
        Err(message) => {
            eprintln!("ttfp: {message}\nTry 'ttfp --help'.");
            return ExitCode::from(2);
        }
    };
    let headless = matches!(&command, args::Command::Bench(b) if b.headless);
    if !headless && !io::stdout().is_terminal() {
        eprintln!("ttfp: the output is not a terminal. Run ttfp in a terminal window.");
        return ExitCode::FAILURE;
    }

    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        term::restore();
        default_hook(info);
    }));

    match &command {
        args::Command::Run(options) => run(options, file.as_deref()),
        args::Command::Bench(options) => bench(options),
        args::Command::Help | args::Command::Version => ExitCode::SUCCESS,
    }
}

/// Runs the fire, and writes its record once the terminal is given back, if asked.
fn run(options: &args::Options, file: Option<&Path>) -> ExitCode {
    let seed = options.seed.unwrap_or_else(controls::random);
    let mut settings = options.settings;
    controls::start(&mut settings.params, seed, &options.set);
    let mut controls = Controls::new(settings, seed);
    // Room for every frame asked for, at the fastest rate.
    let frames = [options.frames, options.seconds.map(|s| s * 60)];
    let frames = frames.into_iter().flatten().min().unwrap_or(0) as usize;
    let mut record = options
        .record
        .as_ref()
        .map(|_| Record::new(&controls, frames));
    // A closed window waits for the record, on systems where it would end the process.
    term::hold(record.is_some());
    let ended = burn_out(options, &mut controls, file, record.as_mut());
    let mut code = match &ended {
        Ok(_) => match term::interrupted() {
            Some(signal) => ExitCode::from(128 + signal as u8),
            None => ExitCode::SUCCESS,
        },
        Err(error) => {
            eprintln!("ttfp: terminal error: {error}");
            ExitCode::FAILURE
        }
    };
    if let (Some(path), Some(record)) = (&options.record, record) {
        let json = record.json(&controls, &ended, (options.seconds, options.frames));
        if let Err(error) = fs::write(path, json) {
            eprintln!(
                "ttfp: cannot write the record to {}: {error}",
                path.display()
            );
            code = ExitCode::FAILURE;
        }
    }
    term::hold(false);
    code
}

/// Runs the fire until a key, a signal, `--frames` or `--seconds` ends it, and says which.
/// A frame comes only when the fire takes its steps, at the pace of the frame rate, and
/// between frames the loop sleeps until the next or a key. A key shows at the next frame.
/// A setting changed by hand is kept in `file`. Each frame goes into `record`, if given.
fn burn_out(
    options: &args::Options,
    controls: &mut Controls,
    file: Option<&Path>,
    mut record: Option<&mut Record>,
) -> io::Result<Ended> {
    let mut terminal = Terminal::enter()?;
    let drawn = term::glyphs();
    let mut fire = Fire::new(controls.seed);
    let mut frame = Frame::new(0, 0);
    let mut encoder = Encoder::new();
    let mut bytes = Vec::new();
    let mut keys = Vec::new();
    let mut frames = 0;
    let mut meter = Meter::default();
    let mut pace = Pace::new(controls.settings.fps, Instant::now());
    let end = options.seconds.map(|s| pace.due() + Duration::from_secs(s));
    // The first frame's stages are its own, not the start's.
    profile::clear();
    // The frame handed over last, until its write has ended.
    let mut under_way = None;

    let ended = loop {
        if let Some(sent) = terminal.sent()? {
            written(sent, &mut under_way, &mut pace, &mut meter, &mut record);
        }
        let waiting = span(Stage::Wait);
        terminal.wait(pace.due(), pace.held(), &mut keys)?;
        drop(waiting);
        let now = Instant::now();
        let acting = span(Stage::Act);
        if act(keys.drain(..), controls, &mut fire, now, file) == Some(Press::Quit) {
            break Ended::Quit;
        }
        if term::interrupted().is_some() {
            break Ended::Signal;
        }
        if end.is_some_and(|end| now >= end) {
            break Ended::Seconds;
        }
        drop(acting);
        let pacing = span(Stage::Pace);
        pace.set(controls.settings.fps, now);
        let Some(steps) = pace.frame(now) else {
            continue;
        };
        drop(pacing);

        let glyphs = controls.settings.glyphs.unwrap_or(drawn);
        let params = &controls.settings.params;
        let sizing = span(Stage::Size);
        let cells = terminal.size()?;
        drop(sizing);
        let burning = span(Stage::Burn);
        let (resized, step) = burn(&mut fire, &mut frame, cells, glyphs, steps, params);
        drop(burning);
        let metering = span(Stage::Meter);
        meter.draw(controls.settings.meter, now, &mut frame);
        drop(metering);
        bytes.clear();
        let overlaying = span(Stage::Overlay);
        let note = meter.note();
        let text = controls.overlay(now, &mut frame, note.as_deref(), pace.rate());
        drop(overlaying);
        let encoding = span(Stage::Encode);
        encoder.encode(&frame, text.as_ref(), &mut bytes);
        drop(encoding);
        let due = pace.due();
        let rate = pace.rate();
        // The frame before goes out whole first, because this one only changes it.
        let handing = span(Stage::HandOver);
        let ready = Instant::now();
        if let Some(sent) = terminal.finish()? {
            written(sent, &mut under_way, &mut pace, &mut meter, &mut record);
        }
        let waited = ready.elapsed();
        let len = bytes.len();
        terminal.send(&mut bytes)?;
        let handed = Instant::now();
        drop(handing);
        under_way = Some(Shown {
            due,
            woke: now,
            rate,
            bytes: len,
            cells: frame.cells(),
            glyphs: frame.glyphs(),
            grid: fire.grid(),
            #[cfg(feature = "profile")]
            stages: profile::take(),
        });

        frames += 1;
        if options.frames == Some(frames) {
            break Ended::Frames;
        }
        let pacing = span(Stage::Pace);
        pace.sent(step, handed, waited, !resized);
        drop(pacing);
    };
    match terminal.finish() {
        Ok(Some(sent)) => written(sent, &mut under_way, &mut pace, &mut meter, &mut record),
        // A window that closes may take its console along.
        Err(error) if ended != Ended::Signal => return Err(error),
        _ => {}
    }
    Ok(ended)
}

/// Counts the frame `under_way`, now that its write has ended, and not when it was handed
/// over.
fn written(
    sent: Sent,
    under_way: &mut Option<Shown>,
    pace: &mut Pace,
    meter: &mut Meter,
    record: &mut Option<&mut Record>,
) {
    pace.wrote(sent.done);
    let Some(shown) = under_way.take() else {
        return;
    };
    meter.sent(sent.done - shown.woke);
    // A write that a quit signal cut short did not show the frame.
    if let Some(record) = record.as_deref_mut().filter(|_| sent.bytes == shown.bytes) {
        record.frame(shown, sent);
    }
}

/// Steps the fire by `steps` and draws it into `frame`, at `cells` in `glyphs`. The fire
/// takes the frame's size before it steps, so a fresh fire and a new size burn the same at
/// any frame rate. Returns whether the size or the glyphs changed, and the steps' time.
fn burn(
    fire: &mut Fire,
    frame: &mut Frame,
    (columns, rows): (usize, usize),
    glyphs: Glyphs,
    steps: u32,
    params: &Params,
) -> (bool, Duration) {
    let was = (frame.cells(), frame.glyphs());
    let resizing = span(Stage::Resize);
    frame.resize(columns, rows, glyphs);
    drop(resizing);
    let laying = span(Stage::LayOut);
    fire.lay_out(frame);
    drop(laying);
    let start = Instant::now();
    let stepping = span(Stage::Steps);
    fire.steps(steps, params);
    drop(stepping);
    let step = start.elapsed();
    let rendering = span(Stage::Render);
    fire.render(frame);
    drop(rendering);
    (was != (frame.cells(), frame.glyphs()), step)
}

/// Runs the benchmark and prints its report once the terminal is given back.
fn bench(options: &bench::Options) -> ExitCode {
    let report = match bench::run(options) {
        Ok(Some(report)) => report,
        Ok(None) => {
            eprintln!("ttfp: the benchmark was stopped before its end");
            return match term::interrupted() {
                Some(signal) => ExitCode::from(128 + signal as u8),
                None => ExitCode::FAILURE,
            };
        }
        Err(error) => {
            eprintln!("ttfp: terminal error: {error}");
            return ExitCode::FAILURE;
        }
    };
    print!("{report}");
    if let Some(path) = &options.report {
        if let Err(error) = fs::write(path, &report) {
            eprintln!(
                "ttfp: cannot write the report to {}: {error}",
                path.display()
            );
            return ExitCode::FAILURE;
        }
    }
    ExitCode::SUCCESS
}

/// Acts on a batch of keys in order: `r` lights a fresh fire, which opens anew, and
/// other keys change the controls. Writes the settings the keys moved into `file`, if
/// there is one, as far as it keeps them, see [`Setting::kept`]. A file that cannot be
/// written leaves the fire burning as it is. Returns `Quit` if a key put the fire out,
/// else `Relight` if one lit a fresh fire.
fn act(
    keys: impl IntoIterator<Item = Key>,
    controls: &mut Controls,
    fire: &mut Fire,
    now: Instant,
    file: Option<&Path>,
) -> Option<Press> {
    let mut asked = None;
    let mut changes = Vec::new();
    for key in keys {
        match controls.press(key, now) {
            Some(Press::Quit) => {
                asked = Some(Press::Quit);
                break;
            }
            Some(Press::Relight) => {
                *fire = Fire::new(controls.seed);
                asked = Some(Press::Relight);
            }
            Some(Press::Changed(setting)) => {
                changes.push((setting, setting.text(&controls.settings)));
            }
            None => {}
        }
    }
    if let Some(file) = file.filter(|_| !changes.is_empty()) {
        let _ = settings::store(file, &changes);
    }
    asked
}

#[cfg(test)]
mod tests {
    use super::*;
    use pace::Rate;
    use ttfp::fire::OPENING;

    /// `r` puts out the burning fire and lights a fresh one from a new seed, which
    /// opens again from the middle of its bed.
    #[test]
    fn r_lights_a_fresh_fire() {
        let now = Instant::now();
        let mut controls = Controls::new(Settings::default(), 7);
        let mut fire = Fire::new(controls.seed);
        fire.render(&mut Frame::new(120, 80));
        for _ in 0..(OPENING as usize + 1) * 30 {
            fire.step(1.0 / 30.0, &controls.settings.params);
        }
        let open = fire.extent().0;
        let action = act([Key::Char('r')], &mut controls, &mut fire, now, None);
        assert_eq!(action, Some(Press::Relight));
        assert_ne!(controls.seed, 7, "the seed did not change");
        let fresh = fire.extent().0;
        assert!(
            fresh < 0.5 * open,
            "the fire burns {fresh} m from the middle after r, {open} m before"
        );
    }

    /// The same seed and controls give the same frames at 60, 30 and 20 a second, as the
    /// run draws them: from a fresh fire in an 80x24 window of sextants, through a change
    /// of spread and of chimney, an `r` and a new window size.
    #[test]
    fn every_frame_rate_shows_the_same_fire() {
        let shown = |rate: Rate| {
            let mut fire = Fire::new(1);
            let mut frame = Frame::new(0, 0);
            let mut params = Params::default();
            let mut cells = (80, 24);
            let mut frames = Vec::new();
            for n in (0..360).step_by(rate.steps() as usize) {
                match n {
                    60 => params.spread = 0.4,
                    120 => params.chimney = 0.2,
                    180 => fire = Fire::new(2),
                    240 => cells = (100, 30),
                    _ => {}
                }
                burn(
                    &mut fire,
                    &mut frame,
                    cells,
                    Glyphs::Sextant,
                    rate.steps(),
                    &params,
                );
                if (n + rate.steps() as usize) % 6 == 0 {
                    frames.push(frame.clone());
                }
            }
            frames
        };
        let sixty = shown(Rate::Sixty);
        for rate in [Rate::Thirty, Rate::Twenty] {
            let frames = shown(rate);
            assert_eq!(frames.len(), sixty.len());
            for (k, (a, b)) in sixty.iter().zip(&frames).enumerate() {
                assert!(
                    a == b,
                    "{rate:?}: the frame at step {} differs",
                    6 * (k + 1)
                );
            }
        }
    }

    /// The settings a run starts from with `flags` and the settings file `file`.
    fn start(file: &Path, flags: &[&str]) -> Settings {
        let kept = settings::load(file);
        match args::parse(flags.iter().map(std::ffi::OsString::from), kept) {
            Ok(args::Command::Run(options)) => options.settings,
            other => panic!("{other:?}"),
        }
    }

    /// Runs the fire from `flags` and `file` and acts on `batches` of keys, each as one
    /// read of the terminal, with a frame drawn after each.
    fn run_keys(file: &Path, flags: &[&str], batches: &[&[Key]]) {
        let now = Instant::now();
        let mut controls = Controls::new(start(file, flags), 1);
        let mut fire = Fire::new(1);
        let mut frame = Frame::new(80, 48);
        for batch in batches {
            act(
                batch.iter().copied(),
                &mut controls,
                &mut fire,
                now,
                Some(file),
            );
            controls.overlay(now, &mut frame, None, Rate::Sixty);
        }
    }

    /// A change to the frame rate, the glyphs or the meter goes into the settings file,
    /// and the next run starts from it. The fire's knobs are not kept, whatever the panel,
    /// the keys, the wheel or `r` set, and a flag sets its value for its own run only.
    #[test]
    fn the_settings_are_kept_for_the_next_run_but_the_knobs_and_flags_are_not() {
        let scratch = settings::Scratch::new("run");
        let file = scratch.file();
        let flags = ["--intensity", "90", "--fps", "20"];
        let first = start(&file, &flags);
        assert_eq!(
            (first.params.intensity, first.fps),
            (0.9, Some(Rate::Twenty))
        );
        run_keys(
            &file,
            &flags,
            &[
                &[Key::Char('?')],
                &[Key::Down, Key::Down],
                &[Key::Right],
                &[Key::Up, Key::Up, Key::Up, Key::Up],
                &[Key::Right],
                &[Key::Esc, Key::Char('S'), Key::WheelDown],
                &[Key::Char('r')],
            ],
        );

        let next = start(&file, &[]);
        let defaults = Settings::default();
        assert_eq!(next.glyphs, Some(Glyphs::Half), "changed in the panel");
        assert_eq!(next.params, defaults.params, "the knobs");
        assert_eq!(next.fps, defaults.fps, "a flag");
        let text = std::fs::read_to_string(&file).unwrap();
        let keys: Vec<_> = text
            .lines()
            .filter(|l| !l.starts_with('#'))
            .filter_map(|l| l.split(" = ").next())
            .collect();
        assert_eq!(keys, ["glyphs"], "{text}");
    }

    /// A key at the end of a setting's range saves nothing, so the value a flag gave
    /// does not get into the file.
    #[test]
    fn a_key_that_moves_nothing_saves_nothing() {
        let scratch = settings::Scratch::new("limit");
        let file = scratch.write("fps = 60\n");
        run_keys(
            &file,
            &["--fps", "20"],
            &[
                &[Key::Char('?')],
                &[Key::Up, Key::Up, Key::Up],
                &[Key::Right],
                &[Key::Char('q')],
            ],
        );
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "fps = 60\n");
    }
}
