#!/usr/bin/env bash
# Builds Xdebug for WP Dock's bundled PHP: static-php-cli "bulk" binaries (NTS, non-debug,
# macOS arm64).
#
# Those binaries ship without headers or phpize, but they keep dynamic loading enabled and
# (except the stripped PHP 8.0 build, see below) export the Zend/PHP API symbols, so a
# zend_extension compiled against the headers of the same PHP minor and linked with
# `-undefined dynamic_lookup` loads into them. For each PHP version:
#   1. check that the static php/php-fpm export the Zend API at all (skip the minor if not);
#   2. download the php.net source tarball (SHA-256 checked against php.net's release data),
#      configure it with --disable-all and install only headers + phpize + php-config
#      (no part of PHP itself is compiled);
#   3. download the Xdebug release for that minor (SHA-256 pinned from xdebug.org) and build it
#      with that phpize/php-config;
#   4. load-test it in the static `php` and `php-fpm` binaries (php -v, xdebug_info(), a DBGp
#      handshake with a throwaway listener, php-fpm -m, and one FastCGI request to a throwaway
#      php-fpm on 127.0.0.1);
#   5. install vendor/xdebug/<major.minor>/xdebug.so and vendor/xdebug/<major.minor>/VERSION.
#
# Known limitation: static-php-cli's PHP 8.0.30 macOS binaries (built Nov 2024) are fully
# stripped and export no Zend API symbols, so no zend_extension can load into them; 8.0 is
# reported as SKIPPED until upstream publishes a build that exports them.
#
# Usage:
#   scripts/build-xdebug.sh [options] [PHP_VERSION ...]
#
#   PHP_VERSION   a minor (8.3) or exact version (8.3.32). Default: every version in PHP_PINS.
#   --force       rebuild even if vendor/xdebug/<minor> already has the wanted Xdebug version
#   --verify      also re-test minors that are already built and up to date
#   --no-verify   no load tests (and no static PHP downloads); install builds untested
#   --clean       delete the scratch dir when done
#   -j N          make jobs (default: number of CPUs)
#
# Load tests use vendor/php/<minor> when it holds the same minor, otherwise static php/php-fpm
# downloaded from dl.static-php.dev into the scratch dir (never into vendor/). A build that
# fails its load test is not installed. One failing minor doesn't stop the others; the exit
# status is non-zero if any minor failed.
#
# Environment:
#   WPDOCK_XDEBUG_BUILD_DIR  scratch dir (default: $TMPDIR/wp-dock-xdebug-build)
#   WPDOCK_BUILD_AUTOCONF=1  ignore any installed autoconf and build m4 + autoconf in scratch
#
# Needs Xcode (clang), curl and autoconf >= 2.68. An installed autoconf (e.g. Homebrew's) is
# used when present; otherwise GNU m4 and autoconf are built into the scratch dir.

set -euo pipefail

# --- pinned inputs --------------------------------------------------------------------------

# PHP versions WP Dock ships, with the SHA-256 of php-<version>.tar.xz as published by php.net
# (https://www.php.net/releases/index.php?json&version=<version>). The script also re-checks
# php.net's published value at download time.
PHP_PINS="
8.0.30 216ab305737a5d392107112d618a755dc5df42058226f1670e9db90e77d777d9
8.1.34 ffa9e0982e82eeaea848f57687b425ed173aa278fe563001310ae2638db5c251
8.2.32 e02aa173c236c12791696254d607da680e6d5516f8f5c2339642de7c4f944bd2
8.3.32 8698ec1f9402fa5e5e872ae3d0916b62f5f27503c1fbfc9cc3521e113355ea92
8.4.23 1ab9f52008414e43bb2427ffa288eff2a4de39e1a830f957e800ba368d887a72
8.5.8  58910198d19e873048fe87cdfe16bc790025417ede3d1651bfa1c4b533d573f2
"

# Newest stable Xdebug for each PHP minor. Source of truth: https://xdebug.org/docs/compat and
# the <php><min>/<max> range in each release's package.xml (3.5.3: PHP 8.0.0 - 8.5.99).
xdebug_for_minor() {
  case "$1" in
    8.0 | 8.1 | 8.2 | 8.3 | 8.4 | 8.5) echo 3.5.3 ;;
    *) return 1 ;;
  esac
}

