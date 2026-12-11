// A child the run waits on must end in bounded time, or the run holds the machine's slot.

/**
 * Waits for `child` to exit, until the wall-clock time `at` at most. A child still running
 * then is interrupted (SIGINT), and killed 5 s later with `kill()` (SIGKILL by default), and
 * the wait fails with a plain reason naming `what`. Resolves to the exit code.
 */
export async function exitBy(child, at, what, kill = () => child.kill('SIGKILL')) {
  const exited = new Promise((r) => (child.exitCode !== null || child.signalCode !== null ? r() : child.once('exit', () => r())));
  // Each wait clears its timer, which would otherwise hold a process that ends without process.exit.
  const within = async (ms) => {
    let timer;
    const late = new Promise((r) => { timer = setTimeout(() => r('late'), Math.max(0, ms)); });
    try { return (await Promise.race([exited, late])) !== 'late'; } finally { clearTimeout(timer); }
  };
  if (await within(at - Date.now())) return child.exitCode;
  child.kill('SIGINT');
  let how = 'interrupted';
  if (!(await within(5000))) {
    how = 'killed';
    kill();
    await within(2000);
  }
  throw new Error(`${what} had not ended by its deadline, so it was ${how}`);
}
