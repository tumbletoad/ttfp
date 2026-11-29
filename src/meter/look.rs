//! What the meter looks like: one line of red seven-segment digits with their units in
//! small letters beside them, on a dimmed patch of the picture. The power sits in the top
//! right corner, the profiling line in the top left. All of it is drawn into the
//! picture's pixels, a meter pixel to a column across and half a row down, or as near to
//! that as the frame's pixels come.

use ttfp::frame::{Frame, Glyphs, Rgb};

/// How many pixels tall a line is: the digits' height. Letters are five pixels tall and
/// stand on the digits' baseline.
const HEIGHT: usize = 7;
/// The blank pixels between a line and the edge of its patch, across and down.
const PAD: (usize, usize) = (1, 1);
/// The blank pixels between a patch and the window's edge.
const MARGIN: usize = 1;
/// The least room between the two patches.
const APART: usize = 6;

/// A lit segment or letter.
const LIT: Rgb = [255, 44, 22];
/// The patch behind a line, an unlit segment, and the most glow a lit pixel gives its
/// neighbour, all added to what is left of the picture.
const FACE: Rgb = [10, 2, 2];
const GHOST: Rgb = [26, 4, 3];
const GLOW: Rgb = [110, 10, 6];
/// How much of the picture stays under the patch, out of 255: little inside it, more on
/// its rim, so that it has no hard edge.
const INSIDE: u8 = 45;
const RIM: u8 = 130;

/// The lit pixels of each digit, four across and seven down, a row per byte with the
/// leftmost pixel in bit 3, as seven segments draw them. One-pixel segments run on
/// through the corners, as in small segment fonts: with a gap there, a 1 falls apart into
/// two dots.
const DIGITS: [[u8; HEIGHT]; 10] = [
    [0b1111, 0b1001, 0b1001, 0b1001, 0b1001, 0b1001, 0b1111],
    [0b0001, 0b0001, 0b0001, 0b0001, 0b0001, 0b0001, 0b0001],
    [0b1111, 0b0001, 0b0001, 0b1111, 0b1000, 0b1000, 0b1111],
    [0b1111, 0b0001, 0b0001, 0b1111, 0b0001, 0b0001, 0b1111],
    [0b1001, 0b1001, 0b1001, 0b1111, 0b0001, 0b0001, 0b0001],
    [0b1111, 0b1000, 0b1000, 0b1111, 0b0001, 0b0001, 0b1111],
    [0b1111, 0b1000, 0b1000, 0b1111, 0b1001, 0b1001, 0b1111],
    [0b1111, 0b0001, 0b0001, 0b0001, 0b0001, 0b0001, 0b0001],
    [0b1111, 0b1001, 0b1001, 0b1111, 0b1001, 0b1001, 0b1111],
    [0b1111, 0b1001, 0b1001, 0b1111, 0b0001, 0b0001, 0b1111],
];
/// A dash: the middle segment alone.
const DASH: [u8; HEIGHT] = [0, 0, 0, 0b1111, 0, 0, 0];

/// A letter of the small font: its width, and its five rows, one bit per pixel from the
/// left. A space is no wider than the gap after it.
fn letter(c: char) -> (usize, [u8; 5]) {
    match c {
        'C' => (3, [0b011, 0b100, 0b100, 0b100, 0b011]),
        'F' => (3, [0b111, 0b100, 0b110, 0b100, 0b100]),
        'P' => (3, [0b110, 0b101, 0b110, 0b100, 0b100]),
        'S' => (3, [0b011, 0b100, 0b010, 0b001, 0b110]),
        'U' => (3, [0b101, 0b101, 0b101, 0b101, 0b111]),
        'W' => (5, [0b10001, 0b10001, 0b10101, 0b11011, 0b10001]),
        'm' => (5, [0, 0, 0b11110, 0b10101, 0b10101]),
        's' => (3, [0, 0, 0b011, 0b010, 0b110]),
        '%' => (5, [0b11001, 0b11010, 0b00100, 0b01011, 0b10011]),
        _ => (0, [0; 5]),
    }
}

