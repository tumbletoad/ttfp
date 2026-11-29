//! Burns the fire for a terminal window, sends its frames through the encoder in each
//! glyph mode, and draws the bytes back as a terminal draws them, glyph by glyph, into
//! PNG files. So people and agents can see what each mode shows without a terminal.

use std::fs;
use std::io;
use std::path::PathBuf;
use std::process::ExitCode;

use ttfp::fire::Fire;
use ttfp::frame::{Frame, Glyphs, Rgb};
use ttfp::params::Params;
use ttfp::term::Encoder;

#[path = "../src/meter/look.rs"]
mod look;
mod png;

const HELP: &str = "\
Burns the fire for a terminal window, encodes its frames in each glyph mode, and
draws the bytes back as a terminal draws them into PNG files.

Usage: cargo run --release --example cells -- [options]

Options:
  --cells CxR      the window in cells  [default: 120x40]
  --glyphs G       half, sextant, octant, or all  [default: all]
  --frames N       frames to write  [default: 1]
  --every S        seconds of fire between written frames; the fire runs at 30
                   frames per second  [default: 0.0333]
  --warmup S       seconds the fire burns before the first frame  [default: 10]
  --seed N         seed of the fire  [default: 1]
  --intensity X    how much fuel burns, 0 to 1  [default: 0.6]
  --spread X       how wide the fire is, 0 to 1  [default: 1]
  --sparks X       how many sparks fly, 0 to 1  [default: 0.4]
  --chimney X      how wide the chimney draws, 0 to 1  [default: 0.8]
  --gas A,B,C,D    wood gas, litres a second per meter of bed, of a compact
                   bed at intensity 0 and 1, then of a wide one
  --meter L|R      draw the meter's lines over the fire, the left one and the
                   right one parted by |, as \"60 FPS   _2 ms   _9% CPU|129 W\",
                   where _ is an unlit digit, or only the right one
  --out DIR        folder for the PNG files  [default: local/frames]
  -h, --help       show this help

Each cell is drawn 12 by 24 pixels, as a terminal cell twice as tall as wide, so
every mode shows the fire in its true proportions. Files are named after the
window, the mode and the frame, for example 120x40-octant-0000.png, and a file
ending in -frame.png beside each shows the frame the fire rendered, before the
cells fitted it in two colors each. The mean bytes per frame after the first,
which draws every cell, go to stdout, and with --meter how many of the cells
where a segment of the meter ends show that edge, and how many of those change
their shape from one frame to the next.
";

/// Screen pixels of one cell: columns, rows.
const CELL: (usize, usize) = (12, 24);
const FRAME_SECONDS: f32 = 1.0 / 30.0;

struct Options {
    cells: (usize, usize),
    glyphs: Vec<Glyphs>,
    frames: usize,
    every: f32,
    warmup: f32,
    seed: u64,
    params: Params,
    meter: Option<(Option<String>, String)>,
    out: PathBuf,
}

fn main() -> ExitCode {
    let options = match parse(std::env::args().skip(1)) {
        Ok(Some(options)) => options,
        Ok(None) => {
            print!("{HELP}");
            return ExitCode::SUCCESS;
        }
        Err(message) => {
            eprintln!("cells: {message}\n\n{HELP}");
            return ExitCode::from(2);
        }
    };
    let result = fs::create_dir_all(&options.out)
        .and_then(|()| options.glyphs.iter().try_for_each(|&g| run(&options, g)));
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("cells: {error}");
            ExitCode::FAILURE
        }
    }
}

