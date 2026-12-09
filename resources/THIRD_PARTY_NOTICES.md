# Third-party software in WP Dock

WP Dock itself is free software under the GNU General Public License, version 2 or later. Its
license is installed as `WP Dock.app/Contents/Resources/LICENSE.txt`, and its source code is at
https://github.com/wpankit/WP-Dock.

WP Dock bundles the open-source programs below, unmodified, in `Contents/Resources/vendor`.
Each one stays under its own license. This file is installed as
`WP Dock.app/Contents/Resources/THIRD_PARTY_NOTICES.md` (Help → Third-Party Licenses).

Other PHP and MySQL versions are downloaded from the same sources when you first pick
them, into `~/Library/Application Support/WP Dock/services`. WordPress itself is downloaded
from wordpress.org when you create a site; it is not part of WP Dock.

| Component | Version | License | Source |
|---|---|---|---|
| PHP (static build by static-php-cli) | 8.3; 8.0–8.5 on demand | PHP License 3.01; the libraries built into it keep their own licenses (OpenSSL: Apache-2.0, libxml2: MIT, ICU: Unicode, curl: curl, and others) | https://www.php.net/downloads, https://github.com/crazywhalecc/static-php-cli (MIT) |
| MySQL Community Server | 8.4; 8.0 on demand | GPL-2.0 with the Universal FOSS Exception | https://dev.mysql.com/downloads/mysql/ (choose "Source Code"), https://github.com/mysql/mysql-server |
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

MySQL is distributed under the GNU General Public License, version 2. The binaries in WP Dock
are Oracle's own macOS builds, unchanged. Their complete corresponding source code is published
by Oracle at the addresses above, for the exact version shown in `vendor/mysql/<version>/README`.
The full license text ships next to the binaries in `vendor/mysql/<version>/LICENSE`.
