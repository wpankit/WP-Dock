# Developing WP Dock

This guide covers working on WP Dock itself: setting up the project, the bundled binaries, the
code layout, and building, signing and releasing the app. For using the app, see the
[README](../README.md). For how to propose changes, see [CONTRIBUTING.md](../CONTRIBUTING.md).

- [Setup](#setup)
- [Running a second copy](#running-a-second-copy)
- [Scripts](#scripts)
- [Project layout](#project-layout)
- [The bundled binaries](#the-bundled-binaries)
- [Building the app](#building-the-app)
- [Signing and notarizing](#signing-and-notarizing)
- [Releasing](#releasing)

## Setup

Requirements:

- An Apple silicon Mac on macOS 14 or later
- Node.js 20.19+ or 22.12+ (`.nvmrc` pins 24, so `nvm use` picks it)
- Xcode Command Line Tools (`xcode-select --install`), to compile nginx, Apache and Xdebug
- About 500 MB of disk for the bundled binaries, plus about 70 MB per extra PHP version and 160 MB
  per extra MySQL version you try

```bash
git clone https://github.com/wpankit/WP-Dock.git
cd WP-Dock
nvm use
npm install
npm run vendor   # = fetch-binaries + build-webservers + build-xdebug, into ./vendor
npm run dev      # launches the app with hot reload for the UI
```

`npm run vendor` takes about 10 minutes the first time, mostly compiling nginx, Apache and the
Xdebug extensions. The app runs without nginx, Apache or Xdebug: those options are just greyed out
until they're built.

## Running a second copy

If you also use an installed WP Dock, run your development copy with its own data folder, so it has
its own sites, settings and ports and leaves the installed one alone:

```bash
WPDOCK_DATA_DIR=/tmp/wpdock-dev/data npm run dev
```

Before the first start, give that copy its own ports by creating `/tmp/wpdock-dev/data/settings.json`:

```json
{
  "sitesRoot": "/tmp/wpdock-dev/sites",
  "ports": { "http": 8890, "https": 8453, "caddyAdmin": 2199, "mailpitSmtp": 11125, "mailpitUi": 18125, "siteBase": 19400 },
  "aiAccess": true
}
```

The internal ports also move to free ones on their own when taken, but separate values keep the
two copies easy to tell apart.

Environment variables (development copies only):

| Variable | Effect |
| --- | --- |
| `WPDOCK_DATA_DIR` | Use this folder instead of `~/Library/Application Support/WP Dock` |
| `WPDOCK_CLAUDE_DESKTOP_CONFIG` | Write the Claude Desktop connector entry to this file instead of Claude Desktop's real config, for testing **Connect** |

Quitting the app (or sending it `SIGINT` or `SIGTERM`) stops every server it started.

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | Build and start the app in development mode |
| `npm run build` | Build the main, preload and renderer bundles into `out/` |
| `npm run start` | Start the built app from `out/` |
| `npm run typecheck` | Type-check everything with `tsc` |
| `npm run format` | Format the code with Prettier |
| `npm run format:check` | Check formatting without changing files (CI runs this) |
| `npm run vendor` | Fetch and build all bundled binaries into `vendor/` |
| `npm run fetch-binaries` | Download PHP, MySQL, Caddy, Mailpit, WP-CLI and Adminer |
| `npm run build-webservers` | Compile nginx and Apache httpd |
| `npm run build-xdebug` | Compile Xdebug for each bundled PHP version |
| `npm run build-php74` | Compile PHP 7.4 (cli, fpm, opcache) and Xdebug 3.1 into a release tarball |
| `npm run build-mysql57` | Compile MySQL 5.7 into a release tarball |
| `npm run icon` | Render `build/icon.icns` from `build/icon.svg` |
| `npm run dist` | Build a signed DMG (notarized when the Apple variables are set) |
| `npm run dist:unsigned` | Build an ad-hoc signed DMG for testing |

## Project layout

```
scripts/              fetch-binaries.mjs + binaries.json, build-webservers.sh, build-xdebug.sh,
                      build-php74.sh, build-mysql57.sh, make-icon.mjs
build/                entitlements, icon.svg (packaging inputs)
resources/            THIRD_PARTY_NOTICES.md (shipped in the app)
docs/                 this guide and the README screenshots
src/main/             Electron main process
  index.ts            app start-up, menus, IPC handlers
  sites.ts            SiteManager: create / import / start / stop / change / delete, state for the UI
  catalog.ts          PHP and MySQL versions: bundled, installed, downloaded on demand
  local-migration.ts  migrate sites from Local
  site-ops.ts         export, backups, restore, clone
  importer.ts         zip + SQL import, wp-config and URL rewriting
  https.ts            check and trust the local CA
  tasks.ts            progress logs shown in the UI
  services/           mysql.ts, php.ts (php.ini, FPM, WP-CLI), webserver.ts (nginx, Apache),
                      caddy.ts (router admin API), mailpit.ts
  site-shell.ts       per-site Terminal with the right PHP and WP-CLI
  wp-assets.ts        the one-click-login mu-plugin
  control.ts          the AI tools: Unix-socket server the MCP connector talks to, Claude setup
src/mcp/server.ts     the MCP connector (stdio JSON-RPC), built to out/main/mcp.js
src/preload/          the typed `window.wpdock` bridge (contextIsolation + sandbox)
src/renderer/         React UI
src/shared/types.ts   types shared by all three
src/shared/ports.ts   web-port presets and checks, shared by the UI and the main process
```

The renderer never touches the file system or processes directly. Everything goes through the
typed `window.wpdock` API in `src/preload/index.ts`, which maps to `ipcMain` handlers in
`src/main/index.ts`. The shared `AppState` in `src/shared/types.ts` is pushed to the UI whenever it
changes.

## The bundled binaries

Binaries are never committed: `vendor/` is gitignored and filled by three scripts.

`npm run fetch-binaries` reads pinned versions from `scripts/binaries.json` and downloads:

| Component | Source | Verified |
| --- | --- | --- |
| PHP (cli + fpm) | `dl.static-php.dev` "bulk" macOS aarch64 builds | no published checksum |
| MySQL | `cdn.mysql.com` macOS arm64 tarball (falls back to the archive URL once a release ages out) | no published checksum (Oracle lists MD5s on its download page only) |
| Caddy | GitHub release `caddy_<v>_mac_arm64.tar.gz` | SHA-512 from the release's checksums file |
| Mailpit | GitHub release `mailpit-darwin-arm64.tar.gz` | no published checksum |
| WP-CLI | GitHub release phar | SHA-512 from the release |
| Adminer | GitHub release `adminer-<v>-mysql-en.php` | no published checksum |

The app's on-demand downloads (and `fetch-binaries`) check the top-level `sha256` map in
`binaries.json` when it has an entry for the download: keys are `php-<version>-<cli|fpm>`,
`php-<version>` for WP Dock's own PHP builds, and `mysql-<version>`.

Only the versions in `bundled` (PHP 8.3, MySQL 8.4) go into `vendor/`; the others listed in
`versions` are what the app offers to download on demand, from the same URLs. Each download is
unpacked into a temp folder and swapped into place only once complete.

```bash
npm run fetch-binaries -- --force        # re-download everything
npm run fetch-binaries -- php caddy      # only some components
```

`npm run build-webservers` (`scripts/build-webservers.sh`) compiles nginx 1.30 and Apache httpd
2.4.71 from checksum-verified source tarballs into self-contained arm64 binaries that link only
macOS system libraries. `npm run build-xdebug` (`scripts/build-xdebug.sh`) builds Xdebug 3.5.3 for
each PHP version against PHP's own headers and load-tests every build under the CLI and FPM before
installing it. Both skip anything already up to date; pass `--force` to rebuild or `--clean` to
remove their scratch folders.

When you change a bundled component or its version, update
[`resources/THIRD_PARTY_NOTICES.md`](../resources/THIRD_PARTY_NOTICES.md) to match.

### PHP 7.4 and MySQL 5.7

Nobody publishes these for Apple silicon (static-php-cli starts at PHP 8.1 for macOS, and Oracle
never shipped an arm64 MySQL 5.7), so WP Dock builds them itself and serves them from its own
GitHub releases. They are on-demand versions only, never in `vendor/`.

- `npm run build-php74` (`scripts/build-php74.sh`) builds PHP 7.4.33 with the same extensions as
  the 8.x builds except imagick, plus `opcache.so` and Xdebug 3.1.6 (`xdebug.so`). OpenSSL, ICU,
  libpng, libjpeg-turbo, libwebp, FreeType, libzip, libsodium and Oniguruma are built from
  checksum-verified source and linked statically; libxml2, libxslt, curl, SQLite, zlib, bzip2,
  iconv and libedit come from macOS. Needs Xcode's command line tools and `autoconf` (for
  Xdebug's `phpize`; `brew install autoconf`). About 6 minutes on an M-series Mac.
- `npm run build-mysql57` (`scripts/build-mysql57.sh`) builds MySQL 5.7.44 from Oracle's
  `mysql-boost` source with a static OpenSSL 3.5. About 3 minutes.

Both run in a scratch folder (`WPDOCK_BUILD_DIR`, default `$TMPDIR/wp-dock-php74-build` and `$TMPDIR/wp-dock-mysql57-build`), check every
binary links only macOS system libraries, load-test the result (PHP: every extension, OPcache and
Xdebug under the CLI and a FastCGI request to FPM; MySQL: initialize, start with the app's
options, utf8mb4, TLS, dump, shutdown), and write `<name>.tar.gz` and `<name>.tar.gz.sha256` to
`dist/binaries/` (or `--out DIR`). `--install DATA_DIR` also unpacks the result into a data
folder's `services/`, for trying it without a release. `--force` rebuilds, `--clean` starts over.

To publish a build (this is public, so only when you mean to):

1. Create the release the URL in `binaries.json` points at, with the tarball attached:

   ```bash
   gh release create binaries-php-7.4.33 dist/binaries/php-7.4.33-macos14-arm64.tar.gz \
     --title "PHP 7.4.33 for WP Dock" --notes "Built by scripts/build-php74.sh"
   gh release create binaries-mysql-5.7.44 dist/binaries/mysql-5.7.44-macos14-arm64.tar.gz \
     /path/to/mysql-boost-5.7.44.tar.gz --title "MySQL 5.7.44 for WP Dock" \
     --notes "Built by scripts/build-mysql57.sh from the attached source"
   ```

   Attach Oracle's source archive (it's in the build folder's `downloads/`) to the MySQL release,
   so the GPL's corresponding source sits next to the binaries.

2. Put each tarball's SHA-256 (from its `.sha256` file) in the `sha256` map in `binaries.json`.

## Building the app

```bash
npm run dist            # signed DMG (+ notarized when the Apple variables below are set)
npm run dist:unsigned   # ad-hoc signed, no Developer ID needed
```

Both write `dist/WP-Dock-<version>-arm64.dmg` (Apple silicon, macOS 14+), with everything in
`vendor/` inside the app. Run `npm run vendor` first.

`out/main/mcp.js` (the MCP connector) and the shared `out/main/chunks/` are unpacked from the asar
archive (`asarUnpack` in `electron-builder.yml`), because Claude runs that script with the app's
binary in Node mode, which can't read inside `app.asar`.

electron-builder signs every executable and library in the app, the bundled servers included, with
the hardened runtime and the entitlements in `build/` (JIT for V8 and PHP's PCRE/OPcache JIT, and
library validation off so `php` can load `xdebug.so`). Packaging settings live in
`electron-builder.yml`; the app icon is rendered from `build/icon.svg` by `npm run icon`.

A DMG built with `dist:unsigned` runs with the same hardened runtime and entitlements as a signed
build, so it catches signing problems before you have a certificate. On other Macs, Gatekeeper
blocks it until the user clicks **Open Anyway** under System Settings → Privacy & Security.

## Signing and notarizing

To ship a DMG that opens without Gatekeeper warnings, sign it with a **Developer ID Application**
certificate and notarize it:

1. Join the Apple Developer Program, create a "Developer ID Application" certificate, and install it
   in your login keychain (Xcode → Settings → Accounts → Manage Certificates does this).
2. Create an app-specific password at appleid.apple.com.
3. Build:

   ```bash
   export CSC_NAME="Developer ID Application: Your Name (TEAMID)"
   export APPLE_ID="you@example.com"
   export APPLE_APP_SPECIFIC_PASSWORD="xxxx-xxxx-xxxx-xxxx"
   export APPLE_TEAM_ID="TEAMID"
   npm run dist
   ```

   Instead of the Apple ID variables you can use an App Store Connect API key (`APPLE_API_KEY`,
   `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`) or a `notarytool` keychain profile
   (`APPLE_KEYCHAIN_PROFILE`). On a build machine, `CSC_LINK` (a `.p12`) and `CSC_KEY_PASSWORD`
   replace `CSC_NAME`.

electron-builder then submits the app to Apple's notary service and staples the ticket. Never commit
certificates, passwords or API keys.

## Releasing

1. Update the version in `package.json` (and `package-lock.json`, via `npm version <x.y.z> --no-git-tag-version`).
2. Move the **Unreleased** notes in [`CHANGELOG.md`](../CHANGELOG.md) under the new version and date.
3. Run `npm run vendor`, then `npm run dist` (or `npm run dist:unsigned`), and try the DMG on a
   clean user account or another Mac.
4. Commit, tag and push:

   ```bash
   git commit -am "Release x.y.z"
   git tag -a vx.y.z -m "WP Dock x.y.z"
   git push origin main vx.y.z
   ```

5. Create the GitHub release with the DMG attached twice, using the changelog entry as the notes:

   ```bash
   cp dist/WP-Dock-x.y.z-arm64.dmg dist/WP-Dock-arm64.dmg
   gh release create vx.y.z dist/WP-Dock-x.y.z-arm64.dmg dist/WP-Dock-arm64.dmg \
     --title "WP Dock x.y.z" --notes-file notes.md
   ```

   `WP-Dock-arm64.dmg` is the same file under a name that never changes, so
   `https://github.com/wpankit/WP-Dock/releases/latest/download/WP-Dock-arm64.dmg` always downloads
   the newest release. The README and the download buttons on websites link to it, so don't leave it
   out.

Keep the install steps (including **Open Anyway** for releases that aren't notarized) at the top of
the release notes, because that's what people read before they download.

### Windows

The Windows installer can only be built on Windows (`npm run fetch-binaries` fetches the Windows
builds only there), so CI builds it: the `windows` job in `.github/workflows/ci.yml` runs the smoke
test and then `npm run dist:win`, on every pull request, on `main` and on every `v*` tag. For a
release, use the installer CI built from the tag, so it matches the tagged commit exactly. (The `dist` scripts pass
`--publish never`: electron-builder would otherwise try to publish to GitHub by itself when it runs
in CI on a push, and fail without a token. Releases are always uploaded with `gh`.)

```bash
git push origin vx.y.z                      # after tagging, as above
gh run list --branch vx.y.z --workflow CI   # wait for this run to pass
gh run download <run-id> -n WP-Dock-Windows-x64 -D dist/windows
gh release upload vx.y.z dist/windows/WP-Dock-Setup-x.y.z-x64.exe
```

A Windows-only beta (`x.y.z-beta.n`) is published with `gh release create … --prerelease`. GitHub's
"latest release" skips pre-releases, so Macs on the last release aren't offered it, and the update
check orders versions the way semver does (`0.4.0-beta.1` < `0.4.0`), so beta users are told when the
release comes out. The installer isn't code-signed yet, so the notes need the SmartScreen steps
(**More info → Run anyway**) at the top. GitHub has no link that always points at the newest
pre-release, so point the README's Windows links (the one under the title and the one in **Windows
(beta)**) at the new release.
