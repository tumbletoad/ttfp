//! Frames to terminal bytes: cells in the frame's glyphs and text, only the cells that
//! changed by more than is allowed.

use super::fit::{self, Split};
use crate::frame::{Frame, Glyphs, Rgb};
use crate::profile::{Stage, span};

const BEGIN_SYNC: &[u8] = b"[?2026h";
const END_SYNC: &[u8] = b"[?2026l";

/// How far, in sRGB code values, any channel of a cell of the picture the terminal shows
/// may be from the frame before the cell is sent again, and more where `leeway` gives more.
/// Cells under text are exact. One step is what the renderer's dither already moves a pixel
/// by. The fire light moves much of the hearth by one step from one frame to the next, and
/// those cells need not go out.
pub(super) const TOLERANCE: u8 = 1;

/// How far each channel of `color` may be off so that it can share the color of a similar
/// one, in sRGB code values. A step changes a bright color less than a dark one, and in blue
/// the least, so bright colors get more. The darkest colors share none, or a run of one
/// color would replace the dither. From frame to frame `TOLERANCE` still holds for them.
fn leeway(color: Rgb) -> Rgb {
    match color[0].max(color[1]).max(color[2]) {
        0..24 => [0; 3],
        24..64 => [1; 3],
        _ => [2, 2, 4],
    }
}

/// Lines of text over the picture, from cell `column`, `row` rightwards and down, one
/// character per cell, each in its own color. Behind the text the picture keeps `shade`
/// of its light, channel by channel. What falls outside the window is cut off. At
/// `alpha` 1 the text is fully there, at 0 it is gone, and in between it blends into the
/// picture under it.
///
/// Every character must take one cell, so no control and no wide characters.
pub struct Text {
    pub column: usize,
    pub row: usize,
    pub lines: Vec<Vec<(char, Rgb)>>,
    pub shade: [f32; 3],
    pub alpha: f32,
}

/// One character cell as the terminal shows it, and for a cell of the picture the split
/// of its pixels. The glyph is the very character the terminal has: a cell of the picture
/// that went out as a space is a space.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Cell {
    glyph: char,
    fg: Rgb,
    bg: Rgb,
    split: Option<Split>,
}

impl Cell {
    fn pixels(top: Rgb, bottom: Rgb) -> Cell {
        Cell::split(Split::Half, top, bottom)
    }

    fn split(split: Split, fg: Rgb, bg: Rgb) -> Cell {
        Cell {
            glyph: fit::glyph(split),
            fg,
            bg,
            split: Some(split),
        }
    }

    /// A character of text.
    fn glyph(glyph: char, fg: Rgb, bg: Rgb) -> Cell {
        let fg = if glyph == ' ' { bg } else { fg };
        Cell {
            glyph,
            fg,
            bg,
            split: None,
        }
    }

    /// Whether a terminal that shows `self` need not be sent `want`: the very same text, or
    /// a cell of the picture in similar colors, which a space shows whatever its split.
    fn shows(&self, want: &Cell) -> bool {
        let near = |shown: Rgb, want: Rgb| {
            let leeway = leeway(want);
            (0..3).all(|c| shown[c].abs_diff(want[c]) <= leeway[c].max(TOLERANCE))
        };
        match want.split {
            Some(_) => {
                (self.glyph == want.glyph || self.glyph == ' ')
                    && near(self.fg, want.fg)
                    && near(self.bg, want.bg)
            }
            None => (self.glyph, self.fg, self.bg) == (want.glyph, want.fg, want.bg),
        }
    }
}

/// The colors that can stand in for one color: those between two, channel by channel.
#[derive(Clone, Copy)]
struct Shades {
    least: Rgb,
    most: Rgb,
}

impl Shades {
    /// Those no more than `by` from `color`.
    fn around(color: Rgb, by: Rgb) -> Shades {
        Shades {
            least: std::array::from_fn(|c| color[c].saturating_sub(by[c])),
            most: std::array::from_fn(|c| color[c].saturating_add(by[c])),
        }
    }

    /// Those that can stand in for both, if any can.
    fn and(self, other: Shades) -> Option<Shades> {
        let both = Shades {
            least: std::array::from_fn(|c| self.least[c].max(other.least[c])),
            most: std::array::from_fn(|c| self.most[c].min(other.most[c])),
        };
        (0..3)
            .all(|c| both.least[c] <= both.most[c])
            .then_some(both)
    }

    /// The one nearest to `color`.
    fn nearest(self, color: Rgb) -> Rgb {
        std::array::from_fn(|c| color[c].clamp(self.least[c], self.most[c]))
    }
}

/// A cell to send: where it is, and the colors that can stand in for each of its two parts.
/// A cell of the picture that one color can stand in for goes out as a space, with no
/// foreground. A character of text goes out as itself even in the color of its background.
struct Due {
    at: usize,
    fg: Option<Shades>,
    bg: Shades,
}

impl Due {
    fn new(at: usize, cell: &Cell) -> Due {
        let picture = cell.split.is_some();
        let shades = |color| Shades::around(color, if picture { leeway(color) } else { [0; 3] });
        let (fg, bg) = (shades(cell.fg), shades(cell.bg));
        let both = fg.and(bg).filter(|_| picture || cell.glyph == ' ');
        Due {
            at,
            fg: both.is_none().then_some(fg),
            bg: both.unwrap_or(bg),
        }
    }
}

/// Turns frames into terminal bytes. It remembers what the screen shows, so it sends only
/// the cells that changed by more than is allowed. The comparison is always with what the
/// screen shows, so small changes cannot add up past that.
pub struct Encoder {
    /// Columns and rows of `shown`, and the glyphs it is drawn with.
    size: (usize, usize),
    glyphs: Glyphs,
    shown: Vec<Cell>,
    next: Vec<Cell>,
    /// The cells of `next` to send, in order.
    due: Vec<Due>,
    pen: Pen,
}

/// The terminal's cursor and colors, so that no move or color is sent twice.
struct Pen {
    /// Column and row of the cursor. `None` after a write to the last column, because
    /// terminals disagree on where the cursor is then.
    cursor: Option<(usize, usize)>,
    fg: Option<Rgb>,
    bg: Option<Rgb>,
}

impl Default for Encoder {
    fn default() -> Self {
        Self::new()
    }
}

