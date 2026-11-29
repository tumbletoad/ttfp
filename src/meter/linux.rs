//! Readings on Linux, from files any user may read: the battery while no external supply
//! is online, AMD graphics from amdgpu's hwmon, and the processor load from
//! `/proc/stat`. The processor package comes from powercap, which only root may read
//! unless the owner has granted more. NVIDIA cards would need NVML, which TTFP does not
//! load on Linux.

use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::time::Instant;

use super::{Missing, Reading, Sample};

const AMD: &str = "0x1002";
const NVIDIA: &str = "0x10de";

pub struct Source {
    /// Where `/sys` and `/proc` are found: `/`, or a test's own tree.
    root: PathBuf,
    /// The processors' busy and total time at the last sample.
    stat: Option<(u64, u64)>,
    /// The energy of each processor package at the last sample, and when.
    energy: Option<(Instant, Vec<u64>)>,
}

impl Source {
    pub fn new() -> Source {
        Source::at("/")
    }

    fn at(root: impl Into<PathBuf>) -> Source {
        Source {
            root: root.into(),
            stat: None,
            energy: None,
        }
    }

    pub fn sample(&mut self) -> Sample {
        let graphics = Graphics::find(&self.root.join("sys/class/drm"));
        Sample {
            system: battery(&self.root.join("sys/class/power_supply")),
            package: self.package(),
            cards: graphics.watts,
            cpu: self.cpu(),
            gpu: graphics.load,
            process: Err(Missing::Waiting),
        }
    }

    /// How busy the processors were since the last call, from `/proc/stat`.
    fn cpu(&mut self) -> Reading {
        let Ok(stat) = text(&self.root.join("proc/stat")) else {
            return Err(Missing::NoCounter);
        };
        let line = stat.lines().next().unwrap_or("");
        let times: Vec<u64> = line
            .strip_prefix("cpu ")
            .unwrap_or("")
            .split_whitespace()
            .take(8)
            .filter_map(|t| t.parse().ok())
            .collect();
        if times.len() < 5 {
            return Err(Missing::NoCounter);
        }
        // user, nice, system, idle, iowait, irq, softirq, steal: idle and iowait wait.
        let total: u64 = times.iter().sum();
        let busy = total - times[3] - times[4];
        match self.stat.replace((busy, total)) {
            Some((b, t)) if total > t => Ok(busy.saturating_sub(b) as f32 / (total - t) as f32),
            Some(_) => Err(Missing::NoCounter),
            None => Err(Missing::Waiting),
        }
    }

    /// The processor packages' mean power since the last call, from powercap's zones
    /// named `package-N`.
    fn package(&mut self) -> Reading {
        let zones = self.root.join("sys/class/powercap");
        let mut packages: Vec<PathBuf> = fs::read_dir(zones)
            .into_iter()
            .flatten()
            .flatten()
            .map(|entry| entry.path())
            .filter(|zone| text(&zone.join("name")).is_ok_and(|n| n.starts_with("package-")))
            .collect();
        packages.sort();
        if packages.is_empty() {
            return Err(Missing::NoCounter);
        }
        let mut energy = Vec::new();
        let mut ranges = Vec::new();
        for zone in &packages {
            match text(&zone.join("energy_uj")) {
                Ok(e) => energy.push(e.parse::<u64>().map_err(|_| Missing::NoCounter)?),
                Err(error) if error.kind() == ErrorKind::PermissionDenied => {
                    return Err(Missing::RootOnly);
                }
                Err(_) => return Err(Missing::NoCounter),
            }
            ranges.push(number(&zone.join("max_energy_range_uj")).unwrap_or(0.0) as u64);
        }
        let now = Instant::now();
        let Some((then, last)) = self.energy.replace((now, energy.clone())) else {
            return Err(Missing::Waiting);
        };
        if last.len() != energy.len() {
            return Err(Missing::Waiting);
        }
        // A counter wraps around at its range.
        let microjoules: u64 = (energy.iter().zip(&last).zip(&ranges))
            .map(|((&e, &l), &range)| if e >= l { e - l } else { e + range - l })
            .sum();
        Ok(microjoules as f32 / 1e6 / (now - then).as_secs_f32().max(1e-3))
    }
}

