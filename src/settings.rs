//! The settings: the fire's five knobs, the frame rate, the glyphs and the meter, as
//! flags give them and as the panel shows them, and the file that keeps the frame rate,
//! the glyphs and the meter for the next run.

use std::ffi::OsString;
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use ttfp::frame::Glyphs;
use ttfp::params::Params;

use crate::meter::Mode;
use crate::pace::Rate;

/// Everything the panel changes.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Settings {
    pub params: Params,
    /// The frame rate, or `None` for auto: the fastest the machine keeps up.
    pub fps: Option<Rate>,
    /// The glyphs the picture is drawn with, or `None` for the finest the terminal draws
    /// itself.
    pub glyphs: Option<Glyphs>,
    pub meter: Mode,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            params: Params::default(),
            fps: None,
            glyphs: None,
            meter: Mode::Off,
        }
    }
}

/// A value of the fire from 0 to 1. Keys step the intensity in whole percents and the
/// others in tenths.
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

    /// The steps a key takes over the knob's range.
    pub fn steps(self) -> f32 {
        match self {
            Knob::Intensity => 100.0,
            _ => 10.0,
        }
    }

    /// Moves the knob onto the next of `per` steps over its range, up or down, and says
    /// whether it moved, which it does not at the end of its range.
    pub fn step(self, params: &mut Params, per: f32, up: bool) -> bool {
        step_number(self.value_mut(params), per, 1.0, up)
    }
}

/// One setting: a row of the panel, a key of the file and a flag.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Setting {
    Knob(Knob),
    Fps,
    Glyphs,
    Meter,
}

/// Every setting, as the file and the flags name them.
pub const ALL: [Setting; 8] = [
    Setting::Knob(Knob::Intensity),
    Setting::Knob(Knob::Spread),
    Setting::Knob(Knob::Draft),
    Setting::Knob(Knob::Chimney),
    Setting::Knob(Knob::Sparks),
    Setting::Fps,
    Setting::Glyphs,
    Setting::Meter,
];

/// The frame rates the panel steps through. `None` is auto.
pub const FPS: [Option<Rate>; 4] = [
    None,
    Some(Rate::Sixty),
    Some(Rate::Thirty),
    Some(Rate::Twenty),
];

/// The choices of glyphs the panel steps through. `None` is the finest the terminal draws
/// itself.
pub const GLYPHS: [Option<Glyphs>; 3] = [None, Some(Glyphs::Half), Some(Glyphs::Sextant)];

/// The name of a choice of glyphs.
pub fn glyphs_name(glyphs: Option<Glyphs>) -> &'static str {
    glyphs.map_or("auto", Glyphs::name)
}

/// The name of a frame rate.
pub fn fps_name(fps: Option<Rate>) -> &'static str {
    match fps {
        None => "auto",
        Some(Rate::Sixty) => "60",
        Some(Rate::Thirty) => "30",
        Some(Rate::Twenty) => "20",
    }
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
            Setting::Glyphs => "glyphs",
            Setting::Meter => "meter",
        }
    }

    pub fn named(name: &str) -> Option<Setting> {
        ALL.into_iter().find(|s| s.name() == name)
    }

    /// Whether the settings file keeps this setting for the next run: the frame rate,
    /// the glyphs and the meter, which suit the machine and the terminal. The fire's
    /// knobs start from their defaults every run.
    pub fn kept(self) -> bool {
        !matches!(self, Setting::Knob(_))
    }

    /// Sets this setting in `settings` from `text`, as a flag or the file gives it. A bad
    /// value changes nothing and returns what the value must be.
    pub fn parse(self, text: &str, settings: &mut Settings) -> Result<(), &'static str> {
        match self {
            Setting::Knob(Knob::Intensity) => {
                settings.params.intensity =
                    Params::intensity_from(text).ok_or("a whole percent from 0 to 100")?;
            }
            Setting::Knob(knob) => match text.parse() {
                Ok(x) if (0.0..=1.0).contains(&x) => *knob.value_mut(&mut settings.params) = x,
                _ => return Err("a number from 0 to 1"),
            },
            // Earlier versions took no cap, which auto now gives, and 120.
            Setting::Fps => {
                settings.fps = match text {
                    "none" => None,
                    "120" => Some(Rate::Sixty),
                    _ => {
                        let choice = FPS.into_iter().find(|&f| fps_name(f) == text);
                        choice.ok_or("auto, 60, 30 or 20")?
                    }
                }
            }
            Setting::Glyphs => {
                let choice = GLYPHS.into_iter().find(|&g| glyphs_name(g) == text);
                settings.glyphs = choice.ok_or("auto, half or sextant")?;
            }
            Setting::Meter => settings.meter = Mode::named(text).ok_or("off, power or full")?,
        }
        Ok(())
    }

    /// The value of this setting in `settings`, as the file writes it.
    pub fn text(self, settings: &Settings) -> String {
        match self {
            Setting::Knob(Knob::Intensity) => percents(settings.params.intensity).to_string(),
            Setting::Knob(knob) => tenths(knob.value(&settings.params)),
            Setting::Fps => fps_name(settings.fps).into(),
            Setting::Glyphs => glyphs_name(settings.glyphs).into(),
            Setting::Meter => settings.meter.name().into(),
        }
    }

    /// Moves this setting one step up or down: a knob onto its next step, see
    /// [`Knob::steps`], the frame rate onto the next choice in `FPS`, the glyphs onto the
    /// next in `GLYPHS`, the meter onto the next of its modes. Returns whether the value
    /// moved, which it does not at the end of its range.
    pub fn step(self, settings: &mut Settings, up: bool) -> bool {
        match self {
            Setting::Knob(knob) => knob.step(&mut settings.params, knob.steps(), up),
            Setting::Fps => step(&FPS, &mut settings.fps, up),
            Setting::Glyphs => step(&GLYPHS, &mut settings.glyphs, up),
            Setting::Meter => step(&Mode::ALL, &mut settings.meter, up),
        }
    }
}

