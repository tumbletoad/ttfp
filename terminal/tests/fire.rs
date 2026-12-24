//! What the terminal half and the frame dumps rely on from the fire.

use ttfp::fire::{Fire, OPENING, VIEW_HEIGHT};
use ttfp::frame::Frame;
use ttfp::params::Params;

const FRAME: f32 = 1.0 / 30.0;

fn burn(fire: &mut Fire, seconds: f32, params: &Params) {
    for _ in 0..(seconds / FRAME).round() as usize {
        fire.step(FRAME, params);
    }
}

/// Mean brightness of a frame, 0 to 255.
fn brightness(frame: &Frame) -> f64 {
    let sum: u64 = frame
        .pixels()
        .iter()
        .map(|p| p.iter().map(|&c| u64::from(c)).sum::<u64>())
        .sum();
    sum as f64 / (3 * frame.pixels().len().max(1)) as f64
}

/// Mean brightness of the upper three quarters of a frame, above the logs, where only
/// the flames shine.
fn flame_light(frame: &Frame) -> f64 {
    let rows = 3 * frame.height() / 4;
    let sum: u64 = (0..rows)
        .flat_map(|y| frame.row(y))
        .map(|p| p.iter().map(|&c| u64::from(c)).sum::<u64>())
        .sum();
    sum as f64 / (3 * rows * frame.width()).max(1) as f64
}

/// Share of the frame's width between the outermost columns that glow at their base:
/// the width of the fire, gaps between its flames included.
fn lit_width(frame: &Frame) -> f64 {
    let (w, h) = (frame.width(), frame.height());
    let glow: Vec<u64> = (0..w)
        .map(|x| {
            (2 * h / 3..h)
                .map(|y| frame.row(y)[x].iter().map(|&c| u64::from(c)).sum::<u64>())
                .sum()
        })
        .collect();
    let brightest = glow.iter().copied().max().unwrap_or(0).max(1);
    let lit = |&g: &u64| 4 * g > brightest;
    match (glow.iter().position(lit), glow.iter().rposition(lit)) {
        (Some(first), Some(last)) => (last + 1 - first) as f64 / w as f64,
        _ => 0.0,
    }
}

/// The lit width of a fire that burns for `seconds` at `params`, averaged over a
/// second at the end.
fn width_after(fire: &mut Fire, frame: &mut Frame, seconds: f32, params: &Params) -> f64 {
    burn(fire, seconds - 1.0, params);
    let mut total = 0.0;
    for _ in 0..10 {
        burn(fire, 0.1, params);
        fire.render(frame);
        total += lit_width(frame);
    }
    total / 10.0
}

