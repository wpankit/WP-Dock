#!/usr/bin/env bash
# Builds self-contained nginx and Apache httpd binaries for WP Dock (macOS arm64)
# from official source tarballs, and installs them into ./vendor (gitignored):
#
#   vendor/nginx/nginx                  nginx binary (PCRE2 + zlib compiled in)
#   vendor/nginx/{mime.types,fastcgi_params}
#   vendor/nginx/site.conf.example      per-site config template
#   vendor/apache/bin/httpd             httpd binary (APR, APR-util, expat, PCRE2 and
#                                       all modules linked statically, MPM event)
#   vendor/apache/conf/mime.types
#   vendor/apache/site.conf.example     per-site config template
#   vendor/{nginx,apache}/BUILD_INFO    pinned versions the binary was built from
#
# Both binaries link only macOS system libraries and carry no usable compile-time
# paths: the app always runs them with explicit paths
#   nginx -p <prefix> -c <abs conf> -e <abs error log>
#   httpd -d <server root> -f <abs conf> -DFOREGROUND
#
# Usage:
#   scripts/build-webservers.sh              # build whatever is missing or out of date
#   scripts/build-webservers.sh nginx        # only nginx (or: apache)
#   scripts/build-webservers.sh --force      # rebuild even if vendor/ is up to date
#   scripts/build-webservers.sh --clean      # wipe the scratch build dir first (keeps downloads)
#
# Scratch dir: $WPDOCK_BUILD_DIR, default $TMPDIR/wp-dock-webservers-build.
set -euo pipefail

# ---------------------------------------------------------------------------
# Pinned versions. SHA-256 values are the published ones (Apache .sha256 files,
# zlib.net) or, where only a PGP signature is published (nginx, PCRE2, expat),
# the hash of the tarball whose signature was verified against the release
# manager's key when the pin was bumped.
# ---------------------------------------------------------------------------
NGINX_VERSION=1.30.8
NGINX_SHA256=f867314ada32e717b949930859656c48a72dc6657aec598db58af2f98a40e1c1

HTTPD_VERSION=2.4.71
HTTPD_SHA256=6b0433674ded858d2ac01e95345935ce127d5d287471762f0a7f10f4969cbfe8

APR_VERSION=1.7.6
APR_SHA256=6a10e7f7430510600af25fabf466e1df61aaae910bf1dc5d10c44a4433ccc81d

APR_UTIL_VERSION=1.6.6
APR_UTIL_SHA256=acd5f38440eda830e40c4fe35c2a6b8119493cfdba9c9d73d985c317beb4e4f8

PCRE2_VERSION=10.49
PCRE2_SHA256=929f0b20e62879252a15886b06c89f1edef61a363cbd5826fb041080a5e557ae

ZLIB_VERSION=1.4
ZLIB_SHA256=02dd159783677a749c04adbdd02b55b8a2bcc7e054f51b76b549199a916ad584

EXPAT_VERSION=2.11.0
EXPAT_SHA256=b3e3fcbb629e4d357a9cc0af5b146b85959bcf1cefe87e529d2c0a9234be737f

MACOS_MIN=14.0
ARCH=arm64

# Modules compiled statically into httpd (no DSOs are built). access_compat keeps
# the 2.2-style "Order deny,allow" / "Deny from all" lines many WordPress plugins
# write into .htaccess files working (without it those directories return 500).
APACHE_STATIC_MODULES="authz_core authz_host authn_core access_compat mime dir rewrite proxy proxy_fcgi headers expires setenvif env alias log_config unixd deflate filter version remoteip"

# Compile-time prefixes point at a root-owned, always-empty directory so nothing can
# ever be read from or written to them; the app always passes explicit paths.
NGINX_PREFIX=/var/empty/wp-dock/nginx
HTTPD_PREFIX=/var/empty/wp-dock/apache

# Bump when a build recipe changes in a way that should force a rebuild.
NGINX_RECIPE_REV=1
APACHE_RECIPE_REV=2

