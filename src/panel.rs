//! What the settings look like: the panel framed in brick and lit by the fire, and the
//! one-line hint for a quick change.

use std::ops::Range;

use ttfp::frame::{Frame, Glyphs, Rgb};
use ttfp::term::Text;

use crate::meter::Mode;
use crate::pace::Rate;
use crate::settings::{
    CORNERS, Corner, FPS, GLYPHS, Knob, Setting, Settings, fps_name, glyphs_name, litres, tenths,
};

/// A line of text, one colored character per cell.
pub type Line = Vec<(char, Rgb)>;

/// What the picture is drawn with, which a setting on auto shows half lit.
#[derive(Clone, Copy, Debug)]
pub struct Drawn {
    pub glyphs: Glyphs,
    pub rate: Rate,
}

pub const INK: Rgb = [255, 240, 220];
const SOFT: Rgb = [205, 186, 166];
const DIM: Rgb = [140, 118, 100];
const MARK: Rgb = [255, 160, 70];
/// How much of the picture's light stays behind text, channel by channel. Text stays
/// readable over the brightest flame, and a flame under it turns a deep brown, not grey.
const SHADE: [f32; 3] = [0.3, 0.2, 0.13];
/// The bar of a knob glows from deep red at 0 to yellow at 1, like embers growing hotter.
const EMBERS: [Rgb; 3] = [[190, 45, 20], [255, 135, 35], [255, 220, 130]];

/// A page of the panel: the settings, or the advanced ones behind them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Page {
    Main,
    Advanced,
}

/// A row of the panel: a setting, the way to the advanced page, or the defaults of the
/// advanced settings.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Row {
    Setting(Setting),
    Advanced,
    Defaults,
}

const MAIN: [Row; 9] = [
    Row::Setting(Setting::Knob(Knob::Intensity)),
    Row::Setting(Setting::Knob(Knob::Spread)),
    Row::Setting(Setting::Knob(Knob::Draft)),
    Row::Setting(Setting::Knob(Knob::Chimney)),
    Row::Setting(Setting::Knob(Knob::Sparks)),
    Row::Setting(Setting::Fps),
    Row::Setting(Setting::Glyphs),
    Row::Setting(Setting::Meter),
    Row::Advanced,
];

const ADVANCED: [Row; 5] = [
    Row::Setting(Setting::Gas(CORNERS[0])),
    Row::Setting(Setting::Gas(CORNERS[1])),
    Row::Setting(Setting::Gas(CORNERS[2])),
    Row::Setting(Setting::Gas(CORNERS[3])),
    Row::Defaults,
];

impl Page {
    /// The rows of the page, from the top.
    pub fn rows(self) -> &'static [Row] {
        match self {
            Page::Main => &MAIN,
            Page::Advanced => &ADVANCED,
        }
    }

    /// The keys under the rows, each key and what it does. From the advanced page Esc and
    /// the panel's key lead back to the settings.
    fn keys(self) -> [&'static [(&'static str, &'static str)]; 2] {
        let first: &[_] = match self {
            Page::Main => &[("↑↓", "choose"), ("←→", "change"), ("? Esc", "close")],
            Page::Advanced => &[("↑↓", "choose"), ("←→", "change"), ("? Esc", "back")],
        };
        [first, &[("r", "fresh fire"), ("q", "put out")]]
    }
}

/// One way to lay the panel out.
struct Layout {
    /// Cell rows of brick above and below the opening, and cell columns beside it.
    brick: (usize, usize),
    /// Blank cells inside the opening around the lines: columns, rows.
    pad: (usize, usize),
    /// Blank rows between two settings.
    gap: usize,
    /// Whether the keys show under the settings.
    keys: bool,
}

