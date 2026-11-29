# A livelier fire: beads, gusts and glowing wood

Research for the change that made the fire less repetitive and its wood glow with the heat. It finds what made the beads up the flames, writes down the three models that were added, and measures the fire before and after. The models are written so the web version can port them. Measured in late November 2026 on the fire at `da065eb`, on a Ryzen 9 7950X under Windows 11.

**[measured]** means run on the release build and averaged as stated. **[derived]** is arithmetic on measured numbers.

## Summary

1. **The beads come from the trace of the velocity.** At 1/60 s the gas in a flame moves 4 to 10 cells a step on a 5 mm grid. One midpoint step over that distance lands off the path where the flow's speed changes across a few cells, at the flames' edges. The velocity carried along those edges picks up errors that roll up into chains of small eddies, which wrap the flame into rows of dark holes. Tracing in two half steps removes them. It takes one more lookup per trace, and tracing each cell once for all its fields, the faces included, keeps the transport within a few percent of its old cost. [measured]
2. **The beads were most of the repeated pattern in one place.** Behind an end-on log they stood in the same column for many seconds. Without them, what repeats is a broad flame over the same gap, which sways and changes shape. [measured, by eye]
3. **Gusts of room air at the opening** vary the draft, the air the flames entrain, the restless air's eddies and the air that reaches the wood, along the bed and over seconds. They are subtle, and the averaged measures of repetition do not move beyond their spread over seeds.
4. **The wood glows with the heat.** Each column of the bed has a surface temperature that the flames over it and the air that reaches it set, with a lag of about a second. Embers under the flames glow hotter than those away from them, and at intensity 0 the bed breathes in patches with the gusts, not all at once.

## How it was measured

`examples/dump.rs` prints the repetition measures with its others, from `examples/repeat/`. A scratch harness ran it over seeds and averaged.

- **Beads.** Every second frame, the flames' light up columns 5 mm apart, sampled every 2.5 mm over 32 cm from 2 cm above the bed. The change of each column since the last sample is taken, so whatever stands still drops out, such as the edge of a log. Its power spectrum is summed over the columns that show flame. The measure is the power at 1.2 to 3.2 cm, where the beads show, per unit of power at 4 to 16 cm, the flames' coarser shapes.
- **Rhythm and memory at a point.** The light on a grid 2 cm apart from 2 to 30 cm over the bed, every frame, less its mean over a second around each frame. The rhythm is the share of that swing within ±0.23 Hz of its strongest frequency between 1 and 12 Hz. The memory is how far it still correlates with itself 1 to 10 s later, as an rms.
- **The picture seconds later.** The same grid's light correlated with itself 5, 10 and 20 s later, averaged over every half second.

Measures that were tried and dropped: a peak of each column's spectrum over its trend, and the fine detail over the logs that stays in place a second later. The logs' edges dominate the first. The second is higher for smooth flames, whose little fine detail is mostly the grid's own interpolation.

## The beads

### Where they are

At 320x180 pixels, on a 5 mm grid, a flame rising beside an end-on log shows a zigzag chain of dark holes about 3 cm apart, as wide as one or two cells, along the edge between the flame and the cold wake above the log. Smaller chains show in most flame columns. They rise with the gas, and new ones form at the same place for seconds.

### What does and does not change them

One frame per variant, seed 1, 20 s into the fire, all else as on `da065eb`:

| Variant | Beads |
|---|---|
| As it is, 1/60 s | yes |
| 1/120 s and 1/240 s for everything | none |
| No vorticity confinement, or half of it | yes |
| No narrowing of the gas across the depth | yes |
| No puffing from the side views | yes |
| No draft, or no eddies of restless air | yes |
| Six pressure cycles instead of two | yes |
| Viscosity of 1.25 and 2.5 × 10⁻⁴ m²/s, in all air or in hot gas | yes |
| The whole transport in two half steps | none |
| The velocity's transport in two half steps, the rest in one | none |
| The heat, fuel and soot's transport in two half steps, the velocity in one | yes |
| The velocity traced in two half steps, sampled once | none |
| The heat, fuel and soot traced in two half steps, sampled once | yes |

So the beads come from the trace of the velocity, not from its interpolation: two traced half steps with one interpolation remove them, and viscosity up to twice the damping of a second interpolation does not. [measured]