/// Moves `value` onto the next of `per` steps a unit up or down, within 0 and `most`, and
/// says whether it moved.
fn step_number(value: &mut f32, per: f32, most: f32, up: bool) -> bool {
    let before = *value;
    let direction = if up { 1.0 } else { -1.0 };
    let steps = *value * per + direction * 1e-3;
    let steps = if up { steps.floor() } else { steps.ceil() };
    *value = ((steps + direction) / per).clamp(0.0, most);
    *value != before
}

/// Moves `value` onto the choice after it in `choices`, or before it, and returns whether
/// it moved.
fn step<T: Copy + PartialEq>(choices: &[T], value: &mut T, up: bool) -> bool {
    let at = choices.iter().position(|c| c == value);
    let next = if up {
        at.map(|i| i + 1)
    } else {
        at.and_then(|i| i.checked_sub(1))
    };
    match next.and_then(|i| choices.get(i)) {
        Some(&choice) => {
            *value = choice;
            true
        }
        None => false,
    }
}

/// `value` in tenths, such as `0.6`. Written without float formatting, which costs about
/// 20 KB of binary.
pub fn tenths(value: f32) -> String {
    let tenths = (value * 10.0).round() as u32;
    format!("{}.{}", tenths / 10, tenths % 10)
}

/// `value`, from 0 to 1, in whole percents.
pub fn percents(value: f32) -> u32 {
    (value * 100.0).round() as u32
}

/// The first lines of a new settings file.
const HEADER: &str = "\
# ttfp keeps here the frame rate, the glyphs and the meter you set while it burns,
# and starts from them. Flags override them for one run.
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

/// The most bytes a settings file holds. A larger one is not a file ttfp wrote, so it is
/// neither read nor written.
const LIMIT: u64 = 64 * 1024;

/// The bytes of the file at `path`, if it is no larger than `LIMIT`.
fn read(path: &Path) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    fs::File::open(path)?
        .take(LIMIT + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > LIMIT {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "too large"));
    }
    Ok(bytes)
}

/// The settings in the file at `path`, over the defaults. A missing, unreadable or too
/// large file, a line that is not `key = value`, a key the file does not keep, such as a
/// knob an older run kept, and a bad value leave the defaults.
pub fn load(path: &Path) -> Settings {
    let mut settings = Settings::default();
    for line in read(path).unwrap_or_default().split(|&b| b == b'\n') {
        if let Some((setting, value)) = std::str::from_utf8(line).ok().and_then(entry) {
            let _ = setting.parse(value, &mut settings);
        }
    }
    settings
}

