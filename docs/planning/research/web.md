# The web version

Research for step 5a. It records how the browser fireplace is built, where it departs from the terminal's fire and why, what it costs, how it was checked, and what is open. The terminal's fire in `src/fire/` is the reference for the model. The web version is its own reading of `VISION.md` on its own stack.

**[measured]** means run on the final build of the pull request, in headless Chrome 158 on an RTX 3090 (driver 610.88) under Windows 11, at a device pixel ratio of 1. **[read]** links a source. **[derived]** is arithmetic on measured numbers. **[guess]** is a judgment not yet measured.

## Summary

1. **One file.** `web/dist/index.html` is 110.1 KB, 37.3 KB gzipped. It holds the TypeScript, bundled and minified by esbuild, and the WGSL, stripped by a regular expression. It works from any path and from disk, with no special headers. [measured]
2. **The whole fire runs on the GPU.** This covers the front view, the side views, the wood's gas, the sparks, and the light at the canvas's own pixels. The CPU keeps the clock, the slow weather and the layout of the logs: 0.2 ms per frame. [measured]
3. **The same physics as the terminal.** The dump's flame height, measured the same way on the GPU fire at seed 1 and default settings, is 0.30 m on average, 0.32 m half the time and 0.44 m a tenth of the time. The terminal gives the same three numbers. One seed lays out the same logs in both. [measured]
4. **Fast enough with room to spare.** At 2560x1440 with an 832x384 grid of 2.1 mm cells, the GPU takes 4.9 ms per frame on average over 60 s: p99 6.3 ms, max 13.5 ms. Frames arrive every 16.7 ms, with p99 16.8 ms. [measured]
5. **Not yet a real fire to a fresh eye.** Three rounds of a visual critic that saw only the frames and `VISION.md` left three blockers:
   - a chain of dark holes inside some flame columns;
   - logs and ember bed that read as procedural;
   - flames that look too tall over the wood.

   See "What is open".

## Architecture

`web/src/` holds about 5,100 lines of TypeScript and WGSL, comments included.

| Part | Files | Job |
|---|---|---|
| Host | `main.ts` | WebGPU device, canvas, rAF loop, keys and panel, quality governor, hooks for the headless tools |
| Fire | `fire.ts`, `life.ts`, `scene.ts`, `rng.ts` | the opening, the spread and the chimney easing, the slow weather, the layout of the logs, SplitMix64 and value noise as in `noise.rs` |
| Grid | `grid.ts`, `gpu/grid.wgsl`, `gpu/solver.wgsl` | one storage buffer per batch of grids, one kernel per solver pass, multigrid V-cycles. The same kernels step the front view (a batch of one) and the side views (a batch of slices) |
| Fire kernels | `gpu/fire.wgsl`, `gpu/scene.wgsl`, `gpu/sparks.wgsl` | the wood's gas and embers per column with their totals, the side views' feed and swing, the puffing, the hearth laid into the grid, sealed pockets, the chimney's draft, resampling on resize, sparks |
| Light | `render.ts`, `gpu/emit.wgsl`, `gpu/pyramid.wgsl`, `gpu/frame.wgsl`, `gpu/composite.wgsl`, `gpu/surfaces.wgsl`, `gpu/tone.wgsl` | emission and cover, the fire light on the hearth, the hearth's surfaces, the composite, spark streaks, glow, tone curve |

Each 1/60 s step encodes one command buffer, with one compute pass per stage so each can be timed:

1. **Sources.** The eddies' stream function, the wood's gas and the embers per column (one workgroup per column), and one workgroup for the totals. The totals give the gas scale, the gas and heat of each 0.25 m stretch, and running sums over the columns for picking sparks.
2. **Sides.** Feed the slices, step all of them in one batch, update their swing, and write the front view's puffing.
3. **Front.** The solver as in `Sim::step`, then the necking.
4. **Sparks.** One workgroup of 256 slots draws the Poisson count and the pops, throws sparks at picked cells, and flies them in two parts.
5. **Light.** Emission and cover at the grid's resolution. Then a pyramid of the flames' luminance with Gaussian blurs: the near light at 3 cm and the far light at 14, 35 and 80 cm.

