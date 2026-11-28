# How a hearth fire looks, and how to reproduce it

Research for step 1c. It refines the fire core that `PLAN.md` already chose: a 2D grid fluid solver with combustion on the CPU, a blackbody renderer, glow and a tone map. It does not reopen that choice. Step 3a tunes the fire against the checklist in this report.

Each claim carries a tag. **[read]** links the primary source I read. **[abstract]** means I read only the abstract or a search summary of the linked work. **[recalled]** means I know it but did not check it this time. **[derived]** is my arithmetic on sourced numbers. **[proposed]** is my own tuning choice, to be judged by eye.

## Recommendations

1. **Simulate in metres and seconds, in real time.** Map the window height to a fixed physical height of about 0.9 m, whatever the number of rows. Width follows the window aspect. Then gravity, buoyancy and the puffing rate come out right at every window size, and a wider window gets a wider fire, not a stretched one. A pixel is then 0.5 to 2.5 cm.
2. **Treat the 2D grid as a slice through a line fire.** A 2D solver models a fire that is infinitely deep. Parameterize the fuel by heat release per metre of fuel bed, `Q'`, not by total heat release. Flame height then does not change with window width, which is what `VISION.md` asks for.
3. **Use the fire correlations as a scale reference, not as targets for the whole frame.** Heskestad's flame height and the puffing formula come from round burners, and their `D` is the fuel-inlet diameter [read][xia]. A hearth has no such diameter: neither a gap between logs nor the bed width sets it. The worked numbers for a 0.4 m round burner (mean heights 0.18, 0.37 and 0.62 m; puffing at about 2.4 Hz) give the scale. Judge puffing per tongue: each tongue swells and sheds at a few hertz, and its neighbours need not be in step. Turbulent line flames grow as `Q'^(2/3)` [abstract][yc]; a quantitative line-fire target needs the coefficient from that paper. Check the solver's time-averaged centreline velocity and temperature at stated heights against McCaffrey's relation `V ≈ 0.9 √(2 g z ΔT / T₀)`, in the solver fields, not in the PNGs.
4. **Brightness is almost all temperature, so keep the temperature noise small.** Near 1200 K, visible blackbody power grows like `T^19` [derived from [bb]]. A −30 K dip dims it by about 38 % and a +30 K rise brightens it by about 60 %, before tone mapping [derived]. Put the randomness into the flow and the fuel supply, never as noise added to the temperature.
5. **White balance, then a per-channel filmic curve, then an explicit highlight desaturation.** Take a warm white of about 4000 to 5000 K as the adapting white and map it to display D65, on unclipped tristimulus values. Even then a 1500 K core has negative blue [derived], and any curve that maps zero to zero leaves it at zero. Saturated red and green then give bright yellow, never near-white. So blend the hottest highlights toward display white explicitly. That gives the yellow-white core the vision asks for. A tone map on luminance alone keeps the whole fire one orange.
6. **Add the two physics terms that make a coarse 2D fire look full:** thermal expansion where fuel burns, as a divergence source in the pressure solve, and a weak drag on large scales. 2D turbulence passes energy to ever-larger eddies. Without the drag, the window fills with a few big slow vortices.
7. **Drop what does not survive the resolution, and name it.** The blue reaction zone of a wood fire is thinner than a pixel, but it runs along several pixels at the flame root and adds faint light to each. Keep it as a rare, faint blue tint at the roots of wood flames, and as a clearly visible base only for gas. Fine flame wrinkles, smoke wisps and the char grain are gone too. Puffing, leaning, tip detachment, the colour gradient with height, ember breathing and sparks all survive.

## What the eye sees in a hearth fire

### Structure and size

- A buoyant fire has three zones on its centreline: continuous flame, an intermittent zone where flame clumps rise and break off, and a plume with no visible flame [read][mcc]. The zone limits scale with `z / Q^(2/5)`: continuous below 0.08, intermittent from 0.08 to 0.20, plume above, in m/kW^(2/5) [read][mcc].
- The visible tip in a 1 s photograph sits at about `z = 0.2 Q^(2/5)`. There the mean temperature rise is only about 320 °C [read][mcc]. The mean is low because the zone is mostly air. The flame clumps passing through are much hotter.
- In the continuous zone the time-mean temperature rise is about 800 °C, independent of fire size, as measured with thermocouples on a 0.3 m gas burner [read][mcc]. Thermocouples read low in flames [read][mcc].
- Mean flame height (Heskestad): `L = 0.235 Q^(2/5) − 1.02 D`, with `L` and `D` in m and `Q` in kW. The correlation holds for `Q^(2/5)/D` from about 7 to 700 [read in a later paper that lists it][hesk]; the original is Heskestad 1999 [recalled].
- A burning wood surface releases about 100 to 200 kW/m² [read][mcc]. Dry wood holds about 15 to 18 MJ/kg [recalled]. An open fire burning 2 to 9 kg/h then releases about 8 to 45 kW [derived].
- A sooty wood flame 0.3 m thick is optically thin. Its emissivity is roughly 0.2 to 0.4, so you see the logs and the dark through it [recalled: absorption coefficients of about 0.5 to 1.5 m⁻¹ for wood flames].

### Colour and its cause

- The yellow-orange of a flame is blackbody-like emission from hot soot. The blue or blue-green near the base is line emission from radicals in the reaction zone [read][nfj].
- The blue comes from CH* near 431 nm and the blue-green from the C₂* Swan bands, strongest at 516 nm [abstract][chem].
- In wood flames the blue zone is dim and sits under the sooty flame front. It is often too weak to see with the naked eye [read][lai]. Dim, not absent.
- Two-colour pyrometry on small burning wooden rods measured soot temperatures from about 870 to 1800 °C [read][lai]. Buoyant hearth flames are cooler on average than that upper value [recalled]. For simulation, use a peak of 1400 to 1600 K and let flame gas leave the visible range near 1000 K.
- Blackbody colours relative to a D65 white in sRGB are: 1000 K `#ff3800`, 1200 K `#ff5300`, 1500 K `#ff6d00`, 2000 K `#ff8912`, 3000 K `#ffb46b` [read][bb]. The table maps colours into the sRGB gamut [read][bb]: below about 2000 K the unclipped blue is negative, so these swatches have zero blue [derived]. Visible power rises about 2900-fold from 1000 to 1500 K [derived from [bb]].
- So no part of a wood flame is white in colour. The near-white core is overexposure, in the eye and in the camera [derived]. A red glow first becomes visible at about 800 K, the Draper point [recalled].
- Soot does not emit as a grey body. Its visible emissivity falls with wavelength, roughly as `λ^-1.39` (Hottel and Broughton), which makes soot look slightly yellower than a blackbody at the same temperature [recalled; I could not find the original].

