use std::fs;
use std::io::{self, IsTerminal};
use std::path::Path;
use std::process::ExitCode;
use std::time::{Duration, Instant};

use ttfp::fire::Fire;
use ttfp::frame::Frame;
use ttfp::term::{self, Encoder, Key, Terminal};

use controls::{Controls, Press};
use settings::{Setting, Settings};

mod args;
mod bench;
mod controls;
mod panel;
mod settings;

/// The longest step the fire takes at once, so it does not jump after the program was
/// suspended. It is the frame period at the lowest `--fps`, so the fire keeps real time.
const MAX_STEP: f32 = 1.0;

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

    let result = match &command {
        args::Command::Run(options) => run(options, file.as_deref()),
        args::Command::Bench(options) => return bench(options),
        args::Command::Help | args::Command::Version => Ok(()),
    };
    match result {
        Ok(()) => match term::interrupted() {
            Some(signal) => ExitCode::from(128 + signal as u8),
            None => ExitCode::SUCCESS,
        },
        Err(error) => {
            eprintln!("ttfp: terminal error: {error}");
            ExitCode::FAILURE
        }
    }
}

/// Runs the fire until a key, a signal or `--frames` ends it. Frames come at the pace of
/// the frame rate cap. A setting changed by hand is kept in `file`.
fn run(options: &args::Options, file: Option<&Path>) -> io::Result<()> {
    let seed = options.seed.unwrap_or_else(controls::random);
    let mut controls = Controls::new(options.settings, seed);
    let mut terminal = Terminal::enter()?;
    let mut fire = Fire::new(seed);
    let mut frame = Frame::new(0, 0);
    let mut encoder = Encoder::new();
    let mut bytes = Vec::new();
    let mut keys = Vec::new();
    let mut changed = Vec::new();
    let mut frames = 0;
    let mut last = Instant::now();
    let mut next = last;

    loop {
        terminal.wait(next, &mut keys)?;
        let now = Instant::now();
        let mut quit = false;
        for key in keys.drain(..) {
            match press(key, &mut controls, &mut fire, now) {
                Some(Press::Quit) => {
                    quit = true;
                    break;
                }
                // A fresh fire's clock starts at the key, so it opens over the five
                // seconds that follow.
                Some(Press::Relight) => last = now,
                Some(Press::Changed(setting)) => changed.push(setting),
                None => {}
            }
        }
        keep(file, &controls.settings, &mut changed);
        if quit || term::interrupted().is_some() {
            return Ok(());
        }
        if now < next {
            continue;
        }

        fire.step(
            (now - last).as_secs_f32().min(MAX_STEP),
            &controls.settings.params,
        );
        last = now;
        let (columns, rows) = terminal.size()?;
        if (frame.width(), frame.height()) != (columns, 2 * rows) {
            frame.resize(columns, 2 * rows);
        }
        fire.render(&mut frame);
        bytes.clear();
        let text = controls.overlay(now, &mut frame);
        encoder.encode(&frame, text.as_ref(), &mut bytes);
        terminal.write(&bytes)?;

        frames += 1;
        if options.frames == Some(frames) {
            return Ok(());
        }
        next = next_frame(next, Instant::now(), controls.settings.fps);
    }
}

/// When the frame after the one due at `due` is due, at a cap of `fps` frames per
/// second. A late frame is not made up, so a slow terminal gets fewer frames. With no
/// cap the next frame is due at once.
fn next_frame(due: Instant, now: Instant, fps: Option<u32>) -> Instant {
    fps.map_or(now, |fps| (due + Duration::from_secs(1) / fps).max(now))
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

/// Acts on one key: `r` lights a fresh fire, which opens anew, and other keys change
/// the controls. Returns what the key asked for, if anything.
fn press(key: Key, controls: &mut Controls, fire: &mut Fire, now: Instant) -> Option<Press> {
    let press = controls.press(key, now);
    if press == Some(Press::Relight) {
        *fire = Fire::new(controls.seed);
    }
    press
}

/// Writes the `changed` settings into the settings file, if there is one, and empties
/// `changed`. A file that cannot be written leaves the fire burning as it is.
fn keep(file: Option<&Path>, settings: &Settings, changed: &mut Vec<Setting>) {
    if let Some(file) = file.filter(|_| !changed.is_empty()) {
        let _ = settings::store(file, settings, changed);
    }
    changed.clear();
}

#[cfg(test)]
mod tests {
    use super::*;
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
        let action = press(Key::Char('r'), &mut controls, &mut fire, now);
        assert_eq!(action, Some(Press::Relight));
        assert_ne!(controls.seed, 7, "the seed did not change");
        let fresh = fire.extent().0;
        assert!(
            fresh < 0.5 * open,
            "the fire burns {fresh} m from the middle after r, {open} m before"
        );
    }

    #[test]
    fn frames_come_at_the_cap() {
        let t = Instant::now();
        let ms = Duration::from_millis;
        let second = Duration::from_secs(1);
        assert_eq!(next_frame(t, t, Some(60)), t + second / 60);
        assert_eq!(next_frame(t, t + ms(10), Some(30)), t + second / 30);
        assert_eq!(
            next_frame(t, t + ms(50), Some(30)),
            t + ms(50),
            "late, not made up"
        );
        assert_eq!(next_frame(t, t + ms(1), None), t + ms(1), "no cap, no wait");
    }

    /// A change made with a key goes into the settings file, and the next run starts
    /// from it. A flag sets its value for its own run only.
    #[test]
    fn a_change_is_kept_for_the_next_run_but_a_flag_is_not() {
        let scratch = settings::Scratch::new("run");
        let file = scratch.file();
        let start = |flags: &[&str]| {
            let kept = settings::load(&file);
            match args::parse(flags.iter().map(std::ffi::OsString::from), kept) {
                Ok(args::Command::Run(options)) => options.settings,
                other => panic!("{other:?}"),
            }
        };
        let now = Instant::now();
        let first = start(&["--intensity", "0.9", "--fps", "120"]);
        assert_eq!((first.params.intensity, first.fps), (0.9, Some(120)));

        let mut controls = Controls::new(first, 1);
        let mut fire = Fire::new(1);
        let mut changed = Vec::new();
        let keys = [Key::Char('?'), Key::Down, Key::Down, Key::Right, Key::Esc];
        for key in keys.into_iter().chain([Key::Char('S'), Key::Char('r')]) {
            if let Some(Press::Changed(setting)) = press(key, &mut controls, &mut fire, now) {
                changed.push(setting);
            }
            keep(Some(&file), &controls.settings, &mut changed);
        }

        let next = start(&[]);
        let defaults = Settings::default();
        assert_eq!(next.params.draft, 0.4, "changed in the panel");
        assert_eq!(next.params.sparks, 0.5, "changed with its key");
        assert_eq!(
            next.params.intensity, defaults.params.intensity,
            "a flag, and r"
        );
        assert_eq!(next.fps, defaults.fps, "a flag");
    }
}
