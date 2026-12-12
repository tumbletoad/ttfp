# TTFP for the browser

The fireplace in a browser tab. The fire is simulated and lit on the GPU through WebGPU, at the canvas's own pixels. Everything ships as one `index.html` of about 145 KB, 50 KB gzipped. It has no runtime dependencies and needs no server setup.

`docs/planning/research/web.md` explains how it works and what it costs.

## Build

```
cd web
npm ci
npm run build          # dist/index.html, minified
npm run build:readable # the same, not minified
npm run build:dev      # readable, with GPU timing on
npm run check          # type check
npm test               # unit tests that need no GPU: the frame cap, the grid against device limits, the governor
```

## Run locally

```
npm run serve          # builds, then serves http://localhost:8080/
```

You can also open `dist/index.html` from disk in a browser with WebGPU.

| Key | Does |
|---|---|
| Up, Down | intensity by 1% |
| mouse wheel | intensity by 5% |
| W, w | spread wider, narrower |
| Right, Left | draft |
| C, c | chimney wider, narrower |
| S, s | more, fewer sparks |
| r | light a fresh fire |
| m | meter: frames a second, milliseconds per frame, GPU milliseconds |
| ?, h | settings panel; Esc closes it |

The gear at the top right opens the settings panel. It shows while the mouse moves, and on a touch screen after a tap. The intensity runs from 0%, smouldering wood, to 100%, a roaring fire, and shows the wood's gas per meter of bed beside it, as `60% (81 l/s)`. Every visit starts at 60% and spread 0.9, with the draft, the chimney and the sparks drawn from the seed between 0.2 and 0.8. A fresh fire draws those and its intensity, from 20% to 80%, and keeps the spread. The browser keeps only the frame rate, the quality and the meter; Auto starts afresh at the best level each visit.

By default the page draws every frame the browser offers. When the measured refresh rate is close to a multiple of 60 Hz, such as 120 or 240 Hz, it caps at 60 to save work. At 75, 90 or 144 Hz it keeps the even rhythm of the display. The solver still steps at 60 Hz and the renderer blends between steps. The panel shows the rate in use. Choose the other rate to save an override. Choosing the display's default again clears that override.

Quality "Auto" uses the mean GPU time per draw. Its target is 70% of the draw period, counting rates below 60 as 60 Hz and above 90 as 90 Hz. This leaves room for solver steps even when many draws only interpolate. The page measures intervals between callbacks before applying the cap and keeps the shortest median until a resize or pause, so missed callbacks cannot raise the budget. Where the browser cannot time the GPU, Auto keeps the level it starts at and the panel says so. High, medium and low fix the level.

URL parameters, all optional:

| Parameter | Does |
|---|---|
| `seed=N` | repeats a fire and its drawn settings. The middle row of logs lies about where `ttfp --seed N` lays it |
| `intensity=P` | start intensity in percent, as `60` or `60%` |
| `spread`, `draft`, `chimney`, `sparks` | start values, 0 to 1 |
| `grid=ROWS` | rows of the simulation grid, a multiple of 64 |
| `scale=S` | render scale of the canvas, 0.25 to 1 |
| `fps=60`, `fps=uncapped` | frame rate for this visit, as the panel's 60 and "As the display"; not stored |
| `quality=Q` | `auto`, `high`, `medium` or `low` for this visit; not stored |
| `meter=on`, `meter=off` | the meter for this visit; not stored. With the meter on, a fixed quality times its passes too |
| `budget=MS` | most GPU milliseconds per frame under Auto, to keep a laptop cool; no effect where the browser cannot time the GPU |
| `substeps=N` | solver steps of the front view per 1/60 s, default 2 |
| `timing` | GPU timestamp queries, where the browser has them |
| `profile`, `profile=split` | times every stage of the step and the frame, on the GPU and the CPU, for `record`; see below |

`grid` or `scale` turns off the automatic quality steps. A seed and all five knobs pin the fire, and `fps`, `quality` and `meter` the page, so two visits with the same address do the same work. One exception: after a lost device the page holds later visits at a lower level until one burns for a minute, and a `record` then says so among its errors.

## Host

Copy `dist/index.html` to any static host, at any path, for example `https://example.com/fp/`. It needs no special headers.

## Check and measure

These run the page in headless Chrome or Edge, with no visible window:

```
npm run check:wgsl                       # compile every shader, print errors
npm run check:batching                   # builds, then: the same steps give the same fire one, two or three to a frame
node tools/capture.mjs --size 2560x1440 --seconds 14 --frames 6 --every 1 --out local-frames/run
node tools/capture.mjs --loop 4 --record --seconds 10 --extra "&quality=high"  # the page's own loop first, recorded
npm run bench                            # 60 s at 2560x1440: GPU and CPU time per frame and per pass
node tools/profile-check.mjs --runs 5    # the profiler's stages against the passes they split, in turns
node tools/repetition.mjs --seed 1 --seconds 60 --extra "&intensity=100"   # repeating patterns in the flames
node tools/sheet.mjs --out sheet.png a.png b.png ...   # contact sheet of frames
node tools/crop.mjs in.png out.png X Y W H              # 1:1 crop
```

`--chrome PATH` picks the browser, else `CHROME`, else Chrome where it usually is, and on Windows Edge after it, the same order for every tool; `tools/chrome.mjs` holds those places and the flags a system needs to give WebGPU its GPU (on Linux, Vulkan). `local-frames/` is not tracked.

`npm run bench` replaces the page's loop: it draws every frame the browser offers, without the 60 cap or the quality steps. To measure the page as a user gets it, call `await ttfp.record(seconds)` in the page instead. It watches the loop from its next frame and changes nothing in it. It returns one object, shaped as `Recording` in `src/record.ts`: each display frame's time, whether it was drawn or skipped for the cap, its solver steps, its JavaScript milliseconds and its GPU milliseconds (`gpuMs`, below); the frame rate, the quality, the canvas, viewport, grid and side views at the start and end and at every change; each level the governor moved to; the fire's seed and knobs; with each change the index of the first frame that runs with it; how coarse the clocks were; errors; and the build. GPU times are there when the page times its passes: under Auto, with `budget`, with `timing`, or with the meter on. Chrome rounds them, to 2^16 ns in Chrome 159, unless it runs with `--enable-webgpu-developer-features`; `gpu.quantumNs` says how coarse they were.

A GPU may run a pass beside the one before it, where the second does not wait on the first, and a render pass may stamp its begin while the work ahead of it still runs, as the Apple M6 does. Each pass's span, from its begin to its end, then holds work that ran beside it, and the spans add up to more than the frame took. So a frame's GPU time, `gpuMs`, is the union of its spans: the time some pass of it ran. The meter shows it, and the governor judges it. `gpuSumMs` is the sum of the spans, and `gpu.frame` gives both as means and their difference, the time passes ran side by side. Each pass, and with `profile` each stage, has its span as before and its own time beside it (`own`): every instant of the frame is shared evenly among the passes running at it, so the own times add up to `gpuMs`. An own time is the fairer cost where passes overlap, and still an even share, not a measure of which pass used the GPU.

With `profile` in the address, `record` times each stage on its own, and `gpu.stages` lists them: the step's sources, the side views' feed, moving, advection, diffusion, forces, pressure, stats and puffing, each of the front view's substeps in the same groups with the rim, the sparks and the light, and the frame's blend, composite, bloom and tone. The GPU work of a change (a new size, spread, grid or chimney) is timed too, as `event/` passes, in the frame that submits after it. Where the browser can write timestamps between the commands of a pass (`chromium-experimental-timestamp-query-inside-passes`, in Chrome with `--enable-unsafe-webgpu`), the passes stay as they are. Elsewhere, or with `profile=split`, each stage of a compute pass becomes a pass of its own; render passes stay whole, since ending one and loading it again changes its cost on a tiled GPU, and `profile.unavailable` names the draws whose time is then in their pass's. Each stage says which (`method`), and in how many frames every run of it, some, or none was timed (`frames`); its times come from the first only. A frame with any time missing has no `gpuMs`, and `gpu.bySteps` sums each stage over the fully timed frames with the same number of solver steps. `profile.cpu` holds the CPU's stages during the record, in the loop and at changes (the frame, stepping, drawing and its parts, layout, the draft, the hearth's surfaces, a rebuild for a new size or level), each with the stages inside it, and `profile.startup` the page's start, the pipeline builds among it. Where the GPU cannot be timed, `profile.gpuUnavailable` says why and the CPU's stages are still there. Without `profile` the page runs the same passes as before. Serve the page cross-origin isolated (`Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp`) so its clock steps 5 µs, not 100; `clock.stepMs` says which.

`tools/profile-check.mjs` checks the profiler: it alternates plain runs and runs under `profile`, and for each number of solver steps compares each pass with the sum of its stages over the fully timed frames, as spans and as own times, and the frame's `gpuMs` on both sides. A number of steps that only one side has is named, not compared.
