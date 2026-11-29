# Performance

Research for step 3b. It records where the time of a frame goes and what was done about it. Each section is measured on the commit it names.

**[measured]** means run on the release build as stated. **[derived]** is arithmetic on measured numbers.

## Solver

Measured against `d08648b` in late November 2026, on a Ryzen 9 7950X.

### Summary

1. **Transport is most of the step.** The semi-Lagrangian advection took 65 % of the front view's step and half of each side view's. The pressure solve took 14 % of the front view and 29 % of a side view, most of that on the side view's coarsest grid. The side views together took 19 % of the step at 320x100 cells and 40 % at 120x40, where the front view is small. [measured]
2. **The step is 41–43 % faster and the frames are the same, bit for bit.** Each pass does the same arithmetic in the same order, laid out so the processor can overlap it and the compiler can vectorize it. [measured]
3. **The side views cannot be slimmed without changing the puffing.** A coarser grid loses the rhythm at low gas. Half as many slices make the whole picture pulse. One pressure cycle instead of two shifts the rhythm of a slice upward and saves 5 % of the step. All three were measured and dropped. [measured]
4. **What is left is mostly the bilinear lookups of transport,** and memory does not bound them. Going further means changing the fire's numbers: a cheaper trace, fewer multigrid cycles, or approximate division. [measured]

### How it was measured

A scratch build put timers around each pass of `Sim::step`, the multigrid levels and the side views, and stepped the bench's fire, seed 1 at the default settings, for 150 to 300 frames after its opening. The timers are not in the repository. The before and after numbers below come from `ttfp --bench <profile> --headless`, in pairs of runs that alternate which build goes first.

Bit identity: `examples/dump.rs` wrote six frames and its measurements from each build in eleven settings, and every file matched: 160x90 at intensities 0, 0.6 and 1, spread 0.5 with draft 1 and chimney 0, compact beds at 96x64, 320x200, 40x24, a bed that widens and one that narrows during the run, and seed 7 at mixed settings.

### Where the step went at `d08648b`

Milliseconds per frame, two solver steps of 1/60 s, at the default settings. The bench's standard profile is 320x100 cells, a grid of 320x160 and 7 side views. Its quick profile is 120x40 cells, a grid of 160x80 and 5 side views. [measured]

| Pass | Front, 320x100 | Sides, 320x100 | Front, 120x40 | Sides, 120x40 |
|---|---|---|---|---|
| Transport | 5.64 | 1.14 | 1.44 | 0.83 |
| Pressure | 1.23 | 0.63 | 0.33 | 0.43 |
| of which the coarsest grid | 0.03 | 0.37 | 0.03 | 0.25 |
| Diffusion | 0.72 | 0.15 | 0.17 | 0.10 |
| Combustion | 0.56 | 0.12 | 0.14 | 0.08 |
| Everything else | 0.48 | 0.15 | 0.12 | 0.08 |
| Whole step, with the wood's gas and the eddies | 11.2 | | 3.82 | |

### What changed

- **Transport traces a row in stages.** The trace back along the flow takes half a step, looks up the velocity there, and takes the whole step. Each point waited on its own first lookup. Now each stage runs over the whole row before the next, so the lookups of many points are in flight at once: −24 % on transport. [measured]
- **The lookups cast to `i32` without the saturating checks.** A float-to-integer cast in Rust clamps and maps NaN to 0, a compare and two conditional moves per cast on x86-64, and a cast to or from `usize` adds a branch. Casting to `i32` took 15 % off transport. The fast path has already checked that the point lies inside the grid, so it casts unchecked, which took another 20 %. This is the only `unsafe` in the change, one line with its reason. Rounding through 2²³ instead was slower. [measured]
- **The loops read local slices.** A store into a field could alias the vector headers in the solver, so the loops reloaded them after every store: −8 % on transport. [measured]
- **Diffusion runs the inner cells of each row without a test per cell,** and the cells along the edges on their own. It vectorizes: 0.72 to 0.14 ms at 320x100. [measured]
- **The multigrid smoother and residual run as one loop over the padded rows.** The ghost cells between the rows have no faces and no right-hand side, so they stay 0. On the side views' 10x9 coarsest grid, which takes 100 sweeps, the work per row had cost more than the cells: 0.25 to 0.08 ms at 120x40. Restriction, prolongation and the divergence run on rows. [measured]