### Motion

- Buoyant flames puff at `f ≈ 1.5 / √D` Hz, or `f = 0.48 √(g/D)`, with `D` the fuel-inlet diameter in m [read][xia], after Cetegen and Ahmed [abstract][cet]. A 0.4 m round burner puffs at about 2.4 Hz, a 10 cm one at about 4.7 Hz [derived]. A bed of logs has no single inlet diameter, so these bracket the scale of a tongue's puffing. They do not predict the frequency of the whole frame.
- Line fires follow their own scaling: turbulent flame length grows as `Q'^(2/3)`, and velocity and temperature scale with flame length much as in round fires [abstract][yc].
- The puff comes from a toroidal vortex that grows at the flame base and detaches once per cycle [read][xia]. In 2D the torus becomes a pair of counter-rotating vortices [recalled].
- A 0.3 m burner pulsed in a narrow band around 3 Hz. Each cycle is an eruption, a stretching and a breaking of the flame envelope [read][mcc].
- Pressure fluctuations are about 35 % of the mean on the centreline and approach 100 % at the edges [read][mcc]. The edge of a fire is far more restless than its core.
- In the continuous zone the time-mean centreline velocity is `V = 6.8 √z` m/s, the same for every fire size. In the intermittent zone it is `V = 1.9 Q^(1/5)` [read][mcc]. That gives about 3.5 m/s at 25 cm [derived].
- Visible flame shapes move only 1.1 to 1.8 m/s, 2.5 to 3 times slower than the gas [read][mcc]. Tune motion against the visible speed, not the gas speed.
- Hot gas leaving the reaction zone turns outward because it expands. Modelling this expansion makes flames look fuller [read][nfj].