/// The layouts, from the roomiest to the most compact. A window gets the first that fits.
const LAYOUTS: [Layout; 7] = [
    Layout {
        brick: (4, 8),
        pad: (6, 2),
        gap: 1,
        keys: true,
    },
    Layout {
        brick: (3, 6),
        pad: (4, 1),
        gap: 1,
        keys: true,
    },
    Layout {
        brick: (2, 6),
        pad: (4, 1),
        gap: 1,
        keys: true,
    },
    Layout {
        brick: (2, 4),
        pad: (3, 1),
        gap: 0,
        keys: true,
    },
    Layout {
        brick: (1, 2),
        pad: (2, 1),
        gap: 0,
        keys: true,
    },
    Layout {
        brick: (1, 2),
        pad: (1, 0),
        gap: 0,
        keys: false,
    },
    Layout {
        brick: (0, 0),
        pad: (0, 0),
        gap: 0,
        keys: false,
    },
];

/// Draws `page` of the panel for `settings` with the `chosen` row marked, at `alpha`: lays
/// its bricks into `frame` and returns its text. `note` follows the meter: what its power
/// covers, or why it shows dashes. Frames come at `rate`. The panel takes the roomiest layout that leaves a third
/// of the window's rows to the fire, with the note beside the meter or under it if any
/// layout has room for it. A window too small for any shows the chosen row alone, or
/// nothing.
pub fn panel(
    frame: &mut Frame,
    settings: &Settings,
    page: Page,
    chosen: Row,
    alpha: f32,
    note: Option<&str>,
    rate: Rate,
) -> Option<Text> {
    let (columns, rows) = frame.cells();
    let drawn = Drawn {
        glyphs: frame.glyphs(),
        rate,
    };
    let with = LAYOUTS.iter().flat_map(|layout| {
        let places = note.map(|note| [Note::Beside(note), Note::Below(note)]);
        places.into_iter().flatten().map(move |note| (layout, note))
    });
    let tries = with.chain(LAYOUTS.iter().map(|layout| (layout, Note::Out)));
    // The way back to the half block gives way before anything else does.
    let tries = tries.flat_map(|(layout, note)| [true, false].map(|back| (layout, note, back)));
    for (layout, note, back) in tries {
        let lines = layout.lines(settings, page, chosen, note, back, drawn);
        let inside = (lines[0].len(), lines.len());
        let (bx, by) = (layout.brick.1, layout.brick.0);
        let outside = (inside.0 + 2 * bx, inside.1 + 2 * by);
        if outside.0 > columns || 3 * outside.1 > 2 * rows {
            continue;
        }
        let corner = ((columns - outside.0) / 2, (rows - outside.1) / 3);
        let opening = (corner.0 + bx, corner.1 + by);
        if bx > 0 {
            let cells = |(x, y): (usize, usize), (w, h): (usize, usize)| (x..x + w, y..y + h);
            lay_bricks(frame, cells(corner, outside), cells(opening, inside), alpha);
        }
        return Some(Text {
            column: opening.0,
            row: opening.1,
            lines,
            shade: SHADE,
            alpha,
        });
    }
    hint(
        vec![row_text(chosen, settings, INK, drawn)],
        columns,
        rows,
        alpha,
    )
}