Each displayed frame:

1. Blend the last two steps' emission.
2. Compute the embers' temperature per canvas column.
3. Composite the hearth and the flames in linear light into an `rgba16float` target.
4. Draw the sparks additively.
5. Halve the target for the eye's glow.
6. Tone map to the canvas with dither.

The hearth's surfaces are drawn once per layout, into three textures at canvas resolution.

- **Pacing.** A fixed 60 Hz step with an accumulator, at most three steps per frame. Faster displays blend toward the next step, and the spark trails end where the display has come to. A hidden tab gets no rAF and does no work. Time beyond three steps is dropped, so a GPU that cannot keep up shows the fire slower rather than queueing work.
- **Quality governor.** Each second it compares the frames the display could show with those it got, and the GPU time with the frame's budget. It steps through seven levels of render scale and grid rows, scale first, one level a second. It keeps the level in local storage. `budget=MS` caps the GPU time per frame, to keep a laptop cool. With `budget=2` at 2560x1440 it stepped from level 0 to 6 within 12 s, one level a second once it fell behind. [measured] A device loss reloads one level lower.
- **Zero allocation in the loop.** Uniforms and pass descriptors are preallocated. The canvas view per frame is the API's own.

## Where it departs from the terminal, and why

| Departure | Why |
|---|---|
| **Momentum diffuses at 2e-4 m²/s, less what transport already gives (h² / 12 dt).** | At 2.1 mm cells the grid's own damping is a tenth of what the terminal's 6 mm cells gave. Hot gas under the closed top then spun up past 100 m/s within 18 s. With the viscosity, the flame height matches the terminal at 128, 256 and 384 rows (0.32, 0.30 and 0.30 m on average). [measured] |
| **Heat, fuel and soot diffuse at their physical rate in several passes.** | The terminal caps explicit diffusion at 0.2 per step, which undershoots on fine grids. |
| **Grid sizes are multiples of 64, not 16.** | The multigrid halves six times, so the coarsest level fits one workgroup, and its 100 sweeps run in workgroup memory in one dispatch. |
| **The glow spreads all light, not only the flames'.** | Scatter in the eye applies to embers and sparks too. |
| **Exposure 2.5 (terminal 4), wide glow 0.03 (0.06), haze 0.12 (0.25).** | At full resolution the dim upper flame and its haze read as a wall of orange to the critic. The lower exposure lets the tips fall to deep red and leaves the top third dark. The flame cores clip less. |
| **Spark trails span one 60 Hz frame and fade over 6 ms (terminal: 1/30 s and 20 ms).** | At high resolution the terminal's trail is a long even hairline. The shorter trail with a bright head reads as a moving point. |
| **New textures for the hearth.** | Char has blocks that bulge between their cracks, a finer second net of checks, grain, and an irregular outline. Coals have domes, patchy grey ash, and veins that glow only near the wood. The stone floor has joints that spread in perspective. The bricks are worn. The terminal's surfaces, at 0.56 mm a pixel, read as flat Voronoi tiles. |
| **The flames' light reaches three cells into the wood before upsampling.** | Without it, the cubic upsampling dragged black solid cells into the band the picture draws over the wood, as a chain of dark beads along every log's outline. |
| **A chimney change during an ongoing easing finishes at once if the wood also moves. A layout change always lays the new wood after the fade.** | This saves the readback of masks the terminal keeps on the CPU. It is a rare corner. |
| **Side views restart from still air when the canvas changes width enough to change their count.** | Keeping them would mean moving every field of every slice. They settle within about a second. |

The terminal's model is otherwise ported pass for pass. A JavaScript port of `pressure.rs` and the GPU multigrid agree to 8e-6 m/s after one V-cycle on the same problem. [measured]

## Grid sizes

The default is 384 rows at full quality: cells of 2.1 mm. The width follows the canvas, plus 0.15 m past each side, rounded up to 64. At 16:9 that is 832x384, or 319,488 cells, with 7 side views of 40x36. The front and side buffers take 69.5 MB. At 2560x1440 the canvas textures add about 90 MB: the HDR target, the surfaces and the glow. [measured, derived]