Packing the four cell fields side by side for one gather, computing a row's taps in a separate vectorized loop, and unchecked loads in the taps all made no difference or made it slower, and were dropped. The cost of transport per cell is the same on the 160x80 grid, which fits the processor's L2 cache, as on the 320x160 grid, which does not, so outgrowing L2 brings no slowdown that shows. Combustion already vectorizes: it costs the same with link-time optimization off, where the compiler's output shows packed divisions. Its ten divisions per cell are the likely limit, which is not measured. No field holds subnormal numbers. [measured]

### Before and after

`ttfp --bench <profile> --headless`, interleaved pairs, median and range. [measured]

| Profile | Pairs | Step, ms, at 30 fps | CPU at 30 fps | Step, ms, uncapped | Frames per second, uncapped | Bytes per frame |
|---|---|---|---|---|---|---|
| quick, 120x40 | 7 | 3.84 (3.63–3.96) → 2.25 (2.08–2.34) | 13.7 % → 8.8 % | 3.62 → 2.05 | 235 → 373 | 103 090, unchanged |
| standard, 320x100 | 5 | 11.18 (10.76–11.31) → 6.59 (6.40–8.42) | 43.9 % → 29.5 % | 11.04 → 6.35 | 70 → 103 | 605 365, unchanged |

The render and encode times did not change. Two runs of the new build, 8.42 ms at the cap and 9.08 ms uncapped, came while the machine was busy, and their render times rose alike. The release binary is 1.5 KB smaller, at 601 600 bytes.

Frames of spreads 0, 0.5 and 1 at intensities 0, 0.5 and 1, six in a row each, are the same files from both builds. They are in `local/frames/perf/` on the machine that ran them, not in the repository.

At 120x40 and 30 frames a second ttfp still takes 8.8 % of a core against the budget of 5 %. The solver is 78 % of that. [derived]

### The side views

Each slice is a 40x36 grid of 1.25 cm cells across a stretch of bed 0.25 m long. Three ways to make them cheaper were tried. The picture takes only 0.2 of their swing, so any of them might have kept the look. [measured]

One slice burning a steady gas for 60 s. The swing is the root mean square of the air it draws in, above its mean, one depth above the bed, per second. The peak and the centroid are of the swing's spectrum from 0.25 to 8 Hz. The default fire gives a stretch about 0.015 m³/s.

| Slice | Cost of a step | Gas 0.008: swing, peak, centroid | Gas 0.015 | Gas 0.025 | Gas 0.04 |
|---|---|---|---|---|---|
| As it is: 40x36, two cycles | 0.138 ms | 0.61, 5.2 Hz, 3.5 Hz | 0.57, 5.7, 4.0 | 1.44, 3.3, 3.4 | 2.09, 3.6, 3.6 |
| One pressure cycle | 0.122 ms | 0.60, 5.2, 4.8 | 0.58, 5.7, 5.2 | 1.38, 3.3, 3.6 | 2.11, 3.6, 3.6 |
| 32x28 cells of 1/64 m | 0.091 ms | 0.51, 0.6, 1.5 | 0.55, 2.4, 2.4 | 0.62, 3.2, 3.4 | 2.48, 3.6, 3.8 |

The picture, 160x90 at the default settings, eight seeds, 30 s each after 10 s. Means, with the standard deviation over seeds.

