<p align="center">
  <img src="build/icon.svg" width="96" height="96" alt="WP Dock icon">
</p>

<h1 align="center">WP Dock</h1>

<p align="center">
  <strong>Local WordPress development for Apple Silicon Macs, with real PHP-FPM, MySQL and nginx, Apache or Caddy for every site.</strong>
</p>

<p align="center">
  <a href="https://github.com/wpankit/WP-Dock/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/wpankit/WP-Dock?label=release"></a>
  <a href="LICENSE"><img alt="License: GPL v2 or later" src="https://img.shields.io/badge/license-GPL--2.0--or--later-blue"></a>
  <img alt="macOS 14+ on Apple Silicon" src="https://img.shields.io/badge/macOS-14%2B%20%C2%B7%20Apple%20Silicon-lightgrey?logo=apple">
  <a href="https://github.com/wpankit/WP-Dock/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/wpankit/WP-Dock/actions/workflows/ci.yml/badge.svg"></a>
</p>

<p align="center">
  <a href="https://github.com/wpankit/WP-Dock/releases/latest"><strong>Download for macOS</strong></a> ·
  <a href="https://github.com/wpankit/WP-Dock/releases/tag/v0.4.0-beta.1"><strong>Download for Windows (beta)</strong></a> ·
  <a href="https://wpankit.com/wp-dock/">Website</a> ·
  <a href="#features">Features</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#troubleshooting">Troubleshooting</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