/// Burns one fire in `glyphs` and writes its frames as the terminal shows them.
fn run(o: &Options, glyphs: Glyphs) -> io::Result<()> {
    let (columns, rows) = o.cells;
    let mut fire = Fire::new(o.seed);
    let mut frame = Frame::new(0, 0);
    frame.resize(columns, rows, glyphs);
    fire.render(&mut frame);
    for _ in 0..(o.warmup / FRAME_SECONDS).round() as usize {
        fire.step(FRAME_SECONDS, &o.params);
    }
    let every = ((o.every / FRAME_SECONDS).round() as usize).max(1);
    let mut encoder = Encoder::new();
    let mut screen = Screen::new(columns, rows);
    let (mut bytes, mut sent) = (Vec::new(), Vec::new());
    let mut look = look::Look::default();
    let mut edges = o
        .meter
        .as_ref()
        .map(|(left, right)| Edges::new(&frame, left, right));
    for n in 0..(o.frames - 1) * every + 1 {
        if n > 0 {
            fire.step(FRAME_SECONDS, &o.params);
        }
        fire.render(&mut frame);
        if let Some((left, right)) = &o.meter {
            look.draw(left.as_deref(), right, &mut frame);
        }
        bytes.clear();
        encoder.encode(&frame, None, &mut bytes);
        screen.feed(&bytes);
        if let Some(edges) = &mut edges {
            edges.count(&screen, glyphs);
        }
        sent.push(bytes.len());
        if n % every == 0 {
            let name = format!("{columns}x{rows}-{}-{:04}", glyphs.name(), n / every);
            let (w, h) = (columns * CELL.0, rows * CELL.1);
            png::write(&o.out.join(format!("{name}.png")), w, h, &screen.draw())?;
            png::write(
                &o.out.join(format!("{name}-frame.png")),
                w,
                h,
                &draw(&frame),
            )?;
        }
    }
    let later = &sent[1..];
    let mean = later.iter().sum::<usize>() as f64 / later.len().max(1) as f64;
    println!(
        "{columns}x{rows} {:<7} frame {}x{} px, first frame {} bytes, then {mean:.0} bytes a frame over {}",
        glyphs.name(),
        frame.width(),
        frame.height(),
        sent[0],
        later.len()
    );
    if let Some(edges) = edges {
        edges.report();
    }
    Ok(())
}

/// The cells where the meter's lit pixels meet unlit ones, and how the screen shows
/// them: whether a cell splits its pixels as the segments do, and whether its shape
/// changed from the frame before. A pixel shows the color at its middle, so a half
/// block's foreground leaves out a sextant's middle row.
struct Edges {
    /// Each such cell, and the bits of its lit pixels, row by row.
    cells: Vec<(usize, u8)>,
    shown: Vec<Option<u8>>,
    octants: Octants,
    counted: usize,
    read: usize,
    changed: usize,
}

impl Edges {
    /// The edges of the meter `left` and `right` draw over a black `frame` of the size
    /// to come: the lit pixels are the bright ones.
    fn new(frame: &Frame, left: &Option<String>, right: &str) -> Edges {
        let mut black = frame.clone();
        black.pixels_mut().fill([0; 3]);
        look::Look::default().draw(left.as_deref(), right, &mut black);
        let ((columns, rows), (w, h)) = (black.cells(), black.glyphs().cell());
        let all = ((1u16 << (w * h)) - 1) as u8;
        let cells: Vec<(usize, u8)> = (0..columns * rows)
            .map(|i| {
                let (x, y) = (i % columns * w, i / columns * h);
                let lit = (0..w * h).fold(0, |m, p| {
                    let pixel = black.row(y + p / w)[x + p % w];
                    m | u8::from(pixel[0] > 128) << p
                });
                (i, lit)
            })
            .filter(|&(_, lit)| lit != 0 && lit != all)
            .collect();
        Edges {
            shown: vec![None; cells.len()],
            cells,
            octants: Octants::new(),
            counted: 0,
            read: 0,
            changed: 0,
        }
    }

    fn count(&mut self, screen: &Screen, glyphs: Glyphs) {
        let (w, h) = glyphs.cell();
        let all = ((1u16 << (w * h)) - 1) as u8;
        for (&(i, lit), before) in self.cells.iter().zip(&mut self.shown) {
            let glyph = screen.cells[i].0;
            let shape = (0..w * h).fold(0, |m, p| {
                let at = [
                    ((p % w) as f32 + 0.5) / w as f32,
                    ((p / w) as f32 + 0.5) / h as f32,
                ];
                m | u8::from(self.octants.covers(glyph, at)) << p
            });
            self.counted += 1;
            self.read += usize::from(shape == lit || shape == all & !lit);
            self.changed += usize::from(before.is_some_and(|b| b != shape));
            *before = Some(shape);
        }
    }

