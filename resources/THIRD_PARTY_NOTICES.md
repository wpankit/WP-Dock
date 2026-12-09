# Third-party software in WP Dock

WP Dock itself is free software under the GNU General Public License, version 2 or later. Its
license is installed as `WP Dock.app/Contents/Resources/LICENSE.txt`, and its source code is at
https://github.com/wpankit/WP-Dock.

WP Dock bundles the open-source programs below, unmodified, in `Contents/Resources/vendor`.
Each one stays under its own license. This file is installed as
`WP Dock.app/Contents/Resources/THIRD_PARTY_NOTICES.md` (Help → Third-Party Licenses).

Other PHP and MySQL versions are downloaded from the same sources when you first pick
them, into `~/Library/Application Support/WP Dock/services`. The exceptions are PHP 7.4 and
MySQL 5.7, which nobody publishes for Apple Silicon: WP Dock builds them from their official
source code with `scripts/build-php74.sh` and `scripts/build-mysql57.sh` (in WP Dock's own
repository) and downloads them from WP Dock's GitHub releases. WordPress itself is downloaded
from wordpress.org when you create a site; it is not part of WP Dock.

| Component | Version | License | Source |
|---|---|---|---|
| PHP (static build by static-php-cli) | 8.3; 8.0–8.5 on demand | PHP License 3.01; the libraries built into it keep their own licenses (OpenSSL: Apache-2.0, libxml2: MIT, ICU: Unicode, curl: curl, and others) | https://www.php.net/downloads, https://github.com/crazywhalecc/static-php-cli (MIT) |
| MySQL Community Server | 8.4; 8.0 on demand | GPL-2.0 with the Universal FOSS Exception | https://dev.mysql.com/downloads/mysql/ (choose "Source Code"), https://github.com/mysql/mysql-server |
| PHP 7.4 (built by WP Dock) | 7.4.33 on demand | PHP License 3.01; built in, each under its own license: OpenSSL 3.5 (Apache-2.0), ICU 74 (Unicode-3.0), libpng (libpng-2.0), libjpeg-turbo (IJG and BSD-3-Clause), libwebp (BSD-3-Clause), FreeType (FreeType License), libzip (BSD-3-Clause), libsodium (ISC), Oniguruma (BSD-2-Clause). Their texts are in the download's `licenses/` folder | https://www.php.net/releases/#7.4.33, `scripts/build-php74.sh` |
| Xdebug (for PHP 7.4) | 3.1.6 on demand | Xdebug License 1.02 | https://xdebug.org/download/historical |
| MySQL Community Server 5.7 (built by WP Dock) | 5.7.44 on demand | GPL-2.0 with the Universal FOSS Exception; built in: OpenSSL 3.5 (Apache-2.0) and the libraries in MySQL's own source tree, such as Boost (BSL-1.0), listed in its `LICENSE` | https://downloads.mysql.com/archives/community/ (5.7.44, "Source Code", the `mysql-boost` archive), `scripts/build-mysql57.sh` |
| Caddy | 2.11 | Apache-2.0 | https://github.com/caddyserver/caddy |
| Mailpit | 1.34 | MIT | https://github.com/axllent/mailpit |
| nginx | 1.30 | BSD-2-Clause | https://nginx.org/en/download.html |
| Apache HTTP Server, APR, APR-util | 2.4.71, 1.7.6, 1.6.6 | Apache-2.0 | https://httpd.apache.org/download.cgi, https://apr.apache.org/download.cgi |
| PCRE2 (in nginx and Apache) | 10.49 | BSD-3-Clause with the PCRE2 exception | https://github.com/PCRE2Project/pcre2 |
| zlib (in nginx) | 1.4 | zlib | https://zlib.net |
| Expat (in Apache) | 2.11.0 | MIT | https://github.com/libexpat/libexpat |
| Xdebug | 3.5.3 | Xdebug License 1.03 | https://xdebug.org/download |
| WP-CLI | 3.0 | MIT | https://github.com/wp-cli/wp-cli |
| Adminer | 6.3 | Apache-2.0 or GPL-2.0 | https://www.adminer.org |
| Electron (with Chromium and Node.js) | 45 | MIT; Chromium's licenses are in `Contents/Resources/LICENSES.chromium.html` | https://github.com/electron/electron |
| React, React DOM | 19 | MIT | https://github.com/facebook/react |

## MySQL source code

MySQL is distributed under the GNU General Public License, version 2. The 8.4 and 8.0 binaries
in WP Dock are Oracle's own macOS builds, unchanged. Their complete corresponding source code is
published by Oracle at the addresses above, for the exact version shown in
`vendor/mysql/<version>/README`. The full license text ships next to the binaries in
`vendor/mysql/<version>/LICENSE`.

The MySQL 5.7 binaries are built by WP Dock from Oracle's `mysql-boost-5.7.44.tar.gz`. To build
with a current macOS SDK, `scripts/build-mysql57.sh` makes two small source changes: one line of
the bundled zlib (`zutil.h`), and fixed underlying types for four enums in the bundled Boost
headers. The script, with those changes, is part of WP Dock's source code; Oracle's source
archive is published at the address above and attached to the same WP Dock release as the
binaries. The `SOURCE` file next to the binaries names the archive and its SHA-256, and the
license text ships next to them in `services/mysql/5.7/LICENSE`.

The PHP 7.4 build likewise changes PHP's source in two small ways, both in
`scripts/build-php74.sh`: configure links `-lc++` instead of `-lstdc++`, and the
`OPENSSL_SSLV23_PADDING` constant (gone from OpenSSL 3) is only defined where OpenSSL has it,
as in PHP 8.
