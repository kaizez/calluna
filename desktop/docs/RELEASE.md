# Releasing and auto-update

**Status: configuration-ready, not live.** The feed is
`github.com/kaizez/calluna`, but no release has been published from this setup,
so auto-update has not been exercised.

## Setup

- The feed comes from `callunaRelease` in `package.json` (a standard
  `repository` field would take precedence).
- The repository must stay public. The app ships no token.
- Hand out an installer built with this configuration. Copies built earlier
  (including 0.1.0 builds without the updater) must be upgraded by hand once.

## Each release

1. Bump the version (stable `x.y.z` only):
   `npm version 0.2.0 --no-git-tag-version`
2. `npm ci`, then `npm test` and `npm run check`.
3. `npm run dist:win` (Windows or x86-64 Linux). It never publishes.
4. `npm run release:verify`
5. On GitHub, draft a Release with tag `v0.2.0` (matching the version) and
   upload from `dist/`:
   - `Calluna-Setup-0.2.0.exe`
   - `Calluna-Setup-0.2.0.exe.blockmap`
   - `Calluna-Portable-0.2.0.exe`
   - `latest.yml`
6. Once all four are attached, publish it as the latest release, not a
   pre-release. Installed apps can see it from that moment.

Keep the file names: `latest.yml` refers to the installer by name and hash.

## What the app does

| Build | Updates |
| --- | --- |
| NSIS installer, feed configured | yes |
| Portable exe, ZIP | no, download new versions by hand |
| `npm start` / unpackaged, or no feed | no, never contacts GitHub |

It checks once, 10 seconds after start, and on request (⟳ in the overlay or
**Check for updates** in the tray). Nothing downloads until **Download**, and
nothing installs until **Restart to update**, which is refused while a task is
running. Quitting does not install. Set `CALLUNA_DISABLE_UPDATES=1` to turn
updates off.

## Unsigned builds

Builds are unsigned unless `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD` are set.
SmartScreen warns on install. The updater checks the download against the hash
in `latest.yml`, but with no signature that only proves it matches the release:
**anyone who can edit releases in the repository can run code on every machine
that accepts an update.** Restrict who can publish, require 2FA, and sign the
builds before wider distribution.

## Before calling it live

On a Windows PC: install version A from a configured build, publish version B,
then confirm A offers B, downloads it, and **Restart to update** relaunches as B
with `%APPDATA%\Calluna` intact. Also confirm the portable exe says it does not
update itself.

Downgrades are off, so withdrawing a bad release does not roll back people who
already installed it. Publish a higher version instead.
