//! Readings on Windows. Through PDH: the package channel of the Energy Meter, the
//! processor utility that Task Manager shows, and the load of every GPU engine. Through
//! NVML: the power of NVIDIA cards. And the battery, while it feeds the whole machine.
//! Each library is a system one, loaded when the meter first turns on.

use std::collections::HashMap;
use std::ffi::{CStr, c_void};
use std::mem::MaybeUninit;
use std::ptr::{null, null_mut};

use windows_sys::Win32::Foundation::HMODULE;
use windows_sys::Win32::System::LibraryLoader::{
    GetProcAddress, LOAD_LIBRARY_SEARCH_SYSTEM32, LoadLibraryExW,
};
use windows_sys::Win32::System::Performance::{
    PDH_CSTATUS_NEW_DATA, PDH_CSTATUS_VALID_DATA, PDH_FMT_COUNTERVALUE,
    PDH_FMT_COUNTERVALUE_ITEM_W, PDH_FMT_DOUBLE, PDH_HCOUNTER, PDH_HQUERY, PDH_MORE_DATA,
    PDH_RAW_COUNTER,
};

use super::{Missing, Reading, Sample};

/// The PDH format flag that lets a percentage pass 100, as one engine's share summed
/// over processes may.
const PDH_FMT_NOCAP100: u32 = 0x8000;
/// Picowatt-hours of the Energy Meter per millisecond of its clock, as watts.
const WATTS_PER_PWH_PER_MS: f64 = 3.6e-9 * 1e3;

pub struct Source {
    pdh: Option<Pdh>,
    nvml: Option<Nvml>,
    battery: Option<CallNtPowerInformation>,
    /// The package's energy and the Energy Meter's clock at the last sample.
    energy: Option<(i64, i64)>,
}

impl Source {
    pub fn new() -> Source {
        let powrprof = library("powrprof.dll");
        Source {
            pdh: Pdh::open(),
            nvml: Nvml::open(),
            battery: powrprof.and_then(|m| unsafe { function(m, c"CallNtPowerInformation") }),
            energy: None,
        }
    }

    pub fn sample(&mut self) -> Sample {
        let mut sample = Sample {
            system: self.battery.map_or(Err(Missing::NoCounter), battery),
            ..Sample::WAITING
        };
        match &mut self.pdh {
            Some(pdh) => {
                let (package, cpu, gpu) = pdh.sample(&mut self.energy);
                (sample.package, sample.cpu, sample.gpu) = (package, cpu, gpu);
            }
            None => {
                let none = Err(Missing::NoCounter);
                (sample.package, sample.cpu, sample.gpu) = (none, none, none);
            }
        }
        // A card is asked only when the battery does not give the whole machine: asking
        // can wake a laptop's sleeping card.
        sample.cards = match (&self.nvml, sample.system) {
            (_, Ok(_)) => Err(Missing::NoCounter),
            (Some(nvml), Err(_)) => nvml.watts(),
            (None, Err(_)) => Err(Missing::NoCounter),
        };
        sample
    }
}

/// The system library `name`, from the system folder only.
fn library(name: &str) -> Option<HMODULE> {
    let wide: Vec<u16> = name.encode_utf16().chain([0]).collect();
    let module = unsafe { LoadLibraryExW(wide.as_ptr(), null_mut(), LOAD_LIBRARY_SEARCH_SYSTEM32) };
    (!module.is_null()).then_some(module)
}

/// The function `name` of `module` as `F`.
///
/// # Safety
///
/// `F` must be a function pointer type that matches the function.
unsafe fn function<F: Copy>(module: HMODULE, name: &CStr) -> Option<F> {
    let address = unsafe { GetProcAddress(module, name.as_ptr().cast()) }?;
    Some(unsafe { std::mem::transmute_copy(&address) })
}

type CallNtPowerInformation =
    unsafe extern "system" fn(i32, *const c_void, u32, *mut c_void, u32) -> i32;

/// `SYSTEM_BATTERY_STATE`, with its `BOOLEAN`s as bytes.
#[repr(C)]
#[derive(Clone, Copy, Default)]
struct BatteryState {
    ac_on_line: u8,
    battery_present: u8,
    charging: u8,
    discharging: u8,
    spare: [u8; 3],
    tag: u8,
    max_capacity: u32,
    remaining_capacity: u32,
    /// Milliwatts, signed, negative while discharging, though declared unsigned.
    rate: u32,
    estimated_time: u32,
    default_alert: [u32; 2],
}