/// A character as pixels: its width, and its lit and unlit pixels, row by row, one bit
/// per pixel from the left.
struct Glyph {
    width: usize,
    lit: [u8; HEIGHT],
    ghost: [u8; HEIGHT],
}

/// A character's pixels. Digits, `-` and `_`, a digit's place with nothing lit, are in
/// segments, and the unlit segments show faintly. A `.` is the point of the digit
/// before it.
fn glyph(c: char) -> Glyph {
    let digit = |lit: [u8; HEIGHT]| Glyph {
        width: 4,
        lit,
        ghost: std::array::from_fn(|r| DIGITS[8][r] & !lit[r]),
    };
    let (width, rows) = match c {
        '0'..='9' => return digit(DIGITS[c as usize - '0' as usize]),
        '-' => return digit(DASH),
        '_' => return digit([0; HEIGHT]),
        '.' => (1, [0, 0, 0, 0, 1]),
        _ => letter(c),
    };
    let mut lit = [0; HEIGHT];
    lit[HEIGHT - 5..].copy_from_slice(&rows);
    Glyph {
        width,
        lit,
        ghost: [0; HEIGHT],
    }
}

/// A line drawn on its patch: for each pixel the light to add and how much of the
/// picture stays, out of 255.
struct Patch {
    x: usize,
    y: usize,
    width: usize,
    pixels: Vec<(Rgb, u8)>,
}

impl Patch {
    fn new(text: &str) -> Patch {
        let glyphs: Vec<Glyph> = text.chars().map(glyph).collect();
        let inner = glyphs
            .iter()
            .map(|g| g.width + 1)
            .sum::<usize>()
            .saturating_sub(1);
        let (w, h) = (inner + 2 * PAD.0, HEIGHT + 2 * PAD.1);
        let mut lit = vec![false; w * h];
        let mut ghost = vec![false; w * h];
        let mut x = PAD.0;
        for g in &glyphs {
            for row in 0..HEIGHT {
                for column in 0..g.width {
                    let bit = g.width - 1 - column;
                    let at = (PAD.1 + row) * w + x + column;
                    lit[at] = g.lit[row] >> bit & 1 == 1;
                    ghost[at] = g.ghost[row] >> bit & 1 == 1;
                }
            }
            x += g.width + 1;
        }
        // Each lit pixel lies inside the padding, so its neighbours are in the patch. One
        // at the side glows twice as much as one at a corner.
        let mut glow = vec![0u32; w * h];
        for i in (0..w * h).filter(|&i| lit[i]) {
            for (step, weight) in [(1, 2), (w, 2), (w - 1, 1), (w + 1, 1)] {
                glow[i - step] += weight;
                glow[i + step] += weight;
            }
        }
        let pixels = (0..w * h)
            .map(|i| {
                if lit[i] {
                    return (LIT, 0);
                }
                let (ghost, glow) = (ghost[i] as u32, glow[i].min(4));
                let color = std::array::from_fn(|c| {
                    let light = FACE[c] as u32 + ghost * GHOST[c] as u32;
                    (light + GLOW[c] as u32 * glow / 4).min(255) as u8
                });
                let (x, y) = (i % w, i / w);
                let rim = x == 0 || y == 0 || x == w - 1 || y == h - 1;
                (color, if rim { RIM } else { INSIDE })
            })
            .collect();
        Patch {
            x: 0,
            y: 0,
            width: w,
            pixels,
        }
    }

    fn height(&self) -> usize {
        self.pixels.len() / self.width
    }

