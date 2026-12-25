import { BURSTS } from './grid';

/** Read at most once per four steps. A late observation can miss a sound, never delay a frame. */
export class Bursts {
  private steps = 0;
  private buffer?: GPUBuffer;
  private when = 0;

  constructor(private readonly heard: (x: number, group: number, pop: number) => void) {}

  listen(sparks: number): number {
    if (sparks <= 0) {
      this.steps = this.when = 0;
      return 0;
    }
    return this.steps++ ? 1 : 2;
  }

  copy(device: GPUDevice, encoder: GPUCommandEncoder, sparks: GPUBuffer): this | undefined {
    if (this.steps < 4) return;
    // Drop a whole interval when the previous copy is late. Old sparks shouldn't sound on recovery.
    this.steps = 0;
    const buffer = this.buffer ??= device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    if (buffer.mapState !== 'unmapped') return;
    encoder.copyBufferToBuffer(sparks, 4 * BURSTS, buffer, 0, 16);
    this.when = performance.now();
    return this;
  }

  submitted(): void {
    const buffer = this.buffer!;
    void buffer.mapAsync(GPUMapMode.READ).then(() => {
      if (buffer !== this.buffer) return;
      const [group, gx, pop, px] = new Float32Array(buffer.getMappedRange());
      buffer.unmap();
      if (this.when && (group || pop) && performance.now() - this.when < 150) this.heard(pop ? px : gx, group, pop);
    }, () => { /* The pile or device went away. */ });
  }

  stop(): void {
    this.buffer?.destroy();
    this.buffer = undefined;
  }
}