    fn report(&self) {
        let share = |n: usize, of: usize| 100.0 * n as f64 / of.max(1) as f64;
        let later = self.counted - self.cells.len();
        println!(
            "  meter: {} cells hold a segment's edge; {:.1}% show it, {:.1}% change shape a frame",
            self.cells.len(),
            share(self.read, self.counted),
            share(self.changed, later)
        );
    }
}

/// The frame's pixels at `CELL` screen pixels a cell.
fn draw(frame: &Frame) -> Vec<u8> {
    let (columns, rows) = frame.cells();
    let (w, h) = frame.glyphs().cell();
    let (width, height) = (columns * CELL.0, rows * CELL.1);
    let mut rgb = Vec::with_capacity(width * height * 3);
    for y in 0..height {
        let row = frame.row(y * rows * h / height);
        for x in 0..width {
            rgb.extend_from_slice(&row[x * columns * w / width]);
        }
    }
    rgb
}

/// A terminal that keeps the glyph and the colors of each cell its bytes write, and
/// draws them as a terminal draws block elements.
struct Screen {
    columns: usize,
    cells: Vec<(char, Rgb, Rgb)>,
    cursor: (usize, usize),
    fg: Rgb,
    bg: Rgb,
}

impl Screen {
    fn new(columns: usize, rows: usize) -> Self {
        Self {
            columns,
            cells: vec![(' ', [0; 3], [0; 3]); columns * rows],
            cursor: (0, 0),
            fg: [0; 3],
            bg: [0; 3],
        }
    }

    fn feed(&mut self, bytes: &[u8]) {
        let mut rest = bytes;
        while !rest.is_empty() {
            if let Some(tail) = rest.strip_prefix(b"\x1b[") {
                let end = tail.iter().position(|b| b.is_ascii_alphabetic()).unwrap();
                let params = std::str::from_utf8(&tail[..end]).unwrap();
                self.csi(params.trim_start_matches('?'), tail[end]);
                rest = &tail[end + 1..];
            } else if let Some(tail) = rest.strip_prefix(b"\r") {
                self.cursor.0 = 0;
                rest = tail;
            } else {
                let text = std::str::from_utf8(&rest[..rest.len().min(4)]);
                let text =
                    text.unwrap_or_else(|e| std::str::from_utf8(&rest[..e.valid_up_to()]).unwrap());
                let glyph = text.chars().next().expect("a character");
                let (x, y) = self.cursor;
                self.cells[y * self.columns + x] = (glyph, self.fg, self.bg);
                self.cursor.0 = (x + 1).min(self.columns - 1);
                rest = &rest[glyph.len_utf8()..];
            }
        }
    }

    fn csi(&mut self, params: &str, cmd: u8) {
        let numbers: Vec<usize> = params.split(';').map(|p| p.parse().unwrap_or(1)).collect();
        let (x, y) = &mut self.cursor;
        match cmd {
            b'm' => {
                for color in numbers.chunks(5) {
                    let rgb = [color[2], color[3], color[4]].map(|c| c as u8);
                    match color[0] {
                        38 => self.fg = rgb,
                        _ => self.bg = rgb,
                    }
                }
            }
            b'H' => (*y, *x) = (numbers[0] - 1, numbers.get(1).map_or(0, |c| c - 1)),
            b'C' => *x += numbers[0],
            b'D' => *x -= numbers[0],
            b'B' => *y += numbers[0],
            b'A' => *y -= numbers[0],
            b'G' => *x = numbers[0] - 1,
            b'd' => *y = numbers[0] - 1,
            // The synchronized update.
            b'h' | b'l' => {}
            _ => panic!("unexpected sequence {params}{}", cmd as char),
        }
    }

