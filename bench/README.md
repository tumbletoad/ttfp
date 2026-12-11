# Benchmark harness

Measures what a user with TTFP's window open gets: the real app in a real window at an exact size, its own frames, the frames that reached the display, and what that cost. One run writes one record, in the same shape on every machine. It runs on Node with no dependencies.

## Set up a machine

Copy `bench/bench.example.json` to `local/bench.json` in the machine's main checkout and fill it in. `local/` is git-ignored, so the file stays on the machine and a worktree has none of its own: the harness looks in `TTFP_BENCH_CONFIG` if set, then in its own checkout's `local/bench.json`, then in the main checkout's. Run it from the main checkout, or a worktree, and point `--checkout` at the build to measure. A matrix writes its records to `bench/` beside the file it found.

| Key | Meaning |
|---|---|
| `machine` | the machine's name in every record |
| `slot` | the command that takes the machine's test slot and runs its arguments while it holds it, as `["lockf", "-k", "~/.cache/heavy.lock"]` |
| `lockFile` | instead of `slot`: a file the harness locks itself, on any OS |
| `maxOtherCores` | other processes' CPU, in cores, above which a run is invalid (default 1) |
| `pause` | names of processes to pause while a run holds the slot, as `["ttam"]`; the record's `env.paused` lists them |
| `chrome`, `ghostty` | paths, where they are not the platform's usual ones |
| `windowsTerminal`, `presentMon`, `appData` | Windows: a portable Windows Terminal (the unpackaged release with an empty `.portable` file beside `WindowsTerminal.exe`), PresentMon's console build, and a scratch folder ttfp sees as `%APPDATA%` |

Every run holds the slot from before launch to after cleanup, and re-runs itself under the slot when started without it. Under the slot command a guardian (`lib/slot.mjs`) runs the owner, which pauses the `pause` list and runs the measurement. When the measurement ends, however it ends, the owner and then the guardian stop what the run launched, wait until each is gone, remove its scratch folders (Chrome's profile too), and resume what the run paused; the lock goes only when the guardian exits after that. Every tracked process is known by pid and start time, so a reused pid is never signalled, and only a process the run itself moved from running to stopped is resumed. The chain runs in a session of its own, so a lane that cancels its process group (Ctrl+C, SIGTERM or SIGKILL to the group) reaches only the run's first process, never the lock's holder: that process passes the cancellation to the guardian, or the guardian sees it gone, and the run stops and cleans up before the lock goes. A run cancelled while it still waits for the slot ends at once and never measures: its first process leaves a mark and ends the waiting slot command, and a guardian that starts anyway finds the mark, or its caller gone, before it runs the owner. Killing the slot command or the guardian themselves, by pid, releases the lock at once (the OS frees it); the owner then stops the run within half a second.

## Run

```
node bench/run.mjs --version terminal|web2d|web3d --size low|common|max [options]   # one record
node bench/matrix.mjs --cell "terminal low" --cell "web2d max --quality high" --runs 5  # many, under local/bench/<time>-<machine>/, two passes each
node bench/tables.mjs local/bench/<folder>                                               # median, range and runs per cell
node bench/validate.mjs --target terminal|web                                            # the screen observer against a known cadence
node --test "bench/test/*.test.mjs"                                                       # the harness's own tests, as CI runs them on every OS (Node 22)
```

`node bench/run.mjs --help` lists the options. `--checkout PATH` measures another checkout; the 3D version is the branch `t3/web-3d-spike`. The harness builds that checkout in release mode first.

A run: builds; measures idle power (or takes `--idle-power` from the matrix); opens the window at the size; warms up (10 s); measures (20 s); closes what it opened. A run that fails still writes a record, invalid, with the reason.

A matrix folder has one idle sample, taken before anything of it launches, and every run in it subtracts that one: an idle taken right after a batch reads a warm machine. `--into FOLDER` adds a batch, more cells or runs to replace invalid ones, to a folder and reuses its sample. `--idle-only` does not hold the display awake, so on a machine whose display sleeps it samples the display off. When the sample had other load above `maxOtherCores`, no run gets an idle and `powerW.aboveIdle` is null; a run's own idle in the middle of a matrix would be warm. A folder begun after another batch on the same machine is still measured warm; continue the folder instead.

The screen observer costs WindowServer about 5 points of CPU and the GPU about 5 points of busy time. So the matrix runs each cell in two passes, with the observer (`--screen on`) and without it (`--screen off`), and the tables take the screen numbers from the first and the app and cost numbers from the second. `--passes screen` or `--passes cost` runs one. The fire is pinned by seed and intensity. The terminal runs `ttfp --record FILE --seconds N` in a Ghostty of its own with Ghostty's defaults. The web page is served by the harness with the isolation headers that give `performance.now()` 5 µs steps, in a Chrome with a fresh profile, `--enable-webgpu-developer-features`, and `--app`, and recorded with `window.ttfp.record(seconds)`. Neither uses `--bench` or `bench()`, which replace the normal loop.

## Sizes

A web size whose viewport is the whole display (`common` on a 1920x1200 display) takes the full-screen path, as `max` does, since a normal window with its title bar cannot show it.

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
  mode:   { fps, quality, solver, glyphs, seed, intensity, flags },          // as asked
  timing: { startedAt, warmupS, measuredS, startupMs,
            spansMs: { cost: [0, end], app: [start, end], screen: [start, end] }, skewMs: [start, end], guardMs, reads },
  windows: { samples, content: [count...], decorations: [count...], foreground: samples | null, coveredBy: [app...] } | null,
  app:    { recorder, frames, fps, frameMs: {p50, p95, p99, max}, late, dropped, errors,
            work: { ..., signature: {...} } },                              // as the app recorded
  screen: { source, refreshHz, presentMode,
            presents: { count, fps, intervalMs },
            frames: { count, fps, expectedFps, late, dropped, basis } | null,
            writes?, freshEstimate?: { count, fps, lagMs, assumption, method },
            chrome?: { source, presented, fps, intervalMs, late, dropped, reporter } | { unavailable } }
          | { unavailable: reason, chrome? },
  cost:   { cpuPct: {app | null, host, compositor, harness},
            gpuMsPerFrame?: {basis, mean, p95, p99, sumMean, recorder: {sumMs, unionMs, overlapMs},
              framesTimed, framesPartial, framesUntimed, quantumNs},
            counters: { source, skewMs: [start, end], readMs: [start, end],
              app: {instructions, cycles, processes, perFrame: {instructions, cycles}} | { unavailable: reason },
              host: {...} | { unavailable: reason } } | { unavailable: reason },
            gpuBusyPct, memMB: {app, host}, powerW: {total, idle, aboveIdle, source} },
  env:    { refreshHz, scale, displayPx, load1, powerMode, thermal, throttled, cpuClusters?,
            cores, otherCores, otherProcesses: [{pid, name, cpuPct}], paused: [{pid, name}], powerError? },
  valid, invalidReasons: [...] }
