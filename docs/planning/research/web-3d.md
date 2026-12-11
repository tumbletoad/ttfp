# A 3D solver for the web version

Research for the owner's question: does a 3D smoke and flame solver in WebGPU give visibly better flames than the 2D front view with its side views, above all at 80 to 100%, within the GPU budget of 8 ms a frame? The solver lives behind `?solver=3d` on its own branch, and stays there until the owner confirms the look and the speed. The 2D path stays the default and draws the same pixels as main.

**[measured]** means run on this branch's head, merged with main at `783dbeb`, in headless Chrome 158 on an RTX 3090 (driver 610.88) under Windows 11, at 2560x1440 and a device pixel ratio of 1, seed 1, unless a line says otherwise. **[derived]** is arithmetic on measured numbers. **[guess]** is a judgment not yet measured. **[read]** links a source.

## Summary

1. **Visibly better flames, with no blocker left.** Three fresh critics saw both solvers at 60, 80 and 100% without knowing which was which. All three kept the 3D, at every intensity. The last one was highly sure at all three, and very sure at 100%. It found no blocker in the 3D. In the 2D it found one at 80 and 100%: "one smooth column or curtain of colour with no groups of tongues". [measured, by the critics]
2. **The veiled logs are fixed, by their cause.** The wood's gas no longer pushes out of its layer faster than 0.5 m/s. The firebox has side walls and draws its air in low through the open front. Wood that faces the room gives off 2% of its gas. At 100% the flame's cover over the middle row of logs fell from 0.41 to 0.05 between 12 and 17 s. [measured]
3. **Log outlines follow the hearth's pixels.** The surfaces now record the depth of what each pixel shows. Where a log's outline crosses a cell of the march, the composite takes from each nearby cell the part of the ray that ends at that pixel's own depth. The last critic found the 3D's log ends "a smooth curve" and the 2D's stepped. [measured, by the critic]
4. **Within the budget at 128 rows, while the GPU holds its clock.** 288x128x64 cells of 6.25 mm: 5.6 ms GPU a frame at 60%, p99 7.5 ms, and 5.8 ms at 100%, p99 7.4. The 2D takes 5.2 ms. [measured]
5. **But this 3090 throttles under the 3D.** Its fan stays at 0% while it heats. The 3D draws 148 W against the 2D's 107 W, and within about a minute of runs the GPU reaches 78 to 81 °C. Its driver then slows it for heat, and the 3D's frames take 8 to 21 ms. The 2D never throttled. See "Heat and power". [measured]
6. **Two majors remain.** Back logs show through the flames as faint boxes with crisp top edges. At 100% the motion may read as boiling. The flicker measures put its dominant frequency at 1.3 Hz, within a real fire's range, but no one has watched it live. See "What it does not fix".
7. **Recommendation: adopt it for every intensity at 128 rows,** stepping down to 96 and 64 rows by the governor, once the owner has watched it live. Keep the 2D as the fallback until the 3D is measured on weaker GPUs. See "Recommendation".

## Design

`web/src/volume.ts` with `gpu/vol.wgsl`, `gpu/volume.wgsl`, `gpu/voxel.wgsl` and `gpu/march.wgsl`.