Finer grids hardly add detail. Heat and soot diffuse over about √(D t) = 1 cm in the 0.5 s a flame lives, so features below about a centimeter smooth out at any grid size. [derived] 384 rows put about 3.7 canvas pixels on a cell at 1440p, and the clamped cubic upsampling fills the rest.

## GPU time

Mean GPU milliseconds per frame by pass, from timestamp queries. Headless Chrome with `--enable-webgpu-developer-features` for unquantized timestamps, rAF at 60 Hz, one step per frame, seed 1, default settings. 20 s per row after the opening; the 2560x1440 gate row is 60 s. [measured]

| Canvas | Grid | GPU mean | p99 | max | front | sides | all per-step passes | all per-frame passes | CPU per frame |
|---|---|---|---|---|---|---|---|---|---|
| 1280x720 | 832x384 | 4.24 | 6.31 | 36.6 | 2.15 | 0.99 | 3.78 | 0.51 | 0.22 |
| 1920x1080 | 832x384 | 4.65 | 10.57 | 14.1 | 2.25 | 1.14 | 4.08 | 0.62 | 0.20 |
| 2560x1440 (60 s gate) | 832x384 | 4.90 | 6.34 | 13.5 | 1.98 | 1.15 | 4.04 | 1.04 | 0.20 |
| 3840x2160 | 832x384 | 4.42 | 6.33 | 6.8 | 1.54 | 0.93 | 2.90 | 1.34 | 0.21 |
| 2560x1440 | 576x256 | 3.13 | 8.12 | 26.7 | 1.30 | 0.58 | 2.27 | 0.86 | 0.19 |
| 2560x1440 | 1152x512 | 4.98 | 6.26 | 25.1 | 2.82 | 0.90 | 4.30 | 0.68 | 0.20 |

- **The gate.** At 2560x1440 the targets are a mean and p99 of 8 ms or less and a max under one 60 Hz frame. The 60 s run meets them: 4.90, 6.34 and 13.5 ms. Frame intervals had a median of 16.7 ms, p99 16.8 ms and max 17.0 ms. [measured]
- **What limits it.** The step is about 80% of the GPU time.
  - The front view's transport and its two V-cycles take 2 ms.
  - The side views take 1 ms, though their grids are tiny. Each step of the 7 slices runs about 60 dispatches of a 40x36 grid, so dispatch count bounds them, not arithmetic. [derived from the pass times; no profile of dispatch overhead was taken]
- **Rendering at canvas resolution is cheap.** The per-frame passes take 0.5 ms at 720p and 1.3 ms at 4K. [measured]
- **The single slow frames** (25–37 ms) appear at random in some runs. They are not explained. They did not show in the frame intervals, which stayed at p99 16.8 ms. [measured]
- **Not measured:** power draw at idle or on a laptop, any integrated GPU, and displays above 60 Hz. The headless browser paces rAF at 60 Hz.

## Download size

`dist/index.html` is 110.1 KB, 37.3 KB gzipped. It has no runtime dependencies. Development dependencies are pinned: TypeScript 7.0.2, esbuild 0.28.2, @webgpu/types 0.1.74, and playwright-core 1.65.1 for the headless tools. [measured]

## Browser support, late November 2026

