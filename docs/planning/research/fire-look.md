# How a hearth fire looks, and how to reproduce it

Research for step 1c. It refines the fire core that `PLAN.md` already chose: a 2D grid fluid solver with combustion on the CPU, a blackbody renderer, glow and a tone map. It does not reopen that choice. Step 3a tunes the fire against the checklist in this report.

Each claim carries a tag. **[read]** links the primary source I read. **[abstract]** means I read only the abstract or a search summary of the linked work. **[recalled]** means I know it but did not check it this time. **[derived]** is my arithmetic on sourced numbers.

## Recommendations

1. **Simulate in metres and seconds, in real time.** Map the window height to a fixed physical height of about 0.9 m, whatever the number of rows. Width follows the window aspect. Then gravity, buoyancy and the puffing rate come out right at every window size, and a wider window gets a wider fire, not a stretched one. A pixel is then 0.5 to 2.5 cm.
2. **Treat the 2D grid as a slice through a line fire.** A 2D solver models a fire that is infinitely deep. Parameterize the fuel by heat release per metre of fuel bed, `Q'`, not by total heat release. Flame height then does not change with window width, which is what `VISION.md` asks for.
3. **Calibrate against three numbers, not by eye alone.** Mean flame height should follow Heskestad's correlation for the equivalent hearth fire (the table under "Recommendations for this project"). The main puffing frequency should be about 2 to 3 Hz for the whole bed, with faster flicker from single tongues. The centreline velocity should follow McCaffrey's buoyancy relation `V ≈ 0.9 √(2 g z ΔT / T₀)`. All three can be measured from a frame dump.
4. **Brightness is almost all temperature, so keep the temperature noise small.** Near 1200 K, visible blackbody power grows like `T^19` [derived from [bb]]. A ±30 K flicker already changes brightness by about ±50 %. Put the randomness into the flow and the fuel supply, never as noise added to the temperature.
5. **Tone map each channel with a filmic curve, after a warm white balance.** Saturating red first, then green, is what turns a 1500 K core into the near-white yellow the vision asks for. A tone map on luminance alone keeps the whole fire one orange. Balance to a white of about 4000 to 5000 K, not to the flame itself.
6. **Add the two physics terms that make a coarse 2D fire look full:** thermal expansion where fuel burns, as a divergence source in the pressure solve, and a weak drag on large scales. 2D turbulence passes energy to ever-larger eddies. Without the drag, the window fills with a few big slow vortices.
7. **Drop what does not survive the resolution, and name it.** The blue reaction zone of a wood fire is a few millimetres thick, below one pixel. Show it only as a faint tint at flame roots, and clearly only for gas. Fine flame wrinkles, smoke wisps and the char grain are gone too. Puffing, leaning, tip detachment, the colour gradient with height, ember breathing and sparks all survive.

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
- In wood flames the blue zone is dim and sits under the sooty flame front. It is often too weak to see with the naked eye [read][leeds].
- Two-colour pyrometry on small burning wooden rods measured soot temperatures from about 870 to 1800 °C [read][leeds]. Buoyant hearth flames are cooler on average than that upper value [recalled]. For simulation, use a peak of 1400 to 1600 K and let flame gas leave the visible range near 1000 K.
- Blackbody colours relative to a D65 white in sRGB are: 1000 K `#ff3800`, 1200 K `#ff5300`, 1500 K `#ff6d00`, 2000 K `#ff8912`, 3000 K `#ffb46b` [read][bb]. Visible power rises about 2900-fold from 1000 to 1500 K [derived from [bb]].
- So no part of a wood flame is white in colour. The near-white core is overexposure, in the eye and in the camera [derived]. A red glow first becomes visible at about 800 K, the Draper point [recalled].
- Soot does not emit as a grey body. Its visible emissivity falls with wavelength, roughly as `λ^-1.39` (Hottel and Broughton), which makes soot look slightly yellower than a blackbody at the same temperature [recalled; I could not find the original].

### Motion