### Embers, logs, sparks and smoke

- Imaging pyrometry of smouldering embers of 6.4 mm maple rods found 750 to 1070 °C, with a mean of 930 °C (about 1200 K). Visible emissivity times ash transmittance averaged 0.73 [read][umd].
- Ember temperature rises with the air speed past it [read][umd]. The burning rate of firebrands grows with the square root of the wind speed [abstract][wf].
- This is the breathing in `VISION.md`: the draft speeds up char oxidation, the ember heats by tens of kelvin, and the glow brightens. Near 1200 K, 100 K means a factor of about 4.7 in brightness [derived from [bb]]. So I propose breathing amplitudes of 10 to 40 K [proposed]. The response is asymmetric: −30 K gives about −38 % and +30 K about +60 % in emitted power, before tone mapping [derived]. The char responds over seconds because of its heat capacity [recalled].
- Charring timber cracks mostly perpendicular to the grain. In pine the cracks are straight, in spruce they branch [read][char]. Checks also open along the grain [read][char]. Together they give the familiar pattern of rectangular blocks, a few centimetres across [recalled].
- Softwood chars at about 0.65 mm/min under a standard fire [abstract][ec5]. Over a two-hour evening a log loses a few centimetres per side [derived].
- Pops come from trapped moisture and sap that turn to steam and burst out. They throw embers. Softwood and wet wood pop more [abstract][pop].
- Sparks are glowing char particles, about 1000 to 1300 K when they leave. They burn out or fall within about 0.5 to 3 s [recalled]. Small ones follow the plume. Larger ones lag and arc back down [recalled; firebrand lofting depends on thickness and density [abstract][brand]].
- A well-drawing fire burns almost all of its soot inside the flame. Visible smoke comes at lighting, from wet wood and from a smouldering fire [recalled].

## How the eye and a camera turn this into a picture

- The eye adapts to the colour of the light, and the fire is bright enough to drive that adaptation. Nguyen, Fedkiw and Jensen used a von Kries transform to the white of the hottest temperature in the fire [read][nfj].
- Full adaptation to the flame makes the fire look white and yellow and removes the gradient to red. For a terminal, the viewer is adapted to the screen and the room, and the fire fills only part of their view. CIECAM02 models partial adaptation with a factor `D` from 0 to 1. `D` grows with the luminance of the adapting field [abstract][ciecam].
- Nguyen et al. map the white of the adapting spectrum to the monitor white with a von Kries transform on raw XYZ (their equation 23) [read][nfj].
- Recommendation: the same transform, with an assumed adapting white of 4000 to 5000 K mapped to display D65. That is a partial adaptation. The direction matters: mapping D65 toward 4500 K would warm the image further. Keep the values unclipped until the end. Tune the white by eye against the checklist.
- Even so, a 1500 K swatch adapted from a 4500 K white has blue of about −0.08 relative to green in linear sRGB. From a 3000 K white it is about +0.04 [derived, with an analytic fit of the CIE 1931 functions]. The white balance alone cannot make the core white.
- A camera with daylight white balance shows a fire as orange, with a yellow-white clipped core. A camera at tungsten balance (3200 K) shows it yellower [recalled]. Both clip the core. The vision's "yellow that is almost white" is that clipping.
- Exposure: the dark surround is part of the picture. Expose for the flames. Set exposure so that the continuous flame zone maps to 2 to 8 times display white. Tips and embers then land in the visible middle, and the core clips toward white [derived; tune].
- Tone map: per channel, with a soft shoulder (Reinhard `x/(1+x)` or a Hable-style filmic curve), applied in linear light before the sRGB transfer [recalled]. Per-channel saturation shifts the hue from orange to yellow as brightness grows. That shift is what makes a fire read as hot [recalled].
- A curve that maps zero to zero keeps a zero channel at zero at every exposure. Through per-channel Reinhard, a 1500 K swatch with zero blue stays at zero blue from 1 to 64 times exposure [derived]. So add a highlight desaturation: after exposure, blend each pixel toward display white by a weight that rises with its luminance above display white [proposed]. Blending a yellow toward white gives pale yellow, never blue-white. Check a 1500 K swatch through the actual exposure, curve and desaturation, and look for a yellow-white result.
- Glow: scatter in the eye and in a lens spreads a small part of very bright light into a halo [recalled: Spencer et al. 1995]. At 1 to 2.5 cm per pixel, use a small Gaussian of 2 to 4 pixels carrying 2 to 5 % of the energy. Too much glow at this resolution turns the fire into mush. The wide, faint light on the walls belongs to the scene lighting, not to the glow.

