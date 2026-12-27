# Releasing

Each release ships Linker-Edit two ways:

- **Desktop installers** on the GitHub release: Windows (NSIS `.exe`), macOS (`.dmg`, plus the `.zip` updates use) for Apple silicon and Intel, and Linux (`.AppImage`). Installed apps update themselves from the newest GitHub release of their channel.
- **The npm package** `linker-edit`, which users run with `npx linker-edit@latest`, or `@nightly`.
- **The web UI** on its own, `Linker-Edit-<version>-web.tar.gz` with its `.sha256`, packed from `apps/desktop/build` by the Linux build. People's own web addresses (`apps/web`) download it from the newest stable release each time they deploy.

Both are built from `apps/desktop`, the app's npm workspace. A release also ships the MCP servers people use without
Linker-Edit, `gimp-mcp`, `figma-mcp` and `resolve-mcp`, built from `packages/`: see [The MCP servers' mirrors](#the-mcp-servers-mirrors).

## Channels

Like T3 Code, Linker-Edit ships on two channels:

- **Nightly**: a build of `main` on each day it changed, named by its day: *Nightly 2026.12.12*. Its version is the next stable's with the UTC day and time after it, `0.9.0-nightly.20261212.1430`, so it sorts after the stable release before it and before the next one. A day has one nightly: another that day replaces it, with a later time, so installed apps still update to it. It's a pre-release on GitHub and `nightly` on npm.
- **Stable**: a numbered release, `0.8.0`, made by hand. It's GitHub's latest release and `latest` on npm.

The version is the tag (`v0.8.0`, `v0.9.0-nightly.20261212.1430`), the installers' file names and what npm shows; the app shows the name, `0.8.0` or `Nightly 2026.12.12`. `apps/desktop/shared/release-name.ts` turns a version into its name and compares versions; `apps/desktop/scripts/release-version.ts` picks the next one from the tags.

Installed apps keep to the channel they were installed from, unless the user picks the other in **Settings → About & updates → Update channel** (kept in `update-channel.json` in the app's data folder). `apps/desktop/desktop/updater.ts` sets electron-updater up for it: a nightly app follows the newest pre-release tagged `-nightly`, through its `nightly*.yml` files; a stable app reads GitHub's latest release and its `latest*.yml`. On the other channel than the installed version's, it may go down a version, from `0.9.0-nightly.…` to `0.8.0`. The build writes the channel into the app (`app-update.yml`), because electron-builder doesn't take it from the version for GitHub.

The seven releases before there were channels, `v2026.11.14` to `v2026.12.06`, were named by their day and versioned by their time (`2026.1206.2108`). They come before the first stable release, 0.7.0. Their version numbers are higher than any of the new ones, so those apps don't update by themselves: their users download the latest release once.

## Make a release

The **Release** workflow makes a nightly at 03:17 UTC each day, unless `main` hasn't changed since the last one. To make one by hand: GitHub → Actions → **Release** → Run workflow, on `main`, with the channel *nightly*, or *stable* for a stable release. A stable release is one minor version after the newest stable, `0.8.0` → `0.9.0`, unless you type its version, such as `0.8.1` for a fix or `1.0.0`.

The workflow picks the version, then runs CI and the update tests beside step 1. The other steps wait for all of it:

1. Builds the installers from the commit the workflow ran on, each on its own platform: the agents' programs ship inside the app, and npm installs only the current platform's. Nothing is tagged yet, so a run that fails leaves the releases as they were.
2. Once the checks passed and every installer has built, deletes the day's earlier nightly and its tag if there is one, then tags the commit and creates the GitHub release with them and notes generated from the merged PRs, since the previous stable release for a stable one. The `latest*.yml` (stable) or `nightly*.yml` files are what installed apps check for updates; the two Mac builds' lists are merged into one.
3. Builds and publishes the npm package with provenance, from `apps/desktop` (`npm publish -w apps/desktop`), under the channel's npm tag. Its `prepack` copies the root's README, LICENSE and NOTICE into the package. While the repository is private this step is skipped: npm refuses provenance from a private repository.
4. Builds each MCP server with the release's version and pushes it to its mirror, unless what it runs is the same as the mirror's. This starts beside steps 2 and 3, so it also happens when npm refuses the package.

The app's `package.json` stays at `0.0.0`; the version is only stamped into what's built. Running apps check 15 seconds after they start and then every hour (desktop), or once a day (npm, for its channel's tag), and show the update in the sidebar.

## How the desktop app updates

- `apps/desktop/desktop/updater.ts` drives electron-updater. `apps/desktop/desktop/update-state.ts` moves its state from status to status, like T3 Code's update machine: checking, available, downloading, downloaded, up to date, error.
- The app sends that state to its server over IPC (`apps/desktop/server/appUpdate.ts`), and the server shows it to every page. A page on another of your computers shows that computer's update and can restart it.
- *Restart to update* waits until nothing is busy with Resolve: no turn, render or open. Then the app stops the server and everything it started (the agents, ffmpeg, the helpers running the app's own binary), because any of them still running keeps the installer from replacing its files. Then it runs the installer silently, which opens the app again.
- macOS works differently, because electron-updater's Mac updater installs through Squirrel.Mac, which refuses an app without a Developer ID. `apps/desktop/desktop/macUpdater.ts` checks and downloads through electron-updater all the same, then unpacks the release's zip for the Mac's architecture and checks its version. Once the app has quit, a shell script moves the new app in place of the old one, and puts the old one back if that fails. An app on the disk image, translocated by macOS (opened straight from Downloads), or in a folder the user can't write to can't replace itself; its sidebar links to the download.
- Before installing, it writes `update-install.json` in the app's data folder. If the app comes back on the old version, the sidebar says the update didn't install and offers to try again or download it.
- Its log is `updates.log`, next to `server.log`.

Before a release that changes any of this, run the update smoke test (see the README's Testing section). CI runs it on Linux, Windows and macOS.

Before a release that changes how Linker-Edit drives Resolve (`packages/resolve-mcp/` or `apps/desktop/server/resolve/`), run `npm run test:resolve`, which checks each tool in the real Resolve Studio on this computer, and `npm run test:live` against a scratch project.

## Building an installer locally

```sh
npm run dist:desktop
```

builds the installer for the computer you're on into `apps/desktop/release/`. `node apps/desktop/scripts/build-desktop.ts --dir` after `npm run build` only lays out the unpacked app in `apps/desktop/release/<platform>-unpacked`, which is quicker to try.

The build stages the app in `apps/desktop/.desktop-stage` with its own `package.json`, a lockfile made from the workspaces' one at the root, and only the packages it runs with, then runs electron-builder there. The app ships without an asar archive, because the agents' programs (`claude`, `codex`) and ffmpeg have to be real files to run, and the server reads the Resolve scripts from disk. They are also why the installer is about 400 MB.

In the installed app, Electron starts the server as Node (`ELECTRON_RUN_AS_NODE`) with `linker-edit --serve`, and its log goes to the app's log folder (`%APPDATA%\Linker-Edit\logs\server.log` on Windows, `~/Library/Logs/Linker-Edit` on macOS, `~/.config/Linker-Edit/logs` on Linux). Helper processes the agents start (the `linker` MCP server, the Resolve guard) run the same way.

## Signing

Releases build unsigned for now: Windows shows SmartScreen on first launch, and Mac builds are signed ad hoc, so macOS asks once. To sign, add these repository secrets and the next release uses them:

| Secret | For |
| --- | --- |
| `CSC_LINK`, `CSC_KEY_PASSWORD` | The code signing certificate (`.p12`, base64) and its password. A Developer ID Application certificate on macOS, or an Authenticode one on Windows. |
| `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | Notarizing the Mac app, so macOS opens it without asking. |

## The MCP servers' mirrors

`gimp-mcp`, `figma-mcp` and `resolve-mcp` each have a repository of their own,
[FerretMedia/gimp-mcp](https://github.com/FerretMedia/gimp-mcp), [FerretMedia/figma-mcp](https://github.com/FerretMedia/figma-mcp)
and [FerretMedia/resolve-mcp](https://github.com/FerretMedia/resolve-mcp), that people install from with
`npx -y github:FerretMedia/<name>`. A mirror holds the package's build: `dist/`, its README, the LICENSE, and a
`package.json` with nothing to build or install, so `npx` runs it as it comes. The packages' own `package.json` stay at
`0.0.0`, like the app's; the release stamps its version into the mirror's.

The mirrors are read-only: issues, pull requests, the wiki, projects and discussions are off, and their README sends
changes here. Only the Release workflow writes to them, with each mirror's own deploy key, kept here as the secret
`MIRROR_KEY_<NAME>`, like `MIRROR_KEY_GIMP_MCP`. Never push to a mirror by hand.

To mirror another package, whose `npm run build` writes everything it runs to `dist/`:

1. Create the repository with a README, and turn off what the others have off:
   `gh repo create FerretMedia/<name> --public --add-readme --disable-issues --disable-wiki`, then
   `gh api -X PATCH repos/FerretMedia/<name> -F has_projects=false -F has_discussions=false -F has_pull_requests=false`.
2. Make a key pair (`ssh-keygen -t ed25519 -N "" -f key`), add its public half as a deploy key that can write
   (`gh repo deploy-key add key.pub --repo FerretMedia/<name> --allow-write`), store the private half as the secret
   (`gh secret set MIRROR_KEY_<NAME> --repo FerretMedia/linker-edit < key`), and delete both files.
3. Add the package and its secret to the `mirror` job's matrix in `.github/workflows/release.yml`.

## One-time npm setup

The first publish needs a token, because npm only lets you set up trusted publishing on a package that exists.

1. On npmjs.com, create a granular access token that can publish packages, and add it as the `NPM_TOKEN` secret of this repository.
2. Run the Release workflow.
3. On npmjs.com → `linker-edit` → Settings → Trusted publishing, add GitHub Actions with owner `FerretMedia`, repository `linker-edit` and workflow `release.yml`.
4. Delete the `NPM_TOKEN` secret and the token. Later releases publish through GitHub's OIDC token, with no stored secret.

## After a Resolve update

Linker-Edit drives Resolve through the MCP server that comes with Resolve Studio, so a Resolve update can change how it behaves. After one:
- run `npm run test:resolve`, then `npm run test:live -- --project "<scratch project>"`;
- check the Resolve status in the app.

A newer Resolve may add tools to its MCP server. Agents don't get a new tool until it's added to `apps/desktop/server/policy.ts`.

## Merging

The CI job `Check` passes only when every other CI job passed: `npm run check` (lint, unused code, typecheck and unit tests) on Linux, the unit tests on Windows, e2e, installing and starting the packed npm package, and building and starting the Linux desktop app and trying its updates. It's the one check to require for `main`, so adding or splitting jobs never needs a change to the merge rules.

The `Updates` workflow tries the desktop app's updates on Windows and macOS. It runs on a pull request only when that changes the updater, the app's packaging or a dependency, and always on `main` and before a release, which waits for it.