/// Where the meter's note goes.
#[derive(Clone, Copy)]
enum Note<'a> {
    /// After the meter's modes, on their line.
    Beside(&'a str),
    /// On a line of its own, under the meter's modes: a row more, but narrower.
    Below(&'a str),
    Out,
}

/// The column where a setting's value starts in the panel: after the mark and the name.
const VALUES: usize = 13;

impl Layout {
    /// The lines inside the opening, padded to one width. The picture is `drawn`
    /// so. With `back` the glyphs say to take the half block where sextants come out
    /// garbled, as they may in a terminal that auto does not know.
    fn lines(
        &self,
        settings: &Settings,
        page: Page,
        chosen: Row,
        note: Note,
        back: bool,
        drawn: Drawn,
    ) -> Vec<Line> {
        let mut body = Vec::new();
        if page == Page::Advanced {
            let mut title = Line::new();
            let text = "  wood gas per meter of bed, at intensity 0 and 1";
            push(&mut title, text, DIM);
            body.extend([title, Line::new()]);
        }
        for (i, &row) in page.rows().iter().enumerate() {
            if i > 0 {
                body.extend(std::iter::repeat_n(Line::new(), self.gap));
            }
            let mut line = Line::new();
            if row == chosen {
                push(&mut line, "› ", MARK);
                line.extend(row_text(row, settings, INK, drawn));
            } else {
                push(&mut line, "  ", MARK);
                line.extend(row_text(row, settings, SOFT, drawn));
            }
            if row == Row::Setting(Setting::Meter) {
                match note {
                    Note::Beside(note) => push(&mut line, &format!("   {note}"), DIM),
                    Note::Below(note) => {
                        body.push(std::mem::take(&mut line));
                        push(&mut line, &format!("{:VALUES$}{note}", ""), DIM);
                    }
                    Note::Out => {}
                }
            }
            if back && row == Row::Setting(Setting::Glyphs) {
                push(&mut line, "   garbled? use half", DIM);
            }
            body.push(line);
        }
        if self.keys {
            body.push(Line::new());
            for keys in page.keys() {
                let mut line = Line::new();
                push(&mut line, "  ", DIM);
                for (i, (key, does)) in keys.iter().enumerate() {
                    push(&mut line, if i > 0 { "   " } else { "" }, DIM);
                    push(&mut line, key, SOFT);
                    push(&mut line, &format!(" {does}"), DIM);
                }
                body.push(line);
            }
        }
        let (px, py) = self.pad;
        let width = body.iter().map(Vec::len).max().unwrap_or(0) + 2 * px;
        let blank = || vec![(' ', DIM); width];
        let mut lines: Vec<Line> = (0..py).map(|_| blank()).collect();
        for line in body {
            let mut padded = vec![(' ', DIM); px];
            padded.extend(line);
            padded.resize(width, (' ', DIM));
            lines.push(padded);
        }
        lines.extend((0..py).map(|_| blank()));
        lines
    }
}

/// A row's name and what it shows: a setting as `row` gives it, the way to the advanced
/// page, or the way back to their defaults. The name is in `label`.
fn row_text(row: Row, settings: &Settings, label: Rgb, drawn: Drawn) -> Line {
    let (name, does) = match row {
        Row::Setting(setting) => return self::row(setting, settings, label, drawn),
        Row::Advanced => ("advanced", "wood gas  →"),
        Row::Defaults => ("defaults", "restore all four"),
    };
    let mut line = Line::new();
    push(&mut line, &format!("{name:<9}  "), label);
    push(&mut line, does, DIM);
    line
}

/// A setting's name and value: for a knob a bar of ten tenths and the number, for the
/// frame rate, the glyphs and the meter their choices, with the one in use lit, and for
/// the wood's gas the litres a second. With the frame rate or the glyphs on auto, what
/// auto chose, which the picture is `drawn` with, is half lit. The name is in `label`.
pub fn row(setting: Setting, settings: &Settings, label: Rgb, drawn: Drawn) -> Line {
    let mut line = Line::new();
    let name = match setting {
        Setting::Gas(Corner { wide, roaring }) => match (wide, roaring) {
            (false, false) => "compact 0",
            (false, true) => "compact 1",
            (true, false) => "wide 0",
            (true, true) => "wide 1",
        },
        _ => setting.name(),
    };
    push(&mut line, &format!("{name:<9}  "), label);
    match setting {
        Setting::Gas(corner) => {
            let value = litres(corner, corner.value(&settings.params));
            push(&mut line, &format!("{value:>5} l/s"), INK);
        }
        Setting::Knob(knob) => {
            let value = knob.value(&settings.params);
            let lit = (value * 10.0).round() as usize;
            line.extend((0..10).map(|i| {
                if i < lit {
                    ('━', ember(i))
                } else {
                    ('─', DIM)
                }
            }));
            push(&mut line, &format!("  {}", tenths(value)), INK);
        }
        Setting::Fps => choices(&mut line, &FPS, settings.fps, drawn.rate, fps_name),
        Setting::Glyphs => {
            choices(
                &mut line,
                &GLYPHS,
                settings.glyphs,
                drawn.glyphs,
                glyphs_name,
            );
        }
        Setting::Meter => {
            for (i, mode) in Mode::ALL.into_iter().enumerate() {
                push(&mut line, if i > 0 { "  " } else { "" }, DIM);
                let ink = if mode == settings.meter { INK } else { DIM };
                push(&mut line, mode.name(), ink);
            }
        }
    }
    line
}

/// Pushes the `choices` of a setting, the one `chosen` lit. On auto, which is `None`,
/// the one auto `picked` is half lit.
fn choices<T: Copy + PartialEq>(
    line: &mut Line,
    choices: &[Option<T>],
    chosen: Option<T>,
    picked: T,
    name: fn(Option<T>) -> &'static str,
) {
    for (i, &choice) in choices.iter().enumerate() {
        push(line, if i > 0 { "  " } else { "" }, DIM);
        let ink = match (choice == chosen, chosen) {
            (true, _) => INK,
            (false, None) if choice == Some(picked) => SOFT,
            _ => DIM,
        };
        push(line, name(choice), ink);
    }
}

fn push(line: &mut Line, text: &str, ink: Rgb) {
    line.extend(text.chars().map(|c| (c, ink)));
}

/// The color of segment `i` of a knob's ten.
fn ember(i: usize) -> Rgb {
    let t = i as f32 / 9.0 * (EMBERS.len() - 1) as f32;
    let (a, b) = (
        EMBERS[t as usize],
        EMBERS[(t as usize + 1).min(EMBERS.len() - 1)],
    );
    mix(a, b, t.fract())
}

/// Lays `lines` out as a block near the top of the window, centred, in a margin of one
/// blank cell. Drops the margin when the window is too small for it, and shows nothing
/// when it is too small for the lines.
pub fn hint(lines: Vec<Line>, columns: usize, rows: usize, alpha: f32) -> Option<Text> {
    let width = lines.iter().map(Vec::len).max()?;
    let (margin, width) = if width + 2 <= columns && lines.len() + 2 <= rows {
        (1, width + 2)
    } else if width <= columns && lines.len() <= rows {
        (0, width)
    } else {
        return None;
    };
    let blank = vec![vec![(' ', INK); width]; margin];
    let body = lines.into_iter().map(|line| {
        let mut padded = vec![(' ', INK); margin];
        padded.extend(line);
        padded.resize(width, (' ', INK));
        padded
    });
    let lines: Vec<Line> = blank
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
        shade: SHADE,
        alpha,
    })
}

