# Plan

What TTFP is built from and the steps to a first release. `VISION.md` says what the fire should be. This file says how. `STATUS.md` tracks the steps.

## Decisions

### Language and dependencies

- Rust, stable toolchain, edition 2024. One crate named `ttfp` with a library and a binary.
- No runtime dependencies beyond platform bindings: `libc` on Unix and `windows-sys` on Windows. The terminal layer, the argument parser, and the PNG writer for frame dumps are written by hand. They are small, and a TUI framework would cost more binary size than the whole program.
- Release profile: `opt-level = 3`, fat LTO, one codegen unit, `panic = "abort"`, stripped.

### CPU, not GPU

The fire runs on the CPU. A GPU does not pay off here.

- The work is bounded by the number of character cells. A 120 by 40 window is 120 by 80 pixels with half blocks. Even a simulation grid at twice that resolution has about 40,000 cells. A full-screen window on a large monitor stays below about one million. A fluid solver handles that on one core with SIMD-friendly loops (estimate, to be measured in the performance step).
- The slow part is the terminal emulator, which has to parse and draw every byte we send. A GPU on our side does not help it.
- A GPU stack such as `wgpu` adds megabytes to the binary, a driver dependency, startup time, and a readback per frame. It also fails over SSH and on headless machines, where a terminal program must work.

So the engineering goes into a cache-friendly solver, vectorizable inner loops, and sending few bytes. Threads come in only if a measurement asks for them.

### Pipeline