## Graphics literature and practice

| Work | What it contributes | Cost | Fit for a 2D grid of ≤ 300k cells on one core |
|---|---|---|---|
| Stam 1999, stable fluids [recalled]; Stam 2003 for games [read][stam03] | Semi-Lagrangian advection, pressure projection, Gauss–Seidel relaxation. Stable for any time step. | Low. The projection dominates. | The base. Numerical dissipation is its known weakness. |
| Fedkiw, Stam, Jensen 2001 [read][fsj] | Vorticity confinement `ε h (N × ω)`. Buoyancy from temperature and density. Staggered grid. Monotonic cubic interpolation. | Confinement is cheap. Their cubic cost 18 times their linear step (0.1 against 1.8 s per frame) [read][fsj]. | Confinement yes. Its strength is the main knob for how often tips detach. Use MacCormack, below, instead of the cubic. |
| Selle et al. 2008, MacCormack [abstract][mac] | Second-order, unconditionally stable advection from two semi-Lagrangian steps and a limiter. | About two advections per field. | Yes, for temperature, fuel and soot. It keeps flame edges sharp at a few pixels across. |
| Nguyen, Fedkiw, Jensen 2002 [read][nfj] | Separate fuel and products; expansion at the reaction front; reaction coordinate `Y`; cooling `∂T/∂t = −c_T ((T−T_air)/(T_max−T_air))⁴`; blackbody render with adaptation. Values used: `c_T` = 3000 K/s, buoyancy 0.15 m/(K s²). | The level set and the ghost fluid method are expensive. | Take the expansion (as a divergence source), the `T⁴` cooling and the colour pipeline. Skip the level set: the blue core it tracks is below one pixel here. |
| Lamorlette and Foster 2002 [abstract][lf] | Procedural flame spines advected by wind fields, stochastic flicker and Kolmogorov noise. Built for art direction. | Low. | Not as the core. Useful as a reference for what artists add: a flicker spectrum and noise across scales. |
| Pegoraro and Parker 2006 [abstract][pp] | Spectral absorption, emission and scattering from molecular physics. Refraction. Tone mapping that simulates visual adaptation. | High: spectral ray marching. | Only the conclusion: adaptation and tone mapping decide whether a fire looks right. |
| Horvath and Geiger 2009 [abstract][hg]; patent [read][hgp] | Film-quality fire from a coarse 3D simulation refined in many 2D slices that face the camera. | GPU, many slices. | The strong lesson: a 2D slice that faces the viewer is enough for convincing fire. That supports the plan's 2D choice. |
| Kim et al. 2008, wavelet turbulence; Hong, Shinar, Fedkiw 2007, wrinkled flames [recalled] | Detail below the grid scale; flame-front instabilities. | Medium to high. | No. The detail is below our pixel. |
| Doom fire (PSX) [abstract][doom] | A heat buffer, each pixel passes its heat upward with a random sideways shift and a decay, then a palette. | Tiny. | No physics: it looks like an effect, not a fire. Fine as a reference for the cheapest look we must beat. |
| Shader fires from noise (fBm advected upward) [recalled] | Pleasant at a glance, free of state. | Low. | No for flames: no physics and it loops in character. Fine for slow textures below the grid: ash and crack patterns, ember mottling. |

