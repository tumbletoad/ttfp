# A 3D solver for the web version

Research spike for the owner's question: does a 3D smoke and flame solver in WebGPU give visibly better flames than the 2D front view with its side views, above all at 80 to 100%, within the GPU budget of 8 ms a frame? The spike lives behind `?solver=3d` on its own branch. The 2D path stays the default and draws the same pixels.

**[measured]** means run on this branch's head, in headless Chrome 158 on an RTX 3090 (driver 610.88) under Windows 11, at 2560x1440 and a device pixel ratio of 1, seed 1, unless a line says otherwise. **[derived]** is arithmetic on measured numbers. **[guess]** is a judgment not yet measured. **[read]** links a source.

## Summary

1. **Visibly better flames, by a blind critic and by eye.** A fresh critic saw both solvers at 60, 80 and 100% without knowing which was which, and preferred the 3D flames at all three: about 70% sure at 60%, 65% at 80%, 80% at 100%. It called the 2D's 100% "a nearly featureless bright wall" and the 3D's "a roaring fire with structure everywhere". [measured, by the critic]
2. **Not finished: the logs at 80 to 100%.** The same critic found one blocker in the 3D: at 80 and 100% burning gas lies in front of the logs and veils them, so they look ghosted. It also found stepped log outlines at every intensity. Both are open. See "What it does not fix".
3. **Within the budget at 128 rows.** 288x128x64 cells of 6.25 mm: 5.40 ms GPU a frame on average over 60 s at the default 60%, p99 7.35 ms. The 2D took 4.41 ms, p99 6.33, in the same session. At 100% the 3D takes 5.73 ms, p99 8.28. [measured]
4. **Finer grids cost more and look no better.** At 160 rows the 3D takes 7.8 to 8.1 ms with two V-cycles, 6.2 with one. At 192 rows it takes 12.1 to 12.4 ms with two, 9.8 with one. At 100% the four grids look alike, because finer tongues overlap along the ray and average out. [measured, compared by eye]
5. **The pressure solve is the limiter**: 36 to 49% of the frame's GPU time from 128 to 192 rows. [measured]
6. **Recommendation: adopt it for every intensity at 128 rows, once the logs are fixed.** Not only for high intensity. Keep the 2D for weak GPUs until the 3D is measured there. See "Recommendation".

## Design

`web/src/volume.ts` with `gpu/vol.wgsl`, `gpu/volume.wgsl`, `gpu/voxel.wgsl` and `gpu/march.wgsl`.

| Part | What it does | Why |
|---|---|---|
| **Grid** | Cubic cells over the firebox. Along the bed it spans the front view's width, picture plus 0.15 m each side. Up the picture's 0.8 m. In depth from the back wall at -0.2 m to +0.2 m, half as many cells as up. Each size is a multiple of 16. | The multigrid halves four times, and the coarsest level fits one workgroup. |
| **Storage** | Half-float 3D textures, `rgba16float`. The velocity is staggered: texel (i, j, k) holds the flow through the low x, y and z faces of cell (i, j, k), so its texture is a texel larger each way. Heat, fuel, soot and the flame front's blue live at cell centers. | Every trace and sample is the GPU's own trilinear filter. A staggered grid lets the pressure see every flow, see "On the way". |
| **Transport** | Each cell is traced back once, in parts of at most 2 cells as `trace` in `solver.wgsl`. Each face departs from the mean of its two cells' departures, as the terminal's transport does. Heat, fuel and soot take MacCormack with the limiter (Selle et al. 2008). The velocity takes the plain step. | MacCormack keeps the flames' edges sharp at about 11 pixels a cell. The plain step's damping is what holds the velocity steady. |
| **The gas** | `react` from `solver.wgsl` with the gas filling its cell. Heat, fuel and soot diffuse at 2e-4 m²/s. Below the cells' scale the gas mixes in room air at 0.75 per second per m/s of its speed, against 1.5 in the front view, and adds no volume for it. | The front view's mixing stands for the whole depth. Here the depth is resolved, and only mixing finer than the cells is left. Without it the flames burned the full life of their fuel and filled the picture. |
| **Sources** | The logs as the picture draws them, tapered cylinders with their girth and flat ends, and the bed's height field are laid into the grid once per layout. The air within 3 cm of them holds the wood's gas as `ground_at` gives it: nearest and next nearest surface, more in the gaps. Each step the vents, patches and puffs of the wood's gas vary along the bed and through its depth. The total is scaled to the same litres a second per meter of bed as the front view's. | It is the same fuel model in three dimensions. The front view still runs its sources, eddies and gusts: the sparks pick their places from its totals. |
| **Wood facing the room** | Wood whose view toward the room is open for 8 cm gives off 10% of its gas. | Wood facing the open room radiates its heat away and burns slower than wood facing other burning wood. This is the 3D form of `facing`. It cleared much of the veil over the logs; less than 10% changed nothing more. [measured, by eye] |
| **Forces** | Buoyancy as the front view's, vorticity confinement in 3D (Fedkiw, Stam and Jensen 2001) at strength 6 on the hot gas, the front view's eddies of restless air, drag. | |
| **Boundaries** | Back wall and floor closed. The top is open over the chimney's throat and closed beside it. The sides are open. Room air comes in through the open front as fast as the chimney draws through its throat, the lower the more, and stronger or weaker along the bed with the gusts. | This is the front view's draft as a boundary. The fire's own swelling leaves through the throat. |
| **Pressure** | Exact projection of the staggered flow. Multigrid V-cycles over five levels, with red-black Gauss-Seidel, two sweeps before and after, and 40 sweeps on the coarsest level in workgroup memory. Two cycles a step, each starting from the last pressure. | It is the front view's scheme in 3D. |
| **The march** | One ray per cell of the front view's light, 832x384, from the front of the volume to the hearth, in steps of at most half a cell. A cubic B-spline through the gas, from eight trilinear samples (Sigg and Hadwiger, GPU Gems 2, chapter 20). Soot glows by its temperature through the front view's blackbody table, and hides what lies behind at 160 per meter per unit of soot. | It writes the texture `emit` writes, so the pyramid, the fire light and the composite work unchanged. The spline removed creases at every cell, see "On the way". 160 is twice the front view's 20 over its 0.25 m depth: flames are thinner than the whole depth, and it gave crisper tongues and darker gaps. [measured, by eye] |
| **Where the march stops** | Four rays a cell meet the hearth analytically once per layout, as the surfaces are drawn. Where a log's outline crosses a cell, the march blends the near and the far stop by the share of rays. The march takes equal steps between stops. | Whole steps left rings on the logs. |
| **Back into the front view** | After each step, the 3D fields averaged along the viewer's ray over the bed's depth go into the front view's velocity, heat, fuel and soot. | The sparks, the wood's heat and the tools read them unchanged. |

