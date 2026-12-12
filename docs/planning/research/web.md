# The web version

This report covers the original 2D solver. See the [web README](../../../web/README.md) for the current 3D fire.

Research for step 5a. It records how the browser fireplace is built, where it departs from the terminal's fire and why, what it costs, how it was checked, and what is open. The terminal's fire in `src/fire/` is the starting point for the model. The web version is its own reading of `VISION.md` on its own stack.

**[measured]** means run on the final build of the pull request, in headless Chrome 158 on an RTX 3090 (driver 610.88) under Windows 11, at a device pixel ratio of 1. A number marked "earlier build" ran on the second round's build, before the intensity in percent, the trace in parts and the pile in three dimensions. **[read]** links a source. **[derived]** is arithmetic on measured numbers. **[guess]** is a judgment not yet measured.

## Summary

1. **One file.** `web/dist/index.html` is 141.5 KB, 49.3 KB gzipped. It holds the TypeScript, bundled and minified by esbuild, and the WGSL, stripped by a regular expression. It works from any path and from disk, with no special headers. [measured]
2. **The whole fire runs on the GPU.** This covers the front view, the side views, the wood's gas, the gusts, the heat of the wood and the embers, the sparks, and the light at the canvas's own pixels. The CPU keeps the clock, the slow weather and the layout of the logs: 0.2 ms per frame. [measured]
3. **Within the GPU budget.** At 2560x1440 with an 832x384 grid of 2.1 mm cells and two solver substeps per step, the GPU takes 5.40 ms per frame on average over 60 s: p50 5.60, p99 7.06 ms, and a single frame of 172 ms. Frames arrive every 16.7 ms, with p99 16.8 and max 100 ms. [measured]
4. **The bead chains had one cause, now fixed.** A long backward trace cut through the logs. Traced in parts that bend around the wood, the share of strongly periodic flame columns at 100% fell from 15.4% to 3.7% over 60 s on seed 1. On the final build it is 2.4% at 60% and 4.8% at 100%. The stacked arcs of the second round do not show on the final pile. See "Repetition". [measured]
5. **Logs that rest on each other.** The pile is laid out in three dimensions: each log is dropped onto the bed and the logs laid before it, and no two pass through each other. Most ends are charred, broken or split. The bed is broken charcoal with ash between, and a smouldering fire lights its wall. [measured, checked by eye and by the critic]
6. **No blocker to a fresh eye, six majors.** The last critic round found the logs blocky, not black enough and alike from hearth to hearth, the logs pointing at the viewer like dates or pinecones, their ends smooth, and the bed still like gravel. See "What is open".

## Architecture

| Part | Files | Job |
|---|---|---|
| Host | `main.ts`, `meter.ts` | WebGPU device, canvas, rAF loop, frame cap, keys and panel, quality governor, the meter, hooks for the headless tools |
| Fire | `fire.ts`, `life.ts`, `scene.ts`, `rng.ts` | the opening, the spread and chimney easing, the slow weather, the pile laid out in three dimensions, SplitMix64 and value noise as in `noise.rs` |
| Grid | `grid.ts`, `gpu/grid.wgsl`, `gpu/solver.wgsl` | one storage buffer per batch of grids, one kernel per solver pass, multigrid V-cycles. The same kernels step the front view (a batch of one) and the side views (a batch of slices) |
| Fire kernels | `gpu/fire.wgsl`, `gpu/scene.wgsl`, `gpu/sparks.wgsl` | gusts, the wood's gas and embers per column with their totals, the side views' feed and swing, the puffing, the hearth laid into the grid as the picture shows it, sealed pockets, the chimney's draft, resampling on resize, sparks |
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

The hearth's surfaces are drawn once per layout, into three textures at canvas resolution. Four rays per pixel look down at 14°: a point `z` toward the viewer shows `0.25 z` lower. Each ray meets the logs as tapered cylinders with flat cut ends, three cones each for their girth, and marches the bed of coals as a height field. Bare floor and back wall lie behind. A layout costs about 28 ms at 1280x720 and 55 ms at 2560x1440, the flow's grid and the logs' walls included: a frame or three, on a resize or a change of spread. [measured]

