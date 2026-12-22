import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Clip } from '../src/clip';

/** A canvas whose picture is one number, the moment it shows. Of two pictures laid together the later one is the brighter. */
class Canvas {
  shows = 0;
  constructor(public width = 300, public height = 150) {}
  getContext() {
    const canvas = this;
    return {
      globalCompositeOperation: 'source-over',
      fillStyle: '',
      drawImage(from: Canvas) {
        canvas.shows = this.globalCompositeOperation === 'lighten' ? Math.max(canvas.shows, from.shows) : from.shows;
      },
      fillRect() {
        assert.equal(this.globalCompositeOperation, 'multiply');
        canvas.shows *= parseFloat(this.fillStyle.slice(4)) / 255;
      },
    };
  }
}
class Frame {
  readonly shows: number;
  readonly timestamp: number;
  open = true;
  constructor(from: Canvas, { timestamp }: { timestamp: number }) {
    this.shows = from.shows;
    this.timestamp = timestamp;
    frames.push(this);
  }
  close() { this.open = false; }
}
let frames: Frame[] = [], encoder: Encoder;
class Encoder {
  state = 'configured';
  encodeQueueSize = 0;
  size: number[] = [];
  /** Holds back the end of the clip, or fails it. */
  finish: Promise<void> = Promise.resolve();
  constructor(private readonly to: { output: (chunk: object, about: object) => void }) {
    encoder = this;
  }
  configure({ width, height }: { width: number; height: number }) { this.size = [width, height]; }
  encode({ timestamp }: Frame, { keyFrame }: { keyFrame: boolean }) {
    assert.equal(this.state, 'configured');
    this.to.output({ timestamp, type: keyFrame ? 'key' : 'delta', byteLength: 4, copyTo: (to: Uint8Array) => to.set([0, 0, 0, frames.length & 255]) },
      { decoderConfig: { description: new Uint8Array([1, 100, 0, 40]) } });
  }
  flush() { return this.finish; }
  close() {
    assert.equal(this.state, 'configured');
    this.state = 'closed';
  }
}
Object.assign(globalThis, { OffscreenCanvas: Canvas, VideoFrame: Frame, VideoEncoder: Encoder, document: { createElement: () => new Canvas() } });

/** Films a fire on a display of `hz`, from the moment 5000 ms. `each` can change the canvas or skip time. */
async function shoot(hz: number, screen = new Canvas(1440, 900), each = (now: number) => now) {
  frames = [];
  const results: (Blob | undefined)[] = [], clip = new Clip(screen as unknown as HTMLCanvasElement, film => results.push(film));
  for (let k = 0; !results.length && k < 13 * hz; k++) {
    const now = each(5000 + k * 1000 / hz);
    screen.shows = now;
    clip.add(now);
    await null;
  }
  await new Promise(setImmediate);
  assert.ok(frames.every(f => !f.open));
  return results;
}

test('a clip lasts ten seconds and its last frame leads into its first, on any display', async () => {
  for (const hz of [24, 30, 60, 75, 144]) {
    const [film] = await shoot(hz), step = Math.max(1000 / 30, 1000 / hz) + 1000 / hz;
    assert.equal(film?.type, 'video/mp4');
    assert.ok(frames.length * Math.min(30, hz) <= 301 * 30 && frames.length >= 235, `${frames.length} frames at ${hz} Hz`);
    const first = frames[0], last = frames.at(-1)!;
    assert.equal(first.timestamp, 0);
    assert.ok(Math.abs(first.shows - 5500) <= step, `starts at ${first.shows}`);
    assert.ok(first.shows - last.shows > 0 && first.shows - last.shows <= 2 * step, `${first.shows - last.shows} ms from the end to the start at ${hz} Hz`);
    // The last frame stays on for as long as the fire took to get from it to the first.
    assert.ok(Math.abs((10_000 - last.timestamp / 1000) - (first.shows - last.shows)) < 1e-2 + step / 2);
    // Before the melt every frame is the live fire, at its own moment and without a gap.
    frames.slice(0, Math.floor(frames.length * 0.9)).forEach((f, i) => {
      assert.ok(Math.abs(f.timestamp / 1000 - (f.shows - first.shows)) < 1e-2);
      assert.ok(!i || (f.shows > frames[i - 1].shows && f.shows - frames[i - 1].shows <= step), `${frames[i - 1]?.shows} to ${f.shows} at ${hz} Hz`);
    });
  }
});

