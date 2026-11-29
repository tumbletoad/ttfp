# Even beds: why a wider bed burns more per metre

Research for step 2n. It measures the fire per metre of bed across spreads, finds what makes a wide bed burn taller and brighter, and tests a fix. The fix works but changes the default fire, so it waits on the owner. Measured on the fire at `cdc8c65` in late November 2026.

**[measured]** means run on this solver and averaged as stated. **[derived]** is arithmetic on measured or sourced numbers. **[abstract]** means read only in a search summary.

## Summary

1. **A wide bed makes heat from room air.** The slice draws air in from in front and behind where its pressure drops, by the screened pressure solve. In hot gas that air becomes hot gas: it neither dilutes the gas nor narrows it. A wide bed sits over a broad band of low pressure and draws in, per metre, about as much heat this way as its flames release. A compact bed draws in an eighth of that per metre. [measured]
2. **The plan's two suspects are not the cause.** A compact bed burns the same share of its gas as a wide one, 39 % against 41 %. Gas from past the window's sides does not drift in: beds walled in at any width burn alike per metre. [measured]
3. **Narrowing the gas across the depth levels the beds.** Where the pressure draws room air in, the gas keeps its own heat and fuel but fills less of the depth, so it lifts and shows less. Fuel burnt per metre then matches across spreads. A compact bed's light and flame height per metre come to 0.66–0.75 and 0.73–0.87 of a full bed's, which is what the ends of a short line fire explain. [measured]
4. **The fix changes the default fire.** The flame curtain at full width breaks into separate tongues. The mean flame top falls from about 0.33 m to 0.25 m, below the look checklist's 0.3–0.45 m. The dump's per-tongue puffing at full width drops to 1.3–1.7 Hz on four of six runs. At intensity 0 a full bed flares 3 to 15 times as often, and one window of the smouldering test shows a flame 41 % of the time. [measured]
5. **A compact bed at intensity 0 never flares at 96x64 and 160x90, with or without the fix.** Its lean gas cools at its open ends. It would need about twice the gas per gap to flare. [measured]

The owner decides between the options at the end. Nothing in the code changes with this report.

## How it was measured

A scratch harness ran the fire headless and averaged over 30 s after a 10 s warmup, three seeds each, at 120x80, 320x200 and 430x180 pixels, spreads 0, 0.5 and 1, intensities 0.5 and 1. Intensity 0 ran 240 s, six seeds each, at 96x64, 160x90 and 320x200. All values are per metre of burning bed in sight: the bed's length weighted by how much it burns, 0.37 m for a compact bed.

- **Fuel burnt:** the solver's `burn` field in the frame, in litres per second over the fire's depth. The heat the flames release follows it.
- **Light:** the flames' luminance on a 1 cm grid, as square metres of display white, the measure `examples/dump.rs` prints.
- **Height:** the time-mean top of the flame, where its light reaches a dim red, on the quarter of the columns where it stands tallest, as in the dump.
- **Flares:** a flame of at least three 1 cm points shows, sampled ten times a second, after a second or more without one.

`cargo run --release --example dump -- --size 320x200 --spread 0 --intensity 0.5 --frames 2 --every 30` prints the same fuel, light and height per metre for one run.

## The fire per metre at `cdc8c65`

Means over three seeds. Spread 0 is a compact bed, 1 a bed across the frame.

| Size | Spread | Fuel burnt, l/s per m, i 0.5 / 1 | Light, m² per m, i 0.5 / 1 | Height, m, i 0.5 / 1 |
|---|---|---|---|---|
| 120x80 | 0 | 29.5 / 46.5 | 0.061 / 0.109 | 0.17 / 0.22 |
| 120x80 | 0.5 | 30.2 / 46.5 | 0.060 / 0.118 | 0.21 / 0.27 |
| 120x80 | 1 | 61.2 / 90.1 | 0.095 / 0.167 | 0.30 / 0.36 |
| 320x200 | 0 | 29.1 / 45.2 | 0.061 / 0.097 | 0.18 / 0.23 |
| 320x200 | 0.5 | 29.2 / 44.1 | 0.060 / 0.091 | 0.22 / 0.26 |
| 320x200 | 1 | 64.9 / 86.3 | 0.120 / 0.168 | 0.32 / 0.35 |
| 430x180 | 0 | 29.0 / 45.5 | 0.065 / 0.106 | 0.18 / 0.22 |
| 430x180 | 0.5 | 42.5 / 62.9 | 0.086 / 0.141 | 0.26 / 0.32 |
| 430x180 | 1 | 70.1 / 92.5 | 0.123 / 0.183 | 0.33 / 0.37 |

