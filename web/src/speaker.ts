import { decode, Mix } from './sound';

export interface SoundSettings { sound?: boolean; volume?: number }

/** Keep one audio device through relights and moves to and from the small window. */
export class Speaker {
  private readonly slider = document.querySelector<HTMLInputElement>('#volume input')!;
  private readonly value = document.querySelector<HTMLElement>('#volume span')!;
  private readonly said = document.querySelector<HTMLElement>('#sound-said')!;
  private readonly mute = document.querySelector<HTMLButtonElement>('#first-mute')!;
  private context?: AudioContext;
  private recording?: AudioBuffer;
  private mix?: Mix;
  private suspend?: number;
  private notice?: number;
  private started = false;
  private decoding = false;
  private remember = false;
  private enabled: boolean;
  private volume: number;
  private slide?: { id: number; x: number; y: number; value: number; dragging?: boolean; cancelled?: boolean };

  constructor(
    private readonly button: HTMLButtonElement, stored: SoundSettings,
    private readonly save: (change: SoundSettings) => void,
    private readonly attach: (mix?: Mix) => void,
    private readonly active: () => boolean,
  ) {
    const v = stored.volume;
    this.enabled = stored.sound !== false && v !== 0;
    this.volume = v && Number.isInteger(v) && v >= 1 && v <= 100 ? v : 50;
    this.show();
    // The cue can expire between pointerdown and the click. Keep the target under the finger.
    const release = () => this.mute.classList.remove('pressed');
    this.mute.addEventListener('pointerdown', () => this.mute.classList.add('pressed'));
    this.mute.addEventListener('pointercancel', release);
    this.mute.addEventListener('pointerup', () => window.setTimeout(release));
    window.addEventListener('blur', release);
    this.mute.addEventListener('click', () => this.set(false));
    this.listenVolume();
    this.listen(window);
    window.addEventListener('pagehide', e => e.persisted ? this.quiet() : this.close());
    window.addEventListener('pageshow', e => { if (e.persisted) this.update(); });
  }

  /** The first gesture may open the device earlier. Keep decoding out of the first frame. */
  start(): void {
    this.started = true;
    this.update();
  }

  listen(view: Window): void {
    const wake = (e: KeyboardEvent | PointerEvent) => {
      if (!e.isTrusted || !this.enabled || this.context?.state === 'running') return;
      if (e.target === this.slider || view.navigator.userActivation?.hasBeenActive === false) return;
      const control = e.composedPath().includes(this.button) || e.composedPath().includes(this.mute);
      if ('key' in e) {
        if (e.key.toLowerCase() === 'v' || e.ctrlKey || e.altKey || e.metaKey) return;
        if (control && (e.key === 'Enter' || e.key === ' ')) return;
      } else if (control || !e.isPrimary || e.button !== 0) return;
      this.update(false, true);
    };
    view.addEventListener('keydown', wake);
    view.addEventListener('pointerdown', e => { if (e.pointerType === 'mouse') wake(e); });
    view.addEventListener('pointerup', e => { if (e.pointerType !== 'mouse') wake(e); });
    view.document.addEventListener('visibilitychange', () => this.update());
  }

  private listenVolume(): void {
    // A native range fires input on contact, before the browser decides to scroll.
    // Preview a sideways drag and commit a tap or drag only on release.
    const input = this.slider;
    input.addEventListener('pointerdown', e => {
      if (!e.isPrimary) return this.cancelSlide();
      this.slide = e.pointerType === 'mouse' ? undefined :
        { id: e.pointerId, x: e.clientX, y: e.clientY, value: input.valueAsNumber };
    });
    input.addEventListener('pointermove', e => {
      const touch = this.slide;
      if (!touch || touch.id !== e.pointerId || touch.dragging) return;
      const x = Math.abs(e.clientX - touch.x), y = Math.abs(e.clientY - touch.y);
      if (y > 8 && y > x) this.cancelSlide();
      else if (x > 8 && x > y) touch.dragging = true;
    });
    input.addEventListener('input', () => {
      const touch = this.slide;
      if (!touch) return this.adjust(input.valueAsNumber);
      touch.value = input.valueAsNumber;
      if (touch.dragging && !touch.cancelled) this.readout(touch.value);
      else this.show();
    });
    const finish = (e: PointerEvent) => {
      const touch = this.slide;
      if (!touch || touch.id !== e.pointerId) return;
      this.slide = undefined;
      if (e.type !== 'pointerup' || touch.cancelled) return this.show();
      // Dragging back to the original level may fire no input after show() restored it.
      this.adjust(touch.dragging ? input.valueAsNumber : touch.value);
    };
    window.addEventListener('pointerup', finish, true);
    window.addEventListener('pointercancel', finish, true);
    input.addEventListener('lostpointercapture', finish);
    for (const event of ['blur', 'resize']) window.addEventListener(event, () => this.cancelSlide());
  }