# SHA-256 of xdebug-<version>.tgz as published on https://xdebug.org/download/historical.
# Versions not listed here are looked up on that page at download time.
xdebug_pinned_sha() {
  case "$1" in
    3.5.3) echo f073de91bea046106abf4d6071c963ea71e58571df6ce58948ceca89d121cb2d ;;
    *) return 1 ;;
  esac
}

# Fallback toolchain for phpize, only built when no usable autoconf is installed.
M4_VERSION=1.4.19
M4_SHA=63aede5c6d33b6d9b13511cd0be2cac046f2e70fd0a07aa9573a04a82783af96
AUTOCONF_VERSION=2.72
AUTOCONF_SHA=ba885c1319578d6c94d46e9b0dceb4014caafe2490e437a0dbca3f270a223f5a

MACOS_MIN=14.0

# --- setup ----------------------------------------------------------------------------------

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VENDOR="$ROOT/vendor/xdebug"
SCRATCH_DEFAULT="${TMPDIR:-/tmp}"
SCRATCH="${WPDOCK_XDEBUG_BUILD_DIR:-${SCRATCH_DEFAULT%/}/wp-dock-xdebug-build}"
DL="$SCRATCH/downloads"
LOGS="$SCRATCH/logs"

SUMMARY_FILE="$SCRATCH/summary.txt"

FORCE=0
VERIFY=new # new: test fresh builds | all: also re-test up-to-date ones | none
CLEAN=0
JOBS="$(sysctl -n hw.ncpu 2>/dev/null || echo 4)"
REQUESTED=""

AUTOCONF=""
AUTOHEADER=""
STATIC_BIN=""
BG_PIDS=""

log() { printf '==> %s\n' "$*" >&2; }
warn() { printf 'warning: %s\n' "$*" >&2; }
die() {
  printf 'error: %b\n' "$*" >&2
  exit 1
}

usage() {
  sed -n '/^# Usage:/,/^# used when present/p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

# Background processes (php-fpm, DBGp listener) are killed on any exit.
track() { BG_PIDS="$BG_PIDS $1"; }
untrack() {
  local p rest=""
  for p in $BG_PIDS; do [[ $p == "$1" ]] || rest="$rest $p"; done
  BG_PIDS="$rest"
}
cleanup() {
  local p
  for p in $BG_PIDS; do kill "$p" 2>/dev/null || true; done
}
trap cleanup EXIT
trap 'exit 130' INT TERM

sha256() { shasum -a 256 "$1" | awk '{print $1}'; }

# run_in <dir> <logfile> <command...>: run quietly, show the log tail on failure.
run_in() {
  local dir=$1 logf=$2
  shift 2
  if ! (cd "$dir" && "$@") >"$logf" 2>&1; then
    tail -n 40 "$logf" >&2
    die "'$*' failed in $dir (full log: $logf)"
  fi
}

fetch() { # <url> <dest>
  local tmp="$2.part"
  if ! curl -fL --retry 3 --retry-delay 2 --connect-timeout 20 -sS -o "$tmp" "$1"; then
    rm -f "$tmp"
    die "download failed: $1"
  fi
  mv -f "$tmp" "$2"
}

fetch_verified() { # <url> <dest> <sha256>
  if [[ -f $2 && "$(sha256 "$2")" == "$3" ]]; then return 0; fi
  log "downloading $1"
  fetch "$1" "$2"
  local got
  got="$(sha256 "$2")"
  if [[ $got != "$3" ]]; then
    rm -f "$2"
    die "SHA-256 mismatch for $(basename "$2"): expected $3, got $got"
  fi
}

pinned_php_versions() { printf '%s\n' "$PHP_PINS" | awk 'NF {print $1}'; }
pinned_php_sha() { printf '%s\n' "$PHP_PINS" | awk -v v="$1" '$1 == v {print $2}'; }

# SHA-256 of php-<version>.tar.xz from php.net's release data (empty if unavailable).
php_net_sha() {
  local json
  json="$(curl -fsSL --retry 2 --connect-timeout 20 "https://www.php.net/releases/index.php?json&version=$1" 2>/dev/null)" || return 0
  if command -v jq >/dev/null 2>&1; then
    printf '%s' "$json" | jq -r --arg f "php-$1.tar.xz" '.source[]? | select(.filename == $f) | .sha256' 2>/dev/null || true
  else
    printf '%s' "$json" | tr '{' '\n' | grep -F "\"php-$1.tar.xz\"" |
      sed -n 's/.*"sha256":"\([0-9a-f]\{64\}\)".*/\1/p' || true
  fi
}

xdebug_sha() {
  local sha
  if sha="$(xdebug_pinned_sha "$1")"; then
    echo "$sha"
    return
  fi
  sha="$(curl -fsSL --retry 2 https://xdebug.org/download/historical |
    grep -oE "SHA256:&nbsp;[0-9a-f]{64}\" href='/files/xdebug-$1\.tgz'" | grep -oE '[0-9a-f]{64}' | head -n 1 || true)"
  [[ -n $sha ]] || die "no SHA-256 for xdebug-$1.tgz (not pinned, and not found on xdebug.org)"
  echo "$sha"
}

