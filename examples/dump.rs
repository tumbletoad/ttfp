//! Burns the fire without a terminal and writes its frames as PNG files, so people
//! and agents can look at it, and measures it against the physics of real fires.

use std::fs;
use std::io;
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::{Duration, Instant};

use ttfp::fire::{Fire, OPENING, VIEW_HEIGHT};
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
  --warmup S       seconds the fire burns before the first frame; a fire opens
                   over its first 8 s, so 0 shows the opening  [default: 10]
  --seed N         seed of the fire  [default: 1]
  --intensity X    how much fuel burns, 0 to 1  [default: 0.6]
  --spread X       how wide the fire is, 0 to 1  [default: 1]
  --then-spread X  change the spread to X after the warmup, to watch the fire
                   grow or draw back
  --draft X        how restless the air is, 0 to 1  [default: 0.3]
  --sparks X       how many sparks fly, 0 to 1  [default: 0.4]
  --chimney X      how wide the chimney draws, 0 to 1  [default: 0.8]
  --gas A,B,C,D    wood gas, litres a second per meter of bed, of a compact
                   bed at intensity 0 and 1, then of a wide one
  --out DIR        folder for the PNG files  [default: local/frames]
  --sheet          tile all frames into one contact sheet, left to right and
                   top to bottom, instead of one file per frame
  --zoom N         scale each pixel up to N by N in the files  [default: 1]
  -h, --help       show this help

