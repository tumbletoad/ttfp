# The web version

Research for step 5a. It records how the browser fireplace is built, where it departs from the terminal's fire and why, what it costs, how it was checked, and what is open. The terminal's fire in `src/fire/` is the starting point for the model. The web version is its own reading of `VISION.md` on its own stack.

**[measured]** means run on the final build of the pull request, in headless Chrome 158 on an RTX 3090 (driver 610.88) under Windows 11, at a device pixel ratio of 1. A number marked "earlier build" ran before the intensity in percent and the trace in parts. **[read]** links a source. **[derived]** is arithmetic on measured numbers. **[guess]** is a judgment not yet measured.

## Summary

1. **One file.** `web/dist/index.html` is 124.2 KB, 42.5 KB gzipped. It holds the TypeScript, bundled and minified by esbuild, and the WGSL, stripped by a regular expression. It works from any path and from disk, with no special headers. [measured]
2. **The whole fire runs on the GPU.** This covers the front view, the side views, the wood's gas, the gusts, the heat of the wood and the embers, the sparks, and the light at the canvas's own pixels. The CPU keeps the clock, the slow weather and the layout of the logs: 0.2 ms per frame. [measured]
3. **Within the GPU budget.** At 2560x1440 with an 832x384 grid of 2.1 mm cells and two solver substeps per step, the GPU takes 5.37 ms per frame on average over 60 s: p50 5.55, p99 6.66 ms, max 7.97 ms. Frames arrive every 16.7 ms, with p99 16.8 and max 16.9 ms. [measured]
4. **The bead chains had one cause, now fixed.** A long backward trace cut through the logs. Traced in parts that bend around the wood, the share of strongly periodic flame columns at 100% fell from 15.4% to 3.7% over 60 s on seed 1. Gusts, wandering gas and two substeps had already lowered it at the old intensity scale. Fainter stacked arcs remain in some roaring columns. See "Repetition". [measured]
5. **No blocker left to a fresh eye, four majors.** In the fifth round, a visual critic that saw only the frames and `VISION.md` found the arcs at 100%, a roaring fire that reads as a bright backdrop, a hard-edged ember bed, and logs that pass through each other. See "What is open".

## Architecture

| Part | Files | Job |
|---|---|---|
| Host | `main.ts`, `meter.ts` | WebGPU device, canvas, rAF loop, frame cap, keys and panel, quality governor, the meter, hooks for the headless tools |
| Fire | `fire.ts`, `life.ts`, `scene.ts`, `rng.ts` | the opening, the spread and chimney easing, the slow weather, the layout of the log pile, SplitMix64 and value noise as in `noise.rs` |
| Grid | `grid.ts`, `gpu/grid.wgsl`, `gpu/solver.wgsl` | one storage buffer per batch of grids, one kernel per solver pass, multigrid V-cycles. The same kernels step the front view (a batch of one) and the side views (a batch of slices) |
| Fire kernels | `gpu/fire.wgsl`, `gpu/scene.wgsl`, `gpu/sparks.wgsl` | gusts, the wood's gas and embers per column with their totals, the side views' feed and swing, the puffing, the hearth laid into the grid, sealed pockets, the chimney's draft, resampling on resize, sparks |
| Light | `render.ts`, `gpu/emit.wgsl`, `gpu/pyramid.wgsl`, `gpu/frame.wgsl`, `gpu/composite.wgsl`, `gpu/surfaces.wgsl`, `gpu/tone.wgsl` | emission and cover, the heat of the surfaces, the fire light on the hearth, the hearth's surfaces, the composite, spark streaks, glow, eye adaptation, tone curve |

Each 1/60 s step encodes one command buffer, with one compute pass per stage so each can be timed:

1. **Sources.** The gusts per column, the eddies' stream function, the wood's gas and the embers per column, and the totals: the gas scale, the gas and heat of each 0.25 m stretch, and running sums over the columns for picking sparks.
2. **Sides.** Feed the slices, step them all in one batch at 1/60 s, update their swing, and write the front view's puffing.
3. **Front.** Two solver substeps of 1/120 s, each as `Sim::step`, then the necking.
4. **Sparks.** One workgroup of 256 slots draws the Poisson count and the pops, throws sparks, and flies them in two parts.
5. **Light.** Emission and cover at the grid's resolution. The air and gas around each surface, blurred over 1 cm. The surfaces' heat. A pyramid of the flames' and the embers' light with Gaussian blurs: the near light at 3 cm and the far light at 14, 35 and 80 cm.

Each displayed frame:

