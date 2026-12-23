# TTFP for the browser

Open the fire in a browser with WebGPU. The whole fireplace fits in one file, `index.html`, with no runtime dependencies.

Gas rises through the spaces between the logs in a shallow 3D volume. The wood and coals that feed the flames also block the flow. Each step the renderer looks through twelve layers of gas, stopping at the wood. It keeps two depths where a log cuts across a cell so individual pixels can see the flame in front of the log or behind its edge.

## Build

Tested with Node.js 22.19.

```
cd web
npm ci
npm run build          # dist/index.html, minified
npm run build:readable # the same, not minified
npm run build:dev      # readable, with GPU timing on
npm run check          # type check
npm test               # unit tests that need no GPU
```

## Run locally

```
npm run serve          # builds, then serves http://localhost:8080/
```

You can also open `dist/index.html` from disk in a browser with WebGPU. It works offline.

## Tend the fire

You can leave the fire burning on its own. Move the pointer, tap the hearth or press Tab to reach **Tend the fire**, **Add** and **Settings**. Sweep the mouse through a flame to bend it briefly.

Open **Settings** with H, the sliders button or a double-click in open air. Press ? for **Shortcuts**, including mouse and touch controls. To set a timer, open **Settings → Fire → Automatic → Wood and timer → Keep adding for**.

| Key | Action |
|---|---|
| Tab | Reach the three controls on the hearth |
| 1, 2, 3 | Choose a log, split or twig to place |
| A | Add the selected kind of wood |
| G | Move wood without dragging |
| X | Sweep wood away |
| W, F, B | Water, fuel or blowtorch |
| R, Shift+R | Light a fresh fire or return to the previous pile |
| T | Toggle the thermometer |
| U, I | With the thermometer on and Settings closed, change units or toggle the heat map |
| S, O | Toggle full screen or a small floating window, where available |
| M | Toggle the performance meter |
| P | Pause for a photo or resume |
| H, ? | Open Settings or Shortcuts |
| Escape | Close a menu, cancel placement or stop sweeping |

### Keeping the fire going

In **Settings → Fire**, **Automatic** adds wood as the pile burns down. You can still move, add or remove wood. A cold log in a corner counts less than one that can catch on the coals. Automatic waits after you move wood. Clearing the hearth by hand pauses it until you add wood, switch to Manual and back or light a fresh fire.

- **Wood and timer** sets the size of the pile and the kinds of wood to add. **Clear spent wood** retires nearly spent pieces that go dim, cover the coals or crowd the pile.
- **Keep adding for** sets a limit of 30 minutes, one hour or two hours. **Wood and timer** shows the minutes left, rounded up. At **Timer ended** the last wood burns down. Allow up to about 10 more minutes at High, 20 at Normal, 60 at Low or two hours at Smoulder. Press R or switch to Manual and back to restart. A new visit starts at **All evening**. The browser remembers the other wood settings and tending mode.

**Manual** leaves tending to you. Choose **Start with embers** to replace the pile with glowing coals. This selects **Twig**. Press A to lay it over the warm center. Add a split as it catches, then a log. Fresh wood needs time to dry and heat. Leave room for air. In a typical desktop window, two logs every eight minutes or so can keep a small fire going. The edges cool first. A few hot coals in the center can get you started again.

### Add, move or remove wood

Choose **Log**, **Split** or **Twig** in **Tend the fire**. Press on the hearth to hold one there. Turn it, move it and release to place it. Tap × or press Escape to cancel. **Add** starts with a log and remembers your choice. Tap it to lay a piece on the pile, or drag from it to place one yourself.

Tap a piece to nudge it. Drag to move it, or drag near one end to turn it. Heavy wood follows more slowly. Release in motion to throw it. Press Escape to put the pile back. Without a wheel turn you can also release where you started. Wood that already left the picture stays gone.

| While holding wood | Mouse | Touch |
|---|---|---|
| Turn end over end | Scroll. Reverse to retrace the turn or stop a spin. Past half a turn, the ends swing in depth too. | Twist a second finger around the first. |
| Pull closer or push back | Scroll sideways, or hold Shift and scroll for finer control. Right or down brings it closer. | Spread to pull closer, pinch to push back. |