/// A fresh fire opens: it starts narrow and dark and catches from the middle of its bed
/// outward. The flames reach across most of the bed within two seconds, while the
/// heat lags well behind, and across all of it by four. The heat builds to its setting
/// by the end of the opening, with no frame much brighter than the one before. As its
/// flames puff, a small fire's light swings by a few percent from frame to frame.
#[test]
fn a_fresh_fire_opens_into_its_settings() {
    let params = Params {
        spread: 0.6,
        ..Params::default()
    };
    let mut fire = Fire::new(3);
    let mut frame = Frame::new(120, 80);
    fire.render(&mut frame);
    let (mut reach, mut light) = (Vec::new(), Vec::new());
    for _ in 0..((OPENING + 3.0) / FRAME).round() as usize {
        fire.step(FRAME, &params);
        fire.render(&mut frame);
        reach.push(fire.extent().0);
        light.push(brightness(&frame));
    }
    let at = |seconds: f32| (seconds / FRAME).round() as usize;
    let mean = |l: &[f64]| l.iter().sum::<f64>() / l.len() as f64;
    let (full, steady) = (reach[reach.len() - 1], mean(&light[at(OPENING)..]));
    assert!(
        reach[0] < 0.5 * full,
        "starts {} m wide of {full}",
        reach[0]
    );
    let first = mean(&light[..at(1.0)]);
    assert!(first < 0.2 * steady, "first second {first}, then {steady}");
    let early = mean(&light[at(1.5)..at(2.5)]);
    assert!(
        reach[at(2.0)] > 0.8 * full && early < 0.3 * steady,
        "at 2 s the fire burns {} m wide of {full} and shines {early} of {steady}",
        reach[at(2.0)]
    );
    for (k, pair) in reach[..at(4.0)].windows(2).enumerate() {
        let grown = pair[1] - pair[0];
        assert!(
            (0.0..0.02 * full).contains(&grown),
            "frame {k}: the reach went from {} to {}",
            pair[0],
            pair[1]
        );
    }
    assert!(
        reach[at(4.0)..]
            .iter()
            .all(|r| (r - full).abs() < 1e-3 * full),
        "the reach moves after four seconds"
    );
    let last = mean(&light[at(OPENING - 1.0)..at(OPENING)]);
    assert!(
        last > 0.6 * steady,
        "the last second of the opening shines {last}, then {steady}"
    );
    for (k, pair) in light[..at(OPENING)].windows(2).enumerate() {
        assert!(
            pair[1] - pair[0] < 0.08 * steady,
            "frame {k}: a flash from {} to {}, steady {steady}",
            pair[0],
            pair[1]
        );
    }
}

#[test]
fn a_seed_repeats_its_fire_and_its_sparks() {
    let run = |seed: u64| {
        let mut fire = Fire::new(seed);
        let mut frame = Frame::new(48, 32);
        fire.render(&mut frame);
        burn(&mut fire, 2.0, &with_sparks(0.0));
        (0..10)
            .map(|_| {
                fire.render(&mut frame);
                let shown = (fire.sparks(), frame.clone());
                burn(&mut fire, 0.1, &with_sparks(1.0));
                shown
            })
            .collect::<Vec<_>>()
    };
    let first = run(9);
    assert!(first.iter().all(|(_, f)| brightness(f) > 0.0), "no fire");
    assert!(first.iter().any(|(n, _)| *n > 0), "no sparks flew");
    assert!(first == run(9), "the same seed gave another fire");
    // No spark has flown yet in the first frame, so only the fire can tell the seeds apart.
    assert!(first[0].1 != run(10)[0].1, "two seeds gave one fire");
}

#[test]
fn a_new_size_continues_the_fire() {
    let params = Params::default();
    let mut fire = Fire::new(7);
    let mut small = Frame::new(48, 32);
    fire.render(&mut small);
    burn(&mut fire, OPENING, &params);
    fire.render(&mut small);

    let mut large = Frame::new(96, 54);
    fire.render(&mut large);
    let (before, after) = (flame_light(&small), flame_light(&large));
    assert!(before > 1.0, "the fire burns before the resize: {before}");
    assert!(
        after > 0.4 * before,
        "the fire still burns after the resize: {before} then {after}"
    );

    let mut fresh = Frame::new(96, 54);
    Fire::new(7).render(&mut fresh);
    assert!(
        flame_light(&fresh) < 0.1 * after,
        "a new fire has no flames yet"
    );
}

#[test]
fn tiny_and_odd_sizes_do_not_panic() {
    let params = Params::default();
    let mut fire = Fire::new(1);
    for (w, h) in [
        (0, 0),
        (1, 1),
        (0, 6),
        (6, 0),
        (1, 2),
        (2, 1),
        (3, 200),
        (300, 2),
        (5, 5),
    ] {
        let mut frame = Frame::new(w, h);
        fire.render(&mut frame);
        fire.step(0.2, &params);
        fire.render(&mut frame);
    }
    for dt in [0.0, -1.0, f32::NAN, 1e9] {
        fire.step(dt, &params);
    }
    fire.render(&mut Frame::new(4, 4));
}

