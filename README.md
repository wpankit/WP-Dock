# WP Dock

A macOS desktop app for local WordPress development. Every site runs on real server software, the
same kind your client sites run on in production:

- **PHP-FPM** 8.3 (a static build from [static-php-cli](https://github.com/crazywhalecc/static-php-cli), with mysqli, gd, imagick, intl, zip, sodium, opcache and more compiled in)
- **MySQL** 8.4 LTS (Oracle's macOS arm64 build): one server, one database per site
- **Caddy** 2 as the single web server and router, reconfigured live through its admin API
- **WP-CLI**, **Mailpit** (catches all outgoing mail) and **Adminer** (database UI)

It does the same job as Local and WordPress Studio, with its own code. It isn't affiliated with
either. It uses native binaries rather than WebAssembly PHP with SQLite, so real MySQL dumps and
multi-GB imports work.

> Status: personal/team tool, Apple Silicon only, run from source (`npm run dev`). No signed builds or auto-updates yet.

## Requirements

- macOS on Apple Silicon (arm64)
- Node.js 20.19+ or 22.12+ (`.nvmrc` pins 24: run `nvm use`)
- About 700 MB of disk for the server binaries

No Homebrew packages, no `/etc/hosts` edits and no admin password needed.

## Setup

```bash
nvm use
npm install
npm run fetch-binaries   # downloads PHP, MySQL, Caddy, Mailpit, WP-CLI, Adminer into ./vendor
npm run dev              # launches the app
```

On first launch WP Dock initialises its MySQL data folder. This takes a few seconds, and then
the three service lights in the sidebar turn green.

## How the binaries are fetched

`scripts/fetch-binaries.mjs` reads pinned versions from `scripts/binaries.json`, downloads each
component, and unpacks it into `./vendor` (gitignored; binaries are never committed):

| Component | Source                                               | Verified                                                          |
| --------- | ---------------------------------------------------- | ----------------------------------------------------------------- |
| PHP (cli + fpm) | `dl.static-php.dev` "bulk" macOS aarch64 builds | no published checksum                                             |
| MySQL     | `cdn.mysql.com` macOS 15 arm64 tarball (falls back to the archive URL once a release ages out) | no published checksum (Oracle lists MD5s on its download page only) |
| Caddy     | GitHub release `caddy_<v>_mac_arm64.tar.gz`          | SHA-512 from the release's checksums file                         |
| Mailpit   | GitHub release `mailpit-darwin-arm64.tar.gz`         | no published checksum                                             |
| WP-CLI    | GitHub release phar                                  | SHA-512 from the release                                          |
| Adminer   | GitHub release `adminer-<v>-mysql-en.php`            | no published checksum                                             |

Each component is unpacked into a temp folder and swapped into place only once it's complete, so a
failed download never leaves a half-installed binary. `vendor/manifest.json` records what's
installed, and re-running the script skips anything already up to date.

```bash
npm run fetch-binaries -- --force        # re-download everything
npm run fetch-binaries -- php caddy      # only some components
```

To upgrade, change the version in `scripts/binaries.json` and run the script again. To add another
PHP version, add it to `php.versions`: it installs into `vendor/php/<major.minor>/` and shows up in
the PHP picker automatically.

## Using it

- **New site**: give it a name and pick the PHP and WordPress versions. WP Dock downloads
  WordPress with WP-CLI, creates a database, runs `wp core install`, sets pretty permalinks and
  starts the site. The generated admin password is shown on the site page.
- **Start / Stop**: starts or stops the site's own PHP-FPM pool and adds or removes its route in Caddy.
- **Open site / WP Admin**: WP Admin logs you in with one click (see below).
- **Folder / Editor**: reveal in Finder, or open in VS Code, Cursor, VSCodium, Zed or Sublime Text,
  whichever is installed.
- **Site shell**: opens Terminal in the site's WordPress folder with that site's `php`, `wp`,
  `mysql` and `mysqldump` first on `PATH`. Your own `~/.zshrc` still loads. Homebrew's or Local's
  PHP can't shadow the site's PHP.
- **Database**: Adminer, signed in to the site's database.
- **PHP limits**: `upload_max_filesize`, `post_max_size`, `memory_limit` and `max_execution_time`
  per site. Saving rewrites the site's `php.ini` and restarts its PHP-FPM pool. Defaults are 1024M
  uploads and 512M memory.
- **Import**: a `.zip` of the site files (the whole WordPress folder, or just `wp-content`) plus a
  `.sql` or `.sql.gz` dump. WP Dock unpacks the zip, finds the WordPress root, and points
  `wp-config.php` at the local database (it creates one if the zip has none, and downloads core if
  only `wp-content` was zipped). It then streams the dump into MySQL, so dump size isn't limited by
  memory, and runs WP-CLI's serialization-safe `search-replace` from the old URL to the local one.
- **Mail**: every email PHP sends goes to Mailpit ("Open mail inbox" in the sidebar).
- **Delete**: asks first, then moves the site folder to the Trash and drops its database.

### One-click login

WP Dock writes a random, single-use token to `<site>/conf/.login-token` (outside the web root, valid
for 60 seconds) and opens `/?wpdock_login=<token>`. A small must-use plugin,
`wp-content/mu-plugins/wpdock-login.php`, checks the token, deletes it, and logs you in as the
site's admin. Delete that file if you deploy the site elsewhere. It does nothing without a token
file anyway.

## How it works

```
Electron main process (src/main)
 ├─ Caddy ── 127.0.0.1:8880 (http) / :8443 (https) ── routes by Host: <site>.localhost
 │     admin API on 127.0.0.1:2099: a route per running site, added and removed live
 ├─ PHP-FPM, one pool per running site on 127.0.0.1:19100+ (its own php.ini and logs)
 ├─ MySQL 8.4 on 127.0.0.1:13306 (root / root, loopback only)
 └─ Mailpit: SMTP 127.0.0.1:11025, inbox http://127.0.0.1:18025
```

- **Domains**: sites live at `http://<name>.localhost:8880`. macOS and every browser resolve
  `*.localhost` to 127.0.0.1 on their own, so nothing is written to `/etc/hosts`. Port 8880 is used
  because Local's router already owns ports 80 and 443. Ports live in `settings.json` (see below)
  but are baked into each site's URL, so pick them before creating sites.
- **HTTPS**: Caddy also serves every site on `https://<name>.localhost:8443` with its own local CA
  (`tls internal`). The CA is **not** added to the system keychain (that needs your password), so
  browsers show a warning there. Sites use the http URL by default.
- **Process safety**: every server binds to 127.0.0.1 only. Pid files in `run/` let WP Dock clean up
  its own orphaned processes after a crash. It only kills processes whose command line points into
  its own folders, so Local, Homebrew services and anything else are never touched. Quitting the app
  stops every server cleanly.

### Where things live

| What                                 | Where                                                |
| ------------------------------------ | ---------------------------------------------------- |
| Sites                                | `~/WP Dock Sites/<site>/` (`public/` is the WordPress root, plus `conf/` and `logs/`) |
| App data (sites.json, settings.json) | `~/Library/Application Support/WP Dock/`             |
| MySQL data                           | `~/Library/Application Support/WP Dock/mysql/data`  |
| Server logs                          | `~/Library/Application Support/WP Dock/logs/`        |
| Site PHP / PHP-FPM logs              | `~/WP Dock Sites/<site>/logs/`                       |

`settings.json` holds the sites folder and ports (`http`, `https`, `caddyAdmin`, `mysql`,
`mailpitSmtp`, `mailpitUi`, `fpmBase`). Edit it while the app is closed.

## Project layout

```
scripts/            fetch-binaries.mjs + pinned binaries.json
src/main/           Electron main process
  sites.ts          SiteManager: create / import / start / stop / delete, state for the UI
  importer.ts       zip + SQL import
  services/         mysql.ts, caddy.ts (admin API), php.ts (php.ini, FPM pools, WP-CLI), mailpit.ts
  site-shell.ts     per-site Terminal with the right PHP and WP-CLI
  wp-assets.ts      the one-click-login mu-plugin
src/preload/        the typed `window.wpdock` bridge (contextIsolation + sandbox)
src/renderer/       React UI
src/shared/types.ts types shared by all three
```

Scripts: `npm run dev`, `npm run build`, `npm run typecheck`, `npm run format`.

## Not done yet

- Packaged `.app` (electron-builder), code signing and notarization, auto-update
- Intel (x86_64) binaries; more PHP versions (the code supports them, `binaries.json` pins 8.3 only)
- Trusting the local HTTPS CA from the UI (needs an admin password prompt)
- Export / backup, cloning sites, Xdebug, per-site logs viewer
- All-in-One WP Migration `.wpress` imports

## Licenses of the bundled tools

The binaries are downloaded on your machine, not redistributed in this repo: PHP (PHP License),
MySQL Community Server (GPLv2), Caddy (Apache 2.0), Mailpit (MIT), WP-CLI (MIT), Adminer
(Apache 2.0 / GPLv2). Shipping a packaged app that includes them means following those licenses.
