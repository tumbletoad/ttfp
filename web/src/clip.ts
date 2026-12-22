// A short video of the fire that plays round and round without a jump.

import { mp4, type Shot } from './mp4';

/** A clip's length, and the time over which its end melts into the moment before its start, milliseconds. */
const LENGTH = 10_000;
const MELT = 500;
/** Thirty frames a second keep the flames smooth and the file small enough to send. */
const EVERY = 1000 / 30;
/** Frames from one that stands by itself to the next. A player seeks from there. */
const WHOLE = 60;
/** A longer gap between two frames would show as a jump. */
const GAP = 1000;
/** Frames that may wait for a slow encoder. It then misses one, and the frame before it stays a little longer. */
const QUEUE = 8;
/** Phones and televisions play H.264 at this level, which holds 1080p at thirty frames a second. */
const settings = (width: number, height: number): VideoEncoderConfig =>
  ({ codec: 'avc1.640028', width, height, bitrate: 8e6, framerate: 30 });

export class Clip {
  private readonly film = document.createElement('canvas');
  private readonly pen = this.film.getContext('2d', { alpha: false })!;
  private readonly encoder: VideoEncoder;
  private readonly shots: Shot[] = [];
  private decoder?: VideoDecoderConfig;
  /** The half second before the clip starts. */
  private readonly lead: { at: number; picture: OffscreenCanvas }[] = [];
  private start = 0;
  private first?: number;
  private due = 0;
  private count = 0;
  private last = 0;
  /** The last frame is in, and the encoder may take a moment to finish. */
  private full = false;

  static async possible(): Promise<boolean> {
    return 'VideoEncoder' in globalThis && !!(await VideoEncoder.isConfigSupported(settings(1920, 1080)).catch(() => undefined))?.supported;
  }

  /** `done` gets the video, or nothing if the fire was out of sight or changed shape. */
  constructor(private readonly fire: HTMLCanvasElement, private readonly done: (film?: Blob) => void) {
    const { width, height } = fire;
    const scale = Math.min(1, 1920 / Math.max(width, height), 1080 / Math.min(width, height));
    // H.264 stores color for every other pixel, so both sides must be even.
    this.film.width = 2 * Math.round(width * scale / 2);
    this.film.height = 2 * Math.round(height * scale / 2);
    this.encoder = new VideoEncoder({
      output: (chunk, about) => {
        this.decoder ??= about?.decoderConfig;
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        this.shots.push({ at: chunk.timestamp, key: chunk.type === 'key', data });
      },
      // It closes itself then. The next frame or the end of the clip notices.
      error: () => {},
    });
    this.encoder.configure(settings(this.film.width, this.film.height));
  }

  /** Takes the frame just drawn. Call it in the same turn, before the browser presents the canvas. */
  add(now: number): void {
    if (this.full) return;
    if (!this.start) this.start = this.due = this.last = now;
    const { width, height } = this.film;
    if (this.encoder.state === 'closed' || now - this.last > GAP ||
      Math.abs(this.fire.width / this.fire.height / (width / height) - 1) > 0.02) return this.drop();
    this.last = now;
    // Frames come a little early or late.
    if (now < this.due - 4) return;
    this.due = Math.max(this.due + EVERY, now + EVERY / 2);
    const at = now - this.start;
    if (at >= LENGTH + MELT - 4) return this.finish();
    this.pen.drawImage(this.fire, 0, 0, width, height);
    if (at < MELT - 4) {
      const picture = new OffscreenCanvas(width, height);
      picture.getContext('2d', { alpha: false })!.drawImage(this.film, 0, 0);
      this.lead.push({ at, picture });
      return;
    }
    const over = at + EVERY - LENGTH;
    if (over > 0) {
      const near = this.lead.reduce((a, b) => Math.abs(b.at - at + LENGTH) < Math.abs(a.at - at + LENGTH) ? b : a);
      // The last frame is the lead alone, whatever the frame rate.
      this.melt(near.picture, Math.min(1, over / (MELT - EVERY)));
    }
    if (this.encoder.encodeQueueSize > QUEUE) return;
    this.first ??= at;
    const frame = new VideoFrame(this.film, { timestamp: Math.round(1000 * (at - this.first)) });
    this.encoder.encode(frame, { keyFrame: this.count++ % WHOLE === 0 });
    frame.close();
  }

  /** Fades from the fire at 0 to `lead` at 1. A plain mix turns a fading yellow flame olive, where a real one goes red. */
  private melt(lead: OffscreenCanvas, t: number): void {
    const { pen, film: { width, height } } = this, rest = Math.min(t, 1 - t);
    const [dim, bright] = t < 0.5 ? [lead, this.fire] : [this.fire, lead];
    pen.drawImage(dim, 0, 0, width, height);
    this.cool(2 * rest);
    pen.globalCompositeOperation = 'lighten';
    pen.drawImage(bright, 0, 0, width, height);
    // Halfway there are twice as many flames.
    this.cool(1 - 0.16 * rest);
    pen.globalCompositeOperation = 'source-over';
  }

  /** Dims the picture to this share the way a flame dims, blue first and red last. */
  private cool(to: number): void {
    const { pen, film } = this;
    pen.globalCompositeOperation = 'multiply';
    pen.fillStyle = `rgb(${255 * to}, ${255 * to ** 2}, ${255 * to ** 3})`;
    pen.fillRect(0, 0, film.width, film.height);
  }

  /** The fire stood still or was out of sight, however briefly. The next frame ends the clip. */
  interrupt(): void {
    this.last = -Infinity;
  }

  private finish(): void {
    this.full = true;
    const { width, height } = this.film;
    this.encoder.flush().then(() => {
      const film = mp4(this.shots, 1000 * LENGTH, width, height, this.decoder!);
      this.encoder.close();
      this.done(film);
    }).catch(() => this.drop());
  }

  private drop(): void {
    this.full = true;
    if (this.encoder.state !== 'closed') this.encoder.close();
    this.done();
  }
}