1. Blend the last two steps' emission.
2. Composite the hearth and the flames in linear light into an `rgba16float` target.
3. Draw the sparks additively.
4. Halve the target for the eye's glow, and update the eye's adaptation from its smallest level.
5. Tone map to the canvas with dither.

The hearth's surfaces are drawn once per layout, into three textures at canvas resolution.

- **Pacing.** A fixed 60 Hz step with an accumulator, at most three steps per frame. Time beyond three steps is dropped, so a GPU that cannot keep up shows the fire slower rather than queueing work. Frames are capped at 60 by default. A faster display shows every second or third frame, so the cadence stays even. "As the display" draws every frame and blends toward the next step. A hidden tab gets no rAF and does no work.
- **Quality.** Auto steps through seven levels of render scale and grid rows, scale first, one level a second, when the frame rate falls short or the GPU time exceeds the frame's budget. It keeps the level in local storage. High, medium and low pin a level. `budget=MS` caps the GPU time, to keep a laptop cool. With `budget=2` at 2560x1440 it stepped from level 0 to 6 within 12 s. [measured] A device loss reloads one level lower.
- **Intensity.** The control runs from 0 to 100% and shows the gas with it, as `60% (81 l/s)`. The wood gives off 1 + A (e^(k p) − 1) litres a second per meter of burning bed at `p` percent, with k = 0.04435 and A = 5.988 from the anchors 1, 50 and 500 l/s at 0, 50 and 100%. The gas is the same at every spread, as the terminal is to have it. Arrow keys step 1%; the mouse wheel steps to the next multiple of 5%. A fresh fire draws 20 to 80%.
- **Saved settings.** Every visit starts the fire from its defaults, at 60%. Local storage keeps only the frame rate, the quality with the level Auto chose, and the meter.
- **Meter.** `m` shows frames a second, this side's milliseconds per frame and the GPU's, in red seven-segment digits. They lean, end in bevels with thin gaps, glow softly over faint ghosts of the unlit segments, and are drawn on a canvas of their own at device pixels. Timestamps are written only while the meter shows.
- **Zero allocation in the loop.** Uniforms and pass descriptors are preallocated. The canvas view per frame is the API's own.

## Where it departs from the terminal, and why

| Departure | Why |
|---|---|
| **Fast air is traced back in parts of at most 1.5 cells,** up to 16 parts. | Gas rises 10 to 25 cells in one step. A trace in one or two long legs cut through a log and took up the stillness inside the wood, so above every log a layer one step's rise thick stood still each step and rose as a chain of beads. Traced in parts, the path bends around the log as the flow does. See "Repetition". |
| **Two solver substeps of 1/120 s for the front view.** | Halving the step halved the beads before their cause was found. With the trace in parts, one substep beads about as little in 20 s runs, but it was not checked by eye or over a minute, so two stay. The side views keep the step they were tuned at. Costs about 1.5 ms at 1440p. [measured] |
| **Seeded gusts through the open front.** Three sizes, 0.15 to 1 m along the bed and 0.3 to 3 s in time, with a strength that wanders over 10 s. They change how much room air the gas mixes in, how much of the draft comes in low down, and they sway the air near the bed. | A laminar 2D flow sheds regular vortices. Real room air is never steady. |
| **The patterns of the wood's gas slide along the bed,** by up to 0.3 m over a minute, and stretch by 5 cm over 20 s. | So the hot spots wander over the logs and no spot replays itself. |
| **Each surface keeps its own heat.** Char, logs and embers follow, over 2 s, the temperature at which the air reaching them lets them burn. That air is the air passing in the picture plus the room air drawn through the open front, gusts and all. On top come what the flames give by their light and the gas by its heat. Wood above the bed runs 220 K cooler than the embers. The glow is blackbody light from that heat. | The embers breathe with the drafts, and the char brightens under a flame and dims after it, from the flow itself. This replaces the terminal's noise. |
| **The embers' light feeds the fire light.** | A smouldering bed lights its floor and wall. |
| **The eye adapts to a dim picture,** at most threefold, over 2 s, only upward. | A bed of embers alone is shown as an eye used to the dark sees it. A burning fire keeps its exposure. |
| **A pile of logs in three rows of depth.** The middle row keeps the terminal's layout and is the flow's walls. Logs behind sit higher and smaller, with the flames in front of them. Logs before lean across from the front of the bed, turned so a cut end shows, and hide the flames' roots. Logs taper, carry bark where uncharred, show cracked cut ends, and some show a split face with grain. The bed is coals of two sizes under patchy ash. | The owner asked for a pile stacked in depth. The flow meets only the middle row: gas passes in front of and behind the others. |
| **The chimney draws 0.5 m/s through a wide throat, rising to 1 m/s through the narrowest.** | At 0.5 a narrow throat barely gathered the flames. |
| **Sparks flutter:** the air pushes a tumbling flake sideways with its spin. | Straight streaks read as scratches. |
| **Momentum diffuses at 2e-4 m²/s, less what transport already gives (h² / 12 dt).** | At 2.1 mm cells the grid's own damping is a tenth of what the terminal's 6 mm cells gave, and hot gas spun up past 100 m/s. With it, the flame height held equal at 128, 256 and 384 rows in the first round. [measured] |
| **Heat, fuel and soot diffuse at their physical rate in several passes.** | The terminal caps explicit diffusion at 0.2 per step, which undershoots on fine grids. |
| **Grid sizes are multiples of 64.** | The multigrid halves six times, so the coarsest level fits one workgroup and its sweeps run in workgroup memory. |
| **Exposure 2.5 (terminal 4), wide glow 0.03 (0.06), haze 0.12 (0.25), and the glow spreads all light.** | At full resolution the dim upper flame read as a wall of orange. |
| **Spark trails span one 60 Hz frame and fade over 6 ms.** | The terminal's 1/30 s trail is a long even hairline at high resolution. |
| **The flames' light reaches three cells into the wood before upsampling.** | Otherwise a chain of dark beads ran along every log's outline. |