impl Encoder {
    pub fn new() -> Self {
        Self {
            size: (0, 0),
            glyphs: Glyphs::Half,
            shown: Vec::new(),
            next: Vec::new(),
            due: Vec::new(),
            pen: Pen {
                cursor: None,
                fg: None,
                bg: None,
            },
        }
    }

    /// Appends the bytes that turn the screen from the previous frame into `frame` with
    /// `text` over it, wrapped in one synchronized update. Each cell shows its pixels in
    /// the frame's glyphs. A frame of a new size or in other glyphs redraws every cell,
    /// because the terminal may have moved or dropped what it showed. Appends nothing if
    /// no cell changed that much. The bytes must reach the terminal, because the next frame
    /// is encoded against what they show.
    pub fn encode(&mut self, frame: &Frame, text: Option<&Text>, out: &mut Vec<u8>) {
        let (size, glyphs) = (frame.cells(), frame.glyphs());
        let full = (size, glyphs) != (self.size, self.glyphs);
        let timer = span(Stage::Fit);
        self.fit(frame, full);
        drop(timer);
        if let Some(text) = text {
            let timer = span(Stage::Text);
            text.draw(&mut self.next, frame);
            drop(timer);
        }
        let _t = span(Stage::Diff);

        if full {
            self.pen.cursor = None;
        }
        let start = out.len();
        out.extend_from_slice(BEGIN_SYNC);
        let body = out.len();
        self.due.clear();
        for (i, cell) in self.next.iter_mut().enumerate() {
            if !full && self.shown[i].shows(cell) {
                *cell = self.shown[i];
            } else {
                self.due.push(Due::new(i, cell));
            }
        }
        for k in 0..self.due.len() {
            let i = self.due[k].at;
            self.pen.move_to(out, i % size.0, i / size.0);
            self.pen.put(out, &mut self.next[i], &self.due[k..], size.0);
        }
        std::mem::swap(&mut self.shown, &mut self.next);
        (self.size, self.glyphs) = (size, glyphs);
        if out.len() == body {
            out.truncate(start);
        } else {
            out.extend_from_slice(END_SYNC);
        }
    }

    /// Fits each cell of `frame` into `next`. A cell keeps the split it shows while
    /// that split is about as good, unless every cell is drawn anew.
    fn fit(&mut self, frame: &Frame, full: bool) {
        let ((columns, rows), glyphs) = (frame.cells(), frame.glyphs());
        self.next.clear();
        if glyphs == Glyphs::Half {
            for row in 0..rows {
                let pairs = frame.row(2 * row).iter().zip(frame.row(2 * row + 1));
                self.next
                    .extend(pairs.map(|(&top, &bottom)| Cell::pixels(top, bottom)));
            }
            return;
        }
        let (x, y) = glyphs.cell();
        let mut pixels = [[0; 3]; fit::MOST];
        for row in 0..rows {
            for column in 0..columns {
                for dy in 0..y {
                    let line = &frame.row(row * y + dy)[column * x..(column + 1) * x];
                    pixels[dy * x..(dy + 1) * x].copy_from_slice(line);
                }
                let shown = match full {
                    true => None,
                    false => self.shown[row * columns + column].split,
                };
                let (split, fg, bg) = fit::fit(glyphs, &pixels[..x * y], shown);
                self.next.push(Cell::split(split, fg, bg));
            }
        }
    }
}

impl Text {
    /// Draws the text over `cells`, the cells of `frame`.
    fn draw(&self, cells: &mut [Cell], frame: &Frame) {
        if self.alpha <= 0.0 {
            return;
        }
        let (columns, rows) = frame.cells();
        let (w, h) = frame.glyphs().cell();
        let alpha = self.alpha.min(1.0);
        for (y, line) in (self.row..rows).zip(&self.lines) {
            for (x, &(glyph, ink)) in (self.column..columns).zip(line) {
                // The mean of the pixels, not of the cell's two colors, which depend on
                // the split the cell showed before.
                let mut sum = [0u32; 3];
                for row in y * h..(y + 1) * h {
                    for p in &frame.row(row)[x * w..(x + 1) * w] {
                        (0..3).for_each(|c| sum[c] += u32::from(p[c]));
                    }
                }
                let under: Rgb = sum.map(|s| (s as f32 / (w * h) as f32).round() as u8);
                let shade: Rgb = std::array::from_fn(|i| (under[i] as f32 * self.shade[i]) as u8);
                cells[y * columns + x] =
                    Cell::glyph(glyph, mix(under, ink, alpha), mix(under, shade, alpha));
            }
        }
    }
}

/// `a` blended toward `b` by `t`, from 0 to 1.
fn mix(a: Rgb, b: Rgb, t: f32) -> Rgb {
    std::array::from_fn(|i| (a[i] as f32 + (b[i] as f32 - a[i] as f32) * t).round() as u8)
}

impl Pen {
    /// Writes `cell`, the first of those `due`, at the cursor, and gives it the glyph and the
    /// colors that went out.
    fn put(&mut self, out: &mut Vec<u8>, cell: &mut Cell, due: &[Due], columns: usize) {
        cell.bg = reach(self.bg, cell.bg, due.iter().map(|d| d.bg));
        if due[0].fg.is_some() {
            cell.fg = reach(self.fg, cell.fg, due.iter().filter_map(|d| d.fg));
            self.set_colors(out, Some(cell.fg), Some(cell.bg));
            out.extend_from_slice(cell.glyph.encode_utf8(&mut [0; 4]).as_bytes());
        } else {
            (cell.glyph, cell.fg) = (' ', cell.bg);
            self.set_colors(out, None, Some(cell.bg));
            out.push(b' ');
        }
        self.cursor = match self.cursor {
            Some((x, y)) if x + 1 < columns => Some((x + 1, y)),
            _ => None,
        };
    }

    fn set_colors(&mut self, out: &mut Vec<u8>, fg: Option<Rgb>, bg: Option<Rgb>) {
        let fg = fg.filter(|&c| self.fg != Some(c));
        let bg = bg.filter(|&c| self.bg != Some(c));
        if fg.is_none() && bg.is_none() {
            return;
        }
        out.extend_from_slice(b"[");
        if let Some(c) = fg {
            push_color(out, b"38;2;", c);
            self.fg = Some(c);
        }
        if let Some(c) = bg {
            if fg.is_some() {
                out.push(b';');
            }
            push_color(out, b"48;2;", c);
            self.bg = Some(c);
        }
        out.push(b'm');
    }