/// The machine's power from its battery, valid only while it runs on the battery alone.
fn battery(call: CallNtPowerInformation) -> Reading {
    const SYSTEM_BATTERY_STATE: i32 = 5;
    let mut state = BatteryState::default();
    let size = size_of::<BatteryState>() as u32;
    let status = unsafe {
        call(
            SYSTEM_BATTERY_STATE,
            null(),
            0,
            (&raw mut state).cast(),
            size,
        )
    };
    if status != 0 {
        return Err(Missing::NoCounter);
    }
    on_battery(&state)
}

fn on_battery(state: &BatteryState) -> Reading {
    let rate = state.rate as i32;
    let alone = state.ac_on_line == 0 && state.battery_present != 0 && state.discharging != 0;
    // `i32::MIN` is `BATTERY_UNKNOWN_RATE`.
    match alone && rate < 0 && rate != i32::MIN {
        true => Ok(-(rate as f32) / 1e3),
        false => Err(Missing::NoCounter),
    }
}

type PdhOpenQueryW = unsafe extern "system" fn(*const u16, usize, *mut PDH_HQUERY) -> u32;
type PdhAddEnglishCounterW =
    unsafe extern "system" fn(PDH_HQUERY, *const u16, usize, *mut PDH_HCOUNTER) -> u32;
type PdhCollectQueryData = unsafe extern "system" fn(PDH_HQUERY) -> u32;
type PdhGetRawCounterValue =
    unsafe extern "system" fn(PDH_HCOUNTER, *mut u32, *mut PDH_RAW_COUNTER) -> u32;
type PdhGetFormattedCounterValue =
    unsafe extern "system" fn(PDH_HCOUNTER, u32, *mut u32, *mut PDH_FMT_COUNTERVALUE) -> u32;
type PdhGetFormattedCounterArrayW = unsafe extern "system" fn(
    PDH_HCOUNTER,
    u32,
    *mut u32,
    *mut u32,
    *mut PDH_FMT_COUNTERVALUE_ITEM_W,
) -> u32;

/// Two PDH queries: the package's energy, whose counters may be missing, apart from the
/// load, so that a missing package cannot spoil the load.
struct Pdh {
    collect: PdhCollectQueryData,
    raw: PdhGetRawCounterValue,
    value: PdhGetFormattedCounterValue,
    array: PdhGetFormattedCounterArrayW,
    energy: Option<(PDH_HQUERY, PDH_HCOUNTER, PDH_HCOUNTER)>,
    load: Option<(PDH_HQUERY, PDH_HCOUNTER, PDH_HCOUNTER)>,
    /// Whether the load query has been collected before: its counters are rates.
    started: bool,
    /// The GPU engines' instances and values, kept to reuse the memory.
    buffer: Vec<u64>,
}

impl Pdh {
    fn open() -> Option<Pdh> {
        let module = library("pdh.dll")?;
        unsafe {
            let open: PdhOpenQueryW = function(module, c"PdhOpenQueryW")?;
            let add: PdhAddEnglishCounterW = function(module, c"PdhAddEnglishCounterW")?;
            let query = |paths: [&str; 2]| {
                let mut query = null_mut();
                if open(null(), 0, &mut query) != 0 {
                    return None;
                }
                let mut counters = [null_mut(); 2];
                for (path, counter) in paths.iter().zip(&mut counters) {
                    let wide: Vec<u16> = path.encode_utf16().chain([0]).collect();
                    if add(query, wide.as_ptr(), 0, counter) != 0 {
                        return None;
                    }
                }
                Some((query, counters[0], counters[1]))
            };
            Some(Pdh {
                collect: function(module, c"PdhCollectQueryData")?,
                raw: function(module, c"PdhGetRawCounterValue")?,
                value: function(module, c"PdhGetFormattedCounterValue")?,
                array: function(module, c"PdhGetFormattedCounterArrayW")?,
                energy: query([
                    r"\Energy Meter(RAPL_Package0_PKG)\Energy",
                    r"\Energy Meter(RAPL_Package0_PKG)\Time",
                ]),
                load: query([
                    r"\Processor Information(_Total)\% Processor Utility",
                    r"\GPU Engine(*)\Utilization Percentage",
                ]),
                started: false,
                buffer: Vec::new(),
            })
        }
    }