A JavaScript port of `pressure.rs` and the GPU multigrid agree to 8e-6 m/s after one V-cycle on the same problem. [measured]

## Repetition

`web/tools/repetition.mjs` measures it from the solver's own fields, with the light as the dump computes it:

- **beads:** in each column of flame, the autocorrelation of the light's wiggle around a 3 cm running mean, over vertical lags up to 8 cm. The score is the strongest repeat beyond the first dip. A column scoring above 0.3 counts as strongly periodic.
- **replay:** at fixed points 0.15, 0.25 and 0.35 m up, after a 4 s running mean is taken off, the light's autocorrelation at lags of 1.5 to 25 s. Reported as the median over points.
- **peaks:** at the same points, the strongest frequency from 0.3 to 7 Hz against the median. Reported as the median over points.

**The cause.** The beads were spaced one solver step's rise apart, and stood over the logs. Near the roots gas rises 10 to 25 cells a step at 100%. The trace went back in one leg, through a velocity found halfway. From a cell above a log, that halfway point or the end lay inside the wood, where the air is still. So each step a layer one step's rise thick over every log stood still, and rose as one bead. Traced in parts of at most 1.5 cells, the last one shorter, the path follows the flow around the log.

At the new intensity scale, seed 1, 60 s, with the trace in one leg against the trace in parts [measured]:

| Intensity | Trace | Bead score | Periodic columns |
|---|---|---|---|
| 60% (81 l/s) | one leg | 0.060 | 2.5% |
| 60% (81 l/s) | in parts | 0.064 | 3.3% |
| 100% (500 l/s) | one leg | 0.132 | 15.4% |
| 100% (500 l/s) | in parts | 0.074 | 3.7% |

At 60% the gas rises slowly enough that the one leg rarely reached a log, so the change is within the noise there.

**Before the cause was found,** the gusts, the wandering gas and two substeps lowered the beads, earlier build, old intensity scale (0.6 gave 129 l/s, 1 gave 200 l/s), against `cc860bf`, seed 1, 60 s [measured]:

| Intensity | Build | Bead score | Periodic columns | Replay | Peaks |
|---|---|---|---|---|---|
| 0.6 | before | 0.110 | 10.7% | 0.143 | 44.4 |
| 0.6 | after | 0.056 | 3.3% | 0.142 | 40.7 |
| 1 | before | 0.134 | 15.0% | 0.156 | 62.2 |
| 1 | after | 0.074 | 5.9% | 0.130 | 7.3 |

- **Ruled out:**
  - Before the fix, at intensity 1 over 20 s: no vorticity confinement (10.9%), no expansion (15.5%), no puffing (11.6%), MacCormack transport (11.3%), and traces stopped at the wood (21.7%), against 16.4%.
  - Before the fix, with one substep, the field values at the roots turned round on 73 to 75% of steps. That stayed so with no entrainment, no expansion, no necking, no confinement, and eight V-cycles instead of two.
  - After the fix, at 100% over 20 s: no necking (3.6%), no expansion (3.5%), no entrainment (3.9%), no confinement (3.4%), against 3.5%. [measured]
