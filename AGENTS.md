# TTFP

A fireplace for your terminal, by TumbleToad. One Rust crate, one small binary called `ttfp`. These notes are for people and coding agents alike.

If the git-ignored `local/AGENTS.md` exists, read it first. It holds this checkout's own setup.

This guide covers the Rust terminal version. For the WebGPU fireplace in `web/`, follow
[AGENTS.web.md](AGENTS.web.md). For changes to both, check each version against its own guide.

## What to read

- `VISION.md`: how the fire should look, move, and feel. Where two solutions both work, choose by it. Only the owner changes it.
- `docs/planning/PLAN.md`: the technical decisions and the steps. `docs/planning/STATUS.md`: the state of each step.
- `docs/planning/research/`: reports behind the decisions. A report informs. `PLAN.md` decides.
- The code and its tests. They are the source of truth for how things work.

## How the program is built

The program is a pipeline. Each stage has one job and one output.

| Stage | Module | Input | Output |
|---|---|---|---|
| Simulate and render the fire | `src/fire/` | `Params`, time step | a `Frame` of sRGB pixels |
| Encode | `src/term/` | a `Frame` | terminal bytes: cells, colors, only what changed |
| Present | `src/term/` | bytes | the terminal window, plus key and resize events |
| Run | `src/main.rs` | arguments, events | the loop that paces the stages |

- `src/frame.rs` and `src/params.rs` are the contract between the stages. Change them only when a stage needs it, and say so in the pull request.
- `src/fire/` does no I/O and knows nothing about terminals. `src/term/` knows nothing about fire.
- All randomness comes from one seeded generator inside the fire. The same seed, size, and parameters give the same frames. Tests and frame dumps depend on that.

## Rules of the house

- Judge the fire with your eyes. Dump frames to PNG and look at them before you call visual work done. See "Check your work".
- Put the engineering where it shows: the physics of the fire and the quality of its light. Keep the rest small and plain.
- No runtime dependency beyond the platform bindings (`libc` on Unix, `windows-sys` on Windows). A new one needs a reason and its measured cost in binary size, stated in the pull request. Development dependencies are free.
- No GPU in the terminal version. `PLAN.md` gives the reasoning. Reopen it only with a measurement.
- Always leave the terminal as you found it: on quit, on Ctrl+C, on a panic, and on a closed window.
- Serve the common use, and leave the rare corner. Name an unhandled corner in one line.
- Budgets in `PLAN.md` are guidelines. Measure before you optimize, and report the number with how you measured it.
- A test checks behavior a person or a caller depends on: an invariant of the physics, the bytes a terminal receives, a restored terminal. Do not pin exact pixel values of the fire.
- A comment says why, when the code cannot. No history and no restating the code.
- Nothing about one person's machine or accounts goes into a tracked file. That belongs in `local/`.

## Check your work

```
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
cargo build --release
```

- **Look at the fire.** `cargo run --release --example dump -- --help` shows how to write PNG frames to `local/frames/`. Open the frames and compare them with `VISION.md`. Look at a run of consecutive frames for motion and at frames minutes apart for variety.
- **Run it in a real terminal** when you change `src/term/` or `src/main.rs`. Resize the window, press the keys, quit with `q` and with Ctrl+C, and check that the terminal is restored.
- **Measure** when you change a hot path. State the terminal size, the frame rate, the machine, and the command.
- **Benchmark** what a user gets with `node bench/run.mjs` (one case) and `node bench/matrix.mjs` (many runs); it opens real windows and needs the main checkout's `local/bench.json`. See `bench/README.md`.

## Pull requests

- One change per pull request, on its own branch. Title: `type(scope): subject`.
- Run CI by default. You may skip optional CI for trivial or non-code changes. Required checks must pass.
- Get at least one independent review before merging. Only obvious fixes or corrections may skip review. Apply the same rule to later changes, focusing on the new diff and previous findings.
- The body says why, what changed, and how you verified it. Attach or describe the frames you looked at for visual work.
- Pull requests are squash-merged. Update `docs/planning/STATUS.md` in the pull request that finishes a step.

## Folders

- `docs/planning/`: plan, status, and research. Tracked.
- `local/`: private notes, frame dumps, and scratch output. Never tracked.