# --- toolchain ------------------------------------------------------------------------------

autoconf_ok() { # <path>: GNU Autoconf >= 2.68 with an autoheader next to it?
  local v
  [[ -x $1 && -x "$(dirname "$1")/autoheader" ]] || return 1
  v="$("$1" --version 2>/dev/null | sed -n '1s/.* \([0-9][0-9]*\.[0-9][0-9]*\).*/\1/p')"
  [[ -n $v ]] || return 1
  awk -v v="$v" 'BEGIN { split(v, a, "."); exit !(a[1] > 2 || (a[1] == 2 && a[2] >= 68)) }'
}

build_autotools() {
  local tools="$SCRATCH/tools" src="$SCRATCH/src"
  if [[ ! -f $tools/.complete ]]; then
    log "no autoconf >= 2.68 found; building m4 $M4_VERSION + autoconf $AUTOCONF_VERSION into $tools"
    fetch_verified "https://ftp.gnu.org/gnu/m4/m4-$M4_VERSION.tar.xz" "$DL/m4-$M4_VERSION.tar.xz" "$M4_SHA"
    fetch_verified "https://ftp.gnu.org/gnu/autoconf/autoconf-$AUTOCONF_VERSION.tar.xz" \
      "$DL/autoconf-$AUTOCONF_VERSION.tar.xz" "$AUTOCONF_SHA"
    rm -rf "$tools" "$src/m4-$M4_VERSION" "$src/autoconf-$AUTOCONF_VERSION"
    mkdir -p "$src"
    tar -xJf "$DL/m4-$M4_VERSION.tar.xz" -C "$src"
    tar -xJf "$DL/autoconf-$AUTOCONF_VERSION.tar.xz" -C "$src"
    run_in "$src/m4-$M4_VERSION" "$LOGS/m4-configure.log" ./configure --prefix="$tools"
    run_in "$src/m4-$M4_VERSION" "$LOGS/m4-make.log" make -j"$JOBS" install
    run_in "$src/autoconf-$AUTOCONF_VERSION" "$LOGS/autoconf-configure.log" \
      env M4="$tools/bin/m4" PATH="$tools/bin:$PATH" ./configure --prefix="$tools"
    run_in "$src/autoconf-$AUTOCONF_VERSION" "$LOGS/autoconf-make.log" \
      env PATH="$tools/bin:$PATH" make install
    rm -rf "$src/m4-$M4_VERSION" "$src/autoconf-$AUTOCONF_VERSION"
    touch "$tools/.complete"
  fi
  AUTOCONF="$tools/bin/autoconf"
  AUTOHEADER="$tools/bin/autoheader"
}

find_autotools() {
  local c
  if [[ -z ${WPDOCK_BUILD_AUTOCONF:-} ]]; then
    for c in "${PHP_AUTOCONF:-}" "$(command -v autoconf 2>/dev/null || true)" \
      /opt/homebrew/bin/autoconf /usr/local/bin/autoconf; do
      if [[ -n $c ]] && autoconf_ok "$c"; then
        AUTOCONF="$c"
        AUTOHEADER="$(dirname "$c")/autoheader"
        return
      fi
    done
  fi
  build_autotools
}

# --- build ----------------------------------------------------------------------------------