/// Length of a brick and height of a course of bricks, in half-block pixels: a column
/// across and half a row down. A brick takes its joint, one pixel of the frame, so finer
/// glyphs draw finer joints on bricks of the same size.
const BRICK: usize = 8;
const COURSE: usize = 3;
/// How far around a pixel of brick the light that falls on it is gathered, in half-block
/// pixels.
const REACH: usize = 10;
/// The light every brick gets, so it shows also where the fire's light does not reach.
const AMBIENT: [f32; 3] = [0.16, 0.11, 0.09];
/// How strongly the fire's light lights the bricks.
const GAIN: f32 = 2.2;
/// Courses of brick above the opening that soot has darkened, and how dark the first.
const SOOT: (isize, f32) = (3, 0.45);
/// Brick faces, from red to brown, and the joints between them.
const FACES: [[f32; 3]; 4] = [
    [0.66, 0.27, 0.18],
    [0.58, 0.22, 0.15],
    [0.72, 0.35, 0.21],
    [0.47, 0.20, 0.16],
];
const JOINT: [f32; 3] = [0.24, 0.20, 0.17];

/// Lays bricks over the cells `outer` but not over `opening`, as a wall that runs on
/// around the opening, at `alpha` over the picture. The fire lights them: each pixel gets
/// the picture's light from within `REACH`.
fn lay_bricks(
    frame: &mut Frame,
    outer: (Range<usize>, Range<usize>),
    opening: (Range<usize>, Range<usize>),
    alpha: f32,
) {
    let (w, h) = frame.glyphs().cell();
    let pixels =
        |(x, y): (Range<usize>, Range<usize>)| (x.start * w..x.end * w, y.start * h..y.end * h);
    let (outer, opening) = (pixels(outer), pixels(opening));
    let light = Light::gather(frame, &outer, (REACH * w, REACH * h / 2));
    let (long, tall) = ((BRICK * w) as isize, (COURSE * h).div_ceil(2) as isize);
    let middle = (outer.0.start + outer.0.end) as isize / 2;
    let width = frame.width();
    for y in outer.1.clone() {
        // Courses count up from the top of the opening, so that whole bricks sit on it.
        let v = y as isize - opening.1.start as isize;
        let course = v.div_euclid(tall);
        let height = v.rem_euclid(tall);
        let shift = course.rem_euclid(2) * long / 2;
        for x in outer.0.clone() {
            if opening.0.contains(&x) && opening.1.contains(&y) {
                continue;
            }
            // Bricks are laid from the middle, so the wall is the same on both sides.
            let u = x as isize - middle + (long - 1) / 2 + shift;
            let joint = height == 0 || u.rem_euclid(long) == long - 1;
            let face = if joint {
                JOINT
            } else {
                let tone = hash(course, u.div_euclid(long));
                let shade = 0.88 + 0.24 * (tone >> 8 & 0xff) as f32 / 255.0;
                FACES[tone as usize % FACES.len()].map(|c| c * shade)
            };
            // The fire is below, so the lower row of a brick catches a little more light.
            let relief = if height == tall - 1 { 1.06 } else { 0.95 };
            let grain = 0.94 + 0.12 * (hash(v, x as isize - middle) & 0xff) as f32 / 255.0;
            // Smoke from the opening has blackened the bricks over it, most near the middle.
            let soot = if opening.0.contains(&x) && v < 0 {
                let over = (opening.0.len() / 2) as f32;
                let across = ((x as isize - middle).abs() as f32 / over).min(1.0);
                let up = (-course - 1) as f32 / SOOT.0 as f32;
                1.0 - SOOT.1 * (1.0 - up).max(0.0) * (1.0 - across * across)
            } else {
                1.0
            };
            let lit = light.at(x, y);
            let color: Rgb = std::array::from_fn(|i| {
                let c = face[i] * relief * grain * soot * (AMBIENT[i] + GAIN * lit[i]);
                // A soft shoulder, so the brightest brick stays darker than the flames.
                (c / (1.0 + 0.6 * c) * 255.0).round() as u8
            });
            let pixel = &mut frame.pixels_mut()[y * width + x];
            *pixel = mix(*pixel, color, alpha);
        }
    }
}

