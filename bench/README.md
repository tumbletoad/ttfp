# Benchmark harness

Measures what a user with TTFP's window open gets: the real app in a real window at an exact size, its own frames, the frames that reached the display, and what that cost. One run writes one record, in the same shape on every machine. It runs on Node with no dependencies.

## Set up a machine

Copy `bench/bench.example.json` to `local/bench.json` and fill it in:

| Key | Meaning |
|---|---|
| `machine` | the machine's name in every record |
| `slot` | the command that takes the machine's test slot and runs its arguments while it holds it, as `["lockf", "-k", "~/.cache/heavy.lock"]` |
| `lockFile` | instead of `slot`: a file the harness locks itself, on any OS |
| `maxOtherCores` | other processes' CPU, in cores, above which a run is invalid (default 1) |
| `pause` | names of processes to pause while a run holds the slot, as `["ttam"]`; the record's `env.paused` lists them |
| `chrome`, `ghostty` | paths, where they are not the platform's usual ones |

Every run holds the slot from before launch to after cleanup, and re-runs itself under the slot when started without it. The slot's owner (`lib/slot.mjs`) pauses the `pause` list, runs the measurement, and when the measurement ends, however it ends, stops the windows and observers it launched and resumes what it paused before the lock is released. A watchdog does the same if the owner itself is killed.

## Run

```
node bench/run.mjs --version terminal|web2d|web3d --size low|common|max [options]   # one record
node bench/matrix.mjs --cell "terminal low" --cell "web2d max --quality high" --runs 5  # many, under local/bench/<time>/, two passes each
node bench/tables.mjs local/bench/<time>                                                 # median, range and runs per cell
node bench/validate.mjs --target terminal|web                                            # the screen observer against a known cadence
node --test bench/test/                                                                  # the harness's own tests
```

`node bench/run.mjs --help` lists the options. `--checkout PATH` measures another checkout; the 3D version is the branch `t3/web-3d-spike`. The harness builds that checkout in release mode first.

A run: builds; measures idle power (or takes `--idle-power` from the matrix); opens the window at the size; warms up (10 s); measures (20 s); closes what it opened. A run that fails still writes a record, invalid, with the reason.

The screen observer costs WindowServer about 5 points of CPU and the GPU about 5 points of busy time. So the matrix runs each cell in two passes, with the observer (`--screen on`) and without it (`--screen off`), and the tables take the screen numbers from the first and the app and cost numbers from the second. `--passes screen` or `--passes cost` runs one. The fire is pinned by seed and intensity. The terminal runs `ttfp --record FILE --seconds N` in a Ghostty of its own with Ghostty's defaults. The web page is served by the harness with the isolation headers that give `performance.now()` 5 µs steps, in a Chrome with a fresh profile, `--enable-webgpu-developer-features`, and `--app`, and recorded with `window.ttfp.record(seconds)`. Neither uses `--bench` or `bench()`, which replace the normal loop.

## Sizes

| Size | Web (page, device pixels) | Terminal (cells) |
|---|---|---|
| `low` | 1280x720 | 120x40 |
| `common` | 1920x1200 | 147x36: the largest grid a window holds on all three machines at the terminal's default font (see `SIZES` in `run.mjs`) |
| `max` | full screen | full screen at the default font |

The size is checked from the app: cells from the terminal's reply in ttfp's record, at every frame of the span; the page's viewport at the start, at every change and at the end. A window at another size at any moment of the span makes the run invalid, at full screen too.

## The record

