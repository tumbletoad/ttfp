/** Tap for one frame. Hold to look for the right moment before making the photo. */
export function advance(button: HTMLButtonElement, step: (first: boolean) => void, finish: () => void) {
  let press: number | string | undefined;
  let timer: number;
  function start(id: number | string) {
    if (press !== undefined) return;
    press = id;
    button.focus();
    function repeat() {
      timer = window.setTimeout(repeat, 1000 / 15);
      step(false);
    }
    timer = window.setTimeout(repeat, 350);
    step(true);
  }
  function stop() {
    if (press === undefined) return;
    press = undefined;
    window.clearTimeout(timer);
    finish();
  }
  button.addEventListener('pointerdown', e => {
    if (e.button || !e.isPrimary || press !== undefined) return;
    // A quick tap can have ended by the time the browser sends its press.
    try { button.setPointerCapture(e.pointerId); }
    catch (error) { if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error; }
    start(e.pointerId);
  });
  const release = (e: PointerEvent) => { if (press === e.pointerId) stop(); };
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);
  button.addEventListener('lostpointercapture', release);
  // An assistive click can arrive without a pointer or a key.
  button.addEventListener('click', e => {
    if (!e.detail && press === undefined) { step(true); finish(); }
  });
  window.addEventListener('keyup', e => {
    if (press !== (e.code || e.key)) return;
    // A button can activate on Space release. The press already took its step.
    e.preventDefault();
    stop();
  });
  window.addEventListener('blur', stop);
  button.addEventListener('blur', stop);
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
  return {
    key(e: KeyboardEvent) {
      if (e.key !== '.' && !(e.target === button && (e.key === 'Enter' || e.key === ' '))) return false;
      e.preventDefault();
      if (!e.repeat) start(e.code || e.key);
      return true;
    },
    stop,
  };
}
