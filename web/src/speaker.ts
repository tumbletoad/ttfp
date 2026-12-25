import { decode, Mix } from './sound';

export interface SoundSettings { sound?: boolean; volume?: number }

/** Keep one audio device through relights and moves to and from the small window. */
export class Speaker {
  private readonly slider = document.querySelector<HTMLInputElement>('#volume input')!;
  private readonly value = document.querySelector<HTMLElement>('#volume span')!;
  private readonly said = document.querySelector<HTMLElement>('#sound-said')!;
  private context?: AudioContext;
  private recording?: AudioBuffer;
  private mix?: Mix;
  private suspend?: number;
  private enabled = false;
  private waiting: boolean;
  private volume: number;

  constructor(
    private readonly button: HTMLButtonElement, stored: SoundSettings,
    private readonly save: (change: SoundSettings) => void,
    private readonly attach: (mix?: Mix) => void,
    private readonly active: () => boolean,
  ) {
    this.waiting = stored.sound === true;
    const v = stored.volume;
    this.volume = v && Number.isInteger(v) && v >= 1 && v <= 100 ? v : 65;
    this.show();
    this.slider.addEventListener('input', () => {
      const v = this.slider.valueAsNumber;
      if (v) this.volume = v;
      this.set(!!v);
    });
    this.listen(window);
    window.addEventListener('pagehide', e => e.persisted ? this.quiet() : this.close());
    window.addEventListener('pageshow', () => this.update());
  }

  listen(view: Window): void {
    // A saved choice cannot grant permission. Start inside the first real gesture, even on touch.
    const wake = (e: KeyboardEvent | PointerEvent) => {
      if (!e.isTrusted || (!this.waiting && !this.enabled) || this.context?.state === 'running') return;
      if (e.target === this.slider) return;
      if ('key' in e) {
        if (e.key.toLowerCase() === 'v' || e.ctrlKey || e.altKey || e.metaKey) return;
        if (e.target === this.button && (e.key === 'Enter' || e.key === ' ')) return;
      } else if (e.composedPath().includes(this.button)) return;
      if (this.waiting) this.set(true);
      else if (this.active()) this.update();
    };
    view.addEventListener('keydown', wake);
    view.addEventListener('pointerdown', e => { if (e.pointerType === 'mouse') wake(e); });
    view.addEventListener('pointerup', e => { if (e.pointerType !== 'mouse') wake(e); });
    view.document.addEventListener('visibilitychange', () => this.update());
  }

  toggle(): void {
    this.set(!this.enabled);
  }

  private show(failed = false): void {
    const label = failed ? 'Sound unavailable' : this.enabled ? 'Mute sound' : 'Turn sound on';
    this.button.setAttribute('aria-pressed', String(this.enabled));
    this.button.querySelector('.tip')!.textContent = label;
    this.slider.value = String(this.enabled ? this.volume : 0);
    this.value.textContent = this.enabled ? this.volume + '%' : 'Off';
    this.slider.setAttribute('aria-valuetext', this.value.textContent);
    this.said.textContent = failed ? label : '';
  }

  private set(on: boolean): void {
    this.waiting = false;
    this.enabled = on;
    this.show();
    this.save({ sound: on, volume: this.volume });
    if (on && !this.context) {
      try {
        const context = this.context = new AudioContext();
        // An interrupted device can freeze its clock while the pile keeps changing.
        // Start fresh when it runs again instead of queuing impacts on a stopped clock.
        context.onstatechange = () => {
          if (context !== this.context) return;
          if (context.state === 'running') this.update();
          else this.detach();
        };
        void decode(context).then(buffer => {
          if (context !== this.context) return;
          this.recording = buffer;
          this.update();
        }).catch(() => this.failed(context));
      } catch {
        this.failed(this.context);
        return;
      }
    }
    this.update();
  }

  private failed(context?: AudioContext): void {
    if (context !== this.context) return;
    this.close();
    this.show(true);
  }

  private detach(): void {
    this.mix?.stop();
    this.mix = undefined;
    this.attach();
  }

  private quiet(): void {
    this.detach();
    const context = this.context;
    if (!context) return;
    clearTimeout(this.suspend);
    this.suspend = window.setTimeout(() => { void context.suspend().catch(() => {}); }, 75);
  }

  update(restart = false): void {
    const context = this.context;
    if (!this.enabled || !this.active() || !context) return this.quiet();
    clearTimeout(this.suspend);
    if (context.state !== 'running') {
      // A call can temporarily hold the device. Retry on the next gesture or return to the page.
      void context.resume().catch(() => {
        if (context.state === 'closed') this.failed(context);
      });
      return;
    }
    if (!this.recording) return;
    if (restart) this.mix?.stop();
    if (this.mix && !restart) this.mix.volume(this.volume);
    else this.attach(this.mix = new Mix(context, this.recording, this.volume));
  }

  close(): void {
    this.quiet();
    clearTimeout(this.suspend);
    void this.context?.close().catch(() => {});
    this.context = this.recording = undefined;
    this.enabled = this.waiting = false;
  }
}