#[test]
fn no_fuel_is_dimmer_than_a_full_fire() {
    let mean = |intensity: f32| {
        let params = Params {
            intensity,
            ..Params::default()
        };
        let mut fire = Fire::new(3);
        let mut frame = Frame::new(48, 32);
        fire.render(&mut frame);
        burn(&mut fire, 3.0, &params);
        let mut total = 0.0;
        for _ in 0..30 {
            burn(&mut fire, 0.1, &params);
            fire.render(&mut frame);
            total += brightness(&frame);
        }
        total / 30.0
    };
    let (embers, roaring) = (mean(0.0), mean(1.0));
    assert!(roaring > 2.0, "a full fire is bright: {roaring}");
    assert!(
        embers < 0.5 * roaring,
        "intensity 0 gives {embers}, intensity 1 gives {roaring}"
    );
}

#[test]
fn the_fire_grows_into_a_wider_spread() {
    let narrow = Params {
        spread: 0.0,
        ..Params::default()
    };
    let wide = Params {
        spread: 1.0,
        ..narrow
    };
    let mut fire = Fire::new(6);
    let mut frame = Frame::new(160, 60);
    fire.render(&mut frame);
    let before = width_after(&mut fire, &mut frame, 5.0, &narrow);
    let start = fire.extent().0;
    burn(&mut fire, 0.5, &wide);
    let next = fire.extent().0;
    let late = width_after(&mut fire, &mut frame, 9.0, &wide);
    let end = fire.extent().0;
    assert!(before > 0.05, "a compact fire still burns: {before}");
    assert!(late > 0.6, "a wide fire spans most of the window: {late}");
    assert!(late > 1.8 * before, "{before} then {late}");
    assert!(
        next < start + 0.25 * (end - start),
        "the fire grows rather than jumps: {start} m, then {next} m, then {end} m"
    );
}

/// Pixels of `after` that differ from `before` by a clear step in some channel.
fn jumped(before: &Frame, after: &Frame) -> usize {
    let pairs = before.pixels().iter().zip(after.pixels());
    pairs
        .filter(|(a, b)| a.iter().zip(b.iter()).any(|(&x, &y)| x.abs_diff(y) >= 32))
        .count()
}

/// A second spread change that comes while the first still fades, the same way or
/// back, changes nothing in the picture at once.
#[test]
fn spread_changes_mid_fade_do_not_jump() {
    let at = |spread| Params {
        spread,
        sparks: 0.0,
        ..Params::default()
    };
    for (first, second) in [(0.6, 0.5), (0.5, 0.6), (0.6, 0.8)] {
        for seed in [2, 3] {
            let mut fire = Fire::new(seed);
            let mut frame = Frame::new(120, 80);
            fire.render(&mut frame);
            burn(&mut fire, 10.0, &at(0.7));
            // The fire draws back at 0.15 spread per second, then the bed fades. The
            // second change comes a third of the way into that fade.
            burn(&mut fire, (0.7 - first) / 0.15 + 0.33, &at(first));
            fire.render(&mut frame);
            let before = frame.clone();
            fire.step(0.0, &at(second));
            fire.render(&mut frame);
            assert_eq!(
                jumped(&before, &frame),
                0,
                "seed {seed}, {first} then {second}: the hearth jumped"
            );
        }
    }
}

/// How far the flames' light draws toward the middle as it rises, as a share of the
/// fire's half width: the light-weighted mean distance from the middle at the flames'
/// roots, less that higher up, over `seconds` of a fire at `params`.
fn gathering(fire: &mut Fire, seconds: f32, params: &Params) -> f32 {
    let (reach, bed) = fire.extent();
    // The light times its distance from the middle, and the light, low and high.
    let mut sums = [[0.0; 2]; 2];
    for _ in 0..(seconds / 0.1).round() as usize {
        burn(fire, 0.1, params);
        for i in 0..80 {
            let x = reach * ((i as f32 + 0.5) / 40.0 - 1.0);
            for j in 1..=15 {
                let z = 0.02 * j as f32;
                let light = fire.gas(x, bed.end + z).light;
                let band = &mut sums[usize::from(z > 0.1)];
                band[0] += light * x.abs();
                band[1] += light;
            }
        }
    }
    let [low, high] = sums.map(|[moment, light]| moment / f32::max(light, 1e-9));
    (low - high) / reach
}