| Part | What it does | Why |
|---|---|---|
| **Grid** | Cubic cells over the firebox. Along the bed it spans the front view's width, picture plus 0.15 m each side. Up the picture's 0.8 m. In depth from the back wall at -0.2 m to +0.2 m, half as many cells as up. Each size is a multiple of 16. | The multigrid halves four times, and the coarsest level fits one workgroup. |
| **Storage** | Half-float 3D textures, `rgba16float`. The velocity is staggered: texel (i, j, k) holds the flow through the low x, y and z faces of cell (i, j, k), so its texture is a texel larger each way. Heat, fuel, soot and the flame front's blue live at cell centers. | Every trace and sample is the GPU's own trilinear filter. A staggered grid lets the pressure see every flow. |
| **Transport** | Each cell is traced back once, in parts of at most 2 cells as `trace` in `solver.wgsl`. Each face departs from the mean of its two cells' departures, as the terminal's transport does. Heat, fuel and soot take MacCormack with the limiter (Selle et al. 2008). The velocity takes the plain step. | MacCormack keeps the flames' edges sharp at about 11 pixels a cell. The plain step's damping holds the velocity steady. |
| **The gas** | `react` from `solver.wgsl` with the gas filling its cell. Heat, fuel and soot diffuse at 2e-4 m²/s. Below the cells' scale the gas mixes in room air at 0.35 per second per m/s of its speed, and adds no volume for it. | The front view's mixing at 1.5 stands for the whole depth. Here the depth is resolved, and only mixing finer than the cells is left. |
| **Sources** | The logs as the picture draws them, tapered cylinders with their girth and flat ends, and the bed's height field are laid into the grid once per layout. The air within 3 cm of them holds the wood's gas as `ground_at` gives it: nearest and next nearest surface, more in the gaps. Each step the vents, patches and puffs vary along the bed and through its depth. The total is scaled to the same litres a second per meter of bed as the front view's. | It is the same fuel model in three dimensions. |
| **The gas's push** | The wood's gas adds volume to its layer at most as fast as 0.5 m/s carries it out. The fuel itself is not capped. | Pyrolysis gas leaves wood slowly. At 500 litres a second per meter, with all of it pushing, the gas burning in the gaps streamed out toward the viewer at bed height and veiled the logs. See "On the way". |
| **Wood facing the room** | Wood whose view toward the room is open for 8 cm gives off 2% of its gas. | Wood that faces the open room radiates its heat away and burns slower than wood that faces other burning wood. This is the 3D form of `facing`. At 10% tall tongues still rose in front of the logs at 100%. |
| **Forces** | Buoyancy as the front view's, vorticity confinement in 3D (Fedkiw, Stam and Jensen 2001) at strength 6 on the hot gas, the front view's eddies of restless air, and drag. | |
| **Boundaries** | The back wall, the side walls and the floor are closed. The top is open over the chimney's throat. The front is open to the room's pressure up to 0.25 m. Above that, room air comes in as fast as the chimney draws, the lower the more, stronger or weaker with the gusts. | A firebox draws the air its fire burns with in low at the front, and that air pushes the flames back onto the wood. With open sides and a fixed inflow the fire took its air from the sides, and its base swelled forward. |
| **Pressure** | Exact projection of the staggered flow. Multigrid V-cycles over five levels, with red-black Gauss-Seidel, two sweeps before and after, and 40 sweeps on the coarsest level in workgroup memory. Two cycles a step, each starting from the last pressure. | It is the front view's scheme in 3D. |
| **The march** | One ray per cell of the front view's light, 832x384, from the front of the volume to the hearth, in equal steps of at most half a cell. A cubic B-spline through the gas, from eight trilinear samples (Sigg and Hadwiger, GPU Gems 2, chapter 20). Soot glows by its temperature through the front view's blackbody table, and hides what lies behind at 160 per meter per unit of soot. | It writes the texture `emit` writes, so the pyramid, the fire light and the composite work unchanged. A trilinear sample showed a crease at every cell. |
| **Where the march stops** | The hearth's surfaces now record, per pixel, the depth and kind of what most of their four rays meet. From those pixels each cell of the march takes the nearest and the farthest depth. It marches to both and keeps both. Where the depth jumps by 3 cm or more among the four cells around a pixel, the composite takes from each cell the part that ends nearest the pixel's own depth. | The outlines follow the hearth's pixels, as the 2D's mask does. The surfaces' own rays give the depth, so the 3D path builds no shader of its own that marches the logs' broken ends. |
| **Back into the front view** | After each step, the 3D fields averaged along the viewer's ray over the bed's depth go into the front view's velocity, heat, fuel and soot. | The sparks, the wood's heat and the tools read them unchanged. |
| **Quality** | Each governor level carries the volume's rows: 128, 128, 96, 96, 64, 64, 64. `costRatios` counts a volume's cells as rows cubed. A change of volume resamples the flow and the gas into the new one, so the fire burns on. | Main's governor, by GPU time only, steps the 3D path too. `vox=ROWS` pins the volume. |

