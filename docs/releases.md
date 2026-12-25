# Checks and releases

[TT Fireplace](../web/README.md) and [TTFireplace for Terminal](../terminal/README.md) can ship on different days and at different versions. Each release tag stages one edition. The [public preview](#preview-main) follows `main` automatically. Once [Web hosting](#host-web) is enabled, approval to push a stable Web tag also authorizes deployment to production. Other publication requires separate owner approval.

## Required checks

Require these five job names on `main`.

- `web`
- `check (ubuntu-latest)`
- `check (macos-latest)`
- `check (windows-latest)`
- `msrv`

[Web](../.github/workflows/web.yml) and [CI](../.github/workflows/ci.yml) both run for every pull request, merge group and push to `main`. [Path selection](../.github/scope.sh) runs after checkout and skips only steps inside a job. On `main`, [Web preview](../.github/workflows/web-preview.yml) always runs the full Web checks before publishing, even for a change outside `web/`.

| What changed | Checks that run |
|---|---|
| `web/` | Node 22 install, type check, offline shader validation, unit tests and a standalone build |
| `terminal/` | Rust formatting on Linux, Clippy, tests and a release build on all three systems, plus a Linux build with the minimum Rust version and the benchmark harness tests |
| `bench/` | Harness tests on all three systems |
| `docs/` or the root README, AGENTS, CLAUDE or VISION files | Check the scope in all five jobs |
| Workflows, shared configuration, licenses or an unknown path | All checks |

Changes across folders combine their checks. If the base is missing or differs from the first parent, all checks run. Web can narrow the unit tests on a pull request when the dependency graph identifies the affected files. Main and release builds run the full tests for each applicable edition.

CI checks the built page against its package version, fingerprint and source revision. It checks the native binary’s `--version` against its Cargo package. To repeat either check on a clean build, run `node .github/stage.mjs web --check` or `node .github/stage.mjs terminal --check` from the repository root. These checks write no artifacts. Run `bash .github/hosting/test.sh` to test the deployment checks offline.

## Preview main

Open [TT Fireplace Preview](https://tumbletoad.github.io/ttfp/) without signing in. Each new visit or reload starts with the default settings and a fresh fire. Switching tabs keeps the current fire unless the browser discards the tab. If the graphics device restarts, the page keeps the settings and pile through its recovery attempt. The regular site and the offline file still remember settings between visits.

Each push to `main` builds the offline page. After Web checks pass, the workflow uploads a copy with preview metadata, `version.txt`, the link image and both licenses. A separate job checks that the commit is still at the tip of `main`, deploys to GitHub Pages and checks the revision and version file served over HTTPS. An older build skips publication when a newer commit has landed.

On Preview, the version file contains the Web version with its content fingerprint and the short commit ID. Only a change to the Web build prompts a refresh. On the release site, the version file is a copy of the verified `SOURCE.txt`. Only a newer stable version prompts a refresh.

If publication fails, open **Web preview** for the current tip in Actions. Choose **Re-run failed jobs** to retry deployment with the same artifact. After one day, the artifact expires. Choose **Re-run all jobs** to rebuild it.

In **Settings → Pages**, set the source to **GitHub Actions**. Restrict the `github-pages` environment to the `main` branch. Only the deployment job needs Pages write access and an identity token. The preview uses no Cloudflare credentials or release tags.

## Prepare a version

1. Choose the edition and update its manifest, lockfile and changelog in one pull request. Keep the other edition’s version unchanged.
2. Use three numbers such as `1.2.3`. A prerelease can end in `-alpha.1`, `-beta.1` or `-rc.1`. The development placeholder `0.0.0` cannot be staged.
3. After the checks pass and the change lands, build the chosen edition from a clean checkout of `main`. Run `node .github/stage.mjs web --check-release` or `node .github/stage.mjs terminal --check-release` from the repository root. This checks the build and patch notes before you create the tag.
4. Confirm the exact commit on `main` and the edition with the owner. Only create a tag with approval. Use a fresh tag for each version.

| Edition | Version files | Changelog | Example tag |
|---|---|---|---|
| Web | [package.json](../web/package.json) and [package-lock.json](../web/package-lock.json) | [Web](../web/CHANGELOG.md) | `web-v1.2.3` |
| Terminal | [Cargo.toml](../terminal/Cargo.toml) and [Cargo.lock](../terminal/Cargo.lock) | [Terminal](../terminal/CHANGELOG.md) | `terminal-v0.4.0` |

In `web/`, `npm version 1.2.3 --no-git-tag-version` updates both version files for the example above. In `terminal/`, edit the package version and run `cargo check` to refresh the lockfile. Review the diff before committing.

### Patch notes

Keep a short list of changes people will notice at the top of the edition’s changelog. Group related fixes into a single bullet. Use a heading such as `## 1.2.3 (unreleased)` while testing. Before tagging a full release, replace `unreleased` with the release date in `YYYY-MM-DD` format.

Staging a stable tag requires one dated section for that version with at least one bullet. The release workflow shows the same notes in its job summary.

## Inspect the staged files

A new tag runs that edition’s full checks first. A clean checkout must match the tag, the triggering revision and a commit in the history of `main`. [The staging script](../.github/stage.mjs) checks the version against the built file and includes both licenses, `SOURCE.txt` and `SHA256SUMS` with each edition.

- [Stage Web](../.github/workflows/web-release.yml) produces a ZIP named for the Web tag. Extract it and open `index.html` in a browser with WebGPU. The page carries the Web version, content fingerprint and source revision. Only link previews use `fireplace.jpg`. The HTML still works by itself.
- [Stage Terminal](../.github/workflows/terminal-release.yml) produces one native build per runner. A short headless run verifies the commit recorded in the binary. The name includes the terminal tag and Rust host triple. Extract the Windows ZIP or the Linux or macOS tarball. Run `.\ttfp.exe --version` on Windows or `./ttfp --version` on Linux or macOS. The tarballs preserve executable permissions.

Use the artifacts of a successful workflow run. Compare the tag and full commit in `SOURCE.txt` with the approved revision. Check the extracted files against `SHA256SUMS` before using them. The checksums cover the contents, independent of how Actions packages the download.

## Host Web

### Set up once

1. Create a dedicated Cloudflare Worker named `ttfireplace`. Disable `workers.dev` and preview URLs. Leave `WEB_DEPLOY_ENABLED` off during setup.
2. Leave the Worker detached while it contains the starter page. TTasks manages `ttasks.app` separately.
3. Restrict tag creation to repository admins. Block updates and deletion of release tags. In GitHub, restrict the `web-production` environment to tags matching `web-v*`. Leave required reviewers off. Create a separate `web-first-verification` environment with no secrets, restricted to the tag `web-v1.0.0`. Require the release operator as reviewer and allow self-review so the operator can start the read-only comparison.
4. In `web-production`, set both `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` as **secrets**. Grant the token [Editor on the existing Worker](https://developers.cloudflare.com/workers/authorization/workers/) only. The workflow needs no zone or DNS permissions.
5. The live check compares every byte. Ask the domain owner to check Real User Monitoring, Zaraz and Rocket Loader, which can change responses for some visitors. If needed, use a [configuration rule](https://developers.cloudflare.com/rules/configuration-rules/settings/) matching `http.host eq "fire.ttasks.app"` to disable them on this host. If [Bot Fight Mode](https://developers.cloudflare.com/bots/get-started/bot-fight-mode/) is on, consult the domain owner before enabling uploads. It can challenge the runner and applies across the zone.
6. To enable automatic deployment, set the **repository** variable `WEB_DEPLOY_ENABLED` to `true`. Leave it unset or `false` for staging only.

### Publish an approved version

Check out the owner-approved commit on `main`. Push one stable Web tag at a time. Use a higher version than all previous stable Web tags. For example, to publish `1.2.3`, run these commands.

```sh
git tag -a web-v1.2.3 -m web-v1.2.3
git push origin refs/tags/web-v1.2.3
```

Check that **Stage Web → deploy** succeeded. After checks and staging, the job verifies the newest stable tag and the ZIP contents. It uploads only [the page](https://fire.ttasks.app/), `version.txt`, `fireplace.jpg`, `LICENSE-APACHE.txt` and `LICENSE-MIT.txt`. For releases after 1.0.0 it immediately compares each HTTPS response with the staged file.

**First launch only (`web-v1.0.0`).** Keep later releases on hold through these steps.

1. Wait for **deploy** to confirm that the uploaded version has 100% of the Worker's traffic. Compare the printed tag and commit with the approved release. If the check fails, leave the domain detached.
2. Give the active version ID and commit to the domain owner. After confirming that version is still active, the owner attaches only `fire.ttasks.app` as a [custom domain](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/). This makes the fireplace public.
3. Once the owner confirms HTTPS is ready, approve **web-first-verification** under **Review deployments** in the same run. This starts only the live comparison. Confirm **verify-first-launch** passes against the same artifact before announcing the site.

**Reruns skip production deployment even when green.** Prereleases and Terminal tags only stage artifacts. Branch pushes, pull requests and tag edits never deploy to production.

### Recover

If verification fails, the new version may already be live. Set `WEB_DEPLOY_ENABLED` to `false`. Cancel queued runs and let active deployments finish.

- If the first run fails before domain attachment, leave the Worker detached. For a fresh attempt, update the first-launch tag in [the workflow](../.github/workflows/web-release.yml), this guide and the `web-first-verification` tag rule to the same higher approved version. Keep the original tag intact.
- If only **verify-first-launch** fails, check the active version and fix any HTTPS or caching issue. While the original artifact is available, [rerun just that job](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs#re-running-a-specific-job-in-a-workflow) in the same run. Approve the comparison again if prompted. It reuses the staged files without uploading. After it passes, restore `WEB_DEPLOY_ENABLED` for future releases.
- If a previous release worked, open **ttfireplace → Deployments** in Cloudflare and [roll back](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) to that version. Compare `https://fire.ttasks.app/` with its staged page.
- If the first release needs to come offline, ask the domain owner to detach only the `fire.ttasks.app` custom domain from `ttfireplace`. Leave `ttasks.app` in place.

If another upload is needed, re-enable deployment and push the fresh, approved higher version. For a detached Worker, use the first-launch procedure above so the domain owner can check the active version before reconnecting it.
