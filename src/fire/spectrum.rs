//! The color of the light a flame gives off: Planck spectrum to CIE XYZ to linear sRGB.

/// The hottest temperature the soot table covers, in kelvin.
pub(crate) const MAX_TEMP: f32 = 2600.0;

/// Second radiation constant h c / k, in meter kelvin.
const C2: f64 = 1.438_777e-2;

/// Soot emits more at short wavelengths than a blackbody: emissivity goes as
/// wavelength to the power of minus this (Hottel and Broughton).
const SOOT_ALPHA: f64 = 1.39;

/// Linear sRGB of glowing soot, for temperatures evenly spaced from 0 K to `MAX_TEMP`.
/// Soot at 1500 K has luminance 1.
pub(crate) fn soot_table(len: usize) -> Vec<[f32; 3]> {
    let scale = 1.0 / luminance(soot(1500.0));
    (0..len)
        .map(|i| {
            let rgb = soot(i as f64 * f64::from(MAX_TEMP) / (len - 1) as f64);
            rgb.map(|c| (c * scale) as f32)
        })
        .collect()
}

/// Linear sRGB of the flame front, where CH and C2 radicals glow blue and green
/// before soot forms. The brightest channel is 1.
pub(crate) fn flame_front() -> [f32; 3] {
    let rgb = to_srgb(add(scale(cmf(431.0), 1.0), scale(cmf(516.0), 0.5)));
    let max = rgb.iter().cloned().fold(0.0, f64::max);
    rgb.map(|c| (c / max) as f32)
}

fn soot(kelvin: f64) -> [f64; 3] {
    let mut xyz = [0.0; 3];
    for nm in (380..=780).step_by(5) {
        let meters = f64::from(nm) * 1e-9;
        let planck = meters.powi(-5) / ((C2 / (meters * kelvin)).exp() - 1.0);
        let emissivity = (meters * 1e6).powf(-SOOT_ALPHA);
        xyz = add(xyz, scale(cmf(f64::from(nm)), planck * emissivity));
    }
    to_srgb(xyz)
}

/// CIE 1931 2° color matching functions, multi-lobe fit by Wyman, Sloan and Shirley (2013).
fn cmf(nm: f64) -> [f64; 3] {
    let lobe = |mu: f64, below: f64, above: f64| {
        let t = (nm - mu) / if nm < mu { below } else { above };
        (-0.5 * t * t).exp()
    };
    [
        1.056 * lobe(599.8, 37.9, 31.0) + 0.362 * lobe(442.0, 16.0, 26.7)
            - 0.065 * lobe(501.1, 20.4, 26.2),
        0.821 * lobe(568.8, 46.9, 40.5) + 0.286 * lobe(530.9, 16.3, 31.1),
        1.217 * lobe(437.0, 11.8, 36.0) + 0.681 * lobe(459.0, 26.0, 13.8),
    ]
}

/// XYZ to linear sRGB (D65). Colors outside the gamut lose the negative part.
fn to_srgb([x, y, z]: [f64; 3]) -> [f64; 3] {
    [
        3.2406 * x - 1.5372 * y - 0.4986 * z,
        -0.9689 * x + 1.8758 * y + 0.0415 * z,
        0.0557 * x - 0.2040 * y + 1.0570 * z,
    ]
    .map(|c| c.max(0.0))
}

fn luminance([r, g, b]: [f64; 3]) -> f64 {
    0.2126 * r + 0.7152 * g + 0.0722 * b
}

fn add(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

fn scale(a: [f64; 3], s: f64) -> [f64; 3] {
    a.map(|c| c * s)
}