The page builds to 183.1 KB, 62.7 KB gzipped, against main's 141.4 and 49.3 KB. No runtime dependency was added. At 128 rows the volume takes about 225 MB of GPU memory. [measured; memory derived from the allocation sizes]

### Changes outside the solver

- `fire.ts` steps the volume in place of the front view's solver and the side views. It lays the hearth into the volume when the layout or the chimney changes, and moves it to another size when the governor asks.
- `render.ts` marches after `emit`, and finds the march's stops from the surfaces' depth when they are drawn. The composite ignores the surfaces' depth mask in 3D mode, and takes the near or the far part of the march at log outlines. That is the `mode` field in `light.wgsl`.
- `scene.wgsl` records the depth and kind of each pixel's surface in a private variable, and `surfaces.wgsl` writes it to a fourth target. The 2D path ignores it and draws the same pixels as main.
- `govern.ts` counts the volume's cells in its cost ratios. `main.ts` reads the URL, gives the 3D its levels, and adds hooks for the tools. `timing.ts` gained a label for the march. Main's recorder and profiler cover the 3D: see "Recording and profiling".

## On the way

- **A collocated velocity blew up.** With velocity at cell centers, MacCormack on it grew to 4000 m/s within 8 s. The pressure cannot see a flow that alternates from cell to cell when it measures through averaged faces. The staggered grid made the projection exact. [measured]
- **Vertical stripes one cell apart were interpolation creases, not flow.** The cubic B-spline in the march removed them. [measured]
- **The veil over the logs was gas pushed there.**
  - **The march does not leak.** With only the gas behind the middle of the depth marched, the cells fully on the front and middle logs got exactly zero cover and zero light.
  - **The release's volume pushed the gas forward.** With it out of the swell, the cover over the middle row at 100% fell from 0.41 to 0.05. The gas moving toward the viewer at bed height fell from 0.22 to 0.04 m/s. Expansion from burning moved it little: 0.41 to 0.38.
  - **The cap.** At 0.5 m/s the cover fell to 0.11 and the forward flow to 0.04 m/s. The flames stood 0.40 m high on average at 100%, against 0.25 m with no push at all.
  - **What remained came later in the run.** Between 30 and 35 s the cover rose again to 0.24, with 0.18 m/s forward. The fire still took its air through the open sides, and its base swelled forward. The firebox's walls and the low open front stopped that flow (0.006 m/s) and halved the cover.
  - **The rest came from wood facing the room.** At 10% of its gas it still raised tongues in front of the front logs at 100%. At 2% the cover over the middle row is 0.05 at 12 s and 0.03 at 30 s.
  - All measured at 100%, seed 1, averaged over 5 s from the drawn light, with `tools/volume-veil.mjs`. [measured]
- **Stepped outlines were the march's cells.** The 2D masks the flames by each pixel's surface. The 3D stopped per cell of 2.1 mm, about 4 pixels at 1440p. The depth-aware composite fixed it. At first it weighed every small difference in depth, and drew faint lines on a log's top, which changes its depth by a centimeter a cell. Counting depths within 2 cm as one surface removed them. [measured, by eye]
- **Startup.** A shader that marches the logs' broken ends takes seconds to build: main fixed the same in its own flow kernel. The first version found the march's stops with its own rays, and its 3D page took 28.5 s to start in a fresh headless profile. Taking the depth from the surfaces' rays brought it to 10.9 s. Main's own page took 18.5 s in the same kind of run, so builds vary with the driver's shader cache. [measured]
- **Flame height after the fixes.** Less push and less mixing at the base shortened the flames. Mixing below the cells' scale fell from 0.75 to 0.35 per m/s to bring them back up. [measured]

