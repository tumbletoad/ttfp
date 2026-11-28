//! The settings a person keeps: the fire's five knobs and the frame rate cap, as flags
//! give them, as the panel shows them, and as a file keeps them for the next run.

use std::ffi::OsString;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use ttfp::params::Params;

/// Everything the panel changes.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Settings {
    pub params: Params,
    /// The most frames per second, or `None` for no cap.
    pub fps: Option<u32>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            params: Params::default(),
            fps: Some(30),
        }
    }
}

/// A value of the fire from 0 to 1, which keys step in tenths.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Knob {
    Intensity,
    Spread,
    Draft,
    Chimney,
    Sparks,
}

impl Knob {
    pub fn value(self, params: &Params) -> f32 {
        match self {
            Knob::Intensity => params.intensity,
            Knob::Spread => params.spread,
            Knob::Draft => params.draft,
            Knob::Chimney => params.chimney,
            Knob::Sparks => params.sparks,
        }
    }

    pub fn value_mut(self, params: &mut Params) -> &mut f32 {
        match self {
            Knob::Intensity => &mut params.intensity,
            Knob::Spread => &mut params.spread,
            Knob::Draft => &mut params.draft,
            Knob::Chimney => &mut params.chimney,
            Knob::Sparks => &mut params.sparks,
        }
    }
}

/// One setting: a row of the panel, a key of the file and a flag.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Setting {
    Knob(Knob),
    Fps,
}

/// Every setting, in the order of the panel's rows.
pub const ALL: [Setting; 6] = [
    Setting::Knob(Knob::Intensity),
    Setting::Knob(Knob::Spread),
    Setting::Knob(Knob::Draft),
    Setting::Knob(Knob::Chimney),
    Setting::Knob(Knob::Sparks),
    Setting::Fps,
];

/// The frame rate caps the panel steps through, from low to high. `None` is no cap.
pub const CAPS: [Option<u32>; 4] = [Some(30), Some(60), Some(120), None];

/// How fast a frame rate cap lets frames come, to put caps in order.
pub fn rate(cap: Option<u32>) -> u32 {
    cap.unwrap_or(u32::MAX)
}

impl Setting {
    /// The name in the panel, the file and the flag.
    pub fn name(self) -> &'static str {
        match self {
            Setting::Knob(Knob::Intensity) => "intensity",
            Setting::Knob(Knob::Spread) => "spread",
            Setting::Knob(Knob::Draft) => "draft",
            Setting::Knob(Knob::Chimney) => "chimney",
            Setting::Knob(Knob::Sparks) => "sparks",
            Setting::Fps => "fps",
        }
    }

    pub fn named(name: &str) -> Option<Setting> {
        ALL.into_iter().find(|s| s.name() == name)
    }

    /// Sets this setting in `settings` from `text`, as a flag or the file gives it. A bad
    /// value changes nothing and returns what the value must be.
    pub fn parse(self, text: &str, settings: &mut Settings) -> Result<(), &'static str> {
        match self {
            Setting::Knob(knob) => match text.parse() {
                Ok(x) if (0.0..=1.0).contains(&x) => *knob.value_mut(&mut settings.params) = x,
                _ => return Err("a number from 0 to 1"),
            },
            Setting::Fps => {
                settings.fps = match text {
                    "none" => None,
                    _ => match text.parse() {
                        Ok(n @ 1..=240) => Some(n),
                        _ => return Err("a whole number from 1 to 240, or none"),
                    },
                }
            }
        }
        Ok(())
    }

    /// The value of this setting in `settings`, as the file writes it.
    pub fn text(self, settings: &Settings) -> String {
        match self {
            Setting::Knob(knob) => tenths(knob.value(&settings.params)),
            Setting::Fps => settings.fps.map_or("none".into(), |n| n.to_string()),
        }
    }

    /// Moves this setting one step up or down: a knob onto the next tenth within 0 and
    /// 1, the frame rate onto the next cap in `CAPS`.
    pub fn step(self, settings: &mut Settings, up: bool) {
        match self {
            Setting::Knob(knob) => {
                let value = knob.value_mut(&mut settings.params);
                let direction = if up { 1.0 } else { -1.0 };
                let tenths = *value * 10.0 + direction * 1e-3;
                let tenths = if up { tenths.floor() } else { tenths.ceil() };
                *value = ((tenths + direction) / 10.0).clamp(0.0, 1.0);
            }
            Setting::Fps => {
                let now = rate(settings.fps);
                let next = if up {
                    CAPS.into_iter().find(|&c| rate(c) > now)
                } else {
                    CAPS.into_iter().rev().find(|&c| rate(c) < now)
                };
                settings.fps = next.unwrap_or(settings.fps);
            }
        }
    }
}

