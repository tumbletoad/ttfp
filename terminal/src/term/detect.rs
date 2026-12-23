//! Whether the terminal draws sextants itself. No escape sequence tells, so the terminal
//! is known by its name and version in the environment. A terminal that takes sextants
//! from a font leaves seams between cells, or shows no sextants at all. Sextants are the
//! rule, and the half block, which every terminal draws, is left for the terminals known
//! not to draw them.

use crate::frame::Glyphs;

/// The glyphs for the terminal that the environment names. `var` reads an environment
/// variable, and `host` gives the program file of the Windows Terminal this program runs
/// in, which only Windows Terminal is asked for. `console` is whether the program runs in
/// the legacy Windows console, the console's own window.
pub fn glyphs(
    var: impl Fn(&str) -> Option<String>,
    host: impl FnOnce() -> Option<String>,
    console: bool,
) -> Glyphs {
    match font_drawn(var, host, console) {
        true => Glyphs::Half,
        false => Glyphs::Sextant,
    }
}

/// Whether the terminal is known to take sextants from a font. A version that cannot be
/// read counts as a recent one.
fn font_drawn(
    var: impl Fn(&str) -> Option<String>,
    host: impl FnOnce() -> Option<String>,
    console: bool,
) -> bool {
    // The console's window is the innermost terminal, whatever the variables a terminal
    // it was started from left behind.
    if console {
        return true;
    }
    let term = var("TERM").unwrap_or_default();
    // TERM is the innermost terminal's own, where the others may be left by a terminal
    // it was started from, so a terminal that TERM names wins. A multiplexer passes
    // sextants through, so inside tmux or screen the terminal outside it decides, as far
    // as the variables it left behind tell.
    match term.as_str() {
        "linux" | "st" | "rxvt-unicode" => return true,
        t if t.starts_with("st-") || t.starts_with("rxvt") => return true,
        "xterm-kitty" | "foot" | "foot-extra" | "xterm-ghostty" | "alacritty" => return false,
        _ => {}
    }
    let version = || var("TERM_PROGRAM_VERSION").unwrap_or_default();
    let named = match var("TERM_PROGRAM").as_deref() {
        // VS Code changes the colors of sextants for contrast, and Apple Terminal takes
        // them from the font.
        Some("vscode" | "Apple_Terminal") => Some(true),
        Some("iTerm.app") => Some(older(&version(), &[3, 6, 7])),
        Some("WezTerm") => Some(older(&version(), &[20210814])),
        Some("ghostty") => Some(false),
        _ => None,
    };
    // Windows Terminal goes last, as finding its program file takes a snapshot of the
    // processes.
    named
        .or_else(|| var("KONSOLE_VERSION").map(|v| older(&v, &[220400])))
        .or_else(|| var("VTE_VERSION").map(|v| older(&v, &[6000])))
        .or_else(|| var("WT_SESSION").map(|_| host().is_some_and(|p| old_windows_terminal(&p))))
        .unwrap_or(false)
}

/// Whether the Windows Terminal at `path` is older than 1.25.2733, the first to draw
/// sextants. It names no version, but its program file lies in the folder of its package,
/// which carries the version, such as
/// `Microsoft.WindowsTerminal_1.25.3131.0_x64__8wekyb3d8bbwe`.
fn old_windows_terminal(path: &str) -> bool {
    let version = || {
        let folder = path.rsplit(['\\', '/']).nth(1)?;
        let (package, rest) = folder.split_once('_')?;
        package
            .starts_with("Microsoft.WindowsTerminal")
            .then(|| rest.split('_').next())?
    };
    version().is_some_and(|v| older(v, &[1, 25, 2733]))
}

/// Whether `version`, such as `0.40.1` or `20240203-110809-5046fc22`, reads as older
/// than `than`. Only the numbers at its start count, and a version with none is not
/// older.
fn older(version: &str, than: &[u32]) -> bool {
    let leading = |part: &str| {
        let digits = part.split(|c: char| !c.is_ascii_digit()).next()?;
        digits.parse().ok()
    };
    let numbers: Vec<u32> = version.split('.').map_while(leading).collect();
    !numbers.is_empty() && numbers.as_slice() < than
}

#[cfg(test)]
mod tests {
    use super::*;
    use Glyphs::{Half, Sextant};

    /// The glyphs for an environment of `pairs`, in a Windows Terminal at `host`.
    fn detect(pairs: &[(&str, &str)], host: Option<&str>) -> Glyphs {
        glyphs(vars(pairs), || host.map(str::to_string), false)
    }

