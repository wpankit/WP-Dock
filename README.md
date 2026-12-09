# WP Dock

A macOS desktop app for local WordPress development. Every site runs on its own real server
processes, the same kind your sites run on in production:

- **PHP-FPM** 8.0 to 8.5, per site (static builds from [static-php-cli](https://github.com/crazywhalecc/static-php-cli), with mysqli, gd, imagick, intl, zip, sodium, opcache and more compiled in)
- **MySQL** 8.4 LTS or 8.0, per site (Oracle's macOS arm64 builds)
- **nginx**, **Apache** or **Caddy** as the site's web server, behind one shared **Caddy** router
- **Xdebug** 3.5, **WP-CLI**, **Mailpit** (catches all outgoing mail) and **Adminer** (database UI)

It does the same job as Local and WordPress Studio, with its own code. It isn't affiliated with
either. It uses native binaries rather than WebAssembly PHP with SQLite, so real MySQL dumps and
multi-GB imports work, and it can move your sites over from Local in one click. Claude Desktop and
Claude Code can drive it too, through a built-in MCP connector (see [AI tools](#ai-tools-claude)).

> Status: personal/team tool for Apple Silicon Macs. Builds as a signed, notarized DMG once you add a
> Developer ID (see [Building the app](#building-the-app)). No auto-update.

## Requirements

- macOS 14 or later on Apple Silicon (arm64)
- Node.js 20.19+ or 22.12+ to build (`.nvmrc` pins 24: run `nvm use`)
- Xcode Command Line Tools, only to build nginx, Apache and Xdebug from source
- About 500 MB of disk for the bundled binaries, plus about 70 MB per extra PHP version and 160 MB
  per extra MySQL version you pick

No Homebrew packages, no `/etc/hosts` edits and no admin password needed. Trusting the HTTPS
certificate is optional and asks for your password once.

## Setup (from source)

```bash
nvm use
npm install
npm run vendor   # = fetch-binaries + build-webservers + build-xdebug, into ./vendor
npm run dev      # launches the app
```

`npm run vendor` takes about 10 minutes the first time, mostly compiling nginx, Apache and the
Xdebug extensions. The app runs without nginx, Apache or Xdebug: those options are just greyed out
until they're built.

## Using it

### Sites

- **New site**: give it a name and pick the web server, PHP, MySQL and WordPress versions. WP Dock
  downloads WordPress with WP-CLI, creates the database, runs `wp core install`, sets pretty
  permalinks and starts the site. The generated admin password is shown on the site page.
- **Start / Stop**: starts or stops the site's MySQL, PHP-FPM and web server, and adds or removes
  its route in the router. Sites don't auto-start when WP Dock launches.
- **Open site / WP Admin**: WP Admin logs you in with one click (see below).
- **Change address** (Overview → Site → Change…): gives the site a new `<name>.localhost` address
  and rewrites the URLs stored in its database. The folder and database keep their names.
- **Files / Editor**: show the site in Finder, or open it in VS Code, Cursor, VSCodium, Zed or
  Sublime Text, whichever is installed.
- **Site shell**: opens Terminal in the site's WordPress folder with that site's `php`, `wp`,
  `mysql` and `mysqldump` first on `PATH`, already connected to the site's database.
- **Delete**: asks first, then moves the site folder, its MySQL data and its backups to the Trash.
- **Right-click** a site in the sidebar for Start/Stop, Open Site, WP Admin, Show in Finder, Move to
  Folder and Delete.

### Folders

Folders group sites in the sidebar, like groups in Local. They're only labels: nothing on disk
moves, and a site's address, files and database stay the same.

- **New folder**: the folder button next to "Sites" in the sidebar, or right-click a folder.
- **Move a site**: drag it onto a folder, or right-click it → Move to Folder, or pick a folder on the
  site's Overview. Drag it onto the list (or the "Drop here to take it out of its folder" strip) to take
  it out again.
- **Reorder**: drag a folder onto another folder to take its place. Click a folder to collapse or
  expand it. A green dot by a folder's count means some of its sites are running.
- **Rename**: double-click the folder name, or right-click → Rename. Enter saves, Escape cancels.
- **Right-click a folder** to start or stop all its sites at once, or delete it. Deleting a folder
  keeps its sites (they just leave the folder) and asks first if it isn't empty.
- Clones land in the same folder as the site they came from, and **Migrate from Local** puts each
  site in a folder named after its group in Local (sites in Local's default group stay unfiled).

Folders are stored in `folders.json`, and each site's folder in `sites.json`.

### Addresses and ports

Sites live at `http://<name>.localhost`. macOS and every browser resolve `*.localhost` to this Mac
on their own, so nothing is written to `/etc/hosts` and no password is needed.

By default WP Dock's router uses the standard web ports, 80 and 443, so addresses have no port.
Only one app can use those ports at a time, and Local's router uses them too, so **quit Local while
WP Dock runs**. If the ports are taken, the sidebar says which app has them, with **Retry** and
**Change ports…** buttons. WP Dock never stops or reconfigures that app.

**Settings** (bottom of the sidebar) → **Web ports** has three choices:

- **Standard** (80 and 443): `http://<name>.localhost`.
- **Alternate** (8880 and 8443): `http://<name>.localhost:8880`, to run next to Local.
- **Custom**: any two ports from 1024 to 65535, for when another app already has 8880 or 8443.
  WP Dock refuses ports browsers won't open (such as 6000 or 10080), its own internal ports, and the
  range its sites use (19099 to 21099 by default).

Before switching, WP Dock checks the new ports are free and names the app holding one if not.
Switching restarts the router and any running sites. Each site's stored URLs are updated the next
time it starts.

WP Dock's internal ports (the router's admin API on 2099, Mailpit on 11025 and 18025, Adminer just
below the sites' range) never need changing: if another app has one, WP Dock quietly takes the next
free port for that run.

macOS only lets an app open ports below 1024 on all network interfaces, not just on this Mac, so
on 80/443 the router turns away (403) any request that doesn't come from this Mac. On 8880/8443
it listens on 127.0.0.1 and ::1 only. If the macOS firewall is on, it may ask once whether `caddy`
may accept incoming connections. Either answer works, because only this Mac is served.

### Environment (like Local's site settings)

The **Overview** tab has an Environment panel. Change any of these and press Apply:

- **Web server**: nginx, Apache or Caddy. WP Dock writes the config and restarts the site. For
  Apache it also adds WordPress's standard `.htaccess` if the site has none.
- **PHP**: 8.0, 8.1, 8.2, 8.3, 8.4 or 8.5. Only 8.3 ships with the app; any other version is
  downloaded the first time a site needs it (progress shows in the task log) and kept for every
  site after that.
- **MySQL**: 8.4 or 8.0, in either direction. Switching exports the database, starts a fresh server
  of the new version, imports the dump, and swaps the data folders only once the import has worked.
- **HTTPS**: serves the site at `https://<name>.localhost`, rewrites the URLs in the database
  (serialization-safe), and redirects the http address to it. Browsers warn about the certificate
  until you press **Trust certificate…** once (see [HTTPS](#https)).
- **Xdebug**: loads Xdebug 3.5 in step-debugging mode. It connects to your editor on port 9003 on
  every request. In VS Code, install "PHP Debug" and start "Listen for Xdebug"; no path mappings
  are needed. Available for PHP 8.1 to 8.5 (the static PHP 8.0 build can't load extensions).

The **PHP limits** panel sets `upload_max_filesize`, `post_max_size`, `memory_limit` and
`max_execution_time` per site (defaults: 1024M uploads, 512M memory).

### Migrate from Local

**From Local** in the sidebar lists the sites in Local (read from
`~/Library/Application Support/Local/sites.json`). **Migrate** copies one into WP Dock with the same
PHP version, MySQL version and web server where they're available, a fresh `<name>.localhost`
address, and the same admin user for one-click login. Nothing in Local is changed, and Local can keep
running, so you can try a site in WP Dock before you stop using Local.

- **Files** are copied with APFS clones, so even a large site copies almost instantly and takes no
  extra disk space until files change.
- **Database**: if the site is running in Local, WP Dock takes a read-only `mysqldump` through
  Local's MySQL socket. If it's stopped, WP Dock clones Local's MySQL data folder and opens the copy
  with its own MySQL (Local's copy is never opened). Failing both, it imports `app/sql/local.sql`.
- **URLs** are rewritten from `http(s)://<site>.local` to the new address with WP-CLI's
  serialization-safe `search-replace`.
- **Limits**: multisite isn't supported yet.
  Sites on PHP 7.x move to PHP 8.0, with a warning in the list first.

### Import, export, backups and clones

- **Import**: a `.zip` of the site files (the whole WordPress folder, or just `wp-content`), with
  the database either inside the zip (any `.sql` or `.sql.gz`, as in WP Dock's own exports) or as a
  separate file. WP Dock finds the WordPress root, points `wp-config.php` at the local database
  (creating one if the zip has none, and downloading core if only `wp-content` was zipped), streams
  the dump into MySQL, and rewrites the old URL to the local one.
- **Export** (Overview → Export): a zip with `public/` (the WordPress files), `database.sql` and
  `wpdock-site.json`. It imports straight back into WP Dock, or onto any host by hand.
- **Backups** tab: **Back up now** saves the files (an APFS clone) and a gzipped dump under
  `~/Library/Application Support/WP Dock/backups/<site>/`. **Restore…** asks first, then puts the
  files and database back exactly as they were.
- **Clone** (Overview → Clone): a copy of the site under a new name, with its own database server
  and URL.

### Logs

The **Logs** tab shows the last 256 KB of the PHP error log, WordPress's `debug.log`, the web
server's error log, PHP-FPM's log and MySQL's error log, refreshing every few seconds. The
**WP_DEBUG** switch turns `WP_DEBUG` on with `WP_DEBUG_LOG` and without `WP_DEBUG_DISPLAY`, so
notices land in `debug.log` instead of on the page.

### One-click login

WP Dock writes a random, single-use token to `<site>/conf/.login-token` (outside the web root, valid
for 60 seconds) and opens `/?wpdock_login=<token>`. A small must-use plugin,
`wp-content/mu-plugins/wpdock-login.php`, checks the token, deletes it, and logs you in as the
site's admin. Exports leave it out. It does nothing without a token file anyway.

### Mail and database

Every email PHP sends goes to Mailpit ("Open mail inbox" in the sidebar). The **Database** tab has
the connection details (user `root`, password `root`, 127.0.0.1 and the site's own port) and opens
Adminer already signed in.

## AI tools (Claude)

WP Dock has a built-in [MCP](https://modelcontextprotocol.io) connector, so Claude Desktop, Claude
Code or any other MCP app can work on your local sites: "start client-one and list its plugins",
"why is the checkout page white-screening?", "make a new site called demo in the Clients folder on
PHP 8.4". No API key is involved; the AI app talks to WP Dock on this Mac only.

### Connect it

Open **Settings** (bottom of the sidebar) → **AI tools**:

- **Claude Desktop**: press **Connect**. WP Dock adds a `wp-dock` entry to
  `~/Library/Application Support/Claude/claude_desktop_config.json`, keeping everything else in the
  file, and saves the previous file next to it as `claude_desktop_config.json.wpdock-backup`. It never
  overwrites a file it can't read. Restart Claude Desktop afterwards. If you move WP Dock to another
  folder, the button changes to **Update**.
- **Claude Code**: copy the `claude mcp add wp-dock …` command shown there and run it once in
  Terminal.

The connector is WP Dock's own app binary running `mcp.js` in Node mode
(`ELECTRON_RUN_AS_NODE=1`), so nothing else needs installing. If WP Dock isn't open when Claude calls
a tool, it opens in the background and the call carries on.

### What Claude can do

| Tool | What it does |
| --- | --- |
| `list_sites` | Every site with its URL, status, folder, versions and WordPress folder, plus the PHP, MySQL and web server versions on offer |
| `get_site` | One site in detail: admin user, database credentials and port, PHP limits, WP_DEBUG, log paths, backups |
| `start_site`, `stop_site` | Start or stop a site |
| `run_wp_cli` | Any WP-CLI command on a site (2 minutes by default, up to 15) |
| `read_log` | The last lines of the PHP, `debug.log`, web server, PHP-FPM or MySQL log |
| `query_database` | Read-only SQL (up to 500 rows) |
| `create_site` | A new site, optionally in a folder (made if it doesn't exist) |
| `change_environment` | Switch PHP, MySQL or web server, or turn HTTPS or Xdebug on or off |
| `set_wp_debug` | Turn WP_DEBUG logging on or off |
| `create_backup` | Back up a site's files and database |

Claude can also read and edit a site's files directly with its own tools, using the WordPress folder
`list_sites` gives it. Sites are named by their name, address or id.

### Safety

- **Only this Mac, only you.** WP Dock listens on a Unix socket,
  `~/Library/Application Support/WP Dock/run/control.sock`, readable by your user only. There's no
  network port.
- **No deleting sites.** There's no tool for it, and `run_wp_cli` won't take `--path`, `--ssh` or
  `--http`, so it can't reach other folders or remote sites. WP-CLI can still change a site's
  content, so take a backup (or ask Claude to) before big changes.
- **Read-only SQL.** `query_database` accepts one `SELECT`, `SHOW`, `DESCRIBE`, `EXPLAIN` or `WITH`
  statement, and runs it inside a read-only MySQL transaction that is rolled back, so even a query
  that slips past the check can't write.
- **Logged.** Every request is written to `~/Library/Application Support/WP Dock/logs/mcp.log`
  with the app that sent it, the arguments and the result. **Show the activity log** opens it.
- **Off switch.** Turning off **Allow AI tools** closes the socket at once; Claude then gets "AI tools
  are turned off in WP Dock" instead of a result.

## HTTPS

Caddy serves HTTPS with its own local certificate authority, named "WP Dock Local CA". Until macOS
trusts it, browsers show a certificate warning on `https://` sites. **Trust certificate…** (on any
HTTPS site's Overview) adds that CA to your login keychain as trusted for SSL, after a confirmation
and your macOS password. Only this Mac is affected, and only WP Dock holds the CA's private key.

To undo it: open Keychain Access → login → Certificates, and delete "WP Dock Local CA - … ECC Root",
or run:

```bash
security delete-certificate -c "WP Dock Local CA" ~/Library/Keychains/login.keychain-db
```

## How it works

```
Electron main process (src/main)
 ├─ Caddy router ── :80 (http) / :443 (https), or 127.0.0.1:8880 / :8443 ── routes by Host: <site>.localhost
 │    requests from other machines get a 403
 │    admin API on 127.0.0.1:2099; routes are added and removed live as sites start and stop
 │    ├─ Caddy sites:  php_fastcgi straight to the site's PHP-FPM
 │    └─ nginx/Apache: reverse_proxy to the site's own web server
 ├─ per running site, each on its own 127.0.0.1 ports from 19100 up:
 │    MySQL (own data folder) · PHP-FPM (own php.ini) · nginx or httpd (own config)
 ├─ PHP-FPM pool for Adminer on 127.0.0.1:19099
 └─ Mailpit: SMTP 127.0.0.1:11025, inbox http://127.0.0.1:18025
```

- **Addresses**: see [Addresses and ports](#addresses-and-ports). When the ports or a site's address
  change, WP Dock compares WordPress's stored `home` URL with the address it expects each time the
  site starts, and rewrites it (serialization-safe) if it's an out-of-date `*.localhost` address.
  A URL you set to anything else is left alone.
- **Behind the router**, PHP still sees the real scheme and client address: nginx and Apache trust
  the router's `X-Forwarded-*` headers from 127.0.0.1 only, and a `php.ini` `auto_prepend_file`
  sets `$_SERVER['HTTPS']` for HTTPS requests, so `is_ssl()` and redirects behave.
- **Process safety**: every server binds to 127.0.0.1 only and runs in its own process group, so
  stopping a site also stops the workers nginx, httpd and PHP-FPM fork. Pid files in `run/` let WP
  Dock clean up after a crash; it only kills process groups whose command line points into its own
  folders, so Local, Homebrew services and anything else are never touched. Quitting the app stops
  every server cleanly.

### Apache notes

PHP runs as PHP-FPM, not as `mod_php`, so `php_value` and `php_flag` lines in `.htaccess` cause a
500 error on Apache sites (as on most production hosts that use FPM). Use the PHP limits panel or a
`.user.ini` file in the site's `public/` folder instead. `mod_rewrite`, `mod_headers`,
`mod_expires`, `mod_deflate` and access rules (`Require`, `Order`/`Allow`/`Deny`) all work.

### Where things live

| What | Where |
| --- | --- |
| Sites | `~/WP Dock Sites/<site>/` (`public/` is the WordPress root, plus `conf/` and `logs/`) |
| App data (sites.json, settings.json) | `~/Library/Application Support/WP Dock/` |
| MySQL data | `~/Library/Application Support/WP Dock/mysql/<site>/` |
| Backups | `~/Library/Application Support/WP Dock/backups/<site>/` |
| Downloaded PHP and MySQL versions | `~/Library/Application Support/WP Dock/services/` |
| Folders | `~/Library/Application Support/WP Dock/folders.json` |
| Router, Mailpit and AI-tool logs | `~/Library/Application Support/WP Dock/logs/` |
| Site logs (PHP, FPM, web server, MySQL) | `~/WP Dock Sites/<site>/logs/` |

`settings.json` holds the sites folder, the ports (`http`, `https`, `caddyAdmin`, `mailpitSmtp`,
`mailpitUi`, `siteBase`) and `aiAccess`. Use Settings in the app for the web ports and AI tools.
The internal ports are only starting points (see [Addresses and ports](#addresses-and-ports));
edit them, or `siteBase`, in the file with the app closed if you ever need to.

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

The app's on-demand downloads check an optional top-level `sha256` map in `binaries.json`
(file name → hash) when you fill it in.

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

## Building the app

```bash
npm run dist            # signed DMG (+ notarized when the Apple variables below are set)
npm run dist:unsigned   # ad-hoc signed, for trying the packaged app on this Mac only
```

Both write `dist/WP-Dock-<version>-arm64.dmg` (Apple Silicon, macOS 14+), with everything in
`vendor/` inside the app. Run `npm run vendor` first.

To give the DMG to friends without Gatekeeper warnings, sign it with a **Developer ID Application**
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

`out/main/mcp.js` (the MCP connector) and the shared `out/main/chunks/` are unpacked from the
asar archive (`asarUnpack` in `electron-builder.yml`), because Claude runs that script with the
app's binary in Node mode, which can't read inside `app.asar`.

electron-builder signs every executable and library in the app, the bundled servers included, with
the hardened runtime and the entitlements in `build/` (JIT for V8 and PHP's PCRE/OPcache JIT, and
library validation off so `php` can load `xdebug.so`). It then submits the app to Apple's notary
service and staples the ticket. Packaging settings live in `electron-builder.yml`; the app icon is
rendered from `build/icon.svg` by `npm run icon`.

A DMG built with `dist:unsigned` is for testing on the Mac that built it. It runs with the same
hardened runtime and entitlements as a release build, so it catches signing problems before you
have a certificate. On other Macs, Gatekeeper blocks it unless the user allows it under System
Settings → Privacy & Security.

## Project layout

```
scripts/              fetch-binaries.mjs + binaries.json, build-webservers.sh, build-xdebug.sh, make-icon.mjs
build/                entitlements, icon.svg (packaging inputs)
resources/            THIRD_PARTY_NOTICES.md (shipped in the app)
src/main/             Electron main process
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

Scripts: `npm run dev`, `npm run build`, `npm run typecheck`, `npm run format`, plus the
binary and packaging scripts above.

## Not done yet

- Auto-update
- Multisite (subdomain and subdirectory) and migrating multisite sites from Local
- Intel (x86_64) Macs
- All-in-One WP Migration `.wpress` imports
- Xdebug for PHP 8.0 (needs a non-stripped static PHP 8.0 build)

## Licenses

WP Dock's own code is unlicensed (private). The packaged app includes PHP (PHP License), MySQL
Community Server (GPLv2 with the Universal FOSS Exception), Caddy (Apache 2.0), Mailpit (MIT),
nginx (BSD-2-Clause), Apache httpd (Apache 2.0), Xdebug (Xdebug License), WP-CLI (MIT) and Adminer
(Apache 2.0 / GPLv2), all unmodified. `resources/THIRD_PARTY_NOTICES.md` lists them with their
source code locations and ships inside the app (Help → Third-Party Licenses). When you share the
DMG, that file is how you meet the licenses' notice and source-offer requirements.