    /// The screen at `CELL` pixels a cell.
    fn draw(&self) -> Vec<u8> {
        let rows = self.cells.len() / self.columns;
        let (width, height) = (self.columns * CELL.0, rows * CELL.1);
        let octants = Octants::new();
        let mut rgb = vec![0; width * height * 3];
        for (i, &(glyph, fg, bg)) in self.cells.iter().enumerate() {
            let (cx, cy) = (i % self.columns, i / self.columns);
            for y in 0..CELL.1 {
                for x in 0..CELL.0 {
                    let at = [
                        (x as f32 + 0.5) / CELL.0 as f32,
                        (y as f32 + 0.5) / CELL.1 as f32,
                    ];
                    let color = if octants.covers(glyph, at) { fg } else { bg };
                    let p = ((cy * CELL.1 + y) * width + cx * CELL.0 + x) * 3;
                    rgb[p..p + 3].copy_from_slice(&color);
                }
            }
        }
        rgb
    }
}

/// The shapes of block elements, from their definitions in Unicode, to tell which glyph
/// an octant code point is.
struct Octants {
    /// The patterns of the octant block, U+1CD00 on, in order.
    block: Vec<u8>,
}

impl Octants {
    /// The octant block holds every pattern of 2 by 4 that no other block element draws,
    /// in order, with bit `i` for octant `i + 1`.
    fn new() -> Self {
        let pattern = |glyph: char| -> Option<u8> {
            (0..8).try_fold(0u8, |m, i| {
                let at = [(i % 2) as f32 * 0.5 + 0.25, (i / 2) as f32 * 0.25 + 0.125];
                Some(m | u8::from(shape(glyph, at)?) << i)
            })
        };
        // The other block elements whose shapes lie on the grid of octants.
        let others = " █▀▄▌▐▂▆▖▗▘▙▚▛▜▝▞▟\u{1FB82}\u{1FB85}\u{1FBE6}\u{1FBE7}\u{1CEA0}\u{1CEA3}\u{1CEA8}\u{1CEAB}";
        let elsewhere: Vec<u8> = others.chars().filter_map(pattern).collect();
        let block: Vec<u8> = (0..=255u8).filter(|m| !elsewhere.contains(m)).collect();
        assert_eq!(block.len(), 0x1CDE6 - 0x1CD00, "the octant block");
        Octants { block }
    }

    /// Whether `glyph` shows its foreground at `at`, a point of the cell from 0 to 1
    /// across and down.
    fn covers(&self, glyph: char, at: [f32; 2]) -> bool {
        let code = glyph as u32;
        if (0x1CD00..0x1CD00 + self.block.len() as u32).contains(&code) {
            let m = self.block[(code - 0x1CD00) as usize];
            let i = (at[1] * 4.0) as usize * 2 + (at[0] * 2.0) as usize;
            return m >> i & 1 == 1;
        }
        shape(glyph, at).unwrap_or_else(|| panic!("{glyph:?} is not a block element"))
    }
}