## Recommendations for this project

### Fields and boundaries

- Velocity `(u, v)` on a staggered grid. Temperature `T` in kelvin. Fuel gas `F`. Soot `S`. Solid mask for logs and the floor.
- Ambient air at 293 K. The bottom and the logs are walls. The top is open, so plumes and vortices leave. The sides are open to inflow, so the fire can entrain air.
- Buoyancy from density: `a = g (T − T₀) / T`. At 1100 K that is about 7.2 m/s² [derived]. This divides the buoyant force by the ambient density, which is the approximation of a solver with one constant reference density. Dividing the same force by the hot gas's own density gives `g (T − T₀)/T₀`, about 27 m/s² [derived]. The factor of four comes from the inertia the model chooses. Start from the constant-density form. Nguyen et al. used a stronger buoyancy on a coarse grid [read][nfj], so expect some tuning.
- A weak linear drag on the velocity field, with a time constant of about 1 to 3 s [recalled; tune]. It stops 2D large-scale vortices from piling up [recalled: the inverse energy cascade of 2D turbulence].

### Combustion and cooling

- The fuel bed and hot log faces inject fuel gas at a rate set by `intensity`. Flames rise from the gaps between logs and from their undersides, where the wood is hottest [recalled].
- Fuel burns where `T` is above an ignition threshold of about 600 to 700 K [recalled]. `rate = k · F` with constant `k` is only a fuel-decay approximation: it burns fastest in the most fuel-rich cell, even where no air reaches it. With expansion coupled to that rate, the unmixed fuel core would swell and glow.
- Recommendation: limit the rate by a local air estimate, `rate = k · F · (1 − F)`, with `F` the fuel fraction (1 in the injected gas) and `k` of a few per second [proposed; tune `k` for flame length]. It needs no new field, costs one multiply, and puts the heat where entrained air meets fuel, as in a diffusion flame.
- Burning releases heat, makes soot in proportion to the burn rate, and adds a divergence source for the expansion. At fixed pressure and composition the source is `∇·u = (1/T) DT/Dt` in 1/s, from the local heating by the reaction alone [derived]. Through the whole reaction a parcel expands by `T_after / T_before`, about 5 from 300 to 1500 K. Nguyen et al. instead enforce a velocity jump across the reacting interface [read][nfj]. Without their level set, the volume source is the cheap form.
- Soot oxidizes while it is hot, above about 1300 K, and with air around it [recalled]. That makes tips fade out instead of turning into smoke. What survives cools into a faint smoke field.
- Cooling: radiative loss in proportion to soot times `(T⁴ − T₀⁴)`, or the cheap Nguyen form [read][nfj]. Mixing with entrained air does the rest, through the flow.

### Physical scale and time

- Window height 0.9 m. At 80 pixels, a pixel is 1.1 cm. At 40 pixels it is 2.25 cm [derived].
- Real time: one simulated second is one wall second. A 2.4 Hz puff is then about 12 frames per cycle at 30 frames per second [derived].
- Gas reaches 3 to 4 m/s [read][mcc]. Compute the sub-step count from the simulation cell width `Δx`: `n = ceil(v_max · Δt_frame / (3 · Δx))` keeps the CFL number at 3 or below. At 30 frames per second, 4 m/s and 1 cm cells, that is 5 sub-steps, at a CFL number of 2.7. Smaller cells need more [derived; measure].