/// The flames of a fire of `seed` 0.2 m above its bed, a point every centimeter, a few times
/// a second: at how many points one burns, and at how many of those it is over 0.15 m wide.
fn broad_flames(seed: u64) -> (usize, usize) {
    let params = Params::default();
    let mut fire = Fire::new(seed);
    fire.render(&mut Frame::new(120, 80));
    burn(&mut fire, OPENING, &params);
    let (reach, bed) = fire.extent();
    let across = (2.0 * reach / 0.01) as usize;
    let (mut lit, mut broad) = (0, 0);
    for _ in 0..32 {
        burn(&mut fire, 0.25, &params);
        let burns = |i| fire.gas(0.01 * i as f32 - reach, bed.end + 0.2).light > 0.12;
        let points: Vec<bool> = (0..across).map(burns).collect();
        for flame in points.split(|&burns| !burns) {
            lit += flame.len();
            broad += if flame.len() > 15 { flame.len() } else { 0 };
        }
    }
    (lit, broad)
}

/// Broad flames part into tongues on their way up. Where nothing parts them, over half of the
/// flame at this height stands in smooth curtains.
#[test]
fn a_broad_flame_parts_into_tongues() {
    let flames: Vec<(usize, usize)> = std::thread::scope(|s| {
        let fires: Vec<_> = (1..=16).map(|n| s.spawn(move || broad_flames(n))).collect();
        fires.into_iter().map(|f| f.join().unwrap()).collect()
    });
    let lit: usize = flames.iter().map(|f| f.0).sum();
    let broad: usize = flames.iter().map(|f| f.1).sum();
    assert!(lit > 2000, "hardly a flame reaches 0.2 m: {lit} points");
    let share = broad as f32 / lit as f32;
    assert!(share < 0.42, "{share} of the flames stand in curtains");
}

/// A narrow chimney gathers the flames toward the middle: their light rises closer
/// to it than under a throat as wide as the hearth. One hearth over a few seconds is
/// one draw of a chaotic flow, and each platform's maths library rounds `exp` and
/// `powf` its own way, so each platform draws its own. Six hearths average it out.
#[test]
fn a_narrow_chimney_gathers_the_flames() {
    let gathered = |seed: u64, chimney: f32| {
        let params = Params {
            chimney,
            sparks: 0.0,
            ..Params::default()
        };
        let mut fire = Fire::new(seed);
        fire.render(&mut Frame::new(160, 60));
        burn(&mut fire, OPENING, &params);
        gathering(&mut fire, 6.0, &params)
    };
    let [narrow, wide] = std::thread::scope(|scope| {
        let runs = [0.0, 1.0].map(|chimney| {
            [1, 2, 3, 4, 5, 6].map(|seed| scope.spawn(move || gathered(seed, chimney)))
        });
        runs.map(|hearths| hearths.map(|run| run.join().unwrap()).iter().sum::<f32>() / 6.0)
    });
    assert!(
        narrow > wide + 0.005,
        "over six hearths, the flames' light draws in by {narrow} of the half width at \
         chimney 0, {wide} at 1"
    );
}

