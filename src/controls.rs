//! What the keys do: change the settings, open and close the settings panel, and light
//! a fresh fire. And what of it shows: the panel, or a hint for a quick change.

use std::hash::{BuildHasher, RandomState};
use std::ops::RangeInclusive;
use std::time::{Duration, Instant};

use ttfp::frame::Frame;
use ttfp::params::GAS;
use ttfp::term::{Key, Text};

use crate::pace::Rate;
use crate::panel::{self, Drawn, Page, Row};
use crate::settings::{Knob, Setting, Settings};

const HINT: Duration = Duration::from_secs(2);
const HINT_FADE: Duration = Duration::from_millis(500);
/// The panel fades in over `OPEN` and, once closed, out over `CLOSE`.
const OPEN: Duration = Duration::from_millis(200);
const CLOSE: Duration = Duration::from_millis(600);

/// The knobs a fresh fire draws anew, each from the tenths it may take. Intensity
/// starts at 0.2, so that every fresh fire has flames once it has opened. Spread keeps
/// its value: a fresh fire is as wide as the viewer chose.
const FRESH: &[(Knob, RangeInclusive<u8>)] = &[
    (Knob::Intensity, 2..=10),
    (Knob::Draft, 0..=10),
    (Knob::Chimney, 0..=10),
    (Knob::Sparks, 0..=10),
];

/// What a key asks of the program beyond the controls.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Press {
    Quit,
    /// A fresh fire from the new seed.
    Relight,
    /// A setting moved by hand, to keep for the next run.
    Changed(Setting),
    /// The wood's gas set back to its defaults by hand, to keep for the next run.
    Reset,
}

/// What shows on screen. One thing at a time: the panel shows the values itself.
enum Showing {
    Nothing,
    Hint {
        since: Instant,
        settings: Vec<Setting>,
    },
    /// The panel, opening or closing since `since`, when it was `from` visible.
    Panel {
        open: bool,
        since: Instant,
        from: f32,
    },
}

/// The fire's seed and settings as the keys have set them, and what shows of them.
pub struct Controls {
    pub seed: u64,
    pub settings: Settings,
    /// The page of the panel that shows, and its row the arrows change while it is open.
    page: Page,
    chosen: Row,
    showing: Showing,
    /// Whether a frame has shown the chosen row of the open panel since it opened or the
    /// choice moved. Left and right change nothing that does not show.
    room: bool,
}

impl Controls {
    pub fn new(settings: Settings, seed: u64) -> Self {
        Self {
            seed,
            settings,
            page: Page::Main,
            chosen: Page::Main.rows()[0],
            showing: Showing::Nothing,
            room: true,
        }
    }

    /// Acts on `key`, pressed at `now`. While the panel is open the arrows choose and
    /// change a setting in it, and Esc closes it. On the advanced page Esc and the panel's
    /// key lead back to the settings. A key at the end of its setting's range changes
    /// nothing and reports no change.
    pub fn press(&mut self, key: Key, now: Instant) -> Option<Press> {
        let open = matches!(self.showing, Showing::Panel { open: true, .. });
        let toggle = Showing::Panel {
            open: !open,
            since: now,
            from: self.panel_alpha(now),
        };
        let advanced = open && self.page == Page::Advanced;
        match key {
            Key::Esc | Key::Char('?' | 'h' | 'H') if advanced => {
                self.turn(Page::Main, Row::Advanced);
                None
            }
            Key::Esc if open => {
                self.showing = toggle;
                None
            }
            key if quits(key) => Some(Press::Quit),
            Key::Char('?' | 'h' | 'H') => {
                self.showing = toggle;
                self.room = false;
                None
            }
            Key::Char('r' | 'R') => {
                self.relight();
                self.hint(FRESH.iter().map(|(knob, _)| Setting::Knob(*knob)), now);
                Some(Press::Relight)
            }
            Key::Left | Key::Right if open && !self.room => None,
            Key::Up | Key::Down if open => {
                let rows = self.page.rows();
                let at = rows.iter().position(|&r| r == self.chosen).unwrap_or(0);
                let step = if key == Key::Down { 1 } else { rows.len() - 1 };
                self.chosen = rows[(at + step) % rows.len()];
                self.room = false;
                None
            }
            Key::Left | Key::Right if open => match self.chosen {
                Row::Setting(setting) => {
                    let moved = setting.step(&mut self.settings, key == Key::Right);
                    moved.then_some(Press::Changed(setting))
                }
                Row::Advanced if key == Key::Right => {
                    self.turn(Page::Advanced, Page::Advanced.rows()[0]);
                    None
                }
                Row::Advanced => None,
                Row::Defaults => {
                    let reset = self.settings.params.gas != GAS;
                    self.settings.params.gas = GAS;
                    reset.then_some(Press::Reset)
                }
            },
            _ => {
                let (knob, up) = quick(key)?;
                let setting = Setting::Knob(knob);
                let moved = setting.step(&mut self.settings, up);
                self.hint([setting], now);
                moved.then_some(Press::Changed(setting))
            }
        }
    }

