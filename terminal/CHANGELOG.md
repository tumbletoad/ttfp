# TTFireplace for Terminal changelog

## Unreleased

- Run the CPU fireplace with `ttfp`. The fire uses sextants where available and half blocks elsewhere.
- The wood burns down. Over half an hour a log chars, thins, snaps with sparks and a flare, and sinks into the embers. Then a new one is laid. A hotter fire burns its wood faster.
- The embers light the logs from below, so you can make out the wood.
- The fire looks the same but takes up to two fifths fewer bytes a frame, the most in large windows. So the terminal has less work to draw it.
- Build from `terminal/` with stable Rust. The command and saved settings stay the same.
- Benchmark reports identify the terminal version and source commit even when the same commit also has a Web tag.
