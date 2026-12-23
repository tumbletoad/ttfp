# Checks and releases

[TTFireplace](../web/README.md) and [TTFireplace for Terminal](../terminal/README.md) can ship on different days and at different versions. Each tag stages one edition for review. The workflows have read-only repository access. Publishing or deploying a build requires a separate decision by the owner.

## Required checks

Require these five job names on `main`.

- `web`
- `check (ubuntu-latest)`
- `check (macos-latest)`
- `check (windows-latest)`
- `msrv`

[Web](../.github/workflows/web.yml) and [CI](../.github/workflows/ci.yml) both run for every pull request, merge group and push to `main`. All five jobs report a result. [Path selection](../.github/scope.sh) runs after checkout and skips only steps inside a job.

| What changed | Checks that run |
|---|---|
| `web/` | Node 22 install, type check, offline shader validation, unit tests and a standalone build |
| `terminal/` | Rust formatting on Linux, Clippy, tests and a release build on all three systems, plus a Linux build with the minimum Rust version and the benchmark harness tests |
| `bench/` | Harness tests on all three systems |
| `docs/` or the root README, AGENTS, CLAUDE or VISION files | Check the scope in all five jobs |
| Workflows, shared configuration, licenses or an unknown path | All checks |

Changes across folders combine their checks. If the base is missing or differs from the first parent, all checks run. Web can narrow the unit tests on a pull request when the dependency graph identifies the affected files. Main and release builds run the full tests for each applicable edition.

CI checks the built page against its package version, fingerprint and source revision. It checks the native binary’s `--version` against its Cargo package. To repeat either check on a clean build, run `node .github/stage.mjs web --check` or `node .github/stage.mjs terminal --check` from the repository root. These checks write no artifacts.

## Prepare a version

1. Choose the edition and update its manifest, lockfile and changelog in one pull request. Move the relevant entries from **Unreleased** to a dated version heading. Keep the other edition’s version unchanged.
2. Use three numbers such as `1.2.3`. A prerelease can end in `-alpha.1`, `-beta.1` or `-rc.1`. The development placeholder `0.0.0` cannot be staged.
3. After the checks pass and the change lands, confirm the exact commit on `main` and the edition with the owner. Only create a tag with approval. Use a fresh tag for each version.

| Edition | Version files | Changelog | Example tag |
|---|---|---|---|
| Web | [package.json](../web/package.json) and [package-lock.json](../web/package-lock.json) | [Web](../web/CHANGELOG.md) | `web-v1.2.3` |
| Terminal | [Cargo.toml](../terminal/Cargo.toml) and [Cargo.lock](../terminal/Cargo.lock) | [Terminal](../terminal/CHANGELOG.md) | `terminal-v0.4.0` |

In `web/`, `npm version 1.2.3 --no-git-tag-version` updates both version files for the example above. In `terminal/`, edit the package version and run `cargo check` to refresh the lockfile. Review the diff before committing.

## Inspect the staged files

A new tag runs that edition’s full checks first. A clean checkout must match the tag, the triggering revision and a commit in the history of `main`. [The staging script](../.github/stage.mjs) checks the version against the built file and copies only the deliverable, both licenses, `SOURCE.txt` and `SHA256SUMS`.

- [Stage Web](../.github/workflows/web-release.yml) produces a ZIP named for the Web tag. Extract it and open `index.html` in a browser with WebGPU. The page carries the Web version, content fingerprint and source revision.
- [Stage Terminal](../.github/workflows/terminal-release.yml) produces one native build per runner. A short headless run verifies the commit recorded in the binary. The name includes the terminal tag and Rust host triple. Extract the Windows ZIP or the Linux or macOS tarball. Run `.\ttfp.exe --version` on Windows or `./ttfp --version` on Linux or macOS. The tarballs preserve executable permissions.

Use the artifacts of a successful workflow run. Compare the tag and full commit in `SOURCE.txt` with the approved revision. Check the extracted files against `SHA256SUMS` before using them. The checksums cover the contents, independent of how Actions packages the download.
