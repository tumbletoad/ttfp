# Readings for the meter

What power and load an unprivileged program can read on Windows, Linux, and macOS, with no new crate and no driver to install. It feeds step 2m, the meter. Researched in late November 2026.

Each claim carries a mark. **[read]** means read in the linked primary source. **[measured]** means run on a real machine, as a standard user. **[recalled]** means from memory, not checked for this report.

## Recommendations

1. **Show the widest scope the machine can measure now, and name it.** In order: `SYS W` for the whole machine, else the sum of the parts that can be read, labelled `CPU+GPU W`, `CPU W`, or `GPU W`. Dashes only when no part can be read.
2. **Windows desktops show `CPU+GPU W` when both the package and the card read valid**, else the one that does. The processor package comes from the Energy Meter counters, which the inbox processor driver provides with no vendor software [measured]. The graphics card comes from NVML on NVIDIA and ADL on AMD. A whole-machine reading is rare on a desktop.
3. **Laptops show `SYS W` while external power is known to be off**, from the battery's discharge rate, and fall back to the parts on AC or when that state is unknown. On AC the battery covers only part of the machine, or counts the energy going into it, so it is never shown then. A whole-machine meter such as the Mac's `PSTR` still comes first.
4. **Macs show `SYS W` from the SMC** key `PSTR`, which reads the whole machine without root on Apple silicon, on AC as well [read]. Intel Macs read `PSTR` where it exists, else `CPU W` from `PCPC`.
5. **Linux shows dashes more often than not.** Processor package power is root-only since 2020. An AMD graphics card and a discharging battery are readable. NVML needs `dlopen`, which a static musl binary cannot do.
6. **The full meter can rely on the frame rate, the frame time, and processor load everywhere.** Graphics load is readable on Windows for every vendor and on macOS, but on Linux only for AMD.
7. **Average watts over about one second from energy counters** where the source has one, and redraw the digits once or twice a second. NVML's power value changed every 500 ms on the tested Ampere card [measured]; NVIDIA documents a 1 s average on Ampere and newer, except GA100, and instantaneous power on older parts [read](https://github.com/NVIDIA/go-nvml/blob/main/gen/nvml/nvml.h).

Never add an integrated GPU's power to the processor package: the integrated GPU sits inside the package, so the sum would count it twice. Use a GPU reading only for a discrete card.

## What works where

Unprivileged, no new crate, no driver to install. "Root" means it exists but needs root or a change of permissions by the owner.

| Reading | Windows 10/11 | Linux | macOS, Apple silicon | macOS, Intel |
|---|---|---|---|---|
| Whole machine | battery on battery power; ACPI Power Meter of system scope where the firmware has one (rare), if a PMI query confirms the scope as a standard user (unverified) | battery on battery power | SMC `PSTR`, also on AC | SMC `PSTR` where present; battery |
| Processor package | Energy Meter (EMI, RAPL channel), Intel and AMD | powercap: root | IOReport Energy Model (CPU cores, not the package) | SMC `PCPC` |
| Graphics card | NVML (NVIDIA, board); ADL (AMD, chip or board) | amdgpu hwmon (chip); NVML only from a glibc build; Intel discrete only | IOReport Energy Model (GPU, on chip) | SMC `PCPG` (Intel iGPU); discrete: not checked |
| Processor load, machine | `GetSystemTimes` or PDH | `/proc/stat` | `host_processor_info` | `host_processor_info` |
| Processor load, this process | `GetProcessTimes` | `getrusage` | `getrusage` | `getrusage` |
| Graphics load | PDH GPU Engine, every vendor | amdgpu `gpu_busy_percent`; NVML from glibc | IORegistry `IOAccelerator` | IORegistry `IOAccelerator` |

"This process" leaves out the terminal emulator, which does much of the work of showing the fire.

## Windows