# ---------------------------------------------------------------------------

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VENDOR="$ROOT/vendor"
BUILD_DIR="${WPDOCK_BUILD_DIR:-${TMPDIR:-/tmp}}"
BUILD_DIR="${BUILD_DIR%/}"
[ -n "${WPDOCK_BUILD_DIR:-}" ] || BUILD_DIR="$BUILD_DIR/wp-dock-webservers-build"
DL_DIR="$BUILD_DIR/downloads"
SRC_DIR="$BUILD_DIR/src"
DEPS_DIR="$BUILD_DIR/apache-deps"
STAGE_DIR="$BUILD_DIR/stage"
LOG_DIR="$BUILD_DIR/logs"

FORCE=0
CLEAN=0
WANT_NGINX=0
WANT_APACHE=0
for arg in "$@"; do
  case "$arg" in
    --force) FORCE=1 ;;
    --clean) CLEAN=1 ;;
    nginx) WANT_NGINX=1 ;;
    apache | httpd) WANT_APACHE=1 ;;
    -h | --help)
      sed -n '2,/^set -euo/p' "${BASH_SOURCE[0]}" | sed '$d; s/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "unknown argument: $arg (try --help)" >&2
      exit 2
      ;;
  esac
done
if [ "$WANT_NGINX" = 0 ] && [ "$WANT_APACHE" = 0 ]; then
  WANT_NGINX=1
  WANT_APACHE=1
fi

if [ "$(uname -s)" != Darwin ] || [ "$(uname -m)" != arm64 ]; then
  echo "This script builds macOS arm64 binaries and must run on an Apple Silicon Mac." >&2
  exit 1
fi

# --- Hermetic-ish toolchain environment -------------------------------------
# Keep Homebrew/MacPorts (which may ship apr, pcre2, openssl, pkg-config...) out of
# configure's sight so nothing links against a non-system library.
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
unset CPATH C_INCLUDE_PATH CPLUS_INCLUDE_PATH OBJC_INCLUDE_PATH LIBRARY_PATH \
  PKG_CONFIG PKG_CONFIG_PATH PKG_CONFIG_LIBDIR CFLAGS CPPFLAGS CXXFLAGS LDFLAGS LIBS \
  CC CXX CPP LD AR RANLIB DYLD_LIBRARY_PATH DYLD_FALLBACK_LIBRARY_PATH \
  DYLD_INSERT_LIBRARIES MAKEFLAGS MFLAGS ACLOCAL_PATH 2>/dev/null || true
export MACOSX_DEPLOYMENT_TARGET="$MACOS_MIN"
SDKROOT="$(xcrun --sdk macosx --show-sdk-path)"
export SDKROOT
export CC=clang
ARCH_FLAGS="-arch $ARCH -mmacosx-version-min=$MACOS_MIN"
OPT_CFLAGS="-O2 $ARCH_FLAGS"
JOBS="$(sysctl -n hw.ncpu)"

log() { printf '==> %s\n' "$*"; }
step() { printf '    %s\n' "$*"; }
die() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

# in_dir <dir> <log-name> <cmd...>: run a command in <dir>, output to a log file.
in_dir() {
  local dir="$1" name="$2"
  shift 2
  step "$name"
  if ! (cd "$dir" && "$@") >>"$LOG_DIR/$name.log" 2>&1; then
    echo "---- last lines of $LOG_DIR/$name.log ----" >&2
    tail -n 40 "$LOG_DIR/$name.log" >&2
    die "$name failed (full log: $LOG_DIR/$name.log)"
  fi
}

sha256_of() { shasum -a 256 "$1" | awk '{print $1}'; }

# fetch <file> <sha256> <url>...: download into $DL_DIR (cached), verify the pin.
fetch() {
  local file="$1" sum="$2"
  shift 2
  local dest="$DL_DIR/$file"
  if [ -f "$dest" ] && [ "$(sha256_of "$dest")" = "$sum" ]; then
    step "$file (cached, sha256 ok)"
    return 0
  fi
  rm -f "$dest" "$dest.part"
  local url
  for url in "$@"; do
    step "download $url"
    if curl -fL --retry 3 --retry-delay 2 --connect-timeout 20 -s -S -o "$dest.part" "$url"; then
      local got
      got="$(sha256_of "$dest.part")"
      if [ "$got" = "$sum" ]; then
        mv "$dest.part" "$dest"
        step "$file sha256 ok"
        return 0
      fi
      rm -f "$dest.part"
      die "$file: SHA-256 mismatch from $url (expected $sum, got $got)"
    fi
  done
  die "could not download $file"
}

