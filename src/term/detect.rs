//! Which glyphs the terminal draws itself. No escape sequence tells, so the terminal is
//! known by its name and version in the environment. A glyph that a terminal takes from
//! a font leaves seams between cells, so a terminal not named here, or of a version not
//! known to draw them, gets the half block, which every terminal draws.

use crate::frame::Glyphs;

/// The glyphs the terminal that the environment names draws itself. `var` reads an
/// environment variable, and `host` gives the program file of the Windows Terminal this
/// program runs in, which only Windows Terminal is asked for.
pub fn glyphs(
    var: impl Fn(&str) -> Option<String>,
    host: impl FnOnce() -> Option<String>,
) -> Glyphs {
    let term = var("TERM").unwrap_or_default();
    // A multiplexer draws nothing itself, and the terminal outside it is unknown.
    if var("TMUX").is_some() || term.starts_with("screen") || term.starts_with("tmux") {
        return Glyphs::Half;
    }
    let program = var("TERM_PROGRAM");
    let version = || var("TERM_PROGRAM_VERSION").unwrap_or_default();
    // TERM is the innermost terminal's own, where the others may be left by a terminal
    // it was started from, so a terminal that TERM names wins.
    match term.as_str() {
        "alacritty" => return Glyphs::Half,
        "xterm-kitty" | "foot" | "foot-extra" => return Glyphs::Sextant,
        // Every Ghostty draws sextants; its version tells of octants.
        "xterm-ghostty" if program.as_deref() != Some("ghostty") => return Glyphs::Sextant,
        _ => {}
    }
    let named = match program.as_deref() {
        Some("vscode") => Some(Glyphs::Half),
        Some("Apple_Terminal") => Some(Glyphs::Half),
        Some("iTerm.app") => Some(iterm(&version())),
        Some("WezTerm") => Some(wezterm(&version())),
        Some("ghostty") => Some(ghostty(&version())),
        _ => None,
    };
    let number = |name| var(name).and_then(|v| v.trim().parse::<u32>().ok());
    // Konsole draws octants badly, so it goes first where both are set. Windows Terminal
    // goes last, as finding its program file takes a snapshot of the processes.
    named
        .or_else(|| {
            number("KONSOLE_VERSION").map(|v| pick(v >= 220400, Glyphs::Sextant, Glyphs::Half))
        })
        .or_else(|| {
            number("VTE_VERSION").map(|v| match v {
                7800.. => Glyphs::Octant,
                6000.. => Glyphs::Sextant,
                _ => Glyphs::Half,
            })
        })
        .or_else(|| var("WT_SESSION").map(|_| windows_terminal(host().as_deref())))
        .unwrap_or(Glyphs::Half)
}

/// Windows Terminal draws sextants from 1.25.2733. It names no version, but its program
/// file, `path`, lies in the folder of its package, which carries the version, such as
/// `Microsoft.WindowsTerminal_1.25.3131.0_x64__8wekyb3d8bbwe`.
fn windows_terminal(path: Option<&str>) -> Glyphs {
    let version = path.and_then(|path| {
        let folder = path.rsplit(['\\', '/']).nth(1)?;
        let (package, rest) = folder.split_once('_')?;
        package
            .starts_with("Microsoft.WindowsTerminal")
            .then(|| rest.split('_').next())?
    });
    let drawn = version.is_some_and(|v| since(v, &[1, 25, 2733]));
    pick(drawn, Glyphs::Sextant, Glyphs::Half)
}

/// Ghostty draws sextants from 1.0 and octants from 1.2.
fn ghostty(version: &str) -> Glyphs {
    let sextant = pick(since(version, &[1]), Glyphs::Sextant, Glyphs::Half);
    pick(since(version, &[1, 2]), Glyphs::Octant, sextant)
}

