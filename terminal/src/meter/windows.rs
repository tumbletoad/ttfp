//! Power on Windows: the package channel of the Energy Meter through PDH, the power of
//! NVIDIA cards through NVML, and the battery while it feeds the whole machine. Each
//! library is a system one, loaded on the meter's thread and freed when the meter turns
//! off.

use std::cell::OnceCell;
use std::ffi::{CStr, c_void};
use std::mem::MaybeUninit;
use std::ptr::{null, null_mut};

use windows_sys::Win32::Foundation::{FreeLibrary, HMODULE};
use windows_sys::Win32::System::LibraryLoader::{
    GetProcAddress, LOAD_LIBRARY_SEARCH_SYSTEM32, LoadLibraryExA,
};
use windows_sys::Win32::System::Performance::{
    PDH_CSTATUS_NEW_DATA, PDH_CSTATUS_VALID_DATA, PDH_HCOUNTER, PDH_HQUERY, PDH_RAW_COUNTER,
};

use super::{Missing, Reading, Sample};

/// Picowatt-hours of the Energy Meter per millisecond of its clock, as watts.
const WATTS_PER_PWH_PER_MS: f64 = 3.6e-9 * 1e3;

pub struct Source {
    pdh: Option<Pdh>,
    /// Opened when the cards' power is first needed: asking can wake a laptop's sleeping
    /// card.
    nvml: OnceCell<Option<Nvml>>,
    battery: Option<Battery>,
}

impl Source {
    pub fn new() -> Source {
        Source {
            pdh: Pdh::open(),
            nvml: OnceCell::new(),
            battery: Battery::open(),
        }
    }

    pub fn sample(&mut self) -> Sample {
        let system = self
            .battery
            .as_ref()
            .map_or(Err(Missing::NoCounter), Battery::watts);
        Sample {
            system,
            package: self
                .pdh
                .as_mut()
                .map_or(Err(Missing::NoCounter), Pdh::package),
            cards: cards(system, &self.nvml, Nvml::open),
        }
    }
}

/// The cards' power, asked only while the battery does not give the whole machine.
/// `open` opens NVML the first time it is needed.
fn cards(system: Reading, nvml: &OnceCell<Option<Nvml>>, open: fn() -> Option<Nvml>) -> Reading {
    if system.is_ok() {
        return Err(Missing::NoCounter);
    }
    nvml.get_or_init(open)
        .as_ref()
        .map_or(Err(Missing::NoCounter), Nvml::watts)
}

/// A system library, loaded from the system folder only and freed when dropped.
struct Library(HMODULE);

impl Library {
    fn load(name: &CStr) -> Option<Library> {
        let name = name.as_ptr().cast();
        let module = unsafe { LoadLibraryExA(name, null_mut(), LOAD_LIBRARY_SEARCH_SYSTEM32) };
        // The wrapper frees what it holds, so it is built only for a module that loaded.
        (!module.is_null()).then(|| Library(module))
    }

    /// The function `name` as `F`. It stays valid while the library is loaded.
    ///
    /// # Safety
    ///
    /// `F` must be a function pointer type that matches the function.
    unsafe fn function<F: Copy>(&self, name: &CStr) -> Option<F> {
        let address = unsafe { GetProcAddress(self.0, name.as_ptr().cast()) }?;
        Some(unsafe { std::mem::transmute_copy(&address) })
    }
}

impl Drop for Library {
    fn drop(&mut self) {
        unsafe { FreeLibrary(self.0) };
    }
}

type CallNtPowerInformation =
    unsafe extern "system" fn(i32, *const c_void, u32, *mut c_void, u32) -> i32;

/// The battery's state, from `powrprof.dll`.
struct Battery {
    call: CallNtPowerInformation,
    _library: Library,
}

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

impl Battery {
    fn open() -> Option<Battery> {
        let library = Library::load(c"powrprof.dll")?;
        Some(Battery {
            call: unsafe { library.function(c"CallNtPowerInformation") }?,
            _library: library,
        })
    }

