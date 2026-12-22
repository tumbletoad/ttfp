/**
 * Keeps the display on while `wanted` says so. Call what it returns whenever that may have
 * changed. The calls take turns, so a lock granted late is still let go.
 */
export function awake(wanted: () => boolean, screen?: WakeLock): () => void {
  let held = Promise.resolve<WakeLockSentinel | undefined>(undefined);
  return () => {
    held = held.then(async lock => {
      if (!wanted()) return void await lock?.release();
      return lock?.released === false ? lock : screen?.request('screen').catch(() => undefined);
    });
  };
}