- **Pacing.** A fixed 60 Hz step with an accumulator, at most three steps per frame. Time beyond three steps is dropped, so a GPU that cannot keep up shows the fire slower rather than queueing work. Frames are capped at 60 by default, by a deadline: a display's frame is drawn once 1/60 s has passed since the last one drawn, and what is left over carries to the next deadline. Displays at 60, 75, 120, 144 and 165 Hz all show 60 frames a second; at 75 Hz the cadence is four frames of five. After a stall the cadence starts again rather than catching up. "As the display" draws every frame and blends toward the next step. A hidden tab gets no rAF and does no work. [measured]
- **Same steps, same fire.** The fire's opening runs on a clock that advances once per solver step, and the hearth's layout follows the spread step by step, so the fire does not depend on how many steps a display's frame asks for. Handed out one, two or three at a time, 60 steps of a fresh fire, and 102 steps across a change of spread from 0.9 to 0.8 where the hearth narrows, leave the front view's buffer the same to the bit. [measured, `npm run check:batching`]
- **Quality.** Auto steps through seven levels of render scale and grid rows, and judges by the GPU's time alone, never by the frames a second, which a display, a busy page or this side can hold back as well as the GPU. While Auto is on, the passes are timed, and each second closes a window. The target is 70% of 1/60 s, capped or not: a display's own period cannot be told from refreshes a slow GPU made it miss, so "as the display" draws every frame it can at the quality that holds 60. `budget=MS` sets the target instead. A window without valid times breaks a run of windows, and a change Auto did not make (quality or frame rate by hand, a resize, a fresh fire, a hidden tab) clears what it was counting.
  - **Down** one level after two windows in a row over the target.
  - **Up** one level after five windows in a row in which the GPU's time, times the level above's cost ratio, is at most 85% of the target. The ratio is the larger of that level's ratios of grid cells and of pixels, a bound on how much more it can cost, since the GPU's time is a sum of the two.
  - **A step up that fails,** down again within ten windows, raises that ratio to what the step cost and doubles the wait before the next, up to five minutes, so a steady load cannot cycle.
  - The window after each change is skipped, since it holds the regrid.
  - **Without timestamps,** Auto holds the level it starts at, and the settings say so; `budget` then does nothing. A lower quality is a choice in the settings.
  - Auto starts each visit at the best level. Only the quality chosen by hand is kept, and the level a lost device left.
  - High, medium and low pin a level. With `budget=0.5` at 1280x720 Auto stepped one level every three seconds from 0 to 6; with no budget, capped or as a pretend 144 Hz display at 1280x720 and at 2560x1440, it held level 0; without timestamps, with `budget=0.5`, it held level 0. At 144 Hz the solver's 60 steps a second spread over more frames, so the GPU's time per frame falls with the period. [measured]
- **A lost device** reloads the page one level lower, at most twice in a row, and not from the lowest level. A third loss, or one at the lowest level, shows the page's message. A pinned quality, and Auto's best level for the visit, start no higher than the level a loss left it at. Where the count cannot be stored, the page shows the message rather than reload. [measured, with a pretend loss] A minute of burning clears the count.
- **Intensity.** The control runs from 0 to 100% and shows the gas with it, as `60% (81 l/s)`. The wood gives off 1 + A (e^(k p) − 1) litres a second per meter of burning bed at `p` percent, with k = 0.04435 and A = 5.988 from the anchors 1, 50 and 500 l/s at 0, 50 and 100%. The gas is the same at every spread, as the terminal is to have it. Arrow keys step 1%. Keys pressed in the settings stay there, for their lists, sliders and button; Escape closes the settings from anywhere. The mouse wheel steps to the next multiple of 5%. A fresh fire draws 20 to 80%.
- **Saved settings and fresh fires.** Every visit starts at 60% and spread 0.9, which looks best in a browser window; the terminal keeps 1. The draft, the chimney and the sparks are each drawn as a tenth from 0.2 to 0.8. A fresh fire, by `r` or the panel, draws those and its intensity, a whole percent from 20% to 80%, and keeps the spread. The draws come from a generator keyed by the seed, so an address with `seed=N` lights the same fire. Local storage keeps only the frame rate, the quality, the meter, and after a lost device the losses in a row and the level they left.
- **Gear.** A gear at the top right, in the meter's row and as tall as its digits, opens the settings. It is one SVG path in the meter's red, leaning and glowing as the digits do, so it is sharp at any pixel ratio. It shows while the mouse moves over the window, fades 1.2 s after it rests or at once when it leaves, shows for 4 s after a tap on a touch screen, and is a button labelled "Settings" that the keyboard reaches and that stays in sight while it has the focus.
- **Meter.** `m` shows frames a second, this side's milliseconds per frame and the GPU's, in red seven-segment digits. They lean, end in bevels with thin gaps, glow softly over faint ghosts of the unlit segments, and are drawn on a canvas of their own at device pixels. Timestamps are written only while the meter shows, while Auto chooses the quality, or when a budget is asked for.
- **Device limits.** The grid's buffer is bound whole, so it must fit the device's `maxStorageBufferBindingSize` and `maxBufferSize`. The page chooses the most rows up to the level's that fit, at the start and on every resize: at 1200x300 a device that binds 128 MiB gets 1408x320 cells, 96 MB, where 1728x384 would need 141 MB. Rows asked for are first rounded as the grid rounds them, so `grid=64` gives 128. If no grid fits, or the device turns down anything while the fire is laid out, the page shows its message. [measured, with the limit capped in the page]
- **GPU memory.** Each grid, layout and canvas size owns its buffers and textures, and lets go of them when it is replaced. Across relights, changes of spread, resizes and changes of rows, the live count stays at 66 buffers and 33 to 36 textures; the fourth round's build gained 42 buffers and 5 textures with each relight. [measured]
- **Zero allocation in the loop.** Uniforms and pass descriptors are preallocated. The canvas view per frame is the API's own.