    /// Shows `page` of the panel with `row` chosen.
    fn turn(&mut self, page: Page, row: Row) {
        self.page = page;
        self.chosen = row;
        self.room = false;
    }

    /// Draws a new seed and new values for the knobs in `FRESH`.
    fn relight(&mut self) {
        self.seed = random();
        for (knob, tenths) in FRESH.iter().cloned() {
            let (low, high) = tenths.into_inner();
            let drawn = low + (random() % u64::from(high - low + 1)) as u8;
            *knob.value_mut(&mut self.settings.params) = f32::from(drawn) / 10.0;
        }
    }

    /// Shows the values of `settings` for a while, unless the panel is open and shows
    /// them already.
    fn hint(&mut self, settings: impl IntoIterator<Item = Setting>, now: Instant) {
        if !matches!(self.showing, Showing::Panel { open: true, .. }) {
            self.showing = Showing::Hint {
                since: now,
                settings: settings.into_iter().collect(),
            };
        }
    }

    /// How visible the panel is at `now`, from 0 to 1.
    fn panel_alpha(&self, now: Instant) -> f32 {
        let Showing::Panel { open, since, from } = self.showing else {
            return 0.0;
        };
        let elapsed = now.saturating_duration_since(since).as_secs_f32();
        if open {
            (from + elapsed / OPEN.as_secs_f32()).min(1.0)
        } else {
            (from - elapsed / CLOSE.as_secs_f32()).max(0.0)
        }
    }

    /// The text to lay over the window at `now`, if any. The panel also lays its bricks
    /// into `frame`, the picture under it, and shows `note`, if given, after the meter.
    /// Frames come at `rate`.
    pub fn overlay(
        &mut self,
        now: Instant,
        frame: &mut Frame,
        note: Option<&str>,
        rate: Rate,
    ) -> Option<Text> {
        let (columns, rows) = frame.cells();
        let drawn = Drawn {
            glyphs: frame.glyphs(),
            rate,
        };
        let text = match &self.showing {
            Showing::Nothing => None,
            Showing::Hint { since, settings } => {
                let alpha = fade(*since, now, HINT, HINT_FADE);
                let lines = settings
                    .iter()
                    .map(|&s| panel::row(s, &self.settings, panel::INK, drawn))
                    .collect();
                (alpha > 0.0)
                    .then(|| panel::hint(lines, columns, rows, alpha))
                    .flatten()
            }
            Showing::Panel { open, .. } => {
                let alpha = self.panel_alpha(now);
                (*open || alpha > 0.0)
                    .then(|| {
                        let (page, chosen) = (self.page, self.chosen);
                        panel::panel(frame, &self.settings, page, chosen, alpha, note, rate)
                    })
                    .flatten()
            }
        };
        if matches!(self.showing, Showing::Panel { open: true, .. }) {
            self.room = text.is_some();
        } else if text.is_none() {
            self.showing = Showing::Nothing;
        }
        text
    }
}