# Headers + phpize + php-config for one PHP version, in $SCRATCH/php-dev/<version>.
prepare_php_dev() {
  local v=$1 prefix="$SCRATCH/php-dev/$1" src="$SCRATCH/src/php-$1"
  if [[ -f $prefix/.complete && -x $prefix/bin/php-config ]]; then return; fi

  local pinned published want
  pinned="$(pinned_php_sha "$v")"
  published="$(php_net_sha "$v")"
  if [[ -n $published && -n $pinned && $published != "$pinned" ]]; then
    die "php.net publishes SHA-256 $published for php-$v.tar.xz, but this script pins $pinned"
  fi
  [[ -n $published ]] || warn "could not read php.net's published SHA-256 for php-$v.tar.xz; using the pinned value"
  want="${published:-$pinned}"
  [[ -n $want ]] || die "no SHA-256 for php-$v.tar.xz (not pinned, and php.net's release data was unavailable)"
  fetch_verified "https://www.php.net/distributions/php-$v.tar.xz" "$DL/php-$v.tar.xz" "$want"

  log "PHP $v: configuring headers, phpize and php-config"
  rm -rf "$src" "$prefix"
  mkdir -p "$SCRATCH/src"
  tar -xJf "$DL/php-$v.tar.xz" -C "$SCRATCH/src"
  # Same build type as static-php-cli's binaries: NTS, non-debug. Only the core is configured;
  # extension headers Xdebug needs (standard, date, random, ...) are always-enabled ones.
  run_in "$src" "$LOGS/php-$v-configure.log" ./configure --prefix="$prefix" \
    --disable-all --disable-cgi --disable-phpdbg --without-pear --with-valgrind=no
  run_in "$src" "$LOGS/php-$v-install.log" make install-headers install-build install-programs
  rm -rf "$src"
  touch "$prefix/.complete"
}

# Builds Xdebug into $SCRATCH/build/xdebug-<xd>-php<v>/modules/xdebug.so.
build_xdebug() {
  local xd=$1 v=$2
  local prefix="$SCRATCH/php-dev/$v" dir="$SCRATCH/build/xdebug-$xd-php$v" sha
  sha="$(xdebug_sha "$xd")"
  fetch_verified "https://xdebug.org/files/xdebug-$xd.tgz" "$DL/xdebug-$xd.tgz" "$sha"

  log "PHP $v: building Xdebug $xd"
  rm -rf "$dir"
  mkdir -p "$dir"
  tar -xzf "$DL/xdebug-$xd.tgz" -C "$dir" --strip-components 1 "xdebug-$xd"
  local tag="xdebug-$xd-php$v"
  run_in "$dir" "$LOGS/$tag-phpize.log" \
    env PHP_AUTOCONF="$AUTOCONF" PHP_AUTOHEADER="$AUTOHEADER" "$prefix/bin/phpize"
  # zlib (profiler/trace compression) comes from the macOS SDK -> /usr/lib/libz.1.dylib, never
  # from pkg-config (which could pick up a Homebrew zlib that end users don't have).
  run_in "$dir" "$LOGS/$tag-configure.log" \
    env ZLIB_CFLAGS=" " ZLIB_LIBS="-lz" ./configure --with-php-config="$prefix/bin/php-config" --enable-xdebug
  run_in "$dir" "$LOGS/$tag-make.log" make -j"$JOBS"
}

# Static checks: arm64 bundle, minimum macOS, only system libraries linked.
check_so() {
  local so=$1 kind minos bad
  kind="$(file -b "$so")"
  [[ $kind == *"Mach-O 64-bit bundle arm64"* ]] || die "$so is not an arm64 Mach-O bundle ($kind)"
  minos="$(otool -l "$so" | awk '/LC_BUILD_VERSION/ {f = 1} f && $1 == "minos" {print $2; exit}')"
  [[ $minos == "$MACOS_MIN" ]] || die "$so has minimum macOS '$minos', expected $MACOS_MIN"
  bad="$(otool -L "$so" | tail -n +2 | awk '{print $1}' | grep -vE '^(/usr/lib/|/System/Library/)' || true)"
  [[ -z $bad ]] || die "$so links non-system libraries:\n$bad"
}

# --- verification ---------------------------------------------------------------------------

