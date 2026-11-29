//! What the meter looks like: red seven-segment digits on a dark LCD face, with the
//! unlit segments faintly there and a soft red glow around the lit ones, and a small
//! legend under each reading. All of it is drawn into the picture's pixels.

use ttfp::frame::{Frame, Rgb};

/// One reading: its digits over its legend.
#[derive(Clone, Debug, PartialEq)]
pub struct Cell {
    /// Digits, `.`, `-` and spaces. A `.` lights the point of the digit before it.
    digits: String,
    legend: &'static str,
}

impl Cell {
    pub fn new(digits: String, legend: &'static str) -> Cell {
        Cell { digits, legend }
    }

    #[cfg(test)]
    pub fn parts(self) -> (String, &'static str) {
        (self.digits, self.legend)
    }

    /// The places for digits: three, or as many as the digits need.
    fn slots(&self) -> usize {
        self.digits.chars().filter(|&c| c != '.').count().max(3)
    }
}

/// The face of the display, from its top to its bottom.
const FACE: [[f32; 3]; 2] = [[0.009, 0.0026, 0.0024], [0.0035, 0.0011, 0.001]];
/// The rim around the face.
const RIM: [f32; 3] = [0.045, 0.032, 0.028];
/// An unlit segment.
const GHOST: [f32; 3] = [0.03, 0.004, 0.003];
/// A lit segment, and a legend.
const LIT: [f32; 3] = [1.0, 0.035, 0.012];
const LEGEND: [f32; 3] = [0.25, 0.018, 0.008];
/// The light a lit segment spreads around it.
const GLOW: [f32; 3] = [0.22, 0.012, 0.005];

/// The digits at one size, in pixels.
struct Size {
    /// How thick a segment is.
    thick: usize,
    /// How long a segment is across and down.
    across: usize,
    down: usize,
    /// How many pixels each pixel of the legend font takes, across and down.
    legend: usize,
}

/// The sizes, from the smallest.
const SIZES: [Size; 5] = [
    Size {
        thick: 1,
        across: 2,
        down: 2,
        legend: 1,
    },
    Size {
        thick: 1,
        across: 3,
        down: 3,
        legend: 1,
    },
    Size {
        thick: 2,
        across: 4,
        down: 4,
        legend: 1,
    },
    Size {
        thick: 2,
        across: 6,
        down: 6,
        legend: 1,
    },
    Size {
        thick: 3,
        across: 8,
        down: 8,
        legend: 2,
    },
];

impl Size {
    fn digit(&self) -> (usize, usize) {
        let t = self.thick;
        (self.across + 2 * t, 2 * self.down + 3 * t)
    }

    /// From the start of one digit to the next: the digit, and its point with a gap on
    /// either side, so that the point does not join the digit's corner.
    fn pitch(&self) -> usize {
        self.digit().0 + 3 * self.thick
    }

    fn digits_width(&self, slots: usize) -> usize {
        slots * self.pitch() - 3 * self.thick
    }

    fn legend_width(&self, legend: &str) -> usize {
        let columns: usize = legend.chars().map(|c| glyph(c).0 + 1).sum();
        self.legend * columns.saturating_sub(1)
    }

    fn cell(&self, cell: &Cell) -> (usize, usize) {
        let width = self
            .digits_width(cell.slots())
            .max(self.legend_width(cell.legend));
        (width, self.digit().1 + self.under() + 5 * self.legend)
    }

    /// The gap between the digits and their legend.
    fn under(&self) -> usize {
        self.thick + 1
    }

    /// The gaps between the columns of cells and between bands, and the blank inside
    /// the rim, across and down.
    fn gaps(&self) -> ((usize, usize), (usize, usize)) {
        let t = self.thick;
        ((4 * t, 2 * t + 1), (2 * t, t + 1))
    }

