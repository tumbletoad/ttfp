/// One sRGB color, 8 bits per channel.
pub type Rgb = [u8; 3];

/// How a terminal cell shows pixels: the glyphs it is drawn with, and so how many pixels
/// it holds. Each cell shows two colors, so a cell of more than two pixels is fitted.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Glyphs {
    /// The upper half block `▀`: 1 by 2 pixels, each in its own color.
    Half,
    /// Sextants: 2 by 3 pixels.
    Sextant,
    /// Octants: 2 by 4 pixels.
    Octant,
}

impl Glyphs {
    pub const ALL: [Glyphs; 3] = [Glyphs::Half, Glyphs::Sextant, Glyphs::Octant];

    /// The pixels of one cell: columns, rows.
    pub fn cell(self) -> (usize, usize) {
        match self {
            Glyphs::Half => (1, 2),
            Glyphs::Sextant => (2, 3),
            Glyphs::Octant => (2, 4),
        }
    }

    /// How wide a pixel is for its height. A cell is about twice as tall as it is wide,
    /// so half-block and octant pixels are square and sextant pixels 3 by 4.
    pub fn aspect(self) -> f32 {
        let (columns, rows) = self.cell();
        rows as f32 / (2 * columns) as f32
    }

    /// The name in the flag, the settings and the panel.
    pub fn name(self) -> &'static str {
        match self {
            Glyphs::Half => "half",
            Glyphs::Sextant => "sextant",
            Glyphs::Octant => "octant",
        }
    }
}

/// The picture one stage hands to the next: sRGB pixels, row-major, origin top left.
///
/// A terminal shows the frame a cell at a time, and each cell shows the pixels its
/// glyphs give it, see [`Glyphs::cell`]. The pixels are [`Frame::aspect`] as wide as
/// they are tall.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Frame {
    width: usize,
    height: usize,
    glyphs: Glyphs,
    pixels: Vec<Rgb>,
}

impl Frame {
    /// A frame of `width` by `height` square pixels, two to a cell as half blocks.
    pub fn new(width: usize, height: usize) -> Self {
        Self {
            width,
            height,
            glyphs: Glyphs::Half,
            pixels: vec![[0; 3]; width * height],
        }
    }

    /// Sizes the frame for a window of `columns` by `rows` cells shown with `glyphs`. A
    /// new size clears every pixel to black.
    pub fn resize(&mut self, columns: usize, rows: usize, glyphs: Glyphs) {
        let (x, y) = glyphs.cell();
        if (self.width, self.height, self.glyphs) == (columns * x, rows * y, glyphs) {
            return;
        }
        self.width = columns * x;
        self.height = rows * y;
        self.glyphs = glyphs;
        self.pixels.clear();
        self.pixels.resize(self.width * self.height, [0; 3]);
    }

    pub fn width(&self) -> usize {
        self.width
    }

    pub fn height(&self) -> usize {
        self.height
    }

    pub fn glyphs(&self) -> Glyphs {
        self.glyphs
    }

    /// How wide a pixel is for its height.
    pub fn aspect(&self) -> f32 {
        self.glyphs.aspect()
    }

    /// The whole cells the frame fills: columns, rows.
    pub fn cells(&self) -> (usize, usize) {
        let (x, y) = self.glyphs.cell();
        (self.width / x, self.height / y)
    }

    pub fn pixels(&self) -> &[Rgb] {
        &self.pixels
    }

    pub fn pixels_mut(&mut self) -> &mut [Rgb] {
        &mut self.pixels
    }

    pub fn row(&self, y: usize) -> &[Rgb] {
        &self.pixels[y * self.width..(y + 1) * self.width]
    }
}