The moving light's power at the beads' wavelengths, per unit at the coarser ones, six seeds at 320x180, 20 s each, relative to the transport as it was:

| Wavelength, cm | 16 | 8 | 5.3 | 4 | 3.2 | 2.7 | 2.3 | 2.0 | 1.6 | 1.3 | 1.0 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Velocity traced in two half steps | 1.13 | 0.99 | 0.86 | 0.75 | 0.69 | 0.64 | 0.62 | 0.61 | 0.59 | 0.60 | 0.67 |
| One trace per cell for all fields, two half steps | 1.17 | 1.00 | 0.82 | 0.67 | 0.58 | 0.54 | 0.51 | 0.50 | 0.46 | 0.45 | 0.51 |
| One trace per cell for all fields, one midpoint step | 1.04 | 0.98 | 0.96 | 0.97 | 0.95 | 0.93 | 0.92 | 0.93 | 0.91 | 0.90 | 0.92 |
| No vorticity confinement | 1.00 | 0.99 | 1.02 | 1.03 | 1.03 | 1.03 | 1.02 | 1.03 | 1.02 | 1.02 | 1.04 |

[measured]

### Why the trace

The midpoint rule traces back half a step at the velocity where the sample lives, looks up the velocity there, and takes the whole step at it. In a flame the gas moves 2 to 3 m/s, 4 to 10 cells of 5 mm a step, and at its edges the speed changes by most of that across two or three cells. The half step then lands on the other side of the edge, and the whole step at the velocity found there misses the path by cells. The velocity carried back along the edge takes these errors cell by cell, and they roll up into small eddies at the shear layer, which wrap the soot and the heat into holes. The web prototype, on a 2 mm grid, saw the spacing halve with the step. [derived]

Tracing in two half steps, each by the midpoint rule, and starting the second from the velocity the first found at its midpoint, keeps the trace on the path, with two lookups instead of one.

A trace seeded by the previous step's departure point, as weather models do, takes one lookup. It cut the power at 1.2 to 3.2 cm by 18 % against the two half steps' 50 %, and left a streaky texture. [measured]

### The fix and its cost

Each cell is traced once, in two half steps. Each face departs from the mean of its two cells' departure points, and the heat, fuel, soot and the velocity are all sampled at those points. That is 7 bilinear lookups per cell instead of 9, but the step does not get faster: the transport takes 1.53 to 1.65 ms a step at 320x160 against 1.44 to 1.61 on `da065eb`, one run of 1800 steps each in three interleaved pairs. [measured]

### What else it changes

The flames lose their holes, so they show more light and stand a little taller. Six seeds at 320x180, 40 s after 10 s, full bed: flame top 0.29 → 0.32 m, the flames' light 0.18 → 0.25 m², puffing per tongue 3.5 → 3.3 Hz, and the whole picture's swing within a third of a second 5.5 % → 4.7 %. [measured]

## Gusts at the opening

The chimney draws room air in through the open front of the hearth. That stream is turbulent even in a still room: about 0.3 m/s through an opening 0.3 to 0.4 m tall is a Reynolds number of several thousand. The room's own air moves too. So the air that reaches each stretch of the bed comes in gusts.

The model is a field along the bed, the inflow factor f(x, t), 1 on average:

- f = max(0.1, 1 + a · G(x, t)), with G the sum of three octaves of smooth value noise over position and time, divided by the root of the sum of their squared weights. The octaves have sizes 0.4, 0.2 and 0.1 m, lives 2.5, 1.0 and 0.4 s, and weights 1, 0.7 and 0.45. The largest is about as large as the opening is tall.
- The swing a = 0.15 + 0.25 · unrest, where unrest is the restlessness of the room's air that the `draft` control sets: 0.15 in a still room, about 0.45 at the default and about 1.5 at full draft.
- The noise is keyed from the fire's seed, through a key derived from another of the fire's noises, so the draws of the generator and the hearth each seed lays stay as they were.

It acts where the draft acts, column by column of the grid:

- **The stream past the wood.** The draft that carries the gas is multiplied by f, each face by the f of its column or the mean of its two.
- **Entrainment.** The air the gas draws in from in front and behind, which grows with its speed, is multiplied by f.
- **Restless air.** The eddies near the bed are multiplied by f, so a gust brings livelier eddies.
- **Smouldering char**, which gives off gas as fast as air reaches it, sees the draft's speed times f.
- **Sparks** ride on the same draft with its gusts, face by face, and so does the probe of the gas that the dump measures with.
- **The glow**, below.