/// Whether `key` puts the fire out. Esc does so only while the panel is closed.
pub fn quits(key: Key) -> bool {
    matches!(key, Key::Char('q' | 'Q') | Key::Esc | Key::Ctrl('c'))
}

/// The knob a key changes while the panel is closed, and whether up.
fn quick(key: Key) -> Option<(Knob, bool)> {
    Some(match key {
        Key::Up => (Knob::Intensity, true),
        Key::Down => (Knob::Intensity, false),
        Key::Char('W') => (Knob::Spread, true),
        Key::Char('w') => (Knob::Spread, false),
        Key::Right => (Knob::Draft, true),
        Key::Left => (Knob::Draft, false),
        Key::Char('C') => (Knob::Chimney, true),
        Key::Char('c') => (Knob::Chimney, false),
        Key::Char('S') => (Knob::Sparks, true),
        Key::Char('s') => (Knob::Sparks, false),
        _ => return None,
    })
}

/// A number from the operating system's randomness, new at every call.
pub fn random() -> u64 {
    RandomState::new().hash_one(Instant::now())
}

/// How visible something shown at `since` is at `now`: 1 for `total - fade`, then down to
/// 0 over `fade`.
fn fade(since: Instant, now: Instant, total: Duration, fade: Duration) -> f32 {
    let left = total.saturating_sub(now.saturating_duration_since(since));
    (left.as_secs_f32() / fade.as_secs_f32()).min(1.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::meter::Mode;
    use ttfp::frame::Glyphs;
    use ttfp::params::Params;

    const SECOND: Duration = Duration::from_secs(1);

    fn press(controls: &mut Controls, keys: &[Key], now: Instant) -> Vec<Press> {
        keys.iter()
            .filter_map(|&key| controls.press(key, now))
            .collect()
    }

    /// What shows at `now` over a window of `columns` by `rows`: its lines as plain text,
    /// and how visible it is.
    fn shown(
        controls: &mut Controls,
        now: Instant,
        columns: usize,
        rows: usize,
    ) -> Option<(String, f32)> {
        let mut frame = Frame::new(columns, 2 * rows);
        let text = controls.overlay(now, &mut frame, None, Rate::Sixty)?;
        let lines: Vec<String> = text
            .lines
            .iter()
            .map(|line| line.iter().map(|&(c, _)| c).collect())
            .collect();
        Some((lines.join("\n"), text.alpha))
    }

    fn text(controls: &mut Controls, now: Instant) -> Option<String> {
        shown(controls, now, 80, 24).map(|(text, _)| text)
    }

    /// The line of `text` that names `setting`.
    fn line<'a>(text: &'a str, setting: &str) -> &'a str {
        let name = format!(" {setting} ");
        text.lines()
            .find(|l| format!(" {l}").contains(&name))
            .expect(setting)
    }

    #[test]
    fn quit_keys() {
        let now = Instant::now();
        for key in [Key::Char('q'), Key::Char('Q'), Key::Esc, Key::Ctrl('c')] {
            let mut controls = Controls::new(Settings::default(), 1);
            assert_eq!(controls.press(key, now), Some(Press::Quit), "{key:?}");
        }
        for key in [Key::Char('x'), Key::Ctrl('z'), Key::Char(' ')] {
            let mut controls = Controls::new(Settings::default(), 1);
            assert_eq!(controls.press(key, now), None, "{key:?}");
            assert_eq!(controls.settings, Settings::default(), "{key:?}");
        }
    }

    #[test]
    fn each_quick_key_changes_its_knob_by_a_tenth() {
        let start = Settings {
            params: Params {
                intensity: 0.5,
                spread: 0.5,
                draft: 0.5,
                chimney: 0.5,
                sparks: 0.5,
                ..Params::default()
            },
            ..Settings::default()
        };
        let now = Instant::now();
        for (up, down, knob) in [
            (Key::Up, Key::Down, Knob::Intensity),
            (Key::Char('W'), Key::Char('w'), Knob::Spread),
            (Key::Right, Key::Left, Knob::Draft),
            (Key::Char('C'), Key::Char('c'), Knob::Chimney),
            (Key::Char('S'), Key::Char('s'), Knob::Sparks),
        ] {
            for (key, want) in [(up, 0.6), (down, 0.4)] {
                let mut controls = Controls::new(start, 1);
                let pressed = press(&mut controls, &[key], now);
                assert_eq!(pressed, [Press::Changed(Setting::Knob(knob))], "{key:?}");
                let mut params = start.params;
                *knob.value_mut(&mut params) = want;
                assert_eq!(controls.settings.params, params, "{key:?}");
            }
        }
    }

    /// `r` draws a new seed and, on tenths, new values for every knob but the spread,
    /// each over its whole range, and intensity from 0.2 up. They last one run, so they
    /// are not changes to keep.
    #[test]
    fn relight_draws_a_new_seed_and_settings_but_keeps_the_spread() {
        let now = Instant::now();
        let start = Settings {
            params: Params {
                spread: 0.4,
                ..Params::default()
            },
            fps: Some(Rate::Sixty),
            ..Settings::default()
        };
        let mut controls = Controls::new(start, 1);
        let mut seeds = vec![1];
        let mut drawn = Vec::new();
        for key in [Key::Char('r'), Key::Char('R')].repeat(100) {
            assert_eq!(press(&mut controls, &[key], now), [Press::Relight]);
            assert!(!seeds.contains(&controls.seed), "a seed came back");
            seeds.push(controls.seed);
            let p = controls.settings.params;
            assert_eq!((p.spread, controls.settings.fps), (0.4, Some(Rate::Sixty)));
            for (name, value, lowest) in [
                ("intensity", p.intensity, 0.2),
                ("draft", p.draft, 0.0),
                ("chimney", p.chimney, 0.0),
                ("sparks", p.sparks, 0.0),
            ] {
                assert!((lowest..=1.0).contains(&value), "{name} {value}");
                assert_eq!((value * 10.0).round() / 10.0, value, "{name} {value}");
            }
            drawn.push(p);
        }
        let any = |f: fn(&Params) -> bool| drawn.iter().any(f);
        assert!(any(|p| p.intensity == 0.2) && any(|p| p.intensity == 1.0));
        assert!(any(|p| p.draft == 0.0) && any(|p| p.draft == 1.0));
        assert!(any(|p| p.chimney == 0.0) && any(|p| p.chimney == 1.0));
        assert!(any(|p| p.sparks == 0.0) && any(|p| p.sparks == 1.0));
    }

    #[test]
    fn relight_shows_the_new_values_then_goes() {
        let t = Instant::now();
        let mut controls = Controls::new(Settings::default(), 1);
        press(&mut controls, &[Key::Char('r')], t);
        let p = controls.settings.params;
        let hint = text(&mut controls, t).expect("the new values show");
        for (name, value) in [
            ("intensity", p.intensity),
            ("draft", p.draft),
            ("chimney", p.chimney),
            ("sparks", p.sparks),
        ] {
            let want = format!("{value:.1}");
            assert!(
                line(&hint, name).contains(&want),
                "{name} {want} in\n{hint}"
            );
        }
        assert!(
            text(&mut controls, t + 3 * SECOND).is_none(),
            "gone after 2 s"
        );
    }

    #[test]
    fn a_quick_change_shows_one_line_that_follows_the_keys() {
        let t = Instant::now();
        let mut controls = Controls::new(Settings::default(), 1);
        assert!(text(&mut controls, t).is_none(), "nothing at the start");
        press(&mut controls, &[Key::Up], t);
        let hint = text(&mut controls, t).expect("hint shows");
        assert!(hint.contains("intensity") && hint.contains("0.7"), "{hint}");
        assert_eq!(hint.matches('━').count(), 7, "{hint}");

        press(&mut controls, &[Key::Up], t + SECOND);
        let again = text(&mut controls, t + SECOND * 5 / 2).expect("timer restarts");
        assert!(again.contains("0.8") && !again.contains("0.7"), "{again}");
        assert!(
            text(&mut controls, t + 3 * SECOND).is_none(),
            "gone after 2 s"
        );

        press(&mut controls, &[Key::Up, Key::Char('S')], t + 4 * SECOND);
        let other = text(&mut controls, t + 4 * SECOND).expect("hint shows");
        assert!(
            other.contains("sparks") && !other.contains("intensity"),
            "{other}"
        );
    }

    #[test]
    fn the_panel_opens_on_a_key_and_stays_until_closed() {
        for key in [Key::Char('?'), Key::Char('h'), Key::Char('H')] {
            let t = Instant::now();
            let mut controls = Controls::new(Settings::default(), 1);
            assert_eq!(press(&mut controls, &[key], t), []);
            let (panel, _) = shown(&mut controls, t + SECOND, 80, 24).expect("panel shows");
            for (setting, value) in [
                ("intensity", "0.6"),
                ("spread", "1.0"),
                ("draft", "0.3"),
                ("chimney", "0.8"),
                ("sparks", "0.4"),
                ("fps", "auto  60  30  20"),
            ] {
                assert!(
                    line(&panel, setting).contains(value),
                    "{setting} in\n{panel}"
                );
            }
            for words in ["choose", "change", "close", "fresh fire", "put out"] {
                assert!(panel.contains(words), "{words} in\n{panel}");
            }
            let (_, alpha) = shown(&mut controls, t + 3600 * SECOND, 80, 24).expect("stays");
            assert_eq!(alpha, 1.0);
        }
    }

    #[test]
    fn arrows_choose_and_change_a_setting_in_the_panel() {
        let t = Instant::now();
        let mut controls = Controls::new(Settings::default(), 1);
        let chosen = |controls: &mut Controls| {
            let (panel, _) = shown(controls, t, 80, 24).expect("panel shows");
            let marked: Vec<_> = panel.lines().filter(|l| l.contains('›')).collect();
            assert_eq!(marked.len(), 1, "one setting is chosen in\n{panel}");
            marked[0].split_whitespace().nth(1).unwrap().to_string()
        };
        press(&mut controls, &[Key::Char('?')], t);
        assert_eq!(chosen(&mut controls), "intensity");
        assert_eq!(press(&mut controls, &[Key::Down, Key::Down], t), []);
        assert_eq!(chosen(&mut controls), "draft");
        assert_eq!(
            controls.settings,
            Settings::default(),
            "choosing changes nothing"
        );

        let draft = Setting::Knob(Knob::Draft);
        let pressed = press(&mut controls, &[Key::Right, Key::Right, Key::Left], t);
        assert_eq!(pressed, [Press::Changed(draft); 3]);
        assert_eq!(controls.settings.params.draft, 0.4);
        let (panel, _) = shown(&mut controls, t, 80, 24).unwrap();
        assert!(line(&panel, "draft").contains("0.4"), "{panel}");

        press(&mut controls, &[Key::Up, Key::Up, Key::Up], t);
        assert_eq!(
            chosen(&mut controls),
            "advanced",
            "up from the top goes round"
        );
        press(&mut controls, &[Key::Up], t);
        assert_eq!(chosen(&mut controls), "meter");
        let pressed = press(&mut controls, &[Key::Right, Key::Right, Key::Right], t);
        assert_eq!(
            pressed,
            [Press::Changed(Setting::Meter); 2],
            "full is the end"
        );
        assert_eq!(controls.settings.meter, Mode::Full);
        let (panel, _) = shown(&mut controls, t, 80, 24).unwrap();
        assert!(
            line(&panel, "meter").contains("off  power  full"),
            "{panel}"
        );

        press(&mut controls, &[Key::Up], t);
        assert_eq!(chosen(&mut controls), "glyphs");
        let pressed = press(&mut controls, &[Key::Right, Key::Right, Key::Right], t);
        assert_eq!(
            pressed,
            [Press::Changed(Setting::Glyphs); 2],
            "sextant is the end"
        );
        assert_eq!(controls.settings.glyphs, Some(Glyphs::Sextant));
        let (panel, _) = shown(&mut controls, t, 80, 24).unwrap();
        assert!(
            line(&panel, "glyphs").contains("auto  half  sextant   garbled? use half"),
            "{panel}"
        );

        press(&mut controls, &[Key::Up], t);
        assert_eq!(chosen(&mut controls), "fps");
        let pressed = press(&mut controls, &[Key::Right, Key::Right], t);
        assert_eq!(pressed, [Press::Changed(Setting::Fps); 2]);
        assert_eq!(controls.settings.fps, Some(Rate::Thirty));
        press(
            &mut controls,
            &[Key::Down, Key::Down, Key::Down, Key::Down],
            t,
        );
        assert_eq!(
            chosen(&mut controls),
            "intensity",
            "down from the bottom goes round"
        );
    }

    /// Right on the advanced row opens the page of the wood's gas. There the arrows change
    /// the gas, which the fire takes at once, and the defaults row brings back all four.
    /// Esc and the panel's key lead back to the settings, open as they were.
    #[test]
    fn the_advanced_page_opens_changes_the_gas_and_leads_back() {
        let t = Instant::now();
        let mut controls = Controls::new(Settings::default(), 1);
        let panel = |controls: &mut Controls| shown(controls, t, 80, 24).expect("shows").0;
        let marked = |text: &str, row| line(text, row).trim_start().starts_with('›');
        press(&mut controls, &[Key::Char('?'), Key::Up], t);
        assert!(marked(&panel(&mut controls), "advanced"));
        assert_eq!(press(&mut controls, &[Key::Left], t), []);
        assert!(
            panel(&mut controls).contains("fps"),
            "left does not open it"
        );

        assert_eq!(press(&mut controls, &[Key::Right], t), []);
        let page = panel(&mut controls);
        assert!(page.contains("wide 1") && !page.contains("fps"), "{page}");
        press(&mut controls, &[Key::Up, Key::Up], t);
        panel(&mut controls);
        let wide = Setting::Gas(crate::settings::CORNERS[3]);
        let pressed = press(&mut controls, &[Key::Right, Key::Right], t);
        assert_eq!(pressed, [Press::Changed(wide); 2]);
        let gas = controls.settings.params.gas;
        assert_eq!(gas[1][1], GAS[1][1] + 10.0);
        let shows = format!("{} l/s", gas[1][1]);
        assert!(line(&panel(&mut controls), "wide 1").contains(&shows));

        press(&mut controls, &[Key::Down], t);
        panel(&mut controls);
        assert_eq!(press(&mut controls, &[Key::Left], t), [Press::Reset]);
        assert_eq!(controls.settings, Settings::default());
        assert_eq!(
            press(&mut controls, &[Key::Right], t),
            [],
            "nothing to reset"
        );

        for back in [Key::Esc, Key::Char('?')] {
            assert!(panel(&mut controls).contains("wide 1"));
            assert_eq!(press(&mut controls, &[back], t), [], "{back:?}");
            let (main, alpha) = shown(&mut controls, t + SECOND, 80, 24).expect("still open");
            assert_eq!(alpha, 1.0, "{back:?}");
            assert!(marked(&main, "advanced"), "{main}");
            press(&mut controls, &[Key::Right], t);
        }
        press(&mut controls, &[Key::Esc], t);
        panel(&mut controls);
        press(&mut controls, &[Key::Esc], t + SECOND);
        let (_, closing) = shown(&mut controls, t + SECOND + CLOSE / 2, 80, 24).unwrap();
        assert!(closing < 1.0, "Esc on the settings closes them");
    }

    #[test]
    fn other_keys_keep_working_in_the_panel() {
        let t = Instant::now();
        let mut controls = Controls::new(Settings::default(), 1);
        press(&mut controls, &[Key::Char('?')], t);
        let sparks = Setting::Knob(Knob::Sparks);
        let pressed = press(&mut controls, &[Key::Char('S')], t);
        assert_eq!(pressed, [Press::Changed(sparks)]);
        assert_eq!(controls.settings.params.sparks, 0.5);
        assert_eq!(press(&mut controls, &[Key::Char('r')], t), [Press::Relight]);
        let (panel, _) = shown(&mut controls, t, 80, 24).expect("the panel stays");
        let intensity = format!("{:.1}", controls.settings.params.intensity);
        assert!(line(&panel, "intensity").contains(&intensity), "{panel}");
        assert_eq!(press(&mut controls, &[Key::Char('q')], t), [Press::Quit]);
        assert_eq!(press(&mut controls, &[Key::Ctrl('c')], t), [Press::Quit]);
    }

    #[test]
    fn the_panel_closes_on_its_key_or_esc_and_fades() {
        for close in [Key::Char('?'), Key::Esc] {
            let t = Instant::now();
            let mut controls = Controls::new(Settings::default(), 1);
            press(&mut controls, &[Key::Char('?')], t);
            assert_eq!(press(&mut controls, &[close], t + SECOND), [], "{close:?}");
            let (_, fading) = shown(&mut controls, t + SECOND + CLOSE / 2, 80, 24)
                .expect("still there while it fades");
            assert!(0.0 < fading && fading < 1.0, "{fading}");
            let gone = shown(&mut controls, t + SECOND + CLOSE, 80, 24);
            assert!(gone.is_none(), "gone after the fade");

            // Closed, the arrows are quick keys again.
            let pressed = press(&mut controls, &[Key::Up], t + 2 * SECOND);
            assert_eq!(pressed, [Press::Changed(Setting::Knob(Knob::Intensity))]);
            let hint = text(&mut controls, t + 2 * SECOND).unwrap();
            assert!(
                hint.contains("intensity") && !hint.contains("fps"),
                "{hint}"
            );
        }
    }

    #[test]
    fn opening_and_closing_fade_from_where_they_are() {
        let t = Instant::now();
        let mut controls = Controls::new(Settings::default(), 1);
        press(&mut controls, &[Key::Char('?')], t);
        let alpha = |controls: &mut Controls, at| shown(controls, at, 80, 24).map(|(_, a)| a);
        let opening = alpha(&mut controls, t + OPEN / 2).unwrap();
        assert!(0.0 < opening && opening < 1.0, "fades in: {opening}");
        press(&mut controls, &[Key::Char('?')], t + OPEN / 2);
        let closing = alpha(&mut controls, t + OPEN / 2).unwrap();
        assert!(
            (closing - opening).abs() < 1e-3,
            "no jump: {opening} {closing}"
        );
    }

    /// A key that would move a setting past the end of its range reports no change,
    /// with the panel closed or open. The hint still shows the value.
    #[test]
    fn a_key_at_the_end_of_a_range_reports_no_change() {
        let t = Instant::now();
        let start = Settings {
            fps: Some(Rate::Twenty),
            ..Settings::default()
        };
        let mut controls = Controls::new(start, 1);
        assert_eq!(controls.settings.params.spread, 1.0);
        assert_eq!(press(&mut controls, &[Key::Char('W')], t), []);
        let hint = text(&mut controls, t).expect("the hint shows");
        assert!(line(&hint, "spread").contains("1.0"), "{hint}");
        let spread = Setting::Knob(Knob::Spread);
        assert_eq!(
            press(&mut controls, &[Key::Char('w')], t),
            [Press::Changed(spread)]
        );

        press(
            &mut controls,
            &[Key::Char('?'), Key::Up, Key::Up, Key::Up, Key::Up],
            t,
        );
        text(&mut controls, t).expect("the panel shows");
        assert_eq!(press(&mut controls, &[Key::Right], t), [], "20 is the end");
        assert_eq!(
            press(&mut controls, &[Key::Left], t),
            [Press::Changed(Setting::Fps)]
        );
    }

    /// In a window with no room for any of the panel, the arrows change nothing, and
    /// they work again once the panel shows.
    #[test]
    fn arrows_change_nothing_in_a_panel_that_does_not_show() {
        let t = Instant::now();
        let mut controls = Controls::new(Settings::default(), 1);
        press(&mut controls, &[Key::Char('?')], t);
        assert!(shown(&mut controls, t, 10, 3).is_none());
        let arrows = [Key::Down, Key::Right, Key::Up, Key::Left, Key::Right];
        assert_eq!(press(&mut controls, &arrows, t), []);
        assert_eq!(controls.settings, Settings::default());
        assert!(shown(&mut controls, t, 80, 24).is_some());
        let intensity = Setting::Knob(Knob::Intensity);
        assert_eq!(
            press(&mut controls, &[Key::Right], t),
            [Press::Changed(intensity)]
        );

        // Opened and changed before a frame has shown whether it fits.
        let mut controls = Controls::new(Settings::default(), 1);
        let keys = [Key::Char('?'), Key::Right];
        assert_eq!(press(&mut controls, &keys, t), []);
        assert_eq!(controls.settings, Settings::default());
    }

    /// Where only some rows fit, the arrows still choose among all of them, so a row that
    /// does not fit never strands the panel.
    #[test]
    fn a_row_too_wide_to_show_can_be_left() {
        let t = Instant::now();
        let mut controls = Controls::new(Settings::default(), 1);
        press(&mut controls, &[Key::Char('?')], t);
        assert!(shown(&mut controls, t, 26, 3).is_some(), "intensity fits");
        press(&mut controls, &[Key::Up, Key::Up, Key::Up], t);
        assert!(shown(&mut controls, t, 26, 3).is_none(), "glyphs does not");
        press(&mut controls, &[Key::Down, Key::Down, Key::Down], t);
        let (back, _) = shown(&mut controls, t, 26, 3).expect("intensity again");
        assert!(back.contains("intensity"), "{back}");

        // Chosen and changed before a frame shows that the row does not fit.
        let keys = [Key::Up, Key::Up, Key::Up, Key::Right];
        assert_eq!(press(&mut controls, &keys, t), []);
        assert_eq!(controls.settings, Settings::default());
    }

    /// A window too small for the panel shows the chosen setting alone, or nothing, and
    /// the panel comes back when the window grows.
    #[test]
    fn a_small_window_shows_the_chosen_setting() {
        let t = Instant::now();
        let mut controls = Controls::new(Settings::default(), 1);
        press(&mut controls, &[Key::Char('?'), Key::Down], t);
        let (small, _) = shown(&mut controls, t, 40, 6).expect("one line fits");
        assert_eq!(small.trim().lines().count(), 1, "{small}");
        assert!(small.contains("spread") && small.contains("1.0"), "{small}");
        assert!(shown(&mut controls, t, 10, 3).is_none(), "nothing fits");
        let (large, _) = shown(&mut controls, t, 80, 24).expect("back");
        assert!(
            large.contains("intensity") && large.contains("fps"),
            "{large}"
        );
    }
}
