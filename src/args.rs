//! Command-line flags, parsed by hand.

use std::ffi::OsString;
use std::path::PathBuf;
use std::str::FromStr;

use crate::meter::Mode;
use crate::settings::{Knob, Setting, Settings};

use crate::bench;

pub const HELP: &str = "\
ttfp: a fireplace for your terminal

Usage: ttfp [options]

Options:
  --intensity P  how much fire, 0 to 100% (default 60%): smouldering wood at
                 0, a roaring fire at 100. 1 is 1%, and 1.0, as older versions
                 took it, is 100%
  --spread X     how wide the fire is, 0 to 1 (default 1)
  --draft X      how restless the air is, 0 to 1 (default: drawn, 0.2 to 0.8)
  --chimney X    how wide the chimney draws, 0 to 1 (default: drawn, as draft)
  --sparks X     how many sparks fly, 0 to 1 (default: drawn, as draft)
  --fps F        auto, 60, 30 or 20 (default auto): frames per second; auto
                 takes 60, and 30 or 20 while the machine cannot keep up
  --glyphs G     auto, half or sextant (default auto): what each cell of the
                 window draws, 6 pixels with sextants or 2 with half blocks;
                 auto takes sextants unless the terminal is known not to draw
                 them. If the fire looks garbled, use half
  --meter M      off, power, or full (default off): red segment digits with
                 the machine's power draw, or that with the frame rate, the
                 frame time and ttfp's own share of a processor core
  --seed N       repeat the fire of an earlier run, with the draft, chimney and
                 sparks it drew (default: a new fire each run)
  --frames N     stop after N frames
  --seconds N    stop after N seconds
  --record FILE  write how the run went to FILE as JSON when it ends: when
                 each frame was written, its rate, steps and bytes, the window,
                 and late and dropped frames. The fire burns as without it
  --bench P      time a fixed fire and print a report: a run at 30 frames per
                 second, then one as fast as it goes. P is one of
                   quick     the default fire, 150 frames a run, 120x40 headless
                   standard  the default fire, 900 frames a run, 320x100 headless
                   heavy     intensity 100% and sparks 1, 900 frames a run, 430x90
                             headless
  --headless     with --bench: no terminal, a window of the profile's size in
                 cells, every frame encoded and none sent
  --report FILE  with --bench: also write the report to FILE
  -h, --help     show this help
  -V, --version  show the version

Keys while it burns:
  ?, h            open or close the settings
  Up, Down        more or less fire by 1%, or in the settings: choose a setting
  mouse wheel     more or less fire by 5%
  Right, Left     more or less draft, or in the settings: change it
  W, w            wider or narrower fire
  C, c            wider or narrower chimney
  S, s            more or fewer sparks
  r               a fresh fire with random settings
  Esc             close the settings, or put the fire out when they are closed
  q, Ctrl+C       put the fire out

The frame rate, the glyphs and the meter you set while it burns are kept for
the next run. Every run starts at intensity 60% and spread 1, with the draft,
the chimney and the sparks drawn from its seed, and a flag sets one for that
run only. While the fire burns, the terminal sends the mouse
to ttfp, so select text with Shift held.
";

#[derive(Debug, PartialEq)]
pub enum Command {
    Run(Options),
    Bench(bench::Options),
    Help,
    Version,
}

#[derive(Debug, PartialEq)]
pub struct Options {
    pub settings: Settings,
    /// The knobs a flag set, which the start does not draw.
    pub set: Vec<Knob>,
    pub seed: Option<u64>,
    pub frames: Option<u64>,
    pub seconds: Option<u64>,
    pub record: Option<PathBuf>,
}