## Where it departs from the terminal, and why

| Departure | Why |
|---|---|
| **Fast air is traced back in parts of at most 1.5 cells,** up to 16 parts. | Gas rises 10 to 25 cells in one step. A trace in one or two long legs cut through a log and took up the stillness inside the wood, so above every log a layer one step's rise thick stood still each step and rose as a chain of beads. Traced in parts, the path bends around the log as the flow does. See "Repetition". |
| **Two solver substeps of 1/120 s for the front view.** | Halving the step halved the beads before their cause was found. With the trace in parts, one substep beads about as little in 20 s runs, but it was not checked by eye or over a minute, so two stay. The side views keep the step they were tuned at. Costs about 1.5 ms at 1440p. [measured] |
| **Seeded gusts through the open front.** Three sizes, 0.15 to 1 m along the bed and 0.3 to 3 s in time, with a strength that wanders over 10 s. They change how much room air the gas mixes in, how much of the draft comes in low down, and they sway the air near the bed. | A laminar 2D flow sheds regular vortices. Real room air is never steady. |
| **The patterns of the wood's gas slide along the bed,** by up to 0.3 m over a minute, and stretch by 5 cm over 20 s. | So the hot spots wander over the logs and no spot replays itself. |
| **Each surface keeps its own heat.** Char, logs and embers follow, over 2 s, the temperature at which the air reaching them lets them burn. That air is the air passing in the picture plus the room air drawn through the open front, gusts and all. On top come what the flames give by their light and the gas by its heat. Wood above the bed runs 220 K cooler than the embers. The glow is blackbody light from that heat. | The embers breathe with the drafts, and the char brightens under a flame and dims after it, from the flow itself. This replaces the terminal's noise. |
| **The embers' light feeds the fire light, and lights the room directly.** Each surface gets the bed's glow, gathered along 40 cm of bed, as much as a strip of embers 20 cm deep fills of its view below, on faces turned to it. | A smouldering bed lights its wall and the logs over it. The bed is one thin row of the grid, so the fire light's wide blur diluted it far more than a real bed's depth would. |
| **The eye adapts to a dim picture,** at most eightfold, over 2 s, only upward. | A bed of embers alone is shown as an eye used to the dark sees it. A burning fire keeps its exposure. |
| **A pile of logs laid out in three dimensions.** The middle row keeps the terminal's places along the bed, each log stretched or shortened by up to 15%. Each log is a tapered cylinder, its girth swelling and narrowing by up to 14% along it, dropped onto the bed and the logs laid before it: it rests on the line over its supports that puts its middle lowest, the upper hull of 49 points of support, each found against the logs below as flat-ended cylinders. In the gaps of the middle row a log points at the viewer where it fits, or lies across the gap on the ends of the logs either side. Logs lie along the back, and now and then one leans from the front of the bed onto the middle row. A log that would rest steeper than 24° is left out. | The owner asked for a pile stacked in depth, resting on itself. The flow meets the middle row and the logs in its gaps as walls, as the picture shows them; gas passes in front of and behind the others. |
| **Most log ends are charred, broken or split,** up to 5 cm back from where the log was cut: a cut burnt round at its rim, a break with jagged splinters, or a split with a side gone, by the log's number. A ray that enters a log near an end marches through it to where its wood begins; along the middle the cones answer. The flow meets the logs as plain cylinders. | The owner asked for ends that are not clean saw cuts. Marching the ends in the flow's shader made it take seconds to build. |
| **Logs are charred nearly all over and near black.** Bark is left in ragged patches on cool tops, its ridges raised so they catch the light, breaking into plates and spaced differently from log to log. Fissures in the char open along part of a block's edge and glow only as hot as the char is. Where a log lies in the coals its underside, and a fissure low on a log near the embers, reads the bed's heat. | Logs in a fire are black; a net of glowing outlines read as polygon webs in low light, and smouldering logs need their cracks to glow. |
| **The bed is broken charcoal** of three sizes, 0.8 to 2.6 cm: each lump its cell of cellular noise pulled in from its neighbours by a gap of its own, its top broken off at a slant, with fine ash and dust between. Most lumps are black and cracked across; a fifth glow along wandering cracks and one in fourteen all over, fewer toward the cooler front. The base ramps up from a broken front edge, with loose lumps before it and past its ends, where it thins into the floor. Each lump reads the bed's heat a few centimeters along the bed, so neighbours glow out of step. | The owner asked for broken charcoal: angular, cracked, uneven, mostly dark. Rounded coals read as gravel, and an even glow as lava. |
| **The chimney draws 0.5 m/s through a wide throat, rising to 1 m/s through the narrowest.** | At 0.5 a narrow throat barely gathered the flames. |
| **Sparks flutter:** the air pushes a tumbling flake sideways with its spin. | Straight streaks read as scratches. |
| **Momentum diffuses at 2e-4 m²/s, less what transport already gives (h² / 12 dt).** | At 2.1 mm cells the grid's own damping is a tenth of what the terminal's 6 mm cells gave, and hot gas spun up past 100 m/s. With it, the flame height held equal at 128, 256 and 384 rows in the first round. [measured] |
| **Heat, fuel and soot diffuse at their physical rate in several passes.** | The terminal caps explicit diffusion at 0.2 per step, which undershoots on fine grids. |
| **Grid sizes are multiples of 64.** | The multigrid halves six times, so the coarsest level fits one workgroup and its sweeps run in workgroup memory. |
| **Exposure 2.5 (terminal 4), wide glow 0.03 (0.06), haze 0.12 (0.25), and the glow spreads all light.** | At full resolution the dim upper flame read as a wall of orange. |
| **Spark trails span 1/100 s and fade over 6 ms, with little glow.** | The terminal's 1/30 s trail is a long even hairline at high resolution, and at 100% a 1/60 s trail read as a needle. A wide glow read as a lens orb. |
| **The flames' light reaches three cells into the wood before upsampling.** | Otherwise a chain of dark beads ran along every log's outline. |