## Flame height

`tools/flame-height.mjs` measures from the light each step drew, so both solvers are measured alike. Seed 1, 1280x720, 10 s of fire, then 10 s sampled every 0.25 s. Heights are meters above the bed, and 0.704 is the top of the picture. [measured]

| Intensity | 2D mean, half, tenth | 3D mean, half, tenth |
|---|---|---|
| 60% | 0.42, 0.44, 0.70 | 0.29, 0.27, 0.47 |
| 80% | 0.58, 0.59, 0.70 | 0.41, 0.41, 0.66 |
| 100% | 0.57, 0.59, 0.70 | 0.50, 0.52, 0.70 |

At 60% the 3D flames stand about as tall as the terminal's, 0.30 m, and lower than the 2D's. They burn across more of the bed. Height was left as the model gives it, as the owner asked for the 2D.

## Motion

`tools/flicker.mjs` follows the light each step drew at every eighth column in sight, 0.1, 0.2 and 0.3 m above the bed, for 20 s at 60 steps a second, after 10 s of fire. It reports:
- **change:** the mean change from step to step, per unit of light;
- **peak** and **centre:** where the swing's summed spectrum peaks, and its power-weighted mean frequency, both from 0.3 to 15 Hz;
- **swing:** the swing's root mean square, per unit of light;
- **jitter:** the share of power above 15 Hz.

The swing is the light less its mean over a second. [measured]

| Run | change | peak | centre | swing | jitter |
|---|---|---|---|---|---|
| 2D, 60% | 0.14 | 1.90 Hz | 3.45 Hz | 0.74 | 1.9% |
| 3D, 60% | 0.32 | 1.30 Hz | 3.48 Hz | 1.20 | 2.9% |
| 2D, 100% | 0.04 | 1.05 Hz | 2.62 Hz | 0.21 | 1.4% |
| 3D, 100% | 0.25 | 1.25 Hz | 3.37 Hz | 0.82 | 3.1% |

- **The 3D's rhythm is a real fire's.** Its dominant flicker is 1.3 Hz, within the 1 to 3 Hz of flames this size (about 1.5/√D for a fire D meters across), and its spectrum's centre matches the 2D's at 60%.
- **It changes more from step to step.** Mostly because it swings more: its tongues come and go, where the 2D's 100% is a wall that hardly moves. A little because it has more power above 15 Hz, 3% against 1.4 to 1.9%.
- **Confinement is not the cause.** Halving it changed none of these numbers.
- **By eye,** six consecutive frames at 80% show tongues that rise and curl coherently, not noise.
- **Not settled:** the last critic still read the 100% fire as "close to boiling" from frames 50 ms apart. That needs a live look.

## Repetition

`tools/repetition.mjs --drawn` reads the light each step drew, so both solvers are measured alike. Seed 1, 60 s. [measured]

| Run | beads | strong columns | spacing | replay | peaks |
|---|---|---|---|---|---|
| 2D, 60% | 0.075 | 3.0% | 6.3 cm | 0.153 | 1.32 at 1.35 Hz |
| 3D, 60% | 0.126 | 10.3% | 6.0 cm | 0.126 | 2.08 at 0.85 Hz |
| 2D, 100% | 0.096 | 5.9% | 4.0 cm | 0.140 | 1.41 at 1.40 Hz |
| 3D, 100% | 0.131 | 10.5% | 6.3 cm | 0.128 | 3.52 at 0.33 Hz |

- **Replay** is lower in the 3D: a spot replays what it did less.
- **The beads score** is higher, but no chain of beads shows at 1:1. Its spacing did not follow the step: half the step gave 5.8 cm, not 3. It counts the wiggle along the edges of the 3D's tongues.
- **The 100% peak** at 0.33 Hz lies at the bottom edge of the measure's band, where the slow rise of power toward low frequencies meets fewer neighbours to compare with. Read it as a slow swell over about 3 s, not a rhythm.

