//! What the meter looks like: one line of thin red seven-segment digits with their units
//! in small letters beside them, lit over the picture. The power sits in the top right
//! corner, the profiling line in the top left.
//!
//! The fire shows between the segments and behind them. Only its light above a knee is
//! pressed down, on a patch that fades out toward the fire, so that a lit segment
//! outshines a bright flame beside it: a cell shows two colors, split by luminance.
//!
//! The meter is drawn for sextants, a meter pixel to a sextant, and octants show those
//! pixels too. Half blocks have half the pixels across, too few for thin letters, so they
//! get blocky characters of their own in the same corners.

use ttfp::frame::{Frame, Glyphs, Rgb};

/// A lit segment or letter, an unlit segment, and the glow a lit pixel gives the pixels
/// at its sides, all added to what shows of the picture.
const LIT: Rgb = [255, 44, 22];
const GHOST: Rgb = [14, 2, 1];
const GLOW: Rgb = [30, 4, 2];
/// Inside the patch the picture's light above `KNEE` in luminance, out of 255, is
/// divided by `PRESS`: a bright flame keeps under half its light, and the smoke and the
/// dark above the fire show as they are.
const KNEE: u32 = 48;
const PRESS: u32 = 4;

/// The segments each digit lights, bit `i` for segment a to g.
const DIGITS: [u8; 10] = [
    0b011_1111, 0b000_0110, 0b101_1011, 0b100_1111, 0b110_0110, 0b110_1101, 0b111_1101, 0b000_0111,
    0b111_1111, 0b110_1111,
];
/// A dash: the middle segment alone.
const DASH: u8 = 0b100_0000;
/// The most rows a character has, and the rows of a letter, which stands on the
/// digits' baseline.
const ROWS: usize = 11;
const CAP: usize = 7;

/// The pixels the meter is drawn in, and its characters' sizes in them.
struct Grid {
    /// A cell's pixels: across, down.
    cell: (usize, usize),
    /// A digit's width and height, and the row of its middle segment.
    digit: (usize, usize, usize),
    /// How far each segment stops short of a corner, so the gaps between them show. In
    /// small digits segments run on through the corners: with a gap there, a 1 of
    /// three-pixel segments falls apart into two dots.
    inset: usize,
    /// Each letter's rows down to the baseline, a `#` for a lit pixel.
    letter: fn(char) -> [&'static str; CAP],
    /// The blank pixels between two characters.
    gap: usize,
    /// The blank pixels between a line and the window's edges, across and down.
    margin: (usize, usize),
    /// The pixels over which a patch fades out toward the fire, across and down, a
    /// whole number of cells. The cells that hold a line are pressed all through, as a
    /// lighter pixel in a cell with a segment could outshine it.
    fade: (usize, usize),
}

/// Sextants: thin segments with gaps between them, and letters of thin strokes.
const FINE: Grid = Grid {
    cell: (2, 3),
    digit: (7, 11, 5),
    inset: 1,
    letter: |c| match c {
        'C' => [".###", "#...", "#...", "#...", "#...", "#...", ".###"],
        'F' => ["####", "#...", "#...", "###.", "#...", "#...", "#..."],
        'P' => ["###.", "#..#", "#..#", "###.", "#...", "#...", "#..."],
        'S' => [".###", "#...", "#...", ".##.", "...#", "...#", "###."],
        'U' => ["#..#", "#..#", "#..#", "#..#", "#..#", "#..#", ".##."],
        'W' => [
            "#...#", "#...#", "#...#", "#.#.#", "#.#.#", "#.#.#", ".#.#.",
        ],
        'm' => ["", "", "####.", "#.#.#", "#.#.#", "#.#.#", "#.#.#"],
        's' => ["", "", ".###", "#...", ".##.", "...#", "###."],
        '%' => [
            "##..#", "##..#", "...#.", "..#..", ".#...", "#..##", "#..##",
        ],
        '.' => ["", "", "", "", "", "", "#"],
        _ => [""; CAP],
    },
    gap: 2,
    margin: (3, 1),
    fade: (4, 3),
};

/// Half blocks: a pixel a column wide and half a row tall, so letters five pixels tall.
const COARSE: Grid = Grid {
    cell: (1, 2),
    digit: (4, 7, 3),
    inset: 0,
    letter: |c| match c {
        'C' => ["", "", ".##", "#..", "#..", "#..", ".##"],
        'F' => ["", "", "###", "#..", "##.", "#..", "#.."],
        'P' => ["", "", "##.", "#.#", "##.", "#..", "#.."],
        'S' => ["", "", ".##", "#..", ".#.", "..#", "##."],
        'U' => ["", "", "#.#", "#.#", "#.#", "#.#", "###"],
        'W' => ["", "", "#...#", "#...#", "#.#.#", "##.##", "#...#"],
        'm' => ["", "", "", "", "####.", "#.#.#", "#.#.#"],
        's' => ["", "", "", "", ".##", ".#.", "##."],
        '%' => ["", "", "##..#", "##.#.", "..#..", ".#.##", "#..##"],
        '.' => ["", "", "", "", "", "", "#"],
        _ => [""; CAP],
    },
    gap: 1,
    margin: (2, 1),
    fade: (2, 2),
};

/// A character as pixels: its width, and its lit and unlit pixels, row by row, one bit
/// per pixel from the left.
struct Glyph {
    width: usize,
    lit: [u16; ROWS],
    ghost: [u16; ROWS],
}

impl Grid {
    /// The grid that `glyphs` show best.
    fn of(glyphs: Glyphs) -> &'static Grid {
        match glyphs {
            Glyphs::Half => &COARSE,
            Glyphs::Sextant | Glyphs::Octant => &FINE,
        }
    }