```
{ schema: "ttfp-bench-1", machine, os, version, commit, dirty,
  case:   { size, widthPx, heightPx, cells? | canvasPx?, windowPx, fullscreen },
  mode:   { fps, quality, solver, volume?, glyphs, seed, intensity, flags },
  timing: { startedAt, warmupS, measuredS, startupMs },
  app:    { frames, fps, frameMs: {p50, p95, p99, max}, late, dropped, errors, work: {...} },
  screen: { source, refreshHz, presentMode,
            presents: { count, fps, intervalMs },
            frames: { count, fps, expectedFps, late, dropped, basis } | null,
            writes?, freshAtMost?: { count, fps, droppedAtLeast, lagMs, method },
            chrome?: { source, presented, fps, intervalMs, reporter } | { unavailable } }
          | { unavailable: reason },
  cost:   { cpuPct: {app, host, compositor, harness}, gpuMsPerFrame?: {mean, p95, p99, framesTimed,
            framesPartial, framesUntimed, quantumNs}, gpuBusyPct, memMB: {app, host},
            powerW: {total, idle, aboveIdle, source} },
  env:    { refreshHz, scale, displayPx, load1, powerMode, thermal, throttled, cpuClusters?,
            cores, otherCores, otherProcesses: [{pid, name, cpuPct}], paused: [{pid, name}], powerError? },
  valid, invalidReasons: [...] }
```

- `app` is what the program saw: its finished frames in the span. For the terminal, `late` and `dropped` are ttfp's own slot rule; for the web they are counted against the 60 cap from the display frames the page saw. `mode.solver` and `mode.volume` are what the page's record says it ran.
- `screen` is what an observer outside the program saw of the window. `presents` are every present of the window's surface. For the web each present is one new frame (Chrome presents only when it draws; `validate.mjs` checks it), so `frames` judges them against the cap, and `chrome` gives Chrome's own count of the frames it drew and swapped. A terminal presents again with nothing new, and the observer cannot see content, so `frames` is null and `freshAtMost` bounds the fresh frames from above, with its method, beside ttfp's `writes`; `droppedAtLeast` is the slots of ttfp's own rate tiers in the span less that bound.
- Late and dropped count elapsed slots of the target rate cumulatively: a frame is late when it falls a slot or more behind the slots elapsed since the span began, beyond the uneven vsync rhythm a display imposes (60 on 75 Hz shows 1, 1, 1, 2 vsyncs). A steady rate below the target drops what it never drew, and a screen frozen at either edge of the span counts too.
- `cpuPct` is percent of one core from the OS's own CPU time between two timestamped reads at the span's ends. The groups are disjoint: `app` is ttfp, or Chrome's renderer; `host` the rest of the terminal's or the browser's process tree; `compositor` the window server; `harness` the slot's owner and everything under it, and the observer's helpers, less those three.
- A run is invalid when the app reported errors, ended early, ran another solver than asked, or changed size in the span; when the window was not at the asked size; when the display slept; when the screen observer cannot bind its frames to the window; or when other processes used more than `maxOtherCores`, from the whole machine's busy time less ours. A throttled run stays valid and has `env.throttled`; the tables give hot and cool runs a row each.
- `powerW.aboveIdle` is null when the idle sample had other load above `maxOtherCores`.
- `cpuClusters` gives each CPU cluster's active residency and clock over the span, where the OS reports them. On Apple Silicon the same ttfp frame has cost twice the CPU time from one run to the next; check the clusters before comparing `app` CPU across runs.

## Adapters

`adapters/<os>.mjs` holds everything that differs per OS: launching the terminal, the browser's path and platform flags, the screen observer, CPU, power and load, and pausing and stopping processes. `adapters/interface.mjs` lists what an adapter exports and what each function returns; the core refuses an adapter that lacks one. The core (`run.mjs`, `lib/`) is shared: the record, the slot, building, serving the page, driving and tracing Chrome over the DevTools protocol, the app recorders' summaries, and the cadence rules.

On macOS the observer is Instruments' Display instrument (`xctrace record --instrument Display`). Each composited display frame names the frame of every process it took a new surface from. The window is bound by exclusivity: the process is the run's own Ghostty or Chrome GPU process, which draws only the measured window, and a display frame that takes two surfaces from it makes `screen` unavailable. `validate.mjs` checks an observer against a window that changes its cadence in a known pattern, and for the web against Chrome's own trace; run it once per machine before trusting `screen`.
