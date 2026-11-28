//! Burns the fire without a terminal and writes its frames as PNG files, so people
//! and agents can look at it.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::{Duration, Instant};

use ttfp::fire::Fire;
use ttfp::frame::Frame;
use ttfp::params::Params;

const HELP: &str = "\
Burns the fire without a terminal and writes frames as PNG files.

Usage: cargo run --release --example dump -- [options]

Options:
  --size WxH       frame size in pixels; a terminal of C columns and R rows
                   is C x 2R  [default: 160x90]
  --frames N       frames to write  [default: 1]
  --every S        seconds of fire between written frames; the fire runs at
                   30 frames per second  [default: 0.0333]
  --warmup S       seconds the fire burns before the first frame  [default: 10]
  --seed N         seed of the fire  [default: 1]
  --intensity X    how much fuel burns, 0 to 1  [default: 0.6]
  --spread X       how wide the fire is, 0 to 1  [default: 0.7]
  --then-spread X  change the spread to X after the warmup, to watch the fire
                   grow or draw back
  --draft X        how restless the air is, 0 to 1  [default: 0.3]
  --out DIR        folder for the PNG files  [default: local/frames]
  --sheet          tile all frames into one contact sheet, left to right and
                   top to bottom, instead of one file per frame
  --zoom N         scale each pixel up to N by N in the files  [default: 1]
  -h, --help       show this help

Files are named after the settings, for example 160x90-s1-i0.6-w0.7-d0.3-0000.png.
The time per frame for step plus render, without file writing, goes to stdout.
";

const FRAME_SECONDS: f32 = 1.0 / 30.0;
const SHEET_GAP: usize = 2;
const SHEET_GAP_COLOR: [u8; 3] = [48, 48, 48];

struct Options {
    width: usize,
    height: usize,
    frames: usize,
    every: f32,
    warmup: f32,
    seed: u64,
    params: Params,
    then_spread: Option<f32>,
    out: PathBuf,
    sheet: bool,
    zoom: usize,
}

fn main() -> ExitCode {
    let options = match parse(std::env::args().skip(1)) {
        Ok(Some(options)) => options,
        Ok(None) => {
            print!("{HELP}");
            return ExitCode::SUCCESS;
        }
        Err(message) => {
            eprintln!("dump: {message}\n\n{HELP}");
            return ExitCode::from(2);
        }
    };
    match run(&options) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("dump: {error}");
            ExitCode::FAILURE
        }
    }
}

fn run(o: &Options) -> io::Result<()> {
    let mut fire = Fire::new(o.seed);
    let mut frame = Frame::new(o.width, o.height);
    fire.render(&mut frame);
    for _ in 0..(o.warmup / FRAME_SECONDS).round() as usize {
        fire.step(FRAME_SECONDS, &o.params);
    }

    let params = Params {
        spread: o.then_spread.unwrap_or(o.params.spread),
        ..o.params
    };
    let every = ((o.every / FRAME_SECONDS).round() as usize).max(1);
    let mut shots = Vec::with_capacity(o.frames);
    // The first frame is written right after the warmup, the rest `every` steps apart.
    let steps = o.frames.saturating_sub(1) * every + o.frames.min(1);
    let mut times = Vec::with_capacity(steps);
    for n in 0..steps {
        let start = Instant::now();
        fire.step(FRAME_SECONDS, &params);
        fire.render(&mut frame);
        times.push(start.elapsed());
        if n % every == 0 {
            shots.push(frame.clone());
        }
    }

    fs::create_dir_all(&o.out)?;
    let p = &o.params;
    let mut name = format!(
        "{}x{}-s{}-i{}-w{}-d{}",
        o.width, o.height, o.seed, p.intensity, p.spread, p.draft
    );
    if let Some(spread) = o.then_spread {
        name += &format!("-to{spread}");
    }
    if o.sheet {
        let path = o.out.join(format!("{name}-sheet.png"));
        let (w, h, rgb) = sheet(&shots, o.zoom);
        write_png(&path, w, h, &rgb)?;
        println!("wrote {}", path.display());
    } else {
        for (i, shot) in shots.iter().enumerate() {
            let path = o.out.join(format!("{name}-{i:04}.png"));
            let (w, h, rgb) = zoomed(shot, o.zoom);
            write_png(&path, w, h, &rgb)?;
        }
        println!("wrote {} frames to {}", shots.len(), o.out.display());
    }
    report(&times, o.width, o.height);
    Ok(())
}

fn report(times: &[Duration], width: usize, height: usize) {
    let mut ms: Vec<f64> = times.iter().map(|t| t.as_secs_f64() * 1e3).collect();
    ms.sort_by(f64::total_cmp);
    let mean = ms.iter().sum::<f64>() / ms.len() as f64;
    println!(
        "{} frames at {width}x{height}: step + render {mean:.2} ms mean, {:.2} median, {:.2} to {:.2}",
        ms.len(),
        ms[ms.len() / 2],
        ms[0],
        ms[ms.len() - 1],
    );
}

