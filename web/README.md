# TTFP for the browser

The fireplace in a browser tab. The fire is simulated and lit on the GPU through WebGPU, at the canvas's own pixels. Everything ships as one `index.html` of about 110 KB, 37 KB gzipped. It has no runtime dependencies and needs no server setup.

`docs/planning/research/web.md` explains how it works and what it costs.

## Build

```
cd web
npm ci
npm run build          # dist/index.html, minified
npm run build:readable # the same, not minified
npm run build:dev      # readable, with GPU timing on
npm run check          # type check
```

## Run locally

```
npm run serve          # builds, then serves http://localhost:8080/
```

You can also open `dist/index.html` from disk in a browser with WebGPU.

| Key | Does |
|---|---|
| Up, Down | intensity |
| W, w | spread wider, narrower |
| Right, Left | draft |
| C, c | chimney wider, narrower |
| S, s | more, fewer sparks |
| r | light a fresh fire |
| ?, h | settings panel; Esc closes it |

On a touch screen, a tap opens the panel. Settings stay in the browser's local storage.

URL parameters, all optional:

| Parameter | Does |
|---|---|
| `seed=N` | repeats a fire. The same seed lays out the same hearth as `ttfp --seed N` |
| `intensity`, `spread`, `draft`, `chimney`, `sparks` | start values, 0 to 1 |
| `grid=ROWS` | rows of the simulation grid, a multiple of 64 |
| `scale=S` | render scale of the canvas, 0.25 to 1 |
| `timing` | GPU timestamp queries, where the browser has them |

`grid` or `scale` turns off the automatic quality steps.

## Host

Copy `dist/index.html` to any static host, at any path, for example `https://example.com/fp/`. It needs no special headers.

## Check and measure

These run the page in headless Chrome or Edge, with no visible window:

```
npm run check:wgsl                       # compile every shader, print errors
node tools/capture.mjs --size 2560x1440 --seconds 14 --frames 6 --every 1 --out local-frames/run
npm run bench                            # 60 s at 2560x1440: GPU and CPU time per frame and per pass
node tools/sheet.mjs --out sheet.png a.png b.png ...   # contact sheet of frames
node tools/crop.mjs in.png out.png X Y W H              # 1:1 crop
```

`--chrome PATH` or `CHROME` picks the browser. `local-frames/` is not tracked.