/// Writes the `changes` the file keeps, each a setting and the value it was changed to,
/// into the file at `path`, and nothing when it keeps none of them. A setting changed
/// twice takes its last value. The other lines keep their bytes and line endings. A file
/// that exists but cannot be read is left alone. The file is replaced at once, so a
/// reader never sees half of it. Two runs that save at the same moment can lose one's
/// change: each writes what it read, and the later rename wins.
pub fn store(path: &Path, changes: &[(Setting, String)]) -> io::Result<()> {
    let value = |setting: Setting| {
        let last = changes.iter().rev().find(|(s, _)| *s == setting);
        last.map(|(_, value)| value)
    };
    let mut left: Vec<Setting> = ALL
        .into_iter()
        .filter(|&s| s.kept() && value(s).is_some())
        .collect();
    if left.is_empty() {
        return Ok(());
    }
    let old = match read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => HEADER.into(),
        Err(error) => return Err(error),
    };
    let newline: &[u8] = if old.windows(2).any(|w| w == b"\r\n") {
        b"\r\n"
    } else {
        b"\n"
    };
    let line = |setting: Setting, value: &str| format!("{} = {value}", setting.name());
    let mut text = Vec::new();
    for old_line in old.split_inclusive(|&b| b == b'\n') {
        let setting = std::str::from_utf8(old_line).ok().and_then(entry);
        match setting.and_then(|(s, _)| Some((s, value(s)?))) {
            Some((setting, value)) => {
                // A second line for a changed setting would win over the new value when read.
                if left.contains(&setting) {
                    text.extend_from_slice(line(setting, value).as_bytes());
                    text.extend_from_slice(match old_line {
                        [.., b'\r', b'\n'] => b"\r\n",
                        [.., b'\n'] => b"\n",
                        _ => newline,
                    });
                    left.retain(|&s| s != setting);
                }
            }
            None => text.extend_from_slice(old_line),
        }
    }
    if !left.is_empty() && !text.is_empty() && !text.ends_with(b"\n") {
        text.extend_from_slice(newline);
    }
    for setting in left {
        text.extend_from_slice(line(setting, value(setting).unwrap()).as_bytes());
        text.extend_from_slice(newline);
    }

    if text.len() as u64 > LIMIT {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "too large"));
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

