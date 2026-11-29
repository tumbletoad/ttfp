//! Power on Linux, from files any user may read: the battery while no external supply is
//! online, and discrete AMD cards from amdgpu's hwmon. The processor package comes from
//! powercap, which only root may read unless the owner has granted more. NVIDIA cards
//! would need NVML, which TTFP does not load on Linux.

use std::collections::BTreeMap;
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::time::Instant;

use super::{Missing, Reading, Sample};

const AMD: &str = "0x1002";
const NVIDIA: &str = "0x10de";

pub struct Source {
    /// Where `/sys` is found: `/`, or a test's own tree.
    root: PathBuf,
    /// One energy counter for each processor package, chosen at the first sample, or why
    /// there is none.
    packages: Option<Result<Vec<Zone>, Missing>>,
    /// When the counters were last read.
    read: Option<Instant>,
}

impl Source {
    pub fn new() -> Source {
        Source::at("/")
    }

    fn at(root: impl Into<PathBuf>) -> Source {
        Source {
            root: root.into(),
            packages: None,
            read: None,
        }
    }

    /// The cards are read only while the battery does not give the whole machine:
    /// reading a laptop's card can wake it.
    pub fn sample(&mut self) -> Sample {
        let system = battery(&self.root.join("sys/class/power_supply"));
        Sample {
            system,
            package: self.package(Instant::now()),
            cards: match system {
                Ok(_) => Err(Missing::NoCounter),
                Err(_) => cards(&self.root.join("sys/class/drm")),
            },
        }
    }

    /// The processor packages' mean power from the last call to `now`.
    fn package(&mut self, now: Instant) -> Reading {
        let powercap = self.root.join("sys/class/powercap");
        let zones = match self.packages.get_or_insert_with(|| packages(&powercap)) {
            Ok(zones) => zones,
            Err(why) => return Err(*why),
        };
        let energies = match zones
            .iter()
            .map(Zone::energy)
            .collect::<Result<Vec<_>, _>>()
        {
            Ok(energies) => energies,
            Err(why) => {
                zones.iter_mut().for_each(|zone| zone.last = None);
                self.read = None;
                return Err(why);
            }
        };
        let then = self.read.replace(now);
        let mut microjoules = Some(0u64);
        for (zone, energy) in zones.iter_mut().zip(energies) {
            let spent = zone
                .last
                .replace(energy)
                .and_then(|last| zone.spent(last, energy));
            microjoules = microjoules.zip(spent).map(|(sum, spent)| sum + spent);
        }
        match (then, microjoules) {
            (Some(then), Some(microjoules)) if now > then => {
                Ok(microjoules as f32 / 1e6 / (now - then).as_secs_f32())
            }
            (None, _) => Err(Missing::Waiting),
            _ => Err(Missing::NoCounter),
        }
    }
}

/// A powercap zone's energy counter.
struct Zone {
    energy: PathBuf,
    /// The counter wraps around to 0 past this many microjoules.
    range: u64,
    last: Option<u64>,
}

impl Zone {
    /// The zone at `path`, if its counter and its range can be read.
    fn open(path: &Path) -> Result<Zone, Missing> {
        let mut zone = Zone {
            energy: path.join("energy_uj"),
            range: 0,
            last: None,
        };
        zone.energy()?;
        zone.range = text(&path.join("max_energy_range_uj"))
            .ok()
            .and_then(|range| range.parse().ok())
            .filter(|&range| range > 0)
            .ok_or(Missing::NoCounter)?;
        Ok(zone)
    }

    fn energy(&self) -> Result<u64, Missing> {
        match text(&self.energy) {
            Ok(energy) => energy.parse().map_err(|_| Missing::NoCounter),
            Err(error) if error.kind() == ErrorKind::PermissionDenied => Err(Missing::RootOnly),
            Err(_) => Err(Missing::NoCounter),
        }
    }

    /// The microjoules spent from `last` to `now`, across a wrap. Values past the range
    /// give none.
    fn spent(&self, last: u64, now: u64) -> Option<u64> {
        if last > self.range || now > self.range {
            return None;
        }
        match now >= last {
            true => Some(now - last),
            false => (self.range - last).checked_add(now),
        }
    }
}

