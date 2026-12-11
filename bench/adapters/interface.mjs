// What an OS adapter (adapters/<os>.mjs) exports. The core calls only these; everything that
// differs per OS lives behind them. `check` names whatever an adapter is missing.
//
// Times are wall-clock milliseconds (Date.now()), so every source lines up with the span.
// Sizes in points are the OS's logical units; `display().scale` turns them into pixels.

export const FUNCTIONS = {
  // The OS's name, as it appears in `screen.source`.
  name: 'string',
  // The main display now: { widthPx, heightPx, scale, refreshHz }.
  display: 'function',
  // Wakes the display and holds it awake while the run lives: { awake(): boolean, stop() }.
  // awake() is false while the display sleeps or the session reports itself locked.
  keepAwake: 'function',
  // ({ command: [bin, ...args], cells: [cols, rows] | null, title, ghostty? }) starts the
  // platform's terminal running `command` in a window of `cells`, or full screen for null,
  // with the terminal's own defaults rather than the user's configuration:
  // { pid, exited: Promise, kill() }. The terminal must close when `command` ends.
  launchTerminal: 'function',
  // (config) the browser to launch: { path, flags: [...] }. `flags` are this platform's own
  // (as `--enable-features=Vulkan` on Linux); the core adds the profile, the debugging
  // port, the app window and the flags every machine shares (lib/web.mjs).
  chrome: 'function',
  // (pid) that process's windows on screen, largest first: [{ id, x, y, w, h }] in points,
  // the title bar included.
  windowsOf: 'function',
  // (windowId, file) writes a PNG of the window.
  screenshot: 'function',
  // () every process: Map(pid -> { ppid, cpuS, rssMB, name, command }), cpuS being the
  // process's total CPU seconds from the OS's own accounting.
  processes: 'function',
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
  // clusters?: { name: { activePct, mhz } } } | { error }> }.
  // A machine with no power reading returns { error } and the record has no powerW.
  startPower: 'function',
  // ({ dir, seconds }) starts the screen observer for `seconds`, writing what it needs under
  // `dir`: { stop(): Promise<trace>, kill() }. The trace is the adapter's own; only
  // screenFrames reads it.
  startScreen: 'function',
  // (trace, pids, from, to) the times frames of `pids` reached the display within the span:
  // { times: [ms...], refreshHz, presentMode: 'composited' | 'direct' | 'mixed' }, or
  // { unavailable: reason } when they cannot be attributed to those processes or the span.
  screenFrames: 'function',
};

/** The names an adapter lacks or exports with the wrong type. */
export function check(adapter) {
  return Object.entries(FUNCTIONS).filter(([k, type]) => typeof adapter[k] !== type).map(([k]) => k);
}