The page builds to 171.5 KB, 59.0 KB gzipped, against 138.2 and 48.1 KB. No runtime dependency was added. [measured] At 128 rows the volume takes about 225 MB of GPU memory, nine textures and one buffer. [derived from the allocation sizes]

### Changes outside the solver

- `fire.ts` steps the volume in place of the front view's solver and the side views, and lays the hearth into it when the layout or the chimney changes.
- `render.ts` marches after `emit`. The composite ignores the surfaces' depth mask in 3D mode, because the march already stops at the hearth. That is the `mode` field in `light.wgsl`.
- `main.ts` reads the URL. It adds hooks for the flame height from the drawn light and for a side view of the volume. `timing.ts` gained labels for the march and the step's stages.

## On the way

- **A collocated velocity blew up.** With velocity at cell centers, MacCormack on it grew to 4000 m/s within 8 s with confinement, and to 60 m/s within 4 s without. The pressure cannot see a flow that alternates from cell to cell when it measures divergence and gradient through averaged faces. Plain transport on the velocity held at 7 m/s. The staggered grid then made the projection exact. [measured]
- **Vertical stripes one cell apart were interpolation creases, not flow.** They showed with and without confinement, with and without MacCormack, and on both grids. A trilinear sample has a crease at every cell, and at 11 pixels a cell the eye sees it. The cubic B-spline in the march removed them, for about 0.1 ms in one run each. A ratio of second to first differences along x stayed at 1.4 on both grids, so it measured real fine structure in the flow, not the stripes. [measured]
- **The veil over the logs is gas carried there, not released there.** Marching only the gas behind the middle of the depth left the logs dark and solid. Giving no gas at all to wood facing the room changed nothing more than 10% did, and nor did twice or four times the room air through the front. The side view (`tools/volume-side.mjs`) shows a patch of flow toward the viewer at the bed's height, just in front of the logs. The gas burning in the gaps swells, and its shortest way out is forward. [measured]
- **Flame height without the mixing below the cells:** the 3D flames reached the top of the picture at 60%. With mixing at 0.75 they stand lower than the 2D's, see below. [measured]

## Flame height

`tools/flame-height.mjs` measures from the light each step drew, so both solvers are measured alike. Seed 1, 1280x720, 10 s of fire, then 10 s sampled every 0.25 s. In meters above the bed. 0.704 is the top of the picture. [measured]

| Intensity | 2D mean, half, tenth | 3D mean, half, tenth |
|---|---|---|
| 60% | 0.42, 0.44, 0.70 | 0.36, 0.36, 0.48 |
| 80% | 0.58, 0.59, 0.70 | 0.42, 0.43, 0.53 |
| 100% | 0.57, 0.59, 0.70 | 0.47, 0.48, 0.56 |