- Buoyant flames puff at `f ≈ 1.5 / √D` Hz (`D` in m), or `f = 0.48 √(g/D)` [read][xia], after Cetegen and Ahmed [abstract][cet]. A 0.4 m bed puffs at about 2.4 Hz. A 10 cm gap between logs flickers at about 4.7 Hz [derived].
- The puff comes from a toroidal vortex that grows at the flame base and detaches once per cycle [read][xia]. In 2D the torus becomes a pair of counter-rotating vortices [recalled].
- A 0.3 m burner pulsed in a narrow band around 3 Hz. Each cycle is an eruption, a stretching and a breaking of the flame envelope [read][mcc].
- Pressure fluctuations are about 35 % of the mean on the centreline and approach 100 % at the edges [read][mcc]. The edge of a fire is far more restless than its core.
- In the continuous zone the time-mean centreline velocity is `V = 6.8 √z` m/s, the same for every fire size. In the intermittent zone it is `V = 1.9 Q^(1/5)` [read][mcc]. That gives about 3.5 m/s at 25 cm [derived].
- Visible flame shapes move only 1.1 to 1.8 m/s, 2.5 to 3 times slower than the gas [read][mcc]. Tune motion against the visible speed, not the gas speed.
- Hot gas leaving the reaction zone turns outward because it expands. Modelling this expansion makes flames look fuller [read][nfj].

### Embers, logs, sparks and smoke

- Imaging pyrometry of smouldering wood embers found 750 to 1070 °C, with a mean of 930 °C (about 1200 K). Visible emissivity times ash transmittance averaged 0.73 [read][umd].
- Ember temperature rises with the air speed past it [read][umd]. The burning rate of firebrands grows with the square root of the wind speed [abstract][wf].
- This is the breathing in `VISION.md`: the draft speeds up char oxidation, the ember heats by tens of kelvin, and the glow brightens. Near 1200 K, 100 K means a factor of about 4.7 in brightness [derived from [bb]]. Breathing amplitudes should therefore be 10 to 40 K. The char responds over seconds because of its heat capacity [recalled].
- Charring timber cracks mostly perpendicular to the grain. In pine the cracks are straight, in spruce they branch [read][char]. Checks also open along the grain [read][char]. Together they give the familiar pattern of rectangular blocks, a few centimetres across [recalled].
- Softwood chars at about 0.65 mm/min under a standard fire [abstract][ec5]. Over a two-hour evening a log loses a few centimetres per side [derived].
- Pops come from trapped moisture and sap that turn to steam and burst out. They throw embers. Softwood and wet wood pop more [abstract][pop].
- Sparks are glowing char particles, about 1000 to 1300 K when they leave. They burn out or fall within about 0.5 to 3 s [recalled]. Small ones follow the plume. Larger ones lag and arc back down [recalled; firebrand lofting depends on thickness and density [abstract][brand]].
- A well-drawing fire burns almost all of its soot inside the flame. Visible smoke comes at lighting, from wet wood and from a smouldering fire [recalled].

## How the eye and a camera turn this into a picture

- The eye adapts to the colour of the light, and the fire is bright enough to drive that adaptation. Nguyen, Fedkiw and Jensen used a von Kries transform to the white of the hottest temperature in the fire [read][nfj].
- Full adaptation to the flame makes the fire look white and yellow and removes the gradient to red. For a terminal, the viewer is adapted to the screen and the room, and the fire fills only part of their view. CIECAM02 models partial adaptation with a factor `D` from 0 to 1. `D` grows with the luminance of the adapting field [abstract][ciecam].
- Recommendation: a von Kries shift from D65 toward a white of 4000 to 5000 K, which is a partial adaptation. Tune it by eye against the checklist.
- A camera with daylight white balance shows a fire as orange, with a yellow-white clipped core. A camera at tungsten balance (3200 K) shows it yellower [recalled]. Both clip the core. The vision's "yellow that is almost white" is that clipping.
- Exposure: the dark surround is part of the picture. Expose for the flames. Set exposure so that the continuous flame zone maps to 2 to 8 times display white. Tips and embers then land in the visible middle, and the core clips toward white [derived; tune].
- Tone map: per channel, with a soft shoulder (Reinhard `x/(1+x)` or a Hable-style filmic curve), applied in linear light before the sRGB transfer [recalled]. Per-channel saturation shifts the hue from orange to yellow to white as brightness grows. That shift is what makes a fire read as hot [recalled].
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
- Buoyancy from density: `a = g (T − T₀) / T`. At 1100 K that is about 7 m/s² [derived]. The Boussinesq form `g (T − T₀)/T₀` overstates it fourfold at flame temperatures [derived]. Start from the physical value. Nguyen et al. used a stronger buoyancy on a coarse grid [read][nfj], so expect some tuning.
- A weak linear drag on the velocity field, with a time constant of about 1 to 3 s [recalled; tune]. It stops 2D large-scale vortices from piling up [recalled: the inverse energy cascade of 2D turbulence].

### Combustion and cooling