write_test_helpers() {
  local dir="$SCRATCH/verify"
  mkdir -p "$dir"
  cat >"$dir/dbgp-listener.php" <<'PHP'
<?php
// Minimal DBGp "IDE": php dbgp-listener.php <port> <ready-file>
// Accepts one Xdebug connection, prints its init packet, sends `run`, prints the reply.
[, $port, $ready] = $argv;
$server = stream_socket_server("tcp://127.0.0.1:$port", $errno, $errstr);
if (!$server) { fwrite(STDERR, "listen failed: $errstr\n"); exit(1); }
touch($ready);
$conn = @stream_socket_accept($server, 20);
if (!$conn) { fwrite(STDERR, "Xdebug never connected\n"); exit(1); }
stream_set_timeout($conn, 20);
$read = function () use ($conn) {
    $len = stream_get_line($conn, 16, "\0");
    if ($len === false || $len === '') return '';
    $xml = (string) stream_get_contents($conn, (int) $len);
    fread($conn, 1); // trailing NUL
    return $xml;
};
echo $read(), "\n";
fwrite($conn, "run -i 1\0");
echo $read(), "\n";
fclose($conn);
PHP
  cat >"$dir/fcgi.php" <<'PHP'
<?php
// Minimal FastCGI client: php fcgi.php <host> <port> <script-file>; prints the response.
[, $host, $port, $script] = $argv;
$sock = stream_socket_client("tcp://$host:$port", $errno, $errstr, 5);
if (!$sock) { fwrite(STDERR, "connect failed: $errstr\n"); exit(1); }
stream_set_timeout($sock, 15);
$record = fn (int $type, string $body): string => pack('CCnnCx', 1, $type, 1, strlen($body), 0) . $body;
$len = fn (int $n): string => $n < 128 ? chr($n) : pack('N', $n | 0x80000000);
$params = '';
foreach ([
    'GATEWAY_INTERFACE' => 'CGI/1.1', 'REQUEST_METHOD' => 'GET', 'SCRIPT_FILENAME' => $script,
    'SCRIPT_NAME' => '/' . basename($script), 'REQUEST_URI' => '/' . basename($script),
    'QUERY_STRING' => '', 'SERVER_PROTOCOL' => 'HTTP/1.1', 'SERVER_NAME' => 'localhost',
    'SERVER_ADDR' => '127.0.0.1', 'SERVER_PORT' => '80', 'REMOTE_ADDR' => '127.0.0.1',
] as $k => $v) {
    $params .= $len(strlen($k)) . $len(strlen($v)) . $k . $v;
}
// BEGIN_REQUEST (role: responder), PARAMS, empty PARAMS, empty STDIN
fwrite($sock, $record(1, pack('nCx5', 1, 0)) . $record(4, $params) . $record(4, '') . $record(5, ''));
$stdout = $stderr = '';
while (strlen($hdr = (string) stream_get_contents($sock, 8)) === 8) {
    $h = unpack('Cversion/Ctype/nid/nlength/Cpadding', $hdr);
    $body = $h['length'] ? (string) stream_get_contents($sock, $h['length']) : '';
    if ($h['padding']) stream_get_contents($sock, $h['padding']);
    if ($h['type'] === 6) $stdout .= $body;
    elseif ($h['type'] === 7) $stderr .= $body;
    elseif ($h['type'] === 3) break; // END_REQUEST
}
if ($stderr !== '') fwrite(STDERR, $stderr);
echo $stdout;
PHP
  cat >"$dir/info.php" <<'PHP'
<?php
echo json_encode(['sapi' => PHP_SAPI, 'loaded' => extension_loaded('xdebug'),
    'xdebug' => phpversion('xdebug'), 'mode' => xdebug_info('mode')]);
PHP
}

free_port() {
  local p n=0
  while ((n < 50)); do
    p=$((40000 + RANDOM % 9000))
    if ! nc -z 127.0.0.1 "$p" >/dev/null 2>&1; then
      echo "$p"
      return
    fi
    n=$((n + 1))
  done
  die "could not find a free TCP port on 127.0.0.1"
}

# Sets STATIC_BIN to a dir holding static php + php-fpm of this minor: vendor/php/<minor> if it
# has the same minor (used read-only), else $SCRATCH/static-php/<version>, downloaded if needed.
find_static_php() {
  local minor=$1 v=$2 d kind tgz
  d="$ROOT/vendor/php/$minor"
  if [[ -x $d/php && -x $d/php-fpm ]] &&
    [[ "$("$d/php" -n -r 'echo PHP_MAJOR_VERSION . "." . PHP_MINOR_VERSION;' 2>/dev/null)" == "$minor" ]]; then
    STATIC_BIN="$d"
    return
  fi
  d="$SCRATCH/static-php/$v"
  if [[ ! -x $d/php || ! -x $d/php-fpm ]]; then
    mkdir -p "$d"
    for kind in cli fpm; do
      tgz="$DL/php-$v-$kind-macos-aarch64.tar.gz"
      if [[ ! -s $tgz ]]; then
        log "downloading static php $v ($kind) for load tests"
        fetch "https://dl.static-php.dev/static-php-cli/bulk/php-$v-$kind-macos-aarch64.tar.gz" "$tgz"
      fi
      tar -xzf "$tgz" -C "$d"
    done
    [[ -x $d/php && -x $d/php-fpm ]] || die "static php $v tarballs did not contain php and php-fpm"
  fi
  STATIC_BIN="$d"
}

