//! A cell's pixels in two colors: the split of them into a foreground and a background
//! that shows them best, and the glyph that draws each split.

use super::encode::TOLERANCE;
use crate::frame::{Glyphs, Rgb};

/// The glyph of the half block: its top half shows the foreground, its bottom half the
/// background.
pub const UPPER_HALF: char = '▀';

/// The most pixels a cell holds.
pub const MOST: usize = 8;

/// Which pixels of a cell show its foreground. The others show its background.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Split {
    /// The upper half block over the top half of the cell. With sextants it cuts the
    /// middle row of pixels in two.
    Half,
    /// Bit `i` for the `i`th pixel of the cell, row by row from the top left.
    Mask(u8),
}

/// How much worse than the best split the split on screen may be and stay, as a share
/// of the best's squared error, on top of the tolerance in every channel of every pixel.
/// Each change of split at an edge would flicker and cost a cell.
const KEEP: f32 = 0.125;

/// The split and the two colors that show `pixels`, the pixels of one cell row by row,
/// best with `glyphs`: the luminance threshold or the half block, whichever leaves the
/// least squared error, or the split `shown` while it is nearly as good. No split is
/// visibly worse than the half block. The half block stays where it shows the pixels
/// within the tolerance, and where a split's two colors look the same, so smooth light
/// and a still picture keep it.
pub fn fit(glyphs: Glyphs, pixels: &[Rgb], shown: Option<Split>) -> (Split, Rgb, Rgb) {
    let half = Part::of(glyphs, pixels, Split::Half);
    let slack = 3.0 * f32::from(TOLERANCE).powi(2) * pixels.len() as f32;
    if glyphs == Glyphs::Half || half.err <= slack {
        return half.colors();
    }
    let threshold = threshold(pixels);
    let mut best = if threshold.err < half.err {
        threshold
    } else {
        half
    };
    if let Some(split) = shown.filter(|&s| s != best.split) {
        let kept = Part::of(glyphs, pixels, split);
        if kept.err <= half.err + slack && kept.err <= best.err * (1.0 + KEEP) + slack {
            best = kept;
        }
    }
    let (split, fg, bg) = best.colors();
    if (0..3).all(|i| fg[i].abs_diff(bg[i]) <= TOLERANCE) {
        return half.colors();
    }
    canonical(glyphs, pixels.len(), split, fg, bg)
}

/// The glyph that draws `split` with `glyphs`.
pub fn glyph(glyphs: Glyphs, split: Split) -> char {
    match (glyphs, split) {
        (_, Split::Half) => UPPER_HALF,
        (Glyphs::Octant, Split::Mask(m)) => OCTANTS[m as usize],
        (_, Split::Mask(m)) => sextant(m),
    }
}

/// A split of a cell's pixels, with the mean color and the squared error of each part.
#[derive(Clone, Copy)]
struct Part {
    split: Split,
    fg: [f32; 3],
    bg: [f32; 3],
    err: f32,
}

impl Part {
    /// `pixels` split by `split`. The upper half block covers a share of each row of
    /// pixels, so a pixel can count partly to each part.
    fn of(glyphs: Glyphs, pixels: &[Rgb], split: Split) -> Part {
        let (columns, rows) = glyphs.cell();
        let mut sums = [Sums::default(); 2];
        for (i, p) in pixels.iter().enumerate() {
            let share = match split {
                Split::Half => (0.5 * rows as f32 - (i / columns) as f32).clamp(0.0, 1.0),
                Split::Mask(m) => f32::from(m >> i & 1),
            };
            sums[0].add(*p, share);
            sums[1].add(*p, 1.0 - share);
        }
        Part {
            split,
            fg: sums[0].mean(),
            bg: sums[1].mean(),
            err: sums[0].err() + sums[1].err(),
        }
    }

    fn colors(&self) -> (Split, Rgb, Rgb) {
        let round = |c: [f32; 3]| c.map(|v| (v + 0.5).clamp(0.0, 255.0) as u8);
        (self.split, round(self.fg), round(self.bg))
    }
}

/// The weight, the weighted sum of each channel and of the squares of all channels, of
/// some pixels.
#[derive(Clone, Copy, Default)]
struct Sums {
    weight: f32,
    rgb: [f32; 3],
    squares: f32,
}

impl Sums {
    fn add(&mut self, p: Rgb, weight: f32) {
        let p = p.map(f32::from);
        self.weight += weight;
        for (sum, c) in self.rgb.iter_mut().zip(p) {
            *sum += weight * c;
        }
        self.squares += weight * (p[0] * p[0] + p[1] * p[1] + p[2] * p[2]);
    }