/// The picture's light around each pixel of an area: a box average, from a summed-area
/// table.
struct Light {
    /// The area the table covers, in pixels.
    x: Range<usize>,
    y: Range<usize>,
    /// How far the box reaches across and down, in pixels.
    reach: (usize, usize),
    /// Sums of the picture from the area's top left corner, one row and column of zeros
    /// in front.
    sums: Vec<[u32; 3]>,
}

impl Light {
    fn gather(
        frame: &Frame,
        (x, y): &(Range<usize>, Range<usize>),
        reach: (usize, usize),
    ) -> Light {
        let x = x.start.saturating_sub(reach.0)..(x.end + reach.0).min(frame.width());
        let y = y.start.saturating_sub(reach.1)..(y.end + reach.1).min(frame.height());
        let stride = x.len() + 1;
        let mut sums = vec![[0; 3]; stride * (y.len() + 1)];
        for (j, row) in y.clone().enumerate() {
            let mut across = [0; 3];
            for (i, pixel) in frame.row(row)[x.clone()].iter().enumerate() {
                for c in 0..3 {
                    across[c] += u32::from(pixel[c]);
                    sums[(j + 1) * stride + i + 1][c] = sums[j * stride + i + 1][c] + across[c];
                }
            }
        }
        Light { x, y, reach, sums }
    }