- **What remains.** Stacked arcs, about 2.5 cm apart, stand in some roaring columns, for example above a leaning log. Their spacing grows with one substep and shrinks with three, so they too come from the time step. They stay with half or double the entrainment, with no necking, expansion or confinement, without the rim that fills the wood's edge cells, and with parts of equal length instead. Their source is not found.
- **Replay and peaks** vary between runs for reasons not found. After the fix the peak median rose to 34 at 60% and 137 at 100%, from about 7. Those runs counted 251 and 255 points against 339, for reasons not found either. A 20 s run of the same build gave 4.7. Read them as unsettled, possibly the arcs.
- **Frames 20 s apart,** checked by the critic, show no recurring flame shape. The columns stand at the same places, set by the gaps between the logs.

## Grid sizes

The default is 384 rows at full quality: cells of 2.1 mm. The width follows the canvas, plus 0.15 m past each side, rounded up to 64. At 16:9 that is 832x384, or 319,488 cells, with 7 side views of 40x36. The front and side buffers take 69.5 MB. At 2560x1440 the canvas textures add about 90 MB. [measured, derived]

Finer grids hardly add detail. Heat and soot diffuse over about √(D t) = 1 cm in the 0.5 s a flame lives. [derived]

## GPU time

Mean GPU milliseconds per frame from timestamp queries. Headless Chrome with `--enable-webgpu-developer-features` for unquantized timestamps, rAF at 60 Hz, seed 1, default settings. 20 s per row; the gate row is 60 s on the final build, the others on the earlier build. [measured]

| Canvas | Grid | GPU mean | p99 | max | front | sides | all per-step | all per-frame | CPU per frame |
|---|---|---|---|---|---|---|---|---|---|
| 2560x1440 (60 s gate) | 832x384 | 5.37 | 6.66 | 7.97 | 3.35 | 0.89 | 4.70 | 0.59 | 0.28 |
| 1280x720 | 832x384 | 5.02 | 6.93 | 69.0 | 3.42 | 0.51 | 4.62 | 0.41 | 0.21 |
| 1920x1080 | 832x384 | 5.01 | 6.77 | 68.0 | 3.34 | 0.50 | 4.51 | 0.53 | 0.21 |
| 3840x2160 | 832x384 | 5.22 | 6.70 | 21.2 | 2.78 | 0.77 | 4.08 | 1.15 | 0.20 |
| 2560x1440 | 576x256 | 3.72 | 8.46 | 22.0 | 2.17 | 0.41 | 2.99 | 0.73 | 0.21 |
| 2560x1440 | 1152x512 | 5.31 | 6.70 | 6.9 | 3.53 | 0.55 | 4.60 | 0.47 | 0.20 |

- **The gate.** At 2560x1440 the target is a mean of 8 ms or less. The 60 s run gives 5.37 ms, with p99 6.66 and max 7.97 ms. Frame intervals: p50 16.7, p99 16.8, max 16.9 ms. Per frame: composite 0.26, glow 0.22, tone 0.09 ms; per step: sources 0.16, sparks 0.04, light 0.25 ms. [measured]
- **What limits it.** The front step takes about 3 ms of that: transport and two V-cycles, twice per step. The side views take 0.5 to 0.9 ms. Their grids are tiny, so dispatch count bounds them. [derived from pass times; no profile of dispatch overhead]
- **Single slow frames** of 20 to 70 ms show in some 20 s runs, at random. They are not explained. The frame intervals stayed at p99 16.8 ms. [measured]
- **Not measured:** power at idle or on a laptop, any integrated GPU, and displays above 60 Hz.

## Download size

`dist/index.html` is 124.2 KB, 42.5 KB gzipped, with no runtime dependencies. Development dependencies are pinned: TypeScript 7.0.2, esbuild 0.28.2, @webgpu/types 0.1.74, and playwright-core 1.65.1 for the headless tools. [measured]

## Browser support, late November 2026