# Exported (global, defined) symbols of a binary, cached per binary in $SCRATCH/verify.
exports_of() {
  local cache
  cache="$SCRATCH/verify/exports-$(printf '%s' "$1" | shasum | cut -c1-12).txt"
  [[ -s $cache && $cache -nt $1 ]] || nm -gU "$1" | awk '{print $3}' | LC_ALL=C sort -u >"$cache"
  echo "$cache"
}

# True if the binary exports the Zend/PHP API that every zend_extension links against.
exports_zend_api() {
  local exports sym
  exports="$(exports_of "$1")"
  for sym in _zend_register_ini_entries _executor_globals _php_info_print_table_start __emalloc; do
    grep -qx "$sym" "$exports" || return 1
  done
}

# verify_so <so> <minor> <php version> <xdebug version>
verify_so() {
  local so=$1 minor=$2 v=$3 xd=$4
  find_static_php "$minor" "$v"
  local php="$STATIC_BIN/php" fpm="$STATIC_BIN/php-fpm" work="$SCRATCH/verify/$minor" out b missing port pid
  rm -rf "$work"
  mkdir -p "$work"
  log "PHP $minor: load-testing in static PHP $("$php" -n -r 'echo PHP_VERSION;') ($STATIC_BIN)"

  # Every symbol Xdebug resolves at load time must be exported by the static binaries.
  nm -m "$so" | sed -n 's/.* external \([^ ]*\) (dynamically looked up)$/\1/p' | LC_ALL=C sort -u >"$work/needed.txt"
  for b in "$php" "$fpm"; do
    missing="$(LC_ALL=C comm -23 "$work/needed.txt" "$(exports_of "$b")")"
    [[ -z $missing ]] || die "PHP $minor: $(basename "$b") does not export $(echo "$missing" | wc -l | tr -d ' ') symbol(s) Xdebug needs: $(tr "\n" " " <<<"$missing")"
  done

  # CLI
  out="$("$php" -n -d "zend_extension=$so" -v 2>&1)" || die "PHP $minor: php -v failed:\n$out"
  [[ $out == *"with Xdebug v$xd"* ]] || die "PHP $minor: php -v does not list Xdebug v$xd:\n$out"
  out="$("$php" -n -d "zend_extension=$so" -d xdebug.mode=debug \
    -r 'var_dump(extension_loaded("xdebug"), xdebug_info("mode"));' 2>&1)" || die "PHP $minor: CLI test failed:\n$out"
  [[ $out == *"bool(true)"*'string(5) "debug"'* ]] || die "PHP $minor: unexpected CLI output:\n$out"

  # Step debugger: DBGp handshake with a throwaway listener on 127.0.0.1.
  port="$(free_port)"
  "$php" -n "$SCRATCH/verify/dbgp-listener.php" "$port" "$work/listener.ready" >"$work/dbgp.out" 2>"$work/dbgp.err" &
  pid=$!
  track "$pid"
  for _ in $(seq 1 50); do
    [[ -f $work/listener.ready ]] && break
    sleep 0.2
  done
  out="$("$php" -n -d "zend_extension=$so" -d xdebug.mode=debug -d xdebug.start_with_request=yes \
    -d xdebug.client_host=127.0.0.1 -d "xdebug.client_port=$port" -r 'echo "script ran\n";' 2>&1)" || true
  wait "$pid" || die "PHP $minor: DBGp listener failed: $(cat "$work/dbgp.err")"
  untrack "$pid"
  grep -q "<engine version=\"$xd\">" "$work/dbgp.out" && grep -q 'status="stopping"' "$work/dbgp.out" &&
    [[ $out == *"script ran"* ]] || die "PHP $minor: DBGp handshake failed:\n$(cat "$work/dbgp.out")\n$out"

  # FPM: module list, then a real request served by a pool on 127.0.0.1.
  out="$("$fpm" -n -d "zend_extension=$so" -m 2>&1)" || die "PHP $minor: php-fpm -m failed:\n$out"
  printf '%s\n' "$out" | sed -n '/\[Zend Modules\]/,$p' | grep -qx Xdebug ||
    die "PHP $minor: php-fpm -m does not list Xdebug:\n$out"

  port="$(free_port)"
  cat >"$work/php-fpm.conf" <<EOF
[global]
pid = $work/php-fpm.pid
error_log = $work/php-fpm.log
log_level = notice
daemonize = no

[www]
listen = 127.0.0.1:$port
listen.allowed_clients = 127.0.0.1
pm = static
pm.max_children = 1
catch_workers_output = yes
EOF
  "$fpm" --nodaemonize -n -d "zend_extension=$so" -d xdebug.mode=debug \
    --fpm-config "$work/php-fpm.conf" >"$work/php-fpm.out" 2>&1 &
  pid=$!
  track "$pid"
  for _ in $(seq 1 50); do
    grep -q 'ready to handle connections' "$work/php-fpm.log" 2>/dev/null && break
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.2
  done
  grep -q 'ready to handle connections' "$work/php-fpm.log" 2>/dev/null ||
    die "PHP $minor: php-fpm did not start:\n$(cat "$work/php-fpm.out" "$work/php-fpm.log" 2>/dev/null)"
  out="$("$php" -n "$SCRATCH/verify/fcgi.php" 127.0.0.1 "$port" "$SCRATCH/verify/info.php" 2>&1)" || true
  printf '%s\n' "$out" >"$work/fcgi.out"
  kill -TERM "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
  untrack "$pid"
  [[ $out == *"{\"sapi\":\"fpm-fcgi\",\"loaded\":true,\"xdebug\":\"$xd\",\"mode\":[\"debug\"]}"* ]] ||
    die "PHP $minor: unexpected php-fpm response:\n$out\n$(cat "$work/php-fpm.log")"
  if grep -qiE 'failed loading|symbol not found|ERROR:|ALERT:' "$work/php-fpm.out" "$work/php-fpm.log"; then
    die "PHP $minor: php-fpm logged errors:\n$(cat "$work/php-fpm.out" "$work/php-fpm.log")"
  fi
  log "PHP $minor: CLI, DBGp and php-fpm OK"
}