    fn mean(self) -> [f32; 3] {
        match self.weight > 0.0 {
            true => self.rgb.map(|s| s / self.weight),
            false => [0.0; 3],
        }
    }

    /// The squared error around the mean.
    fn err(self) -> f32 {
        if self.weight <= 0.0 {
            return 0.0;
        }
        let dot: f32 = self.rgb.iter().map(|s| s * s).sum();
        (self.squares - dot / self.weight).max(0.0)
    }

    fn minus(self, other: Sums) -> Sums {
        Sums {
            weight: self.weight - other.weight,
            rgb: std::array::from_fn(|c| self.rgb[c] - other.rgb[c]),
            squares: self.squares - other.squares,
        }
    }
}

/// The best split of `pixels` into darker and brighter ones. Fire colors lie close to
/// one curve from black through red and orange to white, so the best split is nearly
/// always one of these, and there are only as many as pixels.
fn threshold(pixels: &[Rgb]) -> Part {
    let n = pixels.len();
    // Each pixel by its luminance, with its place in the cell.
    let mut order = [(0u32, 0u8); MOST];
    for (i, (o, p)) in order.iter_mut().zip(pixels).enumerate() {
        let luma = 54 * u32::from(p[0]) + 183 * u32::from(p[1]) + 19 * u32::from(p[2]);
        *o = (luma, i as u8);
    }
    order[..n].sort_unstable();
    let mut all = Sums::default();
    for p in pixels {
        all.add(*p, 1.0);
    }
    let mut dark = Sums::default();
    let mut best = (f32::INFINITY, 0, dark);
    for k in 1..n {
        dark.add(pixels[order[k - 1].1 as usize], 1.0);
        let err = dark.err() + all.minus(dark).err();
        if err < best.0 {
            best = (err, k, dark);
        }
    }
    let (err, k, dark) = best;
    Part {
        split: Split::Mask(order[k..n].iter().fold(0, |m, &(_, i)| m | 1 << i)),
        fg: all.minus(dark).mean(),
        bg: dark.mean(),
        err,
    }
}

/// One way to write each picture: `split` or its complement with the colors swapped,
/// whichever lights more pixels, or for half the pixels lights the top left one. That
/// way the half block is `▀`, and no glyph is one that only newer fonts know.
fn canonical(glyphs: Glyphs, n: usize, split: Split, fg: Rgb, bg: Rgb) -> (Split, Rgb, Rgb) {
    let Split::Mask(m) = split else {
        return (split, fg, bg);
    };
    let lit = 2 * m.count_ones() as usize;
    let (m, fg, bg) = if lit < n || (lit == n && m & 1 == 0) {
        (!m & ((1u16 << n) - 1) as u8, bg, fg)
    } else {
        (m, fg, bg)
    };
    if glyphs == Glyphs::Octant && m == 0b0000_1111 {
        return (Split::Half, fg, bg);
    }
    (Split::Mask(m), fg, bg)
}

/// The glyph of a sextant pattern, bit `i` for sextant `i + 1`. Unicode leaves out the
/// four patterns that older block elements already draw.
fn sextant(m: u8) -> char {
    const LEFT: u8 = 0b01_0101;
    const RIGHT: u8 = 0b10_1010;
    match m & 0b11_1111 {
        0 => ' ',
        LEFT => '▌',
        RIGHT => '▐',
        0b11_1111 => '█',
        m => {
            let skipped = u32::from(m > LEFT) + u32::from(m > RIGHT);
            char::from_u32(0x1FB00 + u32::from(m) - 1 - skipped).unwrap_or(' ')
        }
    }
}

/// The glyph of each octant pattern, bit `i` for octant `i + 1`, counted row by row.
/// U+1CD00 to U+1CDE5 hold the patterns in order, without the 26 that other block
/// elements already draw.
const OCTANTS: [char; 256] = {
    let mut table = [' '; 256];
    let mut next = 0x1CD00;
    let mut m = 0;
    while m < 256 {
        table[m] = match drawn_before(m as u8) {
            Some(c) => c,
            None => {
                next += 1;
                match char::from_u32(next - 1) {
                    Some(c) => c,
                    None => panic!("not a code point"),
                }
            }
        };
        m += 1;
    }
    table
};

