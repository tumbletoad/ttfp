use std::io::{self, IsTerminal};
use std::process::ExitCode;
use std::time::{Duration, Instant};

use ttfp::fire::Fire;
use ttfp::frame::Frame;
use ttfp::term::{self, Encoder, Terminal};

use controls::{Action, Controls};

mod args;
mod controls;

/// The longest step the fire takes at once, so it does not jump after the program was
/// suspended. It is the frame period at the lowest `--fps`, so the fire keeps real time.
const MAX_STEP: f32 = 1.0;

fn main() -> ExitCode {
    let options = match args::parse(std::env::args_os().skip(1)) {
        Ok(args::Command::Run(options)) => options,
        Ok(args::Command::Help) => {
            print!("{}", args::HELP);
            return ExitCode::SUCCESS;
        }
        Ok(args::Command::Version) => {
            println!("ttfp {}", env!("CARGO_PKG_VERSION"));
            return ExitCode::SUCCESS;
        }
        Err(message) => {
            eprintln!("ttfp: {message}\nTry 'ttfp --help'.");
            return ExitCode::from(2);
        }
    };
    if !io::stdout().is_terminal() {
        eprintln!("ttfp: the output is not a terminal. Run ttfp in a terminal window.");
        return ExitCode::FAILURE;
    }

    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        term::restore();
        default_hook(info);
    }));

    match run(&options) {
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
            match controls::action(key) {
                Some(Action::Quit) => return Ok(()),
                Some(Action::Relight) => {
                    controls.apply(Action::Relight, now);
                    fire = Fire::new(controls.seed);
                }
                Some(action) => controls.apply(action, now),
                None => {}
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