Scaling the draft by a factor that changes along the bed is not divergence-free. The error is about the draft's speed across the bed times the gradient of f, 0.1 to 0.3 m/s times 0.3 over 0.2 m, which compresses the gas by a few percent while it passes. [derived]

Two other forms were tried and dropped, because they moved nothing measurable: a crossflow from the front in each side view, of up to 0.5 m/s at the floor with the gust, and twice the swing. [measured]

## Wandering hot spots

The stretches of wood that burn well creep back and forth along the wood, as glowing char flares where air reaches it and moves on as it burns through. The patches and the puffs of the sources' noise are looked up at x + w, with w = 0.1 m · N(x / 0.4 m, t / 8 s), N a smooth value noise in [−1, 1] keyed from the patches' noise. The total gas and its slow life stay as they were, so the sources still take turns while the fire stays calm. The vents, which decide which faces give off gas at all, keep their own slow drift.

## Glowing wood

Each column of the grid has a surface temperature θ over the embers' mean of 1230 K. It stands for the bed and the wood over it, which the picture shows one above the other and the flames heat together.

- **Heat from the flames.** F is the mean over the cells of air from the floor to 10 cm over the bed, about as high as the wood lies, of how far the gas burns above the heat the embers give it: (T − 500 K) / 850 K, from 0 to 1. The cells right by the wood hold fresh gas, too rich to burn, so the flame that heats the wood is the one that stands over it. F is averaged over 1.5 cm to either side, as a flame heats the wood near it.
- **Heat from the air.** Char burns faster where more air comes past, about as the square root of its speed (the burning rate of firebrands grows with the square root of the wind speed, see `fire-look.md`). The air is the inflow factor f of the column.
- **The surface.** θ moves toward its aim, 150 K · (√f − 1) + 60 K · F, at a rate of 1 / 0.8 s while it warms and 1 / 2.5 s while it cools. A gust of 1.26 times the mean gives +18 K, a full flame over the column +60 K. Near 1200 K the visible glow grows about as T¹⁹, so 18 K is about 40 % brighter. [derived]
- **Rendering.** The embers below a column of the frame glow at 1230 K + θ, less the cooling toward the ends of the bed as before, and each surface adds its own heat from the layout: veins, pieces, ash, and char far from hot faces. The blackbody table turns that into light, as before.

It replaces the embers' breathing by a clock-driven noise, 45 K times unrest, part of it the same over the whole bed, and the instant heating of a surface by the flames' near light, 260 K at full light. The near light still lights the wood, as reflected light, at once.

At 320x180, seed 3, 15 s at 30 frames a second, the bed's brightness per column: [measured]

| Fire | Bed brightness, 0 to 255 | Swing of a column over time | A column's correlation with the whole bed |
|---|---|---|---|
| `da065eb`, intensity 0 | 58 | 4.4 % | 0.89 |
| This change, intensity 0 | 63 | 4.9 % | 0.35 |
| `da065eb`, intensity 0.6 | 76 | 16 % | 0.33 |
| This change, intensity 0.6 | 104 | 8.8 % | 0.16 |

At intensity 0.6 most of the brighter bed is the brighter flames' light.

## Before and after

Six seeds at 320x180, 40 s after 10 s of fire, intensity 0.6, draft 0.3, chimney 0.8. Means with the standard error over seeds. [measured]

Six seeds, 40 s after 10 s of fire, intensity 0.6 unless named, draft 0.3, chimney 0.8, at 320x180 pixels (a 5 mm grid) and 160x90 (an 8 mm grid). Means over seeds, standard errors in the run files. Beads: the moving light's power at 1.2–3.2 cm per unit at 4–16 cm. Rhythm: the share of a point's fast swing in its strongest frequency. Memory: how far that swing keeps itself 1 to 10 s later. Alike: the picture's correlation with itself 5 and 20 s later. Embers: the bed's brightness each second, 5th and 95th percentile against the median, and its largest change from one second to the next. [measured]