**Determinism.** Two runs of the 3D at 100% with seed 1 gave byte-identical frames at 10 s. [measured]

## Cost

Mean GPU milliseconds a frame from timestamp queries, rAF at 60 Hz. The volume and the grid are pinned with `vox=128&grid=384`, so the governor does not move them. The GPU's clock, temperature and slowdown reasons were logged each second. Runs the driver slowed for heat are reported apart. [measured]

| Run, 20 s | GPU mean | p50 | p99 | clock while busy | slowed for heat |
|---|---|---|---|---|---|
| 3D, 60% | 5.61 | 5.56 | 7.46 | 1545 to 1980 MHz | no |
| 3D, 60% | 5.54 | 5.30 | 7.33 | 1530 to 1980 MHz | no |
| 3D, 100% | 5.81 | 5.93 | 7.38 | 1320 to 1965 MHz | 3 of 32 s |
| 3D, 100% | 5.41 | 5.18 | 7.42 | 1530 to 1980 MHz | no |
| 2D, 60% | 5.21, 5.20, 5.12, 5.25 | 5.6 | 6.3 to 6.8 | | no |
| 3D, 60%, slowed | 10.16 | 5.19 | 57.78 | | 12 of 32 s |
| 3D, 100%, slowed | 8.21, 21.15 | 5.5, 5.8 | 42.5, 97.1 | | 9 of 32 and 17 of 33 s |

- **The gate:** at 2560x1440 the 3D at 128 rows takes 5.4 to 5.8 ms on average with p99 7.3 to 7.5 ms, while the GPU holds its clock. It is within the 8 ms. [measured]
- **By stage at 128 rows,** with the branch's first `profile`, five passes for the volume: transport 0.58, gas 0.20, forces 0.48, pressure 2.23, project 0.13, march 1.40 ms. The pressure solve is the limiter, as in round 1. [measured]
- **Grid sizes,** from round 1 on the same solver at the same settings of the multigrid:
  - 96 rows (0.96 M cells): 4.8 to 5.3 ms.
  - 160 rows (4.5 M): 7.8 to 8.1 ms, or 6.2 ms with one V-cycle.
  - 192 rows (7.7 M): 12.1 to 12.4 ms, or 9.8 ms with one V-cycle.

  The pressure solve takes 36 to 49% from 128 to 192 rows. At 100% the grids finer than 128 rows looked no better. [measured in round 1]

## Recording and profiling

`ttfp.record(seconds)` and `profile` work as on main (`web/README.md`), schema 2: a frame's `gpuMs` is the union of its passes' spans, `gpuSumMs` their sum, and each pass and stage has its own time beside its span, an even share of the time it ran beside others. The volume's stages, the march and the rebuild's `event/` passes are among those spans. In 3D a record also gives the solver, the volume's cells at the start, the end and every change, and each rebuild of the volume as an event on the frame it applies to, with its JavaScript milliseconds and the milliseconds until the GPU had done it. A level that moves both the grid and the voxel rows rebuilds twice. With `profile`, the step's pass `front` is cut into transport, gas, forces, the pressure's divergence, each level of the multigrid by smoothing, restriction, prolongation and the coarse solve, the projection, and `front/to-front`; the march into `march/stops` and `march/rays`. `profile.dead` names `light/emit`, whose light the march writes over.

On an Apple M6 (Chrome 159, `profile=split`, 1280x720, 5 alternating runs of 20 s each way), the volume's stages sum to its unsplit pass within 0.0%, and the march's within 0.4%. `sources` read 201% high and `light` 649% high under split, and `composite` and `tone` 17% and 9% high. The raw timestamps show why: the M6 runs a pass that does not depend on the one before it at the same time as it, and a render pass's span starts before the work ahead of it ends. A split pass that depends on nothing before it then counts the time of what runs beside it: `light/aux` runs beside the march, and the volume's transport beside `sources`. So on this GPU a stage's span is not its own cost wherever passes overlap, and summed spans overstate the frame. [measured]