### Controls mapped to physics

| `intensity` | `Q'` per metre of bed | Total for a 0.4 m bed | Heskestad mean flame height, 0.4 m round burner (reference) |
|---|---|---|---|
| 0.0 | about 0 | about 0 | none: embers only, a stray flamelet |
| 0.3 | 25 kW/m | 10 kW | 0.18 m |
| 0.6 (default) | 50 kW/m | 20 kW | 0.37 m |
| 1.0 | 100 kW/m | 40 kW | 0.62 m |

Heights are derived from [hesk] for a round burner of the same total heat. They set the scale, not a target: a line fire's height grows as `Q'^(2/3)` [abstract][yc], so the ratio from 0.3 to 1.0 would be about 2.5, not 3.4 [derived]. At 10 kW the correlation sits just below its range. Tips reach well above the mean, up to about `0.2 Q^(2/5)`: 0.66 m at 20 kW [derived from [mcc]]. Keep `Q'` fixed as the window widens.

`draft` should not create the puffing. Puffing is intrinsic. `draft` changes:

- the chimney pull, as a mean upward flow at the top of 0 to 0.5 m/s [recalled; tune];
- slow side gusts at the inflow, 0.05 to 0.5 Hz, up to ±0.3 m/s [recalled; tune], which make tongues lean;
- the air reaching the embers, and so their oxidation rate and glow, through `rate ∝ √(air speed)` [abstract][wf].

### Wood against gas

- **Wood:** irregular fuel release in time and along the bed, so tongues come and go. Sooty, yellow-orange flames. Embers, char, cracks, pops, sparks. Blue only as a rare faint tint at flame roots.
- **Gas:** a fixed row of burner ports with a steady supply. Puffing is more regular, which is still not a loop. Less soot, so more transparent and dimmer flames. A visible blue base of a few centimetres, then yellow-orange tips. No pops, no sparks, ceramic logs that glow faintly [recalled: decorative burners are tuned for less primary air to get yellow flames]. Lower total heat, about 5 to 12 kW [recalled].

### Logs, embers and sparks in the later steps

- **Logs:** solid cells in the grid. A surface temperature field, a char depth and a crack mask from procedural noise in rectangular cells (perpendicular and parallel to the grain) [read][char]. Cracks glow at the ember temperature, faces stay dark char. Fuel release is highest on the hot faces that look at other logs and at the bed.
- **Embers:** a 1D temperature field along the bed with a thermal time constant of a few seconds. It relaxes toward a temperature set by the local air speed. Mean about 1200 K, as measured on small maple embers [read][umd]. Breathing of ±10 to 40 K [proposed]. A dark ash crust as a mask that sheds now and then.
- **Sparks:** particles with drag toward the local flow velocity and a little gravity. Start at 1100 to 1300 K. Cool and shrink over 0.5 to 3 s. Draw them additively with sub-pixel splatting and a motion streak of `v · Δt_frame`: at 2 m/s and 30 frames per second a streak is 6.7 cm, several pixels [derived].
- **Rates at default `sparks`:** a few sparks a minute, and a pop that throws 5 to 20 every few minutes [recalled; tune to `VISION.md`: "few", "now and then"].

### What survives at 1 to 2.5 cm per pixel

- Survives: the zones and the gradient with height, puffing, leaning, tongues that split and tips that detach (a detached clump is 3 to 10 cm across, so 2 to 8 pixels), transparency, ember breathing, crack veins as single bright pixels, sparks as streaks. The blue zone of wood flames survives as a faint tint at the root: the sheet is thinner than a pixel, but it adds a little light to each pixel it runs through.
- Does not: flame-front wrinkles, smoke wisps, wood grain. Name each as an unhandled corner and do not fake it with noise.

## Look checklist

Each check names its capture. Defaults apply unless the check says otherwise.