/// `value` in tenths, such as `0.6`. Written without float formatting, which costs about
/// 20 KB of binary.
pub fn tenths(value: f32) -> String {
    let tenths = (value * 10.0).round() as u32;
    format!("{}.{}", tenths / 10, tenths % 10)
}

/// The first lines of a new settings file.
const HEADER: &str = "\
# ttfp keeps here the settings you change while it burns, and starts from them.
# Flags override them for one run.
";

/// Where this platform keeps the settings file, if the environment tells.
pub fn path() -> Option<PathBuf> {
    config_dir(|name| std::env::var_os(name)).map(|dir| dir.join("ttfp").join("settings.conf"))
}

/// The folder for configuration that `var` gives: `%APPDATA%` on Windows,
/// `~/Library/Application Support` on macOS, and elsewhere `$XDG_CONFIG_HOME` or
/// `~/.config`. A variable that is not an absolute path does not count.
fn config_dir(var: impl Fn(&str) -> Option<OsString>) -> Option<PathBuf> {
    let absolute = |name| var(name).map(PathBuf::from).filter(|p| p.is_absolute());
    if cfg!(windows) {
        absolute("APPDATA")
    } else if cfg!(target_os = "macos") {
        absolute("HOME").map(|home| home.join("Library/Application Support"))
    } else {
        absolute("XDG_CONFIG_HOME").or_else(|| absolute("HOME").map(|home| home.join(".config")))
    }
}

/// The settings in the file at `path`, over the defaults. A missing or unreadable file,
/// a line that is not `key = value`, an unknown key and a bad value leave the defaults.
pub fn load(path: &Path) -> Settings {
    let mut settings = Settings::default();
    let text = fs::read(path).unwrap_or_default();
    for line in String::from_utf8_lossy(&text).lines() {
        if let Some((setting, value)) = entry(line) {
            let _ = setting.parse(value, &mut settings);
        }
    }
    settings
}

/// Writes the `changed` settings' values from `settings` into the file at `path`, and
/// keeps its other lines. The file is replaced at once, so a reader never sees half of it.
pub fn store(path: &Path, settings: &Settings, changed: &[Setting]) -> io::Result<()> {
    let old = fs::read(path).map_or(HEADER.into(), |b| String::from_utf8_lossy(&b).into_owned());
    let mut left = Vec::new();
    for &setting in changed {
        if !left.contains(&setting) {
            left.push(setting);
        }
    }
    let mut text = String::new();
    let line = |setting: Setting| format!("{} = {}\n", setting.name(), setting.text(settings));
    for old_line in old.lines() {
        match entry(old_line).map(|(setting, _)| setting) {
            Some(setting) if left.contains(&setting) => {
                text += &line(setting);
                left.retain(|&s| s != setting);
            }
            // A second line for a changed setting would win over the new value when read.
            Some(setting) if changed.contains(&setting) => {}
            _ => {
                text += old_line;
                text += "\n";
            }
        }
    }
    for setting in left {
        text += &line(setting);
    }

    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let temporary = path.with_extension(format!("{}.tmp", std::process::id()));
    fs::write(&temporary, text)?;
    fs::rename(&temporary, path).inspect_err(|_| {
        let _ = fs::remove_file(&temporary);
    })
}

/// The setting and value of a `key = value` line, if the key is a setting. A byte order
/// mark, which some Windows editors write, does not count.
fn entry(line: &str) -> Option<(Setting, &str)> {
    let (key, value) = line.trim_start_matches('\u{feff}').split_once('=')?;
    Some((Setting::named(key.trim())?, value.trim()))
}