| Side views | Flame top | Puffing per tongue, median | Within 2–5 Hz | Picture swing in a third of a second | Fuel burnt per metre |
|---|---|---|---|---|---|
| As they are | 0.304 m | 3.48 Hz (0.27) | 68 % | 5.0 % (0.7) | 47.0 l/s |
| One pressure cycle | 0.302 m | 3.33 Hz (0.51) | 65 % | 5.1 % (0.8) | 47.2 l/s |
| 32x28 cells of 1/64 m | 0.305 m | 2.76 Hz (0.87) | 59 % | 4.6 % (0.7) | 47.3 l/s |
| Stretches of 0.5 m, half the slices | 0.304 m | 3.04 Hz (0.82) | 64 % | 5.7 % (0.9) | 46.9 l/s |

- **A coarser grid** saves a third of each slice. At low gas the slice no longer puffs in a rhythm, and at 0.025 m³/s it swings 0.4 as far. In the picture the puffing slows and scatters. The multigrid also needs sizes that halve several times, which rules out most sizes in between, such as 30x27. This is the note in `side.rs`: a slice too coarse for the vortices to roll up only flickers.
- **Half as many slices** halve their cost. Stretches twice as long puff as one: the whole picture swings 5.7 % against 5.0 %, and the tongues puff slower and more scattered. The share of 0.2 is there to prevent that pulse. Over eight seeds the swing is 1.7 standard errors apart, so the direction is clear and the size is not.
- **One pressure cycle** saves 12 % of each slice. The swing keeps its size and its peak, but at the default gas more of it moves to 5–6 Hz. The picture's numbers do not move beyond their spread over seeds. It would save 5 % of the step at 120x40, so it was not worth a change to the rhythm that a slice shows plainly.

So the side views keep their grid, their count and their cycles, and take the solver's speedup like the front view.

### What is left

At 320x100 after the change, the front view's transport takes 2.8 ms of a 6.2 ms step, its pressure 0.68 and its combustion 0.53, and the side views 1.19 in all. At 120x40 the side views take 0.81 of 2.08 ms. [measured, with the scratch timers]

The next steps that would pay all change the fire's numbers, so they need the same checks by statistics and by eye as a change to the physics:

- A first-order trace for the cell fields, or one shared by the fields and the velocity.
- One pressure cycle in the front view.
- An exact solve on the side views' coarsest grid in place of 100 sweeps, about 0.07 ms at 120x40.
- Multiplication by reciprocals in the combustion.

## Frame pacing

Measured in late November 2026 on a Ryzen 9 7950X under Windows 11. The two builds are `944a678` and `a43b263`, the first version of the change that paces frames by the fire's steps, unless a section names another. Unless a section says otherwise, the window is 120x40 cells in half blocks, with seed 1 and the default fire.

### How it was measured

- A scratch harness ran each build in a pseudo console of its own (ConPTY), with no window, and sent keys and resizes through it. The CPU is ttfp's processor time from the operating system, from 10 s to 20 s after the start, so the opening is not in it.
- The frames per second, write intervals and steps per frame came from scratch builds of both commits. Each logged every frame's write time and the fire's step count. That log is not in the repository.
- ConPTY repaints its own picture at most 60 times a second, so counts taken on its output are not ttfp's frames.

### Before and after

The CPU is the median of four interleaved rounds, with the range. The other columns come from one traced run each. [measured]

| Run | Frames per second | Steps per frame | Write interval, ms, p1–p99 | CPU, % of one core |
|---|---|---|---|---|
| before, `none` | 1248 | none in 95 %, one in 5 % | 0.54–3.93 | 75 (68–77) |
| before, 30 | 30.0 | two | 31.6–35.5 | 16.5 (15.5–16.6) |
| `auto` | 60.0 | one | 15.5–17.8 | 20 (15–20) |
| 60 | 60.0 | one | 15.1–18.4 | 21 (13–21) |
| 30 | 30.0 | two | 32.7–34.3 | 16 (11–17) |
| 20 | 20.0 | three | 47.6–53.1 | 13.5 (11–15) |