Setting the depth stops a sideways drag from turning the wood. Other pieces can block a move. These controls also work when dragging from **Add**. Lift the second finger to keep dragging or the first to let go.

- **Move** (G) lets you tap once to lift a piece and again to set it down. Dragging still works. Aim with the arrows until a gold ring appears, then press Enter to lift. Aim again and press Enter to release. Escape or × cancels.
- To build a tower, lay each log across two supports and let it settle. Pull out a support and the stack can topple. A long piece can snap on impact or under load as it burns through. The fragments keep burning and can split again.
- To remove a piece, drag it onto **Remove** where **Add** was, or middle-click it. Drag with the middle button or use **Sweep** (X) to clear a path. Release to finish. Escape stops the sweep and leaves removed pieces out.
- An end outside the picture can swing back. Drag, release or throw a piece over halfway out and it fades. A piece sliding on the hearth can go a little farther, until less than a third remains in view.

### Coals and tools

Tap pale ash to brush it aside. It settles back over time. Hold to blow on the coals, then drag to blow along the bed. Hot coals glow, shed ash and throw sparks. They can light a twig again. Cold coals stay cold.

Choose a tool in **Tend the fire** and hold on the hearth to aim. The front piece shields the wood behind it. Press the same key again, choose another action or press Escape to put the tool away.

- **Water** cools the flames and wets the wood.
- **Fuel** gives a hot patch a brief flare.
- **Blowtorch** can light cold wood.

### Keyboard and remote

Aim with the arrows. Hold Shift for larger steps. Press Enter or Space to place wood or use a tool. Hold and aim to spray or sweep. Release to stop. A stream stops after five seconds without a key event. You can select wood and tools with their keys even in Settings.

On a remote, press an arrow or OK to focus **Add**. Left reaches **Tend the fire** and Right reaches **Settings**. Press OK to open a menu. In Settings use Up and Down for rows, Left and Right for choices or tabs and OK for switches. Press Up from the tabs or the first row of wood, then OK to close.

- To leave a tool or the thermometer, aim at the top. Release Up, press it again to focus ×, then press OK to close or Down to aim again.
- With **Sweep**, tap OK to remove one piece. Focus moves to ×. Press Down to aim again at the same spot or OK to finish at **Add**. Holding OK and moving still ends the sweep on release.

### Thermometer

Press T or turn on **Thermometer** in **Settings → Fire** to inspect the fire without disturbing it. Aim with the mouse, a finger or the arrows. Click, choose **Pin** or press Enter or Space over the fire to pin or release the crosshair. On touch, tap or drag to position it. U switches between °C and °F. Escape closes the thermometer.

The probe samples up to four times a second. A dash means no reading.

- **Log** blends the temperature along three sections. **Fuel left** and condition refer to the third under the tip. Compare both ends before turning a log. Fresh wood starts moist and dries with heat. Water wets the surface.
- **Spent log** holds the last reading through the first half of the fade, then gives way to whatever is behind it.
- **Embers** estimates the temperature of the coal under the tip.
- **Peak gas** finds the hottest gas in view along the probe's line of sight. Hold still to smooth the flicker over about a second. Move for a fresh reading. At the edge of a log the reading can include gas behind it. The model uses 300 K for room air and caps the gas at 1690 K.

Choose **Map** or press I to see wood and coals through the flames. Heat runs from blue through violet, red and orange to pale yellow. Spent pieces vanish at once. Exposed gas shows its peak instantly and can flicker faster than the readout. Pin a spot to compare the two views. The readout moves to the other side of a pin, or above or below it in portrait. On a remote, go left from × to **Map** and press OK, then Down to aim again. Closing the thermometer restores the usual view.

### Flames, air and sparks

In **Settings → Fire**, choose **Smoulder** for a glow with a rare flame, **Low** for small, slow-burning flames or **High** for about twice the gas release of **Normal**. On High, Automatic adds more wood to keep up. The browser remembers the flame setting. Try **Calm**, **Gentle** or **Brisk** airflow.

Open **Shape and sparks** to adjust the fire as it burns.