- The fuel bed and hot log faces inject fuel gas at a rate set by `intensity`. Flames rise from the gaps between logs and from their undersides, where the wood is hottest [recalled].
- Fuel burns where `T` is above an ignition threshold of about 600 to 700 K. The rate is limited by mixing, for example `rate = k · F` with `k` of a few per second [recalled; tune `k` for flame length].
- Burning releases heat, makes soot in proportion to the burn rate, and adds a divergence source for the expansion.
- Soot oxidizes while it is hot, above about 1300 K, and with air around it [recalled]. That makes tips fade out instead of turning into smoke. What survives cools into a faint smoke field.
- Cooling: radiative loss in proportion to soot times `(T⁴ − T₀⁴)`, or the cheap Nguyen form [read][nfj]. Mixing with entrained air does the rest, through the flow.

### Physical scale and time

- Window height 0.9 m. At 80 pixels, a pixel is 1.1 cm. At 40 pixels it is 2.25 cm [derived].
- Real time: one simulated second is one wall second. Puffing at 2.4 Hz is then about 12 frames per cycle at 30 frames per second [derived].
- Gas reaches 3 to 4 m/s [read][mcc]. At 1 cm cells that is 3 to 4 cells per 1/120 s. Use 2 to 4 sub-steps per displayed frame to keep the CFL number at about 3 or below [derived; measure].

### Controls mapped to physics

| `intensity` | `Q'` per metre of bed | Total for a 0.4 m bed | Heskestad mean flame height |
|---|---|---|---|
| 0.0 | about 0 | about 0 | none: embers only, a stray flamelet |
| 0.3 | 25 kW/m | 10 kW | 0.18 m |
| 0.6 (default) | 50 kW/m | 20 kW | 0.37 m |
| 1.0 | 100 kW/m | 40 kW | 0.62 m |

Heights are derived from [hesk]. At 10 kW the correlation sits just below its range. Tips reach well above the mean, up to about `0.2 Q^(2/5)`: 0.66 m at 20 kW [derived from [mcc]]. Keep `Q'` fixed as the window widens.

`draft` should not create the puffing. Puffing is intrinsic. `draft` changes:

- the chimney pull, as a mean upward flow at the top of 0 to 0.5 m/s [recalled; tune];
- slow side gusts at the inflow, 0.05 to 0.5 Hz, up to ±0.3 m/s [recalled; tune], which make tongues lean;
- the air reaching the embers, and so their oxidation rate and glow, through `rate ∝ √(air speed)` [abstract][wf].

### Wood against gas

- **Wood:** irregular fuel release in time and along the bed, so tongues come and go. Sooty, yellow-orange flames. Embers, char, cracks, pops, sparks. Blue only as a rare faint tint at flame roots.
- **Gas:** a fixed row of burner ports with a steady supply. Puffing is more regular, which is still not a loop. Less soot, so more transparent and dimmer flames. A visible blue base of a few centimetres, then yellow-orange tips. No pops, no sparks, ceramic logs that glow faintly [recalled: decorative burners are tuned for less primary air to get yellow flames]. Lower total heat, about 5 to 12 kW [recalled].

### Logs, embers and sparks in the later steps

- **Logs:** solid cells in the grid. A surface temperature field, a char depth and a crack mask from procedural noise in rectangular cells (perpendicular and parallel to the grain) [read][char]. Cracks glow at the ember temperature, faces stay dark char. Fuel release is highest on the hot faces that look at other logs and at the bed.
- **Embers:** a 1D temperature field along the bed with a thermal time constant of a few seconds. It relaxes toward a temperature set by the local air speed. Mean 1200 K, ±10 to 40 K [read][umd]. A dark ash crust as a mask that sheds now and then.
- **Sparks:** particles with drag toward the local flow velocity and a little gravity. Start at 1100 to 1300 K. Cool and shrink over 0.5 to 3 s. Draw them additively with sub-pixel splatting and a motion streak of `v · Δt_frame`: at 2 m/s and 30 frames per second a streak is 6.7 cm, several pixels [derived].
- **Rates at default `sparks`:** a few sparks a minute, and a pop that throws 5 to 20 every few minutes [recalled; tune to `VISION.md`: "few", "now and then"].

### What survives at 1 to 2.5 cm per pixel

- Survives: the zones and the gradient with height, puffing, leaning, tongues that split and tips that detach (a detached clump is 3 to 10 cm across, so 2 to 8 pixels), transparency, ember breathing, crack veins as single bright pixels, sparks as streaks.
- Does not: the blue zone of wood fires (millimetres), flame-front wrinkles, smoke wisps, wood grain. Name each as an unhandled corner and do not fake it with noise.

