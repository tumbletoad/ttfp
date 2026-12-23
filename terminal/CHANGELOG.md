# TTFireplace for Terminal changelog

## Unreleased

- Run the CPU fireplace with `ttfp`. The fire uses sextants where available and half blocks elsewhere.
- The wood burns down. Over half an hour a log chars, thins, snaps with sparks and a flare, and sinks into the embers. Then a new one is laid. A hotter fire burns its wood faster.
- The embers light the logs from below, so you can make out the wood.
- Neighboring cells of similar color now share one, within a few color steps. So a frame takes fewer bytes, particularly in larger windows.
- On Windows, `ttfp` works on the next frame while the terminal takes the one before. A wide window that could not keep up 60 frames a second comes closer to it.
- Drawing the fire takes about half the processor time it did, for the same picture.
- Build from `terminal/` with stable Rust. The command and saved settings stay the same.
- Benchmark reports identify the terminal version and source commit even when the same commit also has a Web tag.
