# Checks and releases

[TTFireplace](../web/README.md) and [TTFireplace for Terminal](../terminal/README.md) can ship on different days and at different versions. Each release tag stages one edition. The workflows have read-only repository access. Once [Web hosting](#host-web) is enabled, approval to push a stable Web tag also authorizes deployment. Other publication requires separate owner approval.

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

CI checks the built page against its package version, fingerprint and source revision. It checks the native binary’s `--version` against its Cargo package. To repeat either check on a clean build, run `node .github/stage.mjs web --check` or `node .github/stage.mjs terminal --check` from the repository root. These checks write no artifacts. Run `bash .github/hosting/test.sh` to test the deployment checks offline.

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

## Host Web

### Set up once

1. Create a dedicated Cloudflare Worker named `ttfireplace`. Disable `workers.dev` and preview URLs. Leave `WEB_DEPLOY_ENABLED` off during setup.
2. Have the domain owner attach only `fire.ttasks.app` as a [custom domain](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) when ready to launch. Check the Worker content before attaching it. Anything already deployed becomes public there. TTasks manages `ttasks.app` separately.
3. Restrict tag creation to repository admins. Block updates and deletion of release tags. In GitHub, restrict the `web-production` environment to tags matching `web-v*`. Leave required reviewers off.
4. In that environment, set the variable `CLOUDFLARE_ACCOUNT_ID` and the secret `CLOUDFLARE_API_TOKEN`. Grant the token [Editor on the existing Worker](https://developers.cloudflare.com/workers/authorization/workers/) only. The workflow needs no zone or DNS permissions.
5. Confirm that HTTPS works without redirects, injected scripts or challenges. The live check compares every byte. Ask the domain owner to check Real User Monitoring, Zaraz and Rocket Loader, which can change responses for some visitors. If needed, use a [configuration rule](https://developers.cloudflare.com/rules/configuration-rules/settings/) matching `http.host eq "fire.ttasks.app"` to disable them on this host. If [Bot Fight Mode](https://developers.cloudflare.com/bots/get-started/bot-fight-mode/) is on, consult the domain owner before enabling uploads. It can challenge the runner and applies across the zone.
6. To enable automatic deployment, set the **repository** variable `WEB_DEPLOY_ENABLED` to `true`. Leave it unset or `false` for staging only.

### Publish an approved version

Check out the owner-approved commit on `main`. Push one stable Web tag at a time. Use a higher version than all previous stable Web tags. For example, to publish `1.2.3`, run these commands.

```sh
git tag -a web-v1.2.3 -m web-v1.2.3
git push origin refs/tags/web-v1.2.3
```

Check that **Stage Web → deploy** succeeded. After checks and staging, the job verifies the newest stable tag and the ZIP contents. It publishes only [the page](https://fire.ttasks.app/), `LICENSE-APACHE.txt` and `LICENSE-MIT.txt`. It compares all three HTTPS responses with the staged files.

**Reruns skip deployment even when green.** Prereleases and Terminal tags only stage artifacts. Branch pushes, pull requests and tag edits never deploy.

### Recover

If verification fails, the new version may already be live. Set `WEB_DEPLOY_ENABLED` to `false`. Cancel queued runs and let active deployments finish.

- If a previous release worked, open **ttfireplace → Deployments** in Cloudflare and [roll back](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) to that version. Compare `https://fire.ttasks.app/` with its staged page.
- If the first release needs to come offline, ask the domain owner to detach only the `fire.ttasks.app` custom domain from `ttfireplace`. Leave `ttasks.app` in place.

If the domain was detached, restore a safe page on the Worker before asking the domain owner to reattach it. Confirm HTTPS again. To publish the fix, re-enable deployment and push a fresh, approved higher version.