Main now reports the union and own times for this reason. In a visible Chrome on the same M6 with `profile=split` and the own times added up per frame, they match the union in every record. [measured]

| `quality=high`, 1280x720, 20 s | span ms | own ms |
|---|---|---|
| frame | 18.56 (sum) | 15.58 (union) |
| `sources/*` | 0.41 | 0.21 |
| `front/transport` | 2.04 | 1.54 |
| `front/pressure/*` | 6.83 | 6.83 |
| `march/rays` | 3.72 | 2.75 |
| `light/aux` | 1.41 | 0.71 |

The multigrid, forces, projection and `to-front` own all of their spans. `sources` shares its time with the transport, and `light/aux` shares its time with the march.

The governor now judges the union. Under Auto at full screen (6400x2490 device pixels, 60 s, three runs each way, alternating), the 3D settles at level 3: render scale 0.75, a 768x256 grid, a 304x96x48 volume. On the sum it went on down to level 6: scale 0.5, 384x128, 208x64x32. At level 3 the union is 11.0 ms against the target of 11.7, and the sum is 13.7 to 14.2. Both draw 60 frames a second from 10 s on. On the sum, the steps to levels 4 to 6 rebuild the volume, with pauses of up to 280 ms. At 1280x720 it settles at level 2 either way: there the step up to level 1 would cost 2.4 times as much, because the volume's ratio of cells is (128/96)³. [measured]

## Heat and power

- **This RTX 3090 keeps its fan at 0%** while it heats from 61 °C to 81 °C. Under sustained load its driver then slows its clock for heat: slowdown reason `0x20`, at times also the power cap, `0x4`. [measured]
- **Mean GPU power over a 20 s run** after a 45 s rest: 2D 107 W, from 61 to 71 °C; 3D 148 W, from 61 to 78 °C. [measured]
- **Back to back,** the 3D crossed into slowdown within about a minute, and its frames then took 8 to 21 ms on average with p99 up to 98 ms. The 2D never did. [measured]
- **On this machine the 3D runs hotter enough to throttle.** A working fan curve would likely keep it at full clock. [guess] The power is a cost of its own for VISION's "a fireplace that makes the laptop fan spin has failed". The governor steps the volume down when the GPU's time rises, so a throttled GPU would get 96 rows. [derived from `govern.ts`]

## What it fixes

- **Fine structure at 80 and 100%.** The 2D's high intensities are a smooth wall or curtain. The 3D's are groups of tongues with splits and torn tips. All three critics were most sure here. [measured, by the critics]
- **Groups of tongues at the default.** At 60% the 3D burns as several groups along the bed, rising from the gaps and behind the logs. The 2D at the same seed is one central plume, which the last critic read as "a big candle, not a hearth". [measured, by the critic]
- **Dark rims read as smoke.** Neither solver shows grey cloud. The 3D's gaps read as dark hearth. [measured, by the critic]
- **Solid front logs, clean outlines.** Front logs stay dark at every intensity, and their outlines follow the pixels. [measured, by the critic and by eye]

## What it does not fix

- **Major: back logs show through the flames.** Flame in front of a back log is translucent, and the light from behind the log stops at its outline. So a back log shows as a faint box with a crisp top edge across the flame. That is optically right, but it reads as tinted glass. Options, none tried:
  - more opacity at the base of the flames;
  - less gas between the back logs and the back wall;
  - marching through back logs as the 2D draws over them, which loses the edge but not the translucency.
- **Major, to confirm live: motion at 100%.** See "Motion". The measures do not show boiling, but one critic read it from stills.
- **Minor:** flame edges are a little soft at 1:1. The 6 mm cells and the B-spline set their sharpness. Spark halos read as lens blobs in both solvers. [measured, by the critic]
- **Not measured:** integrated GPUs, laptops, displays above 60 Hz, Firefox and Safari.

## Recommendation

Adopt the 3D solver for every intensity, at 128 rows with the governor stepping it down, once the owner has watched it live and accepted the back logs and the motion at 100%.