- **Chrome and Edge** shipped WebGPU in version 113 on Windows, macOS and ChromeOS, and in Chrome 121 on Android 12 or newer with Qualcomm or ARM GPUs. Linux came in Chrome 144 for Intel GPUs and 147 for NVIDIA, with other GPUs behind a flag. [read, [Wikipedia](https://en.wikipedia.org/wiki/WebGPU), [gpuweb implementation status](https://github.com/gpuweb/gpuweb/wiki/Implementation-Status)]
- **Firefox** shipped it in version 141 on Windows in July 2025. Linux and Android were still in pre-release builds as of August 2026. [read, [Wikipedia](https://en.wikipedia.org/wiki/WebGPU), [Firefox](https://en.wikipedia.org/wiki/Firefox)]
- **Safari** shipped it in Safari 26 in September 2025, on macOS, iOS and iPadOS. [read, [Wikipedia](https://en.wikipedia.org/wiki/WebGPU)]
- The page names these in its "needs WebGPU" message. One analysis estimates 84% of browsers can run WebGPU. [read, [Enterno](https://enterno.io/en/s/research-webgpu-adoption-browsers-2026)]

## How it was checked

All runs were headless, with no window. `web/tools/capture.mjs` writes frames through the page's own render path into a texture that is read back. A Playwright screenshot of the live page shows the same picture through the canvas.

- **Frames at 1280x720.** Spreads 0, 0.5 and 1 against intensities 0, 0.5 and 1, after 12 s, plus 6 consecutive frames. Intensity 0 shows embers and no flames. A wider spread gives a wider fire on more logs, with the same flame height.
- **Frames at 2560x1440** in seven views, plus 6 consecutive frames and 1:1 crops. They were judged three times by a visual critic that saw only the frames and `VISION.md`.
- **Terminal frames** at 640x360 and 320x180, seed 1, from `cargo run --release --example dump`. They show the same logs, and the same braided columns, at coarser pixels.
- **The live page, driven with keys:**
  - the arrows, w, c and s keys each change their setting and show a hint;
  - the settings persist in local storage;
  - `?` opens the panel and Esc closes it;
  - resizes to 900x900 and 1600x600 regrid the fire, which burns on;
  - `r` lights a fresh fire;
  - no console errors appeared.

## What is open

From the third critic round, above "minor":

1. **Dark holes inside flame columns,** evenly spaced like a chain of beads. Their spacing is about the distance the gas rises in one step. With a step of 1/120 s the chain stays and its spacing roughly halves. Taking the wood's gas along each parcel's path through the step did not remove it. So it is a time-discretization artifact of the solver at the flame roots, not the gas source. The terminal's frames show the same braid. Next to try: a second-order transport (MacCormack) for the cell fields, or treating the 25 cm depth in the render, where cool pockets thinner than the fire is deep should not cut through it. [measured, guess for the next steps]
2. **Logs and the ember bed read as procedural.** The capsule shape, one row of logs, end-on logs that read as balls, and a bed of even height. The layout is the terminal's, so a better pile, with logs crossing in depth, bark and taper, changes both versions. That is a design question for the owner.
3. **The flames look too tall for the wood.** By the dump's measure they stand where the terminal's do, inside the look checklist's 0.3–0.45 m. Gas per meter barely changes that: 0.30 m at intensity 0.6, 0.27 at 0.4, 0.26 at 0.3 [measured]. A lower flame needs faster cooling or soot burnout, or a lower view height.
4. **Intensity 1 looks close to the default,** for the same reason.
5. **A narrow chimney barely draws the flames to the middle,** as the terminal measured (0.016 of the half width).
6. **The floor and back wall get little light from the embers alone,** so a smouldering fire sits in black.
7. **Sparks are still straight streaks.** A large spark can fall through the flame, which the model allows.

## A true 3D solver

A 3D grid of the same 2.1 mm over the 0.25 m depth would hold about 38 million cells and need several GB. At 6 mm, about 280x128x40 or 1.4 million cells, it fits easily. A 3D MAC solver with multigrid would likely take a few ms per step on this GPU. A ray march of about 40 samples per pixel through the depth would take 1–2 ms at 1440p. [guess, from this solver's cost per cell] It looks feasible on desktop GPUs and out of reach at 60 Hz on integrated ones. It would remove the side views, the necking and the braid at their root. It is a new model, not a port.

## Open questions for the owner

1. **The pile of logs.** Keep the terminal's layout, or let the web version stack logs in depth, with bark and taper, and maybe the terminal too?
2. **Flame height and exposure.** Should the web fire burn lower than the terminal's? If so: a lower view height, faster cooling, or less gas at the default?
3. **HDR or display-P3 output.** Both are left out. The tone curve is tuned for sRGB, and neither could be checked on a wide-gamut display here.
4. **Hosting.** The file is ready for GitHub Pages or any static host. Where and when it goes public is yours to decide.
5. **A first device on battery.** The governor and `budget` exist, but power on a laptop was not measured. Should the default cap the frame rate on battery?