    /// The mean of the picture within `reach` of the pixel `x`, `y`, from 0 to 1.
    fn at(&self, x: usize, y: usize) -> [f32; 3] {
        let span = |at: usize, r: &Range<usize>, reach: usize| {
            (at.saturating_sub(reach).max(r.start) - r.start)
                ..((at + reach + 1).min(r.end) - r.start)
        };
        let (xs, ys) = (
            span(x, &self.x, self.reach.0),
            span(y, &self.y, self.reach.1),
        );
        let stride = self.x.len() + 1;
        let sum = |i: usize, j: usize| self.sums[j * stride + i];
        let count = (xs.len() * ys.len()).max(1) as f32 * 255.0;
        std::array::from_fn(|c| {
            let total = sum(xs.end, ys.end)[c] + sum(xs.start, ys.start)[c]
                - sum(xs.start, ys.end)[c]
                - sum(xs.end, ys.start)[c];
            total as f32 / count
        })
    }
}

/// A number from two others that looks random and is always the same for them.
fn hash(a: isize, b: isize) -> u32 {
    let mut h = (a as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15) ^ (b as u64);
    h = (h ^ (h >> 31)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    (h ^ (h >> 29)) as u32
}

/// `a` blended toward `b` by `t`, from 0 to 1.
fn mix(a: Rgb, b: Rgb, t: f32) -> Rgb {
    std::array::from_fn(|i| (a[i] as f32 + (b[i] as f32 - a[i] as f32) * t).round() as u8)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A window's picture in `glyphs` with light that grows toward the bottom, like a
    /// fire's.
    fn picture(columns: usize, rows: usize, glyphs: Glyphs) -> Frame {
        let mut frame = Frame::new(0, 0);
        frame.resize(columns, rows, glyphs);
        let (width, height) = (frame.width(), frame.height());
        for (i, pixel) in frame.pixels_mut().iter_mut().enumerate() {
            let y = (i / width.max(1)) as f32 / height as f32;
            *pixel = [(250.0 * y) as u8, (120.0 * y) as u8, (40.0 * y) as u8];
        }
        frame
    }

    /// The panel's text over a window of `columns` by `rows`, and the cells of the
    /// picture that its bricks changed.
    fn draw(columns: usize, rows: usize) -> Option<(Text, Vec<(usize, usize)>)> {
        draw_with(columns, rows, Page::Main, None, Glyphs::Sextant)
    }

    /// As `draw`, of `page`, with `note` after the meter, in `glyphs`.
    fn draw_with(
        columns: usize,
        rows: usize,
        page: Page,
        note: Option<&str>,
        glyphs: Glyphs,
    ) -> Option<(Text, Vec<(usize, usize)>)> {
        let before = picture(columns, rows, glyphs);
        let mut frame = before.clone();
        let chosen = page.rows()[0];
        let defaults = Settings::default();
        let text = panel(&mut frame, &defaults, page, chosen, 1.0, note, Rate::Sixty);
        let (w, h) = glyphs.cell();
        let width = frame.width().max(1);
        let changed: Vec<_> = (0..frame.pixels().len())
            .filter(|&i| frame.pixels()[i] != before.pixels()[i])
            .map(|i| (i % width / w, i / width / h))
            .collect();
        match text {
            Some(text) => Some((text, changed)),
            None => {
                assert!(
                    changed.is_empty(),
                    "bricks without a panel in {columns}x{rows}"
                );
                None
            }
        }
    }

    fn plain(text: &Text) -> String {
        let lines: Vec<String> = text
            .lines
            .iter()
            .map(|line| line.iter().map(|&(c, _)| c).collect())
            .collect();
        lines.join("\n")
    }

    /// In every window and in all glyphs each page's text and bricks lie inside it, the
    /// bricks around the text and never under it, and the fire keeps a third of the rows.
    #[test]
    fn the_panel_fits_the_window_or_degrades() {
        let mut layouts = Vec::new();
        let windows = (0..140)
            .step_by(3)
            .flat_map(|c| (0..60).map(move |r| (c, r)));
        let tries = [Page::Main, Page::Advanced].into_iter().flat_map(|page| {
            let windows = windows.clone();
            Glyphs::ALL
                .iter()
                .flat_map(move |&g| windows.clone().map(move |w| (w, g, page)))
        });
        for ((columns, rows), glyphs, page) in tries {
            let Some((text, bricks)) = draw_with(columns, rows, page, None, glyphs) else {
                continue;
            };
            let width = text.lines.iter().map(Vec::len).max().unwrap();
            let (x, y) = (text.column, text.row);
            let (right, bottom) = (x + width, y + text.lines.len());
            assert!(right <= columns && bottom <= rows, "{columns}x{rows}");
            for &(bx, by) in &bricks {
                let under = (x..right).contains(&bx) && (y..bottom).contains(&by);
                assert!(
                    !under,
                    "a brick under the text at {bx},{by} in {columns}x{rows}"
                );
            }
            if bricks.is_empty() {
                layouts.push((false, text.lines.len()));
                continue;
            }
            let top = bricks.iter().map(|b| b.1).min().unwrap();
            let low = bricks.iter().map(|b| b.1).max().unwrap();
            assert!(3 * (low + 1 - top) <= 2 * rows, "{columns}x{rows}");
            for side in [(x - 1, y), (right, y), (x, y - 1), (x, bottom)] {
                assert!(
                    bricks.contains(&side),
                    "framed at {side:?} in {columns}x{rows}"
                );
            }
            layouts.push((true, text.lines.len()));
        }
        assert!(layouts.contains(&(false, 1)), "the chosen setting alone");
        assert!(
            layouts.iter().any(|&(bricks, _)| bricks),
            "a panel in brick"
        );
    }

    /// The ink of `word` in the row of `setting`, for a picture drawn in sextants at 30
    /// frames a second.
    fn ink(setting: Setting, settings: &Settings, word: &str) -> Rgb {
        let drawn = Drawn {
            glyphs: Glyphs::Sextant,
            rate: Rate::Thirty,
        };
        let line = row(setting, settings, INK, drawn);
        let text: String = line.iter().map(|&(c, _)| c).collect();
        let at = text.find(&format!(" {word}")).expect(word) + 1;
        line[text[..at].chars().count()].1
    }

    /// The glyphs row lights the choice, and on auto also, more softly, the glyphs auto
    /// chose.
    #[test]
    fn the_glyphs_row_shows_what_auto_chose() {
        let ink = |settings, word| ink(Setting::Glyphs, settings, word);
        let auto = Settings::default();
        assert_eq!(ink(&auto, "auto"), INK);
        assert_eq!(ink(&auto, "sextant"), SOFT);
        let half = Settings {
            glyphs: Some(Glyphs::Half),
            ..Settings::default()
        };
        assert_eq!(ink(&half, "half"), INK);
        assert_eq!(ink(&half, "sextant"), DIM);
    }

    /// The frame rate row lights the choice, and on auto also, more softly, the rate auto
    /// chose.
    #[test]
    fn the_frame_rate_row_shows_what_auto_chose() {
        let ink = |settings, word| ink(Setting::Fps, settings, word);
        let auto = Settings::default();
        assert_eq!(ink(&auto, "auto"), INK);
        assert_eq!(ink(&auto, "30"), SOFT);
        assert_eq!(ink(&auto, "60"), DIM);
        let twenty = Settings {
            fps: Some(Rate::Twenty),
            ..Settings::default()
        };
        assert_eq!(ink(&twenty, "20"), INK);
        assert_eq!(ink(&twenty, "30"), DIM);
    }

    /// Common windows show every setting, the keys, and the way back to the half block
    /// for a terminal that shows sextants garbled.
    #[test]
    fn common_windows_get_every_setting_and_the_keys_in_brick() {
        for (columns, rows) in [(80, 24), (120, 40), (200, 60), (400, 90)] {
            let (text, bricks) = draw(columns, rows).expect("the panel shows");
            let shown = plain(&text);
            for word in [
                "intensity",
                "spread",
                "draft",
                "chimney",
                "sparks",
                "fps",
                "glyphs",
                "garbled? use half",
                "meter",
                "advanced",
                "close",
            ] {
                assert!(shown.contains(word), "{word} in {columns}x{rows}:\n{shown}");
            }
            assert!(!bricks.is_empty(), "bricks in {columns}x{rows}");
        }
    }

    /// The advanced page shows the four ends of the wood's gas in litres a second, the
    /// way back to their defaults and the keys, in brick, in common windows and glyphs.
    #[test]
    fn common_windows_get_the_advanced_page_in_brick() {
        let sizes = [(80, 24), (120, 40), (200, 60), (400, 90)];
        for ((columns, rows), glyphs) in sizes.into_iter().zip(Glyphs::ALL.into_iter().cycle()) {
            let (text, bricks) =
                draw_with(columns, rows, Page::Advanced, None, glyphs).expect("it shows");
            let shown = plain(&text);
            let gas = Settings::default().params.gas;
            for (name, litres) in [
                ("compact 0", gas[0][0]),
                ("compact 1", gas[0][1]),
                ("wide 0", gas[1][0]),
                ("wide 1", gas[1][1]),
            ] {
                let line = shown.lines().find(|l| l.contains(name)).unwrap_or("");
                let words: Vec<&str> = line.split_whitespace().collect();
                let shows = match words[..] {
                    [.., value, "l/s"] => {
                        value.parse::<f32>().is_ok_and(|v| (v - litres).abs() < 0.5)
                    }
                    _ => false,
                };
                assert!(shows, "{name} in {columns}x{rows}:\n{shown}");
            }
            for word in ["defaults", "back"] {
                assert!(shown.contains(word), "{word} in {columns}x{rows}:\n{shown}");
            }
            assert!(!bricks.is_empty(), "bricks in {columns}x{rows}");
        }
    }

    /// A long note after the meter moves under it, and gives way before the settings
    /// do.
    #[test]
    fn a_long_note_never_costs_a_setting() {
        let note = "power: CPU+GPU, needs a larger window";
        for (columns, rows) in [(60, 24), (68, 24), (80, 24), (120, 40)] {
            let (text, bricks) = draw_with(columns, rows, Page::Main, Some(note), Glyphs::Sextant)
                .expect("the panel shows");
            let shown = plain(&text);
            for row in Page::Main.rows() {
                let name = match row {
                    Row::Setting(setting) => setting.name(),
                    _ => "advanced",
                };
                assert!(
                    shown.contains(name),
                    "{name} in {columns}x{rows}:
{shown}"
                );
            }
            assert!(!bricks.is_empty(), "bricks in {columns}x{rows}");
            assert!(
                shown.contains(note),
                "the note in {columns}x{rows}:
{shown}"
            );
        }
        let (text, bricks) =
            draw_with(48, 24, Page::Main, Some(note), Glyphs::Sextant).expect("the panel shows");
        let shown = plain(&text);
        assert!(!shown.contains(note) && shown.contains("meter"), "{shown}");
        assert!(!bricks.is_empty(), "the note gives way, not the bricks");
    }

    #[test]
    fn a_larger_window_gets_a_larger_panel() {
        let size = |columns, rows| {
            let (text, bricks) = draw(columns, rows).unwrap();
            let rows: Vec<_> = bricks.iter().map(|b| b.1).collect();
            let height = rows.iter().max().unwrap() - rows.iter().min().unwrap();
            (text.lines.len(), height)
        };
        let small = size(80, 24);
        let large = size(120, 40);
        assert!(
            large.0 > small.0 && large.1 > small.1,
            "{small:?} {large:?}"
        );
    }
}
