# Distribution and launch

How TTFP reaches people: the channels, the release tooling, the targets, the binary size, the README demo, and the launch. Researched in late November 2026.

Each claim carries a mark. **[read]** means read in the linked primary source. **[measured]** means run on a real machine. **[recalled]** means from memory, not checked for this report.

## Recommendations

1. **Use `dist` (cargo-dist) for the whole release pipeline.** One tag push builds every target, makes archives with checksums, attests them, creates the GitHub Release, writes the shell and PowerShell installers, and pushes the Homebrew formula. It is actively maintained. Hand-written Actions would rebuild what `dist` already does.
2. **Publish to crates.io from the same pipeline with trusted publishing.** The owner publishes `0.1.0` by hand once, then links the repository on crates.io. From the next version on, a small custom `dist` publish job runs `cargo publish` with a short-lived OIDC token. The job stays out of the pipeline for `v0.1.0`, because Cargo rejects a version that already exists and the release would fail. No long-lived crates.io token exists anywhere.
3. **Ship six targets, with static musl on Linux.** Windows, macOS, and Linux, each on x64 and arm64. All build on free GitHub-hosted runners for a public repository.
4. **Launch with five install lines:** the shell script, the PowerShell script, `brew install tumbletoad/tap/ttfp`, `cargo install ttfp` / `cargo binstall ttfp`, and `winget install`. Leave Scoop, the AUR, nixpkgs, and npm to demand or to community packagers.
5. **Keep the release profile as it is.** The binary is about 110 KB now, far under the 1 MB budget. Size tricks save a few KB and cost solver speed. For the demo, record an MP4 with VHS for the GitHub README and a GIF for crates.io.

Skip `release-plz` for now. A version bump in a pull request and one pushed tag are the whole release ritual for a solo owner. `release-plz` adds a token problem (below) and a changelog bot that a toy does not need.

## Channels

| Channel | User types | Owner, once | Upkeep per release | Permanent |
|---|---|---|---|---|
| GitHub Releases | download from the release page | nothing | none, `dist` does it | tags, if immutable releases are on |
| Shell script | `curl --proto '=https' --tlsv1.2 -LsSf https://github.com/tumbletoad/ttfp/releases/latest/download/ttfp-installer.sh \| sh` | nothing | none | the URL scheme people paste |
| PowerShell script | `powershell -c "irm https://github.com/tumbletoad/ttfp/releases/latest/download/ttfp-installer.ps1 \| iex"` | nothing | none | same |
| crates.io | `cargo install ttfp` | account, first publish, trusted publisher | none | the name `ttfp`, every published version |
| cargo-binstall | `cargo binstall ttfp` | nothing extra | none | follows crates.io |
| Homebrew tap | `brew install tumbletoad/tap/ttfp` | repo `tumbletoad/homebrew-tap`, one token | none, `dist` pushes the formula | the tap name in every install line |
| homebrew-core | `brew install ttfp` | a PR, once eligible | none, the autobump bot updates it | the formula name |
| WinGet | `winget install TumbleToad.TTFP` | first manifest PR, a fork, one token | none, an action opens the PR | the package identifier |
| Scoop | `scoop install ttfp` (Extras) | a PR to Extras | none, Extras autoupdates | the manifest name |
| AUR | `yay -S ttfp-bin` | AUR account, SSH key | a push per release, or a community packager | the package name |
| nixpkgs | `nix run nixpkgs#ttfp` | a PR, a maintainer entry | the update bot opens PRs | the attribute name |
| npm wrapper | `npx ttfp` | npm account, trusted publisher | none, `dist` does it | the package name |

Notes per channel:

- **GitHub Releases.** The base of every other channel. `dist` uploads the archives, a `.sha256` per archive and a combined `sha256.sum`, and the installers [recalled]. Turn on immutable releases: they lock tags and assets after publication and add a signed release attestation, GA since October 2025 [read](https://github.blog/changelog/2025-10-28-immutable-releases-are-now-generally-available/). Its interplay with `dist`'s upload order is not verified; test it on the first prerelease.
- **Shell and PowerShell scripts.** `dist` generates both as fetching installers for `curl | sh` and `irm | iex` [read](https://axodotdev.github.io/cargo-dist/book/installers/index.html). Reach is everyone; this is the line for people without a package manager. Set `install-updater = false`, since a toy needs no updater binary.
- **crates.io.** Reaches every Rust user. Trusted publishing exchanges a GitHub OIDC token for a short-lived crates.io token. The first release must be published by hand [read](https://blog.rust-lang.org/2025/07/11/crates-io-development-update-2025-07/). The auth action revokes the token when the job ends [read](https://github.com/rust-lang/crates-io-auth-action). `Cargo.toml` has `publish = false` today; the first release must remove it. A published version can be yanked but never replaced with other content. crates.io deletes a whole crate only on conditions: within 72 hours of the first publish, or later for a crate with one owner, few downloads, and no dependents [read](https://blog.rust-lang.org/2025/02/05/crates-io-development-update/). Treat the name and each version as permanent.
- **cargo-binstall.** Downloads the prebuilt binary from the GitHub Release instead of compiling. It reads crate metadata from crates.io and falls back to building from source or to the third-party quickinstall host [read](https://github.com/cargo-bins/cargo-binstall). Its default URL patterns match `dist` archive names [recalled]; add explicit `[package.metadata.binstall]` only if a test install fails.
- **Homebrew tap.** `dist` builds and pushes the formula. The owner creates a repo named `homebrew-tap` and stores a token with write access to it as `HOMEBREW_TAP_TOKEN` [read](https://axodotdev.github.io/cargo-dist/book/installers/homebrew.html). The formula works for Linuxbrew too [read](https://axodotdev.github.io/cargo-dist/book/installers/homebrew.html).
- **homebrew-core.** Not at launch. A new formula needs public interest: 75 stars, 30 forks, or 30 watchers, and 225 stars, 90 forks, or 90 watchers when the owner submits it himself. A repository under 30 days old is normally not eligible [read](https://docs.brew.sh/Package-Acceptance-Policy). homebrew-core builds from source, so it needs a source formula, not `dist`'s binary formula [read](https://axodotdev.github.io/cargo-dist/book/installers/homebrew.html). Best path: wait until a user submits it, which avoids the higher self-submission bar.
- **WinGet.** Built into Windows 10 and 11, so it reaches most Windows users [recalled]. `dist` has no WinGet installer; it is on its "future" list [read](https://axodotdev.github.io/cargo-dist/book/installers/index.html). The `winget-releaser` action opens the manifest PR for each release. It needs one version already in `microsoft/winget-pkgs`, a fork of that repo under the same owner, and a classic PAT with `public_repo` (and `workflow`) scope; fine-grained PATs do not work [read](https://github.com/vedantmgoyal9/winget-releaser). The action's default asset filter matches installer files such as `.exe` and `.msi`, not `.zip`, so set `installers-regex: '-pc-windows-msvc.zip which the action uses underneath [read](https://github.com/vedantmgoyal9/winget-releaser). WinGet accepts a zip holding a portable exe [recalled]. Microsoft reviews each PR, usually within a day or two [recalled].
- **Scoop.** Main needs about 500 stars and 150 forks [read](https://github.com/ScoopInstaller/Scoop/wiki/Criteria-for-including-apps-in-the-main-bucket). Extras has a lower, informal bar and an autoupdate bot [recalled]. A Windows user with Scoop usually also has WinGet. Defer.
- **AUR.** Reach is Arch users, who often package popular tools themselves. The AUR holds only PKGBUILDs, and a package must not duplicate one in the official repos [read](https://wiki.archlinux.org/title/AUR_submission_guidelines). A `-bin` package that fetches the musl release is a short PKGBUILD [recalled]. Defer and welcome a community packager.
- **nixpkgs.** New packages go in `pkgs/by-name/<2 letters>/<name>/package.nix`, and every new package is a cost the maintainers weigh [read](https://github.com/NixOS/nixpkgs/blob/master/pkgs/README.md). A Rust package uses `rustPlatform.buildRustPackage` and the `r-ryantm` bot proposes updates [recalled]. Defer.
- **npm wrapper.** `dist` can build an npm package that fetches the binary, so `npx ttfp` works [read](https://axodotdev.github.io/cargo-dist/book/installers/index.html). npm trusted publishing is GA since July 2025 and adds provenance by default [read](https://github.blog/changelog/2025-07-31-npm-trusted-publishing-with-oidc-is-generally-available/). For a Rust terminal toy the audience overlap is small and it adds an account and a name to guard. Skip.
- **Others.** Debian, Fedora, and Ubuntu packaging takes months and a sponsor; leave it to distro packagers [recalled]. Snap and Flatpak suit GUI apps more than a terminal binary [recalled]. `mise` and `aqua` can install from GitHub Releases with no work from the owner [recalled].

Name check on 28 November 2026, against each registry's own API, with a known name answering and a junk name not [measured]: crates.io and npm have no `ttfp`, Homebrew has no formula `ttfp`, the AUR has no `ttfp` or `ttfp-bin`, a code search of nixpkgs finds no package `ttfp`, and `tumbletoad/homebrew-tap` does not exist yet. Nothing is claimed.

## Release tooling

**`dist` is maintained.** Releases 0.31 (February 2026), 0.32 (May), 0.33 (September), 0.33.1 (October), and 0.34.0 (1 November 2026). Commits landed in the week before this report [read](https://github.com/axodotdev/cargo-dist/blob/main/CHANGELOG.md). Recent work: native Windows arm64 runners (unreleased), Apple Silicon builds on newer macOS runners, cross-compilation with `cargo-zigbuild` and `cargo-xwin`, and attestation fixes [read](https://github.com/axodotdev/cargo-dist/blob/main/CHANGELOG.md).

What `dist` gives for free: the build matrix, archives, checksums, GitHub artifact attestations with `github-attestations = true` (off by default) [read](https://axodotdev.github.io/cargo-dist/book/supplychain-security/attestations/github.html), the release, the installers, and the tap push. Users verify with `gh attestation verify` [read](https://axodotdev.github.io/cargo-dist/book/supplychain-security/attestations/github.html). Custom publish jobs are reusable workflows named in `publish-jobs`, with their own permissions in `github-custom-job-permissions` [read](https://axodotdev.github.io/cargo-dist/book/ci/customizing.html).

**Proven pattern for crates.io.** The `mrj` project runs exactly this: `publish-jobs = ["homebrew", "./publish-crates"]`, a `publish-crates.yml` reusable workflow that calls `rust-lang/crates-io-auth-action@v1` and `cargo publish`, and `id-token = "write"` for that job. crates.io shows `mrj` 0.5.0 as published by trusted publishing from that repository [read](https://github.com/dhth/mrj/pull/105), [measured](https://crates.io/api/v1/crates/mrj/versions). The crates.io trusted-publisher form wants the caller's file name, `release.yml`. crates.io takes it from the `workflow_ref` claim of the OIDC token, and for a reusable workflow that claim names the caller [read](https://github.com/rust-lang/crates.io/blob/main/crates/crates_io_trustpub/src/github/claims.rs), [read](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-with-reusable-workflows).

**Hand-written Actions with `cross` or `cargo-zigbuild`.** Gives full control, but someone writes and maintains the matrix, the archive naming, the checksums, the attestation step, the installers, and the formula. That is the upkeep the owner wants to avoid. With native arm64 runners free, cross-compilation tools are hardly needed anyway [read](https://github.blog/changelog/2025-08-07-arm64-hosted-runners-for-public-repositories-are-now-generally-available/).

**`release-plz`.** It opens a release PR with the version bump and a changelog, then tags, publishes to crates.io, and creates the GitHub Release [read](https://github.com/release-plz/release-plz). It supports trusted publishing natively, and also needs the first publish by hand [read](https://github.com/release-plz/release-plz/blob/main/website/docs/github/quickstart.md). The catch: a tag pushed with the default `GITHUB_TOKEN` does not trigger the `dist` workflow, so it needs a PAT or a GitHub App token [recalled]. Revisit when releases become frequent.

**Recommended setup.**

1. `dist init` writes `dist-workspace.toml` and `.github/workflows/release.yml`.
2. Config: six targets, `installers = ["shell", "powershell", "homebrew"]`, `tap = "tumbletoad/homebrew-tap"`, `publish-jobs = ["homebrew"]` at first, `github-attestations = true`, `install-updater = false`.
3. `publish-crates.yml` as in the `mrj` pattern, in a GitHub environment named `release`. Add it to `publish-jobs` after the `v0.1.0` release, for the next version.
4. A `winget.yml` reusable workflow with `winget-releaser`, added to `post-announce-jobs` once the first manifest is merged. A release created by `GITHUB_TOKEN` does not fire `on: release` workflows [recalled], so it must be a `dist` job, not a separate trigger.
5. A release: bump `version` in `Cargo.toml` in a PR, merge, `git tag v0.1.0 && git push --tags`.

## Targets

| Target | Built on, by `dist` 0.34.0 | Note |
|---|---|---|
| `x86_64-pc-windows-msvc` | `windows-2022` | most Windows users |
| `aarch64-pc-windows-msvc` | Linux, cross with `cargo-xwin` | Snapdragon laptops |
| `aarch64-apple-darwin` | an Apple Silicon macOS runner | most Macs; Tier 1 [read](https://blog.rust-lang.org/2025/08/19/demoting-x86-64-apple-darwin-to-tier-2-with-host-tools/) |
| `x86_64-apple-darwin` | `macos-15-intel`, native | Tier 2 since Rust 1.90 [read](https://blog.rust-lang.org/2025/08/19/demoting-x86-64-apple-darwin-to-tier-2-with-host-tools/); last Intel runner retires fall 2027 [read](https://github.blog/changelog/2025-09-19-github-actions-macos-13-runner-image-is-closing-down/) |
| `x86_64-unknown-linux-musl` | `ubuntu-22.04` | static, runs on any distro |
| `aarch64-unknown-linux-musl` | `ubuntu-22.04-arm` | Raspberry Pi, Graviton |

- **Runners.** `dist` picks the runner for each target [read](https://github.com/axodotdev/cargo-dist/blob/v0.34.0/cargo-dist/src/backend/ci/github.rs). Keep its defaults and do not override them without a reason.
- **Cost.** Standard runners, including the arm64 ones, are free and unlimited for public repositories [read](https://docs.github.com/en/actions/reference/runners/github-hosted-runners). The jobs run in parallel, so a release takes about as long as the slowest build, a few minutes for a crate this small [recalled]. The real cost of a target is a platform to keep working, not CI minutes.
- **musl against glibc.** A static musl binary has no glibc version floor, which avoids "GLIBC_2.xx not found" on older distros. `dist` supports musl targets and uses them in its installers [read](https://github.com/axodotdev/cargo-dist/blob/main/CHANGELOG.md). musl's allocator is slow, but the fire allocates nothing per frame, so it should not show [recalled]. Check the frame time on musl in the performance step; ship glibc builds only if a measurement asks.
- **Intel Mac.** Keep it while it costs nothing. Drop it when the toolchain or `dist` does.

## Binary size

Measured on the current skeleton (the stub fire), Windows x64, rustc 1.99.1, `cargo build --release` with the profile overridden by `CARGO_PROFILE_RELEASE_*` [measured]:

| Profile | Size |
|---|---|
| Cargo defaults (`opt-level 3`, no LTO, 16 codegen units, unwind, no strip) | 130,560 B |
| current profile with `panic = "unwind"` | 114,688 B |
| current profile (`opt 3`, fat LTO, 1 CGU, abort, strip) | 111,616 B |
| current profile with `opt-level = "s"` or `"z"` | 108,544 B |

- The binary is about a tenth of the 1 MB budget. The fire code will add tens of KB, not hundreds [recalled].
- `opt-level = "s"` or `"z"` saved 3 KB (under 3%). They also slow the inner loops, often by tens of percent, because they inhibit unrolling and vectorization [recalled]. Not worth it. Cargo can set `opt-level` per package, but TTFP is one crate, so a split would need a second crate; not worth it either [recalled].
- LTO and one codegen unit help both size and speed. Keep them [read](https://github.com/johnthagen/min-sized-rust).
- `panic = "abort"` removes the unwinding code [read](https://github.com/johnthagen/min-sized-rust). With abort, `Drop` guards do not run on a panic, but the panic hook does. The terminal restore on panic must live in the panic hook, which the house rules already require [recalled].
- `strip = true` matters on Linux and macOS, where symbols sit in the binary [read](https://github.com/johnthagen/min-sized-rust). On Windows, MSVC keeps them in the PDB anyway [recalled].
- `build-std` needs nightly and saves tens of KB on the standard library [read](https://github.com/johnthagen/min-sized-rust). Not worth a nightly toolchain in the release pipeline.
- `dist` ships `.tar.xz` on Unix and `.zip` on Windows, which halve the download again [recalled].

## README demo

- **VHS** scripts a terminal session in a `.tape` file and renders GIF, MP4, WebM, or PNG frames [read](https://github.com/charmbracelet/vhs). It drives xterm.js in headless Chrome, which renders 24-bit color [recalled]. The tape is a tracked file, so the demo can be re-rendered after each look change.
- **asciinema with `agg`** turns a recording into a GIF through gifski, with good frame timing and dithering [read](https://github.com/asciinema/agg). The `.cast` file does not play inside a GitHub README; it needs a link to asciinema.org or a GIF [recalled]. A fire changes most cells every frame, so a cast file gets large.
- **GIF** is limited to 256 colors per frame. Fire gradients band unless dithered; gifski dithers well [recalled].
- **MP4** dragged into a README edit on GitHub becomes a `user-attachments` URL and plays inline with full color. An MP4 committed to the repo shows only as a link [recalled].
- **crates.io** renders the README but does not play video. Images need absolute URLs [recalled].

Choose: one VHS tape, rendered to `demo.mp4` for the GitHub README and to a short `demo.gif` (a few seconds, small window) as the crates.io fallback. Record on a dark theme at about 100 by 30 cells, 30 fps, 10 to 15 seconds. Keep the large files out of the git history, for example on the release or a docs branch.

## Launch

- **Show HN.** For things people can run; make it easy to try with no sign-up; the maker must be around to answer; no asking friends for votes; a later version bump alone is not a new Show HN [read](https://news.ycombinator.com/showhn.html). A title that says what it is, for example "Show HN: TTFP – a physically simulated fireplace for your terminal". A first comment on how the fire works (the solver, blackbody light, half blocks) suits the audience [recalled]. Weekday mornings US time get the most traffic [recalled].
- **Reddit.** r/rust welcomes project posts that explain the work; r/commandline and r/linux like terminal toys; r/unixporn has strict post rules [recalled]. Post one at a time with the GIF or video, and answer comments.
- **Lobsters** needs an invitation; posting your own work is allowed in moderation [recalled].
- **Lists.** awesome-rust accepts entries with more than 50 stars or 2,000 crates.io downloads [read](https://github.com/rust-unofficial/awesome-rust/blob/main/CONTRIBUTING.md). `awesome-tuis` and Terminal Trove list terminal programs [recalled]. Submit after the first wave, once the numbers qualify.
- **Newsletters.** This Week in Rust no longer accepts project-update PRs, and declines articles with excessive LLM text [read](https://github.com/rust-lang/this-week-in-rust). A short human-written blog post about how the fire works is the way in, and it also serves Hacker News and Reddit. Console.dev and Changelog News take submissions [recalled].
- **Timing.** VISION.md names cold evenings and Christmas. Launch in early December or before the winter of the year it is ready [recalled].

## Launch plan

1. Finish group 4a: `dist init` and the config above, without the `publish-crates` job. Test with a `v0.1.0-rc.1` prerelease: archives, checksums, attestations, both scripts on real machines. `dist` skips Homebrew for prereleases by default [read](https://axodotdev.github.io/cargo-dist/book/installers/homebrew.html).
2. Group 4b: the README with the demo and the install lines. Cargo uploads the README with the crate, so the crates.io page of `0.1.0` shows the README as it is at the publish [read](https://doc.rust-lang.org/cargo/reference/manifest.html#the-readme-field).
3. Tag `v0.1.0`. The pipeline makes the release and the tap formula. Check the scripts and `brew install tumbletoad/tap/ttfp`.
4. The owner publishes `0.1.0` to crates.io by hand from that tag and sets up trusted publishing. Check `cargo binstall ttfp`. Then add the `publish-crates` job to the pipeline, so the next version publishes by itself.
5. The owner submits the first WinGet manifest with Komac. Once it is merged, add the WinGet job to `dist` and the WinGet line to the README.
6. Publish the blog post. Show HN on a weekday morning. Then r/rust, then r/commandline, a day or more apart.
7. After the numbers qualify: awesome-rust and the other lists. Welcome AUR, nixpkgs, Scoop, and homebrew-core packagers, and link their lines in the README.

## Actions for the owner

- **crates.io:** sign in with GitHub and verify an email address on the account. Create an API token that may publish new crates, run `cargo login`, remove `publish = false`, and run `cargo publish` for `0.1.0`. Revoke the token afterwards [read](https://doc.rust-lang.org/cargo/reference/publishing.html#before-your-first-publish). Permanent: the crate name `ttfp` and every version.
- **crates.io trusted publisher:** on the crate settings, add repository `tumbletoad/ttfp`, the workflow file `release.yml`, and environment `release`.
- **GitHub environment:** create `release` in the repository settings; optionally limit it to tags `v*`.
- **Homebrew tap:** create the public repo `tumbletoad/homebrew-tap` with a README. Permanent: the tap name in every install line.
- **Secret `HOMEBREW_TAP_TOKEN`:** a fine-grained PAT with contents write on `homebrew-tap` only, stored in `tumbletoad/ttfp`. Note its expiry date.
- **Immutable releases:** turn them on in the repository settings before `v0.1.0`. Permanent: a tag, once released, cannot move.
- **WinGet:** fork `microsoft/winget-pkgs` under `tumbletoad`; submit the first manifest with Komac. Permanent: the identifier, for example `TumbleToad.TTFP`.
- **Secret `WINGET_TOKEN`:** a classic PAT with `public_repo` and `workflow` scopes, stored in `tumbletoad/ttfp`.
- **Launch accounts:** Hacker News and Reddit accounts with some history, since brand-new accounts are filtered [recalled].

Not needed at launch: npm, AUR, Scoop, nixpkgs, and Apple or Windows code signing.

## What could not be verified

- Whether `dist`'s release upload works with immutable releases on.
- That `cargo binstall` finds `dist`'s archives without extra metadata.
- The speed cost of musl and of `opt-level = "s"` for the real solver, which does not exist yet.
- Windows Defender SmartScreen and macOS Gatekeeper do not apply to binaries fetched by `curl`, Homebrew, or WinGet, but do to a browser download [recalled]. Signing is out of scope.

## Proposed changes to PLAN.md

- **Distribution:** name the tooling: `dist` for the pipeline, crates.io by trusted publishing from a `dist` publish job after the first manual publish, no `release-plz` for now.
- **Distribution:** name the launch channels: GitHub Releases, shell and PowerShell scripts, crates.io with `cargo binstall`, the Homebrew tap, and WinGet. Scoop, AUR, nixpkgs, and homebrew-core follow demand, preferably from community packagers. No npm.
- **Distribution:** name the six targets, with musl for Linux.
- **4a:** add immutable releases and the WinGet job; the first WinGet manifest is the owner's.
- **4b:** the demo is a VHS tape, rendered to MP4 for GitHub and GIF for crates.io.
- **4c:** remove `publish = false` from `Cargo.toml` in the first-release PR.
- **New step 4d, launch:** blog post, Show HN, Reddit, then the lists.
` for the two Windows archives [read](https://github.com/vedantmgoyal9/winget-releaser#inputs). The first manifest can be made with Komac, which the action uses underneath [read](https://github.com/vedantmgoyal9/winget-releaser). WinGet accepts a zip holding a portable exe [recalled]. Microsoft reviews each PR, usually within a day or two [recalled].
- **Scoop.** Main needs about 500 stars and 150 forks [read](https://github.com/ScoopInstaller/Scoop/wiki/Criteria-for-including-apps-in-the-main-bucket). Extras has a lower, informal bar and an autoupdate bot [recalled]. A Windows user with Scoop usually also has WinGet. Defer.
- **AUR.** Reach is Arch users, who often package popular tools themselves. The AUR holds only PKGBUILDs, and a package must not duplicate one in the official repos [read](https://wiki.archlinux.org/title/AUR_submission_guidelines). A `-bin` package that fetches the musl release is a short PKGBUILD [recalled]. Defer and welcome a community packager.
- **nixpkgs.** New packages go in `pkgs/by-name/<2 letters>/<name>/package.nix`, and every new package is a cost the maintainers weigh [read](https://github.com/NixOS/nixpkgs/blob/master/pkgs/README.md). A Rust package uses `rustPlatform.buildRustPackage` and the `r-ryantm` bot proposes updates [recalled]. Defer.
- **npm wrapper.** `dist` can build an npm package that fetches the binary, so `npx ttfp` works [read](https://axodotdev.github.io/cargo-dist/book/installers/index.html). npm trusted publishing is GA since July 2025 and adds provenance by default [read](https://github.blog/changelog/2025-07-31-npm-trusted-publishing-with-oidc-is-generally-available/). For a Rust terminal toy the audience overlap is small and it adds an account and a name to guard. Skip.
- **Others.** Debian, Fedora, and Ubuntu packaging takes months and a sponsor; leave it to distro packagers [recalled]. Snap and Flatpak suit GUI apps more than a terminal binary [recalled]. `mise` and `aqua` can install from GitHub Releases with no work from the owner [recalled].

Name check on 28 November 2026, against each registry's own API, with a known name answering and a junk name not [measured]: crates.io and npm have no `ttfp`, Homebrew has no formula `ttfp`, the AUR has no `ttfp` or `ttfp-bin`, a code search of nixpkgs finds no package `ttfp`, and `tumbletoad/homebrew-tap` does not exist yet. Nothing is claimed.

## Release tooling

**`dist` is maintained.** Releases 0.31 (February 2026), 0.32 (May), 0.33 (September), 0.33.1 (October), and 0.34.0 (1 November 2026). Commits landed in the week before this report [read](https://github.com/axodotdev/cargo-dist/blob/main/CHANGELOG.md). Recent work: native Windows arm64 runners (unreleased), Apple Silicon builds on newer macOS runners, cross-compilation with `cargo-zigbuild` and `cargo-xwin`, and attestation fixes [read](https://github.com/axodotdev/cargo-dist/blob/main/CHANGELOG.md).

What `dist` gives for free: the build matrix, archives, checksums, GitHub artifact attestations with `github-attestations = true` (off by default) [read](https://axodotdev.github.io/cargo-dist/book/supplychain-security/attestations/github.html), the release, the installers, and the tap push. Users verify with `gh attestation verify` [read](https://axodotdev.github.io/cargo-dist/book/supplychain-security/attestations/github.html). Custom publish jobs are reusable workflows named in `publish-jobs`, with their own permissions in `github-custom-job-permissions` [read](https://axodotdev.github.io/cargo-dist/book/ci/customizing.html).

**Proven pattern for crates.io.** The `mrj` project runs exactly this: `publish-jobs = ["homebrew", "./publish-crates"]`, a `publish-crates.yml` reusable workflow that calls `rust-lang/crates-io-auth-action@v1` and `cargo publish`, and `id-token = "write"` for that job. crates.io shows `mrj` 0.5.0 as published by trusted publishing from that repository [read](https://github.com/dhth/mrj/pull/105), [measured](https://crates.io/api/v1/crates/mrj/versions). Which workflow file name the crates.io trusted-publisher form expects for a reusable workflow (the caller `release.yml` or the callee) is not verified; try `release.yml` first.

**Hand-written Actions with `cross` or `cargo-zigbuild`.** Gives full control, but someone writes and maintains the matrix, the archive naming, the checksums, the attestation step, the installers, and the formula. That is the upkeep the owner wants to avoid. With native arm64 runners free, cross-compilation tools are hardly needed anyway [read](https://github.blog/changelog/2025-08-07-arm64-hosted-runners-for-public-repositories-are-now-generally-available/).

**`release-plz`.** It opens a release PR with the version bump and a changelog, then tags, publishes to crates.io, and creates the GitHub Release [read](https://github.com/release-plz/release-plz). It supports trusted publishing natively, and also needs the first publish by hand [read](https://github.com/release-plz/release-plz/blob/main/website/docs/github/quickstart.md). The catch: a tag pushed with the default `GITHUB_TOKEN` does not trigger the `dist` workflow, so it needs a PAT or a GitHub App token [recalled]. Revisit when releases become frequent.

**Recommended setup.**

1. `dist init` writes `dist-workspace.toml` and `.github/workflows/release.yml`.
2. Config: six targets, `installers = ["shell", "powershell", "homebrew"]`, `tap = "tumbletoad/homebrew-tap"`, `publish-jobs = ["homebrew", "./publish-crates"]`, `github-attestations = true`, `install-updater = false`.
3. `publish-crates.yml` as in the `mrj` pattern, in a GitHub environment named `release`.
4. A `winget.yml` reusable workflow with `winget-releaser`, added to `post-announce-jobs` once the first manifest is merged. A release created by `GITHUB_TOKEN` does not fire `on: release` workflows [recalled], so it must be a `dist` job, not a separate trigger.
5. A release: bump `version` in `Cargo.toml` in a PR, merge, `git tag v0.1.0 && git push --tags`.

## Targets

| Target | Runner | Note |
|---|---|---|
| `x86_64-pc-windows-msvc` | `windows-latest` | most Windows users |
| `aarch64-pc-windows-msvc` | cross from x64 today, native `windows-11-arm` in the next `dist` | Snapdragon laptops |
| `aarch64-apple-darwin` | `macos-15` | most Macs; Tier 1 [read](https://blog.rust-lang.org/2025/08/19/demoting-x86-64-apple-darwin-to-tier-2-with-host-tools/) |
| `x86_64-apple-darwin` | cross from Apple Silicon | Tier 2 since Rust 1.90 [read](https://blog.rust-lang.org/2025/08/19/demoting-x86-64-apple-darwin-to-tier-2-with-host-tools/); last Intel runner retires fall 2027 [read](https://github.blog/changelog/2025-09-19-github-actions-macos-13-runner-image-is-closing-down/) |
| `x86_64-unknown-linux-musl` | `ubuntu-latest` | static, runs on any distro |
| `aarch64-unknown-linux-musl` | `ubuntu-24.04-arm` | Raspberry Pi, Graviton |

- **Cost.** Standard runners, including the arm64 ones, are free and unlimited for public repositories [read](https://docs.github.com/en/actions/reference/runners/github-hosted-runners). The jobs run in parallel, so a release takes about as long as the slowest build, a few minutes for a crate this small [recalled]. The real cost of a target is a platform to keep working, not CI minutes.
- **musl against glibc.** A static musl binary has no glibc version floor, which avoids "GLIBC_2.xx not found" on older distros. `dist` supports musl targets and uses them in its installers [read](https://github.com/axodotdev/cargo-dist/blob/main/CHANGELOG.md). musl's allocator is slow, but the fire allocates nothing per frame, so it should not show [recalled]. Check the frame time on musl in the performance step; ship glibc builds only if a measurement asks.
- **Intel Mac.** Keep it while it costs nothing. Drop it when the toolchain or `dist` does.

## Binary size

Measured on the current skeleton (the stub fire), Windows x64, rustc 1.99.1, `cargo build --release` with the profile overridden by `CARGO_PROFILE_RELEASE_*` [measured]:

| Profile | Size |
|---|---|
| Cargo defaults (`opt-level 3`, no LTO, 16 codegen units, unwind, no strip) | 130,560 B |
| current profile with `panic = "unwind"` | 114,688 B |
| current profile (`opt 3`, fat LTO, 1 CGU, abort, strip) | 111,616 B |
| current profile with `opt-level = "s"` or `"z"` | 108,544 B |

- The binary is about a tenth of the 1 MB budget. The fire code will add tens of KB, not hundreds [recalled].
- `opt-level = "s"` or `"z"` saved 3 KB (under 3%). They also slow the inner loops, often by tens of percent, because they inhibit unrolling and vectorization [recalled]. Not worth it. Cargo can set `opt-level` per package, but TTFP is one crate, so a split would need a second crate; not worth it either [recalled].
- LTO and one codegen unit help both size and speed. Keep them [read](https://github.com/johnthagen/min-sized-rust).
- `panic = "abort"` removes the unwinding code [read](https://github.com/johnthagen/min-sized-rust). With abort, `Drop` guards do not run on a panic, but the panic hook does. The terminal restore on panic must live in the panic hook, which the house rules already require [recalled].
- `strip = true` matters on Linux and macOS, where symbols sit in the binary [read](https://github.com/johnthagen/min-sized-rust). On Windows, MSVC keeps them in the PDB anyway [recalled].
- `build-std` needs nightly and saves tens of KB on the standard library [read](https://github.com/johnthagen/min-sized-rust). Not worth a nightly toolchain in the release pipeline.
- `dist` ships `.tar.xz` on Unix and `.zip` on Windows, which halve the download again [recalled].

## README demo

- **VHS** scripts a terminal session in a `.tape` file and renders GIF, MP4, WebM, or PNG frames [read](https://github.com/charmbracelet/vhs). It drives xterm.js in headless Chrome, which renders 24-bit color [recalled]. The tape is a tracked file, so the demo can be re-rendered after each look change.
- **asciinema with `agg`** turns a recording into a GIF through gifski, with good frame timing and dithering [read](https://github.com/asciinema/agg). The `.cast` file does not play inside a GitHub README; it needs a link to asciinema.org or a GIF [recalled]. A fire changes most cells every frame, so a cast file gets large.
- **GIF** is limited to 256 colors per frame. Fire gradients band unless dithered; gifski dithers well [recalled].
- **MP4** dragged into a README edit on GitHub becomes a `user-attachments` URL and plays inline with full color. An MP4 committed to the repo shows only as a link [recalled].
- **crates.io** renders the README but does not play video. Images need absolute URLs [recalled].

Choose: one VHS tape, rendered to `demo.mp4` for the GitHub README and to a short `demo.gif` (a few seconds, small window) as the crates.io fallback. Record on a dark theme at about 100 by 30 cells, 30 fps, 10 to 15 seconds. Keep the large files out of the git history, for example on the release or a docs branch.

## Launch

- **Show HN.** For things people can run; make it easy to try with no sign-up; the maker must be around to answer; no asking friends for votes; a later version bump alone is not a new Show HN [read](https://news.ycombinator.com/showhn.html). A title that says what it is, for example "Show HN: TTFP – a physically simulated fireplace for your terminal". A first comment on how the fire works (the solver, blackbody light, half blocks) suits the audience [recalled]. Weekday mornings US time get the most traffic [recalled].
- **Reddit.** r/rust welcomes project posts that explain the work; r/commandline and r/linux like terminal toys; r/unixporn has strict post rules [recalled]. Post one at a time with the GIF or video, and answer comments.
- **Lobsters** needs an invitation; posting your own work is allowed in moderation [recalled].
- **Lists.** awesome-rust accepts entries with more than 50 stars or 2,000 crates.io downloads [read](https://github.com/rust-unofficial/awesome-rust/blob/main/CONTRIBUTING.md). `awesome-tuis` and Terminal Trove list terminal programs [recalled]. Submit after the first wave, once the numbers qualify.
- **Newsletters.** This Week in Rust no longer accepts project-update PRs, and declines articles with excessive LLM text [read](https://github.com/rust-lang/this-week-in-rust). A short human-written blog post about how the fire works is the way in, and it also serves Hacker News and Reddit. Console.dev and Changelog News take submissions [recalled].
- **Timing.** VISION.md names cold evenings and Christmas. Launch in early December or before the winter of the year it is ready [recalled].

## Launch plan

1. Finish group 4a: `dist init`, the config above, the `publish-crates` job. Test with a `v0.1.0-rc.1` prerelease: archives, checksums, attestations, both scripts on real machines. `dist` skips Homebrew for prereleases by default [read](https://axodotdev.github.io/cargo-dist/book/installers/homebrew.html).
2. The owner publishes `0.1.0` to crates.io by hand and sets up trusted publishing.
3. Tag `v0.1.0`. The pipeline makes the release and the tap formula. Check `cargo binstall ttfp` and `brew install tumbletoad/tap/ttfp`.
4. The owner submits the first WinGet manifest with Komac. Once merged, add the WinGet job to `dist`.
5. Group 4b: README with the demo and install lines that all work.
6. Publish the blog post. Show HN on a weekday morning. Then r/rust, then r/commandline, a day or more apart.
7. After the numbers qualify: awesome-rust and the other lists. Welcome AUR, nixpkgs, Scoop, and homebrew-core packagers, and link their lines in the README.

## Actions for the owner

- **crates.io:** sign in with GitHub. Remove `publish = false`, run `cargo publish` for `0.1.0`. Permanent: the crate name `ttfp` and every version.
- **crates.io trusted publisher:** on the crate settings, add repository `tumbletoad/ttfp`, the workflow file (try `release.yml`), and environment `release`.
- **GitHub environment:** create `release` in the repository settings; optionally limit it to tags `v*`.
- **Homebrew tap:** create the public repo `tumbletoad/homebrew-tap` with a README. Permanent: the tap name in every install line.
- **Secret `HOMEBREW_TAP_TOKEN`:** a fine-grained PAT with contents write on `homebrew-tap` only, stored in `tumbletoad/ttfp`. Note its expiry date.
- **Immutable releases:** turn them on in the repository settings before `v0.1.0`. Permanent: a tag, once released, cannot move.
- **WinGet:** fork `microsoft/winget-pkgs` under `tumbletoad`; submit the first manifest with Komac. Permanent: the identifier, for example `TumbleToad.TTFP`.
- **Secret `WINGET_TOKEN`:** a classic PAT with `public_repo` and `workflow` scopes, stored in `tumbletoad/ttfp`.
- **Launch accounts:** Hacker News and Reddit accounts with some history, since brand-new accounts are filtered [recalled].

Not needed at launch: npm, AUR, Scoop, nixpkgs, and Apple or Windows code signing.

## What could not be verified

- Whether `dist`'s release upload works with immutable releases on.
- Which workflow file the crates.io trusted-publisher form wants for a `dist` reusable job.
- That `cargo binstall` finds `dist`'s archives without extra metadata.
- The speed cost of musl and of `opt-level = "s"` for the real solver, which does not exist yet.
- Windows Defender SmartScreen and macOS Gatekeeper do not apply to binaries fetched by `curl`, Homebrew, or WinGet, but do to a browser download [recalled]. Signing is out of scope.

## Proposed changes to PLAN.md

- **Distribution:** name the tooling: `dist` for the pipeline, crates.io by trusted publishing from a `dist` publish job, no `release-plz` for now.
- **Distribution:** name the launch channels: GitHub Releases, shell and PowerShell scripts, crates.io with `cargo binstall`, the Homebrew tap, and WinGet. Scoop, AUR, nixpkgs, and homebrew-core follow demand, preferably from community packagers. No npm.
- **Distribution:** name the six targets, with musl for Linux.
- **4a:** add immutable releases and the WinGet job; the first WinGet manifest is the owner's.
- **4b:** the demo is a VHS tape, rendered to MP4 for GitHub and GIF for crates.io.
- **4c:** remove `publish = false` from `Cargo.toml` in the first-release PR.
- **New step 4d, launch:** blog post, Show HN, Reddit, then the lists.