Files are named after the settings, for example
160x90-s1-i0.6-w1-d0.3-k0.4-c0.8-0000.png. The time per frame for step plus
render, without file writing, goes to stdout, and so do measurements of the fire
over every frame after the warmup: the flame height, the puffing of each tongue,
which part of the fire burns tallest, how far the fire's light swings, how far
the flames lean toward the middle, how often a flame shows anywhere in the frame,
how often one flares up, and how long the frame goes without one, the fuel the flames in the frame burn
and their light, the speed and temperature of the gas on the centreline, and how
many sparks are in the air.
Measure over 20 s or more, for example --frames 2 --every 20.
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
    // The meter covers the bed the fire starts on and the one it ends on, so it holds
    // a fire that grows or draws back. A fire's first step lays it at its width, and
    // it burns that wide once it has opened.
    let (reach, bed) = fire.extent();
    let mut ending = Fire::new(o.seed);
    ending.render(&mut Frame::new(o.width, o.height));
    ending.step(OPENING, &params);
    let half = 0.5 * o.width as f32 * VIEW_HEIGHT / o.height as f32;
    let mut meter = Meter::new(reach.max(ending.extent().0), bed, half);
    for n in 0..steps {
        let start = Instant::now();
        fire.step(FRAME_SECONDS, &params);
        fire.render(&mut frame);
        times.push(start.elapsed());
        meter.record(&fire, &frame);
        if n % every == 0 {
            shots.push(frame.clone());
        }
    }

    fs::create_dir_all(&o.out)?;
    let p = &o.params;
    let mut name = format!(
        "{}x{}-s{}-i{}-w{}-d{}-k{}-c{}",
        o.width, o.height, o.seed, p.intensity, p.spread, p.draft, p.sparks, p.chimney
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
    meter.report();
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

/// Spacing of the points where the meter samples the gas, meters.
const PROBE: f32 = 0.01;
/// Flame shows where its light is at least this: a dim red on the screen. A flame is
/// in sight where at least this many points show flame: a lick 1 cm wide and 3 cm
/// tall, not a speck of glowing soot.
const LUMINOUS: f32 = 0.05;
const FLAME_AREA: usize = 3;
/// The fire is cut into this many bands to find which part burns tallest, and into
/// bands about this wide, meters, to follow single tongues.
const LEAD_BANDS: usize = 16;
const TONGUE: f32 = 0.05;
/// Puffing is looked for between these frequencies, hertz, in this step, over
/// stretches of this many frames, after taking away the mean of each second.
const PUFF_BAND: (f32, f32) = (1.0, 8.0);
const PUFF_STEP: f32 = 0.1;
const PUFF_FRAMES: usize = 300;
/// Real tongues of flame puff at about this many hertz.
const PUFF_TYPICAL: (f32, f32) = (2.0, 5.0);
/// Heights above the bed where the centreline is measured, meters.
const HEIGHTS: [f32; 3] = [0.1, 0.25, 0.5];
/// Heights above the bed where the air along the bed is measured, meters.
const ALONG: [f32; 3] = [0.1, 0.2, 0.3];
const GRAVITY: f32 = 9.81;
const ROOM: f32 = 300.0;

/// Measurements of the fire over the frames after the warmup, on a grid of points
/// across the width where the fire burns, from the bed up.
struct Meter {
    left: f32,
    /// Heights of the bed's bottom and top.
    bed: Range<f32>,
    cols: usize,
    rows: usize,
    frames: usize,
    /// For each frame and column: the height of the highest flame above the bed, and
    /// how many points of flame the column holds.
    tops: Vec<f32>,
    areas: Vec<u16>,
    /// For each frame and column, the light of its flames.
    shine: Vec<f32>,
    /// The light of all the flames, each frame, and the brightness of the embers and
    /// of the whole picture, 0 to 255.
    light: Vec<f32>,
    embers: Vec<f32>,
    picture: Vec<f32>,
    /// Sums over the frames of the temperature, the upward speed, and the speed toward
    /// the middle at each point.
    heat: Vec<f64>,
    rise: Vec<f64>,
    inward: Vec<f64>,
    /// In the outer half of the fire and in its outer quarter, sums of the flames'
    /// light times their speed toward the middle and times their upward speed.
    lean: [[f64; 2]; 2],
    /// The sparks in the air, each frame.
    sparks: Vec<usize>,
    /// The fuel the flames in the frame burn, each frame, m³/s.
    burnt: Vec<f32>,
    /// Half the frame's width, meters, and for each frame whether a flame shows
    /// anywhere in it above the bed, and the light of all those flames.
    half: f32,
    seen: Vec<bool>,
    glow: Vec<f32>,
}

impl Meter {
    fn new(reach: f32, bed: Range<f32>, half: f32) -> Self {
        let cols = ((2.0 * reach / PROBE) as usize).max(1);
        let rows = (((VIEW_HEIGHT - bed.end) / PROBE) as usize).max(1);
        Self {
            left: -reach,
            bed,
            cols,
            rows,
            frames: 0,
            tops: Vec::new(),
            areas: Vec::new(),
            shine: Vec::new(),
            light: Vec::new(),
            embers: Vec::new(),
            picture: Vec::new(),
            heat: vec![0.0; cols * rows],
            rise: vec![0.0; cols * rows],
            inward: vec![0.0; cols * rows],
            lean: [[0.0; 2]; 2],
            sparks: Vec::new(),
            burnt: Vec::new(),
            half,
            seen: Vec::new(),
            glow: Vec::new(),
        }
    }

    fn record(&mut self, fire: &Fire, frame: &Frame) {
        // The bed, in the middle half of the width where it burns.
        let (w, h) = (frame.width(), frame.height());
        let pitch = VIEW_HEIGHT / h as f32;
        let row = |height: f32| h.saturating_sub(1 + (height / pitch) as usize);
        let col = |x: f32| ((x / pitch + 0.5 * w as f32) as usize).min(w);
        let (top, bottom) = (row(self.bed.end), row(self.bed.start));
        let (left, right) = (col(0.5 * self.left), col(-0.5 * self.left));
        let mut sum = 0.0;
        for y in top..=bottom {
            for p in &frame.row(y)[left..right] {
                sum += f32::from(p[0]) + f32::from(p[1]) + f32::from(p[2]);
            }
        }
        let count = ((bottom + 1 - top) * (right - left)).max(1);
        self.embers.push(sum / (3 * count) as f32);
        let all = frame.pixels().iter().flatten().map(|&c| f32::from(c));
        self.picture.push(all.sum::<f32>() / (3 * w * h) as f32);

        let mut light = 0.0;
        for i in 0..self.cols {
            let x = self.left + (i as f32 + 0.5) * PROBE;
            let outer = (x / self.left).abs();
            let (mut top, mut area, mut shine) = (0.0, 0, 0.0);
            for j in 0..self.rows {
                let z = (j as f32 + 0.5) * PROBE;
                let gas = fire.gas(x, self.bed.end + z);
                let k = j * self.cols + i;
                let inward = -x.signum() * gas.drift;
                self.heat[k] += f64::from(gas.temperature);
                self.rise[k] += f64::from(gas.rise);
                self.inward[k] += f64::from(inward);
                for (part, edge) in self.lean.iter_mut().zip([0.5, 0.75]) {
                    if outer > edge {
                        part[0] += f64::from(gas.light * inward);
                        part[1] += f64::from(gas.light * gas.rise);
                    }
                }
                shine += gas.light;
                if gas.light >= LUMINOUS {
                    top = z;
                    area += 1;
                }
            }
            self.tops.push(top);
            self.areas.push(area);
            self.shine.push(shine);
            light += shine;
        }
        self.light.push(light);

        // Flames lean and drift past the bed, so whether one shows is looked for
        // across the whole frame.
        let (mut seen, mut glow) = (0, 0.0);
        for i in 0..(2.0 * self.half / PROBE) as usize {
            let x = -self.half + (i as f32 + 0.5) * PROBE;
            for j in 0..self.rows {
                let light = fire.gas(x, self.bed.end + (j as f32 + 0.5) * PROBE).light;
                seen += usize::from(light >= LUMINOUS);
                glow += light;
            }
        }
        self.seen.push(seen >= FLAME_AREA);
        self.glow.push(glow);
        self.sparks.push(fire.sparks());
        self.burnt.push(fire.fuel_burnt());
        self.frames += 1;
    }

    fn report(&self) {
        let (cols, frames) = (self.cols, self.frames);
        if frames < 60 {
            println!("measurements need 2 s or more after the warmup");
            return;
        }
        println!(
            "measured over {:.0} s, at points {:.0} cm apart within {:.2} m of the middle:",
            frames as f32 * FRAME_SECONDS,
            PROBE * 100.0,
            -self.left,
        );

        // The flame reaches a height in a share of the frames, on the axes of the
        // flames: the quarter of the columns where it stands tallest on average.
        let mut axes: Vec<usize> = (0..cols).collect();
        let mean_top = |i: usize| self.tops.iter().skip(i).step_by(cols).sum::<f32>();
        axes.sort_by(|&a, &b| mean_top(b).total_cmp(&mean_top(a)));
        axes.truncate(cols.div_ceil(4));
        let mut tops: Vec<f32> = self
            .tops
            .chunks_exact(cols)
            .flat_map(|row| axes.iter().map(|&i| row[i]))
            .collect();
        tops.sort_by(f32::total_cmp);
        let reached = |share: f32| tops[((1.0 - share) * (tops.len() - 1) as f32) as usize];
        println!(
            "  flame height above the bed, on the flames' axes: {:.2} m on average, {:.2} m half the time, {:.2} m a tenth of the time",
            mean(&tops),
            reached(0.5),
            reached(0.1),
        );

        let bands = ((cols as f32 * PROBE / TONGUE) as usize).max(1);
        let mut signals = vec![vec![0.0; frames]; bands];
        for (n, areas) in self.areas.chunks_exact(cols).enumerate() {
            for (i, &a) in areas.iter().enumerate() {
                signals[i * bands / cols][n] += f32::from(a);
            }
        }
        let mut peaks: Vec<f32> = signals.iter().filter_map(|s| puffing(s)).collect();
        peaks.sort_by(f32::total_cmp);
        let neighbours: Vec<f32> = signals
            .windows(2)
            .filter_map(|pair| correlation(&pair[0], &pair[1]))
            .collect();
        let total: Vec<f32> = (0..frames)
            .map(|n| signals.iter().map(|s| s[n]).sum())
            .collect();
        let swings: Vec<f32> = signals.iter().filter_map(|s| variation(s)).collect();
        if !peaks.is_empty() {
            let typical = peaks
                .iter()
                .filter(|&&f| (PUFF_TYPICAL.0..=PUFF_TYPICAL.1).contains(&f))
                .count();
            println!(
                "  puffing of {} tongues {:.0} cm wide: median {:.1} Hz, quartiles {:.1} to {:.1} Hz; {:.0}% within {:.0} to {:.0} Hz",
                peaks.len(),
                TONGUE * 100.0,
                peaks[peaks.len() / 2],
                peaks[peaks.len() / 4],
                peaks[3 * peaks.len() / 4],
                100.0 * typical as f32 / peaks.len() as f32,
                PUFF_TYPICAL.0,
                PUFF_TYPICAL.1,
            );
        }
        println!(
            "  flame area varies by {:.0}% in a tongue and {:.0}% in the whole fire; neighbours correlate {:.2}",
            100.0 * mean(&swings),
            100.0 * variation(&total).unwrap_or(0.0),
            mean(&neighbours),
        );

        // Which part of the fire holds the tallest flame, and which the brightest,
        // frame by frame.
        let mut tallest = [0usize; LEAD_BANDS];
        for row in self.tops.chunks_exact(cols) {
            let (i, top) =
                row.iter().enumerate().fold(
                    (0, 0.0),
                    |best, (i, &t)| if t > best.1 { (i, t) } else { best },
                );
            if top > 0.0 {
                tallest[i * LEAD_BANDS / cols] += 1;
            }
        }
        let mut brightest = [0usize; LEAD_BANDS];
        for row in self.shine.chunks_exact(cols) {
            let mut bands = [0.0; LEAD_BANDS];
            for (i, &s) in row.iter().enumerate() {
                bands[i * LEAD_BANDS / cols] += s;
            }
            let (i, most) =
                bands.iter().enumerate().fold(
                    (0, 0.0),
                    |best, (i, &b)| if b > best.1 { (i, b) } else { best },
                );
            if most > 0.0 {
                brightest[i] += 1;
            }
        }
        for (what, wins) in [("tallest", tallest), ("brightest", brightest)] {
            let lit = wins.iter().sum::<usize>().max(1) as f32;
            let middle = wins[LEAD_BANDS / 2 - 1] + wins[LEAD_BANDS / 2];
            let shares: Vec<String> = wins
                .iter()
                .map(|&w| format!("{:.0}", 100.0 * w as f32 / lit))
                .collect();
            println!(
                "  {what} flame, of {LEAD_BANDS} bands: the middle two hold it {:.0}% of frames; each band, %: {}",
                100.0 * middle as f32 / lit,
                shares.join(" "),
            );
        }

        // How far the light of the flames swings, second by second.
        let mut seconds: Vec<f32> = self
            .light
            .chunks_exact((1.0 / FRAME_SECONDS).round() as usize)
            .map(mean)
            .collect();
        let dimmest = (0..seconds.len())
            .min_by(|&a, &b| seconds[a].total_cmp(&seconds[b]))
            .unwrap_or(0);
        seconds.sort_by(f32::total_cmp);
        let median = seconds[seconds.len() / 2].max(1e-9);
        let pick = |share: f32| seconds[(share * (seconds.len() - 1) as f32) as usize] / median;
        println!(
            "  flame light of each second against the median: 5% {:.2}, 95% {:.2}, lowest {:.2} in second {dimmest}, highest {:.2}",
            pick(0.05),
            pick(0.95),
            pick(0.0),
            pick(1.0),
        );

        // How the embers breathe: their brightness second by second, and its largest
        // change from one second to the next.
        let embers: Vec<f32> = self
            .embers
            .chunks_exact((1.0 / FRAME_SECONDS).round() as usize)
            .map(mean)
            .collect();
        let jump = embers
            .windows(2)
            .map(|pair| (pair[1] / pair[0].max(1e-6) - 1.0).abs())
            .fold(0.0, f32::max);
        let mut sorted = embers.clone();
        sorted.sort_by(f32::total_cmp);
        let middle = sorted[sorted.len() / 2].max(1e-6);
        let at = |share: f32| sorted[(share * (sorted.len() - 1) as f32) as usize] / middle;
        println!(
            "  embers' brightness of each second against the median {middle:.0}: 5% {:.2}, 95% {:.2}; largest change in a second {:.0}%",
            at(0.05),
            at(0.95),
            100.0 * jump,
        );

        // How far the flames lean toward the middle, and how fast the air along the
        // bed moves there, in the outer half of the fire.
        let [half, quarter] = self
            .lean
            .map(|[inward, rise]| inward.atan2(rise).to_degrees());
        let along: Vec<String> = ALONG
            .iter()
            .map(|&z| {
                let j = ((z / PROBE) as usize).min(self.rows - 1);
                let (mut sum, mut n) = (0.0, 0);
                for i in 0..cols {
                    let x = self.left + (i as f32 + 0.5) * PROBE;
                    if (x / self.left).abs() > 0.5 {
                        sum += self.inward[j * cols + i];
                        n += 1;
                    }
                }
                format!("{:.0}", 100.0 * sum / (n.max(1) * frames) as f64)
            })
            .collect();
        println!(
            "  flames lean toward the middle by {half:.1} deg in the outer half and {quarter:.1} deg in the outer quarter; the air there moves toward it at {} cm/s at {} cm above the bed",
            along.join(", "),
            ALONG.map(|z| format!("{:.0}", 100.0 * z)).join(", "),
        );

        // How far the whole picture's brightness swings within each third of a
        // second, about one puff, and from one frame to the next.
        let whole = mean(&self.picture).max(1e-6);
        let third = (1.0 / (3.0 * FRAME_SECONDS)).round() as usize;
        let mut swings: Vec<f32> = self
            .picture
            .windows(third)
            .map(|w| {
                w.iter().fold(f32::MIN, |a, &b| a.max(b))
                    - w.iter().fold(f32::MAX, |a, &b| a.min(b))
            })
            .collect();
        let mut steps: Vec<f32> = self
            .picture
            .windows(2)
            .map(|p| (p[1] - p[0]).abs())
            .collect();
        swings.sort_by(f32::total_cmp);
        steps.sort_by(f32::total_cmp);
        println!(
            "  whole picture's brightness: swings {:.1}% within a third of a second, median; changes {:.1}% from frame to frame, 95th percentile",
            100.0 * swings[swings.len() / 2] / whole,
            100.0 * steps[(0.95 * (steps.len() - 1) as f32) as usize] / whole,
        );

        let none = self.sparks.iter().filter(|&&n| n == 0).count();
        println!(
            "  sparks in the air: {:.1} on average, none in {:.0}% of frames, at most {}",
            self.sparks.iter().sum::<usize>() as f32 / frames as f32,
            100.0 * none as f32 / frames as f32,
            self.sparks.iter().max().unwrap_or(&0),
        );

        // Whether a flame shows anywhere in the frame, frame by frame: how often, how
        // many flares rise into a frame without one, and how long the stretches
        // without one last. A flame flickers, so a gap of less than a second belongs
        // to its flare.
        let lit = &self.seen;
        let shown = lit.iter().filter(|&&l| l).count();
        let flicker = (1.0 / FRAME_SECONDS).round() as usize;
        let (mut flares, mut dark) = (0, flicker);
        for &l in lit {
            flares += usize::from(l && dark >= flicker);
            dark = if l { 0 } else { dark + 1 };
        }
        let mut clear: Vec<f32> = lit
            .split(|&l| l)
            .filter(|run| run.len() >= flicker)
            .map(|run| run.len() as f32 * FRAME_SECONDS)
            .collect();
        clear.sort_by(f32::total_cmp);
        let seconds = frames as f32 * FRAME_SECONDS;
        println!(
            "  flame in sight in {:.1}% of frames; {:.1} flares a minute; stretches of a second or more with none: {}, median {:.1} s, longest {:.1} s",
            100.0 * shown as f32 / frames as f32,
            60.0 * flares as f32 / seconds,
            clear.len(),
            clear.get(clear.len() / 2).unwrap_or(&0.0),
            clear.last().unwrap_or(&0.0),
        );
        // The fuel the flames in the frame burn, which the heat they release follows,
        // and their light, as the area of display white that gives as much, also per
        // meter of the bed in sight.
        let (frame, bed) = (2.0 * self.half, -2.0 * self.left);
        let burnt = mean(&self.burnt);
        let light = mean(&self.glow) * PROBE * PROBE;
        println!(
            "  over the frame's {frame:.2} m: fuel burnt {:.2} l/s, flames' light {:.4} m² of display white; per meter of the {bed:.2} m of bed in sight: {:.2} l/s, {:.4} m²",
            1e3 * burnt,
            light,
            1e3 * burnt / bed,
            light / bed,
        );

        println!("  centreline, the hottest column of the mean flow:");
        for z in HEIGHTS {
            let j = (z / PROBE) as usize;
            if j >= self.rows {
                continue;
            }
            let row = j * cols..(j + 1) * cols;
            let hottest = row
                .clone()
                .max_by(|&a, &b| self.heat[a].total_cmp(&self.heat[b]))
                .unwrap_or(row.start);
            let rise = self.rise[hottest] / frames as f64;
            let over = self.heat[hottest] / frames as f64 - f64::from(ROOM);
            let mccaffrey = 0.9 * (2.0 * f64::from(GRAVITY * z) * over / f64::from(ROOM)).sqrt();
            println!(
                "    {z:.2} m: {rise:.1} m/s at {over:.0} K above the room; McCaffrey's 0.9 sqrt(2 g z dT / T0) gives {mccaffrey:.1} m/s",
            );
        }
    }
}

/// The frequency at which a signal sampled once per frame swings most, from averaged
/// periodograms of stretches of it. None for a signal that hardly ever shows flame.
fn puffing(signal: &[f32]) -> Option<f32> {
    if mean(signal) < 1.0 {
        return None;
    }
    let second = (1.0 / FRAME_SECONDS).round() as usize;
    let signal: Vec<f32> = (0..signal.len())
        .map(|n| {
            let around = &signal[n.saturating_sub(second / 2)..(n + second / 2).min(signal.len())];
            signal[n] - mean(around)
        })
        .collect();
    let len = PUFF_FRAMES.min(signal.len());
    let window: Vec<f32> = (0..len)
        .map(|n| (std::f32::consts::PI * n as f32 / len as f32).sin().powi(2))
        .collect();
    let steps = ((PUFF_BAND.1 - PUFF_BAND.0) / PUFF_STEP) as usize + 1;
    let mut power = vec![0.0; steps];
    for stretch in signal.chunks_exact(len) {
        for (s, p) in power.iter_mut().enumerate() {
            let w = std::f32::consts::TAU * (PUFF_BAND.0 + s as f32 * PUFF_STEP) * FRAME_SECONDS;
            let (mut re, mut im) = (0.0, 0.0);
            for (n, (&x, &win)) in stretch.iter().zip(&window).enumerate() {
                let (sin, cos) = (w * n as f32).sin_cos();
                re += win * x * cos;
                im += win * x * sin;
            }
            *p += re * re + im * im;
        }
    }
    let best = (0..steps).max_by(|&a, &b| power[a].total_cmp(&power[b]))?;
    Some(PUFF_BAND.0 + best as f32 * PUFF_STEP)
}

fn mean(values: &[f32]) -> f32 {
    values.iter().sum::<f32>() / values.len().max(1) as f32
}

/// Standard deviation over the mean, for a signal that shows flame.
fn variation(values: &[f32]) -> Option<f32> {
    let m = mean(values);
    (m >= 1.0).then(|| {
        let var = values.iter().map(|v| (v - m) * (v - m)).sum::<f32>() / values.len() as f32;
        var.sqrt() / m
    })
}

fn correlation(a: &[f32], b: &[f32]) -> Option<f32> {
    let (ma, mb) = (mean(a), mean(b));
    let (mut ab, mut aa, mut bb) = (0.0, 0.0, 0.0);
    for (x, y) in a.iter().zip(b) {
        ab += (x - ma) * (y - mb);
        aa += (x - ma) * (x - ma);
        bb += (y - mb) * (y - mb);
    }
    (aa > 0.0 && bb > 0.0).then(|| ab / (aa * bb).sqrt())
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
            "--sparks" => o.params.sparks = number(&flag, &value()?)?,
            "--chimney" => o.params.chimney = fraction(&flag, &value()?)?,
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

/// A number from 0 to 1, as the application takes it.
fn fraction(flag: &str, text: &str) -> Result<f32, String> {
    let x: f32 = number(flag, text)?;
    if (0.0..=1.0).contains(&x) {
        Ok(x)
    } else {
        Err(format!("{flag}: expected a number from 0 to 1, got {text}"))
    }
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