The 3D flames stand lower and burn across more of the bed, so the picture still looks fuller. The mixing rate was set by eye and against these numbers, not tuned to match.

## Cost

Mean GPU milliseconds a frame from timestamp queries, rAF at 60 Hz, 20 s a run. Two rounds per row, interleaved. With `profile` each stage of the 3D step runs in a pass of its own. [measured]

| Grid | Cells | Cell | GPU mean | p99 | transport | gas | forces | pressure | project | march |
|---|---|---|---|---|---|---|---|---|---|---|
| 2D, 832x384 and 7 side views | | 2.1 mm | 5.25, 4.88 | 6.34, 6.39 | front 2.78, 2.64; sides 0.73, 0.68 | | | | | |
| 208x96x48 | 0.96 M | 8.3 mm | 5.31, 4.84 | 6.43, 6.29 | 0.46, 0.23 | 0.33, 0.37 | 0.22, 0.23 | 1.46, 1.33 | 0.12, 0.11 | 1.45, 1.22 |
| 288x128x64 | 2.36 M | 6.25 mm | 5.41, 5.53 | 7.23, 9.32 | 0.61, 0.57 | 0.19, 0.18 | 0.32, 0.40 | 1.97, 1.98 | 0.12, 0.12 | 1.17, 1.23 |
| 352x160x80 | 4.51 M | 5.0 mm | 7.82, 8.11 | 8.87, 15.45 | 1.06, 1.10 | 0.28, 0.34 | 0.53, 0.59 | 3.35, 3.89 | 0.18, 0.22 | 1.36, 1.52 |
| 416x192x96 | 7.67 M | 4.2 mm | 12.11, 12.44 | 16.15, 13.49 | 1.47, 1.85 | 0.48, 0.51 | 0.95, 1.00 | 5.73, 6.03 | 0.29, 0.30 | 1.85, 1.96 |
| 352x160x80, one V-cycle | 4.51 M | 5.0 mm | 6.17 | 6.61 | 1.07 | 0.30 | 0.56 | 1.83 | 0.19 | 1.46 |
| 416x192x96, one V-cycle | 7.67 M | 4.2 mm | 9.76 | 15.49 | 1.99 | 0.55 | 0.97 | 2.92 | 0.29 | 1.82 |

- **The gate**, 60 s at the defaults: 2D 4.41 ms mean, p50 4.88, p99 6.33. 3D at 128 rows 5.40 ms mean, p50 5.22, p99 7.35; its step 3.31 and its march 1.26 ms. Frame intervals p99 16.8 ms for both. Both had a single slow frame, 74 and 99 ms, as round 3 saw at random. [measured]
- **At 100%**, 20 s: 2D 4.20 ms, p99 6.83. 3D at 128 rows 5.73 ms, p99 8.28: transport 0.72, pressure 1.97, march 1.26. Faster gas takes more parts to trace. [measured]
- **Why not double.** The pressure solve takes 36 to 49% of the frame from 128 to 192 rows. Two V-cycles at 192 rows move roughly 1.4 GB by a count of loads and stores per cell, which the 3090's 936 GB/s would move in 1.5 ms; they take 6. Red-black sweeps leave half of each dispatch idle, and a step issues about 90 dispatches. [derived; no profiler was run]
- **After rebasing onto `2358d49`**, which changed pacing and batching: 30 s at the defaults, both runs starting under another job's 32 to 35%: 2D 4.60 ms (p99 7.89), 3D at 128 rows 5.92 ms (p99 14.19). The grids are unchanged. The table's runs are from the head before that rebase. [measured]
- **Noise.** Another job loaded the GPU at up to 75% when some runs began. The composite does the same work in every run, yet it took 0.33 to 0.73 ms: the GPU clocks higher under the heavier 3D load. So per-pass times of light configurations read slower than their work, and the 2D's absolute numbers carry that too. [measured]
- **What 192 rows would take within 8 ms:** the pressure about twice as fast, from red and black cells stored apart and fewer dispatches, and a march at one sample a cell. That would bring it to about 7.5 ms. [guess] It is not worth it: 192 rows does not look better, see Summary item 4.

## What it fixes

- **Fine structure at high intensity.** The 2D's 100% fire is a smooth orange wall. The 3D's is a mass of interleaved tongues, wisps and gaps that read as depth. The critic was most sure here. [measured, by the critic and by eye]
- **Groups of tongues at the default.** At 60% the 3D fire rises in separate groups of tongues, from the gaps and behind the logs, that split, merge and taper, as VISION asks. The 2D at the same seed shows two broad sheets with a dim swirl the critic read as "glowing smoke". [measured, by the critic and by eye]
- **Dark rims read as smoke.** In the 3D, gaps between flames are mostly gaps you see through. At 100% the upper third is a dark brown haze lit from below, which the critic called "murky" but not grey. [measured, by the critic]

## What it does not fix