# verify_published <file> <checksum-url>...: cross-check against the checksum
# file the project publishes next to the tarball (Apache .sha256 files).
verify_published() {
  local file="$1"
  shift
  local url published
  for url in "$@"; do
    if published="$(curl -fsSL --retry 2 --connect-timeout 20 "$url" 2>/dev/null)"; then
      published="$(printf '%s' "$published" | awk '{print tolower($1); exit}')"
      [ "$published" = "$(sha256_of "$DL_DIR/$file")" ] ||
        die "$file does not match published checksum at $url"
      step "$file matches published $(basename "$url")"
      return 0
    fi
  done
  echo "    warning: could not fetch a published checksum for $file; relying on the pinned SHA-256" >&2
}

# extract <name>.tar.gz <into-dir>: fresh extraction (previous copy removed); every
# tarball used here unpacks into a single <name>/ directory.
extract() {
  local tarball="$DL_DIR/$1" into="$2"
  local top="${1%.tar.gz}"
  mkdir -p "$into"
  rm -rf "${into:?}/$top"
  tar -xzf "$tarball" -C "$into"
  [ -d "$into/$top" ] || die "$1 did not unpack into $top/"
  printf '%s\n' "$into/$top"
}

# check_binary <path>: arm64 only, system libraries only, deployment target, signature.
check_binary() {
  local bin="$1"
  local archs
  archs="$(lipo -archs "$bin")"
  [ "$archs" = "$ARCH" ] || die "$bin: unexpected architectures '$archs'"
  local bad
  bad="$(otool -L "$bin" | tail -n +2 | awk '{print $1}' | grep -vE '^(/usr/lib/|/System/)' || true)"
  [ -z "$bad" ] || die "$bin links non-system libraries: $bad"
  local minos
  minos="$(otool -l "$bin" | awk '/LC_BUILD_VERSION/{f=1} f && $1=="minos" && !d {print $2; d=1}')"
  [ "$minos" = "$MACOS_MIN" ] || die "$bin: minos is '$minos', expected $MACOS_MIN"
  codesign --verify "$bin" 2>/dev/null || die "$bin: invalid code signature"
}

# finalize_binary <path>: strip local/debug symbols (keep globals so dynamic modules
# could still bind to them) and re-apply the ad-hoc signature arm64 requires.
finalize_binary() {
  strip -S -x "$1" 2>/dev/null
  codesign --force --sign - "$1" >/dev/null 2>&1
}

# install_tree <stage-dir> <vendor-dir>: swap a staged tree into vendor/ in one step.
install_tree() {
  local stage="$1" dest="$2"
  rm -rf "$dest.new" "$dest.old"
  cp -R "$stage" "$dest.new"
  [ ! -e "$dest" ] || mv "$dest" "$dest.old"
  mv "$dest.new" "$dest"
  rm -rf "$dest.old"
}

is_current() { # is_current <build-info-file> <expected-stamp>
  [ "$FORCE" = 0 ] && [ -f "$1" ] && [ "$(head -n 1 "$1")" = "$2" ]
}