![WP Dock showing a running site's Overview: quick actions, admin login, share link and live site pull](docs/screenshots/overview.png)

WP Dock is a free, open-source desktop app that runs WordPress sites on your Mac. Every site gets
its own real server processes, the same kind your sites run on in production, so what works
locally works on your host too. There's no Docker, no Homebrew and no `/etc/hosts` editing: download
the app, press **New site**, and you're in WP Admin a minute later.

It does the same job as Local and WordPress Studio, with its own code. Unlike Studio, which uses
SQLite by default, it runs real MySQL, so your production dumps and multi-GB imports work. There's a
[side-by-side comparison](https://wpankit.com/wp-dock/#compare) on the website.
If you use Local today, WP Dock can copy your sites over in one click without touching them in Local.

## Contents

- [Features](#features)
- [Download and install](#download-and-install)
- [Quick start](#quick-start)
- [Using WP Dock](#using-wp-dock)
- [AI tools (Claude)](#ai-tools-claude)
- [HTTPS](#https)
- [Troubleshooting](#troubleshooting)
- [FAQ](#faq)
- [How it works](#how-it-works)
- [Privacy](#privacy)
- [Build from source](#build-from-source)
- [Roadmap](#roadmap)
- [Contributing](#contributing)
- [License](#license)

## Features

**Real servers, per site**

- **PHP-FPM** 8.0 to 8.5 (static builds from [static-php-cli](https://github.com/crazywhalecc/static-php-cli) with mysqli, gd, imagick, intl, zip, sodium, opcache and more compiled in), plus
  **PHP 7.4** for older sites (built by WP Dock from the PHP source)
- **MySQL** 8.4 LTS or 8.0 (Oracle's own macOS arm64 builds), plus **MySQL 5.7** for older sites
  (built by WP Dock from Oracle's source, as Oracle never shipped it for Apple Silicon)
- **nginx**, **Apache** or **Caddy** as each site's web server, behind one shared Caddy router
- Every site has its own processes, ports, `php.ini`, database server and logs, so sites never
  affect each other

**Clean addresses, no setup**

- Sites live at `http://<name>.localhost`, on the standard ports 80 and 443
- No `/etc/hosts` edits and no admin password: macOS and browsers resolve `*.localhost` on their own
- Optional HTTPS with a locally trusted certificate
- Alternate or custom ports when another app (such as Local) already uses 80 and 443

**Change anything later**

- Switch a site's PHP version, MySQL version or web server from a menu. Switching MySQL moves the
  data across and only swaps it in once the import has worked.
- Change a site's address; WP Dock rewrites the URLs in its database (serialization-safe)
- Per-site PHP limits: upload size, post size, memory and execution time
- **Update WordPress** from the site's page when a new release is out, with a backup first
- **Plugin and theme updates** in one place: see what's out of date, update one or all with a backup
  first, and switch plugins on or off

**Move in, back up, ship out**

- **Migrate from Local** in one click, or tick several sites and migrate them in one go: files are
  copied with APFS clones (instant, no extra disk space) and nothing in Local is changed
- **Blueprints** to set new sites up your way in one step: the environment, WordPress.org plugins and
  theme, permalinks, timezone and WP_DEBUG, or a full snapshot of a site to start from. WordPress
  Playground `blueprint.json` files work too, both ways, so one blueprint works in Playground, Studio
  and WP Dock
- **Import** a `.zip` of a site with its SQL dump, from WP Dock, Local or any host, or an
  **All-in-One WP Migration** backup (`.wpress`), with no upload size limit
- **Pull from a live site over SSH**: copy a live site into a new local site, or pull its database
  and files again into one you have, with a backup first
- **Export** a site as a zip that imports back into WP Dock or onto any host
- **Share link**: a temporary public `https://` link to a running site, through a Cloudflare quick
  tunnel (no account needed), to show it to a client. Logging in is turned off on the link
- **Backups** with one-click restore, **automatic daily or weekly backups**, quick **database
  checkpoints** to roll back to, and **clones** for trying risky changes

**Developer tools built in**

- One-click **WP Admin login**, no password typing
- **Xdebug** 3.5 step debugging (3.1 on PHP 7.4), toggled per site
- A **site shell**: Terminal with the site's own `php`, `wp`, `mysql` and `mysqldump` ready to use
- **WP-CLI**, **Mailpit** (catches every outgoing email) and **Adminer** (database UI, signed in)
- A **log viewer** for PHP, `debug.log`, the web server, PHP-FPM and MySQL, plus a **WP_DEBUG** switch
- Open a site in **VS Code, Cursor, VSCodium, Zed or Sublime Text**
- A **Tools** area with a **⌘K command palette** for tools, sites and actions: **search & replace**
  (serialized-safe, with a preview), **serialized data**, **wp-config & salts**, **cron events** and a
  **JSON** tool. Everything runs on your computer

**Organised and AI-ready**

- **Folders** to group sites in the sidebar, with start/stop for a whole folder
- A **menu bar icon** to start and stop sites and open them or WP Admin without the window
- A built-in **[MCP](https://modelcontextprotocol.io) connector**, so Claude Desktop and Claude Code
  can list, start and inspect your sites, run WP-CLI and read logs, with safety limits and an
  activity log
- **Undo what an AI changed**: WP Dock notes each AI conversation's file changes and saves the
  database before its first change, so one click puts the site back
- Claude can use each site's own **WordPress abilities** (the Abilities API) and **scaffold** new
  plugins, blocks, themes and test setups

## Download and install

**You need:** a Mac with Apple silicon (M1 or later) running macOS 14 Sonoma or later, and about
1 GB of free disk space (the app is about 725 MB once installed, plus your sites). On a Windows PC,
see [Windows (beta)](#windows-beta).

1. Download
   [**WP-Dock-arm64.dmg**](https://github.com/wpankit/WP-Dock/releases/latest/download/WP-Dock-arm64.dmg),
   which is always the newest version. The
   [latest release](https://github.com/wpankit/WP-Dock/releases/latest) has the same file as
   `WP-Dock-<version>-arm64.dmg`, with the release notes.
2. Open the DMG and drag **WP Dock** into **Applications**.
3. Open WP Dock from Applications. The first time, macOS will block it, because releases aren't
   notarized by Apple yet:
   1. Click **Done** in the message that says Apple couldn't verify WP Dock.
   2. Open **System Settings → Privacy & Security**, scroll down to **Security**, and click
      **Open Anyway** next to the line about WP Dock.
   3. Confirm with your password or Touch ID. You only do this once.

   On macOS 14 you can instead Control-click WP Dock in Applications, choose **Open**, then **Open**
   again.

4. If you use Local, quit it before starting WP Dock, or choose **Alternate ports** in WP Dock's
   Settings so both can run at once (see [Addresses and ports](#addresses-and-ports)).

### Updating

WP Dock tells you when a new version is out: once a day it asks GitHub for the latest release, and
shows a notice at the bottom of the sidebar when it's newer than yours. **WP Dock → Check for
Updates…** checks right away. It never downloads or installs anything by itself, and you can turn the
daily check off in **Settings → Check for updates**.

To update, click **Download…** in the notice (or go to the
[latest release](https://github.com/wpankit/WP-Dock/releases/latest)), quit WP Dock, and drag the new
app over the old one in Applications. Your sites, databases and settings live outside the app, so
they're kept. Versions before 0.3.2 don't have the notice: to hear about new versions there, click
**Watch → Custom → Releases** on the [GitHub page](https://github.com/wpankit/WP-Dock).

### Uninstalling

1. Quit WP Dock. This stops every site.
2. Drag WP Dock from Applications to the Trash.
3. To remove your data too, delete `~/WP Dock Sites` (your sites' files) and
   `~/Library/Application Support/WP Dock` (databases, backups, settings and downloaded PHP and
   MySQL versions). **This deletes your sites**, so export anything you want to keep first.
4. If you trusted WP Dock's HTTPS certificate, remove it (see [HTTPS](#https)).
5. If you connected Claude, remove the `wp-dock` entry: in Claude Desktop, **Settings → Developer →
   Edit Config**; in Claude Code, run `claude mcp remove wp-dock --scope user`.

### Windows (beta)

There is an early build for **Windows 10 (1809 or later) and Windows 11 on x64 PCs**. It runs the same
sites the same way: Caddy in front, real MySQL, and PHP for each site (php-cgi with a pool of workers,
since Windows has no PHP-FPM), plus Mailpit, WP-CLI, Adminer, backups, blueprints, the share link and
the AI tools. Its downloads are the official Windows builds: PHP from windows.php.net and MySQL from
Oracle.

- **Install:** download
  [**WP-Dock-Setup-0.4.0-beta.1-x64.exe**](https://github.com/wpankit/WP-Dock/releases/download/v0.4.0-beta.1/WP-Dock-Setup-0.4.0-beta.1-x64.exe)
  and run it. The [release page](https://github.com/wpankit/WP-Dock/releases/tag/v0.4.0-beta.1)
  has the release notes and the file's SHA-256. It installs for your user only, without administrator
  rights. The installer isn't code-signed yet, so Windows SmartScreen warns the first time: click
  **More info**, then **Run anyway**.
- **You also need** the
  [Microsoft Visual C++ Redistributable (x64)](https://aka.ms/vs/17/release/vc_redist.x64.exe), which
  PHP and MySQL use. Most PCs already have it; WP Dock tells you if it's missing.
- **Not in the beta yet:** nginx and Apache (sites use Caddy), Xdebug, moving sites from Local, and
  pulling a site from a live server. They show as unavailable, or say so when you try them.
- **Where things are:** sites in `%USERPROFILE%\WP Dock Sites`, everything else (databases, backups,
  settings, downloaded PHP and MySQL versions) in `%LOCALAPPDATA%\WP Dock`. Uninstalling WP Dock
  keeps both.
- **HTTPS:** **Trust certificate** adds WP Dock's certificate to your user's Trusted Root store, and
  Windows asks you to confirm. Remove it in `certmgr.msc` → Trusted Root Certification Authorities.
- Every change is checked by an automated test on GitHub's Windows machines (it makes a site, loads
  it, sends mail and stops it), but it hasn't been used on many real PCs yet. Please
  [report anything that goes wrong](https://github.com/wpankit/WP-Dock/issues/new/choose).

## Quick start

![The New WordPress site window with a site name, WordPress version, web server, PHP and MySQL](docs/screenshots/new-site.png)

1. **Open WP Dock.** The router and the mail catcher start on their own; their green dots are at the
   bottom of the sidebar.
2. **Click New site**, type a name and pick the versions (the defaults are fine), then click
   **Create site**. WP Dock downloads WordPress, creates the database, installs WordPress and starts
   the site, which usually takes under a minute.
3. **Click WP Admin.** You're logged in straight away. The generated admin password is on the site's
   Overview if you ever need it.
4. **Edit the code.** **Editor** opens the site in your code editor, and **Files** shows it in
   Finder. WordPress lives in `~/WP Dock Sites/<site>/public`.
5. **Stop the site** when you're done, or just quit WP Dock, which stops everything.

## Using WP Dock

### Sites

- **New site**: give it a name and pick the web server, PHP, MySQL and WordPress versions, or a
  [blueprint](#blueprints) that fills those in and sets up the rest. WP Dock downloads WordPress with
  WP-CLI, creates the database, runs `wp core install`, sets pretty permalinks and starts the site.
- **Update WordPress**: when a newer release is out, the WordPress version in the site's header
  turns into a button, **update to x.y…**. Click it and WP Dock asks first, backs the site up (on by default),
  then runs `wp core update` and `wp core update-db`. Plugins, themes and content aren't touched. If
  something breaks, restore the backup from the Backups tab.
- **Start / Stop**: starts or stops the site's MySQL, PHP-FPM and web server, and adds or removes
  its route in the router. Sites don't start on their own when WP Dock opens.
- **Open site / WP Admin**: WP Admin logs you in with one click (see [One-click login](#one-click-login)).
- **Change address** (Settings → Address → Change…): gives the site a new `<name>.localhost` address
  and rewrites the URLs stored in its database. The folder and database keep their names.
- **Files / Editor**: show the site in Finder, or open it in VS Code, Cursor, VSCodium, Zed or
  Sublime Text, whichever is installed.
- **Site shell**: opens Terminal in the site's WordPress folder with that site's `php`, `wp`,
  `mysql` and `mysqldump` first on `PATH`, already connected to the site's database.
- **More actions**: the **⋯** button next to Start/Stop has Clone, Save as Blueprint, Export and
  Delete.
- **Delete** (⋯ → Delete Site…): asks first, then moves the site folder, its MySQL data and its backups to the Trash.
- **Right-click** a site in the sidebar for Start/Stop, Open Site, WP Admin, Show in Finder, Move to
  Folder (including a new folder), Save as Blueprint and Delete.

### Folders

Folders group sites in the sidebar. They're only labels: nothing on disk moves, and a site's
address, files and database stay the same.

- **New folder**: the folder button next to "Sites" in the sidebar, or right-click a folder.
- **Move a site**: drag it onto a folder, right-click it → Move to Folder, or pick a folder on the
  site's Overview. Both also offer **New folder…**, which makes the folder and files the site in it. Drag it onto the list (or the "Drop here to take it out of its folder" strip) to
  take it out again.
- **Reorder**: drag a folder onto another folder to take its place. Click a folder to collapse or
  expand it. A green dot by a folder's count means some of its sites are running.
- **Rename**: double-click the folder name, or right-click → Rename. Enter saves, Escape cancels.
- **Right-click a folder** to start or stop all its sites at once, or to delete it. Deleting a
  folder keeps its sites (they just leave the folder) and asks first if it isn't empty.
- Clones land in the same folder as the site they came from, and **Migrate from Local** puts each
  site in a folder named after its group in Local (sites in Local's default group stay unfiled).

### Addresses and ports

Sites live at `http://<name>.localhost`. macOS and every browser resolve `*.localhost` to your Mac
on their own, so nothing is written to `/etc/hosts` and no password is needed.

By default WP Dock's router uses the standard web ports, 80 and 443, so addresses have no port.
Only one app can use those ports at a time, and Local's router uses them too, so **quit Local while
WP Dock runs**, or switch WP Dock to other ports. If the ports are taken, the sidebar says which
app has them, with **Retry** and **Change ports…** buttons. WP Dock never stops or reconfigures that
app.

![Settings with the AI tools section: Connect buttons for Claude Desktop and Claude Code, the Claude Code command, and Copy JSON for other MCP apps](docs/screenshots/settings.png)

**Settings** (bottom of the sidebar) → **Web ports** has three choices:

| Choice        | Ports                      | Addresses look like                                  |
| ------------- | -------------------------- | ---------------------------------------------------- |
| **Standard**  | 80 and 443                 | `http://<name>.localhost`                            |
| **Alternate** | 8880 and 8443              | `http://<name>.localhost:8880`, to run next to Local |
| **Custom**    | any two from 1024 to 65535 | `http://<name>.localhost:<port>`                     |

WP Dock refuses ports browsers won't open (such as 6000 or 10080), its own internal ports, and the
range its sites use (19099 to 21099 by default). Before switching, it checks the new ports are free
and names the app holding one if not. Switching restarts the router and any running sites, and each
site's stored URLs are updated the next time it starts.

WP Dock's internal ports (the router's admin API on 2099, Mailpit on 11025 and 18025, Adminer just
below the sites' range) never need changing: if another app has one, WP Dock takes the next free
port for that run.

macOS only lets an app open ports below 1024 on all network interfaces, not just on your Mac, so on
80 and 443 the router turns away (403) any request that doesn't come from your Mac. On other ports
it listens on 127.0.0.1 and ::1 only. If the macOS firewall is on, it may ask once whether `caddy`
may accept incoming connections. Either answer works, because only your Mac is served.

### Environment

The site's **Settings** tab has an Environment panel. Change any of these and press **Apply**:

- **Web server**: nginx, Apache or Caddy. WP Dock writes the config and restarts the site. For
  Apache it also adds WordPress's standard `.htaccess` if the site has none.
- **PHP**: 7.4, 8.0, 8.1, 8.2, 8.3, 8.4 or 8.5. Only 8.3 ships with the app; any other version is
  downloaded the first time a site needs it (progress shows in the task log) and kept for every
  site after that. PHP 7.4 is past its end of life: use it to keep an older site running, not for
  new ones. It has the same extensions as the 8.x builds except imagick (WordPress uses GD instead).
- **MySQL**: 8.4, 8.0 or 5.7, in any direction. Switching exports the database, starts a fresh
  server of the new version, imports the dump, and swaps the data folders only once the import has
  worked. Moving down to 5.7 rewrites MySQL 8's `utf8mb4_0900_*` collations to
  `utf8mb4_unicode_520_ci` (WordPress's own choice on 5.7), or `utf8mb4_bin` for the binary and
  case-sensitive ones, as the dump is imported; the data itself is untouched. MySQL 5.7 is
  past its end of life too, so keep it for sites that need it.
- **HTTPS**: serves the site at `https://<name>.localhost`, rewrites the URLs in the database
  (serialization-safe), and redirects the http address to it. Browsers warn about the certificate
  until you press **Trust certificate…** once (see [HTTPS](#https)).
- **Xdebug**: loads Xdebug 3.5 in step-debugging mode. It connects to your editor on port 9003 on
  every request. In VS Code, install "PHP Debug" and start "Listen for Xdebug"; no path mappings
  are needed. Available for PHP 7.4 (Xdebug 3.1) and 8.1 to 8.5 (the static PHP 8.0 build can't
  load extensions).

The **PHP limits** panel below it sets `upload_max_filesize`, `post_max_size`, `memory_limit` and
`max_execution_time` per site (defaults: 1024M uploads, 512M memory, 300 seconds).

### Migrate from Local

**From Local** in the sidebar lists your sites in Local (read from
`~/Library/Application Support/Local/sites.json`). **Migrate** copies one into WP Dock with the same
PHP version, MySQL version and web server where they're available, a fresh `<name>.localhost`
address, and the same admin user for one-click login. Nothing in Local is changed, and Local can
keep running, so you can try a site in WP Dock before you stop using Local.

- **Files** are copied with APFS clones, so even a large site copies almost instantly and takes no
  extra disk space until files change.
- **Database**: if the site is running in Local, WP Dock takes a read-only `mysqldump` through
  Local's MySQL socket. If it's stopped, WP Dock clones Local's MySQL data folder and opens the copy
  with its own MySQL (Local's copy is never opened). Failing both, it imports `app/sql/local.sql`.
- **URLs** are rewritten from `http(s)://<site>.local` to the new address with WP-CLI's
  serialization-safe `search-replace`.
- **Several at once**: tick the sites you want (or **Select all**) and press **Migrate N sites**. They
  all appear in the sidebar straight away and are copied one after another, so only one MySQL copy
  runs at a time; each site's page shows its progress, and one failing doesn't stop the rest.
- **Versions**: sites on PHP 7.4 and MySQL 5.7 keep them. Older ones move to the nearest version
  WP Dock has: PHP 7.2 and 7.3 to 7.4 (with a warning in the list first), MySQL 5.6 to 5.7.
- **Limits**: multisite isn't supported yet.

### Blueprints

A blueprint is a recipe for new sites. Pick one under **Blueprint** in the New site dialog, or press
**New site…** next to it in the **Blueprints** window (sidebar → Blueprints).

- **Settings blueprints** hold the web server, PHP and MySQL versions, the WordPress version, plugins
  and a theme from WordPress.org (installed and activated), permalinks, timezone, "Discourage search
  engines", WP_DEBUG, HTTPS, Xdebug, PHP memory and upload limits, and a sidebar folder. **Clean
  start** removes the sample post, page and comment, Hello Dolly and Akismet. They're small and can
  be shared: **⋯ → Export for WP Dock…** saves a `.wpdock-blueprint.json`, and **Import…** reads one.
- **Snapshots** keep a full copy of a site's files and database, including custom plugins, themes and
  content. New sites start as an exact copy, with their own address and database. They're stored in
  `~/Library/Application Support/WP Dock/blueprints/` and stay on your Mac.
- **Save a site as a blueprint**: right-click it → Save as Blueprint, or **⋯ → Save as
  Blueprint…** in the site's header, then choose Settings or Snapshot. A settings blueprint records the site's active
  plugins and theme, and leaves out any that aren't on WordPress.org (a snapshot keeps them).
- **Starters**: Clean start, Plugin & theme development (WP_DEBUG and Query Monitor) and WooCommerce
  store come with the app. Duplicate one to change it.

If a plugin or theme in a blueprint can't be installed (offline, or not on WordPress.org), the site
is still created and its log says what was skipped. A blueprint that asks for a PHP or MySQL version
this copy of WP Dock doesn't offer uses the nearest one, and the New site dialog says so.

#### WordPress Playground blueprints

[WordPress Playground](https://wordpress.org/playground/) and
[Studio by WordPress.com](https://developer.wordpress.com/studio/) describe sites with a
[`blueprint.json`](https://wordpress.github.io/wordpress-playground/blueprints/) file. WP Dock reads
and writes them, so the same blueprint can set up a site in all three:

- **Import…** in the Blueprints window takes a `blueprint.json` as well as WP Dock's own files. WP
  Dock lists what it will do and which steps it can't, then adds it as a blueprint with a
  **Playground** tag. New sites from it get the PHP and WordPress versions it asks for, then run its
  steps with WP-CLI, in order.
- **⋯ → Export as blueprint.json (Playground, Studio)…** saves a settings blueprint in Playground's
  format: the PHP and WordPress versions, the plugins and theme, clean start, permalinks, timezone,
  "Discourage search engines" and WP_DEBUG. Blueprints have no field for the web server, MySQL
  version, HTTPS, Xdebug, PHP limits or folders, so those are left out (WP Dock says which). A blueprint
  imported from Playground is saved back exactly as it came.
- **⋯ → Open in WordPress Playground** opens the blueprint in Playground in your browser, to try it
  or share it. The blueprint goes in the part of the link after `#`, which browsers don't send to any
  server.

Steps WP Dock runs: `installPlugin` and `installTheme` (from WordPress.org or an `https://` zip),
`activatePlugin`, `activateTheme`, `setSiteOptions`, `defineWpConfigConsts`, `wp-cli`, `runPHP`,
`setSiteLanguage`, `importWxr`, `runSql`, `writeFile`, `writeFiles`, `mkdir`, `rm`, `rmdir`, `cp`,
`mv`, `resetData` and `updateUserMeta`, plus the `plugins`, `siteOptions` and `constants`
shorthands. Paths under `/wordpress/` mean the site's WordPress folder, and file steps can't reach
outside it. `login`, `defineSiteUrl` and `runWpInstallationWizard` aren't needed (WP Dock installs
WordPress and has one-click login). Multisite, starter content, `unzip`, `importWordPressFiles`,
HTTP `request`s and `git:directory` resources are skipped, as are version 2 blueprints for now.

Playground runs a blueprint inside your browser's sandbox; WP Dock runs it on your Mac, with your
user's permissions. A blueprint that runs PHP code or WP-CLI commands, writes files or installs
plugins from outside WordPress.org could do anything your user can, so WP Dock warns before
importing one. Only import those from people you trust.

### Plugins and themes

The **Plugins** tab lists the site's plugins and themes with their versions and status, and which have
updates. The number of updates waiting shows on the tab and in the site's header. WP Dock checks
again by itself a few seconds after a site starts (at most every six hours); **Check again** checks
now. It works on stopped sites too: WP Dock starts just the database for the job.

- **Update** one, or **Update all**. **Back up first** (on by default) saves a backup you can restore
  from the Backups tab if an update breaks something; nothing is backed up when nothing needs an
  update. Updates run through WP-CLI, which uses the same upgrader as wp-admin, so plugins with their
  own updater (usually paid ones) show their updates too. When WordPress can't download one, often
  because the plugin needs a licence key, its new version is shown in grey without an **Update**
  button; update it in wp-admin.
- **Activate / Deactivate** a plugin, or **Activate** a theme (a theme is switched off by activating
  another).
- **A plugin that crashes WordPress**: the list still loads, without loading plugins, and a note names
  the PHP error and the file. **Deactivate** still works on the plugin that causes it.

### Import, export, backups and clones

- **Import**: a `.zip` of the site files (the whole WordPress folder, or just `wp-content`), with
  the database either inside the zip (any `.sql` or `.sql.gz`, as in WP Dock's own exports) or as a
  separate file. WP Dock finds the WordPress root, points `wp-config.php` at the local database
  (creating one if the zip has none, and downloading core if only `wp-content` was zipped), streams
  the dump into MySQL, and rewrites the old URL to the local one.
- **All-in-One WP Migration backups** (`.wpress`): choose the file under **Import**. WP Dock reads it
  first and shows which site it came from, then picks the nearest PHP and MySQL versions to the ones
  the site ran. It unpacks `wp-content`, downloads the same WordPress version, imports the database
  with the site's table prefix, switches the theme and active plugins back on, and rewrites the URLs.
  There's no upload size limit, and nothing is installed in the site. Each file is checked against
  the checksum in the backup when the backup has one (plugin version 7 and later). The object and
  page cache drop-ins (`object-cache.php`, `advanced-cache.php`, `db.php`) are left out, since they
  need the live server. Password-protected and multisite backups can't be imported yet.
- **Live site over SSH**: **Import → Live site (SSH)** copies a live site into a new local site, and
  **Overview → Live site → Pull…** pulls it again into an existing one. Enter the SSH address
  (`user@host`, or a `Host` name from `~/.ssh/config`), the port and the WordPress folder on the
  server, then **Check connection**: WP Dock signs in and shows the live site's address, versions and
  size. It signs in the way `ssh` does in Terminal (your keys, ssh-agent and `~/.ssh/config`, or a key
  you choose), never with a password, and it only reads from the server.
  - The database is exported with the server's WP-CLI (`wp db export`), or with `mysqldump` and the
    settings in `wp-config.php` if the server has no WP-CLI. The URLs are rewritten to the local one.
  - Files are copied with `rsync` (only new and changed files, when pulling again), or `tar` if the
    server has no rsync. Uploads can be left out. The server's `wp-config.php`, `.user.ini` and
    `php.ini`, caches, cache drop-ins and backup plugins' archives are never copied, and files that
    only exist locally are kept.
  - Pulling into an existing site backs it up first (on by default), so **Backups → Restore…** undoes
    it. Its `wp-config.php` stays as it is; only the table prefix follows the live site.
  - New servers' host keys are remembered in WP Dock's own `known_hosts` file
    (`~/Library/Application Support/WP Dock/ssh/`); `~/.ssh/known_hosts` is read but never changed.
  - Pushing to a live site isn't supported.
- **Export** (⋯ → Export…): a zip with `public/` (the WordPress files), `database.sql` and
  `wpdock-site.json`. It imports straight back into WP Dock, or onto any host by hand.
- **Backups** tab: **Back up now** saves the files (an APFS clone) and a gzipped dump under
  `~/Library/Application Support/WP Dock/backups/<site>/`. **Restore…** asks first, then puts the
  files and database back exactly as they were. **Back up the current site first** (on by default)
  saves the site just before, so a restore can be undone too.
- **Checkpoint DB** saves just the database, in a second or two, before you try something risky in
  wp-admin or with WP-CLI. **Roll back…** puts the database back as it was and leaves the files alone,
  saving a checkpoint of the current database first unless you untick it. **Roll back to the last
  checkpoint…** under the buttons does the same for the newest one.
- **Automatic backups** (Off, Daily or Weekly, per site): while WP Dock is open, it backs the site up
  once a day or once a week, but only if the site was running since the last automatic backup, so
  sites you haven't touched don't pile up copies. **Keep the last** sets how many automatic backups
  to keep (5 by default); older ones are deleted, and backups you made yourself are never deleted.
- **Clone** (⋯ → Clone…): a copy of the site under a new name, with its own database server
  and address.

### Share link

**Overview → Share link → Share** gives a running site a temporary public address such as
`https://some-random-words.trycloudflare.com`, through one of Cloudflare's free
[quick tunnels](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/).
There's no account to make. Send the link to anyone who needs to see the site; while it's open,
the site's header says **Shared publicly**.

- **Logging in is turned off on the link.** `wp-login.php`, wp-admin (apart from `admin-ajax.php`
  and `admin-post.php`, which front-end forms use), XML-RPC and one-click login all answer 403 there,
  so a local site's simple admin password is never offered to the internet. Visitors see the site
  as a logged-out visitor would. You keep using the site locally as usual.
- **Nothing in the site changes.** For requests that come through the link, a small must-use plugin
  (`wpdock-share.php`, only there while sharing) serves WordPress at the link's address. It rewrites
  the local address in pages, redirects and REST responses. The database isn't touched. Static files
  that hard-code the local address, such as CSS a page builder wrote to `uploads`, still point at it.
- **It lasts until you stop sharing**, stop the site or quit WP Dock. Each share gets a new
  address.
- WP Dock downloads Cloudflare's `cloudflared` (about 20 MB) the first time you share. It comes
  from [Cloudflare's GitHub releases](https://github.com/cloudflare/cloudflared/releases), and WP
  Dock checks its SHA-256 against the one GitHub lists for it. It's kept in
  `~/Library/Application Support/WP Dock/cloudflared/` and run with its own empty config, so your own
  `~/.cloudflared` setup isn't used or changed. Its log is the site's `logs/cloudflared.log`.
- Quick tunnels are meant for testing and demos: Cloudflare may limit how many you open, and
  doesn't promise they stay up.

### Logs and debugging

The **Logs** tab shows the last 256 KB of the PHP error log, WordPress's `debug.log`, the web
server's error log, PHP-FPM's log and MySQL's error log, refreshing every few seconds. The
**WP_DEBUG** switch turns on `WP_DEBUG` with `WP_DEBUG_LOG` and without `WP_DEBUG_DISPLAY`, so
notices land in `debug.log` instead of on the page. For step debugging, turn on **Xdebug** in the
[Environment](#environment) panel.

### One-click login

WP Dock writes a random, single-use token to `<site>/conf/.login-token` (outside the web root,
valid for 60 seconds) and opens `/?wpdock_login=<token>`. A small must-use plugin,
`wp-content/mu-plugins/wpdock-login.php`, checks the token, deletes it, and logs you in as the
site's admin. Exports leave it out, and it does nothing without a token file anyway.

### Mail and database

Every email PHP sends goes to Mailpit (**Open mail inbox** in the sidebar), so nothing reaches real
inboxes. The **Database** tab has the connection details (user `root`, password `root`, host
127.0.0.1 and the site's own port) for any MySQL client, and opens Adminer already signed in.

### Tools

**Tools** in the sidebar opens the Tools area: what you reach for while building a WordPress site,
all free and all running on your computer, so nothing is uploaded.

- **Search by the job.** Type what you want done (`json`, `csv`, `webp`, `salts`…) or pick a category.
  Recently used tools are listed at the top, and **Pin** keeps a tool in the sidebar.
- **Command palette.** Press **⌘K** (**Ctrl+K** on Windows) anywhere to open a tool, jump to a site, or
  run an action such as starting the site on screen, opening WP Admin or creating a new site.
- **A site's Tools tab** lists the tools that work on that site, opening already set to it.
- **JSON** formats, validates and minifies JSON, with the line and column of any mistake, and converts
  JSON to CSV and back. Paste text, open or drop a file, then copy or save the result.

Tools that work on a site run with the site's own PHP and WP-CLI, and work on a stopped site too (its
database is started for the moment and stopped again). Anything that changes the database saves a
checkpoint first, and **Undo** rolls it back.

- **Search & replace** swaps a domain or any text across the database. **Preview changes** shows each
  table and column that would change, with examples, before anything is written. Serialized PHP values
  are unserialized first, so they stay valid, and the JSON-escaped form (`https:\/\/`) used by blocks
  can be replaced too. Post GUIDs are left alone unless you say otherwise.
- **Serialized data** finds an option, or a post, user, term or comment's meta, and shows it as JSON to
  edit and save; WordPress serializes it again. Values holding PHP objects are shown but not saved, so
  nothing is lost. **Convert text** turns pasted `serialize()` text into JSON and back.
- **wp-config & salts** lists the constants in `wp-config.php` and sets, adds or removes them, with
  switches for the common ones (debug mode, `SCRIPT_DEBUG`, turning off WP-Cron…). **New salts** signs
  everyone out. The database settings WP Dock relies on are shown but locked. A copy of the file is
  kept before each change, and **Undo last change** puts it back.
- **Cron events** lists every scheduled event with when it runs next, runs one now or deletes it, and
  checks whether WordPress can reach its own `wp-cron.php` so events fire by themselves.

Planned tools are shown marked **Soon**: image optimizing, hooks and REST routes, autoload, and more.
Ideas are welcome in [issues](https://github.com/wpankit/WP-Dock/issues).

### Menu bar

WP Dock's icon in the menu bar lists your sites, grouped by folder, with a filled dot for each one
that's running. Each site has **Start/Stop**, **Open Site**, **WP Admin**, **Show in Finder** and **Show
in WP Dock** (which also says how many plugin and theme updates are waiting); below them are **Stop
All Sites**, **Open WP Dock** and **Quit WP Dock**.

Both switches are in **Settings → Menu bar**:

- **Show in menu bar** (on by default) shows or hides the icon.
- **Keep running when the window is closed** (off by default): closing the window leaves WP Dock and
  your running sites going, reachable from the menu bar icon. Quit from the icon or with ⌘Q, which
  stops every site. With it off, closing the window quits WP Dock as before.

## AI tools (Claude)

WP Dock has a built-in [MCP](https://modelcontextprotocol.io) connector, so Claude Desktop, Claude
Code or any other MCP app can work on your local sites: "start client-one and list its plugins",
"why is the checkout page white-screening?", "make a new site called demo in the Clients folder on
PHP 8.4". No API key is involved; the AI app talks to WP Dock on your Mac only.

### Connect it

**Allow AI tools** (Settings → AI tools) is on by default. WP Dock doesn't need to be open: if it
isn't when Claude calls a tool, it opens in the background and the call carries on.

Connect from the copy of WP Dock in your **Applications** folder. The connection is the path to the
app, so one made while WP Dock runs from its disk image or from Downloads stops working when that copy
goes away (Settings warns you).

#### Claude Desktop (chats in the Claude app)

1. In WP Dock, open **Settings** (bottom of the sidebar) and scroll to **AI tools**.
2. Next to **Claude Desktop**, click **Connect**. It then says "Connected".
3. Quit Claude completely with **⌘Q** (closing its window isn't enough) and open it again.
4. Check it: Claude's **Settings → Developer** lists **wp-dock** as running. Start a new chat and ask
   "List my WP Dock sites."

**Connect** adds a `wp-dock` entry to `~/Library/Application Support/Claude/claude_desktop_config.json`,
keeps everything else in the file, and saves the previous file next to it as
`claude_desktop_config.json.wpdock-backup`. It never overwrites a file it can't read. If you move WP
Dock to another folder, the button changes to **Update**.

#### Claude Code (in Terminal, and the Code tab in the Claude app)

1. Make sure Claude Code is installed for Terminal: `claude --version` should print a version. If it
   says `command not found`, install it from [claude.com/claude-code](https://claude.com/claude-code).
2. In WP Dock, open **Settings** → **AI tools**. Next to **Claude Code**, click **Connect**. It then
   says "Connected in every folder".
3. Start a new Claude Code session: run `claude` again in Terminal, or start a new session in the
   Claude app's Code tab. Sessions that were already open don't pick up the connection.
4. Check it: `claude mcp list` shows `wp-dock: … - ✔ Connected`, and `/mcp` inside a session lists
   **wp-dock**. Then ask "List my WP Dock sites."

**Connect** uses Claude Code's own command, `claude mcp add-json wp-dock … --scope user`, so the
connection works in every folder. It also removes any other `wp-dock` entry that doesn't start WP
Dock, including one made for a single folder, which would otherwise win in that folder.

To do it by hand instead, click the copy button next to the command under **Claude Code** and paste it
into Terminal as one line. Don't retype it: the paths contain spaces and must stay quoted. For WP Dock
in Applications, the command is:

```bash
claude mcp add wp-dock --scope user --env ELECTRON_RUN_AS_NODE=1 -- '/Applications/WP Dock.app/Contents/MacOS/WP Dock' '/Applications/WP Dock.app/Contents/Resources/app.asar.unpacked/out/main/mcp.js'
```

#### Other MCP apps

For Cursor, VS Code, Windsurf and other MCP apps, click **Copy JSON** next to **Other MCP apps** and
paste it into the app's MCP settings. If the app already has an `mcpServers` block, add the `wp-dock`
entry to it. For WP Dock in Applications, it is:

```json
{
  "mcpServers": {
    "wp-dock": {
      "command": "/Applications/WP Dock.app/Contents/MacOS/WP Dock",
      "args": ["/Applications/WP Dock.app/Contents/Resources/app.asar.unpacked/out/main/mcp.js"],
      "env": { "ELECTRON_RUN_AS_NODE": "1" }
    }
  }
}
```

The connector is WP Dock's own app binary running `mcp.js` in Node mode (`ELECTRON_RUN_AS_NODE=1`), so
nothing else needs installing.

#### If it doesn't connect

- **Look at Settings → AI tools first.** It says whether each app is connected, and points out an
  entry that starts another copy of WP Dock or nothing at all. **Update** or **Fix** puts it right.
- **`claude mcp list` shows `wp-dock: … - ✘ Failed to connect`**, often with `ENOENT` and a path cut
  off at a space, such as `/Users/you/Library/Application`. The entry isn't WP Dock's command: it was
  retyped, split at a space, or pointed at Claude Desktop's config file. Click **Connect** in WP Dock,
  which replaces it. To remove it yourself, run `claude mcp remove wp-dock` in the folder you added it
  from.
- **`command not found: claude`**: Claude Code isn't installed for Terminal. Install it, or use Claude
  Desktop.
- **Claude Desktop doesn't list wp-dock**: quit it with ⌘Q and open it again. If it lists wp-dock with
  an error, its log is `~/Library/Logs/Claude/mcp-server-wp-dock.log`.
- **Claude says "AI tools are turned off in WP Dock"**: turn on **Allow AI tools**.
- **WP Dock's activity log** (**Show the activity log**) lists every request that reached WP Dock. If
  your request isn't there, Claude never reached WP Dock, so the problem is one of the above.

### What Claude can do

| Tool                      | What it does                                                                                                                 |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `list_sites`              | Every site with its URL, status, folder, versions and WordPress folder, plus the PHP, MySQL and web server versions on offer |
| `get_site`                | One site in detail: admin user, database credentials and port, PHP limits, WP_DEBUG, log paths, backups                      |
| `start_site`, `stop_site` | Start or stop a site                                                                                                         |
| `run_wp_cli`              | Any WP-CLI command on a site (2 minutes by default, up to 15)                                                                |
| `read_log`                | The last lines of the PHP, `debug.log`, web server, PHP-FPM or MySQL log                                                     |
| `query_database`          | Read-only SQL (up to 500 rows)                                                                                               |
| `create_site`             | A new site, optionally in a folder (made if it doesn't exist) or from a blueprint                                            |
| `change_environment`      | Switch PHP, MySQL or web server, or turn HTTPS or Xdebug on or off                                                           |
| `set_wp_debug`            | Turn WP_DEBUG logging on or off                                                                                              |
| `create_backup`           | Back up a site's files and database                                                                                          |
| `checkpoint_database`     | Save just the database, quickly, before a risky change                                                                       |
| `list_backups`            | A site's backups and checkpoints, newest first, with their ids                                                               |
| `restore_backup`          | Restore a backup, or roll the database back to a checkpoint. The state before is saved first, so it can be undone            |
| `list_plugins`            | A site's plugins and themes, with their status, version and available updates                                                |
| `update_plugins`          | Update plugins and themes (named ones, or every one with an update), backing up first                                        |
| `update_wordpress`        | Update WordPress core and its database to the latest (or a newer) release, backing up first                                  |
| `list_abilities`          | The abilities WordPress and the site's plugins register (Abilities API, WordPress 6.9+), with their input and output schemas |
| `run_ability`             | Run one of those abilities as the site's administrator, with input checked against its schema                                |
| `scaffold`                | Start a plugin, a block (no build step), a block theme, a child theme, or PHPUnit tests for a plugin or theme                |
| `list_ai_changes`         | What this conversation, and up to two before it, changed on a site: files added, changed or deleted, and the database        |
| `undo_ai_changes`         | Put a site back the way it was when a conversation started, backing up the current state first                               |
| `preview_search_replace`  | A dry run of a search & replace across the database: the tables and columns that would change, with examples                 |
| `search_replace`          | Run it, serialized-safe, after a database checkpoint                                                                         |
| `list_cron_events`        | A site's scheduled events and schedules, and whether WP-Cron can fire on its own                                             |
| `run_cron_event`          | Run every event with a hook now (after a database checkpoint)                                                                |
| `delete_cron_event`       | Unschedule every event with a hook (after a database checkpoint)                                                             |

Claude can also read and edit a site's files directly with its own tools, using the WordPress folder
`list_sites` gives it. Sites are named by their name, address or id.

### WordPress abilities

WordPress 6.9 added the [Abilities API](https://developer.wordpress.org/apis/abilities-api/): WordPress
and plugins register what they can do (for example `core/get-site-info`, or a plugin's "create an
order"), each with a description and a JSON schema for its input and output. `list_abilities` shows a
site's abilities and `run_ability` runs one, so Claude can use what a site's plugins offer, not just
WP Dock's own tools. It runs through WP-CLI as the site's administrator, and WordPress checks the
input, the permission and the output as it would for any caller. There's no plugin to install (the
MCP Adapter plugin isn't needed). Sites on WordPress before 6.9 get a message to update.

### Scaffolding

`scaffold` creates starter code in a site and returns its folder and files, for Claude to carry on
editing:

| Kind           | What you get                                                                                                        |
| -------------- | ------------------------------------------------------------------------------------------------------------------- |
| `plugin`       | A plugin with a readme (`wp scaffold plugin`)                                                                       |
| `block`        | A plugin with one dynamic block: `block.json`, `render.php`, `style.css` and plain-JavaScript editor code, no build |
| `block_theme`  | A block theme: `theme.json`, templates for the blog, single posts and pages and 404, and header and footer parts    |
| `child_theme`  | A child theme of the theme you name, or of the active one                                                           |
| `plugin_tests` | PHPUnit tests and a GitHub Actions workflow for an existing plugin (`wp scaffold plugin-tests`)                     |
| `theme_tests`  | The same for an existing theme                                                                                      |

It never overwrites a folder that's already there, and can activate the new plugin or theme.

### Undo what an AI changed

Each AI conversation (each MCP connection) is tracked per site. The first time it names a site, WP
Dock notes every file in the WordPress folder (left out: `uploads`, caches and backup-plugin folders)
and keeps an instant copy of them (an APFS clone, which takes no extra space until a file changes).
Before its first tool call that can change the site, it also saves a database checkpoint.

The site's **Overview** then shows an **AI changes** row for each of the last three conversations
that changed files or ran a tool that can change the site. A conversation that only read the site
gets no row.
**Review…** lists the files added, changed and deleted since it started, and offers:

- **Undo all of it**: backs up the current state ("Before undoing … changes", in **Backups**), then puts
  the changed and deleted files back, removes the added ones, and rolls the database back to the
  checkpoint. If the undo was a mistake, restore that backup.
- **Keep changes**: stops tracking the conversation. Its database checkpoint stays in **Backups**.

Claude can do the same with `list_ai_changes` and `undo_ai_changes` (only when you ask it to). Claude
edits files with its own tools, so the list is everything changed in the folder since the
conversation started, whoever changed it; and rolling the database back also undoes anything else
saved since. The oldest conversation's tracking, and its checkpoint, go when a fourth starts.

### Safety

- **Your Mac only, your user only.** WP Dock listens on a Unix socket,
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
- **Off switch.** Turning off **Allow AI tools** closes the socket at once; Claude then gets "AI
  tools are turned off in WP Dock" instead of a result.

## HTTPS

Caddy serves HTTPS with its own local certificate authority, named "WP Dock Local CA". Until macOS
trusts it, browsers show a certificate warning on `https://` sites. **Trust certificate…** (in an HTTPS
site's **Settings** tab, under Environment) adds that CA to your login keychain as trusted for SSL, after a confirmation
and your macOS password. Only your Mac is affected, and only WP Dock holds the CA's private key.

To undo it, open Keychain Access → login → Certificates and delete "WP Dock Local CA - … ECC Root",
or run:

```bash
security delete-certificate -c "WP Dock Local CA" ~/Library/Keychains/login.keychain-db
```

## Troubleshooting

**macOS says WP Dock can't be opened, or that Apple couldn't verify it.**
Releases aren't notarized yet. Use **Open Anyway** in System Settings → Privacy & Security, as in
[Download and install](#download-and-install).

**The sidebar says the router isn't running because port 80 (or 443) is in use.**
Another app has the web ports, usually Local. Quit it and click **Retry**, or click
**Change ports…** and pick Alternate or Custom ports.

**A site won't start.**
The progress card on the site's page shows the step that failed. Then open the site's **Logs** tab
and check the MySQL and PHP-FPM logs. You don't need to free a site's own ports: if another app has
taken one, WP Dock picks a new one when the site starts.

**The browser shows a certificate warning on an `https://` site.**
Press **Trust certificate…** in the site's **Settings** tab once (see [HTTPS](#https)), then reload.

**A site redirects to an old address.**
WP Dock rewrites stored `*.localhost` URLs each time a site starts. If you set `home` or `siteurl`
to something else yourself, or a plugin caches it, update it with WP-CLI in the **Site shell**:
`wp search-replace 'https://old.example' 'http://mysite.localhost'`.

**An Apache site shows a 500 error.**
PHP runs as PHP-FPM, not `mod_php`, so `php_value` and `php_flag` lines in `.htaccess` cause a 500
error, as on most production hosts that use FPM. Remove them and use the PHP limits panel (the site's Settings tab) or a
`.user.ini` file in the site's `public/` folder instead.

**Emails from WordPress don't arrive.**
That's on purpose: every email goes to Mailpit. Click **Open mail inbox** in the sidebar to read
them.

**macOS asks whether `caddy` may accept incoming connections.**
That's the macOS firewall. Either answer works, because WP Dock only serves your Mac.

**Something else.**
**Help → Show WP Dock Data in Finder** opens WP Dock's data folder; the router, mail and AI tool
logs are in its `logs` folder. Please [open an issue](https://github.com/wpankit/WP-Dock/issues/new/choose)
(or use **Help → Report an Issue…**) with what you did, what happened and the relevant log lines.

## FAQ

**Is WP Dock free?**
Yes. It's open source under the GNU GPL, version 2 or later, the same license as WordPress.

**Do I need Docker, Homebrew or Xcode?**
No. Everything WP Dock runs is inside the app. Xcode's command line tools are only needed to
[build WP Dock from source](#build-from-source).

**Does it work on Intel Macs, Windows or Linux?**
Not yet. WP Dock is for Apple silicon Macs on macOS 14 or later.

**Can I run it next to Local?**
Yes. Choose **Alternate ports** (8880 and 8443) in Settings, and Local keeps ports 80 and 443.

**Does it support multisite?**
Not yet. See the [roadmap](#roadmap).

**Will my sites survive an update or a reinstall?**
Yes. Sites, databases and settings are stored outside the app (see [Where things live](#where-things-live)).

**Can other devices on my network open my sites?**
No. WP Dock only serves your own Mac.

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
 ├─ Mailpit: SMTP 127.0.0.1:11025, inbox http://127.0.0.1:18025
 └─ control socket for the AI tools (run/control.sock)
```

- **Addresses**: when the ports or a site's address change, WP Dock compares WordPress's stored
  `home` URL with the address it expects each time the site starts, and rewrites it
  (serialization-safe) if it's an out-of-date `*.localhost` address. A URL you set to anything else
  is left alone.
- **Behind the router**, PHP still sees the real scheme and client address: nginx and Apache trust
  the router's `X-Forwarded-*` headers from 127.0.0.1 only, and a `php.ini` `auto_prepend_file`
  sets `$_SERVER['HTTPS']` for HTTPS requests, so `is_ssl()` and redirects behave.
- **Process safety**: every server binds to 127.0.0.1 only and runs in its own process group, so
  stopping a site also stops the workers nginx, httpd and PHP-FPM fork. Pid files in `run/` let WP
  Dock clean up after a crash; it only stops process groups whose command line points into its own
  folders, so Local, Homebrew services and anything else are never touched. Quitting the app stops
  every server cleanly.
- **Apache**: `mod_rewrite`, `mod_headers`, `mod_expires`, `mod_deflate` and access rules
  (`Require`, `Order`/`Allow`/`Deny`) all work. PHP runs as PHP-FPM, so use `.user.ini` rather than
  `php_value` in `.htaccess`.

### Where things live

| What                                                                        | Where                                                                                 |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Sites                                                                       | `~/WP Dock Sites/<site>/` (`public/` is the WordPress root, plus `conf/` and `logs/`) |
| App data (`sites.json`, `settings.json`, `folders.json`, `blueprints.json`) | `~/Library/Application Support/WP Dock/`                                              |
| MySQL data                                                                  | `~/Library/Application Support/WP Dock/mysql/<site>/`                                 |
| Backups                                                                     | `~/Library/Application Support/WP Dock/backups/<site>/`                               |
| What AI conversations changed (file lists and clones)                       | `~/WP Dock Sites/<site>/ai-sessions/`                                                 |
| Snapshot blueprints                                                         | `~/Library/Application Support/WP Dock/blueprints/<id>/`                              |
| Downloaded PHP and MySQL versions                                           | `~/Library/Application Support/WP Dock/services/`                                     |
| `cloudflared`, for share links                                              | `~/Library/Application Support/WP Dock/cloudflared/`                                  |
| Router, Mailpit and AI tool logs                                            | `~/Library/Application Support/WP Dock/logs/`                                         |
| Site logs (PHP, FPM, web server, MySQL)                                     | `~/WP Dock Sites/<site>/logs/`                                                        |

`settings.json` holds the sites folder, the ports (`http`, `https`, `caddyAdmin`, `mailpitSmtp`,
`mailpitUi`, `siteBase`), `aiAccess`, and the menu bar switches (`menuBar`, `keepRunningInMenuBar`).
Use Settings in the app for the web ports, the menu bar and AI tools. Each site's automatic backup
plan is in `sites.json` (`autoBackup`). The internal ports are only starting points (see
[Addresses and ports](#addresses-and-ports)); edit them, or `siteBase`, in the file with the app
closed if you ever need to.

## Privacy

WP Dock has no accounts, no analytics and no telemetry. It only goes online to:

- check once a day whether a newer WP Dock is out (`api.github.com`; only the app's version is sent,
  in the User-Agent), unless you turn that off in **Settings → Check for updates**;
- check the list of WordPress versions (`api.wordpress.org`, at most once an hour) and download
  WordPress itself, through WP-CLI, when you create, import or update a site;
- check a site's plugins and themes for updates, through WP-CLI, when its Plugins tab opens, when you
  press Check again, and a few seconds after it starts (at most every six hours). WordPress asks
  `api.wordpress.org` with the names and versions of the installed plugins and themes, as wp-admin
  does, and plugins with their own updater ask their own servers. Updates are downloaded from the
  same places;
- install the plugins and theme a blueprint names, from WordPress.org (a Playground blueprint can also
  name `https://` zips and files to download, which WP Dock lists when you import it), and, when you save a site as a
  settings blueprint, ask `api.wordpress.org` which of its active plugins and theme it hosts (only
  their slugs are sent);
- download a PHP or MySQL version the first time a site needs one that isn't bundled: PHP 8.x from
  `dl.static-php.dev`, MySQL 8.x from `cdn.mysql.com`, and PHP 7.4 and MySQL 5.7, which WP Dock
  builds itself, from WP Dock's own releases on GitHub (`github.com/wpankit/WP-Dock`);
- download Cloudflare's `cloudflared` from its GitHub releases (`github.com/cloudflare/cloudflared`)
  the first time you share a site, and, while a share link is open, keep a connection to Cloudflare
  that brings the link's visitors to that site (and only to it);
- connect over SSH to the server you enter, when you check a live site's connection or pull from it.

Your sites, databases and logs stay on your Mac; a site you share is only reachable through its link
while the link is open. The AI tools only work through a local socket, and
only when you've connected an AI app yourself.

## Build from source

You need Node.js 20.19+ or 22.12+ (the repo's `.nvmrc` pins 24) and Xcode Command Line Tools
(`xcode-select --install`), which are used to compile nginx, Apache and Xdebug.

```bash
git clone https://github.com/wpankit/WP-Dock.git
cd WP-Dock
nvm use
npm install
npm run vendor   # downloads PHP, MySQL, Caddy, Mailpit, WP-CLI, Adminer; builds nginx, Apache, Xdebug
npm run dev      # starts the app in development mode
```

`npm run vendor` takes about 10 minutes the first time. Binaries go into the gitignored `vendor/`
folder and are never committed. The app runs without nginx, Apache or Xdebug: those options are just
greyed out until they're built.

To package the app as a DMG (`npm run dist:unsigned`, or `npm run dist` with a Developer ID), and for
how the bundled binaries are fetched, verified and signed, see
**[docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)**.

## Roadmap

**Installing and updating**

- Signed and notarized releases (no "Open Anyway" step)
- Auto-update
- Intel (x86_64) Macs

**Moving sites in and out**

- Push a local site to a live host over SSH: files and database, with the URLs rewritten (pulling a
  live site already works)
- Multisite (subdomain and subdirectory), including migrating multisite sites from Local
- Leave personal data on the server when pulling a live site: WooCommerce orders and customers,
  comments and user details stay behind, and one admin you pick is kept so you can log in
  ([#22](https://github.com/wpankit/WP-Dock/issues/22))

**Blueprints**

- Version 2 of WordPress Playground's blueprint format (version 1 works today)

**Debugging**

- Xdebug for PHP 8.0 (needs a non-stripped static PHP 8.0 build)

Ideas and votes are welcome in [issues](https://github.com/wpankit/WP-Dock/issues).

## Contributing

Bug reports, ideas and pull requests are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md)
first; it covers setting up the project, running a second copy of WP Dock next to your installed one,
and what to check before opening a pull request. Everyone taking part is expected to follow the
[Code of Conduct](CODE_OF_CONDUCT.md).

Found a security problem? Please report it privately, as described in [SECURITY.md](SECURITY.md),
rather than in a public issue.

## License

WP Dock is free software: you can redistribute it and/or modify it under the terms of the GNU
General Public License as published by the Free Software Foundation, either version 2 of the
License, or (at your option) any later version. See [LICENSE](LICENSE).

The app bundles PHP (PHP License), MySQL Community Server (GPLv2 with the Universal FOSS Exception),
Caddy (Apache 2.0), Mailpit (MIT), nginx (BSD-2-Clause), Apache httpd (Apache 2.0), Xdebug (Xdebug
License), WP-CLI (MIT) and Adminer (Apache 2.0 / GPLv2), all unmodified and each under its own
license. PHP 7.4 and MySQL 5.7, downloaded only when a site needs them, are built by WP Dock from
their official source code with a few small build fixes (in `scripts/build-php74.sh` and
`scripts/build-mysql57.sh`). [THIRD_PARTY_NOTICES.md](resources/THIRD_PARTY_NOTICES.md) lists them
all with their source code locations, and ships inside the app (**Help → Third-Party Licenses**).

## Acknowledgements

WP Dock stands on the work of [static-php-cli](https://github.com/crazywhalecc/static-php-cli),
[Caddy](https://caddyserver.com), [Mailpit](https://mailpit.axllent.org),
[WP-CLI](https://wp-cli.org), [Adminer](https://www.adminer.org), [Xdebug](https://xdebug.org),
[nginx](https://nginx.org), the [Apache HTTP Server](https://httpd.apache.org),
[MySQL](https://www.mysql.com) and [Electron](https://www.electronjs.org). The open-source
[WordPress Studio](https://github.com/Automattic/studio) was a helpful reference.

WordPress is a trademark of the WordPress Foundation. Local is a product of WP Engine. WP Dock is an
independent project and isn't affiliated with or endorsed by the WordPress Foundation, Automattic or
WP Engine.
