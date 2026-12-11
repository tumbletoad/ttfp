// What an OS adapter (adapters/<os>.mjs) exports. The core calls only these; everything that
// differs per OS lives behind them. `check` names whatever an adapter is missing.
//
// Times are wall-clock milliseconds (Date.now()), so every source lines up with the span.
// Sizes in points are the OS's logical units; `display().scale` turns them into pixels.

export const FUNCTIONS = {
  // The OS's name.
  name: 'string',
  // The main display now: { widthPx, heightPx, scale, refreshHz }.
  display: 'function',
  // Wakes the display and holds it awake while the run lives: { awake(): boolean, stop() }.
  // awake() is false while the display sleeps or the session reports itself locked.
  keepAwake: 'function',
  // ({ command: [bin, ...args], cells: [cols, rows] | null, title, ghostty?, screen? }) starts
  // the platform's terminal running `command` in a window of `cells`, or full screen for null,
  // with the terminal's own defaults rather than the user's configuration:
  // { pid, exited: Promise, kill() }. The terminal must close when `command` ends. `screen`
  // is false when the run will not start the screen observer, so an adapter whose observer
  // needs the app started for it (Linux) can start it plainly; true or absent, it observes.
  launchTerminal: 'function',
  // (config, { screen? }) the browser to launch: { path, flags: [...] }. `flags` are this
  // platform's own (as `--enable-features=Vulkan` on Linux); the core adds the profile, the
  // debugging port, the app window and the flags every machine shares (lib/web.mjs).
  // `screen` as for launchTerminal.
  chrome: 'function',
  // (pid) that process's windows on screen, largest first: [{ id, x, y, w, h, foreground,
  // covered }] in points, the title bar included. `foreground`: the window's app has the
  // focus. `covered`: [{ owner, x, y, w, h }], the parts other apps' windows hide. Either
  // may be left out where the OS cannot tell. Sampled through the span: the run is valid only while the
  // measured process shows exactly one window of at least 64 points on each side.
  windowsOf: 'function',
  // (windowId, file) writes a PNG of the window.
  screenshot: 'function',
  // () every process: Map(pid -> { ppid, cpuS, rssMB, name, command }), cpuS being the
  // process's total CPU seconds from the OS's own accounting and name its executable's file
  // name, as local/bench.json's `pause` list names processes.
  processes: 'function',
  // ([pid...]) who each process is now: { pid: { start, stopped } | null }. `start` is the
  // process's start time as a string, so a pid and its start name one process even after the
  // pid is reused; `stopped` is true while it is paused. null for a pid that is gone.
  identify: 'function',
  // (procs, terminalPid, command) the pid of the app the terminal runs, `command` being what
  // launchTerminal was given; null if it is not found. Its CPU is the app's (on Windows the
  // executable is ttfp.exe, so this is the adapter's to say, not a name the core knows).
  appPid: 'function',
  // (pid) pauses a process the machine's `pause` list names, and (pid) resumes it. The slot
  // pauses only processes identify() reports running, and resumes only those it paused that
  // are still the same process and still stopped.
  pause: 'function',
  resume: 'function',
  // (pid) stops a process the run launched and everything it started, at once. It is called
  // only for processes the run launched, has not seen end, and identify() still matches.
  killTree: 'function',
  // (procs) the pids of the window compositor in that map.
  compositorPids: 'function',
  // (procs) the pids of the screen observer's helpers that run outside the harness's own
  // process tree, so their CPU counts as the harness's and not as other load. [] if none.
  observerPids: 'function',
  // () { load1, powerMode } now.
  environment: 'function',
  // (seconds) starts sampling the whole machine's busy CPU: { stop(): Promise<cores | null> }.
  startLoad: 'function',
  // (seconds) starts sampling power: { stop(): Promise<{ powerW, gpuBusyPct, thermal: [level...],
  // clusters?: { name: { activePct, mhz } }, source } | { error, source }> }. `source` names
  // the reading, as `powermetrics combined power (CPU+GPU+ANE)`.
  // A machine with no power reading returns { error } and the record has no powerW.
  startPower: 'function',
  // ({ dir, seconds }) starts the screen observer for `seconds`, writing what it needs under
  // `dir`: { pid, stop(): Promise<trace>, kill() }. `pid` is the observer's process, which
  // the slot's owner stops if the run dies. The trace is the adapter's own; only
  // screenFrames reads it.
  startScreen: 'function',
  // (trace, pids, from, to) every present of the measured window on the display, the window
  // being the one `pids` draw: { source, all: [ms...], refreshHz, presentMode: 'composited' |
  // 'direct' | 'mixed' }. `all` covers the whole trace, sorted; the core cuts it to the span
  // and needs the present before it. `source` names the observer, as `macos:xctrace-display`.
  // Returns { unavailable: reason } when the presents cannot be bound to that one window
  // (another surface of those processes, or presents of another window, mixed in) or the
  // trace does not cover [from, to].
  screenFrames: 'function',
};

// What an adapter may export. A missing one leaves its field out of the record, with the reason.
export const OPTIONAL = {
  // ([pid...]) each process's own instruction and cycle counts since it started, read
  // without changing how the run behaves: { source, byPid: { pid: { instructions, cycles,
  // start } | null } }, `start` as identify() gives it, so the two ends of the span match
  // one process. null for a pid it could not read. They do not move with the CPU's clock,
  // as CPU share does. The core times each call itself. Where the system will not give them
  // at all, { unavailable: reason } in the system's own words (as `perf_event_paranoid is
  // 4`), which the record keeps as `cost.counters.unavailable`.
  counters: 'function',
  // () called right before the harness launches the measured window; returns launched(pid),
  // called once right after, which gives that process's new window the focus where the OS
  // needs it asked for. The adapter may give the focus back when the run's process ends.
  // windowsOf only reads; it never asks for the focus.
  focus: 'function',
};

/** The names an adapter lacks or exports with the wrong type. */
export function check(adapter) {
  return [
    ...Object.entries(FUNCTIONS).filter(([k, type]) => typeof adapter[k] !== type),
    ...Object.entries(OPTIONAL).filter(([k, type]) => k in adapter && typeof adapter[k] !== type),
  ].map(([k]) => k);
}
