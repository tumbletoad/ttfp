use std::hash::{BuildHasher, RandomState};
use std::io::{self, IsTerminal};
use std::process::ExitCode;
use std::time::{Duration, Instant};

use ttfp::fire::Fire;
use ttfp::frame::Frame;
use ttfp::params::Params;
use ttfp::term::{self, Encoder, Key, Terminal};

mod args;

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

/// What a key asks for.
enum Action {
    Quit,
}

fn action(key: Key) -> Option<Action> {
    match key {
        Key::Char('q' | 'Q') | Key::Esc | Key::Ctrl('c') => Some(Action::Quit),
        _ => None,
    }
}

/// Runs the fire until a key, a signal or `--frames` ends it. Frames come at a fixed
/// pace. A frame that is late is not made up, so a slow terminal gets fewer frames.
fn run(options: &args::Options) -> io::Result<()> {
    let seed = options
        .seed
        .unwrap_or_else(|| RandomState::new().hash_one(Instant::now()));
    let mut terminal = Terminal::enter()?;
    let mut fire = Fire::new(seed);
    let params = Params::default();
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
        for key in keys.drain(..) {
            match action(key) {
                Some(Action::Quit) => return Ok(()),
                None => {}
            }
        }
        let now = Instant::now();
        if term::interrupted().is_some() {
            return Ok(());
        }
        if now < next {
            continue;
        }

        fire.step((now - last).as_secs_f32().min(MAX_STEP), &params);
        last = now;
        let (columns, rows) = terminal.size()?;
        if (frame.width(), frame.height()) != (columns, 2 * rows) {
            frame.resize(columns, 2 * rows);
        }
        fire.render(&mut frame);
        bytes.clear();
        encoder.encode(&frame, &mut bytes);
        terminal.write(&bytes)?;

        frames += 1;
        if options.frames == Some(frames) {
            return Ok(());
        }
        next = (next + period).max(Instant::now());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quit_keys() {
        for key in [Key::Char('q'), Key::Esc, Key::Ctrl('c')] {
            assert!(matches!(action(key), Some(Action::Quit)), "{key:?}");
        }
        for key in [Key::Char('x'), Key::Ctrl('z'), Key::Char(' ')] {
            assert!(action(key).is_none(), "{key:?}");
        }
    }
}