A JavaScript port of `pressure.rs` and the GPU multigrid agree to 8e-6 m/s after one V-cycle on the same problem. [measured]

## Repetition

`web/tools/repetition.mjs` measures it from the solver's own fields, with the light as the dump computes it, on seed 1 at 1280x720:

- **beads:** in each column of flame, the autocorrelation of the light's wiggle around a 3 cm running mean, over vertical lags up to 8 cm. The score is the strongest repeat beyond the first dip. A column scoring above 0.3 counts as strongly periodic.
- **replay:** at 342 fixed points, every sixth column in sight at 0.15, 0.25 and 0.35 m up, after a 4 s running mean is taken off, the light's autocorrelation at lags of 1.5 to 25 s. Each point counts by how much its light moves.
- **peaks:** the same points' spectra from 0.3 to 7 Hz, summed, and the most any frequency stands out from those within a quarter of it either side. Noise scores about 1.3 to 1.5.

**Why the peak score rose in the second round.** It was the median over points of each point's strongest frequency against its median one, over only the points whose light reached 0.2. A quiet point has a tiny median power and a huge ratio, so the score followed how many quiet points got in: runs that counted 251 or 255 points scored 34 to 137, runs that counted 339 scored about 5. Which points got in changed with the fire. Summed over the same points every run, against the global median, it then peaked at the lowest frequency, the rise of power toward slow drift. Against its neighbours, a frequency stands out only for a rhythm. [measured]

