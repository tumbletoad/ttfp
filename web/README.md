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

Move the pointer or tap the hearth to show **Tend the fire**, **Add** and **Settings**. Tab reaches all three. Sweep the mouse through a flame to bend it briefly.

Open **Tend the fire** and choose **Log**, **Split** or **Twig**, or press **1**, **2** or **3**. Press anywhere on the hearth to hold the piece there. You can turn it with the wheel before moving it. Release to place it. Tap the × or press Escape to leave placement mode. Once you place or cancel, you can move the pile as usual.

**Add** remembers your choice, starting with a log. Press **A**, tap **Add** or focus it and press Enter to lay that kind of wood on the pile. Drag from **Add** to place another piece yourself.

Choose **Water** (W), **Fuel** (F) or **Blowtorch** (B) from **Tend the fire**. Hold on the hearth and move the pointer or your finger to aim. Water cools the flames and leaves wood damp. Fuel gives a hot patch a short flare. The blowtorch can light cold wood. A piece in front shields the wood behind it.

With the keyboard, choose wood, a tool or **Sweep** and aim with the arrows. Hold Shift for larger steps. Press Enter or Space to place one piece or use the tool. Keep the key down and move with the arrows to spray or sweep a path. Release to stop. If no key event arrives for five seconds, the stream stops in case the keyboard lost the release. Water, fuel and the blowtorch stay selected until you choose another action, press the same shortcut again or press Escape.

With a remote, press an arrow or Enter to focus **Add**. Go left for **Tend the fire** or right for **Settings**. Press Enter to open a menu. In Settings, use Up and Down to move between rows, Left and Right to change a choice and Enter to toggle a switch. Press Up from the tabs or the first row of wood, then Enter to close the menu.

While aiming with the remote, hold Up to reach the top of the fire. Release and press Up again to focus ×. Press Enter to put the tool away or turn off the thermometer, or Down to keep aiming. Escape also backs out.

With **Sweep**, tap OK to remove one piece. Focus moves to ×. Press Down to aim again at the same spot or OK to finish and focus **Add**. Holding OK and moving with the arrows still ends the sweep on release.

Tap the pale ash on the coals to brush a little aside. The powder settles back over time. Hold the pointer or a finger there to blow. The coals glow up, shed their ash and throw a few sparks. Drag along the bed to take the breath with you. On a dying fire this can bring back coals that still glow, enough to light a fresh twig. Coals that have gone out stay cold.

Tap a log to nudge it or drag it to move it. Let go while the log still moves to throw it. Drag near one end to turn it. A heavy piece takes longer to follow your hand. Pull a support sideways and the wood above can tumble into the gap. While you drag a log, **Add** becomes **Remove**. Drop it there to take it out. Press Escape to cancel a drag and restore the pile. Wood that already left the picture stays gone. If you haven't used the wheel, you can also let go where you started.

To move wood without dragging, choose **Move** or press **G**. Tap a piece to lift it, then tap where to set it down. If you drag the piece instead, it follows your hand as usual. With a keyboard or remote, aim with the arrows. A gold ring shows when you can pick up wood. Press Enter to lift it. Move it with the arrows, then press Enter again to let go. Other logs can block the way. Press Escape or choose × to cancel.

Middle-click a piece to take it out at once. Keep the middle button down and drag across more wood to clear a path. You can also open **Tend the fire**, choose **Sweep** and drag with a finger or the main button. Release to finish. Escape stops a sweep and leaves the pieces already removed out of the fire.

While you hold a log with the mouse, scroll up or down to turn it end over end around the spot you picked. Keep scrolling past the first half turn to swing the ends in depth as well. Scroll back to retrace the turn or stop a fast spin.

Use the side wheel to move it in depth, or hold Shift and scroll for finer adjustments. Right or down brings it closer. Left or up pushes it back. Setting the depth also stops sideways drags from turning the log. Other logs can block the move. This also works when dragging a new piece from **Add**.

On a touch screen, hold the wood with one finger. Put a second finger on the hearth and twist to turn the piece around the first finger. Spread your fingers to pull it closer or pinch to push it back. Lift the second finger to keep dragging. Lift the first to let go.

An end can swing out of view while you turn a log in place. You can turn it back or pull it in. If you drag or release it more than halfway out of the picture, the part still in view fades away. The same happens when a log flies or falls past halfway. A log sliding on the hearth can go a little farther, until less than a third remains in view.

Turn on **Thermometer** in Settings or press T. Aim with the mouse, a finger or the arrow keys. Click to pin or release the crosshair. On a touch screen, tap or drag to set its position. You can also use **Pin**, switch °C and °F with U, and close with Escape. While you aim you can inspect a log without moving it or stirring the air.

Choose **Map** or press I with the thermometer on to see the heat across the fire. Cold wood is blue. As it heats, it turns violet, red, orange and then pale yellow. The map shows wood and coals through the flames. Elsewhere it shows the hottest gas along the line of sight. The colors change immediately, so the gas can flicker faster than the number at the crosshair. Pieces that have burned out and are fading away leave the map right away.