    /// Where each cell goes in the face, and the face's width and height in pixels, rim
    /// included.
    fn layout(&self, bands: &[Vec<Cell>]) -> (Vec<Vec<(usize, usize)>>, usize, usize) {
        let ((column_gap, band_gap), (pad_x, pad_y)) = self.gaps();
        let columns = bands.iter().map(Vec::len).max().unwrap_or(0);
        let widths: Vec<usize> = (0..columns)
            .map(|i| {
                let cells = bands.iter().filter_map(|band| band.get(i));
                cells.map(|c| self.cell(c).0).max().unwrap_or(0)
            })
            .collect();
        let band_height = self.cell(&Cell::new(String::new(), "")).1;
        let inner_width = widths.iter().sum::<usize>() + column_gap * columns.saturating_sub(1);
        let inner_height = band_height * bands.len() + band_gap * bands.len().saturating_sub(1);
        let mut places = Vec::new();
        let mut y = 1 + pad_y;
        for band in bands {
            let mut x = 1 + pad_x;
            let mut row = Vec::new();
            for (cell, width) in band.iter().zip(&widths) {
                // Right-aligned in its column, as numbers line up.
                row.push((x + width - self.cell(cell).0, y));
                x += width + column_gap;
            }
            places.push(row);
            y += band_height + band_gap;
        }
        (
            places,
            inner_width + 2 * (1 + pad_x),
            inner_height + 2 * (1 + pad_y),
        )
    }
}

/// The meter drawn for some readings in a window of some size, kept until either
/// changes.
#[derive(Default)]
pub struct Look {
    /// The readings and the window size, in pixels, of the image.
    bands: Vec<Vec<Cell>>,
    window: (usize, usize),
    image: Option<Image>,
}

/// The pixels of the meter and where they go in the frame.
struct Image {
    x: usize,
    y: usize,
    width: usize,
    pixels: Vec<Rgb>,
}

impl Look {
    /// Draws `bands` of cells into the top right corner of `frame`, and returns whether
    /// they fit. The meter takes the largest size that keeps it within half the
    /// window's width and a quarter of its height. Where even the smallest is larger,
    /// it may take up to three quarters of the width and half the height, and a window
    /// smaller than that shows no meter.
    pub fn draw(&mut self, bands: &[Vec<Cell>], frame: &mut Frame) -> bool {
        let window = (frame.width(), frame.height());
        if self.bands != bands || self.window != window {
            self.image = place(bands, window);
            (self.bands, self.window) = (bands.to_vec(), window);
        }
        let Some(image) = &self.image else {
            return false;
        };
        let stride = frame.width();
        let pixels = frame.pixels_mut();
        for (i, row) in image.pixels.chunks(image.width).enumerate() {
            let start = (image.y + i) * stride + image.x;
            pixels[start..start + row.len()].copy_from_slice(row);
        }
        true
    }
}

/// The meter for `bands` in a window of `width` by `height` pixels, if it fits.
fn place(bands: &[Vec<Cell>], (width, height): (usize, usize)) -> Option<Image> {
    if bands.is_empty() {
        return None;
    }
    // The meter's size at each size of digits, with its margin from the window's edges.
    let outside = |size: &Size| {
        let (_, w, h) = size.layout(bands);
        (w + 2 * size.thick, h + 2 * size.thick)
    };
    let modest = |(w, h)| 2 * w <= width && 4 * h <= height;
    let size = SIZES
        .iter()
        .rev()
        .find(|&s| modest(outside(s)))
        .or_else(|| {
            let (w, h) = outside(&SIZES[0]);
            (4 * w <= 3 * width && 2 * h <= height).then_some(&SIZES[0])
        })?;
    let (_, w, _) = size.layout(bands);
    Some(Image {
        x: width - w - 2 * size.thick,
        y: 2 * size.thick,
        width: w,
        pixels: paint(bands, size),
    })
}

/// The pixels of the meter for `bands` at `size`.
fn paint(bands: &[Vec<Cell>], size: &Size) -> Vec<Rgb> {
    let (places, w, h) = size.layout(bands);
    let mut lit = vec![0.0; w * h];
    let mut ghost = vec![0.0; w * h];
    let mut legend = vec![0.0; w * h];
    let shapes = shapes(size);
    for (band, row) in bands.iter().zip(&places) {
        for (cell, &(x, y)) in band.iter().zip(row) {
            let cell_width = size.cell(cell).0;
            let digits_x = x + cell_width - size.digits_width(cell.slots());
            segments(cell, size, &shapes, (digits_x, y), w, &mut lit, &mut ghost);
            let legend_x = x + cell_width - size.legend_width(cell.legend);
            let legend_y = y + size.digit().1 + size.under();
            letters(
                cell.legend,
                size.legend,
                (legend_x, legend_y),
                w,
                &mut legend,
            );
        }
    }
    let light: Vec<f32> = lit.iter().zip(&legend).map(|(l, g)| l + 0.4 * g).collect();
    let glow = blur(&light, w, h, 0.9 * size.thick as f32 + 0.4);
    let mut pixels = Vec::with_capacity(w * h);
    for y in 0..h {
        let down = y as f32 / (h - 1).max(1) as f32;
        for x in 0..w {
            let i = y * w + x;
            let rim = x == 0 || y == 0 || x == w - 1 || y == h - 1;
            let color: [f32; 3] = std::array::from_fn(|c| {
                if rim {
                    return RIM[c];
                }
                let face = FACE[0][c] + (FACE[1][c] - FACE[0][c]) * down;
                let under = face + GHOST[c] * ghost[i] + GLOW[c] * glow[i];
                let top = (LIT[c] * lit[i]).max(LEGEND[c] * legend[i]);
                under * (1.0 - lit[i].max(legend[i])) + top
            });
            pixels.push(color.map(srgb));
        }
    }
    pixels
}