**The cause of the beads.** They were spaced one solver step's rise apart, and stood over the logs. Near the roots gas rises 10 to 25 cells a step at 100%. The trace went back in one leg, through a velocity found halfway. From a cell above a log, that halfway point or the end lay inside the wood, where the air is still. So each step a layer one step's rise thick over every log stood still, and rose as one bead. Traced in parts of at most 1.5 cells, the last one shorter, the path follows the flow around the log.

Seed 1, 60 s each, on an otherwise idle GPU [measured]:

| Build | Intensity | Bead score | Periodic columns | Replay | Peaks |
|---|---|---|---|---|---|
| second round, final (`7a61abd`) | 60% | 0.064 | 3.3% | 0.153 | 1.34 |
| second round, final (`7a61abd`) | 100% | 0.074 | 3.7% | 0.183 | 7.8 at 4.1 Hz |
| this round, trace in one leg | 60% | 0.050 | 2.0% | 0.160 | 1.24 |
| this round, trace in one leg | 100% | 0.082 | 6.7% | 0.193 | 10.7 at 4.2 Hz |
| this round, final (`4417a96`) | 60% | 0.062 | 2.4% | 0.159 | 1.31 |
| this round, final (`4417a96`) | 100% | 0.066 | 4.8% | 0.193 | 9.7 at 4.2 Hz |

- **Beads** repeat exactly from run to run: trust their changes. The trace in parts against one leg on the same pile: 6.7% to 4.8% at 100%. The new pile moves the gaps the flames rise from, so builds with different piles compare only roughly.
- **Replay and peaks** need care. The fire is deterministic: three fresh runs of 30 s, idle or beside another GPU job, gave identical fields, and two back-to-back runs of the tool gave identical numbers. Yet the same page gave two or three different outcomes in the minute after the bead phase, across batches made while other GPU work ran: replay 0.14 to 0.19 for the same page, and a 4.1 Hz peak of 8 to 11 in some runs of a page and 1.3 in others. The cause is not found: no atomics, no clock and no randomness reach the simulation, and its reductions use barriers. Read replay as unchanged across builds, and the peaks as a 4.2 Hz rhythm at 100% that comes and goes. Real fires of this size puff at about 1.5/√D ≈ 3 Hz, so a flicker near there is in character.
- **Ruled out for the beads,** at intensity 1 over 20 s before the fix: no vorticity confinement, no expansion, no puffing, MacCormack transport, and traces stopped at the wood. With one substep, field values at the roots turned round on 73 to 75% of steps, unchanged with no entrainment, expansion, necking or confinement, or with eight V-cycles. After the fix, at 100%: no necking, expansion, entrainment or confinement moved them.
- **The stacked arcs** of the second round, 2.5 cm apart in a few roaring columns above a leaning log, followed the time step. Ruled out: entrainment at half and double, expansion, necking, confinement, the rim that fills the wood's edge cells, parts of equal length, the diffusion passes' buffers, and the pressure solve's iterations. On the final pile they do not show in five frames at 100% over seeds 1, 4 and 7 and 20 to 45 s. Their source was not found; they formed where the old pile put a log.
- **Frames 20 s apart,** checked by the critic, show no recurring flame shape. The columns stand at the same places, set by the gaps between the logs.

## Grid sizes

The default is 384 rows at full quality: cells of 2.1 mm. The width follows the canvas, plus 0.15 m past each side, rounded up to 64. At 16:9 that is 832x384, or 319,488 cells, with 7 side views of 40x36. The front and side buffers take 69.5 MB. At 2560x1440 the canvas textures add about 90 MB. [measured, derived]

Finer grids hardly add detail. Heat and soot diffuse over about √(D t) = 1 cm in the 0.5 s a flame lives. [derived]

## GPU time

Mean GPU milliseconds per frame from timestamp queries. Headless Chrome with `--enable-webgpu-developer-features` for unquantized timestamps, rAF at 60 Hz, seed 1, default settings. 20 s per row; the gate row is 60 s on the final build, the others on the earlier build. [measured]

