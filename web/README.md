# TTFP for the browser

The fireplace in a browser tab. The fire is simulated and lit on the GPU through WebGPU, at the canvas's own pixels. Everything ships as one `index.html` of about 138 KB, 48 KB gzipped. It has no runtime dependencies and needs no server setup.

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

The panel's frame rate is 60 by default. "As the display" draws every frame the display shows. Quality "Auto" times the GPU and keeps it within 70% of 1/60 s, capped or not, since a display's own rate cannot be told apart from frames a slow GPU made it miss: it lowers the render scale and the grid when the GPU takes longer, and raises them again when the level above is sure to fit. Where the browser cannot time the GPU, Auto keeps the level it starts at, and the panel says so; choose a lower quality by hand if the fire stutters. High, medium and low fix the level.

URL parameters, all optional:

| Parameter | Does |
|---|---|
| `seed=N` | repeats a fire and its drawn settings. The middle row of logs lies about where `ttfp --seed N` lays it |
| `intensity=P` | start intensity in percent, as `60` or `60%` |
| `spread`, `draft`, `chimney`, `sparks` | start values, 0 to 1 |
| `grid=ROWS` | rows of the simulation grid, a multiple of 64 |
| `scale=S` | render scale of the canvas, 0.25 to 1 |
| `budget=MS` | most GPU milliseconds per frame under Auto, to keep a laptop cool; no effect where the browser cannot time the GPU |
| `substeps=N` | solver steps of the front view per 1/60 s, default 2 |
| `timing` | GPU timestamp queries, where the browser has them |
| `solver=3d` | the 3D solver spike, with `vox=ROWS` (default 128); see `docs/planning/research/web-3d.md` |

`grid` or `scale` turns off the automatic quality steps.

## Host

Copy `dist/index.html` to any static host, at any path, for example `https://example.com/fp/`. It needs no special headers.

## Check and measure

These run the page in headless Chrome or Edge, with no visible window:

```
npm run check:wgsl                       # compile every shader, print errors
npm run check:batching                   # builds, then: the same steps give the same fire one, two or three to a frame
node tools/capture.mjs --size 2560x1440 --seconds 14 --frames 6 --every 1 --out local-frames/run
npm run bench                            # 60 s at 2560x1440: GPU and CPU time per frame and per pass
node tools/repetition.mjs --seed 1 --seconds 60 --extra "&intensity=100"   # repeating patterns in the flames
node tools/sheet.mjs --out sheet.png a.png b.png ...   # contact sheet of frames
node tools/crop.mjs in.png out.png X Y W H              # 1:1 crop
```

`--chrome PATH` or `CHROME` picks the browser. `local-frames/` is not tracked.
