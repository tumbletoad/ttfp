//! What the keys do to the fire, and the text that shows it: the help and the value hint.

use std::time::{Duration, Instant};

use ttfp::params::{Fuel, Params};
use ttfp::term::{Key, Text};

/// The help stays this long, and fades out over the last `HELP_FADE`.
const HELP: Duration = Duration::from_secs(5);
const HELP_FADE: Duration = Duration::from_secs(1);
const HINT: Duration = Duration::from_secs(2);
const HINT_FADE: Duration = Duration::from_millis(500);

/// A value that a key steps up and down, from 0 to 1.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Knob {
    Intensity,
    Spread,
    Draft,
    Chimney,
    Sparks,
}

impl Knob {
    fn name(self) -> &'static str {
        match self {
            Knob::Intensity => "intensity",
            Knob::Spread => "spread",
            Knob::Draft => "draft",
            Knob::Chimney => "chimney",
            Knob::Sparks => "sparks",
        }
    }

    fn value(self, params: &mut Params) -> &mut f32 {
        match self {
            Knob::Intensity => &mut params.intensity,
            Knob::Spread => &mut params.spread,
            Knob::Draft => &mut params.draft,
            Knob::Chimney => &mut params.chimney,
            Knob::Sparks => &mut params.sparks,
        }
    }
}

/// What a key asks for.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Action {
    Quit,
    Help,
    Raise(Knob),
    Lower(Knob),
    SwitchFuel,
}

pub fn action(key: Key) -> Option<Action> {
    Some(match key {
        Key::Char('q' | 'Q') | Key::Esc | Key::Ctrl('c') => Action::Quit,
        Key::Char('?' | 'h' | 'H') => Action::Help,
        Key::Up => Action::Raise(Knob::Intensity),
        Key::Down => Action::Lower(Knob::Intensity),
        Key::Char('W') => Action::Raise(Knob::Spread),
        Key::Char('w') => Action::Lower(Knob::Spread),
        Key::Right => Action::Raise(Knob::Draft),
        Key::Left => Action::Lower(Knob::Draft),
        Key::Char('C') => Action::Raise(Knob::Chimney),
        Key::Char('c') => Action::Lower(Knob::Chimney),
        Key::Char('S') => Action::Raise(Knob::Sparks),
        Key::Char('s') => Action::Lower(Knob::Sparks),
        Key::Char('f' | 'F') => Action::SwitchFuel,
        _ => return None,
    })
}

/// The text on screen. Only one shows at a time: the help shows the values itself.
enum Showing {
    Nothing,
    Help { since: Instant },
    Hint { since: Instant, line: String },
}

/// The fire's parameters as the keys have set them, and the text that shows them.
pub struct Controls {
    pub params: Params,
    showing: Showing,
}

impl Controls {
    pub fn new(params: Params) -> Self {
        Self {
            params,
            showing: Showing::Nothing,
        }
    }

    /// Carries out `action` at `now`. `Quit` is the caller's to handle.
    pub fn apply(&mut self, action: Action, now: Instant) {
        let help_shown = matches!(self.showing,
            Showing::Help { since } if fade(since, now, HELP, HELP_FADE) > 0.0);
        let hint = match action {
            Action::Quit => return,
            Action::Help => {
                self.showing = if help_shown {
                    Showing::Nothing
                } else {
                    Showing::Help { since: now }
                };
                return;
            }
            Action::Raise(knob) => self.step(knob, 1.0),
            Action::Lower(knob) => self.step(knob, -1.0),
            Action::SwitchFuel => {
                self.params.fuel = match self.params.fuel {
                    Fuel::Wood => Fuel::Gas,
                    Fuel::Gas => Fuel::Wood,
                };
                format!("{:<9}  {}", "fuel", fuel_name(self.params.fuel))
            }
        };
        self.showing = if help_shown {
            Showing::Help { since: now }
        } else {
            Showing::Hint {
                since: now,
                line: hint,
            }
        };
    }

    /// Moves `knob` one tenth toward `direction`, onto the next tenth, within 0 and 1.
    /// Returns the hint line for its new value.
    fn step(&mut self, knob: Knob, direction: f32) -> String {
        let value = knob.value(&mut self.params);
        let tenths = *value * 10.0 + direction * 1e-3;
        let tenths = if direction > 0.0 {
            tenths.floor()
        } else {
            tenths.ceil()
        };
        *value = ((tenths + direction) / 10.0).clamp(0.0, 1.0);
        knob_line(knob, *value)
    }