/// Hot gas leaves the top of the picture through the chimney's throat only: the
/// rest of the top is closed.
#[test]
fn hot_gas_leaves_through_the_throat() {
    let params = Params {
        spread: 1.0,
        chimney: 0.0,
        ..Params::default()
    };
    let (width, height) = (160, 60);
    let mut fire = Fire::new(2);
    fire.render(&mut Frame::new(width, height));
    burn(&mut fire, 2.0, &params);
    // The narrowest throat spans a tenth of the grid's width over the middle, and
    // the grid runs 0.15 m past each side of the frame.
    let half = 0.5 * VIEW_HEIGHT * width as f32 / height as f32 + 0.15;
    let throat = 0.1 * half;
    let (mut through, mut beside) = (0.0, 0.0);
    for _ in 0..30 {
        burn(&mut fire, 0.1, &params);
        for i in 0..200 {
            let x = half * ((i as f32 + 0.5) / 100.0 - 1.0);
            let out = fire.gas(x, VIEW_HEIGHT).rise.max(0.0);
            if x.abs() < 0.8 * throat {
                through += out;
            } else if x.abs() > 1.2 * throat {
                beside += out;
            }
        }
    }
    assert!(through > 0.0, "nothing leaves through the throat");
    assert!(
        beside < 0.01 * through,
        "{beside} leaves beside the throat, {through} through it"
    );
}

#[test]
fn a_spread_change_right_after_a_resize_keeps_burning() {
    let mut fire = Fire::new(2);
    fire.render(&mut Frame::new(320, 200));
    burn(&mut fire, FRAME, &Params::default());
    fire.render(&mut Frame::new(80, 48));
    let narrower = Params {
        spread: Params::default().spread - 0.1,
        ..Params::default()
    };
    burn(&mut fire, 1.0, &narrower);
}

/// Brightest code value in the bottom quarter of column `x`, where the bed lies.
fn bed_glow(frame: &Frame, x: usize) -> u8 {
    (3 * frame.height() / 4..frame.height())
        .flat_map(|y| frame.row(y)[x])
        .max()
        .unwrap_or(0)
}

/// A fire of `seed` that has opened, in a frame of `w` by `h`. It opens in a small
/// frame, which keeps the tests quick, and then takes the larger size.
fn opened(seed: u64, w: usize, h: usize) -> (Fire, Frame) {
    let mut fire = Fire::new(seed);
    fire.render(&mut Frame::new(48, 32));
    burn(&mut fire, OPENING, &Params::default());
    let mut frame = Frame::new(w, h);
    fire.render(&mut frame);
    (fire, frame)
}

/// By default the bed of embers runs from the left edge of the window to the right,
/// also in an ultrawide window, once the fire has opened.
#[test]
fn the_bed_spans_an_ultrawide_window() {
    for (w, h) in [(430, 180), (600, 160)] {
        let (mut fire, mut frame) = opened(4, w, h);
        burn(&mut fire, 0.5, &Params::default());
        fire.render(&mut frame);
        let mut glow: Vec<u8> = (0..w).map(|x| bed_glow(&frame, x)).collect();
        let edges = [glow[0], glow[w - 1]];
        glow.sort_unstable();
        let typical = glow[w / 2];
        assert!(
            edges
                .iter()
                .all(|&e| 2 * u16::from(e) >= u16::from(typical)),
            "{w}x{h}: the bed glows {edges:?} at the edges and {typical} in a typical column"
        );
    }
}

/// Below the bed the hearth floor runs to the bottom edge of the window and catches
/// the fire's light less and less with distance. The light carries from the bed onto
/// the floor: from the bed's last row down, no row is much darker than the row
/// above. The bottom edge is dimmer than the floor at the bed, and still catches some.
#[test]
fn the_floor_fades_toward_the_viewer() {
    for (w, h) in [(320, 200), (430, 180)] {
        let (mut fire, mut frame) = opened(4, w, h);
        burn(&mut fire, 1.0, &Params::default());
        let floor = (fire.extent().1.start / VIEW_HEIGHT * h as f32).round() as usize;
        let mut rows = vec![0.0; floor + 1];
        for _ in 0..10 {
            burn(&mut fire, 0.1, &Params::default());
            fire.render(&mut frame);
            for (k, row) in rows.iter_mut().enumerate() {
                let pixels = frame.row(h - 1 - floor + k).iter();
                *row += pixels.flatten().map(|&c| f64::from(c)).sum::<f64>();
            }
        }
        let falls = rows.windows(2).all(|pair| pair[1] > 0.65 * pair[0]);
        assert!(falls, "{w}x{h}: the light drops off, rows {rows:?}");
        let (near, far) = (rows[1], rows[floor]);
        assert!(
            far < 0.6 * near,
            "{w}x{h}: the floor does not fade, rows {rows:?}"
        );
        assert!(
            far > 0.15 * near,
            "{w}x{h}: the floor goes dark, rows {rows:?}"
        );
    }
}