    /// The package's power, the processor utility and the busiest GPU engine. `energy`
    /// keeps the package's last energy and time between calls.
    fn sample(&mut self, energy: &mut Option<(i64, i64)>) -> (Reading, Reading, Reading) {
        let package = self.package(energy);
        let waiting = if self.started {
            Missing::NoCounter
        } else {
            Missing::Waiting
        };
        let Some((query, cpu, gpu)) = self.load else {
            let none = Err(Missing::NoCounter);
            return (package, none, none);
        };
        if unsafe { (self.collect)(query) } != 0 {
            return (package, Err(waiting), Err(waiting));
        }
        self.started = true;
        let cpu = self
            .formatted(cpu)
            .map(|percent| (percent / 100.0).clamp(0.0, 1.0) as f32)
            .ok_or(waiting);
        let gpu = self
            .engines(gpu)
            .map(|percent| (percent / 100.0).clamp(0.0, 1.0) as f32)
            .ok_or(waiting);
        (package, cpu, gpu)
    }

    /// The package's mean power since the last call, from the Energy Meter's energy and
    /// its own clock.
    fn package(&mut self, last: &mut Option<(i64, i64)>) -> Reading {
        let Some((query, energy, time)) = self.energy else {
            return Err(Missing::NoCounter);
        };
        if unsafe { (self.collect)(query) } != 0 {
            *last = None;
            return Err(Missing::NoCounter);
        }
        let (Some(energy), Some(time)) = (self.raw_value(energy), self.raw_value(time)) else {
            *last = None;
            return Err(Missing::NoCounter);
        };
        match last.replace((energy, time)) {
            Some((e, t)) if time > t && energy >= e => {
                Ok(((energy - e) as f64 * WATTS_PER_PWH_PER_MS / (time - t) as f64) as f32)
            }
            Some(_) => Err(Missing::NoCounter),
            None => Err(Missing::Waiting),
        }
    }

    fn raw_value(&self, counter: PDH_HCOUNTER) -> Option<i64> {
        let mut value = MaybeUninit::<PDH_RAW_COUNTER>::zeroed();
        let status = unsafe { (self.raw)(counter, null_mut(), value.as_mut_ptr()) };
        let value = unsafe { value.assume_init() };
        (status == 0 && valid(value.CStatus)).then_some(value.FirstValue)
    }

    fn formatted(&self, counter: PDH_HCOUNTER) -> Option<f64> {
        let mut value = PDH_FMT_COUNTERVALUE::default();
        let status = unsafe { (self.value)(counter, PDH_FMT_DOUBLE, null_mut(), &mut value) };
        (status == 0 && valid(value.CStatus)).then_some(unsafe { value.Anonymous.doubleValue })
    }

    /// The load of the busiest GPU engine, in percent.
    fn engines(&mut self, counter: PDH_HCOUNTER) -> Option<f64> {
        let format = PDH_FMT_DOUBLE | PDH_FMT_NOCAP100;
        let (mut bytes, mut count) = (0u32, 0u32);
        let status = unsafe { (self.array)(counter, format, &mut bytes, &mut count, null_mut()) };
        if status != PDH_MORE_DATA {
            return None;
        }
        self.buffer.clear();
        self.buffer.resize((bytes as usize).div_ceil(8), 0);
        let items = self
            .buffer
            .as_mut_ptr()
            .cast::<PDH_FMT_COUNTERVALUE_ITEM_W>();
        if unsafe { (self.array)(counter, format, &mut bytes, &mut count, items) } != 0 {
            return None;
        }
        let items = unsafe { std::slice::from_raw_parts(items, count as usize) };
        let engines = items
            .iter()
            .filter(|i| valid(i.FmtValue.CStatus))
            .map(|item| {
                let name = unsafe { wide(item.szName) };
                (name, unsafe { item.FmtValue.Anonymous.doubleValue })
            });
        busiest(engines)
    }
}

fn valid(status: u32) -> bool {
    status == PDH_CSTATUS_VALID_DATA || status == PDH_CSTATUS_NEW_DATA
}

/// The text of a null-terminated wide string.
///
/// # Safety
///
/// `text` must point to one.
unsafe fn wide(text: *const u16) -> String {
    let length = (0..).take_while(|&i| unsafe { *text.add(i) } != 0).count();
    String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(text, length) })
}