    /// The text to lay over a window of `columns` by `rows` at `now`, if any. A help that
    /// does not fit the window closes, so that the value hints show instead.
    pub fn overlay(&mut self, now: Instant, columns: usize, rows: usize) -> Option<Text> {
        let alpha = match &self.showing {
            Showing::Nothing => return None,
            Showing::Help { since } => fade(*since, now, HELP, HELP_FADE),
            Showing::Hint { since, .. } => fade(*since, now, HINT, HINT_FADE),
        };
        let lines = match &self.showing {
            Showing::Help { .. } if alpha > 0.0 => self.help(),
            Showing::Hint { line, .. } if alpha > 0.0 => vec![line.clone()],
            _ => Vec::new(),
        };
        let text = place(lines, columns, rows, alpha);
        if text.is_none() {
            self.showing = Showing::Nothing;
        }
        text
    }

    fn help(&self) -> Vec<String> {
        let p = self.params;
        let knob = |keys, knob, value| format!("{keys}  {}", knob_line(knob, value));
        vec![
            knob("↑ ↓", Knob::Intensity, p.intensity),
            knob("W w", Knob::Spread, p.spread),
            knob("→ ←", Knob::Draft, p.draft),
            knob("C c", Knob::Chimney, p.chimney),
            knob("S s", Knob::Sparks, p.sparks),
            format!("f    {:<9}  {}", "fuel", fuel_name(p.fuel)),
            "? h  close this help".into(),
            "q    put the fire out".into(),
        ]
    }
}

/// A knob's name, a bar of ten steps and its value in tenths. Written without float
/// formatting, which costs about 20 KB of binary.
fn knob_line(knob: Knob, value: f32) -> String {
    let tenths = (value * 10.0).round() as usize;
    let bar: String = (0..10)
        .map(|i| if i < tenths { '█' } else { '·' })
        .collect();
    format!("{:<9}  {bar}  {}.{}", knob.name(), tenths / 10, tenths % 10)
}

fn fuel_name(fuel: Fuel) -> &'static str {
    match fuel {
        Fuel::Wood => "wood",
        Fuel::Gas => "gas",
    }
}

/// How visible something shown at `since` is at `now`: 1 for `total - fade`, then down to
/// 0 over `fade`.
fn fade(since: Instant, now: Instant, total: Duration, fade: Duration) -> f32 {
    let left = total.saturating_sub(now.saturating_duration_since(since));
    (left.as_secs_f32() / fade.as_secs_f32()).min(1.0)
}