- **Chrome and Edge** shipped WebGPU in version 113 on Windows, macOS and ChromeOS, and in Chrome 121 on Android 12 or newer with Qualcomm or ARM GPUs. Linux came in Chrome 144 for Intel GPUs and 147 for NVIDIA, with other GPUs behind a flag. [read, [Wikipedia](https://en.wikipedia.org/wiki/WebGPU), [gpuweb implementation status](https://github.com/gpuweb/gpuweb/wiki/Implementation-Status)]
- **Firefox** shipped it in version 141 on Windows in July 2025. Linux and Android were still in pre-release builds as of August 2026. [read, [Wikipedia](https://en.wikipedia.org/wiki/WebGPU), [Firefox](https://en.wikipedia.org/wiki/Firefox)]
- **Safari** shipped it in Safari 26 in September 2025, on macOS, iOS and iPadOS. [read, [Wikipedia](https://en.wikipedia.org/wiki/WebGPU)]
- The page names these in its "needs WebGPU" message. One analysis estimates 84% of browsers can run WebGPU. [read, [Enterno](https://enterno.io/en/s/research-webgpu-adoption-browsers-2026)]

## How it was checked

All runs were headless, with no window. `web/tools/capture.mjs` writes frames through the page's own render path into a texture that is read back. It first renders 4 s of frames, so the eye has adapted as a viewer's would.

- **Frames at 2560x1440,** judged by a fresh visual critic in each of five rounds. The last saw eight views: six consecutive frames at the defaults, the same fire 20 s later, 100% on two hearths, a compact fire, 0%, the narrowest chimney, 20%, and two 1:1 crops. It saw only the frames and `VISION.md`, and did not judge flame height.
- **Repetition and GPU time,** with the tools above.
- **The live page, driven with keys:**
  - each key changes its setting and shows a hint;
  - the intensity starts at `60% (81 l/s)`. Up and Down step 1%. The wheel goes 59% → 60% → 65% → 60%, and stops at 0% (`1.0 l/s`) and 100% (`500 l/s`). Small trackpad moves add up to one step;
  - 40 fresh fires drew 32 different intensities from 23% to 80%;
  - fire settings an older version stored are ignored and dropped. The next visit starts at 60% and keeps the meter as it was left;
  - `m` shows the meter, which reads 60 FPS, 0.2 ms and 2.2 ms GPU at 1280x720;
  - the panel's frame rate, quality and meter persist;
  - quality low pins level 4;
  - resizes regrid the fire, which burns on;
  - `r` lights a fresh fire;
  - no console errors.
- **Flame height,** by the dump's measure at seed 1 at the default 60% (81 l/s): 0.30 m above the bed on average, 0.32 half the time, 0.47 a tenth of the time. The earlier build gave 0.36, 0.39 and 0.52 at its default of 129 l/s, and the first round 0.30, 0.32 and 0.44, equal to the terminal. It was left untuned, as the owner asked. [measured]

## What is open

From the fifth critic round. No blocker. Majors:

1. **Stacked arcs in the roaring flames,** about 25 px apart at 1440p, in a few columns at 100%. See "Repetition".
2. **At 100% the fire reads as a bright orange backdrop with dark cut-outs,** not as tongues: 500 l/s fills nearly the whole picture with flame. Height and the top of the scale wait for the owner.
3. **The ember bed is a straight lava strip** with a ruler-straight lower edge against a dark floor. In a compact fire it is a hard-edged rectangle. It glows about as bright at 0% as at 60%.
4. **Logs pass through each other:** cut-end discs sit inside neighbouring logs, and logs of different rows cross. The pile in depth is laid out without collision.

Minors: in low light the logs show as glowing polygon webs; a smouldering fire leaves the wall black; one spark carries a 75 px glow; some sparks are long straight needles at 100%; flame edges are soft with no fine wrinkling, and tips stretch into ribbons instead of tearing off; a compact fire looks like two gas jets; some log ends read as balls. Motion between consecutive frames is smooth, and 20 s later the fire looks clearly different.

The fourth round's blocker on fine structure is now a minor to the critic, but the cause stands: the 2D solver with physical diffusion holds no detail below about a centimeter. Finer detail would need either less diffusion, which brought stair steps at 2 mm cells in a test, or a model of the flame's depth.

## A true 3D solver

A 3D grid of the same 2.1 mm over the 0.25 m depth would hold about 38 million cells and need several GB. At 6 mm, about 280x128x40 or 1.4 million cells, it fits easily. A 3D MAC solver with multigrid would likely take a few ms per step on this GPU, and a ray march of about 40 samples per pixel through the depth 1–2 ms at 1440p. [guess, from this solver's cost per cell] It looks feasible on desktop GPUs and out of reach at 60 Hz on integrated ones. It would answer the arcs and the fine structure at their root: depth breaks up the 2D vortex streets and gives flames their fine 3D structure. It is a new model, not a port.

## Open questions for the owner

1. **Fine structure of the flames.** Accept the 2D look, or start a 3D solver at about 6 mm as a next step?
2. **Flame height and the top of the scale.** The web now uses the percent curve. At 100% its 500 l/s fills the picture with flame. Judge it with the terminal's.
3. **Battery.** The 60 cap, the quality levels and `budget` exist, but power on a laptop was not measured. Should the default cap lower on battery?