# --- main -----------------------------------------------------------------------------------

summarize() { # <minor> <xdebug version> <so or -> <seconds> <status>
  local size=- minos=-
  if [[ -f $3 ]]; then
    size="$(stat -f %z "$3")"
    minos="$(otool -l "$3" | awk '/LC_BUILD_VERSION/ {f = 1} f && $1 == "minos" {print $2; exit}')"
  fi
  printf '%-5s  xdebug %-6s  %7s bytes  macOS %-5s  %4ss  %s\n' "$1" "$2" "$size" "$minos" "$4" "$5" >>"$SUMMARY_FILE"
}

build_version() {
  local v=$1 minor="${1%.*}" xd dest so started=$SECONDS status
  xd="$(xdebug_for_minor "$minor")" || die "no Xdebug version configured for PHP $minor"
  dest="$VENDOR/$minor"

  if [[ $FORCE == 0 && -f $dest/xdebug.so && "$(cat "$dest/VERSION" 2>/dev/null)" == "$xd" ]]; then
    status="up to date"
    check_so "$dest/xdebug.so"
    if [[ $VERIFY == all ]]; then
      verify_so "$dest/xdebug.so" "$minor" "$v" "$xd"
      status="up to date, re-verified (CLI + DBGp + php-fpm)"
    else
      log "PHP $minor: Xdebug $xd already built (--force rebuilds, --verify re-tests)"
    fi
    summarize "$minor" "$xd" "$dest/xdebug.so" $((SECONDS - started)) "$status"
    return
  fi

  if [[ $VERIFY != none ]]; then
    find_static_php "$minor" "$v"
    local b
    for b in "$STATIC_BIN/php" "$STATIC_BIN/php-fpm"; do
      if ! exports_zend_api "$b"; then
        status="SKIPPED: static $(basename "$b") $("$STATIC_BIN/php" -n -r 'echo PHP_VERSION;') is stripped (exports no Zend API symbols), so no zend_extension can load into it"
        warn "PHP $minor: $status"
        summarize "$minor" "$xd" - $((SECONDS - started)) "$status"
        return
      fi
    done
  fi

  prepare_php_dev "$v"
  build_xdebug "$xd" "$v"
  so="$SCRATCH/build/xdebug-$xd-php$v/modules/xdebug.so"
  [[ -f $so ]] || die "build produced no $so"
  check_so "$so"
  if [[ $VERIFY != none ]]; then
    verify_so "$so" "$minor" "$v" "$xd"
    status="built, verified (CLI + DBGp + php-fpm)"
  else
    status="built, NOT load-tested (--no-verify)"
  fi
  mkdir -p "$dest"
  cp "$so" "$dest/xdebug.so.tmp" # new inode, so a running php never maps a half-written file
  chmod 755 "$dest/xdebug.so.tmp"
  mv -f "$dest/xdebug.so.tmp" "$dest/xdebug.so"
  printf '%s\n' "$xd" >"$dest/VERSION"
  log "PHP $minor: installed $dest/xdebug.so"
  summarize "$minor" "$xd" "$dest/xdebug.so" $((SECONDS - started)) "$status"
}