write_build_info() { # write_build_info <file> <stamp> <extra lines...>
  local file="$1" stamp="$2"
  shift 2
  {
    printf '%s\n' "$stamp"
    printf '%s\n' "$@"
    printf 'macos_min=%s arch=%s\n' "$MACOS_MIN" "$ARCH"
    printf 'built=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  } >"$file"
}

# ---------------------------------------------------------------------------
# Config templates (also rewritten when the binaries are already up to date).
# Placeholders: {{ROOT}} docroot, {{PORT}} HTTP port (bound on 127.0.0.1 only),
# {{FPM_PORT}} PHP-FPM TCP port, {{LOGS}} writable log dir, {{TMP}} writable
# per-site runtime dir, {{SERVER_ROOT}} vendor/nginx or vendor/apache.
# ---------------------------------------------------------------------------
write_nginx_template() {
  cat >"$1" <<'EOF'
# WP Dock - per-site nginx config template.
#
# Placeholders: {{ROOT}} docroot, {{PORT}} HTTP port (127.0.0.1 only), {{FPM_PORT}}
# PHP-FPM port, {{LOGS}} writable log dir, {{TMP}} writable runtime dir (pid + temp
# files), {{SERVER_ROOT}} the vendor/nginx dir (mime.types, fastcgi_params).
#
# Start (foreground, master + 1 worker):
#   nginx -p {{TMP}}/ -c <this file> -e {{LOGS}}/nginx-error.log
# Check syntax: same with -t.
# Stop: SIGQUIT = graceful (finish in-flight requests), SIGTERM/SIGINT = fast.
# Reload config: SIGHUP. Reopen logs: SIGUSR1.

daemon off;
master_process on;
worker_processes 1;
worker_rlimit_nofile 4096;
pid "{{TMP}}/nginx.pid";
error_log "{{LOGS}}/nginx-error.log" warn;

events {
    worker_connections 1024;
}

http {
    include "{{SERVER_ROOT}}/mime.types";
    default_type application/octet-stream;

    access_log "{{LOGS}}/nginx-access.log";

    # Temp dirs must be writable (nginx creates them on start).
    client_body_temp_path "{{TMP}}/client_body";
    proxy_temp_path "{{TMP}}/proxy";
    fastcgi_temp_path "{{TMP}}/fastcgi";

    sendfile on;
    tcp_nopush on;
    keepalive_timeout 65;
    server_tokens off;

    # No upload limit at the web server; PHP's post_max_size/upload_max_filesize apply.
    client_max_body_size 0;
    client_body_buffer_size 128k;

    gzip on;
    gzip_vary on;
    gzip_proxied any;
    gzip_comp_level 5;
    gzip_types text/plain text/css text/xml application/json application/javascript
               application/xml application/rss+xml application/atom+xml image/svg+xml;

    # TLS is terminated by Caddy on loopback; trust its X-Forwarded-* headers.
    set_real_ip_from 127.0.0.1;
    set_real_ip_from ::1;
    real_ip_header X-Forwarded-For;

    map $http_x_forwarded_proto $wpdock_https {
        default "";
        https   on;
    }

    server {
        listen 127.0.0.1:{{PORT}};
        server_name _;
        root "{{ROOT}}";
        index index.php index.html index.htm;

        location / {
            try_files $uri $uri/ /index.php?$args;
        }

        location ~ /\.ht {
            deny all;
        }

        location ~ \.php$ {
            try_files $uri =404;
            include "{{SERVER_ROOT}}/fastcgi_params";
            fastcgi_param SCRIPT_FILENAME $document_root$fastcgi_script_name;
            fastcgi_param HTTPS $wpdock_https if_not_empty;
            fastcgi_pass 127.0.0.1:{{FPM_PORT}};
            fastcgi_read_timeout 300s;
            fastcgi_buffers 16 16k;
            fastcgi_buffer_size 32k;
        }
    }
}
EOF
}

write_apache_template() {
  cat >"$1" <<'EOF'
# WP Dock - per-site Apache httpd config template (MPM event, PHP via proxy_fcgi).
#
# Placeholders: {{ROOT}} docroot, {{PORT}} HTTP port (127.0.0.1 only), {{FPM_PORT}}
# PHP-FPM port, {{LOGS}} writable log dir, {{TMP}} writable runtime dir (pid, mutex
# files), {{SERVER_ROOT}} the vendor/apache dir (conf/mime.types).
#
# Start (foreground):
#   httpd -d {{SERVER_ROOT}} -f <this file> -DFOREGROUND
# Check syntax: httpd -d ... -f ... -t
# Stop: SIGTERM = stop now (in-flight requests are cut), SIGWINCH = graceful stop.
# Restart: SIGHUP (hard), SIGUSR1 (graceful). Runs fine as a non-root user.

ServerRoot "{{SERVER_ROOT}}"
Listen 127.0.0.1:{{PORT}}
ServerName 127.0.0.1
ServerTokens Prod
ServerSignature Off

PidFile "{{TMP}}/httpd.pid"
DefaultRuntimeDir "{{TMP}}"
Mutex "file:{{TMP}}" default

ErrorLog "{{LOGS}}/apache-error.log"
LogLevel warn
LogFormat "%h %l %u %t \"%r\" %>s %b \"%{Referer}i\" \"%{User-Agent}i\"" combined
CustomLog "{{LOGS}}/apache-access.log" combined

TypesConfig "{{SERVER_ROOT}}/conf/mime.types"

<IfModule mpm_event_module>
    StartServers            1
    ServerLimit             4
    ThreadsPerChild         16
    MinSpareThreads         8
    MaxSpareThreads         32
    MaxRequestWorkers       64
    MaxConnectionsPerChild  0
</IfModule>

Timeout 300
ProxyTimeout 300
KeepAlive On
# No upload limit at the web server; PHP's post_max_size/upload_max_filesize apply.
LimitRequestBody 0

# TLS is terminated by Caddy on loopback; trust its X-Forwarded-* headers.
RemoteIPHeader X-Forwarded-For
RemoteIPInternalProxy 127.0.0.1 ::1
SetEnvIf X-Forwarded-Proto https HTTPS=on

DocumentRoot "{{ROOT}}"
DirectoryIndex index.php index.html index.htm

<Directory />
    Options FollowSymLinks
    AllowOverride None
    Require all denied
</Directory>

<Directory "{{ROOT}}">
    Options FollowSymLinks
    AllowOverride All
    Require all granted
    # Pass the Authorization header to PHP (REST API application passwords).
    CGIPassAuth On
</Directory>

<Files ".ht*">
    Require all denied
</Files>

<FilesMatch "\.php$">
    <If "-f %{REQUEST_FILENAME}">
        SetHandler "proxy:fcgi://127.0.0.1:{{FPM_PORT}}"
    </If>
</FilesMatch>

AddOutputFilterByType DEFLATE text/html text/plain text/css text/xml application/json application/javascript application/xml application/rss+xml application/atom+xml image/svg+xml
EOF
}

# ---------------------------------------------------------------------------
# nginx
# ---------------------------------------------------------------------------
build_nginx() {
  local stamp="nginx-$NGINX_VERSION pcre2-$PCRE2_VERSION zlib-$ZLIB_VERSION macos-$MACOS_MIN rev-$NGINX_RECIPE_REV"
  local dest="$VENDOR/nginx"
  if is_current "$dest/BUILD_INFO" "$stamp" && [ -x "$dest/nginx" ]; then
    log "nginx $NGINX_VERSION already built (use --force to rebuild)"
    write_nginx_template "$dest/site.conf.example"
    return 0
  fi

  log "nginx $NGINX_VERSION (PCRE2 $PCRE2_VERSION, zlib $ZLIB_VERSION)"
  fetch "nginx-$NGINX_VERSION.tar.gz" "$NGINX_SHA256" \
    "https://nginx.org/download/nginx-$NGINX_VERSION.tar.gz"
  fetch "pcre2-$PCRE2_VERSION.tar.gz" "$PCRE2_SHA256" \
    "https://github.com/PCRE2Project/pcre2/releases/download/pcre2-$PCRE2_VERSION/pcre2-$PCRE2_VERSION.tar.gz"
  fetch "zlib-$ZLIB_VERSION.tar.gz" "$ZLIB_SHA256" \
    "https://zlib.net/zlib-$ZLIB_VERSION.tar.gz" \
    "https://zlib.net/fossils/zlib-$ZLIB_VERSION.tar.gz" \
    "https://github.com/madler/zlib/releases/download/v$ZLIB_VERSION/zlib-$ZLIB_VERSION.tar.gz"

  local work="$SRC_DIR/nginx"
  rm -rf "$work"
  local nginx_src pcre_src zlib_src
  nginx_src="$(extract "nginx-$NGINX_VERSION.tar.gz" "$work")"
  pcre_src="$(extract "pcre2-$PCRE2_VERSION.tar.gz" "$work")"
  zlib_src="$(extract "zlib-$ZLIB_VERSION.tar.gz" "$work")"

  # --error-log-path=stderr: before the config is read nginx logs to stderr instead
  # of a compile-time file (the app passes -e anyway). All other default paths are
  # relative to the -p prefix. PCRE2 JIT is left out so the binary keeps working
  # under a hardened runtime without the allow-jit entitlement.
  in_dir "$nginx_src" nginx-configure ./configure \
    --prefix="$NGINX_PREFIX" \
    --error-log-path=stderr \
    --with-cc=clang \
    --with-cc-opt="$OPT_CFLAGS" \
    --with-ld-opt="$ARCH_FLAGS" \
    --with-pcre="$pcre_src" \
    --with-pcre-opt="$OPT_CFLAGS" \
    --with-zlib="$zlib_src" \
    --with-zlib-opt="$OPT_CFLAGS" \
    --with-http_realip_module \
    --without-http_uwsgi_module \
    --without-http_scgi_module \
    --without-http_grpc_module \
    --without-http_memcached_module
  in_dir "$nginx_src" nginx-make make -j"$JOBS"

  local stage="$STAGE_DIR/nginx"
  rm -rf "$stage"
  mkdir -p "$stage"
  cp "$nginx_src/objs/nginx" "$stage/nginx"
  cp "$nginx_src/conf/mime.types" "$nginx_src/conf/fastcgi_params" "$stage/"
  finalize_binary "$stage/nginx"
  check_binary "$stage/nginx"
  local out
  out="$("$stage/nginx" -h 2>&1)"
  [[ "$out" == *"-e filename"* ]] || die "nginx build does not support -e"
  out="$("$stage/nginx" -V 2>&1)"
  [[ "$out" == *"nginx/$NGINX_VERSION"* ]] || die "nginx -V does not report $NGINX_VERSION"
  write_nginx_template "$stage/site.conf.example"
  write_build_info "$stage/BUILD_INFO" "$stamp" \
    "nginx=$NGINX_VERSION" "pcre2=$PCRE2_VERSION" "zlib=$ZLIB_VERSION"

  install_tree "$stage" "$dest"
  log "installed $dest/nginx ($(du -h "$dest/nginx" | awk '{print $1}'))"
}

# ---------------------------------------------------------------------------
# Apache httpd
# ---------------------------------------------------------------------------
build_apache() {
  local stamp="httpd-$HTTPD_VERSION apr-$APR_VERSION apr-util-$APR_UTIL_VERSION pcre2-$PCRE2_VERSION expat-$EXPAT_VERSION macos-$MACOS_MIN rev-$APACHE_RECIPE_REV"
  local dest="$VENDOR/apache"
  if is_current "$dest/BUILD_INFO" "$stamp" && [ -x "$dest/bin/httpd" ]; then
    log "Apache httpd $HTTPD_VERSION already built (use --force to rebuild)"
    write_apache_template "$dest/site.conf.example"
    return 0
  fi

  log "Apache httpd $HTTPD_VERSION (APR $APR_VERSION, APR-util $APR_UTIL_VERSION, PCRE2 $PCRE2_VERSION, expat $EXPAT_VERSION)"
  local apache_dl=https://downloads.apache.org apache_archive=https://archive.apache.org/dist
  fetch "httpd-$HTTPD_VERSION.tar.gz" "$HTTPD_SHA256" \
    "$apache_dl/httpd/httpd-$HTTPD_VERSION.tar.gz" "$apache_archive/httpd/httpd-$HTTPD_VERSION.tar.gz"
  verify_published "httpd-$HTTPD_VERSION.tar.gz" \
    "$apache_dl/httpd/httpd-$HTTPD_VERSION.tar.gz.sha256" "$apache_archive/httpd/httpd-$HTTPD_VERSION.tar.gz.sha256"
  fetch "apr-$APR_VERSION.tar.gz" "$APR_SHA256" \
    "$apache_dl/apr/apr-$APR_VERSION.tar.gz" "$apache_archive/apr/apr-$APR_VERSION.tar.gz"
  verify_published "apr-$APR_VERSION.tar.gz" \
    "$apache_dl/apr/apr-$APR_VERSION.tar.gz.sha256" "$apache_archive/apr/apr-$APR_VERSION.tar.gz.sha256"
  fetch "apr-util-$APR_UTIL_VERSION.tar.gz" "$APR_UTIL_SHA256" \
    "$apache_dl/apr/apr-util-$APR_UTIL_VERSION.tar.gz" "$apache_archive/apr/apr-util-$APR_UTIL_VERSION.tar.gz"
  verify_published "apr-util-$APR_UTIL_VERSION.tar.gz" \
    "$apache_dl/apr/apr-util-$APR_UTIL_VERSION.tar.gz.sha256" "$apache_archive/apr/apr-util-$APR_UTIL_VERSION.tar.gz.sha256"
  fetch "pcre2-$PCRE2_VERSION.tar.gz" "$PCRE2_SHA256" \
    "https://github.com/PCRE2Project/pcre2/releases/download/pcre2-$PCRE2_VERSION/pcre2-$PCRE2_VERSION.tar.gz"
  fetch "expat-$EXPAT_VERSION.tar.gz" "$EXPAT_SHA256" \
    "https://github.com/libexpat/libexpat/releases/download/R_${EXPAT_VERSION//./_}/expat-$EXPAT_VERSION.tar.gz"

  local work="$SRC_DIR/apache"
  rm -rf "$work" "$DEPS_DIR"
  mkdir -p "$DEPS_DIR"
  local src
  export CFLAGS="$OPT_CFLAGS" LDFLAGS="$ARCH_FLAGS"

  # expat (static) - XML parser APR-util requires; 1.6.x no longer bundles it.
  src="$(extract "expat-$EXPAT_VERSION.tar.gz" "$work")"
  in_dir "$src" expat-configure ./configure --prefix="$DEPS_DIR" \
    --disable-shared --enable-static \
    --without-docbook --without-xmlwf --without-examples --without-tests
  in_dir "$src" expat-make make -j"$JOBS" install

  # PCRE2 (static, 8-bit only, no JIT - see the nginx note above).
  src="$(extract "pcre2-$PCRE2_VERSION.tar.gz" "$work")"
  in_dir "$src" pcre2-configure ./configure --prefix="$DEPS_DIR" \
    --disable-shared --enable-static --disable-jit \
    --disable-pcre2grep-libz --disable-pcre2grep-libbz2 \
    --disable-pcre2test-libedit --disable-pcre2test-libreadline
  in_dir "$src" pcre2-make make -j"$JOBS" install

  # APR (static).
  src="$(extract "apr-$APR_VERSION.tar.gz" "$work")"
  in_dir "$src" apr-configure ./configure --prefix="$DEPS_DIR" \
    --disable-shared --enable-static --enable-threads
  in_dir "$src" apr-make make -j"$JOBS"
  in_dir "$src" apr-install make install

  # APR-util (static, built with APR's static-only libtool). Every optional driver
  # is disabled so nothing outside the macOS SDK (openssl, ldap, db, sqlite...)
  # can be picked up; DSO driver loading is off so no compile-time libdir is used.
  src="$(extract "apr-util-$APR_UTIL_VERSION.tar.gz" "$work")"
  in_dir "$src" apr-util-configure ./configure --prefix="$DEPS_DIR" \
    --with-apr="$DEPS_DIR" --with-expat="$DEPS_DIR" \
    --disable-util-dso \
    --without-crypto --without-openssl --without-nss --without-commoncrypto \
    --without-ldap --without-pgsql --without-mysql --without-sqlite2 --without-sqlite3 \
    --without-oracle --without-freetds --without-odbc \
    --without-berkeley-db --without-gdbm --without-ndbm --with-dbm=sdbm
  in_dir "$src" apr-util-make make -j"$JOBS"
  in_dir "$src" apr-util-install make install

  for lib in libapr-1 libaprutil-1 libexpat libpcre2-8; do
    [ -f "$DEPS_DIR/lib/$lib.a" ] || die "$lib.a was not built"
    if ls "$DEPS_DIR/lib/$lib".*dylib >/dev/null 2>&1; then die "$lib was built as a dylib"; fi
  done

  # httpd: MPM event and the module list compiled in statically (mod_proxy would
  # otherwise drag in all its sub-modules: ajp, ftp, balancer...). mod_deflate links
  # the system zlib (/usr/lib/libz.1.dylib); httpd's configure only looks for
  # /usr/include/zlib.h (which lives in the SDK on modern macOS), so tell it zlib is
  # in the default search path rather than adding -L/rpath flags.
  local httpd_src
  httpd_src="$(extract "httpd-$HTTPD_VERSION.tar.gz" "$work")"
  in_dir "$httpd_src" httpd-configure env ap_cv_zlib=/usr ./configure \
    --prefix="$HTTPD_PREFIX" \
    --with-apr="$DEPS_DIR/bin/apr-1-config" \
    --with-apr-util="$DEPS_DIR/bin/apu-1-config" \
    --with-pcre="$DEPS_DIR/bin/pcre2-config" \
    --with-mpm=event \
    --enable-modules=none \
    --enable-mods-static="$APACHE_STATIC_MODULES" \
    --disable-proxy-connect --disable-proxy-ftp --disable-proxy-http \
    --disable-proxy-scgi --disable-proxy-uwsgi --disable-proxy-fdpass \
    --disable-proxy-wstunnel --disable-proxy-ajp --disable-proxy-balancer \
    --disable-proxy-express --disable-proxy-hcheck --disable-lbmethod-byrequests \
    --disable-lbmethod-bytraffic --disable-lbmethod-bybusyness --disable-lbmethod-heartbeat \
    --disable-ssl --disable-http2 --disable-lua --disable-brotli --disable-md \
    --disable-proxy-html --disable-xml2enc
  in_dir "$httpd_src" httpd-make make -j"$JOBS"
  unset CFLAGS LDFLAGS

  local stage="$STAGE_DIR/apache"
  rm -rf "$stage"
  mkdir -p "$stage/bin" "$stage/conf"
  local built="$httpd_src/httpd"
  [ -f "$httpd_src/.libs/httpd" ] && built="$httpd_src/.libs/httpd"
  local out
  out="$(file "$built")"
  [[ "$out" == *"Mach-O 64-bit executable arm64"* ]] || die "unexpected httpd build output: $out"
  cp "$built" "$stage/bin/httpd"
  cp "$httpd_src/docs/conf/mime.types" "$stage/conf/mime.types"
  finalize_binary "$stage/bin/httpd"
  check_binary "$stage/bin/httpd"
  out="$("$stage/bin/httpd" -V)"
  [[ "$out" == *"Apache/$HTTPD_VERSION"* ]] || die "httpd -V does not report $HTTPD_VERSION"
  [[ "$out" == *"Server MPM:"*"event"* ]] || die "httpd is not built with MPM event"
  local compiled mod
  compiled="$("$stage/bin/httpd" -l)"
  for mod in $APACHE_STATIC_MODULES; do
    [[ "$compiled" == *"mod_$mod.c"* ]] || die "module $mod is not compiled into httpd"
  done
  write_apache_template "$stage/site.conf.example"
  write_build_info "$stage/BUILD_INFO" "$stamp" \
    "httpd=$HTTPD_VERSION" "apr=$APR_VERSION" "apr-util=$APR_UTIL_VERSION" \
    "pcre2=$PCRE2_VERSION" "expat=$EXPAT_VERSION" "static_modules=$APACHE_STATIC_MODULES"

  install_tree "$stage" "$dest"
  log "installed $dest/bin/httpd ($(du -h "$dest/bin/httpd" | awk '{print $1}'))"
}

# ---------------------------------------------------------------------------

[ "$CLEAN" = 0 ] || rm -rf "$SRC_DIR" "$DEPS_DIR" "$STAGE_DIR" "$LOG_DIR"
mkdir -p "$DL_DIR" "$SRC_DIR" "$STAGE_DIR" "$LOG_DIR" "$VENDOR"
rm -f "$LOG_DIR"/*.log

log "scratch dir: $BUILD_DIR"
log "toolchain: $(clang --version | head -n 1); SDK $SDKROOT; target macOS $MACOS_MIN $ARCH; make -j$JOBS"

[ "$WANT_NGINX" = 0 ] || build_nginx
[ "$WANT_APACHE" = 0 ] || build_apache

log "done in $((SECONDS / 60))m $((SECONDS % 60))s"