The wood gives off the same gas per metre at every spread: 56 l/s at intensity 0.5 and 100 l/s at 1. A full bed burns twice the fuel of a compact one per metre, gives 1.5 to 2 times its light, and stands 1.5 to 1.9 times as tall.

At intensity 0, over 24 minutes per cell:

| Size | Spread 0 | Spread 0.5 | Spread 1 |
|---|---|---|---|
| 96x64 | no flare | no flare | 2 flares, 0.07 % of the time |
| 160x90 | no flare | no flare | 9 flares, 0.6 % |
| 320x200 | 3 flares, 0.7 % | 15 flares, 3.1 % | 3 flares, 0.03 % |

## What physics expects

A line fire's flame height grows as the heat per metre to the 2/3 power and does not depend on the fire's length (Thomas) [abstract](https://nwfsc.forestry.oregonstate.edu/sites/default/files/publications/Effect%20of%20flame%20zone%20depth%20on%20the%20correlation%20of%20flame%20length%20with%20fireline%20intensity.pdf). The shape of a rectangular fire matters above an aspect ratio of about 2 [abstract](https://typeset.io/pdf/fuel-shape-effect-on-the-determinitic-properties-of-1vezd31gut.pdf). A compact bed, 0.37 m long and 0.25 m deep, also draws air in at its two ends. Air reaches it along a perimeter of 1.24 m instead of the 0.74 m of front and back alone, so at the same heat per metre its flames stand about (0.74 / 1.24)^(2/3) = 0.71 as tall [derived]. A bed of 0.8 m gives 0.83, and one of 1.1 m gives 0.87 [derived]. Every metre still burns all its gas, so the heat per metre stays the same. The light per metre follows the flame's size, so about 0.7 to 0.9 [derived].

The fire at `cdc8c65` gives a compact bed 0.53 to 0.67 of a full bed's height and 0.51 to 0.65 of its light, and half its heat.

## What does not cause it

- **Gas from past the window's sides.** Beds walled in at every width burn alike per metre. Frames 24, 48, 72 and 96 pixels wide at 80 high, spread 1, put the grid's walls 0.15 m past each side, so the gas past the frame is 16 % to 160 % of the gas in it. Each burns 62 to 68 l/s per metre at intensity 0.5, as a full bed in a wide frame does. Fuel that crosses the frame's edges nets 0.03 to 0.09 l/s per metre into it. [measured]
- **How the gas release scales with spread.** While the wood flames, the release per metre is the same at every spread, to within 3 %. [measured]
- **How well a compact bed burns its gas.** Of the gas that burns, is diluted, or turns to soot, the flames burn 39 % on a compact bed and 41 % on a full one. A full bed only has more gas to share out. [measured]
- **The flow's other terms.** On a compact bed, entrainment by upward speed alone, no puffing, no vorticity confinement, or no diffusion each leave its fuel burnt within 29.1 to 29.9 l/s per metre. [measured]
- **The layout of a compact bed.** A compact bed laid with a leaning log instead of two logs end-on flares no more at intensity 0. [measured, with the fix below]

## What causes it

The grid is a slice through a fire 0.25 m deep. The pressure solve is screened over that depth: where the slice's pressure drops, air flows in from in front and behind in proportion. The flow then carries that volume on. The gas in a cell keeps its heat, fuel and soot while its volume grows, so the room air drawn in becomes gas as hot and as sooty as the gas it joins.

Under a wide bed the hot gas above weighs less than room air across the whole width, so a broad band of low pressure lies under it. At intensity 0.5, the heat that air drawn in this way carries is 275 to 313 K·m³/s per metre under a full bed and 34 to 40 under a compact one. The flames release at most 120 per metre on a compact bed and 270 on a full one: the fuel burnt times 4000 K, before the cap at flame temperature [measured, 320x200 and 96x80, two seeds]. Counted in moles, a full bed's flames burn, dilute and turn to soot about twice the fuel its wood gives off, and a compact bed's about all of it [measured, approximate].

A full bed so stands on a curtain of hot gas it partly makes itself. The frames show it: straight columns across the width, with braided stripes where the puffs rise, that run out of the top of the frame at intensity 0.5.

Two tests confirm it. Letting no room air in where the gas is hot brings a compact bed to 0.63 to 0.81 of a full bed's light per metre, and 0.69 to 0.83 of its height [measured]. So does the fix below.

### Flames at the frame's edge at full width

At full width the grid's side walls stand for the hearth that goes on. A wall acts as a mirror: gas next to it meets its own image and gathers. At intensity 0, 93 % of the flame seen on a full bed lies in the outer tenths of the frame [measured, 160x90, six seeds, 240 s]. At intensity 0.5 the band at the frame's edge holds the tallest flame in up to half of the frames in a 20 s run [measured, 320x200]. With the fix below, moving the walls from 0.15 to 0.3 m past the frame made the smouldering test's failing window worse, 61 %, not better [measured]. Sides that wrap around would remove the mirror, at the cost of a larger change to the solver.

## The fix that was tried

The gas fills a share of the fire's depth. Where the pressure draws room air in from in front and behind, the gas narrows, as a flame necks where it speeds up. Where the pressure pushes gas out there, it widens again, up to the whole depth. Either way it keeps its own heat and fuel, so it ignites, burns and glows as before. It lifts the slice only as much as it fills, and the soot the light passes through narrows with it. Fresh gas from the wood fills the whole depth. The side views have no screened pressure, so nothing changes in them.

The change is 66 lines added and 15 removed in `src/fire/sim.rs` and `src/fire/pressure.rs`, with a test, on the branch `t3/even-beds-necking`. It adds 4.6 KB to the release binary. `cargo run --release -- --bench standard --headless` steps the fire in 10.9 to 11.1 ms on average, against 10.2 to 11.0 ms at `cdc8c65`, on a Ryzen 9 7950X [measured, two quiet pairs of runs]. Other runs on the busy machine doubled the render time as well, which the fix does not touch, so they were dropped.

### What it does per metre

Means over three seeds, intensity 0.5 / 1.

| Size | Spread | Fuel burnt, l/s per m | Light, m² per m | Height, m |
|---|---|---|---|---|
| 120x80 | 0 | 21.7 / 36.6 | 0.047 / 0.079 | 0.17 / 0.23 |
| 120x80 | 0.5 | 22.0 / 36.6 | 0.050 / 0.093 | 0.20 / 0.25 |
| 120x80 | 1 | 20.8 / 36.8 | 0.063 / 0.111 | 0.24 / 0.29 |
| 320x200 | 0 | 20.9 / 35.6 | 0.041 / 0.064 | 0.19 / 0.24 |
| 320x200 | 0.5 | 21.2 / 35.5 | 0.047 / 0.071 | 0.21 / 0.24 |
| 320x200 | 1 | 20.6 / 35.6 | 0.057 / 0.091 | 0.24 / 0.27 |
| 430x180 | 0 | 21.1 / 35.7 | 0.043 / 0.074 | 0.18 / 0.23 |
| 430x180 | 0.5 | 21.1 / 36.2 | 0.051 / 0.088 | 0.22 / 0.27 |
| 430x180 | 1 | 21.1 / 37.1 | 0.064 / 0.111 | 0.24 / 0.29 |

A compact bed against a full one, before and after:

| Size | Intensity | Fuel burnt | Light | Height |
|---|---|---|---|---|
| 120x80 | 0.5 | 0.48 → 1.04 | 0.65 → 0.75 | 0.57 → 0.73 |
| 120x80 | 1 | 0.52 → 1.00 | 0.65 → 0.71 | 0.62 → 0.79 |
| 320x200 | 0.5 | 0.45 → 1.01 | 0.51 → 0.72 | 0.57 → 0.80 |
| 320x200 | 1 | 0.52 → 1.00 | 0.58 → 0.70 | 0.67 → 0.87 |
| 430x180 | 0.5 | 0.41 → 1.00 | 0.53 → 0.68 | 0.53 → 0.75 |
| 430x180 | 1 | 0.49 → 0.96 | 0.58 → 0.66 | 0.61 → 0.78 |

A compact bed keeps its height. A full bed loses its curtain.

### What it costs

At the default settings, spread 1 and intensity 0.6, over 30 s at 160x90 and 320x200, three seeds each [measured]:

| | `cdc8c65` | Fix |
|---|---|---|
| Mean flame top | 0.31–0.36 m | 0.23–0.26 m |
| Puffing per tongue, median | 2.9–3.4 Hz on all six runs | 3.2 and 3.7 Hz on two runs, 1.3–1.7 Hz on four |
| Whole picture's swing within a third of a second | 4.0–5.5 % | 4.4–6.1 % |
| Lean in the outer half | 1–14° | −5–3° |

- The flame top falls below the look checklist's 0.3 to 0.45 m. More gas barely lifts it: from intensity 0.5 to 1 it rises from 0.24 to 0.27 m at 320x200.
- The side views still puff at about 3 Hz. Separate tongues now also sway at 1.3 to 1.7 Hz, and the dump's per-tongue measure picks that up. On a prototype, a larger share of the side views' swing did not bring 3 Hz back, and the whole picture swung more.
- At intensity 0 a full bed flares more, and one seed at 320x200 shows a flame 28 % of the time. The test `smouldering_wood_flames_only_now_and_then` fails: on seed 15 at 160x90, full spread, a flame at the frame's right edge shows 41 % of the 10 s window.
- A compact bed at intensity 0 never flares, at any of the three sizes.

At intensity 0, over 24 minutes per cell, after the fix:

| Size | Spread 0 | Spread 0.5 | Spread 1 |
|---|---|---|---|
| 96x64 | no flare | 4 flares, 0.05 % of the time | 15 flares, 0.6 % |
| 160x90 | no flare | 8 flares, 0.3 % | 27 flares, 0.9 % |
| 320x200 | no flare | 38 flares, 4.3 % | 48 flares, 5.7 % |

Frames of spreads 0, 0.5 and 1 at intensities 0, 0.5 and 1, before and after, are in `local/frames/even-beds/` on the machine that ran them, not in the repository.

## A compact bed at intensity 0

Smouldering wood gives off its gas where the chimney's draft reaches it. A compact bed's wood meets a slower draft, 0.08 m/s against 0.10 m/s on a full bed, so the cap on gathered gas holds it to 0.92–0.95 l/s per metre against 1.07–1.10 [measured]. With the fix, raising its gas to a full bed's level gives no flare in 12 minutes. Raising it by half gives 0.4 flares a minute at 320x200 and none at 160x90. Doubling it gives 3.2 flares a minute at 320x200 and 0.08 at 160x90 [measured]. At `cdc8c65`, a half bed at 320x200 burns twice a compact bed's gas on the same three logs and flares 0.6 times a minute [measured].

So a compact bed's lean gas needs about twice the gas per gap to light. Its open ends cool it, while a long bed's gaps keep each other warm. That is the same physics as a real compact fire, so a compact bed that flares now and then needs more gas at intensity 0, for every bed, or a rule that favours small beds.

## Options for the owner

1. **Take the narrowing and re-tune the fire on it.** Fuel per metre then matches across spreads at the cause. The default fire needs its height back in the look checklist's band, its tongues' puffing judged again, and its flares at intensity 0 made rare again. This is a step of its own, judged by eye.
2. **Narrow only the light.** The gas lifts by its own heat as now, and only the soot the light passes through narrows. On a prototype, puffing mostly held, at 1.6, 3.6 and 2.9 Hz on three seeds at 320x200. Light per metre came only to 0.55–0.6 of a full bed's, and the wide bed's curtain stayed.
3. **Keep the fire as it is.** A wider bed then stays taller and brighter per metre than its ends explain.

For intensity 0, independently: raise the smouldering gas for every bed, so a compact bed flares at all, or accept that a compact bed only glows.

## Not checked

- The fix in a real terminal.
- Sides that wrap around instead of walls.
- Intensities between 0 and 0.5, the chimney and draft controls, and frames smaller than 96x64.