/// The machine's power from its batteries while they feed it alone: every external
/// supply listed says it is offline. With no external supply listed, or one that does not
/// say, it is not known, and the parts stand in.
fn battery(supplies: &Path) -> Reading {
    let mut watts = None;
    let mut external = false;
    for entry in fs::read_dir(supplies).into_iter().flatten().flatten() {
        let supply = entry.path();
        let file = |name: &str| text(&supply.join(name));
        // A mouse or a headset reports its own battery, with the scope of a device.
        if file("scope").is_ok_and(|s| s == "Device") {
            continue;
        }
        if file("type").is_ok_and(|t| t == "Battery") {
            if file("status").is_ok_and(|s| s == "Discharging") {
                let power = number(&supply.join("power_now")).map(|uw| uw / 1e6);
                let product = || {
                    let current = number(&supply.join("current_now"))?;
                    Some(current * number(&supply.join("voltage_now"))? / 1e12)
                };
                if let Some(w) = power.or_else(product).filter(|&w| w > 0.0) {
                    *watts.get_or_insert(0.0) += w as f32;
                }
            }
        } else {
            external = true;
            if file("online").map_or(true, |online| online != "0") {
                return Err(Missing::NoCounter);
            }
        }
    }
    match (external, watts) {
        (true, Some(watts)) => Ok(watts),
        _ => Err(Missing::NoCounter),
    }
}

/// The graphics the drm cards give.
struct Graphics {
    /// The discrete AMD cards' power together.
    watts: Reading,
    /// The busiest AMD graphics, discrete or not.
    load: Reading,
}

impl Graphics {
    fn find(drm: &Path) -> Graphics {
        let (mut watts, mut load, mut nvidia) = (None, None::<f32>, false);
        for entry in fs::read_dir(drm).into_iter().flatten().flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            let card = name.strip_prefix("card");
            if !card.is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())) {
                continue;
            }
            let device = entry.path().join("device");
            match text(&device.join("vendor")).as_deref() {
                Ok(NVIDIA) => nvidia = true,
                Ok(AMD) => {
                    if let Some(busy) = number(&device.join("gpu_busy_percent")) {
                        load = Some(load.unwrap_or(0.0).max(busy as f32 / 100.0));
                    }
                    if let Some(w) = amdgpu_watts(&device) {
                        *watts.get_or_insert(0.0) += w;
                    }
                }
                _ => {}
            }
        }
        let missing = if nvidia {
            Missing::NotRead
        } else {
            Missing::NoCounter
        };
        Graphics {
            watts: watts.ok_or(missing),
            load: load.ok_or(missing),
        }
    }
}

/// The power of a discrete AMD card from amdgpu's hwmon. On an APU the same file holds
/// the processor too, which the package already counts, so an APU gives none: only an
/// APU has `in1_input`, the north bridge's voltage.
fn amdgpu_watts(device: &Path) -> Option<f32> {
    let hwmon = fs::read_dir(device.join("hwmon"))
        .ok()?
        .flatten()
        .map(|entry| entry.path())
        .find(|dir| text(&dir.join("name")).is_ok_and(|n| n == "amdgpu"))?;
    if hwmon.join("in1_input").exists() {
        return None;
    }
    let microwatts =
        number(&hwmon.join("power1_average")).or_else(|| number(&hwmon.join("power1_input")))?;
    Some((microwatts / 1e6) as f32)
}

fn text(path: &Path) -> io::Result<String> {
    Ok(fs::read_to_string(path)?.trim().to_string())
}