    /// Moves the cursor with the shortest sequence: relative steps from a known position,
    /// or an absolute position.
    fn move_to(&mut self, out: &mut Vec<u8>, x: usize, y: usize) {
        let absolute = if x == 0 {
            Step::Csi(y + 1, b'H').len()
        } else {
            4 + digits(y + 1) + digits(x + 1)
        };
        match self.cursor {
            Some((cx, cy)) if horizontal(cx, x).len() + vertical(cy, y).len() <= absolute => {
                horizontal(cx, x).write(out);
                vertical(cy, y).write(out);
            }
            _ if x == 0 => Step::Csi(y + 1, b'H').write(out),
            _ => {
                out.extend_from_slice(b"\x1b[");
                push_number(out, y + 1);
                out.push(b';');
                push_number(out, x + 1);
                out.push(b'H');
            }
        }
        self.cursor = Some((x, y));
    }
}

/// The color to send for `color`, where `shades` are those that can stand in for it and for
/// the same part of each cell after it. The color on the `pen` stays if it is one of them.
/// A new one is the nearest to `color` that lasts for the most cells.
fn reach(pen: Option<Rgb>, color: Rgb, mut shades: impl Iterator<Item = Shades>) -> Rgb {
    let Some(mut all) = shades.next() else {
        return color;
    };
    if let Some(pen) = pen.filter(|&pen| all.nearest(pen) == pen) {
        return pen;
    }
    while let Some(both) = shades.next().and_then(|next| all.and(next)) {
        all = both;
    }
    all.nearest(color)
}

/// One cursor movement: nothing, a carriage return, or `ESC [ n cmd`.
#[derive(Clone, Copy)]
enum Step {
    Stay,
    Return,
    Csi(usize, u8),
}

impl Step {
    fn len(self) -> usize {
        match self {
            Step::Stay => 0,
            Step::Return => 1,
            Step::Csi(1, _) => 3,
            Step::Csi(n, _) => 3 + digits(n),
        }
    }

    fn write(self, out: &mut Vec<u8>) {
        match self {
            Step::Stay => {}
            Step::Return => out.push(b'\r'),
            Step::Csi(n, cmd) => {
                out.extend_from_slice(b"\x1b[");
                // 1 is the default parameter of every sequence used here.
                if n != 1 {
                    push_number(out, n);
                }
                out.push(cmd);
            }
        }
    }
}

fn shortest(steps: &[Step]) -> Step {
    steps
        .iter()
        .copied()
        .min_by_key(|s| s.len())
        .unwrap_or(Step::Stay)
}

fn horizontal(from: usize, to: usize) -> Step {
    use std::cmp::Ordering::*;
    let column = Step::Csi(to + 1, b'G');
    match to.cmp(&from) {
        Equal => Step::Stay,
        _ if to == 0 => Step::Return,
        Greater => shortest(&[Step::Csi(to - from, b'C'), column]),
        Less => shortest(&[Step::Csi(from - to, b'D'), column]),
    }
}

fn vertical(from: usize, to: usize) -> Step {
    use std::cmp::Ordering::*;
    let row = Step::Csi(to + 1, b'd');
    match to.cmp(&from) {
        Equal => Step::Stay,
        Greater => shortest(&[Step::Csi(to - from, b'B'), row]),
        Less => shortest(&[Step::Csi(from - to, b'A'), row]),
    }
}

fn push_color(out: &mut Vec<u8>, prefix: &[u8], [r, g, b]: Rgb) {
    out.extend_from_slice(prefix);
    push_number(out, r as usize);
    out.push(b';');
    push_number(out, g as usize);
    out.push(b';');
    push_number(out, b as usize);
}

fn push_number(out: &mut Vec<u8>, n: usize) {
    let mut digits_rev = [0u8; 20];
    let mut len = 0;
    let mut n = n;
    loop {
        digits_rev[len] = b'0' + (n % 10) as u8;
        len += 1;
        n /= 10;
        if n == 0 {
            break;
        }
    }
    out.extend(digits_rev[..len].iter().rev());
}