| Size, spread | Beads | Rhythm | Memory | Alike 5 s | Alike 20 s | Flame top, m | Flames' light, m² | Embers 5 % / 95 %, largest change |
|---|---|---|---|---|---|---|---|---|
| 320x180, 0 | 0.093 → 0.023 | 30 % → 31 % | 0.062 → 0.062 | 0.56 → 0.60 | 0.34 → 0.37 | 0.22 → 0.22 | 0.025 → 0.028 | 0.83 / 1.14, 16 % → 0.87 / 1.18, 13 % |
| 320x180, 0.5 | 0.073 → 0.030 | 25 % → 26 % | 0.055 → 0.058 | 0.60 → 0.66 | 0.31 → 0.37 | 0.26 → 0.28 | 0.083 → 0.106 | 0.84 / 1.20, 13 % → 0.88 / 1.14, 10 % |
| 320x180, 1 | 0.080 → 0.041 | 25 % → 26 % | 0.056 → 0.058 | 0.54 → 0.62 | 0.32 → 0.36 | 0.29 → 0.31 | 0.171 → 0.239 | 0.90 / 1.21, 9 % → 0.93 / 1.19, 8 % |
| 160x90, 0 | 0.039 → 0.015 | 33 % → 33 % | 0.071 → 0.070 | 0.58 → 0.58 | 0.34 → 0.35 | 0.21 → 0.22 | 0.024 → 0.026 | 0.85 / 1.23, 18 % → 0.87 / 1.20, 15 % |
| 160x90, 0.5 | 0.068 → 0.016 | 31 % → 33 % | 0.065 → 0.068 | 0.63 → 0.66 | 0.29 → 0.33 | 0.27 → 0.28 | 0.089 → 0.099 | 0.85 / 1.24, 18 % → 0.86 / 1.14, 14 % |
| 160x90, 1 | 0.080 → 0.024 | 30 % → 33 % | 0.061 → 0.067 | 0.59 → 0.64 | 0.33 → 0.36 | 0.30 → 0.31 | 0.188 → 0.230 | 0.89 / 1.23, 12 % → 0.91 / 1.24, 11 % |
| 320x180, 1, intensity 0 | | | | 0.23 → 0.26 | 0.10 → 0.12 | | | 0.92 / 1.06, 3 % → 0.94 / 1.05, 4 % |

- The beads fall to between a quarter and a half of what they were.
- No other measure of repetition improves. The picture is 0.01 to 0.08 more alike 5 s and 20 s later, by about one to three standard errors, and the strongest rhythm takes a few percent more of the swing on the coarser grid. The flames without holes are smoother and hold their shape. These measures see that a flame stands over the same gap, which it should, more than they see a pattern replayed.
- At intensity 0 the whole bed's brightness swings a little less from second to second, because its stretches now breathe apart.
- By eye, the change shows where the measures do not. On `da065eb`, seed 2, a beaded column stood over one end-on log for 7.5 s of frames half a second apart. The flame over that gap on this change sways and changes its shape from frame to frame.

## The top of the scale

After #33 the wood gives off 500 litres a second per metre at 100%. At that rate the gas left its vents, the cells within 3 cm of the hot faces, at about 6 m/s: the release per volume there was about 200 per second, across a 3 cm layer. A few cells filled with fuel too rich to burn, the fast jets entrained room air and cooled before they burnt, and the flames turned dark and speckled. [derived]

Wood gives off more gas by flaming over more of its surface, not by blowing harder. So the gas of each source cell is held at or below what leaves its layer at 2 m/s, `EXIT` over the layer's thickness, which is 3 cm or a cell and a half. What that holds back goes, in this order, to the cells that give off gas now, in proportion to their gas, and then to every cell of burning wood that could, the ones the vents have closed included, in proportion to the gas their face gives off at most. So the wood gives off as much in all: first the gaps fill out, then the rest of the wood flames. Only where every cell of burning wood is full do they all give off more, alike. The limit follows the cell size through the layer.

Three seeds at 320x180, 20 s after 10 s. Flame top in metres; fuel the flames burn and their light, per metre of bed in sight. [measured]

