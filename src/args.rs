//! Command-line flags, parsed by hand.

use std::ffi::OsString;
use std::str::FromStr;

use ttfp::params::{Fuel, Params};

pub const HELP: &str = "\
ttfp: a fireplace for your terminal

Usage: ttfp [options]

Options:
  --intensity X  how much fire, 0 to 1 (default 0.6)
  --spread X     how wide the fire is, 0 to 1 (default 1)
  --draft X      how restless the air is, 0 to 1 (default 0.3)
  --chimney X    how wide the chimney draws, 0 to 1 (default 0.8)
  --sparks X     how many sparks fly, 0 to 1 (default 0.4)
  --fuel F       wood or gas (default wood)
  --fps N        frames per second, 1 to 240 (default 30)
  --seed N       repeat the fire of an earlier run (default: a new fire each run)
  --frames N     stop after N frames
  -h, --help     show this help
  -V, --version  show the version

Keys while it burns:
  Up, Down        more or less fire
  W, w            wider or narrower fire
  Right, Left     more or less draft
  C, c            wider or narrower chimney
  S, s            more or fewer sparks
  f               wood or gas
  r               a fresh fire with random settings
  ?, h            show or hide the keys
  q, Esc, Ctrl+C  put the fire out
";

#[derive(Debug, PartialEq)]
pub enum Command {
    Run(Options),
    Help,
    Version,
}

#[derive(Debug, PartialEq)]
pub struct Options {
    pub params: Params,
    pub fps: u32,
    pub seed: Option<u64>,
    pub frames: Option<u64>,
}

pub fn parse(args: impl IntoIterator<Item = OsString>) -> Result<Command, String> {
    let mut options = Options {
        params: Params::default(),
        fps: 30,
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
            "--intensity" => options.params.intensity = fraction(&arg, &value()?)?,
            "--spread" => options.params.spread = fraction(&arg, &value()?)?,
            "--draft" => options.params.draft = fraction(&arg, &value()?)?,
            "--chimney" => options.params.chimney = fraction(&arg, &value()?)?,
            "--sparks" => options.params.sparks = fraction(&arg, &value()?)?,
            "--fuel" => {
                options.params.fuel = match value()?.as_str() {
                    "wood" => Fuel::Wood,
                    "gas" => Fuel::Gas,
                    other => return Err(format!("--fuel must be wood or gas, not '{other}'")),
                }
            }
            "--fps" => {
                options.fps = match number(&arg, &value()?)? {
                    n @ 1..=240 => n,
                    n => return Err(format!("--fps must be from 1 to 240, not {n}")),
                }
            }
            "--seed" => options.seed = Some(number(&arg, &value()?)?),
            "--frames" => {
                options.frames = match number(&arg, &value()?)? {
                    0 => return Err("--frames must be at least 1".into()),
                    n => Some(n),
                }
            }
            _ => return Err(format!("unknown argument '{arg}'")),
        }
    }
    Ok(Command::Run(options))
}

fn number<T: FromStr>(arg: &str, value: &str) -> Result<T, String> {
    value
        .parse()
        .map_err(|_| format!("{arg} needs a whole number, not '{value}'"))
}

fn fraction(arg: &str, value: &str) -> Result<f32, String> {
    match value.parse() {
        Ok(x) if (0.0..=1.0).contains(&x) => Ok(x),
        _ => Err(format!("{arg} must be a number from 0 to 1, not '{value}'")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse_str(args: &[&str]) -> Result<Command, String> {
        parse(args.iter().map(OsString::from))
    }

    fn params(args: &[&str]) -> Params {
        match parse_str(args) {
            Ok(Command::Run(options)) => options.params,
            other => panic!("{args:?} gave {other:?}"),
        }
    }

    #[test]
    fn defaults() {
        let want = Options {
            params: Params::default(),
            fps: 30,
            seed: None,
            frames: None,
        };
        assert_eq!(parse_str(&[]), Ok(Command::Run(want)));
    }

    #[test]
    fn accepts_flags() {
        let want = Options {
            params: Params::default(),
            fps: 60,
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
    }

    #[test]
    fn fire_flags_set_the_start_values() {
        let want = Params {
            intensity: 0.9,
            spread: 0.2,
            draft: 0.0,
            chimney: 0.4,
            sparks: 1.0,
            fuel: Fuel::Gas,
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
            "--fuel",
            "gas",
        ];
        assert_eq!(params(&args), want);
        assert_eq!(params(&["--fuel", "wood"]).fuel, Fuel::Wood);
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
            "--fuel",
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
            &["--fuel"],
            &["--fuel", "coal"],
            &["--fuel", "Gas"],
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
        let error = parse_str(&["--fuel", "coal"]).unwrap_err();
        assert!(
            error.contains("wood or gas") && error.contains("coal"),
            "{error}"
        );
    }
}