/// Each segment's place in a digit at `size`, as a line through the middle of it from
/// one corner to the next, in pixels.
fn segment_lines(size: &Size) -> [((f32, f32), (f32, f32)); 8] {
    let (w, h) = size.digit();
    let half = size.thick as f32 / 2.0;
    let (left, right) = (half, w as f32 - half);
    let (top, bottom) = (half, h as f32 - half);
    let middle = h as f32 / 2.0;
    let point = (w as f32 + 3.0 * half, bottom);
    [
        ((left, top), (right, top)),
        ((right, top), (right, middle)),
        ((right, middle), (right, bottom)),
        ((left, bottom), (right, bottom)),
        ((left, middle), (left, bottom)),
        ((left, top), (left, middle)),
        ((left, middle), (right, middle)),
        (point, point),
    ]
}

/// The segments `a` to `g` and the point each character lights, one bit each.
fn lights(c: char) -> u8 {
    match c {
        '0' => 0x3f,
        '1' => 0x06,
        '2' => 0x5b,
        '3' => 0x4f,
        '4' => 0x66,
        '5' => 0x6d,
        '6' => 0x7d,
        '7' => 0x07,
        '8' => 0x7f,
        '9' => 0x6f,
        '-' => 0x40,
        _ => 0,
    }
}

/// How far into a segment the point `p` lies, from its line `a` to `b` at `half` its
/// thickness: positive inside. Thick segments taper to a point and keep a gap from the
/// next. Segments one pixel thick run on through the corners instead, as in small
/// segment fonts: with a gap there, a 1 falls apart into two dots.
fn inside(p: (f32, f32), (a, b): ((f32, f32), (f32, f32)), half: f32) -> f32 {
    if a == b {
        return half - (p.0 - a.0).abs().max((p.1 - a.1).abs());
    }
    let length = ((b.0 - a.0).powi(2) + (b.1 - a.1).powi(2)).sqrt();
    let (ux, uy) = ((b.0 - a.0) / length, (b.1 - a.1) / length);
    let (dx, dy) = (p.0 - a.0, p.1 - a.1);
    let along = dx * ux + dy * uy;
    let across = (dx * uy - dy * ux).abs();
    let end = along.min(length - along);
    if half < 1.0 {
        return (half - across).min(end + half);
    }
    half.min(end - 0.35 * half) - across
}

/// Each digit is sampled at this many points across and down each pixel.
const SUB: usize = 4;

/// The shape of a digit at `size`, with its point: for each pixel of the digit and the
/// point's column, row by row, and for each point it is sampled at, the segments that
/// cover that point, one bit each as in `lights`.
fn shapes(size: &Size) -> Vec<[u8; SUB * SUB]> {
    let lines = segment_lines(size);
    let half = size.thick as f32 / 2.0;
    let (w, h) = size.digit();
    let width = w + 2 * size.thick;
    (0..width * h)
        .map(|i| {
            std::array::from_fn(|s| {
                let at = |pixel: usize, sub: usize| pixel as f32 + (sub as f32 + 0.5) / SUB as f32;
                let p = (at(i % width, s % SUB), at(i / width, s / SUB));
                (0..lines.len())
                    .filter(|&k| inside(p, lines[k], half) > 0.0)
                    .fold(0, |bits, k| bits | 1 << k)
            })
        })
        .collect()
}