/// Parses the flags. A setting's flag overrides its value in `settings`, the values the
/// run starts from otherwise.
pub fn parse(
    args: impl IntoIterator<Item = OsString>,
    settings: Settings,
) -> Result<Command, String> {
    let mut options = Options {
        settings,
        set: Vec::new(),
        seed: None,
        frames: None,
        seconds: None,
        record: None,
    };
    let (mut profile, mut headless, mut report) = (None, false, None);
    // The meter and the glyphs as flags set them, which a benchmark takes too: not from
    // the file.
    let mut meter = Mode::Off;
    let mut glyphs = None;
    // The first flag that sets the fire or the run, which a benchmark fixes.
    let mut setting = None;
    let mut args = args.into_iter();
    while let Some(arg) = args.next() {
        let arg = arg.to_string_lossy().into_owned();
        let mut value = || {
            args.next()
                .map(|v| v.to_string_lossy().into_owned())
                .ok_or(format!("{arg} needs a value"))
        };
        let named = arg.strip_prefix("--").and_then(Setting::named);
        if matches!(
            arg.as_str(),
            "--seed" | "--frames" | "--seconds" | "--record"
        ) || named.is_some_and(|s| !matches!(s, Setting::Meter | Setting::Glyphs))
        {
            setting.get_or_insert_with(|| arg.clone());
        }
        match arg.as_str() {
            "-h" | "--help" => return Ok(Command::Help),
            "-V" | "--version" => return Ok(Command::Version),
            "--seed" => options.seed = Some(number(&arg, &value()?)?),
            "--frames" => {
                options.frames = match number(&arg, &value()?)? {
                    0 => return Err("--frames must be at least 1".into()),
                    n => Some(n),
                }
            }
            "--seconds" => {
                options.seconds = match number(&arg, &value()?)? {
                    0 => return Err("--seconds must be at least 1".into()),
                    n => Some(n),
                }
            }
            "--record" => options.record = Some(PathBuf::from(value()?)),
            "--bench" => {
                let name = value()?;
                profile = Some(bench::profile(&name).ok_or_else(|| {
                    let names = bench::NAMES.join(", ");
                    format!("--bench must be one of {names}, not '{name}'")
                })?);
            }
            "--headless" => headless = true,
            "--report" => report = Some(PathBuf::from(value()?)),
            _ => {
                let setting = arg.strip_prefix("--").and_then(Setting::named);
                let setting = setting.ok_or(format!("unknown argument '{arg}'"))?;
                let value = value()?;
                setting
                    .parse(&value, &mut options.settings)
                    .map_err(|range| format!("{arg} must be {range}, not '{value}'"))?;
                match setting {
                    Setting::Meter => meter = options.settings.meter,
                    Setting::Glyphs => glyphs = options.settings.glyphs,
                    Setting::Knob(knob) => options.set.push(knob),
                    Setting::Fps => {}
                }
            }
        }
    }
    match (profile, setting) {
        (None, _) if headless || report.is_some() => {
            Err("--headless and --report go with --bench".into())
        }
        (None, _) => Ok(Command::Run(options)),
        (Some(_), Some(flag)) => Err(format!(
            "--bench burns a fixed fire, so it takes only --headless, --report, --meter and --glyphs, not {flag}"
        )),
        (Some(profile), None) => Ok(Command::Bench(bench::Options {
            profile,
            headless,
            report,
            meter,
            glyphs,
        })),
    }
}

