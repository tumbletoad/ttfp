//! What the terminal half and the frame dumps rely on from the fire.

use ttfp::fire::Fire;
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

fn frames(seed: u64, count: usize) -> Vec<Frame> {
    let mut fire = Fire::new(seed);
    let mut frame = Frame::new(48, 32);
    fire.render(&mut frame);
    burn(&mut fire, 2.0, &Params::default());
    (0..count)
        .map(|_| {
            fire.step(FRAME, &Params::default());
            fire.render(&mut frame);
            frame.clone()
        })
        .collect()
}

#[test]
fn a_seed_repeats_its_fire() {
    let first = frames(42, 5);
    assert!(first.iter().all(|f| brightness(f) > 0.0), "the fire burns");
    assert_eq!(first, frames(42, 5));
    assert_ne!(first, frames(43, 5));
}

#[test]
fn a_new_size_continues_the_fire() {
    let params = Params::default();
    let mut fire = Fire::new(7);
    let mut small = Frame::new(48, 32);
    fire.render(&mut small);
    burn(&mut fire, 3.0, &params);
    fire.render(&mut small);

    let mut large = Frame::new(96, 54);
    fire.render(&mut large);
    let (before, after) = (brightness(&small), brightness(&large));
    assert!(before > 1.0, "the fire burns before the resize: {before}");
    assert!(
        after > 0.4 * before,
        "the fire still burns after the resize: {before} then {after}"
    );

    let mut fresh = Frame::new(96, 54);
    Fire::new(7).render(&mut fresh);
    assert!(brightness(&fresh) < 0.1 * after, "a new fire starts cold");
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