main() {
  local a v versions="" pinned
  while (($#)); do
    case "$1" in
      --force) FORCE=1 ;;
      --verify) VERIFY=all ;;
      --no-verify) VERIFY=none ;;
      --clean) CLEAN=1 ;;
      -j) JOBS="${2:?-j needs a number}"; shift ;;
      -j*) JOBS="${1#-j}" ;;
      -h | --help) usage; exit 0 ;;
      -*) die "unknown option $1 (see --help)" ;;
      *) REQUESTED="$REQUESTED $1" ;;
    esac
    shift
  done

  [[ "$(uname -s)/$(uname -m)" == Darwin/arm64 ]] || die "this script builds for macOS arm64 only"
  for a in xcrun curl shasum make nm otool file nc tar; do
    command -v "$a" >/dev/null 2>&1 || die "'$a' is required"
  done

  pinned="$(pinned_php_versions)"
  if [[ -z $REQUESTED ]]; then
    versions="$pinned"
  else
    for a in $REQUESTED; do
      if [[ $a =~ ^[0-9]+\.[0-9]+$ ]]; then
        v="$(printf '%s\n' "$pinned" | awk -v m="$a" 'index($0, m ".") == 1' | tail -n 1)"
        [[ -n $v ]] || die "no pinned PHP version for $a (pinned: $(tr "\n" " " <<<"$pinned"))"
      elif [[ $a =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
        v="$a"
      else
        die "not a PHP version: $a"
      fi
      versions="$versions $v"
    done
  fi

  export MACOSX_DEPLOYMENT_TARGET="$MACOS_MIN"
  export CC=/usr/bin/clang # Apple's xcrun shim (picks the SDK), even if another clang is on PATH
  export CFLAGS="-O2 -arch arm64 -mmacosx-version-min=$MACOS_MIN"
  export LDFLAGS="-arch arm64 -mmacosx-version-min=$MACOS_MIN"
  export PKG_CONFIG=/usr/bin/false # never let configure pick up Homebrew libraries
  unset CPPFLAGS LIBS 2>/dev/null || true

  mkdir -p "$SCRATCH" "$DL" "$LOGS" "$VENDOR"
  log "scratch dir: $SCRATCH"
  find_autotools
  log "using $AUTOCONF ($("$AUTOCONF" --version | head -n 1))"
  write_test_helpers

  local rc failed=""
  : >"$SUMMARY_FILE"
  for v in $versions; do
    # Each version runs in its own subshell so a failure (die) doesn't stop the others.
    set +e
    (
      trap cleanup EXIT
      trap 'exit 130' INT TERM
      set -e
      build_version "$v"
    )
    rc=$?
    set -e
    ((rc != 130)) || exit 130
    if ((rc != 0)); then
      failed="$failed ${v%.*}"
      printf '%-5s  FAILED (see the error above), nothing installed\n' "${v%.*}" >>"$SUMMARY_FILE"
    fi
  done

  printf '\nXdebug for WP Dock (%s), %ss total:\n' "$VENDOR" "$SECONDS"
  cat "$SUMMARY_FILE"
  if ((CLEAN)); then
    log "removing $SCRATCH"
    rm -rf "$SCRATCH"
  fi
  [[ -z $failed ]] || die "failed:$failed"
}

main "$@"