| Canvas | Grid | GPU mean | p99 | max | front | sides | all per-step | all per-frame | CPU per frame |
|---|---|---|---|---|---|---|---|---|---|
| 2560x1440 (60 s gate) | 832x384 | 4.54 | 6.68 | 76.8 | 2.72 | 0.52 | 3.63 | 0.90 | 0.18 |
| 1280x720 | 832x384 | 5.02 | 6.93 | 69.0 | 3.42 | 0.51 | 4.62 | 0.41 | 0.21 |
| 1920x1080 | 832x384 | 5.01 | 6.77 | 68.0 | 3.34 | 0.50 | 4.51 | 0.53 | 0.21 |
| 3840x2160 | 832x384 | 5.22 | 6.70 | 21.2 | 2.78 | 0.77 | 4.08 | 1.15 | 0.20 |
| 2560x1440 | 576x256 | 3.72 | 8.46 | 22.0 | 2.17 | 0.41 | 2.99 | 0.73 | 0.21 |
| 2560x1440 | 1152x512 | 5.31 | 6.70 | 6.9 | 3.53 | 0.55 | 4.60 | 0.47 | 0.20 |

- **The gate.** At 2560x1440 the target is a mean of 8 ms or less. On the final build, a 60 s run gives 5.40 ms mean, p50 5.60, p99 7.06 ms, and one frame of 172 ms that stretched one frame interval to 100 ms; intervals p50 16.7 and p99 16.8 ms. Per frame: composite 0.75, glow 0.18, tone 0.06 ms; per step: front 3.56, sides 0.43, sources 0.12, sparks 0.05, light 0.24 ms. [measured] The build before the governor's rewrite gave 5.57 ms mean, p99 6.40, max 10.2 ms. On the fifth round's first fixes, two 60 s runs gave 4.98 ms mean, p50 5.29, p99 6.49, max 70.9 ms, with frame intervals p99 16.8 and max 16.9 ms; and 5.23 ms mean, p50 5.06, p99 7.57, with one frame of 210 ms that delayed the display by one interval of 133 ms. Per frame in the first: composite 0.70, glow 0.22, tone 0.08 ms; per step: front 2.79, sides 0.67, sources 0.16, sparks 0.05, light 0.24 ms. [measured] The fourth round's 60 s run, on `c86a0ea`, the build the critic judged, gives 4.54 ms, with p50 4.75, p99 6.68 and one frame of 76.8 ms that did not delay a frame: intervals p50 16.7, p99 16.8, max 17.5 ms. A run of the same build an hour earlier gave 5.57 ms mean, p99 6.35 and max 6.58 ms, and the third round's 5.61 ms; the spread between runs is not explained. Per frame: composite 0.63, glow 0.19, tone 0.07 ms; per step: front 2.72, sides 0.52, sources 0.14, sparks 0.05, light 0.21 ms. The composite is about 0.5 ms more than before the bed's light on the room, nine reads of the bed's heat per pixel. [measured]
- **What limits it.** The front step takes about 3 ms of that: transport and two V-cycles, twice per step. The side views take 0.5 to 0.9 ms. Their grids are tiny, so dispatch count bounds them. [derived from pass times; no profile of dispatch overhead]
- **Single slow frames** of 20 to 70 ms show in some 20 s runs, at random. They are not explained. The frame intervals stayed at p99 16.8 ms. [measured]
- **Not measured:** power at idle or on a laptop, any integrated GPU, and real displays above 60 Hz; the cap was checked with made-up timestamps and a pretend display.

## Download size

`dist/index.html` is 141.5 KB, 49.3 KB gzipped, with no runtime dependencies. Development dependencies are pinned: TypeScript 7.0.2, esbuild 0.28.2, @webgpu/types 0.1.74, and playwright-core 1.65.1 for the headless tools. [measured]

## Browser support, late November 2026

