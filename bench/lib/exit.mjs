// A child the run waits on must end in bounded time, or the run holds the machine's slot.

/**
 * Waits for `child` to exit, until the wall-clock time `at` at most. A child still running
 * then is interrupted (SIGINT), and killed 5 s later with `kill()` (SIGKILL by default), and
 * the wait fails with a plain reason naming `what`. Resolves to the exit code.
 */
export async function exitBy(child, at, what, kill = () => child.kill('SIGKILL')) {
  const exited = new Promise((r) => (child.exitCode !== null || child.signalCode !== null ? r() : child.once('exit', () => r())));
  const late = (ms) => new Promise((r) => setTimeout(() => r('late'), Math.max(0, ms)));
  if (await Promise.race([exited, late(at - Date.now())]) !== 'late') return child.exitCode;
  child.kill('SIGINT');
  let how = 'interrupted';
  if (await Promise.race([exited, late(5000)]) === 'late') {
    how = 'killed';
    kill();
    await Promise.race([exited, late(2000)]);
  }
  throw new Error(`${what} had not ended by its deadline, so it was ${how}`);
}