/// Lights the segments of `cell`'s digits, right-aligned in its slots from `origin`, in
/// the coverage of lit and of unlit segments. Where segments meet, a lit one wins.
fn segments(
    cell: &Cell,
    size: &Size,
    shapes: &[[u8; SUB * SUB]],
    origin: (usize, usize),
    stride: usize,
    lit: &mut [f32],
    ghost: &mut [f32],
) {
    let slots = cell.slots();
    let mut shown = vec![0u8; slots];
    let glyphs: Vec<char> = cell.digits.chars().collect();
    let mut slot = slots;
    for (i, &c) in glyphs.iter().enumerate().rev() {
        if c == '.' {
            continue;
        }
        slot -= 1;
        let point = glyphs.get(i + 1) == Some(&'.');
        shown[slot] = lights(c) | if point { 0x80 } else { 0 };
    }
    let width = size.digit().0 + 2 * size.thick;
    let share = 1.0 / (SUB * SUB) as f32;
    for (slot, &on) in shown.iter().enumerate() {
        // The point of the last digit has no gap to sit in.
        let there = if slot + 1 < slots { 0xff } else { 0x7f };
        let x0 = origin.0 + slot * size.pitch();
        for (i, samples) in shapes.iter().enumerate() {
            let at = (origin.1 + i / width) * stride + x0 + i % width;
            for &bits in samples {
                let bits = bits & there;
                if bits & on != 0 {
                    lit[at] += share;
                } else if bits != 0 {
                    ghost[at] += share;
                }
            }
        }
    }
}

/// Writes `text` in the legend font, each font pixel `scale` pixels square, from
/// `origin`, into `cover`.
fn letters(text: &str, scale: usize, origin: (usize, usize), stride: usize, cover: &mut [f32]) {
    let mut x = origin.0;
    for c in text.chars() {
        let (width, rows) = glyph(c);
        for (row, bits) in rows.iter().enumerate() {
            for column in 0..width {
                if bits >> (width - 1 - column) & 1 == 1 {
                    for dy in 0..scale {
                        for dx in 0..scale {
                            let at = (origin.1 + row * scale + dy) * stride;
                            cover[at + x + column * scale + dx] = 1.0;
                        }
                    }
                }
            }
        }
        x += (width + 1) * scale;
    }
}

/// A character of the legend font: its width, and its five rows, one bit per pixel
/// from the left.
fn glyph(c: char) -> (usize, [u8; 5]) {
    match c {
        'C' => (3, [0b011, 0b100, 0b100, 0b100, 0b011]),
        'F' => (3, [0b111, 0b100, 0b110, 0b100, 0b100]),
        'G' => (3, [0b011, 0b100, 0b101, 0b101, 0b011]),
        'M' => (5, [0b10001, 0b11011, 0b10101, 0b10001, 0b10001]),
        'P' => (3, [0b110, 0b101, 0b110, 0b100, 0b100]),
        'S' => (3, [0b011, 0b100, 0b010, 0b001, 0b110]),
        'T' => (3, [0b111, 0b010, 0b010, 0b010, 0b010]),
        'U' => (3, [0b101, 0b101, 0b101, 0b101, 0b111]),
        'W' => (5, [0b10001, 0b10001, 0b10101, 0b11011, 0b10001]),
        'Y' => (3, [0b101, 0b101, 0b010, 0b010, 0b010]),
        '+' => (3, [0b000, 0b010, 0b111, 0b010, 0b000]),
        _ => (1, [0; 5]),
    }
}

/// `values`, a `width` by `height` picture, blurred with a Gaussian of `sigma` pixels.
fn blur(values: &[f32], width: usize, height: usize, sigma: f32) -> Vec<f32> {
    let reach = (2.5 * sigma).ceil() as isize;
    let kernel: Vec<f32> = (-reach..=reach)
        .map(|d| (-(d * d) as f32 / (2.0 * sigma * sigma)).exp())
        .collect();
    let total: f32 = kernel.iter().sum();
    let pass = |from: &[f32], step: (isize, isize)| -> Vec<f32> {
        let mut out = vec![0.0; from.len()];
        for y in 0..height as isize {
            for x in 0..width as isize {
                let mut sum = 0.0;
                for (k, d) in kernel.iter().zip(-reach..=reach) {
                    let (sx, sy) = (x + d * step.0, y + d * step.1);
                    if (0..width as isize).contains(&sx) && (0..height as isize).contains(&sy) {
                        sum += k * from[(sy * width as isize + sx) as usize];
                    }
                }
                out[(y * width as isize + x) as usize] = sum / total;
            }
        }
        out
    };
    pass(&pass(values, (1, 0)), (0, 1))
}