/// iTerm2 draws sextants from 3.6.7, and no octants.
fn iterm(version: &str) -> Glyphs {
    pick(since(version, &[3, 6, 7]), Glyphs::Sextant, Glyphs::Half)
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

    /// The glyphs for an environment of `pairs`, in a Windows Terminal at `host`.
    fn detect(pairs: &[(&str, &str)], host: Option<&str>) -> Glyphs {
        let var = |name: &str| {
            let pair = pairs.iter().find(|(n, _)| *n == name);
            pair.map(|(_, v)| v.to_string())
        };
        glyphs(var, || host.map(str::to_string))
    }

    fn from_env(pairs: &[(&str, &str)]) -> Glyphs {
        detect(pairs, None)
    }

    /// Each terminal in the research tables, by what its environment says of it.
    #[test]
    fn the_environment_names_the_terminal() {
        use Glyphs::*;
        for (env, want) in [
            (&[("TERM_PROGRAM", "iTerm.app")][..], Half),
            (
                &[
                    ("TERM_PROGRAM", "iTerm.app"),
                    ("TERM_PROGRAM_VERSION", "3.6.6"),
                ],
                Half,
            ),
            (
                &[
                    ("TERM_PROGRAM", "iTerm.app"),
                    ("TERM_PROGRAM_VERSION", "3.6.7"),
                ],
                Sextant,
            ),
            (
                &[
                    ("TERM_PROGRAM", "iTerm.app"),
                    ("TERM_PROGRAM_VERSION", "3.7.0beta1"),
                ],
                Sextant,
            ),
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
            (&[("TERM", "xterm-ghostty")], Sextant),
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

    /// Alacritty draws sextants only from 0.13.2, and names no version.
    #[test]
    fn alacritty_gets_the_half_block() {
        assert_eq!(from_env(&[("TERM", "alacritty")]), Glyphs::Half);
    }

    /// A terminal started from another inherits that one's variables, but sets its own
    /// TERM, so the terminal TERM names wins.
    #[test]
    fn the_innermost_terminal_wins() {
        use Glyphs::*;
        let wt = Some(
            r"C:\Program Files\WindowsApps\Microsoft.WindowsTerminal_1.25.3131.0_x64__8wekyb3d8bbwe\WindowsTerminal.exe",
        );
        for (env, want) in [
            (&[("TERM", "alacritty"), ("VTE_VERSION", "7800")][..], Half),
            (
                &[("TERM", "alacritty"), ("KONSOLE_VERSION", "250800")],
                Half,
            ),
            (&[("TERM", "alacritty"), ("WT_SESSION", "f00d")], Half),
            (
                &[
                    ("TERM", "alacritty"),
                    ("TERM_PROGRAM", "ghostty"),
                    ("TERM_PROGRAM_VERSION", "1.2.3"),
                ],
                Half,
            ),
            (
                &[("TERM", "xterm-kitty"), ("TERM_PROGRAM", "vscode")],
                Sextant,
            ),
            (&[("TERM", "foot"), ("VTE_VERSION", "7800")], Sextant),
            (
                &[
                    ("TERM", "xterm-ghostty"),
                    ("TERM_PROGRAM", "Apple_Terminal"),
                ],
                Sextant,
            ),
            (
                &[
                    ("TERM", "xterm-ghostty"),
                    ("TERM_PROGRAM", "ghostty"),
                    ("TERM_PROGRAM_VERSION", "1.2.3"),
                ],
                Octant,
            ),
        ] {
            assert_eq!(detect(env, wt), want, "{env:?}");
        }
    }

    /// Finding Windows Terminal's program file takes a snapshot of every process, so it
    /// is only looked for when nothing else names the terminal.
    #[test]
    fn the_host_is_looked_for_only_for_windows_terminal() {
        for env in [
            &[("TERM_PROGRAM", "vscode"), ("WT_SESSION", "f00d")][..],
            &[("TERM", "alacritty"), ("WT_SESSION", "f00d")],
            &[("VTE_VERSION", "7800"), ("WT_SESSION", "f00d")],
            &[("TERM", "xterm-256color")],
        ] {
            let var = |name: &str| {
                let pair = env.iter().find(|(n, _)| *n == name);
                pair.map(|(_, v)| v.to_string())
            };
            glyphs(var, || panic!("looked for the host in {env:?}"));
        }
    }

    /// Windows Terminal draws sextants from 1.25.2733, and only its program file tells
    /// its version. Where that cannot be read, it gets the half block.
    #[test]
    fn windows_terminal_by_its_version() {
        use Glyphs::*;
        let session = [("WT_SESSION", "f00d")];
        let host = |package: &str| {
            format!(r"C:\Program Files\WindowsApps\{package}__8wekyb3d8bbwe\WindowsTerminal.exe")
        };
        for (package, want) in [
            ("Microsoft.WindowsTerminal_1.25.3131.0_x64", Sextant),
            ("Microsoft.WindowsTerminal_1.25.2733.0_x64", Sextant),
            (
                "Microsoft.WindowsTerminalPreview_1.26.3133.0_arm64",
                Sextant,
            ),
            ("Microsoft.WindowsTerminalPreview_1.25.1912.0_x64", Half),
            ("Microsoft.WindowsTerminal_1.24.12741.0_x64", Half),
        ] {
            assert_eq!(detect(&session, Some(&host(package))), want, "{package}");
        }
        let unpacked = r"C:\tools\terminal-1.25.3131.0\WindowsTerminal.exe";
        assert_eq!(detect(&session, Some(unpacked)), Half, "no package");
        assert_eq!(detect(&session, None), Half, "no host found");
        let in_vscode = [("TERM_PROGRAM", "vscode"), ("WT_SESSION", "f00d")];
        let current = host("Microsoft.WindowsTerminal_1.25.3131.0_x64");
        assert_eq!(detect(&in_vscode, Some(&current)), Half);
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
}