- **Heated area** appears when the window has room for wood on each side. Widening can add wood. Narrowing leaves the pile in place and the ends may keep burning. For a smaller bed choose **Center**, then **Fresh fire**. The seed affects the number of pieces.
- A narrow **Chimney opening** draws the flames up and in. A wide one lets them rise across the hearth.
- **Sparks** sets how often flecks fly up. **Off** lets the last ones die away.

The seed sets airflow, chimney and sparks. Opening the panel shows their ranges without changing the exact values. Choose a range to keep it for fresh fires and later visits. To keep the one already shown, click it or focus it and press Space. **Reset flames, air and sparks** restores Normal flames, a spread of 0.9 and the seed's own settings.

An address with a seed starts with that seed's values, the usual spread and your saved Flames setting. Explicit URL parameters take precedence at startup. The next fresh fire uses your saved choices.

### After a reload

The tab saves the active pile when you hide or leave it. Even an empty bed comes back. After a reload, a discarded tab or a graphics failure, the wood returns with its heat and fuel intact. Flames catch again in seconds. Time away doesn't count. After a crash you may get the last pile saved or a fresh fire. A fresh tab, a new build or an address with a `seed` starts a new fire. So does each reload when the browser blocks storage.

After **Fresh fire** or **Start with embers**, choose **Previous pile** or press Shift+R to switch back and forth. Each pile keeps its heated area, airflow, chimney, sparks and time left on the timer. Both use the current Flames and tending choices. Switching leaves saved preferences alone. Reloading keeps only the active pile. In a recording, `fire.opening` says `stack`, `embers` or `restored`. Each `relight` names the new opening.

### Pause for a photo

In the main window, release any drag or held piece. Press P or choose the pause button at the top of **Settings**. The fire and wood timer stop and the screen can sleep. **Save photo** downloads a PNG at the current drawing size without the controls. Choose **Resume**, press P again or press Escape to continue. Pause ends `ttfp.record` with a `pause` event. An interrupted `ttfp.bench` rejects the incomplete measurement.

### Display

**Settings → Display** remembers frame rate, quality, interface size, the meter and whether to keep the screen on. Resizing the controls and meter leaves the fire alone. In narrow windows the meter sits below the buttons.

- **Full screen** (S) fills the screen. Press S or Escape to return. The choice is hidden on iPhone.
- **Small window** (O) floats a resizable fire above other windows in desktop Chrome and Edge. To tend it, close the window, press O or choose **Bring the fire back** in the tab.
- **Keep the screen on** asks the browser to stay awake while the fire is visible and for five minutes after the last flame. Hiding the tab or turning this off lets the display sleep. Some browsers omit this option. Safari needs a tap or key first. If the browser declines, the page tries again on your next click or key.
- **Performance meter** (M) shows frames per second, then JavaScript and, where available, GPU milliseconds per frame.

**Frame rate** defaults to the display rhythm, capped at 60 near multiples of 60 Hz like 120 and 240. At 75, 90 or 144 Hz it follows the screen. Choose **30 fps** to draw less often. The solver still runs at 60 Hz and the renderer blends between steps. Choosing the display's default clears your override.

**Quality** can stay at High, Medium or Low. **Auto** targets 70% of the draw period for mean GPU time, or 25% on battery where Chromium reports it. The picture may soften. The battery target hasn't been tested on a real battery. At 30 fps one draw usually covers two steps and gets twice the time. **Match display** counts rates below 60 Hz as 60 Hz. The page samples the display before applying the cap. It counts missed refreshes and keeps the fastest rate until a resize or pause, so slow frames cannot increase the budget.

Auto remembers separate levels for external power and battery. It saves a reduction immediately and an increase once stable. The next visit tries one level higher, within the limit set after graphics recovery. Without GPU timing the panel says so and Auto keeps the starting level. Over bare coals the page solves and lights the air every fourth step, roughly halving GPU time. Auto can still lower the quality. The savings over coals or on the heat map alone won't raise the quality. The next log may need that time.

### URL parameters

All parameters are optional.