- **[clip]** 5 s of consecutive frames at defaults, after the fire has settled. For colour and motion.
- **[apart]** single frames from one run, at least 2 minutes apart. For variety.
- **[long]** 10 minutes at defaults, watched in a terminal or dumped at a few frames per second. For event rates and ember breathing. A 5 s clip can rightly hold no sparks at all.
- **[runs]** named comparison runs, each against a default run of the same seed: `draft` 0 and 1, `intensity` 0, two window widths, `fuel` gas.

1. [clip] The brightest pixels sit low in the flames, within the lowest third of their height. They are not in the tips and not in the embers.
2. [clip] Going up, colour moves from a near-white yellow, through orange, to a deep red, then to black. No green, no pink, no grey.
3. [clip] The flame core reaches a pale yellow-white. It never stays saturated yellow and never turns blue-white.
4. [clip] Logs, embers or black show through the thin outer parts of the flames.
5. [clip] The time-mean flame top sits in the middle of the window, roughly 0.3 to 0.45 m above the bed (the round-burner reference gives 0.37 m). Single tips reach higher. The top fifth of the window is dark except for sparks.
6. [clip] Each tongue swells and sheds at a few hertz, about 2 to 5 Hz, counted per tongue. Neighbouring tongues are out of step, and the total bright area never pulses as one.
7. [clip] At least one tip detaches and fades within 0.5 s, every second or so. No detached clump survives above 0.8 m.
8. [clip] Visible shapes rise at about 1 to 2 m/s: a clump moves 3 to 7 cm per frame at 30 frames per second.
9. [clip] The edges of the fire move much more than its core.
10. [clip] No two frames 1 s apart look alike. [apart] Frames minutes apart show a different arrangement of tongues.
11. [long] Embers glow orange-red, dimmer than the flame core, under dark patches of ash. Over 10 s their displayed brightness, after tone mapping, swells and fades slowly by tens of percent, never in flashes.
12. [clip] Char faces are near black. Their cracks and edges glow.
13. [long] Sparks are rare and bright: a few a minute, and a pop now and then. They move fast, curve, change from yellow to red, and vanish within a few seconds.
14. [clip] Above the flames there is no grey smoke. At most a faint warm haze.
15. [runs] With `draft` at 0 the fire still puffs. At 1 the tongues lean and gust but the fire stays a fire.
16. [runs] At `intensity` 0 there are no standing flames, only embers and a rare small flamelet.
17. [runs] A wider window gives a wider fire with the same flame height.
18. [runs] A gas fire has a visible blue base, steadier and more transparent flames, and no sparks.
19. [clip] Now and then a wood flame shows a faint blue tint at its root, never a blue band.

## Proposed changes to PLAN.md

1. **Pipeline, simulate:** add "in metres and seconds at real time, with the window height mapped to a fixed physical height (about 0.9 m) and fuel given per metre of bed". It fixes "natural proportions" for every window size.
2. **Pipeline, simulate:** add "thermal expansion at the reaction, density-based buoyancy and a weak large-scale drag" next to buoyancy and vorticity confinement.
3. **Pipeline, render:** say "a partial white balance that maps a white of about 4500 K to display D65, a per-channel filmic tone map, and a highlight desaturation toward display white", and add motion streaks for sparks.
4. **Verification:** let `examples/dump.rs` print three measurements: the time-mean flame height; the puffing frequency per tongue, from the luminous area in narrow columns; and the solver's time-averaged centreline velocity and temperature at stated heights (for example 0.1, 0.25 and 0.5 m), set against `0.9 √(2 g z ΔT / T₀)`. Image tracking of luminous shapes stays a separate check of visible motion (checklist item 8). Step 3a tunes against these and the checklist. They are physical references, not pinned pixels, so they fit the house rule on tests.

## Sources

