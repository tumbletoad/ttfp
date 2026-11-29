//! Which glyphs the terminal draws itself. No escape sequence tells, so the terminal is
//! known by name: from its reply to `XTVERSION`, else from the environment. A glyph
//! that a terminal takes from a font leaves seams between cells, so a terminal not
//! named here gets the half block, which every terminal draws.

use crate::frame::Glyphs;

/// The glyphs the terminal that the environment names draws itself. `var` reads an
/// environment variable.
pub fn glyphs(var: impl Fn(&str) -> Option<String>) -> Glyphs {
    let term = var("TERM").unwrap_or_default();
    // A multiplexer draws nothing itself, and the terminal outside it is unknown.
    if var("TMUX").is_some() || term.starts_with("screen") || term.starts_with("tmux") {
        return Glyphs::Half;
    }
    let version = || var("TERM_PROGRAM_VERSION").unwrap_or_default();
    let named = match var("TERM_PROGRAM").as_deref() {
        Some("vscode") => Some(Glyphs::Half),
        Some("Apple_Terminal") => Some(Glyphs::Half),
        Some("iTerm.app") => Some(Glyphs::Sextant),
        Some("WezTerm") => Some(wezterm(&version())),
        Some("ghostty") => Some(ghostty(&version())),
        _ => None,
    };
    let named = named.or(match term.as_str() {
        "xterm-kitty" | "xterm-ghostty" | "foot" | "foot-extra" | "alacritty" => {
            Some(Glyphs::Sextant)
        }
        _ => None,
    });
    let number = |name| var(name).and_then(|v| v.trim().parse::<u32>().ok());
    // Konsole draws octants badly, so it goes first where both are set.
    let named = named
        .or(number("KONSOLE_VERSION").map(|v| pick(v >= 220400, Glyphs::Sextant, Glyphs::Half)))
        .or(number("VTE_VERSION").map(|v| match v {
            7800.. => Glyphs::Octant,
            6000.. => Glyphs::Sextant,
            _ => Glyphs::Half,
        }))
        .or(var("WT_SESSION").map(|_| Glyphs::Sextant));
    named.unwrap_or(Glyphs::Half)
}

/// The glyphs the terminal that answered `XTVERSION` with `reply` draws itself, such as
/// `kitty(0.40.1)` or `tmux 3.5a`, or `None` for a terminal not known here.
pub fn from_version(reply: &str) -> Option<Glyphs> {
    let (name, version) = reply
        .split_once(['(', ' '])
        .map_or((reply, ""), |(n, v)| (n, v.trim_end_matches(')')));
    Some(match name {
        "kitty" => pick(since(version, &[0, 40]), Glyphs::Octant, Glyphs::Sextant),
        "foot" => pick(since(version, &[1, 20]), Glyphs::Octant, Glyphs::Sextant),
        "ghostty" => ghostty(version),
        "WezTerm" => wezterm(version),
        "iTerm2" => Glyphs::Sextant,
        "XTerm" | "tmux" | "xterm.js" => Glyphs::Half,
        _ => return None,
    })
}

/// Ghostty draws sextants from 1.0 and octants from 1.2.
fn ghostty(version: &str) -> Glyphs {
    let sextant = pick(since(version, &[1]), Glyphs::Sextant, Glyphs::Half);
    pick(since(version, &[1, 2]), Glyphs::Octant, sextant)
}

/// WezTerm draws sextants from 20210814. Its octants are only in nightly builds.
fn wezterm(version: &str) -> Glyphs {
    pick(since(version, &[20210814]), Glyphs::Sextant, Glyphs::Half)
}

fn pick(new: bool, then: Glyphs, before: Glyphs) -> Glyphs {
    if new { then } else { before }
}

/// Whether `version`, such as `0.40.1` or `20240203-110809-5046fc22`, is `least` or
/// later. Only the numbers at its start count.
fn since(version: &str, least: &[u32]) -> bool {
    let leading = |part: &str| {
        let digits = part.split(|c: char| !c.is_ascii_digit()).next()?;
        digits.parse().ok()
    };
    let numbers: Vec<u32> = version.split('.').map_while(leading).collect();
    numbers.as_slice() >= least
}