1. **Simulate.** A 2D grid fluid solver with buoyancy, vorticity confinement, and a combustion model: fuel and heat are released at the fuel bed, burn, rise, cool, and leave soot. The solver works in metres and seconds, in real time. The window height is a fixed physical height of about 0.9 m, and fuel is given per metre of fuel bed, so a wider window gets a wider fire with the same flame height. Burning gas expands (a divergence source in the pressure solve), and a weak drag on the large scales keeps a 2D flow from collecting into a few slow vortices. Hot gas accelerates at `g ΔT / T₀`, by its own low density, which gives the gas speeds and puffing rates measured on real fires. The grid is a slice through a fire about 0.25 m deep: air also reaches it from in front and behind, by entrainment that grows with the gas speed and by a pressure solve screened over that depth, so neighbouring flames keep their own air instead of merging into one. The gas need not fill that depth. Where the pressure draws room air in from in front and behind, the gas narrows, as a flame necks where it speeds up: it keeps its own heat and fuel, and lifts and shows only as much as it fills. Where the pressure pushes gas out there, it widens again, up to the whole depth. So a wide bed, which stands over a broad band of low pressure, burns no more per metre than a compact one. The frame is a window onto a hearth that goes on past it, so the sides of the grid are walls: no air comes along the bed from beyond them, and the fire draws all its air from in front and behind. The chimney draws a steady stream of room air in through the open front of the hearth, mostly low down, around the logs and out through a throat at the top whose width is the `chimney` control. The rest of the top is closed, to the gas as to the stream. A change of the chimney eases the stream over a second, and a narrower throat closes the top beside it once the stream there has stopped. This draft moves the air in front of and behind the slice alike, so no depth screens it, and the gas rides on it as well as on its own flow. Most of the stream passes the flames, so it mixes into the gas only as far as the gas entrains it. A narrow throat draws the stream in near the middle and the flames toward it. A throat as wide as the hearth lets each source rise on its own. A fire puffs across its depth, at about 1.5 / sqrt(depth) Hz on pool fires from 3 cm to 50 m: the air drawn in from in front and behind rolls up against the rising gas into a vortex that pinches the flame off and rises with it. The grid cannot hold vortices that turn about lines along the bed. So each stretch of bed as long as the fire is deep also burns in a side view: a small grid across the fire's depth, with the same solver and the gas that stretch's wood gives off. Room air reaches a side view from in front, behind and above. None comes along the bed, which burns on beside it, and burning gas expands within the side view. The side views puff by themselves at about 3 Hz, and no clock sets the rhythm. The air a side view draws in through the fire's front and back swings about its mean. That swing adds to the grid's entrainment over its stretch: none below half a depth above the bed, where the flame burns steadily, all of it from one depth, and fading to none at 1.8 depths, the top of the side view, where the vortices break up. Every stretch that reaches into the picture has a side view. A stretch whose wood stops giving off gas burns out in its side view, which is dropped once cold, so a stretch lit again starts from still air. The grid takes only 0.2 of the swing: a side view keeps its vortices straight along its whole stretch, and much more of its swing pulses the whole picture. The side views burn in still air, and neighbouring stretches puff apart because their wood gives off different gas. Vorticity confinement acts only in hot gas and does not follow the draft, because it makes up for the grid, not for the room. The wood's total gas follows the fire's slow life, and only its share among the sources wanders, so the sources take turns while the fire stays calm. The wood's gas per metre of bed follows the intensity alone and is the same at every spread, so a compact bed and a full one burn alike per metre: 1 litre a second at 0%, 250 at 100%, and 1 × 250^(p/100) at p percent between. Each percent multiplies the gas by the same factor, about 1.057, so the low end, where the flames are small, is as fine a control as the top: 50% gives about 16 l/s and the default 60% about 27. Its char glows only as fast as air reaches it, so it gives off that gas where the chimney's stream of room air passes, and little in a crack or a corner the stream misses, where gas would gather and hold a flame. Gas that comes off that slowly is too lean to heat itself to where soot forms and glows, so at 0% a flame shows only now and then over a wide bed, where the wood's own variation gathers enough gas, and hardly ever over a compact one. From 0% to 10% the wood passes smoothly from smouldering to flaming, and from 10% up it flames. Sparks rise with the flames that loft them, and the flames grow about in step with the intensity while the gas grows 250-fold, so the sparks follow the intensity and the length of bed that burns. Randomness goes into the flow and the fuel supply, never onto the temperature. The solver runs at a fixed time step on its own grid, sized from the window and capped.
2. **Render.** Temperature and soot become light: blackbody emission in linear HDR, glow (bloom), and light on the scene. Then a partial white balance that maps a warm white of about 4500 K to the display white, a filmic tone map per channel, a blend of the hottest highlights toward white so the flame core reads yellow-white, and sRGB with dithering. The result is a `Frame` of sRGB pixels at the resolution of the cell grid.
3. **Encode.** Pixels become cells. The glyphs are sextants: 2 by 3 pixels per cell in two 24-bit colors. The terminal must draw them itself, because a sextant from a font leaves seams between cells. `--glyphs auto|half|sextant` and the setting choose, and auto takes sextants unless the terminal is known not to draw them: in VS Code, whose minimum contrast setting changes sextant colors, in Apple Terminal, st, urxvt, the legacy Windows console and the Linux console, and in Windows Terminal before 1.25.2733, Konsole before 22.04, iTerm2 before 3.6.7, WezTerm before 20210814 and VTE before 0.60 where the version can be read. There it takes the fallback, the upper half block `▀`, two pixels per cell, each in its own color, which every terminal draws. Any other terminal gets sextants, Alacritty too, which names no version and draws them from 0.13.2. A multiplexer passes sextants through, so inside tmux or screen the terminal outside decides, by the variables it left behind. The help and the settings say to take half where sextants come out garbled. The fit splits a cell's pixels by luminance and also scores the half-block split, so it is never visibly worse than the half block. The encoder keeps the last frame, sends only cells that changed visibly, and reuses color state between neighbors. The flow is solved on the grid of the half block with either glyphs, and the renderer draws the finer pixels from it. Octants are out: few terminals draw them, and each mode costs its own fit, tests and meter. Quadrants, braille, and pixel protocols are out too.
4. **Present.** Alternate screen, hidden cursor, and synchronized output (mode 2026) around every frame, sent without detection because a terminal that does not know the mode ignores it. Color is 24-bit unless a flag, then `COLORTERM`, then a short list of known terminals says otherwise. The fallback is 256 colors with a fixed ordered dither. The terminal is restored on every exit path.

`Frame` and `Params` in `src/frame.rs` and `src/params.rs` are the contract between the stages. With sextants a frame has three times the pixels of the half block, and they are not square, so the frame carries its pixel aspect ratio and the fire keeps its proportions.

### Pacing