fn digits(n: usize) -> usize {
    n.checked_ilog10().unwrap_or(0) as usize + 1
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fire::Fire;
    use crate::params::Params;
    use crate::term::fit::tests::split_of;

    /// A terminal that understands exactly the sequences a correct encoder may send. It
    /// panics on anything else, on a redundant color, and on any reliance on where the
    /// cursor is after a write to the last column. It keeps each cell as it was written.
    struct Screen {
        columns: usize,
        cells: Vec<Option<Cell>>,
        cursor: (usize, usize),
        cursor_lost: bool,
        fg: Option<Rgb>,
        bg: Option<Rgb>,
        cells_written: usize,
    }

    impl Screen {
        fn new(columns: usize, rows: usize) -> Self {
            Self {
                columns,
                cells: vec![None; columns * rows],
                cursor: (0, 0),
                cursor_lost: true,
                fg: None,
                bg: None,
                cells_written: 0,
            }
        }

        /// Starts over at a new size, like a terminal after a resize: the old picture is
        /// gone and the cursor is anywhere, but the colors stay.
        fn resize(&mut self, columns: usize, rows: usize) {
            *self = Self {
                fg: self.fg,
                bg: self.bg,
                ..Self::new(columns, rows)
            };
        }

        fn rows(&self) -> usize {
            self.cells.len() / self.columns.max(1)
        }

        fn feed(&mut self, bytes: &[u8]) {
            self.cells_written = 0;
            if bytes.is_empty() {
                return;
            }
            assert!(
                bytes.starts_with(BEGIN_SYNC),
                "frame must open a synchronized update"
            );
            assert!(
                bytes.ends_with(END_SYNC),
                "frame must close the synchronized update"
            );
            let mut rest = &bytes[BEGIN_SYNC.len()..bytes.len() - END_SYNC.len()];
            while !rest.is_empty() {
                if let Some(tail) = rest.strip_prefix(b"\x1b[") {
                    let end = tail.iter().position(|b| b.is_ascii_alphabetic()).unwrap();
                    let params = std::str::from_utf8(&tail[..end]).unwrap();
                    self.csi(params, tail[end]);
                    rest = &tail[end + 1..];
                } else if let Some(tail) = rest.strip_prefix(b"\r") {
                    assert!(
                        !self.cursor_lost,
                        "carriage return from an unknown position"
                    );
                    self.cursor.0 = 0;
                    rest = tail;
                } else if let Some(glyph) = printable(rest) {
                    let bg = self.bg.expect("bg unset");
                    let fg = if glyph == ' ' {
                        bg
                    } else {
                        self.fg.expect("fg unset")
                    };
                    self.print(Cell {
                        glyph,
                        fg,
                        bg,
                        split: None,
                    });
                    rest = &rest[glyph.len_utf8()..];
                } else {
                    panic!("unexpected byte {:#x}", rest[0]);
                }
            }
        }

        fn csi(&mut self, params: &str, cmd: u8) {
            let numbers: Vec<usize> = params
                .split(';')
                .map(|p| if p.is_empty() { 1 } else { p.parse().unwrap() })
                .collect();
            if cmd == b'm' {
                return self.sgr(params);
            }
            let n = numbers[0];
            let (x, y) = &mut self.cursor;
            match cmd {
                b'H' => {
                    *y = n - 1;
                    *x = numbers.get(1).copied().unwrap_or(1) - 1;
                    self.cursor_lost = false;
                }
                _ if self.cursor_lost => panic!(
                    "relative move {params}{} from an unknown position",
                    cmd as char
                ),
                b'C' => *x += n,
                b'D' => *x -= n,
                b'B' => *y += n,
                b'A' => *y -= n,
                b'G' => *x = n - 1,
                b'd' => *y = n - 1,
                _ => panic!("unexpected sequence {params}{}", cmd as char),
            }
            assert!(
                self.cursor.0 < self.columns && self.cursor.1 < self.rows(),
                "cursor off screen"
            );
        }

        fn sgr(&mut self, params: &str) {
            let numbers: Vec<u8> = params.split(';').map(|p| p.parse().unwrap()).collect();
            for color in numbers.chunks(5) {
                let rgb = Some([color[2], color[3], color[4]]);
                assert_eq!(color[1], 2, "only 24-bit colors");
                let slot = match color[0] {
                    38 => &mut self.fg,
                    48 => &mut self.bg,
                    other => panic!("unexpected SGR {other}"),
                };
                assert_ne!(*slot, rgb, "color set twice");
                *slot = rgb;
            }
        }

        fn print(&mut self, cell: Cell) {
            assert!(!self.cursor_lost, "printed at an unknown position");
            let (x, y) = self.cursor;
            self.cells[y * self.columns + x] = Some(cell);
            self.cells_written += 1;
            if x + 1 == self.columns {
                self.cursor_lost = true;
            } else {
                self.cursor.0 += 1;
            }
        }

        fn cell(&self, x: usize, y: usize) -> Cell {
            self.cells[y * self.columns + x].expect("cell never written")
        }

        /// What a cell of the picture shows in `glyphs`: the split of its pixels into a
        /// foreground and a background, and the two colors. A space shows its background
        /// all over.
        fn shows(&self, x: usize, y: usize, glyphs: Glyphs) -> (Split, Rgb, Rgb) {
            let cell = self.cell(x, y);
            if cell.glyph == ' ' {
                return (Split::Half, cell.bg, cell.bg);
            }
            match split_of(glyphs, cell.glyph) {
                Some(split) => (split, cell.fg, cell.bg),
                None => panic!("{:?} at {x},{y} is not a cell of the picture", cell.glyph),
            }
        }

        /// Checks that every cell shows `frame` as well as its two colors can.
        fn assert_shows(&self, frame: &Frame) {
            for y in 0..self.rows() {
                for x in 0..self.columns {
                    assert_cell(frame, x, y, self.shows(x, y, frame.glyphs()));
                }
            }
        }
    }

    /// The printable character at the start of `bytes`, if one is there.
    fn printable(bytes: &[u8]) -> Option<char> {
        let len = bytes
            .iter()
            .skip(1)
            .take_while(|&&b| b & 0xc0 == 0x80)
            .count()
            + 1;
        let glyph = std::str::from_utf8(&bytes[..len]).ok()?.chars().next()?;
        (!glyph.is_control()).then_some(glyph)
    }

    /// The pixels of cell `x`, `y` of `frame`, row by row.
    fn pixels(frame: &Frame, x: usize, y: usize) -> Vec<Rgb> {
        let (w, h) = frame.glyphs().cell();
        (y * h..(y + 1) * h)
            .flat_map(|row| frame.row(row)[x * w..(x + 1) * w].to_vec())
            .collect()
    }

    /// The mean color of the pixels of a cell that `split` shows in its foreground and in
    /// its background, `None` for a part with no pixels. The half block covers the top
    /// half of the cell, so with sextants half of each pixel of the middle row.
    fn parts(glyphs: Glyphs, pixels: &[Rgb], split: Split) -> [Option<[f64; 3]>; 2] {
        let (w, h) = glyphs.cell();
        let lit = |i: usize| match split {
            Split::Half => (h as f64 / 2.0 - (i / w) as f64).clamp(0.0, 1.0),
            Split::Mask(m) => f64::from(m >> i & 1),
        };
        let mean = |weight: &dyn Fn(usize) -> f64| {
            let total: f64 = (0..pixels.len()).map(weight).sum();
            (total > 0.0).then(|| {
                std::array::from_fn(|c| {
                    let sum: f64 = (0..pixels.len())
                        .map(|i| weight(i) * f64::from(pixels[i][c]))
                        .sum();
                    sum / total
                })
            })
        };
        [mean(&lit), mean(&|i| 1.0 - lit(i))]
    }

    /// The squared error of showing `pixels` with `split` in the colors `shown`.
    fn error(glyphs: Glyphs, pixels: &[Rgb], split: Split, shown: [[f64; 3]; 2]) -> f64 {
        let (w, h) = glyphs.cell();
        let lit = |i: usize| match split {
            Split::Half => (h as f64 / 2.0 - (i / w) as f64).clamp(0.0, 1.0),
            Split::Mask(m) => f64::from(m >> i & 1),
        };
        let off =
            |p: Rgb, c: [f64; 3]| -> f64 { (0..3).map(|i| (f64::from(p[i]) - c[i]).powi(2)).sum() };
        (0..pixels.len())
            .map(|i| lit(i) * off(pixels[i], shown[0]) + (1.0 - lit(i)) * off(pixels[i], shown[1]))
            .sum()
    }

    /// The least squared error of `split` over `pixels`, with the mean of each part.
    fn best_error(glyphs: Glyphs, pixels: &[Rgb], split: Split) -> f64 {
        let [fg, bg] = parts(glyphs, pixels, split).map(|p| p.unwrap_or([0.0; 3]));
        error(glyphs, pixels, split, [fg, bg])
    }

    /// The most each channel of a part may show off `mean`, the mean of its pixels, in sRGB
    /// code values: the rounding of the mean, and the steps its brightness allows.
    fn allowed(mean: [f64; 3]) -> [f64; 3] {
        match mean.iter().all(|&c| c < 63.5) {
            true => [1.5; 3],
            false => [2.5, 2.5, 4.5],
        }
    }

    /// Checks that cell `x`, `y` shows `frame` as well as two colors can: each part of a
    /// split of its pixels in the mean of them, within the steps allowed, and
    /// the split no worse than the half block's, within a step in each channel of each
    /// pixel. In a cell of one color any split will do.
    fn assert_cell(frame: &Frame, x: usize, y: usize, (split, fg, bg): (Split, Rgb, Rgb)) {
        let glyphs = frame.glyphs();
        let pixels = pixels(frame, x, y);
        let near = |shown: Rgb, mean: Option<[f64; 3]>| {
            mean.is_none_or(|m| (0..3).all(|c| (f64::from(shown[c]) - m[c]).abs() <= allowed(m)[c]))
        };
        let most = best_error(glyphs, &pixels, Split::Half) + 3.0 * pixels.len() as f64;
        let does = |by: Split| {
            let [top, bottom] = parts(glyphs, &pixels, by);
            near(fg, top) && near(bg, bottom) && best_error(glyphs, &pixels, by) <= most
        };
        let mut masks = (1..(1u16 << pixels.len()) - 1).map(|m| Split::Mask(m as u8));
        assert!(
            does(split) || fg == bg && masks.any(does),
            "cell {x},{y} shows {fg:?} and {bg:?} as {split:?} for {pixels:?} in {glyphs:?}"
        );
    }

    /// A small deterministic generator, so a failure repeats.
    struct Lcg(u64);

    impl Lcg {
        fn next(&mut self) -> usize {
            self.0 = self
                .0
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (self.0 >> 33) as usize
        }

        /// A color from a short palette, so that runs, repeats and one-color cells occur.
        fn color(&mut self) -> Rgb {
            const PALETTE: [Rgb; 4] = [[0, 0, 0], [255, 140, 0], [200, 30, 10], [255, 250, 200]];
            PALETTE[self.next() % PALETTE.len()]
        }
    }

    fn random_frame(rng: &mut Lcg, columns: usize, rows: usize, glyphs: Glyphs) -> Frame {
        let mut frame = Frame::new(0, 0);
        frame.resize(columns, rows, glyphs);
        for pixel in frame.pixels_mut() {
            *pixel = rng.color();
        }
        frame
    }

    /// Paints every pixel of cell `x`, `y` of `frame` in `color`.
    fn paint(frame: &mut Frame, x: usize, y: usize, color: Rgb) {
        let (w, h) = frame.glyphs().cell();
        let width = frame.width();
        for row in y * h..(y + 1) * h {
            frame.pixels_mut()[row * width + x * w..][..w].fill(color);
        }
    }

    fn encode(encoder: &mut Encoder, frame: &Frame) -> Vec<u8> {
        encode_with(encoder, frame, None)
    }

    fn encode_with(encoder: &mut Encoder, frame: &Frame, text: Option<&Text>) -> Vec<u8> {
        let mut out = Vec::new();
        encoder.encode(frame, text, &mut out);
        out
    }

    #[test]
    fn bytes_reproduce_every_frame() {
        for glyphs in Glyphs::ALL {
            let mut rng = Lcg(7);
            let (columns, rows) = (23, 9);
            let mut frame = random_frame(&mut rng, columns, rows, glyphs);
            let mut encoder = Encoder::new();
            let mut screen = Screen::new(columns, rows);
            screen.feed(&encode(&mut encoder, &frame));
            screen.assert_shows(&frame);

            for _ in 0..200 {
                let changes = rng.next() % 40;
                for _ in 0..changes {
                    let i = rng.next() % frame.pixels().len();
                    frame.pixels_mut()[i] = rng.color();
                }
                screen.feed(&encode(&mut encoder, &frame));
                screen.assert_shows(&frame);
            }
        }
    }

    /// A cell whose halves differ in hue, with brightness that runs across both, is
    /// shown best by the half block, which no threshold of brightness finds.
    #[test]
    fn a_cell_is_never_worse_than_its_half_block() {
        const TOP: [Rgb; 2] = [[255, 0, 0], [255, 255, 0]];
        const BOTTOM: [Rgb; 2] = [[0, 0, 255], [0, 255, 255]];
        let (w, h) = Glyphs::Sextant.cell();
        let mut frame = Frame::new(0, 0);
        frame.resize(1, 1, Glyphs::Sextant);
        for (i, pixel) in frame.pixels_mut().iter_mut().enumerate() {
            let side = if 2 * (i / w) < h { TOP } else { BOTTOM };
            *pixel = side[i % 2];
        }
        let mut screen = Screen::new(1, 1);
        screen.feed(&encode(&mut Encoder::new(), &frame));
        screen.assert_shows(&frame);
    }

    #[test]
    fn unchanged_frame_sends_nothing() {
        for glyphs in Glyphs::ALL {
            let frame = random_frame(&mut Lcg(1), 30, 10, glyphs);
            let mut encoder = Encoder::new();
            assert!(!encode(&mut encoder, &frame).is_empty());
            assert!(encode(&mut encoder, &frame).is_empty(), "{glyphs:?}");
        }
    }

    #[test]
    fn only_changed_cells_are_sent() {
        for glyphs in Glyphs::ALL {
            let mut frame = random_frame(&mut Lcg(2), 30, 10, glyphs);
            let mut encoder = Encoder::new();
            let mut screen = Screen::new(30, 10);
            screen.feed(&encode(&mut encoder, &frame));

            paint(&mut frame, 0, 0, [1, 2, 3]);
            paint(&mut frame, 29, 7, [4, 5, 6]);
            screen.feed(&encode(&mut encoder, &frame));
            assert_eq!(screen.cells_written, 2, "{glyphs:?}");
            screen.assert_shows(&frame);
        }
    }

    /// `frame` with every channel of pixel `i` moved by `step(i)`, one step up or down.
    /// A channel at the end of its range moves the other way.
    fn nudged(frame: &Frame, mut step: impl FnMut(usize) -> i16) -> Frame {
        let mut nudged = frame.clone();
        for (i, pixel) in nudged.pixels_mut().iter_mut().enumerate() {
            for c in pixel.iter_mut() {
                let step = step(i);
                let moved = *c as i16 + step;
                *c = if (0..=255).contains(&moved) {
                    moved
                } else {
                    *c as i16 - step
                } as u8;
            }
        }
        nudged
    }

    #[test]
    fn a_change_of_one_step_is_not_sent() {
        for glyphs in Glyphs::ALL {
            let frame = random_frame(&mut Lcg(9), 30, 10, glyphs);
            let mut encoder = Encoder::new();
            encode(&mut encoder, &frame);
            let mut rng = Lcg(10);
            let moved = nudged(&frame, |_| if rng.next() % 2 == 0 { 1 } else { -1 });
            assert!(encode(&mut encoder, &moved).is_empty(), "{glyphs:?}");
        }
    }

    /// A color goes out again, exact, once it is further off than its brightness allows.
    #[test]
    fn a_change_past_the_steps_allowed_sends_the_exact_color() {
        for (from, near, far) in [
            ([12, 6, 2], [13, 7, 3], [12, 8, 2]),
            ([50, 20, 8], [51, 21, 9], [50, 20, 10]),
            ([100, 60, 20], [102, 62, 24], [100, 63, 20]),
            ([240, 180, 90], [238, 178, 86], [240, 180, 95]),
        ] {
            for glyphs in Glyphs::ALL {
                let (columns, rows) = (6, 3);
                let mut frame = random_frame(&mut Lcg(14), columns, rows, glyphs);
                paint(&mut frame, 2, 1, from);
                let mut encoder = Encoder::new();
                let mut screen = Screen::new(columns, rows);
                screen.feed(&encode(&mut encoder, &frame));
                paint(&mut frame, 2, 1, near);
                assert!(encode(&mut encoder, &frame).is_empty(), "{near:?}");
                paint(&mut frame, 2, 1, far);
                screen.feed(&encode(&mut encoder, &frame));
                assert_eq!(screen.cells_written, 1, "{far:?} in {glyphs:?}");
                assert_eq!(screen.shows(2, 1, glyphs).2, far, "{glyphs:?}");
            }
        }
    }

    /// In bright light cells nearly alike share a color, and so do the two parts of one. In
    /// the dark, where the dither matters, each keeps its own.
    #[test]
    fn bright_neighbors_share_colors_and_dark_ones_keep_their_own() {
        let columns = 40;
        for (light, shared) in [(200, true), (10, false)] {
            // A step brighter every fourth column, and redder by a step below.
            let color = |x: usize, y: usize| [light + (x / 4 + y) as u8, light / 2, light / 4];
            let mut frame = Frame::new(0, 0);
            frame.resize(columns, 1, Glyphs::Half);
            for (i, pixel) in frame.pixels_mut().iter_mut().enumerate() {
                *pixel = color(i % columns, i / columns);
            }
            let bytes = encode(&mut Encoder::new(), &frame);
            let mut screen = Screen::new(columns, 1);
            screen.feed(&bytes);
            screen.assert_shows(&frame);
            if shared {
                let colors = bytes.windows(3).filter(|w| w == b"8;2").count();
                assert!(colors <= 3, "{colors} colors for ten steps of light");
            } else {
                for x in 0..columns {
                    let (_, top, bottom) = screen.shows(x, 0, Glyphs::Half);
                    assert_eq!([top, bottom], [color(x, 0), color(x, 1)], "column {x}");
                }
            }
        }
    }

    /// A real fire comes back cell by cell from its bytes, and the encoder knows what the
    /// terminal shows: as the fire roars up and dies down, in windows of any shape, and
    /// from one window to the next.
    #[test]
    fn the_fire_comes_back_from_its_bytes() {
        for glyphs in Glyphs::ALL {
            let mut fire = Fire::new(3);
            let mut encoder = Encoder::new();
            let mut frame = Frame::new(0, 0);
            let mut screen = Screen::new(0, 0);
            for (columns, rows) in [(100, 30), (7, 40), (180, 4), (1, 1), (60, 20)] {
                frame.resize(columns, rows, glyphs);
                fire.lay_out(&frame);
                screen.resize(columns, rows);
                for n in 0..60 {
                    let intensity = if n < 30 { 1.0 } else { 0.1 };
                    let params = Params {
                        intensity,
                        ..Params::default()
                    };
                    fire.steps(2, &params);
                    fire.render(&mut frame);
                    screen.feed(&encode(&mut encoder, &frame));
                    screen.assert_shows(&frame);
                    for (i, cell) in encoder.shown.iter().enumerate() {
                        let known = Cell {
                            split: None,
                            ..*cell
                        };
                        let on_screen = screen.cell(i % columns, i / columns);
                        assert_eq!(known, on_screen, "cell {i} at frame {n}");
                    }
                }
            }
        }
    }

    /// Light that creeps a step per frame, or flickers by one, never leaves the screen
    /// behind: a cell is sent once its steps add up to more than is allowed.
    #[test]
    fn small_changes_add_up() {
        for glyphs in Glyphs::ALL {
            let (columns, rows) = (17, 6);
            let mut frame = random_frame(&mut Lcg(11), columns, rows, glyphs);
            let width = frame.width();
            let mut encoder = Encoder::new();
            let mut screen = Screen::new(columns, rows);
            screen.feed(&encode(&mut encoder, &frame));
            let mut rng = Lcg(12);
            for n in 0..120 {
                // The left half brightens steadily, the right half flickers.
                frame = nudged(&frame, |i| match (i % width < width / 2, n % 2) {
                    (true, _) => 1,
                    (false, 0) => 1,
                    (false, _) => -1,
                });
                if rng.next() % 10 == 0 {
                    let i = rng.next() % frame.pixels().len();
                    frame.pixels_mut()[i] = rng.color();
                }
                screen.feed(&encode(&mut encoder, &frame));
                screen.assert_shows(&frame);
            }
        }
    }

    #[test]
    fn resize_redraws_every_cell() {
        for glyphs in Glyphs::ALL {
            let mut rng = Lcg(3);
            let mut encoder = Encoder::new();
            let mut screen = Screen::new(20, 6);
            let small = random_frame(&mut rng, 20, 6, glyphs);
            screen.feed(&encode(&mut encoder, &small));

            // The larger frame starts with the same pixels, which a diff would skip.
            let mut large = random_frame(&mut rng, 31, 11, glyphs);
            let (from, to) = (small.width(), large.width());
            for y in 0..small.height() {
                large.pixels_mut()[y * to..y * to + from].copy_from_slice(small.row(y));
            }
            screen.resize(31, 11);
            screen.feed(&encode(&mut encoder, &large));
            assert_eq!(screen.cells_written, 31 * 11);
            screen.assert_shows(&large);
        }
    }

    /// A change of glyphs redraws every cell, though the window keeps its size.
    #[test]
    fn new_glyphs_redraw_every_cell() {
        let mut encoder = Encoder::new();
        let mut screen = Screen::new(20, 6);
        for glyphs in [Glyphs::Sextant, Glyphs::Half, Glyphs::Sextant] {
            let mut frame = Frame::new(0, 0);
            frame.resize(20, 6, glyphs);
            screen.feed(&encode(&mut encoder, &frame));
            assert_eq!(screen.cells_written, 20 * 6, "{glyphs:?}");
            screen.assert_shows(&frame);
        }
    }

    #[test]
    fn frame_after_an_empty_window_is_redrawn() {
        let mut rng = Lcg(4);
        let mut encoder = Encoder::new();
        let mut screen = Screen::new(3, 1);
        let frame = random_frame(&mut rng, 3, 1, Glyphs::Sextant);
        screen.feed(&encode(&mut encoder, &frame));

        // A window of no cells drops what the terminal showed.
        assert!(encode(&mut encoder, &Frame::new(0, 0)).is_empty());
        screen.resize(3, 1);
        screen.feed(&encode(&mut encoder, &frame));
        assert_eq!(screen.cells_written, 3);
        screen.assert_shows(&frame);
    }

    #[test]
    fn empty_frame_sends_nothing() {
        let mut encoder = Encoder::new();
        assert!(encode(&mut encoder, &Frame::new(0, 0)).is_empty());
        assert!(encode(&mut encoder, &Frame::new(5, 0)).is_empty());
    }

    fn brightness(c: Rgb) -> u32 {
        c.iter().map(|&v| v as u32).sum()
    }

    /// Text with its lines in turn in cream and in gold.
    fn text(column: usize, row: usize, lines: &[&str], alpha: f32) -> Text {
        const INKS: [Rgb; 2] = [[255, 240, 220], [255, 200, 120]];
        Text {
            column,
            row,
            lines: lines
                .iter()
                .zip(INKS.iter().cycle())
                .map(|(l, &ink)| l.chars().map(|c| (c, ink)).collect())
                .collect(),
            shade: [0.3; 3],
            alpha,
        }
    }

    /// Checks that `screen` shows `frame` with `text` over it: the text's characters in
    /// their colors on a background darker than the picture under them, and the picture
    /// everywhere else.
    fn assert_shows_text(screen: &Screen, frame: &Frame, text: &Text) {
        for y in 0..screen.rows() {
            for x in 0..screen.columns {
                let glyph = (x.checked_sub(text.column), y.checked_sub(text.row));
                let glyph = match glyph {
                    (Some(dx), Some(dy)) => text.lines.get(dy).and_then(|l| l.get(dx)),
                    _ => None,
                };
                let Some(&(glyph, ink)) = glyph else {
                    assert_cell(frame, x, y, screen.shows(x, y, frame.glyphs()));
                    continue;
                };
                let cell = screen.cell(x, y);
                assert_eq!(cell.glyph, glyph, "text at {x},{y}");
                if glyph != ' ' && text.alpha >= 1.0 {
                    assert_eq!(cell.fg, ink, "color at {x},{y}");
                }
                let under = pixels(frame, x, y);
                let mean = under.iter().map(|&p| brightness(p)).sum::<u32>() / under.len() as u32;
                assert!(brightness(cell.bg) <= mean, "shaded at {x},{y}");
                if glyph != ' ' {
                    assert!(
                        brightness(cell.fg) >= brightness(cell.bg) + 300,
                        "readable at {x},{y}"
                    );
                }
            }
        }
    }

    /// A space of text that keeps the light of a flat cell under it changes nothing on
    /// the screen, so nothing goes out.
    #[test]
    fn text_that_changes_nothing_sends_nothing() {
        let mut frame = Frame::new(0, 0);
        frame.resize(4, 2, Glyphs::Sextant);
        frame.pixels_mut().fill([90, 40, 10]);
        let mut spaces = text(1, 0, &["  "], 1.0);
        spaces.shade = [1.0; 3];
        let mut encoder = Encoder::new();
        encode(&mut encoder, &frame);
        assert!(encode_with(&mut encoder, &frame, Some(&spaces)).is_empty());
    }

    /// Under text that stays put, the fire that creeps or flickers by a step a frame
    /// leaves every cell of the text, its spaces included, exactly as a full redraw
    /// shows it: half faded, where the fire shows through the letters, and opaque.
    #[test]
    fn still_text_over_changing_fire_stays_exact() {
        let (columns, rows) = (20, 6);
        for glyphs in Glyphs::ALL {
            for alpha in [0.5, 1.0] {
                let text = text(3, 2, &[" quit  q ", " more sparks  + "], alpha);
                let mut frame = random_frame(&mut Lcg(13), columns, rows, glyphs);
                let mut encoder = Encoder::new();
                let mut screen = Screen::new(columns, rows);
                for n in 0..60 {
                    frame = nudged(&frame, |i| if n < 30 || i % 2 == 0 { 1 } else { -1 });
                    screen.feed(&encode_with(&mut encoder, &frame, Some(&text)));
                    let mut redrawn = Screen::new(columns, rows);
                    redrawn.feed(&encode_with(&mut Encoder::new(), &frame, Some(&text)));
                    for (dy, line) in text.lines.iter().enumerate() {
                        for dx in 0..line.len() {
                            let (x, y) = (text.column + dx, text.row + dy);
                            let (shown, want) = (screen.cell(x, y), redrawn.cell(x, y));
                            assert_eq!(
                                shown, want,
                                "{glyphs:?}, alpha {alpha}, frame {n}, cell {x},{y}"
                            );
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn bytes_reproduce_text_over_the_picture() {
        for glyphs in Glyphs::ALL {
            let mut rng = Lcg(5);
            let (columns, rows) = (23, 9);
            let mut encoder = Encoder::new();
            let mut screen = Screen::new(columns, rows);
            let mut frame = random_frame(&mut rng, columns, rows, glyphs);
            for _ in 0..200 {
                for _ in 0..rng.next() % 40 {
                    let i = rng.next() % frame.pixels().len();
                    frame.pixels_mut()[i] = rng.color();
                }
                // Positions run past the right and bottom edges, which cut the text off.
                let text = text(
                    rng.next() % (columns + 3),
                    rng.next() % (rows + 2),
                    &[" ↑ ↓  intensity ", "", " ██████···· 0.6 ", " q "],
                    1.0,
                );
                screen.feed(&encode_with(&mut encoder, &frame, Some(&text)));
                assert_shows_text(&screen, &frame, &text);
            }
        }
    }

    #[test]
    fn faded_text_gives_the_picture_back() {
        for glyphs in Glyphs::ALL {
            let frame = random_frame(&mut Lcg(6), 20, 6, glyphs);
            let mut encoder = Encoder::new();
            let mut screen = Screen::new(20, 6);
            let mut contrast = u32::MAX;
            for alpha in [1.0, 0.75, 0.5, 0.25, 0.05] {
                let text = text(2, 1, &["put the fire out"], alpha);
                screen.feed(&encode_with(&mut encoder, &frame, Some(&text)));
                let cell = screen.cell(2, 1);
                assert_eq!(cell.glyph, 'p');
                let now = brightness(cell.fg).abs_diff(brightness(cell.bg));
                assert!(now < contrast, "text fades toward the picture");
                contrast = now;
            }
            // A twentieth of the most contrast there is, and the rounding of each channel.
            assert!(
                contrast <= 765 / 20 + 3,
                "almost gone at the end of the fade"
            );

            let gone = text(2, 1, &["put the fire out"], 0.0);
            screen.feed(&encode_with(&mut encoder, &frame, Some(&gone)));
            screen.assert_shows(&frame);
            assert!(encode(&mut encoder, &frame).is_empty(), "{glyphs:?}");
        }
    }

    /// Every character of a text is on the screen while the text is, also where its color is
    /// the background's: at the end of a fade, or as ink on its own color. The block
    /// elements that the picture uses are characters too, and spaces stay spaces.
    #[test]
    fn text_in_the_color_of_its_background_keeps_its_characters() {
        const LINE: &str = "X ▀█▌ x";
        for glyphs in Glyphs::ALL {
            let mut frame = Frame::new(0, 0);
            frame.resize(9, 1, glyphs);
            let mut encoder = Encoder::new();
            let mut screen = Screen::new(9, 1);
            let on_screen =
                |screen: &Screen| -> String { (0..9).map(|x| screen.cell(x, 0).glyph).collect() };
            screen.feed(&encode(&mut encoder, &frame));
            for ink in [[244, 123, 40], [0; 3]] {
                for alpha in [0.001, 0.02, 0.5, 1.0, 0.5, 0.02, 0.001] {
                    let line = LINE.chars().map(|c| (c, ink)).collect();
                    let text = Text {
                        column: 1,
                        row: 0,
                        lines: vec![line],
                        shade: [0.5; 3],
                        alpha,
                    };
                    screen.feed(&encode_with(&mut encoder, &frame, Some(&text)));
                    let want = format!(" {LINE} ");
                    assert_eq!(on_screen(&screen), want, "{ink:?} at {alpha} in {glyphs:?}");
                    assert!(encode_with(&mut encoder, &frame, Some(&text)).is_empty());
                }
                // Gone, the text leaves none of its letters behind.
                screen.feed(&encode(&mut encoder, &frame));
                screen.assert_shows(&frame);
                assert!(!on_screen(&screen).contains(['X', 'x', '█']), "{glyphs:?}");
            }
        }
    }

    /// A cell of the picture that went out as a space, though its split has a glyph, is a
    /// space: a character that looks like that glyph still goes out over it.
    #[test]
    fn a_block_of_text_goes_out_over_a_cell_sent_as_a_space() {
        let mut frame = Frame::new(0, 0);
        frame.resize(1, 1, Glyphs::Sextant);
        for (i, pixel) in frame.pixels_mut().iter_mut().enumerate() {
            *pixel = [[100, 60, 20], [104, 64, 28]][i % 2];
        }
        let mut encoder = Encoder::new();
        let mut screen = Screen::new(1, 1);
        screen.feed(&encode(&mut encoder, &frame));
        let space = screen.cell(0, 0);
        assert_eq!((space.glyph, space.bg), (' ', [102, 62, 24]));
        let text = Text {
            column: 0,
            row: 0,
            lines: vec![vec![('▌', space.bg)]],
            shade: [1.0; 3],
            alpha: 1.0,
        };
        screen.feed(&encode_with(&mut encoder, &frame, Some(&text)));
        assert_eq!(screen.cell(0, 0).glyph, '▌');
    }

    #[test]
    fn text_in_a_tiny_window() {
        let text = text(
            0,
            0,
            &["a line longer than the window", "and a second"],
            1.0,
        );
        for glyphs in Glyphs::ALL {
            for (columns, rows) in [(0, 0), (1, 0), (0, 1), (1, 1), (3, 1), (2, 5)] {
                let frame = random_frame(&mut Lcg(8), columns, rows, glyphs);
                let mut encoder = Encoder::new();
                let mut screen = Screen::new(columns, rows);
                screen.feed(&encode_with(&mut encoder, &frame, Some(&text)));
                if columns * rows > 0 {
                    assert_shows_text(&screen, &frame, &text);
                }
            }
        }
    }
}