/// The setting and value of a `key = value` line, if the key is a setting the file
/// keeps. A byte order mark, which some Windows editors write, does not count.
fn entry(line: &str) -> Option<(Setting, &str)> {
    let (key, value) = line.trim_start_matches('\u{feff}').split_once('=')?;
    let setting = Setting::named(key.trim()).filter(|s| s.kept())?;
    Some((setting, value.trim()))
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

    /// The `settings` named in `which`, each with its value in `settings`.
    fn changes(settings: &Settings, which: &[Setting]) -> Vec<(Setting, String)> {
        which.iter().map(|&s| (s, s.text(settings))).collect()
    }

    #[test]
    fn a_stored_change_is_loaded_at_the_next_start() {
        let scratch = Scratch::new("store");
        let file = scratch.file();
        let mut settings = load(&file);
        assert_eq!(settings, Settings::default());

        Setting::Glyphs.step(&mut settings, true);
        Setting::Fps.step(&mut settings, true);
        let both = [Setting::Glyphs, Setting::Fps];
        store(&file, &changes(&settings, &both)).unwrap();
        assert_eq!(load(&file), settings);

        Setting::Fps.step(&mut settings, true);
        Setting::Fps.step(&mut settings, true);
        store(&file, &changes(&settings, &[Setting::Fps])).unwrap();
        let loaded = load(&file);
        assert_eq!(loaded.fps, Some(Rate::Twenty));
        assert_eq!(loaded, settings);
    }

    /// Only the changed settings are written, so a value that a flag set for one run
    /// stays out of the file.
    #[test]
    fn only_the_changed_settings_are_written() {
        let scratch = Scratch::new("changed");
        let file = scratch.write("meter = power\n");
        let mut settings = load(&file);
        settings.meter = Mode::Full;
        settings.glyphs = Some(Glyphs::Half);
        store(&file, &changes(&settings, &[Setting::Glyphs])).unwrap();
        let loaded = load(&file);
        assert_eq!(loaded.meter, Mode::Power);
        assert_eq!(loaded.glyphs, Some(Glyphs::Half));
    }

    /// The fire's knobs are not kept: a change to one writes nothing, and a line for one,
    /// such as an older run wrote, loads nothing and stays as it was, beside the ends of
    /// the wood's gas that older runs kept too.
    #[test]
    fn the_fire_knobs_are_not_kept() {
        let scratch = Scratch::new("knobs");
        let file = scratch.file();
        let mut settings = Settings::default();
        let knobs = [
            Knob::Intensity,
            Knob::Spread,
            Knob::Draft,
            Knob::Chimney,
            Knob::Sparks,
        ]
        .map(Setting::Knob);
        for knob in knobs {
            assert!(knob.step(&mut settings, false));
        }
        store(&file, &changes(&settings, &knobs)).unwrap();
        assert!(!file.exists(), "a change to a knob made a file");

        let older = "intensity = 0.3\nspread = 0.5\ndraft = 0.9\nchimney = 0\nsparks = 1\n\
                     gas-wide-1 = 210\nmeter = full\n";
        let file = scratch.write(older);
        let mut want = Settings {
            meter: Mode::Full,
            ..Settings::default()
        };
        assert_eq!(load(&file), want);
        let glyphs = (Setting::Glyphs, "half".to_string());
        store(&file, &[glyphs, (knobs[0], "40".into())]).unwrap();
        let text = fs::read_to_string(&file).unwrap();
        assert_eq!(text, format!("{older}glyphs = half\n"));
        want.glyphs = Some(Glyphs::Half);
        assert_eq!(load(&file), want);
    }

    #[test]
    fn a_missing_or_broken_file_gives_the_defaults() {
        let scratch = Scratch::new("broken");
        assert_eq!(load(&scratch.file()), Settings::default(), "missing");
        for text in [
            "",
            "garbage",
            "\u{feff}\0\u{1}\n=\n==\n = 1\n",
            "intensity = 101\nintensity = 1.5\nintensity = 37.5\nintensity = -1\n",
            "intensity = 0.5%\nintensity = %\nintensity = lots\n",
            "spread = -1\ndraft = nan\nchimney = inf\nsparks = lots\n",
            "fps = 0\n",
            "fps = 241\n",
            "fps = 30.5\n",
            "fps = 45\n",
            "fps = Auto\n",
            "fps\n",
            "Intensity = 0.1\n",
            "meter = on\nmeter = Full\nmeter = 1\n",
            "gas-compact-0 = 2.5\ngas-compact-1 = 150\ngas-wide-0 = 0.9\ngas-wide-1 = 200\n",
            "glyphs = octant\nglyphs = Half\nglyphs = none\n",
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
             glyphs = sextant\n\
             fps = 20\n",
        );
        let want = Settings {
            params: Params::default(),
            fps: Some(Rate::Twenty),
            glyphs: Some(Glyphs::Sextant),
            meter: Mode::Full,
        };
        assert_eq!(load(&file), want, "the knobs' lines count for nothing");
    }

    #[test]
    fn storing_keeps_other_lines_and_drops_repeats() {
        let scratch = Scratch::new("keep");
        let file = scratch.write("# mine\nmeter = full\nfps = 20\nspread = 0.5\nfps = 30\n");
        let changes = [
            (Setting::Fps, "60".into()),
            (Setting::Glyphs, "half".into()),
            (Setting::Fps, "auto".into()),
        ];
        store(&file, &changes).unwrap();
        let text = fs::read_to_string(&file).unwrap();
        assert_eq!(
            text,
            "# mine\nmeter = full\nfps = auto\nspread = 0.5\nglyphs = half\n"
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
        store(&file, &[(Setting::Fps, "30".into())]).unwrap();
        let text = fs::read_to_string(&file).unwrap();
        assert!(
            text.starts_with('#') && text.ends_with("\nfps = 30\n"),
            "{text}"
        );
    }

    /// A line that is not a changed setting keeps its bytes, even when they are not
    /// UTF-8, and the file keeps its line endings.
    #[test]
    fn storing_keeps_the_bytes_of_other_lines() {
        let scratch = Scratch::new("bytes");
        let file = scratch.file();
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(
            &file,
            b"# mine\r\nmeter = power\r\n\xff\xfe old\r\ndraft = 0.1",
        )
        .unwrap();
        let changes = [
            (Setting::Meter, "full".into()),
            (Setting::Glyphs, "half".into()),
        ];
        store(&file, &changes).unwrap();
        assert_eq!(
            fs::read(&file).unwrap(),
            b"# mine\r\nmeter = full\r\n\xff\xfe old\r\ndraft = 0.1\r\nglyphs = half\r\n"
        );
    }

    /// A file that is there but cannot be read, here one too large to be a settings
    /// file, is left as it is, and its settings are not loaded.
    #[test]
    fn a_file_that_cannot_be_read_is_left_alone() {
        let scratch = Scratch::new("large");
        let mut text = String::from("meter = full\n");
        while text.len() as u64 <= LIMIT {
            text += "# a comment that someone wrote at length\n";
        }
        let file = scratch.write(&text);
        assert_eq!(load(&file), Settings::default());
        assert!(store(&file, &[(Setting::Meter, "power".into())]).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), text);
    }

    /// A save that would grow the file past what a run reads leaves it as it was, so
    /// the settings in it still load.
    #[test]
    fn a_save_never_grows_the_file_past_what_loads() {
        let scratch = Scratch::new("full");
        let mut text = String::from(
            "meter = full
",
        );
        let filler = "# a comment that someone wrote at length
";
        while (text.len() + filler.len()) as u64 <= LIMIT {
            text += filler;
        }
        text += &"#".repeat(LIMIT as usize - text.len() - 1);
        text += "
";
        let file = scratch.write(&text);
        assert_eq!(load(&file).meter, Mode::Full);
        assert!(store(&file, &[(Setting::Fps, "60".into())]).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), text);
        assert_eq!(load(&file).meter, Mode::Full);
    }

    /// The intensity is a whole percent, with or without `%`. A number of 1 or less with
    /// a decimal point is the intensity itself, as older versions took it.
    #[test]
    fn the_intensity_reads_as_a_percent_or_an_older_fraction() {
        let intensity = Setting::Knob(Knob::Intensity);
        for (text, want) in [
            ("37", 0.37),
            ("37%", 0.37),
            ("0", 0.0),
            ("1", 0.01),
            ("100", 1.0),
            ("0.6", 0.6),
            (".25", 0.25),
            ("1.0", 1.0),
            ("0.0", 0.0),
        ] {
            let mut settings = Settings::default();
            intensity.parse(text, &mut settings).unwrap();
            assert_eq!(settings.params.intensity, want, "{text}");
            assert_eq!(intensity.text(&settings), percents(want).to_string());
        }
    }

    /// Keys step the intensity onto whole percents and the other knobs onto tenths,
    /// within 0 and 1.
    #[test]
    fn knobs_step_onto_their_steps_within_0_and_1() {
        let mut settings = Settings::default();
        let intensity = Setting::Knob(Knob::Intensity);
        settings.params.intensity = 0.375;
        intensity.step(&mut settings, true);
        assert_eq!(settings.params.intensity, 0.38);
        intensity.step(&mut settings, false);
        intensity.step(&mut settings, false);
        assert_eq!(settings.params.intensity, 0.36);
        let moved =
            |settings: &mut Settings, up| (0..150).filter(|_| intensity.step(settings, up)).count();
        assert_eq!(moved(&mut settings, false), 36, "it stops at 0");
        assert_eq!(settings.params.intensity, 0.0);
        assert_eq!(moved(&mut settings, true), 100, "it stops at 1");
        assert_eq!(settings.params.intensity, 1.0);

        let draft = Setting::Knob(Knob::Draft);
        settings.params.draft = 0.35;
        draft.step(&mut settings, true);
        assert_eq!(settings.params.draft, 0.4);
        draft.step(&mut settings, false);
        draft.step(&mut settings, false);
        assert_eq!(settings.params.draft, 0.2);
        let moved =
            |settings: &mut Settings, up| (0..15).filter(|_| draft.step(settings, up)).count();
        assert_eq!(moved(&mut settings, false), 2, "it stops at 0");
        assert_eq!(moved(&mut settings, true), 10, "it stops at 1");
        assert_eq!(settings.params.draft, 1.0);
    }

    #[test]
    fn the_frame_rate_steps_through_its_choices() {
        let mut settings = Settings::default();
        let mut seen = vec![settings.fps];
        let mut moved = Vec::new();
        for _ in 0..4 {
            moved.push(Setting::Fps.step(&mut settings, true));
            seen.push(settings.fps);
        }
        let (sixty, thirty, twenty) = (Rate::Sixty, Rate::Thirty, Rate::Twenty);
        let want = [None, Some(sixty), Some(thirty), Some(twenty), Some(twenty)];
        assert_eq!(seen, want);
        assert_eq!(moved, [true, true, true, false], "20 is the end");
        for _ in 0..4 {
            Setting::Fps.step(&mut settings, false);
        }
        assert_eq!(settings.fps, None);
    }

    /// The frame rates of earlier versions load as the nearest of today's: no cap as
    /// auto, which gives the most frames the machine keeps up, and 120 as 60. Other
    /// numbers give the default.
    #[test]
    fn earlier_frame_rates_load() {
        let scratch = Scratch::new("old-fps");
        for (text, want) in [
            ("none", None),
            ("120", Some(Rate::Sixty)),
            ("60", Some(Rate::Sixty)),
            ("30", Some(Rate::Thirty)),
            ("45", None),
            ("240", None),
        ] {
            let file = scratch.write(&format!("fps = {text}\n"));
            assert_eq!(load(&file).fps, want, "{text}");
        }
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