- **Not only for high intensity.** All three critics preferred the 3D at 60% too. Two solvers would mean two models to keep alike. A switch at a threshold would change the fire's look when the intensity crosses it.
- **Integration:**
  - The volume replaces the front view's solver and the side views.
  - The front view keeps its sources, eddies, gusts, the sparks' fields and the light textures. Its fields shrink to what those read.
  - The governor's levels and cost ratios are already in place.
  - The tools already read the drawn light.
- **Keep the 2D as the fallback** for GPUs the 3D has not been measured on, until it is. The 3D's extra power, about 40 W on this 3090, is a reason to measure a laptop before making it the default there.

## Known limits

- The chimney's width moves the volume's throat at once, not over a second.
- The fire's opening and the chimney's easing were not judged by eye in 3D.
- The near layer of the march holds the newest step only. A display faster than 60 Hz blends the far layer between steps, but not the near one at log outlines.

## References

- Crane, Llamas and Tariq, *Real-Time Simulation and Rendering of 3D Fluids*, GPU Gems 3, chapter 30, 2007. Voxelized obstacles, MacCormack, ray-marched smoke and fire; 64x64x128 at 120 to 180 frames a second on a GeForce 8800 GTX. [read, [NVIDIA](https://developer.nvidia.com/gpugems/gpugems3/part-v-physics-simulation/chapter-30-real-time-simulation-and-rendering-3d-fluids), [Crane's page](https://www.cs.cmu.edu/~kmcrane/Projects/GPUFluid/)]
- Fedkiw, Stam and Jensen, *Visual Simulation of Smoke*, 2001: vorticity confinement, staggered grid. Selle et al., *An Unconditionally Stable MacCormack Method*, 2008. Both as cited in `fire-look.md`.
- Nguyen, Fedkiw and Jensen, *Physically Based Modeling and Animation of Fire*, 2002: a thin blue reaction zone and blackbody emission from the hot products. Not re-read for this work; the 3D keeps the front view's model of both.
- Sigg and Hadwiger, *Fast Third-Order Texture Filtering*, GPU Gems 2, chapter 20, 2005: the cubic B-spline from eight trilinear samples.
- WebGPU demos: Roquefort, a 3D fluid with a multigrid solver at up to 256³ ([demo](https://bercon.github.io/roquefort/)), and luma.gl's experimental volumetric fire on a dense grid ([docs](https://luma.gl/docs/api-reference/experimental/volumetric-fire-simulation)). [read, search summaries only]

## How to rerun

```
cd web && npm run build
node tools/capture.mjs --size 2560x1440 --bench 20 --extra "&solver=3d&vox=128&grid=384"          # the gate
node tools/capture.mjs --size 2560x1440 --bench 20 --extra "&solver=3d&vox=128&grid=384&profile"  # by stage
node tools/profile-check.mjs --runs 5 --extra "&solver=3d"                                     # the stages against the passes they split
node tools/capture.mjs --size 2560x1440 --seconds 12 --frames 3 --every 3 --intensity 100 --out local-frames/3d --extra "&solver=3d"
node tools/flame-height.mjs "&intensity=100" "&intensity=100&solver=3d"
node tools/flicker.mjs "&intensity=100" "&intensity=100&solver=3d"
node tools/repetition.mjs --seed 1 --seconds 60 --extra "&intensity=100&solver=3d" --drawn
node tools/volume-side.mjs --out local-frames/side.png --extra "&intensity=100"
START=30 node tools/volume-veil.mjs ""
```

Log `nvidia-smi --query-gpu=clocks.sm,temperature.gpu,power.draw,clocks_event_reasons.active --format=csv -l 1` beside a bench and set aside runs it slowed for heat.

The URL takes `solver=3d` with `vox` (rows, default 128 by the governor), `advect=sl`, `cycles`, `conf`, `absorb`, `march`, `diffusivity`, `entrain`, `layer`, `exposed`, `exit`, `low`, `sides`, `vsub` and `profile`.