/// The load of the busiest single engine, as Task Manager shows a GPU's, from each
/// process's share of each engine. An instance is named like
/// `pid_1234_luid_0x00000000_0x0000D1B5_phys_0_eng_3_engtype_Copy`: the engine is the
/// adapter, the physical device and the engine index. An adapter can have several
/// engines of one type, so engines of a type are not summed.
fn busiest(engines: impl IntoIterator<Item = (String, f64)>) -> Option<f64> {
    let mut load: HashMap<String, f64> = HashMap::new();
    for (name, percent) in engines {
        let Some((_, engine)) = name.split_once("_luid_") else {
            continue;
        };
        let engine = engine.split_once("_engtype_").map_or(engine, |(e, _)| e);
        *load.entry(engine.to_string()).or_default() += percent;
    }
    load.into_values().reduce(f64::max)
}

type NvmlInit = unsafe extern "C" fn() -> i32;
type NvmlDeviceGetCount = unsafe extern "C" fn(*mut u32) -> i32;
type NvmlDeviceGetHandleByIndex = unsafe extern "C" fn(u32, *mut *mut c_void) -> i32;
type NvmlDeviceGetPowerUsage = unsafe extern "C" fn(*mut c_void, *mut u32) -> i32;

/// The NVIDIA driver's management library, with every card it sees. NVIDIA makes no
/// integrated graphics for Windows machines, so every card is a discrete one.
struct Nvml {
    power: NvmlDeviceGetPowerUsage,
    devices: Vec<*mut c_void>,
}

impl Nvml {
    fn open() -> Option<Nvml> {
        let module = library("nvml.dll")?;
        unsafe {
            let init: NvmlInit = function(module, c"nvmlInit_v2")?;
            let count: NvmlDeviceGetCount = function(module, c"nvmlDeviceGetCount_v2")?;
            let handle: NvmlDeviceGetHandleByIndex =
                function(module, c"nvmlDeviceGetHandleByIndex_v2")?;
            if init() != 0 {
                return None;
            }
            let mut n = 0;
            if count(&mut n) != 0 {
                return None;
            }
            let devices = (0..n)
                .filter_map(|i| {
                    let mut device = null_mut();
                    (handle(i, &mut device) == 0).then_some(device)
                })
                .collect();
            Some(Nvml {
                power: function(module, c"nvmlDeviceGetPowerUsage")?,
                devices,
            })
        }
    }

    /// The cards' power, from NVML's own mean over the last second on recent cards. A
    /// card that gives none is left out.
    fn watts(&self) -> Reading {
        let mut total = None;
        for &device in &self.devices {
            let mut milliwatts = 0;
            if unsafe { (self.power)(device, &mut milliwatts) } == 0 {
                *total.get_or_insert(0.0) += milliwatts as f32 / 1e3;
            }
        }
        total.ok_or(Missing::NoCounter)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The battery stands for the whole machine only while nothing else feeds it.
    #[test]
    fn the_battery_counts_only_on_battery_power() {
        let draining = BatteryState {
            battery_present: 1,
            discharging: 1,
            rate: (-12_500i32) as u32,
            ..BatteryState::default()
        };
        assert_eq!(on_battery(&draining), Ok(12.5));
        for (case, state) in [
            (
                "plugged in",
                BatteryState {
                    ac_on_line: 1,
                    ..draining
                },
            ),
            (
                "charging",
                BatteryState {
                    discharging: 0,
                    charging: 1,
                    rate: 20_000,
                    ..draining
                },
            ),
            (
                "unknown rate",
                BatteryState {
                    rate: i32::MIN as u32,
                    ..draining
                },
            ),
            ("no battery", BatteryState::default()),
        ] {
            assert_eq!(on_battery(&state), Err(Missing::NoCounter), "{case}");
        }
    }

    /// Processes add up on one engine, and the busiest engine is the load, however many
    /// engines of its type the adapter has.
    #[test]
    fn the_gpu_load_is_the_busiest_engine() {
        let engine = |pid: u32, eng: u32, kind: &str, percent: f64| {
            let name =
                format!("pid_{pid}_luid_0x00000000_0x0000D1B5_phys_0_eng_{eng}_engtype_{kind}");
            (name, percent)
        };
        let engines = [
            engine(10, 0, "3D", 20.0),
            engine(11, 0, "3D", 15.0),
            engine(10, 2, "Copy", 30.0),
            engine(10, 3, "Copy", 30.0),
            engine(12, 4, "VideoDecode", 5.0),
        ];
        assert_eq!(busiest(engines), Some(35.0));
        let other = (
            "pid_9_luid_0x00000000_0x0000AAAA_phys_0_eng_0_engtype_3D".to_string(),
            50.0,
        );
        assert_eq!(busiest([engine(10, 0, "3D", 20.0), other]), Some(50.0));
        assert_eq!(busiest([]), None);
    }
}
