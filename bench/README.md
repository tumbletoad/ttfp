# Benchmark harness

Measures what a user with TTFP's window open gets: the real app in a real window at an exact size, its own frames, the frames that reached the display, and what that cost. One run writes one record, in the same shape on every machine. It runs on Node with no dependencies.

## Set up a machine

Copy `bench/bench.example.json` to `local/bench.json` and fill it in:

| Key | Meaning |
|---|---|
| `machine` | the machine's name in every record |
| `slot` | the command that takes the machine's test slot and runs its arguments while it holds it, as `["lockf", "-k", "~/.cache/heavy.lock"]` |
| `maxOtherCores` | other processes' CPU, in cores, above which a run is invalid (default 1) |
| `chrome`, `ghostty` | paths, where they are not the platform's usual ones |

Every run holds the slot from before launch to after cleanup, and re-runs itself under the slot command when started without it.

## Run

```
node bench/run.mjs --version terminal|web2d|web3d --size low|common|max [options]   # one record
node bench/matrix.mjs --cell "terminal low" --cell "web2d max --quality high" --runs 5  # many, under local/bench/<time>/
node bench/tables.mjs local/bench/<time>                                                 # median, range and runs per cell
node bench/validate.mjs --target terminal|web                                            # the screen observer against a known cadence
node --test bench/test/                                                                  # the harness's own tests
```

`node bench/run.mjs --help` lists the options. `--checkout PATH` measures another checkout; the 3D version is the branch `t3/web-3d-spike`. The harness builds that checkout in release mode first.

A run: builds; measures idle power (or takes `--idle-power` from the matrix); opens the window at the size; warms up (10 s); measures (20 s); closes what it opened. The fire is pinned by seed and intensity. The terminal runs `ttfp --record FILE --seconds N` in a Ghostty of its own with Ghostty's defaults. The web page is served by the harness with the isolation headers that give `performance.now()` 5 µs steps, in a Chrome with a fresh profile, `--enable-webgpu-developer-features`, and `--app`, and recorded with `window.ttfp.record(seconds)`. Neither uses `--bench` or `bench()`, which replace the normal loop.

## Sizes

| Size | Web (page, device pixels) | Terminal (cells) |
|---|---|---|
| `low` | 1280x720 | 120x40 |
| `common` | 1920x1200 | 160x45, provisional until every machine's terminal is asked |
| `max` | full screen | full screen at the default font |

The size is checked from the app: cells from the terminal's reply in ttfp's record, the viewport and the canvas from the page. A window at another size makes the run invalid.

## The record

```
{ schema: "ttfp-bench-1", machine, os, version, commit, dirty,
  case:   { size, widthPx, heightPx, cells? | canvasPx?, windowPx, fullscreen },
  mode:   { fps, quality, solver, glyphs, seed, intensity, flags },
  timing: { startedAt, warmupS, measuredS, startupMs },
  app:    { frames, fps, frameMs: {p50, p95, p99, max}, late, dropped, errors, work: {...} },
  screen: { source, frames, fps, intervalMs: {p50, p95, p99, max}, expectedFps, late, dropped,
            presentMode, matched? } | { unavailable: reason },
  cost:   { cpuPct: {app, host, compositor, harness}, gpuMsPerFrame?: {mean, p95, p99, framesTimed,
            framesUntimed, quantumNs}, gpuBusyPct, memMB: {app, host},
            powerW: {total, idle, aboveIdle, source} },
  env:    { refreshHz, scale, displayPx, load1, powerMode, thermal, throttled, cpuClusters?,
            cores, otherCores, otherProcesses: [{pid, name, cpuPct}], powerError? },
  valid, invalidReasons: [...] }
```

- `app` is what the program saw: its finished frames in the span. For the terminal, `late` and `dropped` are ttfp's own slot rule; for the web they are counted against the 60 cap from the display frames the page saw.
- `screen` is what reached the display, from an observer outside the program, judged against the cadence the app aimed for (`expectedFps`). On a display whose rate is not a multiple of it (60 on 75 Hz shows 1, 1, 1, 2 vsyncs), a frame is late when its interval holds more vsyncs than the cadence ever needs, and `dropped` counts the app's frame periods it skipped beyond that. A terminal can present its window again with nothing new in it, so for the terminal only screen frames that followed a new ttfp frame count; `matched` gives the repeats left out, the app frames replaced before any screen frame showed them, and the lag that paired them.
- `cpuPct` is percent of one core from the OS's own CPU time over the span. `host` is the terminal emulator, or Chrome's browser and GPU processes; `app` is ttfp, or Chrome's renderer. `harness` is the harness and its observers.
- A run is invalid when the app reported errors, ended early, or changed size in the span; when the window was not at the asked size; when the display slept; or when other processes used more than `maxOtherCores`. A throttled run stays valid and has `env.throttled`.
- `cpuClusters` gives each CPU cluster's active residency and clock over the span, where the OS reports them. On Apple Silicon the same ttfp frame has cost twice the CPU time from one run to the next; check the clusters before comparing `app` CPU across runs.

## Adapters

`adapters/<os>.mjs` holds everything that differs per OS: launching the terminal, the browser's path and platform flags, the screen observer, CPU, power and load. `adapters/interface.mjs` lists what an adapter exports and what each function returns; the core refuses an adapter that lacks one. The core (`run.mjs`, `lib/`) is shared: the record, the slot, building, serving the page, driving Chrome over the DevTools protocol, the app recorders' summaries, and the cadence rules.

On macOS the observer is Instruments' Display instrument (`xctrace record --instrument Display`). Each composited display frame names the frame of every process it took a new surface from, so frames are attributed to the benchmark's own Ghostty or Chrome GPU process. `validate.mjs` checks an observer against a window that changes its cadence in a known pattern; run it once per machine before trusting `screen`.