- The simulation takes fixed steps of 1/60 s. A frame comes every 1, 2 or 3 steps, at 60, 30 or 20 frames per second, and steps the fire by exactly that many, so the fire moves alike between any two frames. Frame n is due n periods after the first.
- A frame comes only when the fire steps. Between frames the loop sleeps until the next is due or a key comes. A key acts at once and shows in the next frame.
- A frame that ends after the next was due is late. The next comes at once and still takes its steps, and the schedule starts again from it, so the fire falls behind by that much rather than jumping or sending frames in a burst. When the terminal cannot keep up, the program drops frames. It never queues them. Where even 20 frames per second is more than the terminal takes, the fire runs slower than real time.
- `--fps` and the setting take `auto`, 60, 30 or 20, and `auto` is the default. A settings file from an earlier version with no cap gives `auto`, and 120 gives 60.
- `auto` starts at 60. It steps down to 30 after a second that lost more than a tenth of its time to late frames, below 54 frames a second. It steps down from 30 to 20 only after 3 seconds in a row that lost more than a sixth of their time all told, below 25 frames a second on average: 20 moves less evenly than 30 with a few frames dropped, so one slow second must not lock it there. A frame loses the time from the end of its slot to the end of its write, and at most one period, so one stall counts as one missed frame. It steps up after 3 seconds in a row in which at most 1 frame in 20 would have taken more than 3/4 of a frame at the faster rate, where a frame takes fewer of the fire's steps. Such frames would lose at most a twentieth of the time there, less than what steps down. A step up undone by seconds that began within its 3-second hold doubles the hold, up to 192 s. A machine that only seems to have room, such as one whose terminal keeps up at 30 and not at 60, so tries the faster rate six times and then once in 192 s, for a second at 60 or three at 30 each time. That bounds the swing between two rates, and does not rule it out: a load that changes more slowly than the hold can still swing auto with it. A frame that draws a new window size costs more than those after it, so it does not count and starts the count over. `research/performance.md` has the measurements behind these numbers.
- The whole grid is recomputed on resize. The fire keeps burning through a resize.

### Never the same twice

- One seeded generator drives all randomness. The default seed comes from the operating system. `--seed` repeats a run exactly, which tests and frame dumps use.
- Slow random processes change the fire over minutes: the draft wanders, the fuel supply shifts, and a log pops now and then.

### Controls

Five parameters, each one a physical input to the simulation. The fire burns wood. Flags set the start values, and the settings change them while the fire burns.

| Parameter | Meaning | Range |
|---|---|---|
| `intensity` | how much fuel burns: smouldering wood with a rare flame to a roaring fire | 0% to 100%, in steps of 1% |
| `spread` | how wide the bed of embers and logs is: a compact fire of one or two logs to a bed across the window's full width, the default | 0 to 1 |
| `draft` | how restless the air is: still room to gusty chimney | 0 to 1 |
| `chimney` | how wide the opening is that draws the hot gas up: a narrow flue pulls the flames together toward the middle, a wide one lets each source rise on its own | 0 to 1 |
| `sparks` | how many sparks fly: none to a lively stream that stays calm to watch | 0 to 1 |

Technical flags: `--fps`, `--seed`, `--bench`, `--meter`, `--glyphs`, and a quality setting for the simulation grid.

`?` opens the settings: a larger panel framed in a brick wall, like a small fireplace, and the fire around it lights the bricks. Up and down pick a setting, left and right change it. It holds the five parameters, the frame rate (auto, 60, 30 or 20, auto by default, with the rate auto chose half lit), the glyphs (auto, half or sextant, auto by default, with the glyphs auto chose half lit and a note to take half where sextants come out garbled) and the meter, one row each. The intensity shows its percent and the wood's gas beside it, such as `37% (7.7 l/s)`: in tenths of a litre a second below 10 and in whole litres from 10 up. Its bar of ten segments lights to the nearest half segment. It stays open until `?` or Esc closes it, then fades. While it is closed, the arrows and the letter keys change one parameter each, with a one-line hint: the intensity by 1%, the others by a tenth. The mouse wheel steps the intensity by 5%, onto multiples of 5, with the panel open or closed: from 37% it goes to 40% or 35%. For the wheel TTFP asks the terminal for the mouse in the SGR encoding, `CSI ?1000h` and `CSI ?1006h`, so the wheel comes as itself and not as arrow keys, and gives it back on every exit. While the fire burns, text is selected with Shift held. A terminal that reports no mouse still has the keys. On Windows the console hands the wheel over as mouse events, from its own window and from a pseudo console, which asks its terminal for the mouse. Each change made with a key or the wheel, in the panel or not, is saved at once to `ttfp/settings.conf`, a plain `key = value` file in the platform's config folder: `%APPDATA%` on Windows, `~/Library/Application Support` on macOS, and `$XDG_CONFIG_HOME` or `~/.config` elsewhere. The next run starts from it. Flags and the random values of `r` last one run and are never saved. The intensity is kept in whole percents, and `--intensity` takes one, with or without `%`. A value of 1 or less with a decimal point is the intensity as earlier versions kept it, a fraction, so `0.6` reads as 60%. The file keeps the lines it does not know, such as the ends of the wood's gas that earlier versions kept, and a missing file or a bad line gives the defaults.