    /// The pixels of the segments `on`, a to g: the top, the two on the right, the
    /// bottom, the two on the left, and the middle.
    fn segments(&self, on: u8) -> [u16; ROWS] {
        let ((w, h, m), t) = (self.digit, self.inset);
        let runs = [
            (t, 0, true, w - 2 * t),
            (w - 1, t, false, m + 1 - 2 * t),
            (w - 1, m + t, false, h - m - 2 * t),
            (t, h - 1, true, w - 2 * t),
            (0, m + t, false, h - m - 2 * t),
            (0, t, false, m + 1 - 2 * t),
            (t, m, true, w - 2 * t),
        ];
        let mut rows = [0; ROWS];
        for (i, &(x, y, across, length)) in runs.iter().enumerate() {
            for step in (0..length).filter(|_| on >> i & 1 == 1) {
                let (x, y) = if across { (x + step, y) } else { (x, y + step) };
                rows[y] |= 1 << (w - 1 - x);
            }
        }
        rows
    }

    /// A character's pixels. Digits, `-` and `_`, a digit's place with nothing lit, are
    /// in segments, and the unlit segments show faintly. A `.` is the point of the digit
    /// before it.
    fn glyph(&self, c: char) -> Glyph {
        let on = match c {
            '0'..='9' => DIGITS[c as usize - '0' as usize],
            '-' => DASH,
            '_' => 0,
            _ => {
                let rows = (self.letter)(c);
                let width = rows.iter().map(|r| r.len()).max().unwrap_or(0);
                let mut lit = [0; ROWS];
                for (bits, row) in lit[self.digit.1 - CAP..].iter_mut().zip(rows) {
                    *bits = row
                        .bytes()
                        .fold(0, |bits, b| bits << 1 | u16::from(b == b'#'));
                    *bits <<= width - row.len();
                }
                return Glyph {
                    width,
                    lit,
                    ghost: [0; ROWS],
                };
            }
        };
        let (lit, all) = (self.segments(on), self.segments(!0));
        Glyph {
            width: self.digit.0,
            lit,
            ghost: std::array::from_fn(|r| all[r] & !lit[r]),
        }
    }
}

/// A line drawn on its patch, at the top of the window and `x` across in the grid's
/// pixels: for each pixel the light to add, and how far in the patch it lies, out of 255.
struct Patch {
    x: usize,
    width: usize,
    /// The pixels from the window's edge to the far side of the line.
    room: usize,
    pixels: Vec<(Rgb, u8)>,
}