[mcc]: https://nvlpubs.nist.gov/nistpubs/Legacy/IR/nbsir79-1910.pdf
[xia]: https://arxiv.org/pdf/1803.10400
[yc]: https://www.sklfs.ustc.edu.cn/2011/0815/c5854a359758/page.htm
[cet]: https://doi.org/10.1016/0010-2180(93)90090-P
[hesk]: https://arxiv.org/pdf/2008.12209
[nfj]: https://graphics.stanford.edu/papers/fire-sg02/fire_final.pdf
[fsj]: https://web.stanford.edu/class/cs237d/smoke.pdf
[stam03]: https://www.dgp.toronto.edu/public_user/stam/reality/Research/pdf/GDC03.pdf
[mac]: https://yingjie.math.gatech.edu/publications/SFKLR.pdf
[lf]: https://history.siggraph.org/?p=118466
[pp]: https://diglib.eg.org/items/60274f05-4f1f-451c-8e86-bc203abd016d/full
[hg]: https://history.siggraph.org/?p=108799
[hgp]: https://patents.google.com/patent/US8289327B1/en
[doom]: https://fabiensanglard.net/doom_fire_psx/
[bb]: http://www.vendian.org/mncharity/dir3/blackbody/UnstableURLs/bbr_color.html
[lai]: https://etheses.whiterose.ac.uk/id/eprint/29512/
[chem]: https://core.ac.uk/download/96748447.pdf
[umd]: https://drum.lib.umd.edu/bitstreams/3d246c64-1f4f-4d11-99e9-56c4d8e60c12/download
[wf]: https://publish.csiro.au/WF/fulltext/WF23151
[brand]: https://lup.lub.lu.se/search/files/193178262/Leo_Menzemer_Master_thesis.pdf
[char]: https://acris.aalto.fi/ws/portalfiles/portal/153290541/1-s2.0-S0379711224001449-main.pdf
[ec5]: https://orbi.uliege.be/bitstream/2268/36036/1/2009%20Assessment%20of%20Eurocode%205%20charring%20rate%20calculation%20methods-FT-Authors.pdf
[pop]: https://theconversation.com/curious-kids-why-does-wood-crackle-in-a-fire-126346
[ciecam]: https://en.wikipedia.org/wiki/CIECAM02

- McCaffrey, *Purely buoyant diffusion flames: some experimental results*, NBSIR 79-1910, 1979: [mcc]
- Xia and Zhang, *Flickering of buoyant diffusion flames: a vortex dynamics revisit*, 2018: [xia]
- Cetegen and Ahmed, *Combustion and Flame* 93, 1993: [cet]
- Yuan and Cox, *An experimental study of some line fires*, Fire Safety Journal 27, 1996: [yc]
- A luminous flame height paper that tabulates Heskestad's correlation: [hesk]
- Nguyen, Fedkiw, Jensen, *Physically based modeling and animation of fire*, SIGGRAPH 2002: [nfj]
- Fedkiw, Stam, Jensen, *Visual simulation of smoke*, SIGGRAPH 2001: [fsj]
- Stam, *Real-time fluid dynamics for games*, GDC 2003: [stam03]
- Selle et al., *An unconditionally stable MacCormack method*, 2008: [mac]
- Lamorlette and Foster 2002: [lf]. Pegoraro and Parker 2006: [pp]. Horvath and Geiger 2009: [hg], and the patent [hgp].
- Sanglard, *How DOOM fire was done*: [doom]
- Charity, blackbody colour table: [bb]
- Lai, *The study of fire spread on an inclined wooden surface by multiple spectrum imaging systems*, PhD, University of Sheffield, 2021: [lai]
- A thesis on CH* and C₂* chemiluminescence: [chem]
- Kim, *Imaging pyrometry of smouldering wood embers*, PhD, University of Maryland, 2019: [umd]
- Wind tunnel study of burning firebrands, *International Journal of Wildland Fire*: [wf]. Firebrand lofting thesis, Lund: [brand]
- Rinta-Paavola et al., *Experimental observation of crack formation on surface of charring timber*, Fire Safety Journal, 2024: [char]
- Eurocode 5 charring rate assessment: [ec5]. On popping wood: [pop]. CIECAM02: [ciecam]