    /// Draws the patch into `frame`, each of its pixels as `sx` by `sy` of the frame's.
    fn draw(&self, frame: &mut Frame, (sx, sy): (usize, usize)) {
        let stride = frame.width();
        let pixels = frame.pixels_mut();
        for (i, row) in self.pixels.chunks(self.width).enumerate() {
            for y in (self.y + i) * sy..(self.y + i + 1) * sy {
                let start = y * stride + self.x * sx;
                let unders = pixels[start..start + row.len() * sx].chunks_mut(sx);
                for (under, &(light, keep)) in unders.zip(row) {
                    for under in under {
                        *under = std::array::from_fn(|c| {
                            let kept = under[c] as u32 * keep as u32 / 255;
                            (kept + light[c] as u32).min(255) as u8
                        });
                    }
                }
            }
        }
    }
}

/// How many pixels of a frame in `glyphs` draw one pixel of the meter, across and down.
fn scale(glyphs: Glyphs) -> (usize, usize) {
    let (x, y) = glyphs.cell();
    (x, y.div_ceil(2))
}

/// The meter drawn for some lines in a window of some size, kept until either changes.
#[derive(Default)]
pub struct Look {
    left: Option<String>,
    right: String,
    /// The window in pixels of the meter, and how many of the frame's each one takes.
    window: (usize, usize),
    scale: (usize, usize),
    patches: Vec<Patch>,
    fits: bool,
}

impl Look {
    /// Draws `right` into the top right corner of `frame` and `left`, if given, into the
    /// top left, and returns whether all of them fit. The right line shows within half
    /// the width and a third of the height. The left line shows where it leaves room
    /// before the right one.
    pub fn draw(&mut self, left: Option<&str>, right: &str, frame: &mut Frame) -> bool {
        let scale = scale(frame.glyphs());
        let window = (frame.width() / scale.0, frame.height() / scale.1);
        let moved = (self.window, self.scale) != (window, scale);
        if moved || self.left.as_deref() != left || self.right != right {
            (self.patches, self.fits) = place(left, right, window);
            self.left = left.map(str::to_owned);
            self.right = right.to_owned();
            (self.window, self.scale) = (window, scale);
        }
        for patch in &self.patches {
            patch.draw(frame, scale);
        }
        self.fits
    }
}