| Parameter | Does |
|---|---|
| `seed=N` | starts with the same logs and drawn settings at the same window size |
| `burn`, `spread`, `draft`, `chimney`, `sparks` | start values, 0 to 1. Normal flames are a `burn` of 0.6 |
| `grid=ROWS` | rows of the light projection, rounded to a multiple of 64 with a minimum of 128. The page reduces this to fit device limits |
| `scale=S` | render scale of the canvas, 0.25 to 1 |
| `fps=30`, `fps=60`, `fps=uncapped` | choose 30 fps, 60 fps or Match display for this visit only |
| `quality=Q` | `auto`, `high`, `medium` or `low` for this visit; not stored |
| `meter=on`, `meter=off` | the meter for this visit; not stored. With the meter on, a fixed quality times its passes too |
| `budget=MS` | most GPU milliseconds per frame under Auto, to keep a laptop cool; no effect where the browser cannot time the GPU |
| `timing` | GPU timestamp queries, where the browser has them |
| `profile`, `profile=split` | times every stage of the step and the frame, on the GPU and the CPU, for `record`; see below |

`grid` or `scale` turns off the automatic quality steps. Match the seed, the five fire parameters, the quality, the window size and the saved tending choices when comparing fires. To compare runs, set `quality`, `fps` and `meter` in the address. Use a fixed quality because Auto can change levels during a run. Keep the pointer off the page. The record tracks changes to tending choices and fire parameters in Settings. Each relight event includes the fire parameters as well as the key. It omits gestures. If the graphics device stops, the page can reload up to twice at lower quality. The limit stays in place for the whole visit, even if you choose a higher setting. After a minute of live fire, the next visit can use your preferred quality again. A `record` lists any restriction on the requested quality among its errors.

## Grids and captures

`ttfp.size` and the states in `ttfp.record(seconds)` report `solver: "3d"`. At 1440 × 900 pixels and high quality the grids have the following dimensions, including room for gas on either side of the picture.

| Field | Size in cells | Contents |
|---|---|---|
| `grid` | 768 × 384 | Light, heat and motion projected toward the viewer |
| `volume` | 384 × 192 × 12 | Heat, fuel, soot and combustion |
| `flow` | 192 × 96 × 12 | Air velocity and pressure |

`slices` counts layers through the depth. The solver advances once per 1/60 second, so the record's `fire.substeps` is 1. `ttfp.size.gas` also gives the dimensions of `volume`. Changing grids carries the gas, flow and wood heat to the new cells at the same physical positions.

For a frame after 12 seconds of fire, open the file with `?seed=17&still=1`, wait for `window.ttfp?.ready`, then call `await ttfp.run(12)` and `await ttfp.capture()`. The capture returns the canvas width, height, RGBA bytes and the tending settings for that frame. Pass a fraction from 0 to 1 to `capture` to see the blend from the preceding step to the latest one.

`readFront()` returns the full projection. `lightRows(start, end)` reads visible light from row `start` up to, but excluding, row `end`. Give it at least one row, all within the grid.

Use `?still=1` and keep the view and grid fixed for `flameTop(seconds, every)`. It advances the fire for the requested time and samples every 0.1 s by default. It rounds each reading to the nearest solver step, samples at most once per step and takes the last reading at the end.

## Host

Serve `dist/index.html` over HTTPS on any static host. You can put it at any path. It needs no special headers.

## Check and measure

Run `npm run build` first. The tools that open the page use headless Chrome or Edge, with no visible window.

```
npm run check:wgsl                       # compile every shader, print errors
npm run check:batching                   # builds, then: the same steps give the same fire one, two or three to a frame
node tools/capture.mjs --size 2560x1440 --seconds 14 --frames 6 --every 1 --out local-frames/run
node tools/capture.mjs --loop 4 --record --seconds 10 --extra "&quality=high"  # the page's own loop first, recorded
npm run bench                            # 60 s at 2560x1440: GPU and CPU time per frame and per pass
node tools/profile-check.mjs --runs 5    # the profiler's stages against the passes they split, in turns
node tools/repetition.mjs --seed 1 --seconds 60 --extra "&draft=0.8"   # repeating patterns in the flames
node tools/sheet.mjs --out sheet.png a.png b.png ...   # contact sheet of frames
node tools/crop.mjs in.png out.png X Y W H              # 1:1 crop
```