fn number<T: FromStr>(arg: &str, value: &str) -> Result<T, String> {
    value
        .parse()
        .map_err(|_| format!("{arg} needs a whole number, not '{value}'"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pace::Rate;
    use ttfp::frame::Glyphs;
    use ttfp::params::Params;

    fn parse_str(args: &[&str]) -> Result<Command, String> {
        parse(args.iter().map(OsString::from), Settings::default())
    }

    fn params(args: &[&str]) -> Params {
        match parse_str(args) {
            Ok(Command::Run(options)) => options.settings.params,
            other => panic!("{args:?} gave {other:?}"),
        }
    }

    #[test]
    fn defaults() {
        let want = Options {
            settings: Settings::default(),
            set: Vec::new(),
            seed: None,
            frames: None,
            seconds: None,
            record: None,
        };
        assert_eq!(parse_str(&[]), Ok(Command::Run(want)));
    }

    /// The run starts from the kept settings, and each flag overrides its own.
    #[test]
    fn flags_override_the_kept_settings() {
        let kept = Settings {
            params: Params {
                intensity: 0.2,
                draft: 0.7,
                ..Params::default()
            },
            fps: None,
            glyphs: Some(Glyphs::Half),
            meter: Mode::Power,
        };
        let args = ["--draft", "0.1", "--fps", "60"].map(OsString::from);
        let Ok(Command::Run(options)) = parse(args, kept) else {
            panic!("flags rejected");
        };
        let want = Settings {
            params: Params {
                draft: 0.1,
                ..kept.params
            },
            fps: Some(Rate::Sixty),
            glyphs: Some(Glyphs::Half),
            meter: Mode::Power,
        };
        assert_eq!(options.settings, want);
    }

    #[test]
    fn the_glyphs_flag_takes_auto_and_the_two_glyphs() {
        let glyphs = |args: &[&str]| match parse_str(args) {
            Ok(Command::Run(options)) => options.settings.glyphs,
            other => panic!("{args:?} gave {other:?}"),
        };
        assert_eq!(glyphs(&[]), None, "auto by default");
        assert_eq!(glyphs(&["--glyphs", "auto"]), None);
        assert_eq!(glyphs(&["--glyphs", "half"]), Some(Glyphs::Half));
        assert_eq!(glyphs(&["--glyphs", "sextant"]), Some(Glyphs::Sextant));
        for args in [
            &["--glyphs"][..],
            &["--glyphs", "octant"],
            &["--glyphs", "Half"],
        ] {
            assert!(parse_str(args).is_err(), "{args:?} should be rejected");
        }
    }

    #[test]
    fn the_meter_flag_takes_its_three_modes() {
        let meter = |args: &[&str]| match parse_str(args) {
            Ok(Command::Run(options)) => options.settings.meter,
            other => panic!("{args:?} gave {other:?}"),
        };
        assert_eq!(meter(&[]), Mode::Off, "off by default");
        assert_eq!(meter(&["--meter", "off"]), Mode::Off);
        assert_eq!(meter(&["--meter", "power"]), Mode::Power);
        assert_eq!(meter(&["--meter", "full"]), Mode::Full);
        for args in [&["--meter"][..], &["--meter", "on"], &["--meter", "Full"]] {
            assert!(parse_str(args).is_err(), "{args:?} should be rejected");
        }
    }

    #[test]
    fn accepts_flags() {
        let want = Options {
            settings: Settings {
                fps: Some(Rate::Sixty),
                ..Settings::default()
            },
            set: Vec::new(),
            seed: Some(18446744073709551615),
            frames: Some(5),
            seconds: Some(30),
            record: Some(PathBuf::from("run.json")),
        };
        let got = parse_str(&[
            "--fps",
            "60",
            "--seed",
            "18446744073709551615",
            "--frames",
            "5",
            "--seconds",
            "30",
            "--record",
            "run.json",
        ]);
        assert_eq!(got, Ok(Command::Run(want)));
    }

    /// The frame rate takes auto and its three rates, and the flags of earlier versions
    /// for no cap and for 120 frames a second.
    #[test]
    fn the_fps_flag_takes_auto_and_the_three_rates() {
        let fps = |args: &[&str]| match parse_str(args) {
            Ok(Command::Run(options)) => options.settings.fps,
            other => panic!("{args:?} gave {other:?}"),
        };
        assert_eq!(fps(&[]), None, "auto by default");
        assert_eq!(fps(&["--fps", "auto"]), None);
        assert_eq!(fps(&["--fps", "60"]), Some(Rate::Sixty));
        assert_eq!(fps(&["--fps", "30"]), Some(Rate::Thirty));
        assert_eq!(fps(&["--fps", "20"]), Some(Rate::Twenty));
        assert_eq!(fps(&["--fps", "none"]), None);
        assert_eq!(fps(&["--fps", "120"]), Some(Rate::Sixty));
    }

    #[test]
    fn fire_flags_set_the_start_values() {
        let want = Params {
            intensity: 0.9,
            spread: 0.2,
            draft: 0.0,
            chimney: 0.4,
            sparks: 1.0,
        };
        let args = [
            "--intensity",
            "90",
            "--spread",
            "0.2",
            "--draft",
            "0",
            "--chimney",
            "0.4",
            "--sparks",
            "1",
        ];
        assert_eq!(params(&args), want);
        let Ok(Command::Run(options)) = parse_str(&args) else {
            panic!("flags rejected");
        };
        let all = [
            Knob::Intensity,
            Knob::Spread,
            Knob::Draft,
            Knob::Chimney,
            Knob::Sparks,
        ];
        assert_eq!(options.set.len(), all.len(), "{:?}", options.set);
        for knob in all {
            assert!(options.set.contains(&knob), "{knob:?}: the start draws it");
        }
        assert_eq!(params(&["--draft", ".25"]).draft, 0.25);
        assert_eq!(params(&["--intensity", "37%"]).intensity, 0.37);
        assert_eq!(params(&["--intensity", "1"]).intensity, 0.01);
        assert_eq!(params(&["--intensity", "1.0"]).intensity, 1.0, "as before");
        assert_eq!(
            params(&["--intensity", "0.6"]).intensity,
            0.6,
            "a fraction, as before"
        );
    }

    #[test]
    fn bench_flags() {
        let got = parse_str(&["--bench", "heavy", "--headless", "--report", "out.txt"]);
        let want = bench::Options {
            profile: bench::profile("heavy").unwrap(),
            headless: true,
            report: Some(PathBuf::from("out.txt")),
            meter: Mode::Off,
            glyphs: None,
        };
        assert_eq!(got, Ok(Command::Bench(want)));
        let sextants = parse_str(&["--bench", "quick", "--headless", "--glyphs", "sextant"]);
        assert!(
            matches!(&sextants, Ok(Command::Bench(o)) if o.glyphs == Some(Glyphs::Sextant)),
            "{sextants:?}"
        );
        let kept = Settings {
            meter: Mode::Power,
            glyphs: Some(Glyphs::Half),
            ..Settings::default()
        };
        let metered = parse(
            ["--bench", "quick", "--meter", "full"].map(OsString::from),
            kept,
        );
        assert!(
            matches!(&metered, Ok(Command::Bench(o)) if o.meter == Mode::Full),
            "{metered:?}"
        );
        let kept = parse(["--bench", "quick"].map(OsString::from), kept);
        assert!(
            matches!(&kept, Ok(Command::Bench(o)) if o.meter == Mode::Off && o.glyphs.is_none()),
            "the file's meter and glyphs stay out of a benchmark: {kept:?}"
        );
        for args in [
            &["--bench"][..],
            &["--bench", "fast"],
            &["--bench", "quick", "--intensity", "1"],
            &["--bench", "heavy", "--intensity", "60"],
            &["--bench", "quick", "--fps", "30"],
            &["--bench", "quick", "--fps", "60"],
            &["--bench", "quick", "--gas-wide-1", "100"],
            &["--bench", "quick", "--record", "run.json"],
            &["--bench", "quick", "--seconds", "10"],
            &["--headless"],
            &["--report", "out.txt"],
        ] {
            assert!(parse_str(args).is_err(), "{args:?} should be rejected");
        }
    }

    #[test]
    fn help_and_version() {
        assert_eq!(parse_str(&["--help"]), Ok(Command::Help));
        assert_eq!(parse_str(&["-h"]), Ok(Command::Help));
        assert_eq!(parse_str(&["--fps", "60", "--help"]), Ok(Command::Help));
        assert_eq!(parse_str(&["--version"]), Ok(Command::Version));
        assert_eq!(parse_str(&["-V"]), Ok(Command::Version));
    }

    #[test]
    fn help_lists_every_flag() {
        let help = HELP;
        for flag in [
            "--intensity",
            "--spread",
            "--draft",
            "--chimney",
            "--sparks",
            "--fps",
            "--glyphs",
            "--meter",
            "--seed",
            "--frames",
            "--seconds",
            "--record",
            "--bench",
            "--headless",
            "--report",
        ] {
            assert!(help.contains(flag), "{flag}");
        }
        for name in bench::NAMES {
            assert!(help.contains(&format!("  {name}  ")), "{name}");
        }
        let p = Params::default();
        let intensity = help.lines().find(|l| l.contains("--intensity")).unwrap();
        let percent = (p.intensity * 100.0).round();
        assert!(
            intensity.contains(&format!("(default {percent}%)")),
            "{intensity}"
        );
        let line = |flag: &str| {
            let flag = format!("--{flag} ");
            help.lines().find(|l| l.contains(&flag)).unwrap()
        };
        let spread = line("spread");
        assert!(
            spread.contains(&format!("(default {})", p.spread)),
            "{spread}"
        );
        for flag in ["draft", "chimney", "sparks"] {
            assert!(line(flag).contains("(default: drawn"), "{}", line(flag));
        }
    }

    #[test]
    fn rejects_bad_input() {
        for args in [
            &["--fps"][..],
            &["--fps", "0"],
            &["--fps", "45"],
            &["--fps", "241"],
            &["--fps", "fast"],
            &["--fps", "None"],
            &["--fps", "Auto"],
            &["--seed", "-1"],
            &["--frames", "1.5"],
            &["--frames", "0"],
            &["--seconds", "0"],
            &["--seconds", "2.5"],
            &["--record"],
            &["--intensity"],
            &["--intensity", "1.1"],
            &["--intensity", "-0.1"],
            &["--intensity", "101"],
            &["--intensity", "37.5"],
            &["--intensity", "-1"],
            &["--spread", "2"],
            &["--draft", "nan"],
            &["--draft", "inf"],
            &["--sparks", "many"],
            &["--chimney", "1.5"],
            &["--chimney"],
            &["--gas-wide-1", "200"],
            &["--bogus"],
            &["fire"],
            &["--fps=30"],
        ] {
            assert!(parse_str(args).is_err(), "{args:?} should be rejected");
        }
    }

    #[test]
    fn errors_name_the_flag_and_the_value() {
        let error = parse_str(&["--draft", "1.5"]).unwrap_err();
        assert!(
            error.contains("--draft") && error.contains("1.5"),
            "{error}"
        );
    }
}