- **Energy Meter (EMI) through PDH.** Privilege: none [measured]. The counter set `Energy Meter` holds one instance per channel. On the Ryzen desktop it has `RAPL_Package0_PKG` and one `RAPL_Package0_CoreN_CORE` per core. Each instance has `Energy` in picowatt-hours, `Time` in milliseconds, and `Power` in milliwatts [measured: `Time` tracked the uptime in milliseconds]. The energy unit matches the EMI docs [read](https://learn.microsoft.com/en-us/windows-hardware/drivers/powermeter/energy-meter-interface). The time unit does not: raw EMI `AbsoluteTime` counts 100 ns ticks [read](https://learn.microsoft.com/en-us/windows/win32/api/emi/ns-emi-emi_channel_measurement_data), so code on the IOCTLs must not reuse the PDH unit. The channels come from Microsoft's own processor driver (`cpu.inf`), registered on each ACPI processor device [measured], so they need no chipset or vendor package. Intel channels are named alike, with `PP0` for the cores, `PP1` for the integrated GPU, and `DRAM` on some parts [recalled]. EMI v2 exists since Windows 10 1809 [read](https://learn.microsoft.com/en-us/windows-hardware/drivers/powermeter/energy-meter-interface). Update: the raw energy changed at every poll 30 ms apart [measured]. Scope: the processor package, as the processor's own power management reports it, including the I/O die and an integrated GPU [recalled]. Absent: the counter set or the `PKG` instance is missing. `PdhAddEnglishCounterW` still succeeds for an instance that does not exist [read](https://learn.microsoft.com/en-us/windows/win32/api/pdh/nf-pdh-pdhaddenglishcounterw); then `PdhCollectQueryData` returns `PDH_NO_DATA` and the sample's `CStatus` is `PDH_INVALID_DATA` [measured]. So check the collection status and each sample's `CStatus` [read](https://learn.microsoft.com/en-us/windows/win32/api/pdh/ns-pdh-pdh_fmt_countervalue) before the package goes into a sum. Code: PDH from `windows-sys` (`Win32_System_Performance`), about 60 lines. The EMI IOCTLs through SetupAPI are the same data with more code; whether they open without elevation is not checked.
- **Power Meter.** The ACPI power meter (ACPI 4.0). It measures the whole machine only when its `_PMD` holds `\_SB` as its sole entry; any other list is a set of devices [read](https://uefi.org/specs/ACPI/6.5/10_Power_Source_and_Power_Meter_Devices.html#pmd-power-metered-devices). PDH does not expose that scope: its counter set has only `Power` and `Power Budget` [measured]. The power meter IOCTLs do: `IOCTL_PMI_GET_CAPABILITIES` with `PmiMeteredHardware` lists the metered devices, and none for a system-wide meter [read](https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/pmi/ns-pmi-_pmi_metered_hardware_information). Whether they open without elevation is not checked. So a Power Meter counts as `SYS W` only when PMI reports system scope. Through PDH alone, or with any other scope, fall back to the parts. On the Ryzen desktop the set exists with no instance, and a query collects `PDH_NO_DATA` [measured]. It is found on some servers [recalled].
- **NVML from `nvml.dll`.** Ships with the NVIDIA driver in `System32` [measured]. Privilege: none [measured]. `nvmlDeviceGetPowerUsage` in milliwatts changed every 500 ms on this card. `nvmlDeviceGetTotalEnergyConsumption` in millijoules, from Volta on, changed every 100 ms [measured]. Utilization from `nvmlDeviceGetUtilizationRates` [measured]. Scope: the whole board on desktop cards [recalled]. Absent: `LoadLibraryW` returns null, or `nvmlInit_v2` or a query returns an error such as `NVML_ERROR_NOT_SUPPORTED`. Querying a laptop's sleeping discrete GPU may wake it and cost power [recalled]; check the PDH GPU load before asking NVML. Code: `LoadLibraryW`, `GetProcAddress`, six functions, about 80 lines.
- **ADL from `atiadlxx.dll`.** Ships with the AMD driver [measured]. Privilege: none [measured]. `ADL2_New_QueryPMLogData_Get` returns up to 256 sensors with a supported flag each. The header defines `PMLOG_ASIC_POWER` (chip), `PMLOG_SOC_POWER`, `PMLOG_GFX_POWER`, and on newer cards `PMLOG_BOARD_POWER` [read](https://github.com/GPUOpen-LibrariesAndSDKs/display-library/blob/master/include/adl_defines.h). Use board power where it is flagged, else ASIC power, labelled as the chip. Update: not measured. `ADL2_Adapter_ASICFamilyType_Get` tells discrete from integrated [recalled]. Code: a memory callback, adapter enumeration, and one query, about 100 lines. ADLX, the newer SDK, is a C++ interface of vtables, more code for the same metrics [recalled]; ADL is the smaller route.
- **Intel GPUs.** Arc discrete cards report energy through the Intel Graphics Control Library (`ctlPowerTelemetryGet` in `ControlLib.dll`) [recalled]. Not on this machine, not checked. An integrated Intel GPU is part of the package reading.
- **GPU load through PDH.** `GPU Engine(*)\Utilization Percentage`, one instance per process and engine, named `pid_N_luid_X_Y_phys_P_eng_E_engtype_T`; 601 instances here [measured]. Do not sum by engine type: an adapter can have several engines of one type, six `Copy` engines on the NVIDIA card here [measured], so a sum by type can pass 100%. Sum the processes per adapter LUID, physical device, and engine index, then take the busiest single engine, as Task Manager does [read](https://devblogs.microsoft.com/directx/gpus-in-the-task-manager/). Every WDDM 2 vendor. Code: `PdhGetFormattedCounterArrayW` and a parse of the instance names, about 80 lines. Its sampling cost with hundreds of instances is not measured; measure it in 2m.
- **Processor load.** `GetSystemTimes` and `GetProcessTimes`, about 15 lines each [recalled]. PDH `% Processor Utility` matches Task Manager's frequency-scaled number and read 16% where `% Processor Time` read 14% [measured].
- **Battery.** `CallNtPowerInformation(SystemBatteryState)` from `powrprof.dll` gives `AcOnLine`, `Discharging`, and `Rate` in milliwatts [measured on a desktop, where it reports no battery and a rate of 0]. Valid only while `AcOnLine` is 0 and `Discharging` is set: then the battery feeds the whole machine. `Rate` is declared `DWORD` but holds a signed `LONG`, negative while discharging [read](https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-system_battery_state). Read it as signed, use it only when negative, and show its magnitude in watts. On AC the battery is not a whole-machine source: its rate is the charging rate, 0, or only the share the battery adds to a weak adapter. Update: every few seconds, set by the battery firmware [recalled]. Code: about 20 lines.
- **RAPL and MSRs directly** need a kernel driver such as WinRing0, which Windows Defender flags as a vulnerable driver [recalled]. Out.

## Linux

- **powercap (RAPL).** `/sys/class/powercap/intel-rapl:N/energy_uj`, in microjoules, wraps at `max_energy_range_uj`. The file is created `S_IRUSR`, root only [read](https://github.com/torvalds/linux/blob/master/drivers/powercap/powercap_sys.c). That came in November 2020 against the PLATYPUS power side channel, CVE-2020-8694, and stable kernels got it too [recalled]. The same driver serves AMD Zen [recalled]. Scope: package. Pick zones by their `name` file, `package-0` for the first package, with subzones such as `core` and `uncore`, not by the numeric suffix [read](https://github.com/torvalds/linux/blob/master/Documentation/power/powercap/powercap.rst). An owner can grant read access with a udev rule; a failed `open` with `EACCES` then becomes the reason the settings show. Code: about 30 lines.
- **amdgpu hwmon.** `power1_average` and `power1_input` in microwatts, mode `S_IRUGO` [read](https://github.com/torvalds/linux/blob/master/drivers/gpu/drm/amd/pm/amdgpu_pm.c). The driver docs say: "power used by the SoC… On APUs this includes the CPU" [read](https://github.com/torvalds/linux/blob/master/drivers/gpu/drm/amd/pm/amdgpu_pm.c). Scope: the GPU chip on a discrete card; skip it on an APU. Some cards have only one of the two files. `gpu_busy_percent` gives the load [read](https://github.com/torvalds/linux/blob/master/drivers/gpu/drm/amd/pm/amdgpu_pm.c). Find the card by `/sys/class/drm/card*/device/hwmon/hwmon*/name` = `amdgpu`. Code: about 30 lines.
- **Intel i915 and xe hwmon.** `energy1_input` is `0444`, but only where the energy register exists, which is the discrete DG1, DG2, and Battlemage cards [read](https://github.com/torvalds/linux/blob/master/drivers/gpu/drm/i915/i915_hwmon.c), [read](https://github.com/torvalds/linux/blob/master/drivers/gpu/drm/xe/xe_hwmon.c). Integrated Intel graphics has no hwmon energy; it is inside RAPL.
- **NVML from `libnvidia-ml.so.1`.** Unprivileged, the same calls as on Windows [recalled]. But the plan ships static musl binaries, and a static musl binary cannot `dlopen` a glibc library [recalled]. So the Linux release reads no NVIDIA power or load. A glibc build would; spawning `nvidia-smi --query-gpu=power.draw --format=csv -lms 1000` would too, at the cost of a second process. Not recommended for the first meter. The proprietary driver has no hwmon power [recalled].
- **Processor load.** `/proc/stat` for the machine, `getrusage(RUSAGE_SELF)` for the process. Readable by all [recalled]. Code: about 30 lines.
- **Battery.** `/sys/class/power_supply/BAT*/power_now` in microwatts, or `current_now` times `voltage_now`, readable by all [recalled]. A `status` of `Discharging` is not enough: a laptop can drain its battery to top up a weak adapter. Valid only while every supply that is not of `type` `Battery` exists with an `online` file that reads 0. That covers `Mains`, `USB`, `Wireless`, and the USB-C types `USB_C`, `USB_PD` and `USB_PD_DRP` [read](https://github.com/torvalds/linux/blob/master/drivers/power/supply/power_supply_sysfs.c), [read](https://github.com/torvalds/linux/blob/master/Documentation/ABI/testing/sysfs-class-power). If no external supply is listed, or any has no `online` file, the state is unknown: fall back to the parts. Update: seconds, set by the firmware [recalled]. Code: about 30 lines.
- **Whole machine on a desktop.** None, except the `acpi_power_meter` hwmon on some servers [recalled].

## macOS

- **SMC.** Open the `AppleSMC` service (`AppleSMCKeysEndpoint` on Apple silicon) with `IOServiceOpen` and read keys with `IOConnectCallStructMethod`. No root: macmon, which runs without sudo, does this [read](https://github.com/vladkens/macmon), [read](https://github.com/vladkens/macmon/blob/main/src/sources.rs). Keys: `PSTR` system total, `PDTR` DC in, `PPBR` battery, `PCPC` CPU package, `PCPG` Intel GPU [read](https://github.com/exelban/stats/blob/master/Modules/Sensors/values.swift). macmon takes `PSTR` as system power and, on a Mac without a battery, falls back to `PDTR` and `PD0R`, because a Mac Studio reads 0 from the first two [read](https://github.com/vladkens/macmon/blob/main/src/fallback.rs). Which keys each Intel model has is not checked. Scope: `PSTR` is the whole machine. Absent: the key is missing or reads 0. Update: about once a second [recalled]. Code: IOKit declared by hand and linked as a system framework, the key struct, and float decoding, about 120 lines.
- **IOReport.** A private library (`libIOReport.dylib`). Its `Energy Model` group gives CPU, GPU, ANE, and DRAM energy on Apple silicon without sudo [read](https://github.com/vladkens/macmon/blob/main/src/metrics.rs). macmon notes that on macOS 27 the counters can freeze and catch up in one spike, and moved to another source there [read](https://github.com/vladkens/macmon/blob/main/src/metrics.rs). Code: CoreFoundation dictionaries and subscriptions, about 200 lines. Too fragile and too large for the meter while `PSTR` gives the whole machine; keep it as a fallback idea. `powermetrics` needs sudo and is out.
- **Processor load.** `host_processor_info` for the machine, `getrusage` for the process [recalled]. Code: about 30 lines.
- **Graphics load.** `PerformanceStatistics` → `Device Utilization %` on the `IOAccelerator` service in the IORegistry, without root, on Intel and Apple silicon [recalled]. Code: about 60 lines.
- **Battery.** `PPBR` from the SMC, or `InstantAmperage` times `Voltage` on `AppleSmartBattery` [read](https://github.com/vladkens/macmon/blob/main/src/sources.rs). Only needed where `PSTR` is missing. Valid while `ExternalConnected` is false.

## Measured on a Ryzen desktop

A 16-core Zen 4 Ryzen 9 with integrated Radeon graphics and an NVIDIA RTX 30-series card, Windows 11, no battery, run as a standard user. Raw output stays in `local/readings/`.

| Route | Result |
|---|---|
| PDH `Energy Meter` | works: `RAPL_Package0_PKG` and 16 core channels; package 85 to 143 W at 15 to 20% load; core channels sum to about 95 W of the 143 |
| PDH `Power Meter` | the set exists, no instance; adding a counter succeeds, collecting returns `PDH_NO_DATA` |
| PDH `Processor Information` | works: `% Processor Utility` 16%, `% Processor Time` 14% |
| PDH `GPU Engine` | works: 601 instances, per process and engine; six `Copy` engines on the NVIDIA adapter |
| `nvml.dll`, `nvidia-smi.exe` | both present in `System32` |
| NVML through `LoadLibrary` | works: 44.6 W board power, GPU load 0 to 4%; matches `nvidia-smi` (44.5 W) |
| NVML update | power every 500 ms, energy counter every 100 ms |
| ADL `atiadlxx.dll` | works for the integrated GPU: ASIC power 14 W, SoC power 22 W, GFX power 37 W at 0% load. The numbers do not add up and the GPU is inside the CPU package, so this reading is skipped |
| `amdadlx64.dll` | present, not called |
| Battery state | no battery, rate 0 |

So this desktop's power-only meter reads `CPU+GPU W`: about 130 to 190 W at the time of the probe. The rest of the machine, its memory, drives, fans, board, and power supply losses, is not measurable here.

## Labels and dashes

| Label | Scope | Sources |
|---|---|---|
| `SYS W` | the whole machine | Windows Power Meter of system scope; a battery while external power is known to be off; macOS `PSTR` |
| `CPU+GPU W` | the processor package plus each discrete graphics card | the two rows below, summed |
| `CPU W` | the processor package | Energy Meter `PKG`, powercap, SMC `PCPC` |
| `GPU W` | the discrete graphics card: the board on NVIDIA, the chip or board on AMD | NVML, ADL, amdgpu hwmon, i915 or xe hwmon |

The rule for the power-only meter, evaluated once a second:

- If a whole-machine reading is valid now, show `SYS W`.
- Else sum the processor package and each discrete card with a valid reading, and label the sum with the parts it holds.
- Else show dashes. The settings name the missing reading and why: no counter, root only, or a static build.

A laptop without a whole-machine meter switches between `SYS W` and the parts when it is plugged in or out. That is honest and rare enough to leave as it is.

Known limit: a machine with two discrete cards, one readable and one not, shows `CPU+GPU W` without the second card.