- Uncapped, 19 of 20 frames redrew a fire that had not moved.
- The old loop stepped the time since the last frame. At 120x40 and 30 frames per second its writes kept two steps a frame. At 430x90 in octants, a mode since removed, where ConPTY took about 15 frames a second, it took 3 to 7 steps a frame, at 30 and uncapped alike, and up to 15 after a stall.
- `--bench quick --headless` does the same work on both builds. Over five interleaved pairs its CPU at 30 frames per second is 15.0 % (9.1–15.9) before and 13.7 % (9.7–15.0) after, which is no measurable difference. Its bytes per frame match to the byte, so the frames are the same.

### Where auto settles

Measured at `5dee43d`, each a traced run of `auto` of 45 s, or 60 s for the third runs. A span is the rate auto chose from that time on, with the frames per second ttfp sent at it. [measured]

| Window | Run | Rate from the time, at frames per second |
|---|---|---|
| 120x40, half | 1 | 60 throughout, at 60.0 |
| 120x40, sextant | 1 | 60 throughout, at 60.0 |
| 320x100, half | 1 | 30 from 3.1 s, at 29.7 |
| 320x100, half | 2 | 30 from 3.1 s at 27.1; 20 from 10.2 s at 20.0; 30 from 40.0 s at 30.0 |
| 320x100, half | 3 | 30 from 3.1 s at 24.1; 20 from 6.1 s at 19.8 |
| 320x100, sextant | 1 | 30 from 3.1 s, at 28.6 |
| 320x100, sextant | 2 | 30 from 3.2 s at 20.9; 20 from 6.2 s at 19.0 |
| 320x100, sextant | 3 | 30 from 3.2 s at 19.9; 20 from 6.2 s at 19.9 |

- In each case ttfp waits in its writes while ConPTY parses them. The fire grows in its opening, so auto steps down as the frames grow.
- Every run burns the same frames, so the spread between runs at 320x100 is ConPTY's: at 30 it took 19.9 to 29.7 frames a second. Each step down to 20 came after 3 s that averaged below 25 frames a second, though one span at 30 averaged 27.1 over its 7 s. The two runs that stayed at 30 sent 28.6 and 29.7 frames a second there.
- Auto stepped up once, from 20 to 30 after 30 s at 20, and held 30 at 30.0 frames a second to the end of the run.
- At `a43b263`, twenty resizes in 2 s left it at 60.
- Where even 20 frames per second is more than the terminal takes, every frame still steps the fire three times, so the fire runs slower than real time. At `a43b263`, at 430x90 in octants, it ran at 33 % to 95 % of real time over six runs, while the old loop kept real time with uneven steps. This is the one case where the old loop's fire kept time better.

### The thresholds

- **From 60, a tenth of a second lost to late frames.** A frame loses the time from the end of its slot to the end of its write, up to one period. At 60 frames per second in a quiet run, about 1 % of the write intervals pass 17.8 ms, and those lose about a millisecond each. A resize, a fresh fire or a stall of the machine makes one late frame, which loses at most one period, 1.7 % of a second at 60. A tenth of the time is 6 frames' worth at 60: the rate has fallen below 54 frames a second. A count of late frames would step down for frames that each end a hair late, such as 16.68 ms against 16.67, where the rate holds at 59.95.
- **From 30, 3 s that average below 25 frames a second.** On a replay of a run at 320x100 that gave 27.3 frames a second at 30, one second at 30 lost 6.45 % of its time and the next 11.83 %, which stepped down to 20 on one second's evidence. Fixed at 30, the same window gave 26.5 frames a second steadily. Thirty with a frame in ten dropped moves more evenly than 20, so auto leaves 30 only once the loss lasts: more than a sixth of 3 s, all told. [measured in review]
- **3/4 of a frame, at most 1 in 20 over, 3 s in a row.** Headless, a frame's p99 is 1.2 times its median: 3.36 against 2.85 ms in the quick profile. At 3/4 of the period, the frame time can stray that far and still leave room for the write. Three seconds hold off a step up after a passing lull.
- **A step up that fails doubles the wait, up to 192 s.** A unit test models a terminal that keeps up at 30 and not at 60. There, auto tries 60 eight times in ten minutes, not about 150. This bounds the swing a step up causes. It does not rule out a swing: a load that changes more slowly than the hold can still move auto with it.
