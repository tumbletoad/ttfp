# Plan

What TTFP is built from and the steps to a first release. `VISION.md` says what the fire should be. This file says how. `STATUS.md` tracks the steps.

## Decisions

### Language and dependencies

- Rust, stable toolchain, edition 2024. One crate named `ttfp` with a library and a binary.
- No runtime dependencies beyond platform bindings: `libc` on Unix and `windows-sys` on Windows. The terminal layer, the argument parser, and the PNG writer for frame dumps are written by hand. They are small, and a TUI framework would cost more binary size than the whole program.
- Release profile: `opt-level = 3`, fat LTO, one codegen unit, `panic = "abort"`, stripped.

### CPU, not GPU

The fire runs on the CPU. A GPU does not pay off here.

- The work is bounded by the number of character cells. A 120 by 40 window is 120 by 80 pixels with half blocks. Even a simulation grid at twice that resolution has about 40,000 cells. A full-screen window on a large monitor stays below about one million. A fluid solver handles that on one core with SIMD-friendly loops (estimate, to be measured in the performance step).
- The slow part is the terminal emulator, which has to parse and draw every byte we send. A GPU on our side does not help it.
- A GPU stack such as `wgpu` adds megabytes to the binary, a driver dependency, startup time, and a readback per frame. It also fails over SSH and on headless machines, where a terminal program must work.

So the engineering goes into a cache-friendly solver, vectorizable inner loops, and sending few bytes. Threads come in only if a measurement asks for them.

### Pipeline

1. **Simulate.** A 2D grid fluid solver with buoyancy, vorticity confinement, and a combustion model: fuel and heat are released at the fuel bed, burn, rise, cool, and leave soot. The solver runs at a fixed time step on its own grid, sized from the window and capped.
2. **Render.** Temperature and soot become light: blackbody emission in linear HDR, glow (bloom), light on the scene, a filmic tone map, then sRGB with dithering. The result is a `Frame` of sRGB pixels at the resolution of the cell grid.
3. **Encode.** Pixels become cells. The default glyph is the upper half block `▀`, which gives two pixels per cell, each in any 24-bit color. The encoder keeps the last frame, sends only cells that changed visibly, and reuses color state between neighbors.
4. **Present.** Alternate screen, hidden cursor, synchronized output (mode 2026) where supported, 24-bit color with a 256-color fallback. The terminal is restored on every exit path.

`Frame` and `Params` in `src/frame.rs` and `src/params.rs` are the contract between the stages.

### Pacing

- The simulation uses a fixed time step. The display runs at 30 frames per second by default, with a flag to change the cap.
- When the terminal cannot keep up, the program drops frames. It never queues them.
- The whole grid is recomputed on resize. The fire keeps burning through a resize.

### Never the same twice

- One seeded generator drives all randomness. The default seed comes from the operating system. `--seed` repeats a run exactly, which tests and frame dumps use.
- Slow random processes change the fire over minutes: the draft wanders, the fuel supply shifts, and a log pops now and then.

### Controls

Four parameters, each one a physical input to the simulation. Flags set the start values and keys change them while the fire burns.

| Parameter | Meaning | Range |
|---|---|---|
| `intensity` | how much fuel burns: glowing embers to a roaring fire | 0 to 1 |
| `draft` | how restless the air is: still room to gusty chimney | 0 to 1 |
| `sparks` | how many sparks fly | 0 to 1 |
| `fuel` | wood logs or a gas burner | `wood`, `gas` |

Technical flags: `--fps`, `--seed`, and a quality setting for the simulation grid.

### Verification

- `examples/dump.rs` runs the fire without a terminal and writes PNG frames. Agents and people look at the frames.
- Unit tests cover invariants: the solver stays finite and bounded, a seed repeats, the encoder's bytes decode back to the frame, and the terminal state is restored.
- Budgets, as guidelines until measured on real use:

| Budget | Target |
|---|---|
| Release binary, stripped | under 1 MB |
| CPU at 120 by 40 cells, 30 frames per second | under 5% of one core, terminal emulator not counted |
| Memory | under 20 MB |
| Start to first frame | under 50 ms |

### Distribution

Free and open source under MIT or Apache-2.0, at the user's choice.

- GitHub Releases with prebuilt binaries for Windows, macOS, and Linux, built by one CI release pipeline.
- crates.io as `ttfp`, so `cargo install ttfp` works.
- Then a Homebrew tap and WinGet. Other channels follow demand.

The distribution research report settles the tooling and the order.

## Steps

Steps in one group can run in parallel. A later group builds on the earlier ones.

### Group 1: the two halves

- **1a. Terminal.** `src/term/` and `src/main.rs`: raw mode, alternate screen, size and resize, keys, the half-block encoder with frame diffing, pacing, and clean restore on Windows and Unix. Drives the stub fire.
- **1b. Fire core.** `src/fire/`: the fluid solver, combustion, blackbody rendering with glow and tone map, and `examples/dump.rs` with the PNG writer. Flames on a plain fuel bed, no scene yet.
- **1c. Research.** Reports in `docs/planning/research/`: terminal capabilities and glyph encodings, how a real hearth fire looks and how to reproduce it, and distribution.

### Group 2: the hearth

- **2a. Scene.** Logs, ember bed, hearth floor, and back wall. Logs are obstacles to the flow and sources of fuel. The fire lights the scene.
- **2b. Sparks and slow life.** Sparks carried by the flow, log pops, and the slow drift of draft and fuel over minutes.
- **2c. Controls.** Keys and flags for the four parameters, the gas burner, and the help overlay that fades.
- **2d. CI.** Format, lint, test, and build on Windows, macOS, and Linux.

### Group 3: fidelity and efficiency

- **3a. Look review.** Compare frame dumps with the look research and tune the fire.
- **3b. Performance.** Measure against the budgets and optimize the solver and the encoder.
- **3c. Terminal coverage.** The 256-color fallback, tmux, small windows, and the higher-resolution glyph modes if the research supports them.

### Group 4: release

- **4a. Release pipeline.** Tagged builds, checksums, and attestations for all targets.
- **4b. README.** A recording of the fire, install lines for each channel, and the controls.
- **4c. First release.** The owner publishes: the crate name on crates.io is permanent.