/// Whether a block element other than an octant shows its foreground at `at`, or `None`
/// for a glyph that is not one of them.
fn shape(glyph: char, [x, y]: [f32; 2]) -> Option<bool> {
    let (left, top) = (x < 0.5, y < 0.5);
    let quarter = (y * 4.0) as u8;
    Some(match glyph {
        ' ' => false,
        '█' => true,
        '▀' => top,
        '▄' => !top,
        '▌' => left,
        '▐' => !left,
        '▂' => quarter == 3,
        '▆' => quarter >= 1,
        '\u{1FB82}' => quarter == 0,
        '\u{1FB85}' => quarter <= 2,
        '\u{1FBE6}' => left && (1..=2).contains(&quarter),
        '\u{1FBE7}' => !left && (1..=2).contains(&quarter),
        '\u{1CEA0}' => !left && quarter == 3,
        '\u{1CEA3}' => left && quarter == 3,
        '\u{1CEA8}' => left && quarter == 0,
        '\u{1CEAB}' => !left && quarter == 0,
        '▖'..='▟' => {
            // Quadrants: upper left, upper right, lower left, lower right.
            let lit = match glyph {
                '▖' => 0b0100,
                '▗' => 0b1000,
                '▘' => 0b0001,
                '▙' => 0b1101,
                '▚' => 0b1001,
                '▛' => 0b0111,
                '▜' => 0b1011,
                '▝' => 0b0010,
                '▞' => 0b0110,
                _ => 0b1110,
            };
            lit >> (u8::from(!top) * 2 + u8::from(!left)) & 1 == 1
        }
        '\u{1FB00}'..='\u{1FB3B}' => {
            // Sextants leave out the patterns of the two halves, 21 and 42.
            let mut m = glyph as u32 - 0x1FB00 + 1;
            m += u32::from(m >= 21);
            m += u32::from(m >= 42);
            let i = (y * 3.0) as u32 * 2 + u32::from(!left);
            m >> i & 1 == 1
        }
        _ => return None,
    })
}

fn parse(mut args: impl Iterator<Item = String>) -> Result<Option<Options>, String> {
    let mut o = Options {
        cells: (120, 40),
        glyphs: Glyphs::ALL.to_vec(),
        frames: 1,
        every: FRAME_SECONDS,
        warmup: 10.0,
        seed: 1,
        params: Params::default(),
        meter: None,
        out: PathBuf::from("local/frames"),
    };
    while let Some(flag) = args.next() {
        let mut value = || args.next().ok_or(format!("{flag} needs a value"));
        match flag.as_str() {
            "-h" | "--help" => return Ok(None),
            "--cells" => {
                let v = value()?;
                let (c, r) = v
                    .split_once('x')
                    .ok_or(format!("--cells {v}: expected CxR"))?;
                o.cells = (number(&flag, c)?, number(&flag, r)?);
            }
            "--glyphs" => {
                let v = value()?;
                o.glyphs =
                    match v.as_str() {
                        "all" => Glyphs::ALL.to_vec(),
                        name => vec![Glyphs::ALL.into_iter().find(|g| g.name() == name).ok_or(
                            format!("--glyphs {name}: expected half, sextant, octant or all"),
                        )?],
                    };
            }
            "--frames" => o.frames = number(&flag, &value()?)?,
            "--every" => o.every = number(&flag, &value()?)?,
            "--warmup" => o.warmup = number(&flag, &value()?)?,
            "--seed" => o.seed = number(&flag, &value()?)?,
            "--intensity" => o.params.intensity = number(&flag, &value()?)?,
            "--spread" => o.params.spread = number(&flag, &value()?)?,
            "--sparks" => o.params.sparks = number(&flag, &value()?)?,
            "--chimney" => o.params.chimney = number(&flag, &value()?)?,
            "--gas" => {
                let v = value()?;
                let corners: Vec<f32> = v
                    .split(',')
                    .map(|x| number(&flag, x))
                    .collect::<Result<_, _>>()?;
                let [a, b, c, d] = corners[..] else {
                    return Err(format!("--gas {v}: expected four numbers"));
                };
                o.params.gas = [[a, b], [c, d]];
            }
            "--meter" => {
                let v = value()?;
                o.meter = Some(match v.split_once('|') {
                    Some((left, right)) => (Some(left.into()), right.into()),
                    None => (None, v),
                });
            }
            "--out" => o.out = PathBuf::from(value()?),
            _ => return Err(format!("unknown option {flag}")),
        }
    }
    if o.cells.0 == 0 || o.cells.1 == 0 || o.frames == 0 {
        return Err("cells and frames must be at least 1".into());
    }
    Ok(Some(o))
}

fn number<T: std::str::FromStr>(flag: &str, text: &str) -> Result<T, String> {
    text.parse()
        .map_err(|_| format!("{flag}: not a number: {text}"))
}