test('a large or odd window gives a video of even sides within 1920 by 1080', async () => {
  for (const [w, h, want] of [[3840, 2160, [1920, 1080]], [1171, 2533, [888, 1920]], [801, 511, [802, 512]]] as const) {
    await shoot(30, new Canvas(w, h));
    assert.deepEqual(encoder.size, want);
  }
});

test('a pause, a new shape or a failing encoder ends the clip without a video', async () => {
  assert.deepEqual(await shoot(60, undefined, now => now > 9000 ? now + 4000 : now), [undefined]);
  assert.equal(encoder.state, 'closed');
  const screen = new Canvas(1440, 900);
  assert.deepEqual(await shoot(60, screen, now => { if (now > 9000) screen.width = 800; return now; }), [undefined]);
  assert.deepEqual(await shoot(60, undefined, now => { if (now > 9000) encoder.state = 'closed'; return now; }), [undefined]);
  assert.deepEqual(await shoot(60, undefined, now => { if (now === 5000) encoder.finish = Promise.reject(new Error()); return now; }), [undefined]);
  // Automatic quality changes the size and keeps the shape.
  const steady = new Canvas(1440, 900);
  assert.ok((await shoot(60, steady, now => { if (now > 9000) { steady.width = 1224; steady.height = 765; } return now; }))[0]);
});

test('even the shortest pause ends the clip once the fire goes on, and the next clip is whole', async () => {
  frames = [];
  const screen = new Canvas(1440, 900), results: (Blob | undefined)[] = [];
  const film = () => new Clip(screen as unknown as HTMLCanvasElement, video => results.push(video));
  const run = async (clip: Clip, from: number, to: number) => {
    for (let now = from; now < to; now += 1000 / 60) {
      screen.shows = now;
      clip.add(now);
    }
    await new Promise(setImmediate);
  };
  const clip = film();
  await run(clip, 5000, 7000);
  clip.interrupt();
  assert.deepEqual(results, []);
  await run(clip, 7100, 7200);
  assert.deepEqual(results, [undefined]);
  frames = [];
  const next = film();
  // Nothing is filmed yet, so there is nothing to spoil.
  next.interrupt();
  await run(next, 7200, 18_000);
  assert.equal(results.length, 2);
  assert.ok(results[1] && frames.slice(1).every((f, i) => f.timestamp - frames[i].timestamp < 51_000));
});

test('an encoder that falls behind skips frames, and the rest keep their moments', async () => {
  const [film] = await shoot(60, undefined, now => { encoder.encodeQueueSize = now > 7000 && now < 7200 ? 9 : 0; return now; });
  assert.ok(film);
  const steps = frames.slice(1).map((f, i) => f.timestamp - frames[i].timestamp);
  assert.equal(steps.filter(s => s > 50_000).length, 1);
  assert.ok(frames.slice(0, 250).every(f => Math.abs(f.timestamp / 1000 - (f.shows - frames[0].shows)) < 1e-2));
});

test('the fire burns on while the encoder finishes, and a pause then no longer costs the clip', async () => {
  let finish = () => {};
  const results = await shoot(60, undefined, now => {
    if (now === 5000) encoder.finish = new Promise(done => { finish = done; });
    return now > 17000 ? now + 4000 : now;
  });
  assert.deepEqual(results, []);
  finish();
  await new Promise(setImmediate);
  assert.equal(results.length, 1);
  assert.ok(results[0]);
});