fn with_sparks(sparks: f32) -> Params {
    Params {
        sparks,
        ..Params::default()
    }
}

/// Sparks only add light to the picture, and once the control is at 0 and the
/// last spark has gone out, the frame is the frame of a fire that never threw one.
#[test]
fn sparks_add_light_and_go_out() {
    let (mut plain, mut sparked) = (Fire::new(4), Fire::new(4));
    let (mut a, mut b) = (Frame::new(48, 32), Frame::new(48, 32));
    plain.render(&mut a);
    sparked.render(&mut b);
    let mut brighter = 0;
    for _ in 0..40 {
        burn(&mut plain, 0.1, &with_sparks(0.0));
        burn(&mut sparked, 0.1, &with_sparks(1.0));
        plain.render(&mut a);
        sparked.render(&mut b);
        assert_eq!(plain.sparks(), 0, "a fire at sparks 0 throws none");
        let pairs = a.pixels().iter().zip(b.pixels());
        for (dark, lit) in pairs.flat_map(|(p, q)| p.iter().zip(q)) {
            assert!(lit >= dark, "a spark took light away");
            brighter += usize::from(lit > dark);
        }
    }
    assert!(brighter > 0, "no spark showed");
    let mut seconds = 0.0;
    while sparked.sparks() > 0 && seconds < 30.0 {
        burn(&mut plain, 0.1, &with_sparks(0.0));
        burn(&mut sparked, 0.1, &with_sparks(0.0));
        seconds += 0.1;
    }
    assert_eq!(sparked.sparks(), 0, "sparks still fly after {seconds} s");
    burn(&mut plain, 0.1, &with_sparks(0.0));
    burn(&mut sparked, 0.1, &with_sparks(0.0));
    plain.render(&mut a);
    sparked.render(&mut b);
    assert_eq!(a, b, "the picture differs once the sparks are out");
}

/// The control sets how many sparks fly, and over a long burn at its top they die
/// as fast as the fire throws them, so their number levels off.
#[test]
fn more_sparks_fly_at_a_higher_setting_and_their_number_levels_off() {
    let counts = |sparks: f32| {
        let mut fire = Fire::new(8);
        fire.render(&mut Frame::new(64, 40));
        burn(&mut fire, 2.0, &with_sparks(sparks));
        (0..300)
            .map(|_| {
                burn(&mut fire, 0.1, &with_sparks(sparks));
                fire.sparks()
            })
            .collect::<Vec<_>>()
    };
    let mean = |c: &[usize]| c.iter().sum::<usize>() as f64 / c.len() as f64;
    let (few, many) = (counts(Params::default().sparks), counts(1.0));
    assert!(
        mean(&few) > 0.2,
        "the default throws sparks: {}",
        mean(&few)
    );
    assert!(
        mean(&many) > 3.0 * mean(&few),
        "the default gives {}, 1 gives {}",
        mean(&few),
        mean(&many)
    );
    // The top is a lively stream, not a storm: about 27 in the air here, where the
    // busier top it replaced kept about 50.
    assert!(
        mean(&many) < 38.0,
        "1 keeps {} sparks in the air",
        mean(&many)
    );
    let (early, late) = (mean(&many[..100]), mean(&many[200..]));
    assert!(
        late < 2.0 * early && early < 2.0 * late,
        "the number of sparks drifts: {early} then {late}"
    );
    assert!(many.iter().all(|&n| n < 200), "{:?}", many.iter().max());
}