fn number(path: &Path) -> Option<f64> {
    text(path).ok()?.parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A tree of files under the system's temporary folder, gone with the value.
    struct Tree(PathBuf);

    impl Tree {
        fn new(name: &str) -> Tree {
            let root = std::env::temp_dir().join(format!("ttfp-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&root);
            Tree(root)
        }

        fn file(&self, path: &str, text: &str) -> &Tree {
            let path = self.0.join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, format!("{text}\n")).unwrap();
            self
        }
    }

    impl Drop for Tree {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    const SUPPLY: &str = "sys/class/power_supply";

    fn battery_of(tree: &Tree) -> Reading {
        battery(&tree.0.join(SUPPLY))
    }

    /// The battery stands for the whole machine only while every external supply says
    /// it is offline, and a mouse's battery is not the machine's.
    #[test]
    fn the_battery_counts_only_while_nothing_else_feeds_the_machine() {
        let tree = Tree::new("battery");
        tree.file(&format!("{SUPPLY}/BAT0/type"), "Battery")
            .file(&format!("{SUPPLY}/BAT0/status"), "Discharging")
            .file(&format!("{SUPPLY}/BAT0/power_now"), "11500000");
        assert_eq!(
            battery_of(&tree),
            Err(Missing::NoCounter),
            "no supply listed"
        );
        tree.file(&format!("{SUPPLY}/AC/type"), "Mains")
            .file(&format!("{SUPPLY}/AC/online"), "0")
            .file(&format!("{SUPPLY}/mouse/type"), "Battery")
            .file(&format!("{SUPPLY}/mouse/scope"), "Device")
            .file(&format!("{SUPPLY}/mouse/status"), "Discharging")
            .file(&format!("{SUPPLY}/mouse/power_now"), "50000");
        assert_eq!(battery_of(&tree), Ok(11.5));
        tree.file(&format!("{SUPPLY}/ucsi/type"), "USB");
        assert_eq!(
            battery_of(&tree),
            Err(Missing::NoCounter),
            "a supply that does not say"
        );
        tree.file(&format!("{SUPPLY}/ucsi/online"), "1");
        assert_eq!(battery_of(&tree), Err(Missing::NoCounter), "plugged in");
        tree.file(&format!("{SUPPLY}/ucsi/online"), "0")
            .file(&format!("{SUPPLY}/BAT1/type"), "Battery")
            .file(&format!("{SUPPLY}/BAT1/status"), "Discharging")
            .file(&format!("{SUPPLY}/BAT1/current_now"), "1000000")
            .file(&format!("{SUPPLY}/BAT1/voltage_now"), "12000000");
        assert_eq!(battery_of(&tree), Ok(23.5), "two batteries");
    }

    /// A discrete AMD card's power counts, an APU's does not: it holds the processor,
    /// which the package already counts.
    #[test]
    fn an_apu_adds_no_power_but_a_card_does() {
        let tree = Tree::new("amdgpu");
        let apu = "sys/class/drm/card0/device";
        tree.file(&format!("{apu}/vendor"), AMD)
            .file(&format!("{apu}/gpu_busy_percent"), "40")
            .file(&format!("{apu}/hwmon/hwmon3/name"), "amdgpu")
            .file(&format!("{apu}/hwmon/hwmon3/in1_input"), "900")
            .file(&format!("{apu}/hwmon/hwmon3/power1_input"), "30000000")
            .file("sys/class/drm/card0-eDP-1/device/vendor", AMD);
        let graphics = Graphics::find(&tree.0.join("sys/class/drm"));
        assert_eq!(graphics.watts, Err(Missing::NoCounter));
        assert_eq!(graphics.load, Ok(0.4));

        let card = "sys/class/drm/card1/device";
        tree.file(&format!("{card}/vendor"), AMD)
            .file(&format!("{card}/gpu_busy_percent"), "7")
            .file(&format!("{card}/hwmon/hwmon4/name"), "amdgpu")
            .file(&format!("{card}/hwmon/hwmon4/power1_average"), "45000000");
        let graphics = Graphics::find(&tree.0.join("sys/class/drm"));
        assert_eq!(graphics.watts, Ok(45.0));
        assert_eq!(graphics.load, Ok(0.4), "the busiest");
    }

    #[test]
    fn an_nvidia_card_is_named_as_not_read() {
        let tree = Tree::new("nvidia");
        tree.file("sys/class/drm/card0/device/vendor", NVIDIA);
        let graphics = Graphics::find(&tree.0.join("sys/class/drm"));
        assert_eq!(graphics.watts, Err(Missing::NotRead));
        assert_eq!(graphics.load, Err(Missing::NotRead));
    }

    #[test]
    fn the_processor_load_comes_from_proc_stat() {
        let tree = Tree::new("stat");
        let mut source = Source::at(&tree.0);
        tree.file(
            "proc/stat",
            "cpu  100 0 100 700 100 0 0 0 0 0\ncpu0 1 2 3 4 5",
        );
        assert_eq!(source.cpu(), Err(Missing::Waiting));
        tree.file("proc/stat", "cpu  150 0 150 800 100 0 0 0 0 0");
        assert_eq!(source.cpu(), Ok(0.5));
    }

    #[test]
    fn the_package_waits_for_a_second_reading_and_wraps() {
        let tree = Tree::new("powercap");
        let mut source = Source::at(&tree.0);
        assert_eq!(source.package(), Err(Missing::NoCounter));
        let zone = "sys/class/powercap/intel-rapl:0";
        tree.file(&format!("{zone}/name"), "package-0")
            .file(&format!("{zone}/max_energy_range_uj"), "1000000000")
            .file(&format!("{zone}/energy_uj"), "999000000")
            .file("sys/class/powercap/intel-rapl:0:0/name", "core");
        assert_eq!(source.package(), Err(Missing::Waiting));
        tree.file(&format!("{zone}/energy_uj"), "1000000");
        let watts = source.package().unwrap();
        assert!(watts > 0.0, "{watts}");
    }
}
