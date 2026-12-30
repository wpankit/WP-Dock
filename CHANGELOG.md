# Changelog

All notable changes to WP Dock are listed here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and WP Dock uses
[semantic versioning](https://semver.org/).

## [Unreleased]

## [0.5.0] - 2026-12-30

The Tools release, for Mac and the Windows beta. Macs come straight from 0.3.2, so the changes in
0.4.0-beta.1 below (the update check that understands betas, the bug form's operating system field)
reach them too.

### Added

- **Tools.** A new Tools area in the sidebar, with search by the job, categories, Recent and Pin. Each
  site page gets a Tools tab for the tools that work on that site. Planned tools are shown as Soon.
- **Command palette.** ⌘K (Ctrl+K on Windows) opens one search box for tools, sites and actions:
  start or stop the site on screen, open it or WP Admin, open its shell or folder, create or import a
  site, and more.
- **JSON tool.** Format, validate and minify JSON, with the line and column of any mistake, and convert
  JSON to CSV and CSV to JSON. Works on pasted text or a file, and nothing leaves your computer.
- **Search & replace.** Swap a domain or any text across a site's database, with a preview of every
  table and column that would change before anything is written. Serialized data stays valid, the
  JSON-escaped form used by blocks can be included, and a checkpoint is saved first so it can be undone.
- **Serialized data.** Find an option or meta value, edit it as JSON and save it back. Convert pasted
  PHP `serialize()` text to JSON and back.
- **wp-config & salts.** See and change the constants in `wp-config.php`, flip common switches, make new
  salts, and undo the last change.
- **Cron events.** See every scheduled event, run one now or delete it, and check that WP-Cron can run.
- **AI tools** for Claude and other MCP clients: `preview_search_replace`, `search_replace`,
  `list_cron_events`, `run_cron_event` and `delete_cron_event`.

## [0.4.0-beta.1] - 2026-12-20

A Windows-only beta. Macs stay on 0.3.2: nothing changes for them yet.

### Added

- **Windows beta.** WP Dock now builds for Windows 10 and 11 on x64 PCs, as a per-user installer. Sites
  run on Caddy with real MySQL and PHP (php-cgi with a pool of workers, as Windows has no PHP-FPM), from
  the official Windows builds of PHP and MySQL. nginx, Apache, Xdebug, moving sites from Local and
  pulling a live site aren't in the beta yet. A new Windows CI job makes a WordPress site with the app's
  own code, loads it, checks PHP's extensions, mail and loopback requests, stops it, and builds the
  installer.

### Changed

- The update check understands beta versions, so someone on 0.4.0-beta.1 is told when 0.4.0 is out.
- The bug report form asks for the operating system (macOS or Windows) instead of only the macOS
  version.

## [0.3.2] - 2026-12-10

### Added

- **Update notice.** Once a day WP Dock asks GitHub whether a newer version is out, and shows a notice
  at the bottom of the sidebar with a **Download…** button that opens the release. **WP Dock → Check
  for Updates…** checks right away, and **Settings → Check for updates** turns the daily check off.
  Only the app's version is sent, and nothing is downloaded or installed by itself.

## [0.3.1] - 2026-12-10

### Changed

- **A tidier site page**. The Overview now fits on one screen: the Environment and PHP limits panels and
  the site's address moved to a new **Settings** tab, and Clone, Save as Blueprint, Export and Delete
  moved into a **⋯** menu next to Start/Stop. The Site card no longer repeats the address and WordPress
  version shown in the header, and long site paths are shortened (hover for the full path). The site's
  address has a copy button, and when a WordPress update is out the version in the header is the update
  button.
- **AI changes** rows only show for conversations that changed something; one that only read the site
  gets no row.
- **Connecting Claude Code is one click.** Settings → AI tools now has a **Connect** button for Claude
  Code (in Terminal and the Claude app's Code tab), like Claude Desktop's. It runs Claude Code's own
  `claude mcp add-json … --scope user` and removes `wp-dock` entries that don't start WP Dock, such as
  one made by retyping the command. Settings also shows whether Claude Code is connected, shows the
  whole command instead of a cut-off line, has **Copy JSON** for other MCP apps, and warns when WP Dock
  runs from its disk image or a temporary copy. The README has step-by-step instructions for each app
  and a list of fixes when it doesn't connect.
- The six quick-action buttons (Open site, WP Admin, Files, Editor, Site shell, Database) have icons, and
  dropdowns have a centred arrow that matches the theme.

## [0.3.0] - 2026-12-10

### Added

- **Import All-in-One WP Migration backups** (`.wpress`). Choose one under **Import**: WP Dock shows
  which site it came from, picks the nearest PHP and MySQL versions, and then unpacks the files, imports
  the database, switches the theme and active plugins back on, and rewrites the URLs. There's no upload
  size limit, and nothing is installed in the site. Password-protected and multisite backups aren't
  supported yet.
- **Pull from a live site over SSH**. **Import → Live site (SSH)** copies a live site into a new local
  site, and **Overview → Live site → Pull…** pulls its database and/or files again into an existing
  one, backing it up first. WP Dock signs in with your SSH keys or ssh-agent (never a password), copies
  the database with the server's WP-CLI or mysqldump and the files with rsync or tar, leaves out the
  server's wp-config.php, caches and backup archives, and rewrites the URLs. It only reads from the
  server.
- **Share link**. **Overview → Share link** gives a running site a temporary public `https://` address
  through a Cloudflare quick tunnel (no account needed), to show the site to someone. Logging in and
  wp-admin are turned off on the link, the site's address is rewritten only for requests that come
  through it, and the link closes when you stop sharing, stop the site or quit WP Dock. Cloudflare's
  `cloudflared` is downloaded once, the first time you share, and checked against GitHub's SHA-256.
- **Undo what an AI changed**. WP Dock now tracks each AI conversation's work on a site: the files it
  added, changed or deleted (with instant APFS copies of the originals) and a database checkpoint saved
  before its first change. **Overview → AI changes → Review…** lists the files and puts everything back
  in one step, after backing up the current state. Claude can do the same with the new
  `list_ai_changes` and `undo_ai_changes` tools.
- **WordPress abilities for Claude**. The new `list_abilities` and `run_ability` tools let Claude use
  the abilities WordPress and a site's plugins register through the Abilities API (WordPress 6.9+).
- **WordPress Playground blueprints**. **Blueprints → Import…** now reads Playground's `blueprint.json`
  (version 1), the format Studio by WordPress.com uses too: new sites from it run its steps with
  WP-CLI (plugins, themes, options, constants, WP-CLI commands, PHP code, content imports, SQL and file
  steps, inside the site's folder), and the import lists what it will do, what it skips and whether it
  runs code. **⋯ → Export as blueprint.json** saves a settings blueprint in Playground's format, and
  **⋯ → Open in WordPress Playground** tries it in the browser.
- **Scaffolding for Claude**. The new `scaffold` tool starts a plugin, a block with no build step, a
  block theme, a child theme, or PHPUnit tests for a plugin or theme.

## [0.2.1] - 2026-12-09

### Fixed

- **Adminer** opens again. It used to fail with "too many redirects" (`ERR_TOO_MANY_REDIRECTS`), because
  every page signed in again and redirected to itself.

### Security

- The packaging tools now use minimatch 11.0.8 or later (an npm `overrides` entry), which fixes two
  moderate advisories (GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4). This affects building the app,
  not the app itself: WP Dock ships no npm packages.

## [0.2.0] - 2026-12-09

### Added

- WP Dock is now open source under the GNU GPL, version 2 or later.
- **Help → WP Dock on GitHub** and **Help → Report an Issue…** menu items.
- **Blueprints**: set new sites up from a recipe. Settings blueprints hold the environment,
  WordPress.org plugins and theme, permalinks, timezone, WP_DEBUG and more, and can be exported and
  imported as JSON files; snapshots start new sites as a copy of a saved site. Three starters come
  with the app, and any site can be saved as a blueprint.
- **Update WordPress** from the site's page when a newer release is out, with a backup first. Claude
  can do the same with the new `update_wordpress` tool, and `create_site` takes a `blueprint`.
- **Migrate several sites from Local at once**: tick them (or Select all) and they're copied one
  after another.
- **New folder…** in the site's Overview folder picker, which makes the folder and files the site.
- **PHP 7.4** (with Xdebug 3.1) and **MySQL 5.7** for older sites, downloaded the first time a site
  needs them. WP Dock builds both from source for Apple silicon. Sites migrated from Local on PHP
  7.4 or MySQL 5.7 now keep those versions instead of moving to PHP 8.0 and MySQL 8.0.
- Switching a site down to MySQL 5.7 rewrites MySQL 8's `utf8mb4_0900_*` collations in the dump.
- **Plugins tab**: every plugin and theme with its version, status and available update; update one
  or all with a backup first, and activate or deactivate them. The number of updates waiting shows in
  the site's header and on the tab, and is checked again after a site starts (at most every six
  hours). A plugin that crashes WordPress no longer hides the list: a note names the PHP error.
- **Database checkpoints**: **Checkpoint DB** on the Backups tab saves just the database in seconds,
  and **Roll back…** restores it without touching the files.
- **Automatic backups**, daily or weekly per site, only for sites used since the last one, keeping
  the last 5 (or however many you choose). Backups you make yourself are never pruned.
- **Menu bar icon** with every site, grouped by folder: start and stop them, open the site or WP
  Admin, show it in Finder or in WP Dock, or stop them all. It can be hidden in Settings, and an
  optional **Keep running when the window is closed** leaves WP Dock in the menu bar after the window
  closes (off by default, so closing the window still quits).
- New AI tools: `list_plugins`, `update_plugins`, `checkpoint_database`, `list_backups` and
  `restore_backup` (which saves the current state first, so it can be undone).

### Changed

- The site's WordPress version is re-read when it starts, so updates made in wp-admin show up.
- Restoring a backup can save the current state first (on by default), so a restore can be undone.
- Backups list whether they hold files and the database or just the database, and which were made
  automatically.

### Fixed

- The web server, PHP and MySQL pickers no longer run past the edge of narrow dialogs.

## [0.1.0] - 2026-12-09

First public release, for Apple silicon Macs on macOS 14 or later.

### Added

- Sites with their own PHP-FPM (8.0 to 8.5), MySQL (8.4 or 8.0) and nginx, Apache or Caddy, behind
  a shared Caddy router.
- Addresses like `http://<name>.localhost` on ports 80 and 443, with alternate and custom ports, and
  optional trusted HTTPS.
- Change a site's PHP version, MySQL version, web server or address after it's created.
- One-click migration of sites from Local.
- Import, export, backups with restore, and clones.
- One-click WP Admin login, Xdebug, a site shell, a log viewer, a WP_DEBUG switch, Mailpit and
  Adminer.
- Folders to group sites in the sidebar.
- A Claude connector (MCP) for Claude Desktop and Claude Code, with an on/off switch and an
  activity log.

[Unreleased]: https://github.com/wpankit/WP-Dock/compare/v0.5.0...HEAD
[0.5.0]: https://github.com/wpankit/WP-Dock/compare/v0.4.0-beta.1...v0.5.0
[0.4.0-beta.1]: https://github.com/wpankit/WP-Dock/compare/v0.3.2...v0.4.0-beta.1
[0.3.2]: https://github.com/wpankit/WP-Dock/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/wpankit/WP-Dock/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/wpankit/WP-Dock/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/wpankit/WP-Dock/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/wpankit/WP-Dock/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/wpankit/WP-Dock/releases/tag/v0.1.0
