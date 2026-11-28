//! Command-line flags, parsed by hand.

use std::ffi::OsString;
use std::str::FromStr;

use crate::settings::{Setting, Settings};

pub const HELP: &str = "\
ttfp: a fireplace for your terminal

Usage: ttfp [options]

Options:
  --intensity X  how much fire, 0 to 1 (default 0.6)
  --spread X     how wide the fire is, 0 to 1 (default 1)
  --draft X      how restless the air is, 0 to 1 (default 0.3)
  --chimney X    how wide the chimney draws, 0 to 1 (default 0.8)
  --sparks X     how many sparks fly, 0 to 1 (default 0.4)
  --fps N        the most frames per second, 1 to 240, or none (default 30)
  --seed N       repeat the fire of an earlier run (default: a new fire each run)
  --frames N     stop after N frames
  -h, --help     show this help
  -V, --version  show the version

Keys while it burns:
  ?, h            open or close the settings
  Up, Down        more or less fire, or in the settings: choose a setting
  Right, Left     more or less draft, or in the settings: change it
  W, w            wider or narrower fire
  C, c            wider or narrower chimney
  S, s            more or fewer sparks
  r               a fresh fire with random settings
  q, Esc, Ctrl+C  put the fire out

A setting you change with a key is kept for the next run. A flag sets its
value for one run only.
";

#[derive(Debug, PartialEq)]
pub enum Command {
    Run(Options),
    Help,
    Version,
}

#[derive(Debug, PartialEq)]
pub struct Options {
    pub settings: Settings,
    pub seed: Option<u64>,
    pub frames: Option<u64>,
}

/// Parses the flags. A setting's flag overrides its value in `settings`, the values the
/// run starts from otherwise.
pub fn parse(
    args: impl IntoIterator<Item = OsString>,
    settings: Settings,
) -> Result<Command, String> {
    let mut options = Options {
        settings,
        seed: None,
        frames: None,
    };
    let mut args = args.into_iter();
    while let Some(arg) = args.next() {
        let arg = arg.to_string_lossy().into_owned();
        let mut value = || {
            args.next()
                .map(|v| v.to_string_lossy().into_owned())
                .ok_or(format!("{arg} needs a value"))
        };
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
            _ => {
                let setting = arg.strip_prefix("--").and_then(Setting::named);
                let setting = setting.ok_or(format!("unknown argument '{arg}'"))?;
                let value = value()?;
                setting
                    .parse(&value, &mut options.settings)
                    .map_err(|range| format!("{arg} must be {range}, not '{value}'"))?;
            }
        }
    }
    Ok(Command::Run(options))
}

fn number<T: FromStr>(arg: &str, value: &str) -> Result<T, String> {
    value
        .parse()
        .map_err(|_| format!("{arg} needs a whole number, not '{value}'"))
}

#[cfg(test)]
mod tests {
    use super::*;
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
            seed: None,
            frames: None,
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
            fps: Some(60),
        };
        assert_eq!(options.settings, want);
    }

    #[test]
    fn accepts_flags() {
        let want = Options {
            settings: Settings {
                fps: Some(60),
                ..Settings::default()
            },
            seed: Some(18446744073709551615),
            frames: Some(5),
        };
        let got = parse_str(&[
            "--fps",
            "60",
            "--seed",
            "18446744073709551615",
            "--frames",
            "5",
        ]);
        assert_eq!(got, Ok(Command::Run(want)));
        assert_eq!(parse_str(&["--fps", "1"]).map(|_| ()), Ok(()));
        assert_eq!(parse_str(&["--fps", "240"]).map(|_| ()), Ok(()));
        let uncapped = parse_str(&["--fps", "none"]);
        assert!(matches!(uncapped, Ok(Command::Run(o)) if o.settings.fps.is_none()));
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
            "0.9",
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
        assert_eq!(params(&["--draft", ".25"]).draft, 0.25);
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
            "--seed",
            "--frames",
        ] {
            assert!(help.contains(flag), "{flag}");
        }
        let p = Params::default();
        for (flag, value) in [
            ("intensity", p.intensity),
            ("spread", p.spread),
            ("draft", p.draft),
            ("chimney", p.chimney),
            ("sparks", p.sparks),
        ] {
            let line = help
                .lines()
                .find(|l| l.contains(&format!("--{flag}")))
                .unwrap();
            assert!(line.contains(&format!("(default {value})")), "{line}");
        }
    }

    #[test]
    fn rejects_bad_input() {
        for args in [
            &["--fps"][..],
            &["--fps", "0"],
            &["--fps", "241"],
            &["--fps", "fast"],
            &["--fps", "None"],
            &["--seed", "-1"],
            &["--frames", "1.5"],
            &["--frames", "0"],
            &["--intensity"],
            &["--intensity", "1.1"],
            &["--intensity", "-0.1"],
            &["--spread", "2"],
            &["--draft", "nan"],
            &["--draft", "inf"],
            &["--sparks", "many"],
            &["--chimney", "1.5"],
            &["--chimney"],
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