Pin a spot and switch between the fire and the map to compare them. The readout moves to the other side of a pin, or above or below it in portrait. On a remote, go to the top, press Up again, move left from × to **Map** and press OK. Press Down to aim again. Turning off the thermometer returns to the ordinary fire.

The coals cool where the fire dies back. With automatic feeding off, the edges go dark first. A small patch in the middle stays hot enough to start again. Move a fresh piece close to it or use **Add**.

The thermometer samples the simulation up to four times a second. **Log** shows the local wood temperature, blended along the grain between three sections. **Fuel left** and the wood's condition describe the third under the tip. Compare both ends before turning a log. Fresh wood is moist until it heats up and dries. Spraying water makes the surface wet.

**Spent log** shows the last temperature of a burned-out piece for the first half of its fade, then the probe reads what lies behind it. **Embers** estimates the temperature of the coal you point at. **Peak gas** samples the hottest gas along the line of sight. Hold the probe still and the display smooths the flicker over about a second. Moving it gives a fresh reading. At a log edge it can include some gas behind the wood. The model assumes room air at 300 K and limits the gas to 1690 K. A dash means no reading.

Open **Settings** with H, the sliders button or a double-click in open air. In **Fire**, choose how high the flames burn and Calm, Gentle or Brisk airflow, switch on the thermometer, add wood or light a fresh fire. Fresh wood needs time to dry and heat up before it flames. A twig catches quickly, a split burns longer and a whole log lasts longest. Each section gives off less gas as it runs out of fuel. To grow the fire, place fresh wood where it can catch heat from the coals or a burning neighbour. **Display** holds quality, frame rate, interface size, the performance meter and **Keep the screen on**. Interface size changes the controls and meter without resizing the fire. In a narrow window the meter sits below the buttons.

While the fire burns in sight the page asks the browser to keep the display on, as a video does. Five minutes after the last flame it lets the display sleep. The browser may decline, for example to save the battery, and the page asks again at your next click or key. Hide the tab or turn off **Keep the screen on** and the display sleeps as usual. Safari waits for your first tap or key. The switch is missing where the browser has no such request.

Press **S** or turn on **Full screen** in **Display** to fill the whole screen. Press S again or Escape to return. An iPhone does not offer this to web pages, so the choice is hidden there.

Press **O** or turn on **Small window** in **Display** to float the fire above your other windows. Put it in a corner, drag it to the size you like and work on. The fire keeps burning there while you use another tab or program. The small window only shows the fire. To tend it, bring it back first. Close the window, press O again or choose **Bring the fire back** in the tab. Chrome and Edge offer this on a computer. Elsewhere the choice is hidden.

Press **P** or choose the pause button at the top of **Settings** to hold the fire still. **Save photo** downloads a PNG at the current drawing size without the controls. The fire and wood supply timer pause together and the screen can sleep. Choose **Resume**, press P again or press Escape to continue. Pause ends a running `ttfp.record` with a `pause` event. A `ttfp.bench` interrupted this way rejects the incomplete measurement.

**Shortcuts** lists the keys and the mouse and touch controls. Use the left and right arrow keys to switch tabs when a tab has focus.

| Key | Action |
|---|---|
| ? | Show the shortcuts |
| H | Open Settings |
| Escape | Close a menu, cancel placement or stop sweeping |
| 1, 2, 3 | Choose a log, split or twig to place |
| W, F, B | Choose water, fuel or the blowtorch |
| G | Move a piece without dragging |
| X | Sweep wood away |
| A | Add the selected kind of wood |
| R | Light a fresh fire |
| Shift+R | Switch to the previous pile |
| M | Toggle the meter |
| S | Fill the screen or return to the window |
| P | Pause for a photo or resume |
| T | Toggle the thermometer |
| Tab | Reach **Tend the fire**, **Add** and **Settings** |

The keys also act while Settings is open. With the thermometer open and the fire in focus, Enter or Space pins the crosshair.

To build a tower, lay each log across two supports and let it settle before adding the next. Logs can slide, tip and roll. Friction helps them stay put. As the wood burns through, a long span can snap under the weight above it or break on impact. The pieces keep burning and can split again.

After **Fresh fire** or **Start with embers**, choose **Previous pile** in **Settings → Fire** or press **Shift+R** to bring the wood and coals back. Each pile keeps its heated area, airflow, chimney, sparks and time left on the timer. Your current **Flames** and other tending choices still apply. Switching back leaves your saved choices for fresh fires alone. Reloading keeps only the active pile and its settings.

### After a reload

The tab saves its pile whenever you leave or hide it. After a reload, a tab the browser put away or a graphics failure, the wood lies as you left it, as burned and as hot as it was, and the flames catch again within seconds. Time away does not count. Press R when you want a fresh fire.

