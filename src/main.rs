use std::fs;
use std::io::{self, IsTerminal};
use std::process::ExitCode;
use std::time::{Duration, Instant};

use ttfp::fire::Fire;
use ttfp::frame::Frame;
use ttfp::term::{self, Encoder, Key, Terminal};

use controls::{Action, Controls};

mod args;
mod bench;
mod controls;

/// The longest step the fire takes at once, so it does not jump after the program was
/// suspended. It is the frame period at the lowest `--fps`, so the fire keeps real time.
const MAX_STEP: f32 = 1.0;

fn main() -> ExitCode {
    let command = match args::parse(std::env::args_os().skip(1)) {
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
        args::Command::Run(options) => run(options),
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

/// Runs the fire until a key, a signal or `--frames` ends it. Frames come at a fixed
/// pace. A frame that is late is not made up, so a slow terminal gets fewer frames.
fn run(options: &args::Options) -> io::Result<()> {
    let seed = options.seed.unwrap_or_else(controls::random);
    let mut controls = Controls::new(options.params, seed);
    let mut terminal = Terminal::enter()?;
    let mut fire = Fire::new(seed);
    let mut frame = Frame::new(0, 0);
    let mut encoder = Encoder::new();
    let mut bytes = Vec::new();
    let mut keys = Vec::new();
    let period = Duration::from_secs(1) / options.fps;
    let mut frames = 0;
    let mut last = Instant::now();
    let mut next = last;

    loop {
        terminal.wait(next, &mut keys)?;
        let now = Instant::now();
        for key in keys.drain(..) {
            match press(key, &mut controls, &mut fire, now) {
                Some(Action::Quit) => return Ok(()),
                // A fresh fire's clock starts at the key, so it opens over the five
                // seconds that follow.
                Some(Action::Relight) => last = now,
                _ => {}
            }
        }
        if term::interrupted().is_some() {
            return Ok(());
        }
        if now < next {
            continue;
        }

        fire.step((now - last).as_secs_f32().min(MAX_STEP), &controls.params);
        last = now;
        let (columns, rows) = terminal.size()?;
        if (frame.width(), frame.height()) != (columns, 2 * rows) {
            frame.resize(columns, 2 * rows);
        }
        fire.render(&mut frame);
        bytes.clear();
        let text = controls.overlay(now, columns, rows);
        encoder.encode(&frame, text.as_ref(), &mut bytes);
        terminal.write(&bytes)?;

        frames += 1;
        if options.frames == Some(frames) {
            return Ok(());
        }
        next = (next + period).max(Instant::now());
    }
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
fn press(key: Key, controls: &mut Controls, fire: &mut Fire, now: Instant) -> Option<Action> {
    let action = controls::action(key)?;
    match action {
        Action::Quit => {}
        Action::Relight => {
            controls.apply(action, now);
            *fire = Fire::new(controls.seed);
        }
        _ => controls.apply(action, now),
    }
    Some(action)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ttfp::fire::OPENING;
    use ttfp::params::Params;

    /// `r` puts out the burning fire and lights a fresh one from a new seed, which
    /// opens again from the middle of its bed.
    #[test]
    fn r_lights_a_fresh_fire() {
        let now = Instant::now();
        let mut controls = Controls::new(Params::default(), 7);
        let mut fire = Fire::new(controls.seed);
        fire.render(&mut Frame::new(120, 80));
        for _ in 0..(OPENING as usize + 1) * 30 {
            fire.step(1.0 / 30.0, &controls.params);
        }
        let open = fire.extent().0;
        let action = press(Key::Char('r'), &mut controls, &mut fire, now);
        assert_eq!(action, Some(Action::Relight));
        assert_ne!(controls.seed, 7, "the seed did not change");
        let fresh = fire.extent().0;
        assert!(
            fresh < 0.5 * open,
            "the fire burns {fresh} m from the middle after r, {open} m before"
        );
    }
}