`--chrome PATH` picks the browser, else `CHROME`, else Chrome where it usually is, and on Windows Edge after it, the same order for every tool; `tools/chrome.mjs` holds those places and the flags a system needs to give WebGPU its GPU (on Linux, Vulkan). `local-frames/` is not tracked.

To measure in a real window, use the [benchmark harness](../bench/README.md).

`npm run bench` records the page's own loop at high quality, without a frame rate cap, and prints the short form that `ttfp.bench(seconds)` returns. To measure the page as a user gets it, call `await ttfp.record(seconds)` in the page. It watches the loop from its next frame and changes nothing in it. It returns one object, shaped as `Recording` in `src/record.ts`: each display frame's time, whether it was drawn or skipped for the cap, its solver steps, its JavaScript milliseconds and its GPU milliseconds (`gpuMs`, below); the frame rate, the quality, the canvas, viewport and grids at the start and end and at every change; each level the governor moved to; the fire's seed and knobs; with each change the index of the first frame that runs with it; how coarse the clocks were; errors; and the build. GPU times are there when the page times its passes: under Auto, with `budget`, with `timing`, or with the meter on. Chrome rounds them, to 2^16 ns in Chrome 159, unless it runs with `--enable-webgpu-developer-features`; `gpu.quantumNs` says how coarse they were.

A GPU may run a pass beside the one before it, where the second does not wait on the first, and a render pass may stamp its begin while the work ahead of it still runs, as the Apple M6 does. Each pass's span, from its begin to its end, then holds work that ran beside it, and the spans add up to more than the frame took. So a frame's GPU time, `gpuMs`, is the union of its spans: the time some pass of it ran. The meter shows it, and the governor judges it. `gpuSumMs` is the sum of the spans, and `gpu.frame` gives both as means and their difference, the time passes ran side by side. Each pass, and with `profile` each stage, has its span as before and its own time beside it (`own`): every instant of the frame is shared evenly among the passes running at it, so the own times add up to `gpuMs`. An own time is the fairer cost where passes overlap, and still an even share, not a measure of which pass used the GPU.

With `profile` in the address, `record` times each stage on its own. `gpu.stages` lists the eddies and gusts, then the volume solver's fuel supply (`front/feed`), combustion and transport (`front/gas`), air movement (`front/flow`) and pressure solve (`front/pressure`). Light and sparks follow each step. Each draw blends the last two steps, lights the hearth and applies bloom and the tone curve. Both ordinary and profiled recordings include `event/` passes for changes in size, spread, grid and wood in the next frame. Where the browser can write timestamps between the commands of a pass (`chromium-experimental-timestamp-query-inside-passes`, in Chrome with `--enable-unsafe-webgpu`), the passes stay as they are. Elsewhere, or with `profile=split`, each stage of a compute pass becomes a pass of its own; render passes stay whole, since ending one and loading it again changes its cost on a tiled GPU, and `profile.unavailable` names the draws whose time is then in their pass's. Each stage says which (`method`), and in how many frames every run of it, some, or none was timed (`frames`); its times come from the first only. A frame with any time missing has no `gpuMs`, and `gpu.bySteps` sums each stage over the fully timed frames with the same number of solver steps. `profile.cpu` holds the CPU's stages during the record, in the loop and at changes (the frame, stepping, drawing and its parts, layout, the draft, the hearth's surfaces, a rebuild for a new size or level), each with the stages inside it, and `profile.startup` the page's start, the pipeline builds among it. Where the GPU cannot be timed, `profile.gpuUnavailable` says why and the CPU's stages are still there. Without `profile` the page runs the same passes as before. Serve the page cross-origin isolated (`Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp`) so its clock steps 5 µs, not 100; `clock.stepMs` says which.

`tools/profile-check.mjs` checks the profiler: it alternates plain runs and runs under `profile`, and for each number of solver steps compares each pass with the sum of its stages over the fully timed frames, as spans and as own times, and the frame's `gpuMs` on both sides. A number of steps that only one side has is named, not compared.