The meter is off by default. It draws small red seven-segment digits, each line with its units in small pixel letters on the same line, in the top corners of the picture. In its power form one line at the top right shows the machine's power draw, which is the real heat the fireplace gives off, such as `191 W`. The full form adds a separate line at the top left with how TTFP itself runs: the frames sent per second, the frame time, and TTFP's own share of one processor core, such as `30 FPS  4 ms  13% CPU`. The power comes from the operating system or the GPU driver, loaded at run time with no new dependency and no driver to install, and is sampled on a thread of its own, outside `src/fire/`. It covers the widest scope the machine can measure now, as 1d finds: the whole machine, else the sum of the processor package and the discrete cards that read. The meter's row in the settings names that scope, such as `whole machine` or `CPU+GPU`. A power the machine cannot give shows dashes, never an estimate, and that row says why. A line that does not fit the window is left out, and that row says so.

`r` lights a fresh fire: a new seed and random values for every parameter except `spread`, which keeps its value, the full width by default. `intensity` is drawn in whole percents from 20% to 80%, short of smouldering and of roaring. The other knobs are drawn in tenths over their whole range. A fresh fire, at start or after `r`, opens. The wood lies at its full spread from the start and the flames catch from the middle outward across it: a short ease-in, about 70% of the spread by 1.5 s, and a long ease-out to all of it by about 4 s. The intensity lags behind. It starts at 0, smouldering wood, and reaches its value at about 8 s, with about 3 s of ease-in and 3 s of ease-out. Then both hold. The opening shapes the fire's inputs, not the settings, so the settings show the values the fire grows to, and a key pressed during the opening changes what it grows to.

### Verification

- `examples/dump.rs` runs the fire without a terminal and writes PNG frames. Agents and people look at the frames and hold them against the look checklist in `research/fire-look.md`.
- The dump also prints physical measurements for tuning: the time-mean flame height, the puffing rate per tongue, and the solver's mean centreline speed and temperature at a few heights. It also prints how calm and varied the fire is: which part holds the tallest and the brightest flame, how far the flames' light swings second by second, and how the embers breathe. They are references to tune against, not test thresholds.
- Unit tests cover invariants: the solver stays finite and bounded, a seed repeats, the encoder's bytes decode back to the frame, and the terminal state is restored.
- Budgets, as guidelines until measured on real use:

| Budget | Target |
|---|---|
| Release binary, stripped | under 1 MB |
| CPU at 120 by 40 cells, 30 frames per second | under 5% of one core, terminal emulator not counted |
| Memory | under 20 MB |
| Start to first frame | under 50 ms |

### Distribution

Free and open source under MIT or Apache-2.0, at the user's choice.

- One release pipeline built with `dist` (cargo-dist): a pushed tag builds every target, writes checksums and attestations, creates the GitHub Release, generates the shell and PowerShell install scripts, and updates the Homebrew tap.
- Six targets: Windows, macOS, and Linux, each on x64 and arm64, with static musl builds on Linux.
- Install lines at launch: the shell script, the PowerShell script, `brew install tumbletoad/tap/ttfp`, `cargo install ttfp` or `cargo binstall ttfp`, and WinGet.
- crates.io: the owner publishes the first version by hand. From the next version on the pipeline publishes with trusted publishing, so no long-lived token exists.
- No npm package. Scoop, the AUR, nixpkgs, and homebrew-core follow demand.

`research/distribution.md` holds the evidence, the launch order, and the list of actions for the owner.

## Steps

Steps run in parallel unless a step names one it comes after.

### Group 1: the two halves

- **1a. Terminal.** `src/term/` and `src/main.rs`: raw mode, alternate screen, size and resize, keys, the half-block encoder with frame diffing, pacing, and clean restore on Windows and Unix. Drives the stub fire.
- **1b. Fire core.** `src/fire/`: the fluid solver, combustion, blackbody rendering with glow and tone map, and `examples/dump.rs` with the PNG writer. Flames on a plain fuel bed, no scene yet.
- **1c. Research.** Reports in `docs/planning/research/`: terminal capabilities and glyph encodings, how a real hearth fire looks and how to reproduce it, and distribution.
- **1d. Readings.** A report on what each operating system gives an unprivileged program without a new dependency: power draw of the processor, the graphics card and the whole machine, processor and graphics load, and on which hardware.

### Group 2: the hearth

