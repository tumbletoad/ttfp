use std::fs;
use std::io::{self, IsTerminal};
use std::path::Path;
use std::process::ExitCode;
use std::time::{Duration, Instant};

use ttfp::fire::Fire;
use ttfp::frame::Frame;
use ttfp::term::{self, Encoder, Key, Terminal};

use controls::{Controls, Press};
use meter::Meter;
use settings::{Setting, Settings};

mod args;
mod bench;
mod controls;
mod meter;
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
    let drawn = term::glyphs();
    let mut fire = Fire::new(seed);
    let mut frame = Frame::new(0, 0);
    let mut encoder = Encoder::new();
    let mut bytes = Vec::new();
    let mut keys = Vec::new();
    let mut frames = 0;
    let mut last = Instant::now();
    let mut next = last;
    let mut meter = Meter::default();

    loop {
        terminal.wait(next, &mut keys)?;
        let now = Instant::now();
        match act(keys.drain(..), &mut controls, &mut fire, now, file) {
            Some(Press::Quit) => return Ok(()),
            // A fresh fire's clock starts at the key, so it opens over the seconds
            // that follow.
            Some(Press::Relight) => last = now,
            _ => {}
        }
        if term::interrupted().is_some() {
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
        frame.resize(columns, rows, controls.settings.glyphs.unwrap_or(drawn));
        fire.render(&mut frame);
        meter.draw(controls.settings.meter, now, &mut frame);
        bytes.clear();
        let text = controls.overlay(now, &mut frame, meter.note().as_deref());
        encoder.encode(&frame, text.as_ref(), &mut bytes);
        terminal.write(&bytes)?;
        meter.sent(now);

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

/// Acts on a batch of keys in order: `r` lights a fresh fire, which opens anew, and
/// other keys change the controls. Writes each setting a key moved into `file`, if there
/// is one, at the value that key gave it, so a later `r` in the batch does not change
/// what is kept. A file that cannot be written leaves the fire burning as it is. Returns
/// `Quit` if a key put the fire out, else `Relight` if one lit a fresh fire.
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
        let before = controls.settings.params;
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
            Some(Press::Reset) => {
                for corner in settings::CORNERS {
                    if corner.value(&before) != corner.value(&controls.settings.params) {
                        let setting = Setting::Gas(corner);
                        changes.push((setting, setting.text(&controls.settings)));
                    }
                }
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
            controls.overlay(now, &mut frame, None);
        }
    }

    /// A change made with a key goes into the settings file, and the next run starts
    /// from it. A flag sets its value for its own run only.
    #[test]
    fn a_change_is_kept_for_the_next_run_but_a_flag_is_not() {
        let scratch = settings::Scratch::new("run");
        let file = scratch.file();
        let first = start(&file, &["--intensity", "0.9", "--fps", "120"]);
        assert_eq!((first.params.intensity, first.fps), (0.9, Some(120)));

        let flags = ["--intensity", "0.9", "--fps", "120"];
        run_keys(
            &file,
            &flags,
            &[
                &[Key::Char('?')],
                &[Key::Down, Key::Down],
                &[Key::Right],
                &[Key::Esc, Key::Char('S')],
                &[Key::Char('r')],
            ],
        );

        let next = start(&file, &[]);
        let defaults = Settings::default();
        assert_eq!(next.params.draft, 0.4, "changed in the panel");
        assert_eq!(next.params.sparks, 0.5, "changed with its key");
        assert_eq!(
            next.params.intensity, defaults.params.intensity,
            "a flag, and r"
        );
        assert_eq!(next.fps, defaults.fps, "a flag");
    }

    /// A key that moves a setting and an `r` after it in the same read keep the value
    /// the key chose, not the one `r` drew.
    #[test]
    fn a_change_keeps_its_value_when_r_follows_in_the_same_read() {
        let scratch = settings::Scratch::new("batch");
        // `r` draws 0.3 one time in eleven, so one run could pass by chance.
        for _ in 0..20 {
            let file = scratch.write("sparks = 0.2\n");
            run_keys(
                &file,
                &[],
                &[&[Key::Char('S'), Key::Char('r'), Key::Char('q')]],
            );
            assert_eq!(start(&file, &[]).params.sparks, 0.3);
        }
    }

    /// The wood's gas changed on the advanced page is kept for the next run, and so is
    /// its return to the defaults, which writes only the end that was changed.
    #[test]
    fn the_gas_and_its_defaults_are_kept() {
        let scratch = settings::Scratch::new("gas-keys");
        let file = scratch.file();
        let advanced: [&[Key]; 3] = [&[Key::Char('?')], &[Key::Up], &[Key::Right]];
        run_keys(&file, &[], &[&advanced[..], &[&[Key::Right]]].concat());
        let gas = start(&file, &[]).params.gas;
        assert!(
            (gas[0][0] - ttfp::params::GAS[0][0] - 0.1).abs() < 1e-5,
            "{gas:?}"
        );
        run_keys(
            &file,
            &[],
            &[&advanced[..], &[&[Key::Up], &[Key::Right]]].concat(),
        );
        assert_eq!(start(&file, &[]), Settings::default());
        let text = std::fs::read_to_string(&file).unwrap();
        let keys: Vec<_> = text
            .lines()
            .filter(|l| !l.starts_with('#'))
            .filter_map(|l| l.split(" = ").next())
            .collect();
        assert_eq!(keys, ["gas-compact-0"], "{text}");
    }

    /// A key at the end of a setting's range saves nothing, so the value a flag gave
    /// does not get into the file.
    #[test]
    fn a_key_that_moves_nothing_saves_nothing() {
        let scratch = settings::Scratch::new("limit");
        let file = scratch.write("spread = 0.3\n");
        let panel = [Key::Char('?'), Key::Up, Key::Up, Key::Up, Key::Right];
        run_keys(
            &file,
            &["--spread", "1", "--fps", "none"],
            &[&[Key::Char('W')], &panel, &[Key::Char('q')]],
        );
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "spread = 0.3\n");
    }
}