- **Chrome and Edge** shipped WebGPU in version 113 on Windows, macOS and ChromeOS, and in Chrome 121 on Android 12 or newer with Qualcomm or ARM GPUs. Linux came in Chrome 144 for Intel GPUs and 147 for NVIDIA, with other GPUs behind a flag. [read, [Wikipedia](https://en.wikipedia.org/wiki/WebGPU), [gpuweb implementation status](https://github.com/gpuweb/gpuweb/wiki/Implementation-Status)]
- **Firefox** shipped it in version 141 on Windows in July 2025. Linux and Android were still in pre-release builds as of August 2026. [read, [Wikipedia](https://en.wikipedia.org/wiki/WebGPU), [Firefox](https://en.wikipedia.org/wiki/Firefox)]
- **Safari** shipped it in Safari 26 in September 2025, on macOS, iOS and iPadOS. [read, [Wikipedia](https://en.wikipedia.org/wiki/WebGPU)]
- The page names these in its "needs WebGPU" message. One analysis estimates 84% of browsers can run WebGPU. [read, [Enterno](https://enterno.io/en/s/research-webgpu-adoption-browsers-2026)]

## How it was checked

All runs were headless, with no window. `web/tools/capture.mjs` writes frames through the page's own render path into a texture that is read back. It first renders 4 s of frames, so the eye has adapted as a viewer's would.

- **Frames at 2560x1440,** judged by a fresh visual critic in each of ten rounds, two of them in the fourth. The last saw a fresh start, six consecutive frames and 20 s later, two more hearths, 100%, a compact fire, 0%, 20%, and three 1:1 crops of the logs and the bed. It saw only the frames and `VISION.md`, and judged neither flame height nor the strongest setting's flames. The build after it differs only in the flow's walls at the logs' broken ends and in guards against zero-length normals.
- **By eye,** the logs and the bed at 1:1 and 4×, smouldering, a fresh start, and the page with the gear and the meter showing over a burning fire, at device pixel ratios 1 and 2.
- **The pile,** on 28 hearths, seeds 1 to 7 at spreads 0, 0.5, 0.9 and 1 at 2560x1440: points on every log's surface, 41 along by 24 around, tested against every other log as drawn, taper and girth included. None lies inside another. Broken ends only take wood away. [measured]
- **The gear and the draws,** headless: the gear shows while the mouse moves and is gone 2.6 s after it rests, at ratios 1 and 2; it shows on a tap; leaving the window hides it; Tab reaches it and Enter opens the settings; a click on it opens them. `seed=5` starts at 60%, spread 0.9, draft 0.6, chimney 0.4, sparks 0.8, the same on a second visit. Two fresh fires kept spread 0.5 and drew 72%, 0.6, 0.4, 0.4 and then 0.5, 0.5. No console errors. Headless Chrome does not advance the gear's fade after a key, so its showing under focus is checked by its class. [measured]
- **Startup.** With the flow marching the broken ends, the page took about 8 s to show anything, while its shaders built. With cylinders for the flow it is ready in 0.14 to 0.35 s and burning, more than a thousand hot cells, after 8.2 to 8.6 s, against 5.8 to 6.9 s for the third round's build: the fire's opening, and the hearth's shader building at its first draw. [measured]
- **Repetition and GPU time,** with the tools above.
- **Correctness, after the fifth round's two reviews,** which changed no pixel: a 60% frame at 12 s on seed 1 at 2560x1440 is the same to the bit as the fourth round's. [measured]
  - `npm test` runs unit tests that need no GPU, in CI too: the frame cap with made-up display timestamps at 50 to 165 Hz, with jitter and after a stall; the grid chosen against device limits and rounded rows; and the governor with made-up GPU times: steady loads of every size and split from every level, 600 windows each, settling and never changing again; a GPU too slow, stepping down and settling; a spike, and the climb back; a cliff in cost, tried once; a budget; no timestamps; windows with no valid times, which teach nothing; a change made by hand, not taken for a failed step up;
  - the page's own loop under a pretend display, its rAF at a fixed rate: 60.0 frames a second at 60, 75, 120, 144 and 165 Hz capped, and 144.0 at 144 Hz as the display;
  - `npm run check:batching` builds the page, then hands out steps one, two or three to a frame: the buffers are the same to the bit. With the opening's clock as it was, 16 of their fields differ after 60 steps; with the layout checked once a frame, the solid cells and the gas and heat laid in differ after the change of spread;
  - Auto on the page: the levels above under budgets, displays and timestamps; a stored Auto level from an older version is ignored, and a visit after a budget run starts at level 0;
  - `grid=64` burns on a 320x128 grid;
  - the sealed pockets of the hearth, now flooded between two masks, are the same as before at four sizes, spreads and seeds;
  - the grid against a device limit capped in the page: 128 MiB at 1200x300, 100 MB with a resize from 1280x720 to 1200x300, and 8 MiB, which shows the message with the canvas hidden;
  - in the settings, Up and Down on the frame rate and the quality change those and not the intensity; Up on the intensity's slider moves it once; Escape on a focused list closes the settings; with the button for a fresh fire focused, arrows, `w` and `m` change nothing; the arrow keys work again once the focus leaves;
  - live buffers and textures, counted by wrapping the device's calls, across three relights, four spreads, four resizes and four changes of rows;
  - a lost device, pretended by the page: from Auto at level 0 it reloads at levels 1 and 2 and then shows the message; at a pinned High after a loss at level 3 it starts at 3; at the lowest level it shows the message at once; with storage refusing writes it shows the message and does not reload.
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
- **Flame height,** by the dump's measure at seed 1, a fresh start at 60% (81 l/s), spread 0.9 and seed 1's draws: 0.38 m above the bed on average, 0.40 half the time, 0.63 a tenth of the time. The third round gave 0.36, 0.39 and 0.54 at spread 1, draft 0.3 and chimney 0.8, and the first round 0.30, 0.32 and 0.44, equal to the terminal. It was left untuned, as the owner asked. [measured]

## What is open

From the last critic round of the fourth round. No blocker, no log through another, no tiling or banding, and the wall lit at every setting. Majors:

1. **The logs read as squared blocks,** of near constant thickness, some surfaces folding like cloth where the bark's relief is strong.
2. **The logs are not black enough and do not glow:** lit tops show pale grain, and smouldering logs show little of their glowing cracks.
3. **Their ends read as smooth or flat cuts** more than breaks, apart from a few.
4. **The logs pointing at the viewer read as dates, potatoes or pinecones:** their broken ends, seen whole, are wrinkled ovoids with a sheen.
5. **The bed reads as gravel or faceted rock:** lumps of similar size packed with black gaps, glowing faces flat and hard-edged.
6. **Every hearth puts its middle logs in the same places,** the terminal's slots.

Minors: the floor beside the bed's ends is dark; a smouldering fire lights the wall more than a low one; some sparks carry a round glow like a lens orb; a raised log end in the compact fire may look unsupported; the wall may show a faint fine grid at 1:1. Motion between consecutive frames is smooth, and the fire 20 s later differs. An earlier pass also found the flames moving fast for a calm fire on seed 1, whose draws give it a narrow chimney.

The logs and the bed are the hearth's drawing. Four rounds have moved them from paint to three dimensions, but a fresh eye still reads them as made rather than burnt. Real reference photographs to judge against would help the next round more than another pass by the same critic.

## The terminal's livelier fire

`lively-fire.md` describes the models the terminal took up in `5fde536`. The web's are of the same kind:

| Model | Terminal | Web |
|---|---|---|
| Beads | the velocity traced in two half steps | traces in parts of at most 1.5 cells; same cause, a trace that misses the path at the flames' edges |
| Gusts | one inflow factor along the bed, three octaves of 0.4, 0.2, 0.1 m living 2.5, 1, 0.4 s, swing 0.15 + 0.25 × unrest | three sizes from 0.15 to 1 m living 0.3 to 3 s, swing wandering over 10 s, not tied to the draft |
| What gusts act on | the draft, entrainment, the restless eddies, smouldering char, sparks, the glow | entrainment, the draft's inflow low down, the air's sway near the bed, the glow's oxygen |
| Wandering hot spots | the sources' patches looked up at x + 0.1 m × N(x / 0.4 m, t / 8 s) | the patterns slide up to 0.3 m over a minute and 5 cm over 20 s |
| Glowing wood | one temperature per column over 1230 K, toward 150 K (√f − 1) + 60 K × F, 0.8 s warming and 2.5 s cooling | one per cell, toward the temperature its air lets it burn at plus the flames' light and gas, 2 s both ways |
| Top of the scale | gas held to 2 m/s out of its layer, the rest spread over the wood | not done; left for the 3D solver at the top of the range |

To bring them closer: tie the gusts' swing to the draft control, let them act on sparks and smouldering char, and warm the glow faster than it cools. None changes the look by much; the terminal found the gusts subtle too.

## A true 3D solver

A 3D grid of the same 2.1 mm over the 0.25 m depth would hold about 38 million cells and need several GB. At 6 mm, about 280x128x40 or 1.4 million cells, it fits easily. A 3D MAC solver with multigrid would likely take a few ms per step on this GPU, and a ray march of about 40 samples per pixel through the depth 1–2 ms at 1440p. [guess, from this solver's cost per cell] It looks feasible on desktop GPUs and out of reach at 60 Hz on integrated ones. It would answer the flames' fine structure at its root: depth breaks up the 2D vortex streets and gives flames their fine 3D structure. It is a new model, not a port.

## Open questions for the owner

1. **Flame height and the top of the scale,** with the 3D solver spike for the top of the range.
2. **The hearth's look.** Reference photographs of a burning pile and its bed to draw against, or accept the drawn look for now?