- **Blocker: logs veiled at 80 to 100%.** Burning gas carried in front of the logs makes them look ghosted, cut into teardrops, or flame-coloured with hard edges. The cause is above, under "On the way". Next steps: follow the forward flow at the bed's height to where it starts, and try a source layer thinner than 3 cm only on the faces that look forward. [measured]
- **Major: stepped log outlines.** The march stops per cell of the front view, 2.1 mm or about 4 pixels at 1440p. Blending near and far stops softens the outline but does not remove the steps. A per-pixel depth in the hearth's surface textures would let the composite pick the right part of the ray. That needs a fourth surface target. [measured]
- **Minor:** a straight seam at about y = 1128 at 80% that the critic saw once and I did not trace. A seam at the top right came from rays leaving the volume at the picture's top; it is fixed. [measured]
- **Not judged:** flicker at the real frame rate. The tools only capture frames, and no window may open on this machine. The critic warned the 3D "may look like it is boiling" live.

## Recommendation

Adopt the 3D solver for every intensity, at 128 rows, after fixing the veiled logs and the stepped outlines on this branch.

- **Not only for high intensity.** The critic preferred the 3D at 60% too. Two solvers would mean two models to keep alike. A switch at a threshold would make the fire change its look when the intensity crosses it.
- **Integration:**
  - The volume replaces the front view's solver and the side views.
  - The front view keeps only its sources, eddies, gusts, the sparks' fields and the light textures. Its fields shrink to what those read.
  - The quality governor steps the volume's rows 128 → 96 → 64 before the render scale.
  - The repetition tool learns to read the drawn light, as `flameTopLight` does, so beads and replay can be compared.
- **Keep the 2D as the fallback** for GPUs the 3D has not been measured on. At 96 rows it still takes about 5 ms on a 3090. Integrated GPUs, laptops and power were not measured.

## Not measured, and known limits

- Integrated GPUs, laptops, power, displays above 60 Hz, Firefox and Safari.
- The repetition measures. `tools/repetition.mjs` reads the front view's fields, which in 3D mode are averages along the ray.
- Whether the 3D runs are deterministic. No atomics or clocks reach the simulation, and its reductions go through workgroups, so they should be. It was not checked.
- A resize rebuilds the volume, and the 3D flames start again from cold. The quality governor is off in 3D mode.
- The fire's opening, the chimney's easing and the sides' puffing were not judged by eye in 3D. The chimney's width moves the throat at once, not over a second.

## References

- Crane, Llamas and Tariq, *Real-Time Simulation and Rendering of 3D Fluids*, GPU Gems 3, chapter 30, 2007. Voxelized obstacles, MacCormack, ray-marched smoke and fire; 64x64x128 at 120 to 180 frames a second on a GeForce 8800 GTX. [read, [NVIDIA](https://developer.nvidia.com/gpugems/gpugems3/part-v-physics-simulation/chapter-30-real-time-simulation-and-rendering-3d-fluids), [Crane's page](https://www.cs.cmu.edu/~kmcrane/Projects/GPUFluid/)]
- Fedkiw, Stam and Jensen, *Visual Simulation of Smoke*, 2001: vorticity confinement, staggered grid. Selle et al., *An Unconditionally Stable MacCormack Method*, 2008. Both as cited in `fire-look.md`.
- Nguyen, Fedkiw and Jensen, *Physically Based Modeling and Animation of Fire*, 2002: a thin blue reaction zone and blackbody emission from the hot products. Not re-read for this spike; the 3D keeps the front view's model of both.
- Sigg and Hadwiger, *Fast Third-Order Texture Filtering*, GPU Gems 2, chapter 20, 2005: the cubic B-spline from eight trilinear samples.
- WebGPU demos: Roquefort, a 3D fluid with a multigrid solver at up to 256³ ([demo](https://bercon.github.io/roquefort/)), and luma.gl's experimental volumetric fire on a dense grid ([docs](https://luma.gl/docs/api-reference/experimental/volumetric-fire-simulation)). [read, search summaries only]

## How to rerun

```
cd web && npm run build
node tools/capture.mjs --size 2560x1440 --bench 60 --extra "&solver=3d"            # the gate
node tools/capture.mjs --size 2560x1440 --bench 20 --extra "&solver=3d&vox=160&profile"
node tools/capture.mjs --size 2560x1440 --seconds 12 --frames 3 --every 3 --intensity 100 --out local-frames/3d --extra "&solver=3d"
node tools/flame-height.mjs "&intensity=100" "&intensity=100&solver=3d"
node tools/volume-side.mjs --out local-frames/side.png --extra "&intensity=100"
```

The URL takes `solver=3d` with `vox` (rows, default 128), `advect=sl`, `cycles`, `conf`, `absorb`, `march`, `diffusivity`, `entrain`, `layer`, `exposed` and `profile`.