/// Linear light, from 0 to 1, as an sRGB channel.
fn srgb(linear: f32) -> u8 {
    let v = linear.clamp(0.0, 1.0);
    let v = if v <= 0.003_130_8 {
        12.92 * v
    } else {
        1.055 * v.powf(1.0 / 2.4) - 0.055
    };
    (v * 255.0).round() as u8
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cell(digits: &str, legend: &'static str) -> Cell {
        Cell::new(digits.into(), legend)
    }

    fn full() -> Vec<Vec<Cell>> {
        vec![
            vec![
                cell("143", "CPU+GPU W"),
                cell("14", "CPU"),
                cell("12", "GPU"),
            ],
            vec![cell("30", "FPS"), cell("4.2", "MS"), cell("4.3", "TTFP")],
        ]
    }

    fn power() -> Vec<Vec<Cell>> {
        vec![vec![cell("143", "CPU+GPU W")]]
    }

    /// The meter drawn over a grey window of `columns` by `rows`: the box of pixels it
    /// changed, as left, top, right and bottom, or `None` if it does not show.
    fn drawn(bands: &[Vec<Cell>], columns: usize, rows: usize) -> Option<[usize; 4]> {
        let grey = [77; 3];
        let mut frame = Frame::new(columns, 2 * rows);
        frame.pixels_mut().fill(grey);
        let shown = Look::default().draw(bands, &mut frame);
        let changed: Vec<(usize, usize)> = (0..frame.pixels().len())
            .filter(|&i| frame.pixels()[i] != grey)
            .map(|i| (i % columns, i / columns))
            .collect();
        if !shown {
            assert!(
                changed.is_empty(),
                "a hidden meter drew in {columns}x{rows}"
            );
            return None;
        }
        let xs = changed.iter().map(|p| p.0);
        let ys = changed.iter().map(|p| p.1);
        Some([
            xs.clone().min()?,
            ys.clone().min()?,
            xs.max()? + 1,
            ys.max()? + 1,
        ])
    }

    /// Wherever the meter shows, it sits in the top right corner and leaves the fire a
    /// quarter of the width and half the height. Where it cannot, it does not show.
    #[test]
    fn the_meter_fits_the_window_or_hides() {
        for bands in [power(), full()] {
            let mut shown = 0;
            for columns in (0..300).step_by(7) {
                for rows in (0..90).step_by(3) {
                    let Some([left, top, right, bottom]) = drawn(&bands, columns, rows) else {
                        continue;
                    };
                    shown += 1;
                    let (width, height) = (columns, 2 * rows);
                    assert!(right <= width && bottom <= height, "{columns}x{rows}");
                    assert!(
                        width - right <= 6 && top <= 6,
                        "in the corner, {columns}x{rows}"
                    );
                    assert!(4 * (right - left) <= 3 * width, "{columns}x{rows}");
                    assert!(2 * (bottom - top) <= height, "{columns}x{rows}");
                }
            }
            assert!(shown > 0);
            assert!(drawn(&bands, 20, 6).is_none(), "a tiny window shows none");
        }
    }

    #[test]
    fn common_windows_show_the_meter() {
        for (columns, rows) in [(80, 24), (120, 30), (120, 40), (200, 60), (430, 90)] {
            let power = drawn(&power(), columns, rows);
            assert!(power.is_some(), "power in {columns}x{rows}");
        }
        for (columns, rows) in [(120, 40), (200, 60), (430, 90)] {
            let full = drawn(&full(), columns, rows);
            assert!(full.is_some(), "full in {columns}x{rows}");
        }
    }

    #[test]
    fn a_larger_window_gets_larger_digits() {
        let size = |columns, rows| {
            let [left, top, right, bottom] = drawn(&power(), columns, rows).unwrap();
            (right - left, bottom - top)
        };
        let (small, large) = (size(120, 30), size(300, 80));
        assert!(
            large.0 > small.0 && large.1 > small.1,
            "{small:?} {large:?}"
        );
    }

    /// The same readings in the same window give the same meter, and new readings a
    /// new one.
    #[test]
    fn new_readings_draw_a_new_meter() {
        let mut look = Look::default();
        let mut first = Frame::new(200, 120);
        look.draw(&full(), &mut first);
        let mut again = Frame::new(200, 120);
        look.draw(&full(), &mut again);
        assert_eq!(first, again);
        let mut other = full();
        other[0][0] = cell("150", "CPU+GPU W");
        let mut changed = Frame::new(200, 120);
        look.draw(&other, &mut changed);
        assert_ne!(first, changed);
    }
}