  private cancelSlide(): void {
    if (!this.slide) return;
    this.slide.cancelled = true;
    this.show();
  }

  private adjust(volume: number): void {
    if (volume) this.volume = volume;
    this.set(!!volume);
  }

  toggle(): void {
    this.set(!this.enabled);
  }

  private readout(v: number): void {
    this.slider.valueAsNumber = v;
    this.value.textContent = v ? v + '%' : 'Off';
    this.slider.setAttribute('aria-valuetext', this.value.textContent);
  }

  private show(): void {
    this.button.setAttribute('aria-pressed', String(this.enabled));
    this.button.querySelector('.tip')!.textContent = this.enabled ? 'Mute sound' : 'Turn sound on';
    this.readout(this.enabled ? this.volume : 0);
  }

  private waiting(on: boolean): void {
    if (!on && !this.mute.hidden) this.announce();
    this.mute.hidden = !on;
    this.button.toggleAttribute('data-waiting', on);
    if (on) this.button.setAttribute('aria-description', 'Waiting for a tap or key press');
    else this.button.removeAttribute('aria-description');
  }

  private announce(message = ''): void {
    clearTimeout(this.notice);
    this.notice = undefined;
    if (!message && !this.said.textContent) return;
    this.said.textContent = message;
    if (!message) return this.said.hidePopover?.();
    this.said.showPopover?.();
    this.notice = window.setTimeout(() => this.announce(), 3500);
  }

  private set(on: boolean): void {
    this.cancelSlide();
    this.announce();
    this.enabled = on;
    this.show();
    // A failed attempt must not turn a saved mute into sound on the next visit.
    this.remember = on;
    if (!on) this.save({ sound: false, volume: this.volume });
    this.update(false, true);
  }

  private failed(context?: AudioContext): void {
    if (context !== this.context) return;
    const requested = this.enabled;
    this.close();
    if (!requested) return;
    // A temporary device or decoding failure is not a request to mute future visits.
    this.announce('Sound unavailable');
  }

  private detach(): void {
    this.mix?.stop();
    this.mix = undefined;
    this.attach();
  }

  private quiet(): void {
    this.cancelSlide();
    this.waiting(false);
    this.detach();
    const context = this.context;
    if (!context) return;
    clearTimeout(this.suspend);
    this.suspend = window.setTimeout(() => { void context.suspend().catch(() => {}); }, 75);
  }

  private open(gesture: boolean): AudioContext | undefined {
    try {
      const context = this.context = new AudioContext();
      // An interrupted device can freeze its clock while the pile keeps changing.
      context.onstatechange = () => {
        if (context !== this.context) return;
        if (context.state === 'running') this.update();
        else if (context.state === 'closed') this.failed(context);
        else {
          this.detach();
          this.waiting(this.enabled && this.active());
        }
      };
      return context;
    } catch (e) {
      if (!gesture && e instanceof DOMException && e.name === 'NotAllowedError') this.waiting(true);
      else this.failed(this.context);
    }
  }

  private async resume(context: AudioContext): Promise<void> {
    // The browser can leave resume pending instead of reporting a refusal.
    const retry = 'Tap or press a key for sound';
    this.notice ??= window.setTimeout(() => this.announce(retry), 1000);
    try {
      await context.resume();
    } catch (e) {
      if (context !== this.context || !this.enabled || !this.active() || context.state === 'running') return;
      if (context.state === 'closed' || (!this.recording && e instanceof DOMException && e.name === 'NotAllowedError')) this.failed(context);
      else this.announce(retry);
    }
  }

  private async load(context: AudioContext): Promise<void> {
    this.decoding = true;
    try {
      const buffer = await decode(context);
      if (context !== this.context) return;
      this.decoding = false;
      this.recording = buffer;
      this.update();
    } catch {
      this.failed(context);
    }
  }

  update(restart = false, gesture = false): void {
    if (!this.enabled || !this.active()) return this.quiet();
    if (!this.started && !gesture) return;
    clearTimeout(this.suspend);
    const context = this.context ?? this.open(gesture);
    if (!context) return;
    if (context.state !== 'running') {
      this.waiting(true);
      // Do not queue an autoplay request that a first press of Mute could unlock.
      if (gesture || this.recording || this.decoding) void this.resume(context);
      return;
    }
    this.waiting(false);
    if (!this.started) return;
    if (!this.recording) {
      if (!this.decoding) void this.load(context);
      return;
    }
    if (restart) this.mix?.stop();
    if (this.mix && !restart) this.mix.volume(this.volume);
    else this.attach(this.mix = new Mix(context, this.recording, this.volume));
    if (this.remember) {
      this.save({ sound: true, volume: this.volume });
      this.remember = false;
    }
  }

  close(): void {
    this.quiet();
    clearTimeout(this.suspend);
    void this.context?.close().catch(() => {});
    this.context = this.recording = undefined;
    this.enabled = this.remember = this.decoding = false;
    this.show();
  }
}