| Bed, intensity | `9386a5b` | Bead fix, no limit | Limit at 2 m/s, as merged |
|---|---|---|---|
| Full, 60 % | 0.28 m, 34 l/s, 0.093 m² | 0.30 m, 35 l/s, 0.117 m² | 0.31 m, 35 l/s, 0.118 m² |
| Full, 80 % | 0.31 m, 62 l/s, 0.127 m² | 0.37 m, 79 l/s, 0.231 m² | 0.41 m, 83 l/s, 0.284 m² |
| Full, 90 % | 0.31 m, 72 l/s, 0.120 m² | 0.41 m, 111 l/s, 0.267 m² | 0.46 m, 121 l/s, 0.411 m² |
| Full, 100 % | 0.25 m, 70 l/s, 0.084 m² | 0.39 m, 143 l/s, 0.259 m² | 0.49 m, 171 l/s, 0.559 m² |
| Compact, 60 % | 0.23 m, 27 l/s, 0.053 m² | 0.23 m, 27 l/s, 0.053 m² | 0.23 m, 27 l/s, 0.053 m² |
| Compact, 80 % | 0.28 m, 56 l/s, 0.088 m² | 0.32 m, 62 l/s, 0.137 m² | 0.34 m, 64 l/s, 0.149 m² |
| Compact, 90 % | 0.23 m, 60 l/s, 0.065 m² | 0.34 m, 89 l/s, 0.166 m² | 0.38 m, 99 l/s, 0.247 m² |
| Compact, 100 % | 0.17 m, 57 l/s, 0.031 m² | 0.35 m, 126 l/s, 0.174 m² | 0.41 m, 152 l/s, 0.362 m² |

- The limit does not touch 60 %: the hot spots there give off less than it allows.
- With the limit the beads stay away at the top of the scale: the moving light's fine power is 0.03 to 0.05 at 100 %, against 0.09 to 0.13 without it.
- Limits of 0.5 and 1 m/s, in a first version that spread the gas over the cells giving off gas now only, held every such cell at the limit from 80 % or 90 % up and lost gas. A limit of 2 m/s grows the fire evenly to 100 %. In review that first version still let a compact bed's few open cells reach 9.5 m/s while the closed ones had room, and lost up to 2 % of the gas after its last round. The version merged fills the closed wood too and loses none, and its flame tops and fuel burnt match the first version's within their spread over seeds.
- The pressure solve's largest residual over a 25 s burn at 100 %, in `fields_stay_finite_and_bounded`, fell from 0.049 to 0.026 m/s, so that test is back to a single bound of 0.05.

## Cost

Timers on each part of a step, counted only in the bench's measured window after the 8 s opening, `ttfp --bench standard --headless`: 320x100 cells, a grid of 320x160 and 7 side views, on a Ryzen 9 7950X that other work loaded on and off. The two builds ran in alternating pairs. Because the machine's speed drifted between runs, each part is given as a share of the front grid's solver step in the same run. [measured]

| Part | `9386a5b` | This change |
|---|---|---|
| Side views | 25.5 to 26.1 % | 25.6 to 25.8 % |
| The wood's gas, with creeping and the limit | 4.9 to 5.1 % | 6.1 to 6.5 % |
| Eddies of restless air | 2.4 to 2.5 % | 2.4 to 2.5 % |
| Gusts | none | 0.13 to 0.14 % |
| Glow | none | 0.15 to 0.19 % |

So the parts this change adds cost about 1.5 % of the front grid's step. The transport costs what it did: timed per pass over whole runs of `--bench quick --headless`, the front grid's transport took 665 to 691 µs a step against 699 to 714 µs on main, and the side views 384 to 402 µs against 406 to 414 µs. The whole step of that bench was 12 to 16 % slower in one set of 7 interleaved pairs and between 2 % slower and 2 % faster in a set of 9, as the load around them changed. The render, whose code did not change, moved by up to 80 % between those sets.

## What was not done

- **Gusts in the side views.** A crossflow from the front in each side view is where room air from the opening physically goes, but up to 0.5 m/s of it changed nothing measurable, so it was left out.
- **A temperature per surface element in two dimensions.** The bed and the wood above it share their column's temperature. The picture cannot show the depth, and along the bed is where the variety shows.
- **Burning limited by mixing.** In the model rich gas burns at a fixed rate and air only cools it. Burning that keeps pace with the air the gas entrains would also let rich flames stay hot longer. The limit on the release was enough for the top of the scale, so the combustion was left as it is.
- **The chimney's pull following the fire's heat.** A hotter fire draws harder through the flue, which would breathe the whole bed with the flames. It would be a few lines, but the gusts and the flames already move the glow.