fn parse(mut args: impl Iterator<Item = String>) -> Result<Option<Options>, String> {
    let mut o = Options {
        width: 160,
        height: 90,
        frames: 1,
        every: FRAME_SECONDS,
        warmup: 10.0,
        seed: 1,
        params: Params::default(),
        then_spread: None,
        out: PathBuf::from("local/frames"),
        sheet: false,
        zoom: 1,
    };
    while let Some(arg) = args.next() {
        let (flag, inline) = match arg.split_once('=') {
            Some((flag, value)) => (flag.to_string(), Some(value.to_string())),
            None => (arg, None),
        };
        let mut value = || {
            inline
                .clone()
                .or_else(|| args.next())
                .ok_or(format!("{flag} needs a value"))
        };
        match flag.as_str() {
            "-h" | "--help" => return Ok(None),
            "--sheet" => o.sheet = true,
            "--size" => {
                let v = value()?;
                let (w, h) = v
                    .split_once('x')
                    .ok_or(format!("--size {v}: expected WxH"))?;
                o.width = number(&flag, w)?;
                o.height = number(&flag, h)?;
            }
            "--frames" => o.frames = number(&flag, &value()?)?,
            "--every" => o.every = number(&flag, &value()?)?,
            "--warmup" => o.warmup = number(&flag, &value()?)?,
            "--seed" => o.seed = number(&flag, &value()?)?,
            "--intensity" => o.params.intensity = number(&flag, &value()?)?,
            "--spread" => o.params.spread = number(&flag, &value()?)?,
            "--then-spread" => o.then_spread = Some(number(&flag, &value()?)?),
            "--draft" => o.params.draft = number(&flag, &value()?)?,
            "--out" => o.out = PathBuf::from(value()?),
            "--zoom" => o.zoom = number(&flag, &value()?)?,
            _ => return Err(format!("unknown option {flag}")),
        }
    }
    if o.width == 0 || o.height == 0 || o.frames == 0 || o.zoom == 0 {
        return Err("size, frames, and zoom must be at least 1".into());
    }
    Ok(Some(o))
}

fn number<T: std::str::FromStr>(flag: &str, text: &str) -> Result<T, String> {
    text.parse()
        .map_err(|_| format!("{flag}: not a number: {text}"))
}

/// The frame's pixels as RGB bytes, each pixel repeated `zoom` times along each axis.
fn zoomed(frame: &Frame, zoom: usize) -> (usize, usize, Vec<u8>) {
    let (w, h) = (frame.width() * zoom, frame.height() * zoom);
    let mut rgb = Vec::with_capacity(w * h * 3);
    for y in 0..h {
        for pixel in frame.row(y / zoom) {
            for _ in 0..zoom {
                rgb.extend_from_slice(pixel);
            }
        }
    }
    (w, h, rgb)
}

/// The frames in a grid about as wide as a 16:9 screen, separated by thin gray lines.
fn sheet(frames: &[Frame], zoom: usize) -> (usize, usize, Vec<u8>) {
    let tiles: Vec<_> = frames.iter().map(|f| zoomed(f, zoom)).collect();
    let (tw, th) = (tiles[0].0, tiles[0].1);
    let n = tiles.len();
    let cols = ((n as f64 * 16.0 / 9.0 * th as f64 / tw as f64)
        .sqrt()
        .round() as usize)
        .clamp(1, n);
    let rows = n.div_ceil(cols);
    let w = cols * tw + (cols - 1) * SHEET_GAP;
    let h = rows * th + (rows - 1) * SHEET_GAP;
    let mut rgb: Vec<u8> = SHEET_GAP_COLOR.repeat(w * h);
    for (i, (_, _, tile)) in tiles.iter().enumerate() {
        let (x0, y0) = ((i % cols) * (tw + SHEET_GAP), (i / cols) * (th + SHEET_GAP));
        for y in 0..th {
            let dst = ((y0 + y) * w + x0) * 3;
            rgb[dst..dst + tw * 3].copy_from_slice(&tile[y * tw * 3..(y + 1) * tw * 3]);
        }
    }
    (w, h, rgb)
}

/// An 8-bit RGB PNG with uncompressed deflate blocks.
fn write_png(path: &Path, width: usize, height: usize, rgb: &[u8]) -> io::Result<()> {
    let mut raw = Vec::with_capacity((width * 3 + 1) * height);
    for row in rgb.chunks_exact(width * 3) {
        raw.push(0);
        raw.extend_from_slice(row);
    }
    let mut zlib = vec![0x78, 0x01];
    let blocks: Vec<&[u8]> = raw.chunks(65_535).collect();
    for (i, block) in blocks.iter().enumerate() {
        let len = block.len() as u16;
        zlib.push(u8::from(i + 1 == blocks.len()));
        zlib.extend_from_slice(&len.to_le_bytes());
        zlib.extend_from_slice(&(!len).to_le_bytes());
        zlib.extend_from_slice(block);
    }
    zlib.extend_from_slice(&adler32(&raw).to_be_bytes());

    let mut header = Vec::with_capacity(13);
    header.extend_from_slice(&(width as u32).to_be_bytes());
    header.extend_from_slice(&(height as u32).to_be_bytes());
    header.extend_from_slice(&[8, 2, 0, 0, 0]);

    let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
    chunk(&mut png, b"IHDR", &header);
    chunk(&mut png, b"IDAT", &zlib);
    chunk(&mut png, b"IEND", &[]);
    fs::write(path, png)
}

fn chunk(png: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    png.extend_from_slice(&(data.len() as u32).to_be_bytes());
    let start = png.len();
    png.extend_from_slice(kind);
    png.extend_from_slice(data);
    let crc = crc32(&png[start..]);
    png.extend_from_slice(&crc.to_be_bytes());
}

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = !0u32;
    for &byte in bytes {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            crc = (crc >> 1) ^ (0xEDB8_8320 & (crc & 1).wrapping_neg());
        }
    }
    !crc
}

fn adler32(bytes: &[u8]) -> u32 {
    let (mut a, mut b) = (1u32, 0u32);
    for chunk in bytes.chunks(5552) {
        for &byte in chunk {
            a += u32::from(byte);
            b += a;
        }
        a %= 65_521;
        b %= 65_521;
    }
    (b << 16) | a
}