/// One readable counter for each processor package, from powercap's zones named
/// `package-N`. Intel can show one package through two interfaces, `intel-rapl` and
/// `intel-rapl-mmio`, under one name, so each name counts once. A package with no
/// readable counter leaves the sum without it, so then there is none.
fn packages(powercap: &Path) -> Result<Vec<Zone>, Missing> {
    let mut named: BTreeMap<String, Vec<PathBuf>> = BTreeMap::new();
    for entry in fs::read_dir(powercap).into_iter().flatten().flatten() {
        let zone = entry.path();
        if let Some(name) = text(&zone.join("name"))
            .ok()
            .filter(|n| n.starts_with("package-"))
        {
            named.entry(name).or_default().push(zone);
        }
    }
    if named.is_empty() {
        return Err(Missing::NoCounter);
    }
    named
        .into_values()
        .map(|mut paths| {
            paths.sort();
            let mut why = Missing::NoCounter;
            for path in paths {
                match Zone::open(&path) {
                    Ok(zone) => return Ok(zone),
                    Err(Missing::RootOnly) => why = Missing::RootOnly,
                    Err(_) => {}
                }
            }
            Err(why)
        })
        .collect()
}

/// The machine's power from its batteries while they feed it alone: every external
/// supply listed says it is offline, and every battery says it is idle or at what rate
/// it drains. Otherwise it is not known, and the parts stand in.
fn battery(supplies: &Path) -> Reading {
    let (mut watts, mut draining, mut external) = (0.0, false, false);
    for entry in fs::read_dir(supplies).into_iter().flatten().flatten() {
        let supply = entry.path();
        let file = |name: &str| text(&supply.join(name));
        // A mouse or a headset reports its own battery, with the scope of a device.
        if file("scope").is_ok_and(|s| s == "Device") {
            continue;
        }
        if file("type").is_ok_and(|t| t == "Battery") {
            match file("status").as_deref() {
                Ok("Discharging") => {
                    let power = number(&supply.join("power_now")).map(|uw| uw / 1e6);
                    let product = || {
                        let current = number(&supply.join("current_now"))?;
                        Some(current * number(&supply.join("voltage_now"))? / 1e12)
                    };
                    let Some(w) = power.or_else(product).filter(|&w| w > 0.0) else {
                        return Err(Missing::NoCounter);
                    };
                    (watts, draining) = (watts + w as f32, true);
                }
                Ok("Not charging" | "Full") => {}
                _ => return Err(Missing::NoCounter),
            }
        } else {
            external = true;
            if file("online").map_or(true, |online| online != "0") {
                return Err(Missing::NoCounter);
            }
        }
    }
    match external && draining {
        true => Ok(watts),
        false => Err(Missing::NoCounter),
    }
}

/// The discrete AMD cards' power together, from the drm cards.
fn cards(drm: &Path) -> Reading {
    let (mut watts, mut nvidia) = (None, false);
    for entry in fs::read_dir(drm).into_iter().flatten().flatten() {
        let name = entry.file_name();
        let card = name.to_string_lossy();
        let number = card.strip_prefix("card");
        if !number.is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())) {
            continue;
        }
        let device = entry.path().join("device");
        match text(&device.join("vendor")).as_deref() {
            Ok(NVIDIA) => nvidia = true,
            Ok(AMD) => {
                if let Some(w) = amdgpu_watts(&device) {
                    *watts.get_or_insert(0.0) += w;
                }
            }
            _ => {}
        }
    }
    match (watts, nvidia) {
        (Some(watts), _) => Ok(watts),
        (None, true) => Err(Missing::NotRead),
        (None, false) => Err(Missing::NoCounter),
    }
}