#[cfg(test)]
mod tests {
    use super::*;

    fn from_env(pairs: &[(&str, &str)]) -> Glyphs {
        glyphs(|name| {
            let pair = pairs.iter().find(|(n, _)| *n == name);
            pair.map(|(_, v)| v.to_string())
        })
    }

    /// Each terminal in the research tables, by what its environment says of it.
    #[test]
    fn the_environment_names_the_terminal() {
        use Glyphs::*;
        for (env, want) in [
            (&[("WT_SESSION", "f00d")][..], Sextant),
            (&[("TERM_PROGRAM", "vscode"), ("WT_SESSION", "f00d")], Half),
            (&[("TERM_PROGRAM", "iTerm.app")], Sextant),
            (&[("TERM_PROGRAM", "Apple_Terminal")], Half),
            (
                &[
                    ("TERM_PROGRAM", "WezTerm"),
                    ("TERM_PROGRAM_VERSION", "20240203-110809-5046fc22"),
                ],
                Sextant,
            ),
            (
                &[
                    ("TERM_PROGRAM", "WezTerm"),
                    ("TERM_PROGRAM_VERSION", "20210502-154244-3f7122cb"),
                ],
                Half,
            ),
            (
                &[
                    ("TERM_PROGRAM", "ghostty"),
                    ("TERM_PROGRAM_VERSION", "1.2.3"),
                ],
                Octant,
            ),
            (
                &[
                    ("TERM_PROGRAM", "ghostty"),
                    ("TERM_PROGRAM_VERSION", "1.1.0"),
                ],
                Sextant,
            ),
            (&[("TERM", "xterm-kitty")], Sextant),
            (&[("TERM", "foot")], Sextant),
            (&[("TERM", "alacritty")], Sextant),
            (&[("VTE_VERSION", "7800")], Octant),
            (&[("VTE_VERSION", "6003")], Sextant),
            (&[("VTE_VERSION", "5202")], Half),
            (&[("KONSOLE_VERSION", "220400")], Sextant),
            (&[("KONSOLE_VERSION", "210804")], Half),
            (
                &[("KONSOLE_VERSION", "250800"), ("VTE_VERSION", "7800")],
                Sextant,
            ),
            (&[("TERM", "xterm-256color")], Half),
            (&[], Half),
        ] {
            assert_eq!(from_env(env), want, "{env:?}");
        }
    }

    /// Inside tmux or screen the outer terminal is unknown, whatever it left behind.
    #[test]
    fn a_multiplexer_gets_the_half_block() {
        for env in [
            &[
                ("TMUX", "/tmp/tmux-1000/default,1,0"),
                ("WT_SESSION", "f00d"),
            ][..],
            &[
                ("TERM_PROGRAM", "tmux"),
                ("TERM", "tmux-256color"),
                ("VTE_VERSION", "7800"),
            ],
            &[
                ("TERM", "screen-256color"),
                ("TERM_PROGRAM", "ghostty"),
                ("TERM_PROGRAM_VERSION", "1.2.0"),
            ],
        ] {
            assert_eq!(from_env(env), Glyphs::Half, "{env:?}");
        }
    }

    #[test]
    fn the_version_reply_names_the_terminal() {
        use Glyphs::*;
        for (reply, want) in [
            ("kitty(0.40.1)", Some(Octant)),
            ("kitty(0.39.1)", Some(Sextant)),
            ("foot(1.20.2)", Some(Octant)),
            ("foot(1.16.0)", Some(Sextant)),
            ("ghostty 1.2.0", Some(Octant)),
            ("ghostty 1.1.3", Some(Sextant)),
            ("WezTerm 20240203-110809-5046fc22", Some(Sextant)),
            ("iTerm2 3.5.10", Some(Sextant)),
            ("XTerm(398)", Some(Half)),
            ("tmux 3.5a", Some(Half)),
            ("xterm.js(5.5.0)", Some(Half)),
            ("Contour 0.5.1", None),
            ("", None),
        ] {
            assert_eq!(from_version(reply), want, "{reply:?}");
        }
    }
}