impl Patch {
    /// The patch of `text` for the top corner on the `right` or the left: it runs to the
    /// window's edges there, and fades out toward the fire.
    fn new(text: &str, grid: &Grid, right: bool) -> Patch {
        let glyphs: Vec<Glyph> = text.chars().map(|c| grid.glyph(c)).collect();
        let inner = glyphs
            .iter()
            .map(|g| g.width + grid.gap)
            .sum::<usize>()
            .saturating_sub(grid.gap);
        let ((mx, my), (fx, fy), height) = (grid.margin, grid.fade, grid.digit.1);
        // The whole cells that hold the line with its margins, then the fade.
        let core = (
            (inner + 2 * mx).next_multiple_of(grid.cell.0),
            (height + my).next_multiple_of(grid.cell.1),
        );
        let (w, h) = (core.0 + fx, core.1 + fy);
        let mut lit = vec![false; w * h];
        let mut ghost = vec![false; w * h];
        let mut x = if right { w - mx - inner } else { mx };
        for g in &glyphs {
            for row in 0..height {
                for column in 0..g.width {
                    let bit = g.width - 1 - column;
                    let at = (my + row) * w + x + column;
                    lit[at] = g.lit[row] >> bit & 1 == 1;
                    ghost[at] = g.ghost[row] >> bit & 1 == 1;
                }
            }
            x += g.width + grid.gap;
        }
        // Each lit pixel lies inside the margins, so its neighbours are in the patch.
        let mut glow = vec![false; w * h];
        for i in (0..w * h).filter(|&i| lit[i]) {
            for n in [i - 1, i + 1, i - w, i + w] {
                glow[n] = true;
            }
        }
        let pixels = (0..w * h)
            .map(|i| {
                // How far a pixel lies past the cells of the line, across and down, and so
                // how much of the patch is left there.
                let (x, y) = (i % w, i / w);
                let past_x = match right {
                    true => fx.saturating_sub(x),
                    false => (x + 1).saturating_sub(core.0),
                };
                let past_y = (y + 1).saturating_sub(core.1);
                let fade = |past: usize, over: usize| 1.0 - past as f32 / (over + 1) as f32;
                let depth = fade(past_x, fx).min(fade(past_y, fy));
                let light = match lit[i] {
                    true => LIT,
                    false => std::array::from_fn(|c| {
                        GHOST[c] * u8::from(ghost[i]) + GLOW[c] * u8::from(glow[i])
                    }),
                };
                (light, (255.0 * depth).round() as u8)
            })
            .collect();
        Patch {
            x: 0,
            width: w,
            room: mx + inner,
            pixels,
        }
    }

    fn height(&self) -> usize {
        self.pixels.len() / self.width
    }

    /// Draws the patch, in a grid of `cell` pixels a cell, into `frame`. Each of the
    /// frame's pixels shows the patch's pixels it covers, the most light and the deepest
    /// in among them: in its own glyphs exactly one.
    fn draw(&self, cell: (usize, usize), frame: &mut Frame) {
        let (across, down) = frame.glyphs().cell();
        let (stride, height) = (frame.width(), self.height());
        // The patch's pixels under the frame's pixel `i` along an axis of `n` frame pixels
        // and `m` patch pixels a cell, where the patch runs from `start` for `len`.
        let covered = |i: usize, n: usize, m: usize, start: usize, len: usize| {
            (i * m / n).max(start) - start..((i + 1) * m).div_ceil(n).min(start + len) - start
        };
        let ys = 0..(height * down).div_ceil(cell.1);
        let xs = self.x * across / cell.0..((self.x + self.width) * across).div_ceil(cell.0);
        let pixels = frame.pixels_mut();
        for y in ys {
            let rows = covered(y, down, cell.1, 0, height);
            for x in xs.clone() {
                let columns = covered(x, across, cell.0, self.x, self.width);
                let (mut light, mut depth) = ([0u8; 3], 0u8);
                for row in rows.clone() {
                    for &(l, d) in &self.pixels[row * self.width..][columns.clone()] {
                        light = std::array::from_fn(|c| light[c].max(l[c]));
                        depth = depth.max(d);
                    }
                }
                let under = &mut pixels[y * stride + x];
                let shown = pressed(*under, depth);
                *under = std::array::from_fn(|c| (shown[c] + u32::from(light[c])).min(255) as u8);
            }
        }
    }
}

