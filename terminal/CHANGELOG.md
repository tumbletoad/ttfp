# TTFireplace for Terminal changelog

## Unreleased

- Run the CPU fireplace with `ttfp`. The fire uses sextants where available and half blocks elsewhere.
- The fire rests on more wood. Charred logs lean behind the flames and in front of them, over a deeper bed of embers where low flames come and go.
- The wood burns down. Over about 45 minutes a log chars, thins, snaps with sparks and a flare, and sinks into the embers. Then a new one is laid. A hotter fire burns its wood faster.
- Broad flames part into tongues. They lean together, merge and part again, where a wide flame used to stand as one smooth curtain.
- The embers light the logs from below, so you can make out the wood.
- Logs crack along their grain, then across it as they burn down, with embers glowing in the cracks. In wide windows the wood no longer looks like scales.
- The wood lies like a natural pile. No two logs share an outline: they bend, lie turned, burn back at the ends and tear where they snap.
- Neighboring cells of similar color now share one, within a few color steps. So a frame takes fewer bytes, particularly in larger windows.
- On Windows, `ttfp` works on the next frame while the terminal takes the one before. A wide window that could not keep up 60 frames a second comes closer to it.
- In Windows tests with sextants, the app and console used 16% less CPU time per frame at 120 × 40 and 26% less at 430 × 90. The picture stayed the same.
- Drawing is spread more evenly while the wood burns down. Only wood that moves is drawn at once. The rest follows a few columns at a time, instead of all in one frame.
- Drawing the hearth at a new window size takes less work, and so does drawing a log as it falls. The picture stays the same.
- Fitting the wood into the air flow takes less work. That happens when a log lands or breaks, at a new window size and when you change how wide the fire is. The fire stays the same.
- Gas no longer rises from the empty air above some cut log ends, and the embers under them no longer show a hard edge.
- Build from `terminal/` with stable Rust. The command and saved settings stay the same.
- Benchmark reports identify the terminal version and source commit even when the same commit also has a Web tag.