    fn vars<'a>(pairs: &'a [(&str, &str)]) -> impl Fn(&str) -> Option<String> + 'a {
        |name: &str| {
            let pair = pairs.iter().find(|(n, _)| *n == name);
            pair.map(|(_, v)| v.to_string())
        }
    }

    fn from_env(pairs: &[(&str, &str)]) -> Glyphs {
        detect(pairs, None)
    }

    /// Each terminal in the research tables, by what its environment says of it.
    #[test]
    fn the_environment_names_the_terminal() {
        for (env, want) in [
            (
                &[
                    ("TERM_PROGRAM", "iTerm.app"),
                    ("TERM_PROGRAM_VERSION", "3.6.6"),
                ][..],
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
            (&[("TERM_PROGRAM", "vscode")], Half),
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
                Sextant,
            ),
            (&[("TERM", "xterm-kitty")], Sextant),
            (&[("TERM", "foot")], Sextant),
            (&[("TERM", "xterm-ghostty")], Sextant),
            (&[("TERM", "alacritty")], Sextant),
            (&[("TERM", "linux")], Half),
            (&[("TERM", "st-256color")], Half),
            (&[("TERM", "rxvt-unicode-256color")], Half),
            (&[("VTE_VERSION", "7800")], Sextant),
            (&[("VTE_VERSION", "6003")], Sextant),
            (&[("VTE_VERSION", "5202")], Half),
            (&[("KONSOLE_VERSION", "220400")], Sextant),
            (&[("KONSOLE_VERSION", "210804")], Half),
            (
                &[("KONSOLE_VERSION", "210804"), ("VTE_VERSION", "7800")],
                Half,
            ),
        ] {
            assert_eq!(from_env(env), want, "{env:?}");
        }
    }

    /// A terminal not named, or of a version that cannot be read, gets sextants.
    #[test]
    fn an_unknown_terminal_gets_sextants() {
        for env in [
            &[][..],
            &[("TERM", "xterm-256color")],
            &[("TERM_PROGRAM", "Tabby")],
            &[("TERM_PROGRAM", "iTerm.app")],
            &[("TERM_PROGRAM", "iTerm.app"), ("TERM_PROGRAM_VERSION", "")],
            &[("KONSOLE_VERSION", "")],
        ] {
            assert_eq!(from_env(env), Sextant, "{env:?}");
        }
    }

    /// A terminal started from another inherits that one's variables, but sets its own
    /// TERM, so the terminal TERM names wins.
    #[test]
    fn the_innermost_terminal_wins() {
        let wt = Some(
            r"C:\Program Files\WindowsApps\Microsoft.WindowsTerminal_1.24.12741.0_x64__8wekyb3d8bbwe\WindowsTerminal.exe",
        );
        for (env, want) in [
            (
                &[("TERM", "alacritty"), ("VTE_VERSION", "5202")][..],
                Sextant,
            ),
            (
                &[("TERM", "alacritty"), ("KONSOLE_VERSION", "210804")],
                Sextant,
            ),
            (&[("TERM", "alacritty"), ("WT_SESSION", "f00d")], Sextant),
            (
                &[("TERM", "xterm-kitty"), ("TERM_PROGRAM", "vscode")],
                Sextant,
            ),
            (&[("TERM", "foot"), ("VTE_VERSION", "5202")], Sextant),
            (
                &[
                    ("TERM", "xterm-ghostty"),
                    ("TERM_PROGRAM", "Apple_Terminal"),
                ],
                Sextant,
            ),
            (&[("TERM", "linux"), ("TERM_PROGRAM", "ghostty")], Half),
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
            glyphs(
                vars(env),
                || panic!("looked for the host in {env:?}"),
                false,
            );
        }
    }

    /// Windows Terminal draws sextants from 1.25.2733, and only its program file tells
    /// its version. Where that cannot be read, it is taken for a recent one.
    #[test]
    fn windows_terminal_by_its_version() {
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
        let unpacked = r"C:\tools\terminal-1.24.12741.0\WindowsTerminal.exe";
        assert_eq!(detect(&session, Some(unpacked)), Sextant, "no package");
        assert_eq!(detect(&session, None), Sextant, "no host found");
        let in_vscode = [("TERM_PROGRAM", "vscode"), ("WT_SESSION", "f00d")];
        let current = host("Microsoft.WindowsTerminal_1.25.3131.0_x64");
        assert_eq!(detect(&in_vscode, Some(&current)), Half);
    }

    /// The legacy Windows console draws from its font, whatever terminal it was started
    /// from.
    #[test]
    fn the_legacy_console_gets_the_half_block() {
        let current = r"C:\Program Files\WindowsApps\Microsoft.WindowsTerminal_1.25.3131.0_x64__8wekyb3d8bbwe\WindowsTerminal.exe";
        for env in [
            &[][..],
            &[("WT_SESSION", "f00d")],
            &[("TERM", "xterm-kitty")],
        ] {
            let glyphs = glyphs(vars(env), || Some(current.to_string()), true);
            assert_eq!(glyphs, Half, "{env:?}");
        }
    }

    /// A multiplexer passes sextants through, so inside tmux or screen the terminal
    /// outside it decides, by the variables it left behind, and a terminal started inside
    /// one names itself.
    #[test]
    fn a_multiplexer_leaves_it_to_the_terminal_outside() {
        for (env, expected) in [
            (
                &[
                    ("TMUX", "/tmp/tmux-1000/default,1,0"),
                    ("TERM", "tmux-256color"),
                ][..],
                Sextant,
            ),
            (
                &[
                    ("TERM_PROGRAM", "tmux"),
                    ("TERM", "tmux-256color"),
                    ("VTE_VERSION", "5202"),
                ],
                Half,
            ),
            (
                &[("TERM", "screen-256color"), ("KONSOLE_VERSION", "220400")],
                Sextant,
            ),
            (
                &[
                    ("TMUX", "/tmp/tmux-1000/default,1,0"),
                    ("TERM", "xterm-kitty"),
                    ("VTE_VERSION", "5202"),
                ],
                Sextant,
            ),
        ] {
            assert_eq!(from_env(env), expected, "{env:?}");
        }
    }
}
