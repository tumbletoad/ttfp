# TTFP for the browser

The web fireplace uses TypeScript and WebGPU. Keep the build self-contained.
`dist/index.html` must open offline without runtime dependencies.

Use [VISION.md](VISION.md) to judge the fire's appearance and motion. Only the
owner edits it. Update [the status of step 5a](docs/planning/STATUS.md) in the
pull request that completes the web version.

Work in `web/`, alongside `package.json`. See [the web README](web/README.md)
for controls, simulation settings and capture tools. If `local/AGENTS.md` exists
at the repository root, read it for checkout-specific instructions.

## Check the change

On a fresh checkout run `npm ci`. For code changes run `npm run check`, `npm test`
and `npm run build`. The unit tests run without a GPU.

- For shader changes run `npm run check:wgsl`. For changes to simulation timing
  or grid transfers use `npm run check:batching` to compare equal steps at different
  display rates. Both checks need a WebGPU browser.
- For visual changes inspect consecutive frames for motion and frames minutes
  apart for variety. For interactions check the result after release or cancellation
  as well as during the gesture.
- For performance comparisons fix the seed, fire settings, viewport, quality and
  frame cap. Keep the pointer clear. Report the browser, hardware, workload and
  measured effect alongside the visual comparison.

## Pull requests

Keep one change per branch. Use `type(scope): subject` and explain why, what changed
and what you checked. Include visual evidence for visible changes. Say which checks
you could not run. Keep personal setup and scratch captures out of version control.

Run CI by default. You may skip optional CI for trivial or non-code changes.
Required checks must pass.

Get at least one independent review before merging. Only obvious fixes or corrections
may skip review. Apply the same rule to later changes, focusing on the new diff and
previous findings. Squash on merge.
