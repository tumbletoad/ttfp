# TTFireplace

Read `local/AGENTS.md` first if it exists. It holds this checkout’s private setup. Keep machine details, account details and scratch output out of tracked files.

## Start with the edition

- [TTFireplace](web/README.md) is the flagship. Work in `web/` for the WebGPU fireplace. Its TypeScript and shaders build into one offline `dist/index.html`. Preserve the `ttfp-web` package name, saved settings and `window.ttfp` hooks.
- [TTFireplace for Terminal](terminal/README.md) runs on the CPU. Work in `terminal/` for the Rust crate. The command stays `ttfp`.
- [Benchmarks](bench/README.md) and [documentation](docs/planning/PLAN.md) serve both editions. Run the shared tools from the repository root.
- [VISION.md](VISION.md) describes how the fire should look, move and feel. Use it to choose between solutions. Only the owner changes it.
- Read the [plan](docs/planning/PLAN.md) and [status](docs/planning/STATUS.md) for design decisions. The reports in `docs/planning/research/` give their background. The code and tests show what works today.

## Web checks

Run these checks in `web/`.

```sh
npm ci
npm run check
npm run check:wgsl -- --offline
npm test
npm run build
```

Keep the page self-contained. Check reloads and recordings when changing version handling. For visual work, use the [capture tools](web/README.md) to inspect the built page on a system with WebGPU.

## Terminal checks

Run these checks in `terminal/`.

```sh
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
cargo build --locked --release
```

- `src/fire/` simulates and renders sRGB frames without I/O. It knows nothing about terminals. `src/term/` encodes and presents changed cells, reads keys and handles resizing. `src/main.rs` paces the loop.
- `src/frame.rs` and `src/params.rs` are the contract between stages. Explain any change to them in the pull request. A single seeded generator makes the same seed, size and parameters produce the same frames.
- Keep the simulation on the CPU. Revisit this decision only with measurements. Runtime dependencies are limited to platform bindings (`libc` and `windows-sys`). A new one needs a reason and a measured binary size cost. Development dependencies are fine.
- For visual changes, `cargo run --release --example dump -- --help` shows how to write PNGs to `local/frames/` inside `terminal/`.
- After changes to `src/term/` or `src/main.rs`, resize a real terminal and try the keys. Verify restoration on quit, Ctrl+C, panic and a closed window.

## Shared checks

- Inspect consecutive frames for motion and frames minutes apart for variety. Compare them with the vision before calling visual work done.
- Check behaviors people depend on, such as a physics invariant, terminal output or a restored pile. Avoid pinning exact pixel values. Keep comments for reasons the code cannot express.
- Keep common use simple. Name an unhandled corner in one line. Measure before optimizing. Report the size, frame rate, machine and command for changes to a hot path.
- At the repository root, `node --test "bench/test/*.test.mjs"` checks the harness. `node bench/run.mjs` and `node bench/matrix.mjs` open real windows and need the main checkout’s `local/bench.json`.

## Pull requests and releases

Keep one change per branch and pull request. Use `type(scope): subject` for the title. Explain why, what changed and how you checked it. Describe or attach the frames for visual work. Update the status when a plan step changes. Pull requests are squash-merged.

Keep [Web](web/CHANGELOG.md) and [Terminal](terminal/CHANGELOG.md) release notes separate. Follow the [release guide](docs/releases.md) for CI, version sources and artifact checks. Tags, publication and deployment need owner approval.