/// A settings file in a fresh folder of its own under the system's temporary folder,
/// gone with the value.
#[cfg(test)]
pub struct Scratch(PathBuf);

#[cfg(test)]
impl Scratch {
    pub fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("ttfp-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        Scratch(dir)
    }

    pub fn file(&self) -> PathBuf {
        self.0.join("ttfp").join("settings.conf")
    }

    pub fn write(&self, text: &str) -> PathBuf {
        let file = self.file();
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, text).unwrap();
        file
    }
}

#[cfg(test)]
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stored_change_is_loaded_at_the_next_start() {
        let scratch = Scratch::new("store");
        let file = scratch.file();
        let mut settings = load(&file);
        assert_eq!(settings, Settings::default());

        Setting::Knob(Knob::Sparks).step(&mut settings, true);
        Setting::Fps.step(&mut settings, true);
        store(
            &file,
            &settings,
            &[Setting::Knob(Knob::Sparks), Setting::Fps],
        )
        .unwrap();
        assert_eq!(load(&file), settings);

        Setting::Fps.step(&mut settings, true);
        Setting::Fps.step(&mut settings, true);
        store(&file, &settings, &[Setting::Fps]).unwrap();
        let loaded = load(&file);
        assert_eq!(loaded.fps, None, "no cap is kept");
        assert_eq!(loaded, settings);
    }

    /// Only the changed settings are written, so a value that a flag or a fresh fire
    /// set for one run stays out of the file.
    #[test]
    fn only_the_changed_settings_are_written() {
        let scratch = Scratch::new("changed");
        let file = scratch.write("intensity = 0.2\n");
        let mut settings = load(&file);
        settings.params.intensity = 0.9;
        settings.params.draft = 0.8;
        store(&file, &settings, &[Setting::Knob(Knob::Draft)]).unwrap();
        let loaded = load(&file);
        assert_eq!(loaded.params.intensity, 0.2);
        assert_eq!(loaded.params.draft, 0.8);
    }

    #[test]
    fn a_missing_or_broken_file_gives_the_defaults() {
        let scratch = Scratch::new("broken");
        assert_eq!(load(&scratch.file()), Settings::default(), "missing");
        for text in [
            "",
            "garbage",
            "\u{feff}\0\u{1}\n=\n==\n = 1\n",
            "intensity = 2\nspread = -1\ndraft = nan\nchimney = inf\nsparks = lots\n",
            "fps = 0\n",
            "fps = 241\n",
            "fps = 30.5\n",
            "fps\n",
            "Intensity = 0.1\n",
        ] {
            assert_eq!(load(&scratch.write(text)), Settings::default(), "{text:?}");
        }
        let file = scratch.file();
        fs::write(&file, [0xff, 0xfe, 0x80, b'\n']).unwrap();
        assert_eq!(load(&file), Settings::default(), "not UTF-8");
        fs::remove_file(&file).unwrap();
        fs::create_dir(&file).unwrap();
        assert_eq!(load(&file), Settings::default(), "a folder");
    }

    #[test]
    fn good_lines_count_beside_bad_ones() {
        let scratch = Scratch::new("mixed");
        let file = scratch.write(
            "\u{feff}intensity = 0.9\n\
             # mine\n\
             meter = full\n\
             draft = windy\n\
             \x20 sparks=1  \r\n\
             fps = none\n",
        );
        let want = Settings {
            params: Params {
                intensity: 0.9,
                sparks: 1.0,
                ..Params::default()
            },
            fps: None,
        };
        assert_eq!(load(&file), want);
    }

    #[test]
    fn storing_keeps_other_lines_and_drops_repeats() {
        let scratch = Scratch::new("keep");
        let file = scratch.write("# mine\nmeter = full\ndraft = 0.1\nspread = 0.5\ndraft = 0.9\n");
        let mut settings = load(&file);
        settings.params.draft = 0.4;
        settings.fps = Some(60);
        let draft = Setting::Knob(Knob::Draft);
        store(
            &file,
            &settings,
            &[draft, Setting::Fps, draft, Setting::Fps],
        )
        .unwrap();
        let text = fs::read_to_string(&file).unwrap();
        assert_eq!(
            text,
            "# mine\nmeter = full\ndraft = 0.4\nspread = 0.5\nfps = 60\n"
        );
        let leftovers: Vec<_> = fs::read_dir(file.parent().unwrap())
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(leftovers, ["settings.conf"], "no temporary file is left");
    }

    #[test]
    fn a_new_file_and_its_folder_are_made() {
        let scratch = Scratch::new("new");
        let file = scratch.file();
        store(&file, &Settings::default(), &[Setting::Fps]).unwrap();
        let text = fs::read_to_string(&file).unwrap();
        assert!(
            text.starts_with('#') && text.ends_with("\nfps = 30\n"),
            "{text}"
        );
    }

    #[test]
    fn knobs_step_onto_tenths_within_0_and_1() {
        let mut settings = Settings::default();
        let intensity = Setting::Knob(Knob::Intensity);
        settings.params.intensity = 0.35;
        intensity.step(&mut settings, true);
        assert_eq!(settings.params.intensity, 0.4);
        intensity.step(&mut settings, false);
        intensity.step(&mut settings, false);
        assert_eq!(settings.params.intensity, 0.2);
        for _ in 0..15 {
            intensity.step(&mut settings, false);
        }
        assert_eq!(settings.params.intensity, 0.0);
        for _ in 0..15 {
            intensity.step(&mut settings, true);
        }
        assert_eq!(settings.params.intensity, 1.0);
    }

    #[test]
    fn the_frame_rate_steps_through_the_caps() {
        let mut settings = Settings::default();
        let mut seen = vec![settings.fps];
        for _ in 0..4 {
            Setting::Fps.step(&mut settings, true);
            seen.push(settings.fps);
        }
        assert_eq!(seen, [Some(30), Some(60), Some(120), None, None]);
        for _ in 0..4 {
            Setting::Fps.step(&mut settings, false);
        }
        assert_eq!(settings.fps, Some(30));

        settings.fps = Some(45);
        Setting::Fps.step(&mut settings, true);
        assert_eq!(
            settings.fps,
            Some(60),
            "a cap from a flag steps to the next"
        );
        settings.fps = Some(10);
        Setting::Fps.step(&mut settings, false);
        assert_eq!(settings.fps, Some(10), "nothing below it");
    }

    #[test]
    fn values_read_back_as_written() {
        for setting in ALL {
            let mut settings = Settings::default();
            for _ in 0..3 {
                setting.step(&mut settings, true);
                let mut read = Settings::default();
                setting.parse(&setting.text(&settings), &mut read).unwrap();
                assert_eq!(read, settings, "{}", setting.name());
            }
        }
    }

    #[test]
    fn the_config_folder_follows_the_platform() {
        fn env<'a>(pairs: &'a [(&str, &str)]) -> impl Fn(&str) -> Option<OsString> + 'a {
            move |name| {
                pairs
                    .iter()
                    .find(|(n, _)| *n == name)
                    .map(|(_, v)| OsString::from(v))
            }
        }
        if cfg!(windows) {
            let appdata = r"C:\Users\a\AppData\Roaming";
            assert_eq!(
                config_dir(env(&[("APPDATA", appdata)])),
                Some(PathBuf::from(appdata))
            );
            assert_eq!(config_dir(env(&[("APPDATA", "")])), None);
        } else if cfg!(target_os = "macos") {
            assert_eq!(
                config_dir(env(&[("HOME", "/Users/a")])),
                Some(PathBuf::from("/Users/a/Library/Application Support"))
            );
        } else {
            let both = [("XDG_CONFIG_HOME", "/x/config"), ("HOME", "/home/a")];
            assert_eq!(config_dir(env(&both)), Some(PathBuf::from("/x/config")));
            let relative = [("XDG_CONFIG_HOME", "config"), ("HOME", "/home/a")];
            assert_eq!(
                config_dir(env(&relative)),
                Some(PathBuf::from("/home/a/.config"))
            );
            assert_eq!(
                config_dir(env(&[("XDG_CONFIG_HOME", ""), ("HOME", "/home/a")])),
                Some(PathBuf::from("/home/a/.config"))
            );
        }
        assert_eq!(config_dir(env(&[])), None);
    }
}
