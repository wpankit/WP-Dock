# Changelog

All notable changes to WP Dock are listed here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and WP Dock uses
[semantic versioning](https://semver.org/).

## [Unreleased]

### Added

- WP Dock is now open source under the GNU GPL, version 2 or later.
- **Help → WP Dock on GitHub** and **Help → Report an Issue…** menu items.
- **PHP 7.4** (with Xdebug 3.1) and **MySQL 5.7** for older sites, downloaded the first time a site
  needs them. WP Dock builds both from source for Apple silicon. Sites migrated from Local on PHP
  7.4 or MySQL 5.7 now keep those versions instead of moving to PHP 8.0 and MySQL 8.0.
- Switching a site down to MySQL 5.7 rewrites MySQL 8's `utf8mb4_0900_*` collations in the dump.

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

[Unreleased]: https://github.com/wpankit/WP-Dock/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/wpankit/WP-Dock/releases/tag/v0.1.0