- **2a. Scene.** Logs, ember bed, hearth floor, and back wall. Logs are obstacles to the flow and sources of fuel. The fire lights the scene.
- **2b. Sparks and slow life.** Sparks carried by the flow, log pops, and the slow drift of draft and fuel over minutes.
- **2c. Controls.** Keys and flags for the parameters, and the help overlay that fades.
- **2d. CI.** Format, lint, test, and build on Windows, macOS, and Linux.
- **2e. Framing.** The scene fills the window edge to edge: the bed at full spread spans the full width at any aspect ratio, the hearth floor glows toward the bottom edge and fades away from the fire, and no black band frames the picture.
- **2f. Chimney.** The `chimney` parameter: the width of the flue that draws the hot gas, as a physical boundary of the flow, with its key and flag.
- **2g. Restart and opening.** The `r` key with random settings, and the opening of every fresh fire.
- **2h. Wood only.** Remove the `fuel` parameter, its key, flag and setting. Sparks at 0 give the quiet fire gas gave.
- **2i. Spark range.** The top of `sparks` becomes what about 0.75 gave before, and the range below scales with it.
- **2j. Smouldering low end.** `intensity` 0 is wood that smoulders: glowing embers, charred logs, and now and then a small flame that rises and dies. The whole visible bed has clear stretches of seconds with no flame, on a compact bed and at full width. From 0 to 0.1 the fire passes smoothly from smouldering to flaming. From 0.1 up the flames per metre of bed stay as they are, so a wider spread is more fire, as on a real hearth.
- **2k. Opening curves.** The spread and intensity curves above. After 2j.
- **2l. Settings.** The settings panel with its brick border, the config file, and the frame rate cap. After 2h.
- **2m. Meter.** The meter in its two forms, after 1d and 2l.
- **2n. Even beds.** A wider bed burned taller and brighter per metre than merging flames explain. `research/even-beds.md` measured the cause: the air the screened pressure draws in from in front and behind became hot gas, and far more of it under a wide bed. The gas now narrows where that air comes in, as above, so the same gas per metre burns alike at every spread. On top of that the wood's gas per metre follows the spread and the intensity from four ends, set in the advanced settings, so the default flames stand near 0.3 m again and a smouldering bed of any width flares now and then. A compact bed may still burn lower and dimmer than a wide one. After 3e.
- **2o. Intensity in percent.** The intensity runs from 0% to 100% in steps of 1%, and the wood's gas per metre follows it alone, at every spread, by the same factor each percent from 1 to 250 litres a second. The four ends of the gas and the advanced page go. The panel and the hint show the gas beside the percent, the mouse wheel steps by 5%, and `r` draws from 20% to 80%. After 2n.

### Group 3: fidelity and efficiency

- **3a. Look review.** Add the measurements to the dump, hold frame dumps against the look checklist, and tune the fire: physical units, expansion, drag, and the color pipeline as decided above.
- **3b. Performance.** Measure with 3d against the budgets, also on an ultrawide full-screen window, and find what limits the frame rate and the jitter before changing anything. Then make the work cheaper rather than wider: the renderer, the encoder and the bytes sent, and the solver once 3e has settled it. A second thread for the terminal write comes in only if the measurements show write stalls and it improves jitter at comparable CPU cost. A dropped frame never breaks the diff: the encoder compares with the last frame actually sent. After 3d. The terminal and encoder work can run beside 3e.
- **3d. Benchmark.** `--bench <profile>` runs a fixed fire, seed, settings and length in the current terminal, or headless at the profile's size, and prints one report. Each profile has an uncapped run for throughput and a run paced at 30 frames per second for jitter. The report gives what TTFP itself sees: frame time percentiles, frames sent per second, the intervals between sends, the time in each stage including the write, bytes per frame, the program's CPU use, and the machine, terminal and window size it ran on. Frames the terminal displays and the terminal's own CPU use are claimed only where something outside TTFP measured them. Named profiles make runs comparable across machines and terminals.
- **3e. Puffing from the flow.** The fire's puffing comes out of the solver, not from an imposed 3 Hz clock. First drop the periodic pinch and keep the mean entrainment, then judge consecutive frames and the per-tongue measurements. Only if the flames lose their pinch and detaching tips, resolve the front-to-back motion, such as with a few cells of depth, and keep what holds the lean, the calm and the frame budget. After 3d.
- **3c. Terminal coverage.** The color detection order and the 256-color fallback, tmux, small windows, the terminal identity and cell size probe, and the sextant glyphs with the half block as the fallback and the pixel aspect ratio.

### Group 4: release

- **4a. Release pipeline.** `dist` with the six targets, checksums, attestations, the install scripts, and the tap, tested with a prerelease tag.
- **4b. README.** A recording of the fire, install lines for each channel, and the controls. It lands before the first release, because crates.io keeps the README of each version.
- **4c. First release.** The owner tags and publishes: the crate name on crates.io is permanent. Then the pipeline takes over crates.io, and WinGet follows the first accepted manifest.
- **4d. Launch.** A short post on how the fire works, then Show HN and the Reddit communities, then the lists.