A new tab, a new version of the page or an address with a `seed` starts its own fire. So does every reload where the browser refuses to store data, for example because you block cookies. After a crash you get the pile from the last time you hid the tab, or a fresh fire.

### Keeping the fire going

Choose **Automatic** or **Manual** in **Settings → Fire**. The browser remembers the mode and the wood supply settings.

- **Automatic** adds wood as the pile burns down. You can still add, move or remove any piece. Open **Wood and timer** to choose the size of the fire and which wood to add. The tender counts how much unburned wood can still catch, so a cold log in a corner counts less than one on the coals. It waits after you move wood. Enable **Clear spent wood** to retire nearly spent pieces once they go dim, lie in front of the coals or crowd the pile. For a fire that ends by itself, choose a time under **Keep adding for**. **Wood and timer** shows the minutes left, rounded up. When it reads **Timer ended**, no more wood goes on and the fire burns out. That takes up to about 10 minutes at High, 20 at Normal, 60 at Low and two hours at Smoulder. Press R, or switch to Manual and back, for another round. The next visit starts with **All evening** again.
- **Manual** leaves tending to you. The coals cool as the fire dies back. Start with a twig over the warm center, add a split as it catches, then lay on a log. As the flames dwindle, try adding a pair of logs over the center. Leave room around them for air. In a typical desktop window, two logs every eight minutes or so can keep a small fire going.

To build your own fire, choose **Manual**, then **Start with embers**. This replaces the pile with a fresh bed of glowing coals. **Twig** is then chosen, so press **A** to add the first one, or place it yourself. Press **R** for a fresh stack of burning wood. Reloading the tab keeps even an empty bed. A recording identifies the opening as `stack`, `embers` or `restored` in `fire.opening`. Each `relight` event names the new opening.

Clearing the hearth by hand pauses new deliveries and lets the coals cool from the edges in. A few hot coals remain in the center. Add a piece, switch from Manual back to Automatic or light a fresh fire to start again.

**Flames** sets how hard the wood burns. **Smoulder** leaves glowing wood and coals with a rare flame. **Low** is a quiet fire of small flames that uses its wood slowly. **High** doubles the gas from the wood, and Automatic lays more to keep up. The change shows within seconds. The browser remembers your choice for the next fire and the next visit.

In **Fire**, open **Shape and sparks** to change the fire as it burns.

- **Heated area** sets how far the bed heats the wood. It appears when the window has room for extra wood on each side. Choose **Center**, then **Fresh fire** to start on a narrower bed. The number of pieces varies with the seed. Narrowing a live fire leaves the wood in place. Hot ends can keep burning beyond the new edges.
- **Chimney opening** changes the pull of the air. A narrow opening draws flames up and in. A wide one lets them rise across the hearth.
- **Sparks** sets how often glowing flecks fly up. Off lets the last ones die away.

The seed sets airflow, chimney and sparks. Opening the panel shows each range without changing the exact values. Choose a range to keep it for fresh fires and later visits. You can also click the one already shown or focus it and press Space. **Reset flames, air and sparks** restores Normal flames, a spread of 0.9 and this seed's airflow, chimney and sparks.

An address with a seed uses that seed's airflow, chimney and sparks and the usual spread. It keeps your Flames setting. An explicit setting in the address wins at startup. The next fresh fire uses your saved choices again.

The browser also remembers frame rate, quality, interface size, the meter and whether to keep the screen on. Auto starts one level above the last level it saved. It saves a step down at once, and a better level only after that level has held for a while. So a slower computer does not stutter its way down on every visit, and detail lost to a passing load comes back over the next visits. After a graphics failure it stays at the lower level that recovery set.

The meter shows frames per second, then JavaScript and GPU milliseconds per frame. It leaves out GPU time where the browser cannot measure it.

By default the page draws every frame the browser offers. When the measured refresh rate is close to a multiple of 60 Hz, such as 120 or 240 Hz, it caps at 60 to save work. At 75, 90 or 144 Hz it keeps the even rhythm of the display. Choose **30 fps** to draw fewer frames. The solver still steps at 60 Hz and the renderer blends between steps. The panel shows the rate in use and remembers your choice. Choosing the display's default again clears that override.

Quality "Auto" targets a mean GPU time of 70% of the draw period. On battery it targets 25%, so on a laptop or phone the picture may get softer until you plug it in. That share has not been tried on a real battery yet. Only Chromium browsers tell the page about the battery. At 30 fps each draw usually covers two steps and gets twice the time. Match display counts rates below 60 Hz as 60 Hz. The page measures intervals between callbacks before applying the cap and keeps the shortest median until a resize or pause, so missed callbacks cannot raise the budget. Where the browser cannot time the GPU, Auto starts at the best level, keeps it and the panel says so. High, medium and low fix the level. Over bare coals the moving air shows only in the slow drift of their glow, so it is solved and lit every fourth step, which about halves the GPU time. Auto still follows the plug and lowers the quality when it has to, but does not raise it on that saving alone, because the next log needs it.

URL parameters, all optional:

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