/// The patches for `left` and `right` in a window of `width` by `height` pixels, and
/// whether all of them fit.
fn place(left: Option<&str>, right: &str, (width, height): (usize, usize)) -> (Vec<Patch>, bool) {
    let mut power = Patch::new(right);
    if 2 * (power.width + MARGIN) > width || 3 * (power.height() + MARGIN) > height {
        return (Vec::new(), false);
    }
    (power.x, power.y) = (width - MARGIN - power.width, MARGIN);
    let Some(left) = left else {
        return (vec![power], true);
    };
    let mut profile = Patch::new(left);
    (profile.x, profile.y) = (MARGIN, MARGIN);
    match MARGIN + profile.width + APART <= power.x {
        true => (vec![profile, power], true),
        false => (vec![power], false),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const POWER: &str = "191 W";
    const PROFILE: &str = "30 FPS   _4 ms   13% CPU";

    /// The boxes of pixels the meter changed in a grey window of `columns` by `rows`, as
    /// left, top, right and bottom, from left to right, and whether all lines fit.
    fn drawn(left: Option<&str>, columns: usize, rows: usize) -> (Vec<[usize; 4]>, bool) {
        let grey = [77; 3];
        let mut frame = Frame::new(columns, 2 * rows);
        frame.pixels_mut().fill(grey);
        let fits = Look::default().draw(left, POWER, &mut frame);
        let changed = |x: usize, y: usize| frame.pixels()[y * columns + x] != grey;
        let mut boxes: Vec<[usize; 4]> = Vec::new();
        for x in 0..columns {
            let ys: Vec<usize> = (0..2 * rows).filter(|&y| changed(x, y)).collect();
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

    /// The power hugs the top right corner and the profiling line the top left, in a
    /// band five rows high, apart from each other.
    #[test]
    fn the_lines_sit_in_the_top_corners() {
        for (columns, rows) in [(120, 40), (205, 62), (423, 79)] {
            let (boxes, fits) = drawn(Some(PROFILE), columns, rows);
            assert!(fits, "{columns}x{rows}");
            let [profile, power] = boxes[..] else {
                panic!("two patches in {columns}x{rows}: {boxes:?}");
            };
            assert!(profile[0] <= 2 && profile[1] <= 2, "{profile:?}");
            assert!(columns - power[2] <= 2 && power[1] <= 2, "{power:?}");
            for patch in [profile, power] {
                assert!(patch[3] <= 2 * 5, "{columns}x{rows}: {patch:?}");
            }
            assert!(power[0] - profile[2] >= APART, "{boxes:?}");
        }
    }

    /// At 120x40 both lines fit, and at 205x62 they take about half the width.
    #[test]
    fn the_full_meter_is_lean() {
        assert!(drawn(Some(PROFILE), 120, 40).1, "full in 120x40");
        let (boxes, _) = drawn(Some(PROFILE), 205, 62);
        let wide: usize = boxes.iter().map(|b| b[2] - b[0]).sum();
        assert!(20 * wide <= 11 * 205, "{wide} of 205 columns");
    }

    /// A small window shows the power, a tiny one nothing, and a line that does not fit
    /// is left out and said so.
    #[test]
    fn what_does_not_fit_is_left_out() {
        let (boxes, fits) = drawn(None, 80, 24);
        assert!(fits && boxes.len() == 1, "power in 80x24");
        let (boxes, fits) = drawn(None, 20, 6);
        assert!(!fits && boxes.is_empty(), "a tiny window shows none");
        let (boxes, fits) = drawn(Some(PROFILE), 80, 24);
        assert!(
            !fits && boxes.len() == 1,
            "only the power in 80x24: {boxes:?}"
        );
    }

    /// In any glyphs the meter takes the same columns, and about as many rows.
    #[test]
    fn the_meter_keeps_its_size_in_any_glyphs() {
        let cells = |glyphs: Glyphs| {
            let mut frame = Frame::new(0, 0);
            frame.resize(120, 40, glyphs);
            frame.pixels_mut().fill([77; 3]);
            assert!(Look::default().draw(Some(PROFILE), POWER, &mut frame));
            let ((w, h), width) = (glyphs.cell(), frame.width());
            let changed: Vec<(usize, usize)> = (0..frame.pixels().len())
                .filter(|&i| frame.pixels()[i] != [77; 3])
                .map(|i| (i % width / w, i / width / h))
                .collect();
            let mut columns: Vec<usize> = changed.iter().map(|c| c.0).collect();
            columns.sort_unstable();
            columns.dedup();
            (columns, changed.iter().map(|c| c.1).max().unwrap() + 1)
        };
        let (columns, rows) = cells(Glyphs::Half);
        for glyphs in [Glyphs::Sextant, Glyphs::Octant] {
            let (c, r) = cells(glyphs);
            assert_eq!(c, columns, "{glyphs:?}");
            assert!(
                r.abs_diff(rows) <= 2,
                "{r} rows against {rows} in {glyphs:?}"
            );
        }
    }

    /// Each digit has a shape of its own.
    #[test]
    fn the_digits_differ() {
        let shapes: Vec<[u8; HEIGHT]> = "0123456789-".chars().map(|c| glyph(c).lit).collect();
        for (i, a) in shapes.iter().enumerate() {
            assert!(shapes[i + 1..].iter().all(|b| a != b), "digit {i}");
        }
    }

    /// The same lines in the same window give the same pixels, and new lines new ones.
    #[test]
    fn new_lines_draw_anew() {
        let mut look = Look::default();
        let draw = |look: &mut Look, right: &str| {
            let mut frame = Frame::new(200, 120);
            look.draw(Some(PROFILE), right, &mut frame);
            frame
        };
        let first = draw(&mut look, POWER);
        assert_eq!(first, draw(&mut look, POWER));
        assert_ne!(first, draw(&mut look, "192 W"));
    }
}