/// The power of a discrete AMD card from amdgpu's hwmon. On an APU the same file holds
/// the processor too, which the package already counts, so an APU gives none. amdgpu
/// shows `in1_input`, the north bridge's voltage, only on an APU, and that is what
/// keeps an APU out. A card counts only with `temp1_crit` as well, so one that shows
/// neither is not taken for discrete.
fn amdgpu_watts(device: &Path) -> Option<f32> {
    let hwmon = fs::read_dir(device.join("hwmon"))
        .ok()?
        .flatten()
        .map(|entry| entry.path())
        .find(|dir| text(&dir.join("name")).is_ok_and(|n| n == "amdgpu"))?;
    if !hwmon.join("temp1_crit").exists() || hwmon.join("in1_input").exists() {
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
    use std::time::Duration;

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

    /// A second draining battery with no readable rate leaves the machine's power
    /// unknown: the first alone would be part of it, named as the whole.
    #[test]
    fn every_draining_battery_must_give_its_rate() {
        let tree = Tree::new("batteries");
        tree.file(&format!("{SUPPLY}/AC/type"), "Mains")
            .file(&format!("{SUPPLY}/AC/online"), "0")
            .file(&format!("{SUPPLY}/BAT0/type"), "Battery")
            .file(&format!("{SUPPLY}/BAT0/status"), "Discharging")
            .file(&format!("{SUPPLY}/BAT0/power_now"), "12000000")
            .file(&format!("{SUPPLY}/BAT1/type"), "Battery")
            .file(&format!("{SUPPLY}/BAT1/status"), "Discharging");
        assert_eq!(battery_of(&tree), Err(Missing::NoCounter));
        tree.file(&format!("{SUPPLY}/BAT1/status"), "Not charging");
        assert_eq!(battery_of(&tree), Ok(12.0), "an idle battery adds nothing");
        tree.file(&format!("{SUPPLY}/BAT1/status"), "Unknown");
        assert_eq!(battery_of(&tree), Err(Missing::NoCounter), "unknown");
        fs::remove_file(tree.0.join(format!("{SUPPLY}/BAT1/status"))).unwrap();
        assert_eq!(battery_of(&tree), Err(Missing::NoCounter), "unreadable");
    }

    /// While the battery gives the whole machine the cards are not read, as reading one
    /// can wake it. Plugged in, they are.
    #[test]
    fn the_cards_are_read_only_when_the_battery_does_not_cover_them() {
        let tree = Tree::new("hybrid");
        let card = format!("{DRM}/card1/device");
        tree.file(&format!("{SUPPLY}/AC/type"), "Mains")
            .file(&format!("{SUPPLY}/AC/online"), "0")
            .file(&format!("{SUPPLY}/BAT0/type"), "Battery")
            .file(&format!("{SUPPLY}/BAT0/status"), "Discharging")
            .file(&format!("{SUPPLY}/BAT0/power_now"), "30000000")
            .file(&format!("{card}/vendor"), AMD)
            .file(&format!("{card}/hwmon/hwmon5/name"), "amdgpu")
            .file(&format!("{card}/hwmon/hwmon5/temp1_crit"), "100000")
            .file(&format!("{card}/hwmon/hwmon5/power1_average"), "8000000");
        let mut source = Source::at(&tree.0);
        let sample = source.sample();
        assert_eq!(
            (sample.system, sample.cards),
            (Ok(30.0), Err(Missing::NoCounter))
        );
        tree.file(&format!("{SUPPLY}/AC/online"), "1");
        let sample = source.sample();
        assert_eq!(
            (sample.system, sample.cards),
            (Err(Missing::NoCounter), Ok(8.0))
        );
    }

    const DRM: &str = "sys/class/drm";

    /// A discrete AMD card's power counts. An APU's does not, and neither does a card
    /// that is not known to be discrete: either may hold the processor, which the
    /// package already counts.
    #[test]
    fn only_a_discrete_amd_card_adds_its_power() {
        let tree = Tree::new("amdgpu");
        let apu = format!("{DRM}/card0/device");
        tree.file(&format!("{apu}/vendor"), AMD)
            .file(&format!("{apu}/hwmon/hwmon3/name"), "amdgpu")
            .file(&format!("{apu}/hwmon/hwmon3/in1_input"), "900")
            .file(&format!("{apu}/hwmon/hwmon3/power1_input"), "30000000")
            .file(&format!("{DRM}/card0-eDP-1/device/vendor"), AMD);
        assert_eq!(cards(&tree.0.join(DRM)), Err(Missing::NoCounter));

        let unknown = format!("{DRM}/card1/device");
        tree.file(&format!("{unknown}/vendor"), AMD)
            .file(&format!("{unknown}/hwmon/hwmon4/name"), "amdgpu")
            .file(
                &format!("{unknown}/hwmon/hwmon4/power1_average"),
                "20000000",
            );
        assert_eq!(cards(&tree.0.join(DRM)), Err(Missing::NoCounter));

        let card = format!("{DRM}/card2/device");
        tree.file(&format!("{card}/vendor"), AMD)
            .file(&format!("{card}/hwmon/hwmon5/name"), "amdgpu")
            .file(&format!("{card}/hwmon/hwmon5/temp1_crit"), "100000")
            .file(&format!("{card}/hwmon/hwmon5/power1_average"), "45000000");
        assert_eq!(cards(&tree.0.join(DRM)), Ok(45.0));
    }

    #[test]
    fn an_nvidia_card_is_named_as_not_read() {
        let tree = Tree::new("nvidia");
        tree.file(&format!("{DRM}/card0/device/vendor"), NVIDIA);
        assert_eq!(cards(&tree.0.join(DRM)), Err(Missing::NotRead));
    }

    const RAPL: &str = "sys/class/powercap/intel-rapl:0";
    const MMIO: &str = "sys/class/powercap/intel-rapl-mmio:0";

    /// A package zone with `energy` microjoules and a range of a thousand joules.
    fn zone(tree: &Tree, path: &str, energy: &str) {
        tree.file(&format!("{path}/name"), "package-0")
            .file(&format!("{path}/max_energy_range_uj"), "1000000000")
            .file(&format!("{path}/energy_uj"), energy);
    }

    /// The package's power waits for a second reading, and its counter wraps at its
    /// range.
    #[test]
    fn the_package_waits_for_a_second_reading_and_wraps() {
        let tree = Tree::new("powercap");
        let t = Instant::now();
        assert_eq!(Source::at(&tree.0).package(t), Err(Missing::NoCounter));
        let mut source = Source::at(&tree.0);
        zone(&tree, RAPL, "999000000");
        tree.file("sys/class/powercap/intel-rapl:0:0/name", "core");
        assert_eq!(source.package(t), Err(Missing::Waiting));
        tree.file(&format!("{RAPL}/energy_uj"), "1000000");
        assert_eq!(source.package(t + Duration::from_secs(2)), Ok(1.0));
    }

    /// One package seen through two interfaces counts once.
    #[test]
    fn a_package_counts_once() {
        let tree = Tree::new("mmio");
        zone(&tree, RAPL, "5000000");
        zone(&tree, MMIO, "5000000");
        let mut source = Source::at(&tree.0);
        let t = Instant::now();
        source.package(t).unwrap_err();
        zone(&tree, RAPL, "15000000");
        zone(&tree, MMIO, "15000000");
        assert_eq!(source.package(t + Duration::from_secs(1)), Ok(10.0));
    }

    /// A counter without a valid range gives no power, rather than a huge one.
    #[test]
    fn a_counter_needs_its_range() {
        let tree = Tree::new("range");
        zone(&tree, RAPL, "999000000");
        tree.file(&format!("{RAPL}/max_energy_range_uj"), "0");
        let mut source = Source::at(&tree.0);
        assert_eq!(source.package(Instant::now()), Err(Missing::NoCounter));

        let tree = Tree::new("past-range");
        zone(&tree, RAPL, "999000000");
        let mut source = Source::at(&tree.0);
        let t = Instant::now();
        source.package(t).unwrap_err();
        tree.file(&format!("{RAPL}/energy_uj"), "1000000001");
        assert_eq!(
            source.package(t + Duration::from_secs(1)),
            Err(Missing::NoCounter)
        );
    }
}