/// What shows of the picture's pixel `under` at `depth` in a patch, out of 255: its
/// light above the knee pressed down, in the same hue.
fn pressed(under: Rgb, depth: u8) -> [u32; 3] {
    let rgb = under.map(u32::from);
    let luma = 54 * rgb[0] + 183 * rgb[1] + 19 * rgb[2];
    let Some(over) = luma.checked_sub(256 * KNEE).filter(|&o| o > 0) else {
        return rgb;
    };
    let less = over * (PRESS - 1) / PRESS * u32::from(depth) / 255;
    rgb.map(|c| c * (luma - less) / luma)
}

/// The meter drawn for some lines in a window of some size, kept until either changes.
#[derive(Default)]
pub struct Look {
    left: Option<String>,
    right: String,
    /// The window in cells, and its glyphs.
    window: Option<(usize, usize, Glyphs)>,
    patches: Vec<Patch>,
    fits: bool,
}

impl Look {
    /// Draws `right` into the top right corner of `frame` and `left`, if given, into the
    /// top left, and returns whether all of them fit. The right line shows within half
    /// the width and its patch within a third of the height. The left line shows where
    /// the two patches do not overlap: their fades are the room between the lines.
    pub fn draw(&mut self, left: Option<&str>, right: &str, frame: &mut Frame) -> bool {
        let ((columns, rows), glyphs) = (frame.cells(), frame.glyphs());
        let grid = Grid::of(glyphs);
        let window = Some((columns, rows, glyphs));
        if self.window != window || self.left.as_deref() != left || self.right != right {
            let size = (columns * grid.cell.0, rows * grid.cell.1);
            (self.patches, self.fits) = place(left, right, grid, size);
            self.left = left.map(str::to_owned);
            self.right = right.to_owned();
            self.window = window;
        }
        for patch in &self.patches {
            patch.draw(grid.cell, frame);
        }
        self.fits
    }
}