## Look checklist

Hold a frame dump, or a few seconds of consecutive frames, against these. The default parameters are assumed.

1. The brightest pixels sit low in the flames, within the lowest third of their height. They are not in the tips and not in the embers.
2. Going up, colour moves from a near-white yellow, through orange, to a deep red, then to black. No green, no pink, no grey.
3. The flame core clips to pale yellow. It never clips to blue-white.
4. Logs, embers or black show through the thin outer parts of the flames.
5. The time-mean flame top sits about 0.35 to 0.45 m above the fuel bed, some 40 % of the window height. Single tips reach about 0.6 m. The top fifth of the window is dark except for sparks.
6. The bright area of the flames swells and shrinks at 2 to 3 Hz. Count peaks over 5 s of frames: 10 to 15.
7. At least one tip detaches and fades within 0.5 s, every second or so. No detached clump survives above 0.8 m.
8. Visible shapes rise at about 1 to 2 m/s: a clump moves 3 to 7 cm per frame at 30 frames per second.
9. The edges of the fire move much more than its core.
10. No two frames 1 s apart look alike. Frames minutes apart show a different arrangement of tongues.
11. Embers glow orange-red, dimmer than the flame core, under dark patches of ash. Over 10 s their brightness swells and fades slowly, by tens of percent, never in flashes.
12. Char faces are near black. Their cracks and edges glow.
13. Sparks are rare and bright, move fast, curve, change from yellow to red, and vanish within a few seconds.
14. Above the flames there is no grey smoke. At most a faint warm haze.
15. With `draft` at 0 the fire still puffs. At 1 the tongues lean and gust but the fire stays a fire.
16. At `intensity` 0 there are no standing flames, only embers and a rare small flamelet.
17. A wider window gives a wider fire with the same flame height.
18. A gas fire has a visible blue base, steadier and more transparent flames, and no sparks.

## Proposed changes to PLAN.md

1. **Pipeline, simulate:** add "in metres and seconds at real time, with the window height mapped to a fixed physical height (about 0.9 m) and fuel given per metre of bed". It fixes "natural proportions" for every window size.
2. **Pipeline, simulate:** add "thermal expansion at the reaction, density-based buoyancy and a weak large-scale drag" next to buoyancy and vorticity confinement.
3. **Pipeline, render:** say "a per-channel filmic tone map after a partial white balance toward about 4500 K", and add motion streaks for sparks.
4. **Verification:** let `examples/dump.rs` print three measurements: the time-mean flame height, the dominant frequency of the luminous area, and the centreline velocity against `0.9 √(2 g z ΔT / T₀)`. Step 3a tunes against them and the checklist. These are physical invariants, not pinned pixels, so they fit the house rule on tests.

## Sources

[mcc]: https://nvlpubs.nist.gov/nistpubs/Legacy/IR/nbsir79-1910.pdf
[xia]: https://arxiv.org/pdf/1803.10400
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
[leeds]: https://etheses.whiterose.ac.uk/29512/6/Corrected%20PhD%20Thesis_Yufeng.pdf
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
- A luminous flame height paper that tabulates Heskestad's correlation: [hesk]
- Nguyen, Fedkiw, Jensen, *Physically based modeling and animation of fire*, SIGGRAPH 2002: [nfj]
- Fedkiw, Stam, Jensen, *Visual simulation of smoke*, SIGGRAPH 2001: [fsj]
- Stam, *Real-time fluid dynamics for games*, GDC 2003: [stam03]
- Selle et al., *An unconditionally stable MacCormack method*, 2008: [mac]
- Lamorlette and Foster 2002: [lf]. Pegoraro and Parker 2006: [pp]. Horvath and Geiger 2009: [hg], and the patent [hgp].
- Sanglard, *How DOOM fire was done*: [doom]
- Charity, blackbody colour table: [bb]
- Leeds PhD thesis on fire spread along wooden rods, with two-colour pyrometry: [leeds]
- A thesis on CH* and C₂* chemiluminescence: [chem]
- Kim, *Imaging pyrometry of smouldering wood embers*, PhD, University of Maryland, 2019: [umd]
- Wind tunnel study of burning firebrands, *International Journal of Wildland Fire*: [wf]. Firebrand lofting thesis, Lund: [brand]
- Rinta-Paavola et al., *Experimental observation of crack formation on surface of charring timber*, Fire Safety Journal, 2024: [char]
- Eurocode 5 charring rate assessment: [ec5]. On popping wood: [pop]. CIECAM02: [ciecam]