    /// The machine's power from its battery, valid only while it runs on the battery
    /// alone.
    fn watts(&self) -> Reading {
        const SYSTEM_BATTERY_STATE: i32 = 5;
        let mut state = BatteryState::default();
        let size = size_of::<BatteryState>() as u32;
        let state_at = (&raw mut state).cast();
        let status = unsafe { (self.call)(SYSTEM_BATTERY_STATE, null(), 0, state_at, size) };
        if status != 0 {
            return Err(Missing::NoCounter);
        }
        on_battery(&state)
    }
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
type PdhAddEnglishCounterA =
    unsafe extern "system" fn(PDH_HQUERY, *const u8, usize, *mut PDH_HCOUNTER) -> u32;
type PdhCollectQueryData = unsafe extern "system" fn(PDH_HQUERY) -> u32;
type PdhCloseQuery = unsafe extern "system" fn(PDH_HQUERY) -> u32;
type PdhGetRawCounterValue =
    unsafe extern "system" fn(PDH_HCOUNTER, *mut u32, *mut PDH_RAW_COUNTER) -> u32;

/// A PDH query of the package's energy and the Energy Meter's clock, closed when
/// dropped.
struct Pdh {
    collect: PdhCollectQueryData,
    raw: PdhGetRawCounterValue,
    close: PdhCloseQuery,
    query: PDH_HQUERY,
    energy: PDH_HCOUNTER,
    time: PDH_HCOUNTER,
    /// The energy and the clock at the last sample.
    last: Option<(i64, i64)>,
    _library: Library,
}

impl Pdh {
    fn open() -> Option<Pdh> {
        let library = Library::load(c"pdh.dll")?;
        unsafe {
            let open: PdhOpenQueryW = library.function(c"PdhOpenQueryW")?;
            let add: PdhAddEnglishCounterA = library.function(c"PdhAddEnglishCounterA")?;
            let mut pdh = Pdh {
                collect: library.function(c"PdhCollectQueryData")?,
                raw: library.function(c"PdhGetRawCounterValue")?,
                close: library.function(c"PdhCloseQuery")?,
                query: null_mut(),
                energy: null_mut(),
                time: null_mut(),
                last: None,
                _library: library,
            };
            if open(null(), 0, &mut pdh.query) != 0 {
                return None;
            }
            for (path, counter) in [
                (
                    c"\\Energy Meter(RAPL_Package0_PKG)\\Energy",
                    &mut pdh.energy,
                ),
                (c"\\Energy Meter(RAPL_Package0_PKG)\\Time", &mut pdh.time),
            ] {
                if add(pdh.query, path.as_ptr().cast(), 0, counter) != 0 {
                    return None;
                }
            }
            Some(pdh)
        }
    }

    /// The package's mean power since the last call, from the Energy Meter's energy and
    /// its own clock.
    fn package(&mut self) -> Reading {
        let read = || {
            if unsafe { (self.collect)(self.query) } != 0 {
                return None;
            }
            Some((self.raw_value(self.energy)?, self.raw_value(self.time)?))
        };
        let Some((energy, time)) = read() else {
            self.last = None;
            return Err(Missing::NoCounter);
        };
        match self.last.replace((energy, time)) {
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
        let valid = [PDH_CSTATUS_VALID_DATA, PDH_CSTATUS_NEW_DATA].contains(&value.CStatus);
        (status == 0 && valid).then_some(value.FirstValue)
    }
}

impl Drop for Pdh {
    fn drop(&mut self) {
        if !self.query.is_null() {
            unsafe { (self.close)(self.query) };
        }
    }
}

type NvmlInit = unsafe extern "C" fn() -> i32;
type NvmlShutdown = unsafe extern "C" fn() -> i32;
type NvmlDeviceGetCount = unsafe extern "C" fn(*mut u32) -> i32;
type NvmlDeviceGetHandleByIndex = unsafe extern "C" fn(u32, *mut *mut c_void) -> i32;
type NvmlDeviceGetPowerUsage = unsafe extern "C" fn(*mut c_void, *mut u32) -> i32;

/// The NVIDIA driver's management library, with every card it sees, shut down when
/// dropped. NVIDIA makes no integrated graphics for Windows machines, so every card is a
/// discrete one.
struct Nvml {
    power: NvmlDeviceGetPowerUsage,
    shutdown: NvmlShutdown,
    devices: Vec<*mut c_void>,
    _library: Library,
}

impl Nvml {
    fn open() -> Option<Nvml> {
        let library = Library::load(c"nvml.dll")?;
        unsafe {
            let init: NvmlInit = library.function(c"nvmlInit_v2")?;
            let count: NvmlDeviceGetCount = library.function(c"nvmlDeviceGetCount_v2")?;
            let handle: NvmlDeviceGetHandleByIndex =
                library.function(c"nvmlDeviceGetHandleByIndex_v2")?;
            let power = library.function(c"nvmlDeviceGetPowerUsage")?;
            let shutdown = library.function(c"nvmlShutdown")?;
            if init() != 0 {
                return None;
            }
            let mut nvml = Nvml {
                power,
                shutdown,
                devices: Vec::new(),
                _library: library,
            };
            let mut n = 0;
            if count(&mut n) != 0 {
                return None;
            }
            nvml.devices = (0..n)
                .filter_map(|i| {
                    let mut device = null_mut();
                    (handle(i, &mut device) == 0).then_some(device)
                })
                .collect();
            Some(nvml)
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

impl Drop for Nvml {
    fn drop(&mut self) {
        unsafe { (self.shutdown)() };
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

    /// On battery power the cards are not asked, so NVML stays closed and a sleeping
    /// card sleeps on. Otherwise NVML opens once, when first needed.
    #[test]
    fn the_cards_are_asked_only_when_needed() {
        let nvml = OnceCell::new();
        let never: fn() -> Option<Nvml> = || panic!("NVML opened on battery power");
        assert_eq!(cards(Ok(12.5), &nvml, never), Err(Missing::NoCounter));
        assert!(nvml.get().is_none());
        assert_eq!(
            cards(Err(Missing::NoCounter), &nvml, || None),
            Err(Missing::NoCounter)
        );
        assert!(nvml.get().is_some(), "opened once");
        assert_eq!(
            cards(Err(Missing::NoCounter), &nvml, never),
            Err(Missing::NoCounter)
        );
    }
}