```

- `mode` is what was asked, so a run that fails counts against the cell it was asked for. What the app itself recorded is in `app.work`, and every setting that defines the work is checked against it, not against what was asked; a difference makes the run invalid:
  - web, at every recorded state of the span: the solver, the quality, the frame-rate cap, the viewport, and for a pinned quality its level (high 0, medium 2, low 4) throughout with no level change; from the record's fire: the seed and the intensity; no relit fire, no meter;
  - terminal: the cells (at every frame), the glyph mode drawn and set, the frame-rate mode, the seed and the intensity at start and end; none of the five knobs, the seed, the rate mode, the glyphs or the meter changing in the run; no meter.
- `app.work.signature` is the work as recorded: for the web the solver, quality, cap, viewport, the five knobs, seed, substeps, the volume (3D), and for a pinned quality the level, scale, canvas, grid and slices; for the terminal the cells, glyphs, grid, rate mode, seed and the five knobs; for both the solver steps a second. The tables give each signature its own row, and runs whose steps a second lie more than 2 % apart rows of their own (30 and 60 steps a second are twice the work). The notes name every case asked alike whose builds recorded different work, with the settings that differ, so a build that does less work is never ranked against one that does more. A cell whose work the ask fixes (the same build at `low` or `common`, a pinned quality on the web, any terminal) gives beside its rows, in a column of its own, the settings in which its work differed on another machine.
- `app` is what the program saw: its finished frames in the span. `recorder` is its record's schema. `late` and `dropped` follow the cadence rule below: for the terminal from ttfp's own write times at each rate tier it ran (ttfp's own count is kept as `work.missedByApp`); for the web from the page's frame times against the 60 cap, or the display's refresh rate as the adapter measured it, never the page's own callback rate. The web's record must be schema 2, whose per-frame GPU time is the union of the passes' spans; `gpuMsPerFrame` is that union, and the sum of passes is kept as `sumMean`.
- `screen` is what an observer outside the program saw of the window. `presents` are every present of the window's surface, and their intervals. For the web each present is one new frame (Chrome presents only when it draws; `validate.mjs` checks it), so `frames` judges them against the cap, and `chrome` gives Chrome's own count of the frames it drew and swapped, kept when the observer is unavailable. A terminal presents again with nothing new, and the observer cannot see content, so `frames` is null and `freshEstimate` estimates the fresh frames beside ttfp's `writes`. It assumes a constant write-to-present lag; where the lag varies it can be off either way, so it is no bound.
- Late and dropped, for the app's frames, the screen's presents and Chrome's swaps alike, by one function (`cadence` in `lib/stats.mjs`), at a target rate R (period P), from the frames' times, snapped to the display's vsync V or not:
  - `late` is the intervals longer than the longest a perfect run at R shows, plus a tolerance: ceil(P/V) vsyncs plus half a vsync when snapped (2.5 vsyncs for 60 on 75 Hz), 1.5 periods when not; and a first frame that late after the span begins.
  - `dropped` is the slots a perfect run at R must have shown in the span [from, to), less the frames that came, never below zero. Between the first and the last frame: floor(N V / P) slots over N vsyncs when snapped, the stretch over P rounded when not. Before the first frame and after the last: up to 8 frames at that edge bound where its slot lies (a frame is shown less than a vsync after its slot when snapped, less than P/4 when not), and each further slot counts when it must be shown inside the span. It is a count over the whole span, so a steady rate below the target drops what it never drew. What it can miss: between the first and the last frame a snapped count can be one short, where a perfect run cannot be told from one with a frame fewer; at the edges a snapped count is exact up to timestamp noise, and an unsnapped one can be one short at an edge when a slot lies within P/4 of it (plus, at the end, the lag the last frames share). It never counts what a perfect run would show.
  - For the terminal, the write that begins a new rate was scheduled at the old one (`src/record.rs`), so it ends the old tier's run and begins the new one's.
- `timing.spansMs` are the cost reads', the app's own record's and the screen's spans, in ms from the opening cost read. The cost reads are taken at the app's own ends, so CPU, counters and the app's frames cover the same time. The terminal's record is cut to the reads. A page starts its record at its next frame, which a busy page reaches late, so the harness reads back to back from the call until the page reports that frame, and again around the span's end until the record is back, `reads` in all, and keeps the reads nearest the page's own start and end. `skewMs` is what is left at each end, app less cost, a few ms. A run with a skew above `guardMs` (100) is invalid: a read went wrong. `skewMs` describes the CPU reads only: power and the machine's load start within about one read after the span's start, a few tens of ms on a span of tens of seconds. They are stopped with the closing reads on Windows and Linux; on macOS `powermetrics` and `iostat` sample a fixed `measuredS` from their own launch.
- `cpuPct` is percent of one core from the OS's own CPU time between two timestamped reads at the span's ends. `app` is null, and the run invalid, when the adapter cannot identify the app's process.
- `counters` are the instructions and cycles each group retired over the span, from the OS's per-process counters (macOS `proc_pid_rusage`), read like the CPU times, without changing how the run behaves. Instructions per frame do not move with the CPU's clock, which CPU share does. Each read is timed and must stand within 50 ms of the CPU snapshot at its end; a process counts only when both ends read it under the same start time, and a group with any process unread is unavailable, with the reason, never zero. An adapter that cannot read them returns `{ unavailable: reason }` in the system's words, which the record keeps.
- The CPU groups are disjoint: `app` is ttfp, or Chrome's renderer; `host` the rest of the terminal's or the browser's process tree; `compositor` the window server; `harness` the slot's owner and everything under it, and the observer's helpers, less those three.
- A run is invalid when the app reported errors, ended early, did other work than asked (above), or changed size in the span; when a browser wait passed its deadline, each a wall-clock limit on the whole wait, whatever call is pending (Chrome's debugging port 10 s, its page 5 s, its first page complete 5 s, the window sized 10 s, the page loaded 30 s and ready 35 s), with the step it was on; when the window was not at the asked size; when the measured process did not show exactly one window of at least 64 points a side through the span (a full-screen window's title strip is a decoration); when the spans disagree; when the display slept; when the screen observer cannot bind its frames to the window; or when other processes used more than `maxOtherCores`, from the whole machine's busy time less ours. A throttled run stays valid and has `env.throttled`, which is null when the adapter read no thermal state; the tables give hot, cool and unknown runs a row each, and records of different recorder schemas too. The tables take screen numbers only from the screen pass and app and cost numbers only from the cost pass, and show the quality levels (web) or rates (terminal) each pass attained.
- `powerW.aboveIdle` is null when the idle sample had other load above `maxOtherCores`.
- `cpuClusters` gives each CPU cluster's active residency and clock over the span, where the OS reports them. On Apple Silicon the same ttfp frame has cost twice the CPU time from one run to the next; check the clusters before comparing `app` CPU across runs.

## Adapters

`adapters/<os>.mjs` holds everything that differs per OS: launching the terminal, the browser's path and platform flags, the screen observer, CPU, power and load, and pausing and stopping processes. `adapters/interface.mjs` lists what an adapter exports and what each function returns; the core refuses an adapter that lacks one. The core (`run.mjs`, `lib/`) is shared: the record, the slot, building, serving the page, driving and tracing Chrome over the DevTools protocol, the app recorders' summaries, and the cadence rules.

On macOS the observer is Instruments' Display instrument (`xctrace record --instrument Display`). Each composited display frame names the frame of every process it took a new surface from. The window is bound by exclusivity: the process is the run's own Ghostty or Chrome GPU process, which draws only the measured window, and a display frame that takes two surfaces from it makes `screen` unavailable. `validate.mjs` checks an observer against a window that changes its cadence in a known pattern, and for the web against Chrome's own trace; run it once per machine before trusting `screen`.

On Windows the window opens on the primary display, in a portable Windows Terminal or the harness's own Chrome, and asks for the focus once as it opens (`focus`, noted just before the launch); the samples only read. A sample that finds the window covered or its app without the focus makes the run invalid; a full-screen window without the focus stays under the taskbar. When the run ends the focus goes back to the window that had it, if no one has used the machine since. The observer is PresentMon (`--v1_metrics --qpc_time`): every displayed present of the window's one swap chain. It needs the account in Performance Log Users (then a new sign-in); without it the observer is unavailable and says so. CPU time comes from the kernel's per-process accounting, power from the Energy Meter (RAPL package) and NVML (board). There are no `counters`: an unelevated process reads no instruction counts, and `QueryProcessCycleTime` counts at the TSC's fixed rate, so it is CPU time again. Process names keep `.exe`, as `pause` lists them. Use `lockFile` for the slot, and put `cargo` on `PATH`. `matrix.mjs` starts each `run.mjs` in the console it was started from, so start it from a console: started without one, Windows opens a console for it. The slot keeps its registries in a folder only the user can open (`%LOCALAPPDATA%\ttfp\bench-slot`, `~/Library/Caches/ttfp/bench-slot`, or the XDG state folder), and `node bench/lib/slot.mjs recover` takes the slot and cleans up after a run whose guardian and owner were both killed.

On Linux the adapter needs a GNOME session on Wayland, and reads everything as a normal user. A Wayland client sees no other client's windows, and GNOME gives its window list only to its own portals, so each window the run opens reports itself. Its size, state and focus come from the app: Ghostty's accessibility tree (AT-SPI) and Chrome's DevTools. Its presents come, in the screen pass, from libwayland's protocol log (`WAYLAND_DEBUG=client`) that the app writes to its stderr: every present the compositor reported for the window's surface (`wp_presentation` feedback, on the compositor's clock), without those it discarded. The log costs the app's own process, so the cost pass starts the apps without it (the `screen` field the core gives `launchTerminal` and `chrome`). Ghostty opens without decorations, because GTK sizes its grid exactly only then, and Chrome on Wayland with Vulkan, which WebGPU needs on AMD's driver. CPU time and memory come from `/proc`, power from amdgpu's PPT reading (the whole APU package), GPU load from `gpu_busy_percent`, and temperatures and clocks go in `env.cpuClusters`. The sensors report no temperature limit, so the thermal state is hot once Tctl reaches `hotC` in `local/bench.json`, and unknown without it. The adapter reads no instruction counters: they need `perf_event_open`, which Ubuntu's kernel closes to users by default (`perf_event_paranoid` 4), and the record says so with the level it found. A screenshot is the page alone, from Chrome; a terminal window has none, since a Wayland client cannot learn where its window is or what covers it, and a picture of the monitor would hold the rest of the desktop. Chrome's window size is its own outer size, which on Wayland includes the shadow it draws around the window. Use `lockFile` for the slot, and put `node` and `cargo` on `PATH`.