/// The block element that already draws octant pattern `m`, if one does.
const fn drawn_before(m: u8) -> Option<char> {
    Some(match m {
        0b0000_0000 => ' ',
        0b0000_0001 => '\u{1CEA8}',
        0b0000_0010 => '\u{1CEAB}',
        0b0000_0011 => '\u{1FB82}',
        0b0000_0101 => '▘',
        0b0000_1010 => '▝',
        0b0000_1111 => '▀',
        0b0001_0100 => '\u{1FBE6}',
        0b0010_1000 => '\u{1FBE7}',
        0b0011_1111 => '\u{1FB85}',
        0b0100_0000 => '\u{1CEA3}',
        0b0101_0000 => '▖',
        0b0101_0101 => '▌',
        0b0101_1010 => '▞',
        0b0101_1111 => '▛',
        0b1000_0000 => '\u{1CEA0}',
        0b1010_0000 => '▗',
        0b1010_0101 => '▚',
        0b1010_1010 => '▐',
        0b1010_1111 => '▜',
        0b1100_0000 => '▂',
        0b1111_0000 => '▄',
        0b1111_0101 => '▙',
        0b1111_1010 => '▟',
        0b1111_1100 => '▆',
        0b1111_1111 => '█',
        _ => return None,
    })
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// The split a glyph draws with `glyphs`, if it draws one: a test terminal's view of
    /// the code points.
    pub fn split_of(glyphs: Glyphs, glyph: char) -> Option<Split> {
        if glyph == UPPER_HALF {
            return Some(Split::Half);
        }
        let (x, y) = glyphs.cell();
        (1..(1u16 << (x * y)) - 1)
            .map(|m| Split::Mask(m as u8))
            .find(|&s| glyphs != Glyphs::Half && super::glyph(glyphs, s) == glyph)
    }

    /// Code points from the names in Unicode's character database, `BLOCK OCTANT-3` and
    /// the like, and the block elements by their shapes.
    #[test]
    fn glyphs_draw_their_unicode_patterns() {
        let octants = |digits: &str| digits.bytes().fold(0u8, |m, d| m | 1 << (d - b'1'));
        for (code, name) in [
            (0x1CD00, "3"),
            (0x1CD01, "23"),
            (0x1CD02, "123"),
            (0x1CD03, "4"),
            (0x1CD1F, "1236"),
            (0x1CD80, "58"),
            (0x1CDE4, "1345678"),
            (0x1CDE5, "2345678"),
        ] {
            let c = char::from_u32(code).unwrap();
            assert_eq!(OCTANTS[octants(name) as usize], c, "OCTANT-{name}");
        }
        for (c, name) in [
            ('▀', "1234"),
            ('▄', "5678"),
            ('▌', "1357"),
            ('▐', "2468"),
            ('▚', "1368"),
            ('▙', "135678"),
            ('▆', "345678"),
            ('\u{1FB85}', "123456"),
            ('\u{1FBE6}', "35"),
            ('\u{1CEA8}', "1"),
        ] {
            assert_eq!(OCTANTS[octants(name) as usize], c, "{c} is {name}");
        }
        let distinct: std::collections::HashSet<char> = OCTANTS.into_iter().collect();
        assert_eq!(distinct.len(), 256);
        for (code, name) in [
            (0x1FB00, "1"),
            (0x1FB01, "2"),
            (0x1FB02, "12"),
            (0x1FB13, "35"),
            (0x1FB14, "235"),
            (0x1FB27, "146"),
            (0x1FB28, "1246"),
            (0x1FB3B, "23456"),
        ] {
            let c = char::from_u32(code).unwrap();
            assert_eq!(sextant(octants(name)), c, "SEXTANT-{name}");
        }
        assert_eq!(sextant(octants("135")), '▌');
        assert_eq!(sextant(octants("246")), '▐');
    }

    /// Every split the fit gives draws with a glyph that is not in the newer
    /// supplement block, and draws back as that split.
    #[test]
    fn every_fitted_glyph_reads_back() {
        for glyphs in [Glyphs::Sextant, Glyphs::Octant] {
            let (x, y) = glyphs.cell();
            for m in 1..(1u16 << (x * y)) - 1 {
                let split = Split::Mask(m as u8);
                let (s, _, _) = canonical(glyphs, x * y, split, [200; 3], [10; 3]);
                let c = super::glyph(glyphs, s);
                let supplement = ('\u{1CC00}'..='\u{1CEBF}').contains(&c) && c > '\u{1CDE5}';
                assert!(!supplement, "{c:?} for {m:#b}");
                assert_eq!(split_of(glyphs, c), Some(s), "{m:#b} in {glyphs:?}");
            }
        }
    }
}