/// Lays `lines` out as a block near the top of the window, centred, in a margin of one
/// blank cell. Drops the margin when the window is too small for it, and shows nothing
/// when it is too small for the lines.
fn place(lines: Vec<String>, columns: usize, rows: usize, alpha: f32) -> Option<Text> {
    let width = lines.iter().map(|l| l.chars().count()).max()?;
    let (margin, width) = if width + 2 <= columns && lines.len() + 2 <= rows {
        (1, width + 2)
    } else if width <= columns && lines.len() <= rows {
        (0, width)
    } else {
        return None;
    };
    let pad = " ".repeat(margin);
    let blank = vec![" ".repeat(width); margin];
    let body = lines.iter().map(|line| {
        let fill = width - 2 * margin - line.chars().count();
        format!("{pad}{line}{}{pad}", " ".repeat(fill))
    });
    let lines: Vec<String> = blank
        .iter()
        .cloned()
        .chain(body)
        .chain(blank.clone())
        .collect();
    Some(Text {
        column: (columns - width) / 2,
        // One row from the top, where the window is dark above the flames, if there is room.
        row: usize::from(lines.len() < rows),
        lines,
        alpha,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn press(controls: &mut Controls, keys: &[Key], now: Instant) {
        for &key in keys {
            controls.apply(action(key).expect("a control key"), now);
        }
    }

    fn text_at(controls: &mut Controls, now: Instant) -> Option<String> {
        controls.overlay(now, 80, 24).map(|t| t.lines.join("\n"))
    }

    #[test]
    fn quit_keys() {
        for key in [Key::Char('q'), Key::Char('Q'), Key::Esc, Key::Ctrl('c')] {
            assert_eq!(action(key), Some(Action::Quit), "{key:?}");
        }
        for key in [Key::Char('x'), Key::Ctrl('z'), Key::Char(' ')] {
            assert_eq!(action(key), None, "{key:?}");
        }
    }

    #[test]
    fn each_key_changes_its_value_by_a_tenth() {
        let start = Params {
            intensity: 0.5,
            spread: 0.5,
            draft: 0.5,
            chimney: 0.5,
            sparks: 0.5,
            fuel: Fuel::Wood,
        };
        let now = Instant::now();
        let cases = [
            (
                Key::Up,
                Params {
                    intensity: 0.6,
                    ..start
                },
            ),
            (
                Key::Down,
                Params {
                    intensity: 0.4,
                    ..start
                },
            ),
            (
                Key::Char('W'),
                Params {
                    spread: 0.6,
                    ..start
                },
            ),
            (
                Key::Char('w'),
                Params {
                    spread: 0.4,
                    ..start
                },
            ),
            (
                Key::Right,
                Params {
                    draft: 0.6,
                    ..start
                },
            ),
            (
                Key::Left,
                Params {
                    draft: 0.4,
                    ..start
                },
            ),
            (
                Key::Char('C'),
                Params {
                    chimney: 0.6,
                    ..start
                },
            ),
            (
                Key::Char('c'),
                Params {
                    chimney: 0.4,
                    ..start
                },
            ),
            (
                Key::Char('S'),
                Params {
                    sparks: 0.6,
                    ..start
                },
            ),
            (
                Key::Char('s'),
                Params {
                    sparks: 0.4,
                    ..start
                },
            ),
            (
                Key::Char('f'),
                Params {
                    fuel: Fuel::Gas,
                    ..start
                },
            ),
        ];
        for (key, want) in cases {
            let mut controls = Controls::new(start);
            press(&mut controls, &[key], now);
            assert_eq!(controls.params, want, "{key:?}");
        }
    }

    #[test]
    fn values_stay_within_0_and_1() {
        let now = Instant::now();
        let mut controls = Controls::new(Params::default());
        press(&mut controls, &[Key::Up; 15], now);
        press(&mut controls, &[Key::Left; 15], now);
        press(&mut controls, &[Key::Char('S'); 15], now);
        press(&mut controls, &[Key::Char('w'); 15], now);
        press(&mut controls, &[Key::Char('c'); 15], now);
        let p = controls.params;
        assert_eq!(
            (p.intensity, p.draft, p.sparks, p.spread, p.chimney),
            (1.0, 0.0, 1.0, 0.0, 0.0)
        );
        press(&mut controls, &[Key::Char('W'); 15], now);
        press(&mut controls, &[Key::Char('C'); 15], now);
        assert_eq!(
            (controls.params.spread, controls.params.chimney),
            (1.0, 1.0)
        );
        press(&mut controls, &[Key::Down; 15], now);
        press(&mut controls, &[Key::Right; 15], now);
        let p = controls.params;
        assert_eq!((p.intensity, p.draft), (0.0, 1.0));
    }

    #[test]
    fn steps_land_on_tenths() {
        let now = Instant::now();
        let mut controls = Controls::new(Params {
            intensity: 0.35,
            ..Params::default()
        });
        press(&mut controls, &[Key::Up], now);
        assert_eq!(controls.params.intensity, 0.4);
        press(&mut controls, &[Key::Down, Key::Down], now);
        assert_eq!(controls.params.intensity, 0.2);
        press(&mut controls, &[Key::Up; 3], now);
        assert_eq!(controls.params.intensity, 0.5);
    }

    #[test]
    fn fuel_switches_back_and_forth() {
        let now = Instant::now();
        let mut controls = Controls::new(Params::default());
        press(&mut controls, &[Key::Char('f')], now);
        assert_eq!(controls.params.fuel, Fuel::Gas);
        press(&mut controls, &[Key::Char('f')], now);
        assert_eq!(controls.params.fuel, Fuel::Wood);
    }

    #[test]
    fn help_shows_keys_and_values_then_fades_and_goes() {
        let t = Instant::now();
        let mut controls = Controls::new(Params::default());
        assert!(
            controls.overlay(t, 80, 24).is_none(),
            "nothing at the start"
        );
        press(&mut controls, &[Key::Char('?')], t);

        let help = text_at(&mut controls, t).expect("help shows");
        for word in [
            "intensity",
            "spread",
            "draft",
            "chimney",
            "sparks",
            "fuel",
            "wood",
            "0.6",
            "put the fire out",
        ] {
            assert!(help.contains(word), "{word} in\n{help}");
        }
        let mut alpha = |at: Duration| controls.overlay(t + at, 80, 24).map(|t| t.alpha);
        assert_eq!(alpha(Duration::from_secs(3)), Some(1.0));
        let fading = alpha(Duration::from_millis(4500)).unwrap();
        assert!(
            0.0 < fading && fading < 1.0,
            "fades in the last second: {fading}"
        );
        assert_eq!(alpha(Duration::from_secs(5)), None, "gone after 5 seconds");
    }

    #[test]
    fn help_key_again_hides_the_help() {
        let t = Instant::now();
        for key in [Key::Char('?'), Key::Char('h')] {
            let mut controls = Controls::new(Params::default());
            press(&mut controls, &[key], t);
            press(&mut controls, &[key], t + Duration::from_secs(1));
            assert!(
                controls
                    .overlay(t + Duration::from_secs(1), 80, 24)
                    .is_none()
            );
            press(&mut controls, &[key], t + Duration::from_secs(2));
            assert!(
                controls
                    .overlay(t + Duration::from_secs(2), 80, 24)
                    .is_some()
            );
        }
    }

    #[test]
    fn a_change_shows_one_hint_line_that_follows_the_keys() {
        let t = Instant::now();
        let mut controls = Controls::new(Params::default());
        press(&mut controls, &[Key::Up], t);
        let hint = controls.overlay(t, 80, 24).expect("hint shows");
        let line = hint.lines.join("");
        assert!(line.contains("intensity") && line.contains("0.7"), "{line}");
        assert_eq!(line.matches('█').count(), 7);

        press(&mut controls, &[Key::Up], t + Duration::from_secs(1));
        let again =
            text_at(&mut controls, t + Duration::from_millis(2500)).expect("timer restarts");
        assert!(again.contains("0.8") && !again.contains("0.7"), "{again}");

        press(&mut controls, &[Key::Char('f')], t + Duration::from_secs(1));
        let fuel = text_at(&mut controls, t + Duration::from_secs(1)).unwrap();
        assert!(
            fuel.contains("gas") && !fuel.contains("intensity"),
            "{fuel}"
        );
        assert!(
            text_at(&mut controls, t + Duration::from_secs(3)).is_none(),
            "gone after 2 s"
        );
    }

    #[test]
    fn a_change_while_the_help_shows_updates_the_help() {
        let t = Instant::now();
        let mut controls = Controls::new(Params::default());
        press(&mut controls, &[Key::Char('?')], t);
        press(&mut controls, &[Key::Char('S')], t + Duration::from_secs(4));
        let help = text_at(&mut controls, t + Duration::from_secs(8)).expect("help stays");
        assert!(
            help.contains("put the fire out") && help.contains("0.4"),
            "{help}"
        );
    }

    #[test]
    fn overlay_fits_the_window_or_does_not_show() {
        let t = Instant::now();
        for keys in [&[Key::Char('?')][..], &[Key::Up], &[Key::Char('f')]] {
            let mut shown = 0;
            for columns in 0..50 {
                for rows in 0..12 {
                    let mut controls = Controls::new(Params::default());
                    press(&mut controls, keys, t);
                    let Some(text) = controls.overlay(t, columns, rows) else {
                        continue;
                    };
                    shown += 1;
                    assert!(text.row + text.lines.len() <= rows, "{columns}x{rows}");
                    for line in &text.lines {
                        let end = text.column + line.chars().count();
                        assert!(end <= columns, "{keys:?} in {columns}x{rows}");
                    }
                }
            }
            assert!(shown > 0, "{keys:?} shows in some window");
        }
        let mut controls = Controls::new(Params::default());
        press(&mut controls, &[Key::Char('?')], t);
        assert!(
            controls.overlay(t, 10, 3).is_none(),
            "too small for the help"
        );
    }

    #[test]
    fn hints_show_in_a_window_too_small_for_the_help() {
        let t = Instant::now();
        let mut controls = Controls::new(Params::default());
        press(&mut controls, &[Key::Char('?')], t);
        assert!(controls.overlay(t, 20, 5).is_none());
        press(&mut controls, &[Key::Char('f')], t);
        let hint = controls.overlay(t, 20, 5).expect("the fuel hint fits");
        assert!(hint.lines.concat().contains("gas"));
    }
}