/// The patches for `left` and `right` in a window of `width` by `height` pixels of
/// `grid`, and whether all of them fit.
fn place(
    left: Option<&str>,
    right: &str,
    grid: &Grid,
    (width, height): (usize, usize),
) -> (Vec<Patch>, bool) {
    let mut power = Patch::new(right, grid, true);
    if 2 * power.room > width || 3 * power.height() > height {
        return (Vec::new(), false);
    }
    power.x = width - power.width;
    let Some(left) = left else {
        return (vec![power], true);
    };
    let profile = Patch::new(left, grid, false);
    match profile.width <= power.x {
        true => (vec![profile, power], true),
        false => (vec![power], false),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ttfp::term::Encoder;

    const POWER: &str = "191 W";
    const PROFILE: &str = "30 FPS   _4 ms   13% CPU";
    /// The brightest flame, nearly white, and the smoke above a fire.
    const FLAME: Rgb = [255, 240, 190];
    const SMOKE: Rgb = [40, 12, 4];

    /// A window of `columns` by `rows` cells in `glyphs`, all of it `color`.
    fn window(columns: usize, rows: usize, glyphs: Glyphs, color: Rgb) -> Frame {
        let mut frame = Frame::new(0, 0);
        frame.resize(columns, rows, glyphs);
        frame.pixels_mut().fill(color);
        frame
    }

    /// The boxes of cells the meter changes in a window of flame, as left, top, right
    /// and bottom, from left to right, and whether all lines fit.
    fn drawn(left: Option<&str>, size: (usize, usize), glyphs: Glyphs) -> (Vec<[usize; 4]>, bool) {
        let ((columns, rows), (w, h)) = (size, glyphs.cell());
        let mut frame = window(columns, rows, glyphs, FLAME);
        let fits = Look::default().draw(left, POWER, &mut frame);
        let changed = |x: usize, y: usize| {
            (0..w * h).any(|p| frame.row(y * h + p / w)[x * w + p % w] != FLAME)
        };
        let mut boxes: Vec<[usize; 4]> = Vec::new();
        for x in 0..columns {
            let ys: Vec<usize> = (0..rows).filter(|&y| changed(x, y)).collect();
            let (Some(&top), Some(&bottom)) = (ys.first(), ys.last()) else {
                continue;
            };
            match boxes.last_mut() {
                Some(b) if b[2] == x => {
                    *b = [b[0], b[1].min(top), x + 1, b[3].max(bottom + 1)];
                }
                _ => boxes.push([x, top, x + 1, bottom + 1]),
            }
        }
        (boxes, fits)
    }

    /// In any glyphs the power hugs the top right corner and the profiling line the top
    /// left, in a band five rows high, apart from each other.
    #[test]
    fn the_lines_sit_in_the_top_corners() {
        for glyphs in Glyphs::ALL {
            for (columns, rows) in [(120, 40), (205, 62), (423, 79)] {
                let (boxes, fits) = drawn(Some(PROFILE), (columns, rows), glyphs);
                let at = format!("{columns}x{rows} in {glyphs:?}");
                assert!(fits, "{at}");
                let [profile, power] = boxes[..] else {
                    panic!("two patches {at}: {boxes:?}");
                };
                assert!(profile[0] <= 1 && profile[1] == 0, "{at}: {profile:?}");
                assert!(columns - power[2] <= 1 && power[1] == 0, "{at}: {power:?}");
                for patch in [profile, power] {
                    assert!(patch[3] <= 5, "{at}: {patch:?}");
                }
                assert!(power[0] - profile[2] >= 4, "{at}: {boxes:?}");
            }
        }
    }

    /// Octants show the meter of sextants, in the same cells.
    #[test]
    fn octants_show_the_sextants_meter() {
        let size = (205, 62);
        let sextants = drawn(Some(PROFILE), size, Glyphs::Sextant);
        assert_eq!(drawn(Some(PROFILE), size, Glyphs::Octant), sextants);
    }

    /// At 120x40 both lines fit, and at 205x62 they take about half the width.
    #[test]
    fn the_full_meter_is_lean() {
        for glyphs in Glyphs::ALL {
            assert!(drawn(Some(PROFILE), (120, 40), glyphs).1, "{glyphs:?}");
            let (boxes, _) = drawn(Some(PROFILE), (205, 62), glyphs);
            let wide: usize = boxes.iter().map(|b| b[2] - b[0]).sum();
            assert!(20 * wide <= 11 * 205, "{wide} of 205 columns in {glyphs:?}");
        }
    }

    /// A small window shows the power, a tiny one nothing, and a line that does not fit
    /// is left out and said so.
    #[test]
    fn what_does_not_fit_is_left_out() {
        for glyphs in Glyphs::ALL {
            let (boxes, fits) = drawn(None, (80, 24), glyphs);
            assert!(fits && boxes.len() == 1, "power in 80x24 {glyphs:?}");
            let (boxes, fits) = drawn(None, (20, 6), glyphs);
            assert!(!fits && boxes.is_empty(), "a tiny window shows none");
            let (boxes, fits) = drawn(Some(PROFILE), (80, 24), glyphs);
            assert!(!fits && boxes.len() == 1, "only the power: {boxes:?}");
        }
    }

    /// The meter needs no more columns than the meter of half blocks before the fades,
    /// whose margins lay where they are now: 48 by 15 cells for the power alone, and 111
    /// and 116 columns for both lines at 99 and 100 FPS. So at 120 columns the profiling
    /// line stays as the rate passes 100.
    #[test]
    fn the_meter_fits_where_it_did() {
        for glyphs in Glyphs::ALL {
            let fits = |left: Option<&str>, (columns, rows)| {
                let mut frame = window(columns, rows, glyphs, FLAME);
                Look::default().draw(left, POWER, &mut frame)
            };
            assert!(fits(None, (48, 15)), "the power in {glyphs:?}");
            for (rate, least) in [(99, 111), (100, 116)] {
                let line = format!("{rate} FPS   _4 ms   13% CPU");
                for columns in [least, 120] {
                    let at = format!("{rate} FPS at {columns} columns in {glyphs:?}");
                    assert!(fits(Some(&line), (columns, 40)), "{at}");
                }
            }
        }
    }

    /// What shows of `picture`'s green behind the meter, pixel by pixel: the meter over
    /// it, less the meter's own light. Red is no measure, as a lit segment fills it.
    fn kept(glyphs: Glyphs, picture: Rgb) -> Vec<u8> {
        let draw = |color: Rgb| {
            let mut frame = window(120, 40, glyphs, color);
            assert!(Look::default().draw(Some(PROFILE), POWER, &mut frame));
            frame
        };
        let (over, alone) = (draw(picture), draw([0; 3]));
        let pixels = over.pixels().iter().zip(alone.pixels());
        pixels.map(|(a, b)| a[1] - b[1]).collect()
    }

    /// Smoke and the dark above the fire show through the meter as they are, and a
    /// bright flame still shows a third of its light, behind the segments too.
    #[test]
    fn the_fire_shows_through_the_meter() {
        for glyphs in Glyphs::ALL {
            let smoke = kept(glyphs, SMOKE);
            assert!(smoke.iter().all(|&g| g == SMOKE[1]), "{glyphs:?}");
            let flame = kept(glyphs, FLAME);
            assert!(flame.iter().any(|&g| g < FLAME[1]), "{glyphs:?}");
            assert!(
                flame
                    .iter()
                    .all(|&g| 3 * u32::from(g) >= u32::from(FLAME[1])),
                "{glyphs:?}"
            );
        }
    }

    /// The shape each sextant cell shows after `bytes`, as the bits of the pixels in its
    /// foreground, row by row, and the cursor: a terminal that reads the glyphs and the
    /// cursor moves, and leaves the colors out. A pixel shows what covers its middle, so
    /// the half block shows the top row alone.
    fn read(bytes: &[u8], columns: usize, shapes: &mut [u8], (x, y): &mut (usize, usize)) {
        let mut text = std::str::from_utf8(bytes).unwrap();
        while let Some(glyph) = text.chars().next() {
            text = &text[glyph.len_utf8()..];
            let shape = match glyph {
                '\x1b' => {
                    let end = text.find(|c: char| c.is_ascii_alphabetic()).unwrap();
                    let n: Vec<usize> = text[1..end]
                        .split(';')
                        .map(|p| p.parse().unwrap_or(1))
                        .collect();
                    match text.as_bytes()[end] {
                        b'H' => (*y, *x) = (n[0] - 1, n.get(1).map_or(0, |c| c - 1)),
                        b'C' => *x += n[0],
                        b'D' => *x -= n[0],
                        b'B' => *y += n[0],
                        b'A' => *y -= n[0],
                        b'G' => *x = n[0] - 1,
                        b'd' => *y = n[0] - 1,
                        _ => {}
                    }
                    text = &text[end + 1..];
                    continue;
                }
                '\r' => {
                    *x = 0;
                    continue;
                }
                ' ' => 0,
                '▀' => 0b00_0011,
                '▌' => 0b01_0101,
                '▐' => 0b10_1010,
                '█' => 0b11_1111,
                // The sextant block leaves out the two halves, 21 and 42.
                _ => {
                    let m = glyph as u32 - 0x1FB00 + 1;
                    let m = m + u32::from(m >= 21);
                    (m + u32::from(m >= 42)) as u8
                }
            };
            shapes[*y * columns + *x] = shape;
            *x = (*x + 1).min(columns - 1);
        }
    }

    /// Where a lit pixel meets an unlit one, a sextant cell on screen splits its pixels as
    /// the segments do, while a spark crosses the line behind them: over the dark, and
    /// over tongues of bright flame that rise behind the patch. A miss, a spark
    /// outshining a segment beside it, is rare.
    #[test]
    fn segments_keep_their_shape_on_screen() {
        const LINE: &str = "_8.5 W";
        const SPARK: Rgb = [255, 255, 255];
        const EMBER: Rgb = [200, 90, 20];
        let (columns, rows, glyphs) = (40, 15, Glyphs::Sextant);
        let ((w, h), all) = (glyphs.cell(), 0b11_1111);
        let mut black = window(columns, rows, glyphs, [0; 3]);
        assert!(Look::default().draw(None, LINE, &mut black));
        let lit: Vec<u8> = (0..columns * rows)
            .map(|i| {
                let (x, y) = (i % columns * w, i / columns * h);
                (0..w * h).fold(0, |m, p| {
                    m | u8::from(black.row(y + p / w)[x + p % w][0] > 128) << p
                })
            })
            .collect();
        let edges: Vec<usize> = (0..lit.len())
            .filter(|&i| lit[i] != 0 && lit[i] != all)
            .collect();
        assert!(edges.len() > 20, "{} edge cells", edges.len());
        for (name, picture) in [("dark", [SMOKE; 2]), ("flame", [FLAME, EMBER])] {
            let (mut look, mut encoder, mut bytes) = (Look::default(), Encoder::new(), Vec::new());
            let (mut shapes, mut cursor) = (vec![0; columns * rows], (0, 0));
            let (mut seen, mut missed) = (0, 0);
            // The spark, two pixels square, runs along the baseline and the point.
            for step in 0..w * columns - 1 {
                let mut frame = window(columns, rows, glyphs, SMOKE);
                for (i, p) in frame.pixels_mut().iter_mut().enumerate() {
                    let (x, y) = (i % (w * columns), i / (w * columns) + step);
                    *p = picture[usize::from((3 * x + 2 * y) % 7 >= 3)];
                }
                for (dx, y) in [(0, 10), (1, 10), (0, 11), (1, 11)] {
                    frame.pixels_mut()[y * w * columns + step + dx] = SPARK;
                }
                look.draw(None, LINE, &mut frame);
                bytes.clear();
                encoder.encode(&frame, None, &mut bytes);
                read(&bytes, columns, &mut shapes, &mut cursor);
                for &i in &edges {
                    seen += 1;
                    missed += usize::from(shapes[i] != lit[i] && shapes[i] != all & !lit[i]);
                }
            }
            assert!(
                50 * missed <= seen,
                "{missed} of {seen} missed over the {name}"
            );
        }
    }

    /// Each digit has a shape of its own, in either grid.
    #[test]
    fn the_digits_differ() {
        for grid in [&FINE, &COARSE] {
            let shapes: Vec<_> = "0123456789-".chars().map(|c| grid.glyph(c).lit).collect();
            for (i, a) in shapes.iter().enumerate() {
                assert!(shapes[i + 1..].iter().all(|b| a != b), "digit {i}");
            }
        }
    }

    /// The same lines in the same window give the same pixels, and new lines new ones.
    #[test]
    fn new_lines_draw_anew() {
        let mut look = Look::default();
        let mut draw = |right: &str| {
            let mut frame = window(120, 40, Glyphs::Sextant, SMOKE);
            look.draw(Some(PROFILE), right, &mut frame);
            frame
        };
        let first = draw(POWER);
        assert_eq!(first, draw(POWER));
        assert_ne!(first, draw("192 W"));
    }

    /// A reading that holds, over a picture that holds, sends the terminal nothing after
    /// the first frame: the meter neither flickers nor shimmers on its own.
    #[test]
    fn a_still_meter_sends_nothing() {
        for glyphs in Glyphs::ALL {
            let mut picture = window(120, 40, glyphs, [0; 3]);
            for (i, p) in picture.pixels_mut().iter_mut().enumerate() {
                *p = [(i * 7 % 256) as u8, (i * 3 % 160) as u8, (i % 50) as u8];
            }
            let (mut look, mut encoder, mut bytes) = (Look::default(), Encoder::new(), Vec::new());
            for n in 0..3 {
                let mut frame = picture.clone();
                look.draw(Some(PROFILE), POWER, &mut frame);
                bytes.clear();
                encoder.encode(&frame, None, &mut bytes);
                assert_eq!(bytes.is_empty(), n > 0, "frame {n} in {glyphs:?}");
            }
        }
    }
}
