//! Command-line flags, parsed by hand.

use std::ffi::OsString;

pub const HELP: &str = "\
ttfp: a fireplace for your terminal

Usage: ttfp [options]

Options:
  --fps N        frames per second, 1 to 240 (default 30)
  --seed N       repeat the fire of an earlier run (default: a new fire each run)
  --frames N     stop after N frames
  -h, --help     show this help
  -V, --version  show the version

Keys: q, Esc or Ctrl+C put the fire out.
";

#[derive(Debug, PartialEq)]
pub enum Command {
    Run(Options),
    Help,
    Version,
}

#[derive(Debug, PartialEq)]
pub struct Options {
    pub fps: u32,
    pub seed: Option<u64>,
    pub frames: Option<u64>,
}

pub fn parse(args: impl IntoIterator<Item = OsString>) -> Result<Command, String> {
    let mut options = Options {
        fps: 30,
        seed: None,
        frames: None,
    };
    let mut args = args.into_iter();
    while let Some(arg) = args.next() {
        let arg = arg.to_string_lossy().into_owned();
        let mut value = || -> Result<u64, String> {
            let value = args.next().ok_or(format!("{arg} needs a number"))?;
            let value = value.to_string_lossy();
            value
                .parse()
                .map_err(|_| format!("{arg} needs a number, not '{value}'"))
        };
        match arg.as_str() {
            "-h" | "--help" => return Ok(Command::Help),
            "-V" | "--version" => return Ok(Command::Version),
            "--fps" => {
                options.fps = match value()? {
                    n @ 1..=240 => n as u32,
                    n => return Err(format!("--fps must be from 1 to 240, not {n}")),
                }
            }
            "--seed" => options.seed = Some(value()?),
            "--frames" => {
                options.frames = match value()? {
                    0 => return Err("--frames must be at least 1".into()),
                    n => Some(n),
                }
            }
            _ => return Err(format!("unknown argument '{arg}'")),
        }
    }
    Ok(Command::Run(options))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse_str(args: &[&str]) -> Result<Command, String> {
        parse(args.iter().map(OsString::from))
    }

    #[test]
    fn defaults() {
        let want = Options {
            fps: 30,
            seed: None,
            frames: None,
        };
        assert_eq!(parse_str(&[]), Ok(Command::Run(want)));
    }

    #[test]
    fn accepts_flags() {
        let want = Options {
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
    fn help_and_version() {
        assert_eq!(parse_str(&["--help"]), Ok(Command::Help));
        assert_eq!(parse_str(&["-h"]), Ok(Command::Help));
        assert_eq!(parse_str(&["--fps", "60", "--help"]), Ok(Command::Help));
        assert_eq!(parse_str(&["--version"]), Ok(Command::Version));
        assert_eq!(parse_str(&["-V"]), Ok(Command::Version));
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
            &["--bogus"],
            &["fire"],
            &["--fps=30"],
        ] {
            assert!(parse_str(args).is_err(), "{args:?} should be rejected");
        }
    }
}
