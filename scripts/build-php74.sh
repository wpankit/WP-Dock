#!/usr/bin/env bash
# Builds PHP 7.4 (CLI + FPM) for WP Dock (macOS arm64) from php.net's source tarball, as
# an on-demand runtime the app downloads the first time a site picks PHP 7.4.
#
# static-php-cli (which makes WP Dock's 8.x builds) no longer supports PHP 7, so this
# compiles php-src itself. Libraries macOS doesn't provide are built from pinned,
# checksum-verified sources and linked statically (OpenSSL, ICU, libpng, libjpeg-turbo,
# libwebp, FreeType, libzip, libsodium, Oniguruma); the rest come from macOS
# (libxml2, libxslt, libcurl, SQLite, zlib, bzip2, iconv, libedit). Every binary links
# only macOS system libraries.
#
# Output (in --out, default ./dist/binaries, gitignored):
#   php-<version>-macos14-arm64.tar.gz   flat archive:
#       php, php-fpm        the CLI and FPM binaries
#       opcache.so          Zend OPcache (PHP 7 can only build it as a shared extension)
#       xdebug.so           Xdebug 3.1 (the last series that supports PHP 7.4)
#       LICENSE, BUILD_INFO
#       licenses/           the licenses of Xdebug and of every library linked in
#   php-<version>-macos14-arm64.tar.gz.sha256
#
# src/main/catalog.ts unpacks the archive into services/php/7.4; the app loads
# opcache.so (always) and xdebug.so (when Xdebug is on) from there with zend_extension.
# Upload the tarball to a GitHub release and add its sha256 to scripts/binaries.json.
#
# Changes to PHP's source (see patch_php): configure links -lc++ instead of -lstdc++, and
# ext/openssl only defines OPENSSL_SSLV23_PADDING when OpenSSL has it (not in 3.x), as in
# PHP 8. PCRE's JIT is off: the PCRE2 bundled with 7.4 can't map JIT memory on Apple silicon.
#
# Extensions compiled in: bcmath bz2 calendar ctype curl date dom exif fileinfo filter
# ftp gd (PNG, JPEG, WebP, FreeType) hash iconv intl json libxml mbstring (with mbregex)
# mysqli mysqlnd openssl pcntl pcre PDO pdo_mysql pdo_sqlite Phar posix readline
# Reflection session shmop SimpleXML soap sockets sodium SPL sqlite3 standard sysvmsg
# sysvsem sysvshm tokenizer xml xmlreader xmlwriter xsl zip zlib.
#
# Before packaging, the build is load-tested: php -m against the list above, a feature
# smoke test (TLS, gd formats, intl, sodium, zip, mbregex, PDO drivers), OPcache and
# Xdebug loaded through zend_extension in the CLI, and one FastCGI request to a
# throwaway php-fpm with both loaded.
#
# Usage:
#   scripts/build-php74.sh              # build unless the output is already current
#   scripts/build-php74.sh --force      # rebuild even if the output is current
#   scripts/build-php74.sh --clean      # wipe the scratch build dir first (keeps downloads)
#   scripts/build-php74.sh --out DIR    # write the tarball to DIR
#   scripts/build-php74.sh --install DIR
#                                       # also unpack it into DIR/services/php/7.4, i.e. a
#                                       # WP Dock data folder (for testing without a release)
#
# Scratch dir: $WPDOCK_BUILD_DIR, default $TMPDIR/wp-dock-php74-build. A full build
# takes about 6 minutes on an 8-core M-series Mac (half of it the libraries) and needs 3 GB.
set -euo pipefail

# ---------------------------------------------------------------------------
# Pinned versions. SHA-256 values are the published ones where the project publishes
# them (php.net, OpenSSL, CMake, Xdebug; ICU's SHA-512 was checked too) and otherwise
# the hash of the release tarball downloaded from the project's own site when pinned.
# ---------------------------------------------------------------------------
PHP_VERSION=7.4.33
PHP_SHA256=924846abf93bc613815c55dd3f5809377813ac62a9ec4eb3778675b82a27b927

XDEBUG_VERSION=3.1.6
XDEBUG_SHA256=554eca0b4d5b7b93cb2258fab0b0bd84cc8721e74322a2255c14e137cbcad5d2

OPENSSL_VERSION=3.5.10
OPENSSL_SHA256=809c73022dfbda5dc7c6c6908cb838d59cbbace61c02f4e6b5cbf0b3c456ca03

# ICU 74 is the newest release whose headers still build as C++11, which PHP 7.4's
# intl extension compiles with (ICU 75+ needs C++17).
ICU_VERSION=74.2
ICU_SHA256=68db082212a96d6f53e35d60f47d38b962e9f9d207a74cfac78029ae8ff5e08c
ICU_FILE="icu4c-${ICU_VERSION//./_}-src.tgz"

LIBPNG_VERSION=1.6.53
LIBPNG_SHA256=1d3fb8ccc2932d04aa3663e22ef5ef490244370f4e568d7850165068778d98d4

LIBJPEG_VERSION=3.1.4.1
LIBJPEG_SHA256=ecae8008e2cc9ade2f2c1bb9d5e6d4fb73e7c433866a056bd82980741571a022

LIBWEBP_VERSION=1.6.0
LIBWEBP_SHA256=e4ab7009bf0629fd11982d4c2aa83964cf244cffba7347ecd39019a9e38c4564

FREETYPE_VERSION=2.14.1
FREETYPE_SHA256=32427e8c471ac095853212a37aef816c60b42052d4d9e48230bab3bdf2936ccc

LIBZIP_VERSION=1.11.4
LIBZIP_SHA256=8a247f57d1e3e6f6d11413b12a6f28a9d388de110adc0ec608d893180ed7097b

LIBSODIUM_VERSION=1.0.20
LIBSODIUM_SHA256=ebb65ef6ca439333c2bb41a0c1990587288da07f6c7fd07cb3a18cc18d30ce19

ONIG_VERSION=6.9.10
ONIG_SHA256=2a5cfc5ae259e4e97f86b68dfffc152cdaffe94e2060b770cb827238d769fc05

# Build tools only (never shipped).
PKGCONF_VERSION=2.5.1
PKGCONF_SHA256=cd05c9589b9f86ecf044c10a2269822bc9eb001eced2582cfffd658b0a50c243
CMAKE_VERSION=3.31.10
CMAKE_SHA256=be9f3faeeaf7921cc2d77cea711dd5e6f72c63af2810cacd9205b3ce8d1593c9

MACOS_MIN=14.0
ARCH=arm64
MINOR="${PHP_VERSION%.*}"
PKG_NAME="php-$PHP_VERSION-macos${MACOS_MIN%%.*}-$ARCH"

# Compile-time prefix: a root-owned, always-empty directory. The app always passes -c
# <php.ini> and loads extensions by absolute path, so nothing is read from it.
PHP_PREFIX=/var/empty/wp-dock/php-$MINOR

# Bump when the recipe changes in a way that should force a rebuild.
RECIPE_REV=1

# What `php -m` must list (lower case).
EXPECTED_MODULES="bcmath bz2 calendar core ctype curl date dom exif fileinfo filter ftp gd hash iconv intl json libxml mbstring mysqli mysqlnd openssl pcntl pcre pdo pdo_mysql pdo_sqlite phar posix readline reflection session shmop simplexml soap sockets sodium spl sqlite3 standard sysvmsg sysvsem sysvshm tokenizer xml xmlreader xmlwriter xsl zip zlib"

# ---------------------------------------------------------------------------

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUILD_DIR="${WPDOCK_BUILD_DIR:-${TMPDIR:-/tmp}}"
BUILD_DIR="${BUILD_DIR%/}"
[ -n "${WPDOCK_BUILD_DIR:-}" ] || BUILD_DIR="$BUILD_DIR/wp-dock-php74-build"
DL_DIR="$BUILD_DIR/downloads"
SRC_DIR="$BUILD_DIR/src"
TOOLS_DIR="$BUILD_DIR/tools"
DEPS_DIR="$BUILD_DIR/deps"
STAGE_DIR="$BUILD_DIR/stage"
LOG_DIR="$BUILD_DIR/logs"
OUT_DIR="$ROOT/dist/binaries"
INSTALL_DATA_DIR=""

FORCE=0
CLEAN=0
while [ $# -gt 0 ]; do
  case "$1" in
    --force) FORCE=1 ;;
    --clean) CLEAN=1 ;;
    --out)
      OUT_DIR="${2:?--out needs a directory}"
      shift
      ;;
    --install)
      INSTALL_DATA_DIR="${2:?--install needs a WP Dock data directory}"
      shift
      ;;
    -h | --help)
      sed -n '2,/^set -euo/p' "${BASH_SOURCE[0]}" | sed '$d; s/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "unknown argument: $1 (try --help)" >&2
      exit 2
      ;;
  esac
  shift
done

if [ "$(uname -s)" != Darwin ] || [ "$(uname -m)" != arm64 ]; then
  echo "This script builds macOS arm64 binaries and must run on an Apple Silicon Mac." >&2
  exit 1
fi

# --- Hermetic-ish toolchain environment -------------------------------------
# Keep Homebrew/MacPorts (and their pkg-config files) out of sight so nothing links
# against a non-system library.
export PATH="$TOOLS_DIR/bin:/usr/bin:/bin:/usr/sbin:/sbin"
unset CPATH C_INCLUDE_PATH CPLUS_INCLUDE_PATH OBJC_INCLUDE_PATH LIBRARY_PATH \
  PKG_CONFIG PKG_CONFIG_PATH PKG_CONFIG_LIBDIR CFLAGS CPPFLAGS CXXFLAGS LDFLAGS LIBS \
  CC CXX CPP LD AR RANLIB DYLD_LIBRARY_PATH DYLD_FALLBACK_LIBRARY_PATH \
  DYLD_INSERT_LIBRARIES MAKEFLAGS MFLAGS ACLOCAL_PATH CMAKE_PREFIX_PATH PHPRC PHP_INI_SCAN_DIR \
  2>/dev/null || true
export MACOSX_DEPLOYMENT_TARGET="$MACOS_MIN"
SDKROOT="$(xcrun --sdk macosx --show-sdk-path)"
export SDKROOT
export CC=clang CXX=clang++
ARCH_FLAGS="-arch $ARCH -mmacosx-version-min=$MACOS_MIN"
JOBS="$(sysctl -n hw.ncpu)"

# pkg-config sees only the libraries built here plus .pc files describing the macOS
# SDK's own libraries (written by write_sdk_pc). --static (in the wrapper) adds each
# static library's private dependencies.
export PKG_CONFIG="$TOOLS_DIR/bin/pkg-config"
export PKG_CONFIG_LIBDIR="$DEPS_DIR/lib/pkgconfig:$DEPS_DIR/sdk-pkgconfig"
export PKG_CONFIG_PATH=""

log() { printf '==> %s\n' "$*"; }
step() { printf '    %s\n' "$*"; }
die() {
  printf 'ERROR: %b\n' "$*" >&2
  exit 1
}

# in_dir <dir> <log-name> <cmd...>: run a command in <dir>, output to a log file.
in_dir() {
  local dir="$1" name="$2"
  shift 2
  step "$name"
  if ! (cd "$dir" && "$@") >>"$LOG_DIR/$name.log" 2>&1; then
    echo "---- last lines of $LOG_DIR/$name.log ----" >&2
    grep -E 'error:|Error [0-9]|configure: error' "$LOG_DIR/$name.log" | head -n 20 >&2 || true
    tail -n 30 "$LOG_DIR/$name.log" >&2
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

# extract <tarball> <top-dir>: fresh extraction into $SRC_DIR; prints the source dir.
extract() {
  local tarball="$DL_DIR/$1" top="$2"
  rm -rf "${SRC_DIR:?}/$top"
  tar -xf "$tarball" -C "$SRC_DIR"
  [ -d "$SRC_DIR/$top" ] || die "$1 did not unpack into $top/"
  printf '%s\n' "$SRC_DIR/$top"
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

# finalize_binary <path>: strip local/debug symbols (keep globals: opcache.so and
# xdebug.so bind to the Zend API exported by php/php-fpm) and re-apply the ad-hoc
# signature arm64 requires.
finalize_binary() {
  strip -S -x "$1" 2>/dev/null
  codesign --force --sign - "$1" >/dev/null 2>&1
}

# Standard flags for the static libraries.
lib_env() {
  export CFLAGS="-O2 $ARCH_FLAGS" CXXFLAGS="-O2 $ARCH_FLAGS" LDFLAGS="$ARCH_FLAGS" CPPFLAGS="-I$DEPS_DIR/include"
}

# configure_lib <src> <name> <configure args...>: autotools static build + install.
configure_lib() {
  local src="$1" name="$2"
  shift 2
  lib_env
  in_dir "$src" "$name-configure" ./configure --prefix="$DEPS_DIR" --libdir="$DEPS_DIR/lib" \
    --disable-shared --enable-static "$@"
  in_dir "$src" "$name-make" make -j"$JOBS"
  in_dir "$src" "$name-install" make install
}

# cmake_lib <src> <name> <cmake args...>: CMake static build + install.
cmake_lib() {
  local src="$1" name="$2"
  shift 2
  lib_env
  mkdir -p "$src/wpd-build"
  in_dir "$src/wpd-build" "$name-cmake" "$CMAKE" .. \
    -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX="$DEPS_DIR" -DCMAKE_INSTALL_LIBDIR=lib \
    -DCMAKE_OSX_ARCHITECTURES="$ARCH" -DCMAKE_OSX_DEPLOYMENT_TARGET="$MACOS_MIN" \
    -DCMAKE_OSX_SYSROOT="$SDKROOT" -DCMAKE_FIND_FRAMEWORK=NEVER \
    -DCMAKE_IGNORE_PATH="/opt/homebrew;/usr/local;/opt/local" \
    -DCMAKE_PREFIX_PATH="$DEPS_DIR" -DBUILD_SHARED_LIBS=OFF "$@"
  in_dir "$src/wpd-build" "$name-make" make -j"$JOBS"
  in_dir "$src/wpd-build" "$name-install" make install
}

# ---------------------------------------------------------------------------
# Build tools
# ---------------------------------------------------------------------------
setup_tools() {
  mkdir -p "$TOOLS_DIR/bin"
  CMAKE="$TOOLS_DIR/cmake-$CMAKE_VERSION/CMake.app/Contents/bin/cmake"
  if [ ! -x "$CMAKE" ]; then
    fetch "cmake-$CMAKE_VERSION-macos-universal.tar.gz" "$CMAKE_SHA256" \
      "https://github.com/Kitware/CMake/releases/download/v$CMAKE_VERSION/cmake-$CMAKE_VERSION-macos-universal.tar.gz"
    rm -rf "$TOOLS_DIR/cmake-$CMAKE_VERSION"
    tar -xzf "$DL_DIR/cmake-$CMAKE_VERSION-macos-universal.tar.gz" -C "$TOOLS_DIR"
    mv "$TOOLS_DIR/cmake-$CMAKE_VERSION-macos-universal" "$TOOLS_DIR/cmake-$CMAKE_VERSION"
  fi
  step "cmake $("$CMAKE" --version | head -n 1 | awk '{print $3}')"

  if [ ! -x "$TOOLS_DIR/bin/pkgconf" ] || [ ! -f "$TOOLS_DIR/.pkgconf-$PKGCONF_VERSION" ]; then
    fetch "pkgconf-$PKGCONF_VERSION.tar.xz" "$PKGCONF_SHA256" \
      "https://distfiles.ariadne.space/pkgconf/pkgconf-$PKGCONF_VERSION.tar.xz"
    local src
    src="$(extract "pkgconf-$PKGCONF_VERSION.tar.xz" "pkgconf-$PKGCONF_VERSION")"
    in_dir "$src" pkgconf-configure env CFLAGS="-O2" ./configure --prefix="$TOOLS_DIR" \
      --disable-shared --enable-static --with-pkg-config-dir="$DEPS_DIR/lib/pkgconfig" \
      --with-system-libdir=/usr/lib --with-system-includedir=/usr/include
    in_dir "$src" pkgconf-make make -j"$JOBS"
    in_dir "$src" pkgconf-install make install
    touch "$TOOLS_DIR/.pkgconf-$PKGCONF_VERSION"
  fi
  cat >"$TOOLS_DIR/bin/pkg-config" <<EOF
#!/bin/sh
exec "$TOOLS_DIR/bin/pkgconf" --static "\$@"
EOF
  chmod +x "$TOOLS_DIR/bin/pkg-config"
  step "pkgconf $("$TOOLS_DIR/bin/pkgconf" --version)"
}

# ---------------------------------------------------------------------------
# .pc files for the libraries PHP takes from macOS. The SDK has their headers and
# link stubs but no pkg-config files; the binaries end up referencing /usr/lib/*.dylib.
# ---------------------------------------------------------------------------
sdk_version() { # sdk_version <header> <macro>
  sed -n "s/^#[[:space:]]*define[[:space:]]*$2[[:space:]]*\"\\([^\"]*\\)\".*/\\1/p" "$SDKROOT/usr/include/$1" | head -n 1
}

write_pc() { # write_pc <name> <version> <cflags> <libs> [requires]
  cat >"$DEPS_DIR/sdk-pkgconfig/$1.pc" <<EOF
Name: $1
Description: $1 from the macOS SDK
Version: $2
Requires: ${5:-}
Cflags: $3
Libs: $4
EOF
}

write_sdk_pc() {
  mkdir -p "$DEPS_DIR/sdk-pkgconfig"
  local inc="$SDKROOT/usr/include"
  write_pc zlib "$(sdk_version zlib.h ZLIB_VERSION)" "" "-lz"
  write_pc libxml-2.0 "$(sdk_version libxml2/libxml/xmlversion.h LIBXML_DOTTED_VERSION)" "-I$inc/libxml2" "-lxml2"
  write_pc libxslt "$(sdk_version libxslt/xsltconfig.h LIBXSLT_DOTTED_VERSION)" "" "-lxslt" libxml-2.0
  write_pc libexslt "$(sdk_version libexslt/exsltconfig.h LIBEXSLT_DOTTED_VERSION)" "" "-lexslt" libxslt
  write_pc sqlite3 "$(sdk_version sqlite3.h SQLITE_VERSION)" "" "-lsqlite3"
  write_pc libedit 3.0 "" "-ledit -lncurses"
  write_pc libcurl "$(sdk_version curl/curlver.h LIBCURL_VERSION)" "" "-lcurl"
  # ext/curl reads this to decide whether to run its OpenSSL locking checks. macOS's
  # libcurl uses LibreSSL, which needs none of them.
  echo 'supported_features=SSL IPv6 UnixSockets libz AsynchDNS Largefile' >>"$DEPS_DIR/sdk-pkgconfig/libcurl.pc"
  local f
  for f in "$DEPS_DIR"/sdk-pkgconfig/*.pc; do
    grep -q '^Version: [0-9]' "$f" || die "could not read the SDK version for $(basename "$f" .pc)"
  done
}

# ---------------------------------------------------------------------------
# Static libraries
# ---------------------------------------------------------------------------
build_deps() {
  local stamp="openssl-$OPENSSL_VERSION icu-$ICU_VERSION png-$LIBPNG_VERSION jpeg-$LIBJPEG_VERSION webp-$LIBWEBP_VERSION freetype-$FREETYPE_VERSION zip-$LIBZIP_VERSION sodium-$LIBSODIUM_VERSION onig-$ONIG_VERSION rev-$RECIPE_REV"
  if [ -f "$DEPS_DIR/STAMP" ] && [ "$(cat "$DEPS_DIR/STAMP")" = "$stamp" ]; then
    step "static libraries already built"
    write_sdk_pc
    return 0
  fi
  rm -rf "$DEPS_DIR"
  mkdir -p "$DEPS_DIR/lib/pkgconfig"
  write_sdk_pc
  local src

  fetch "openssl-$OPENSSL_VERSION.tar.gz" "$OPENSSL_SHA256" \
    "https://github.com/openssl/openssl/releases/download/openssl-$OPENSSL_VERSION/openssl-$OPENSSL_VERSION.tar.gz"
  src="$(extract "openssl-$OPENSSL_VERSION.tar.gz" "openssl-$OPENSSL_VERSION")"
  # OPENSSLDIR=/etc/ssl, like static-php-cli's builds: macOS keeps its CA bundle
  # (cert.pem) and an openssl.cnf there, which openssl_pkey_new() and friends need.
  in_dir "$src" openssl-configure ./Configure darwin64-arm64-cc \
    no-shared no-tests no-docs no-apps no-module \
    --prefix="$DEPS_DIR" --libdir=lib --openssldir=/etc/ssl "-mmacosx-version-min=$MACOS_MIN"
  in_dir "$src" openssl-make make -j"$JOBS"
  in_dir "$src" openssl-install make install_sw

  fetch "libpng-$LIBPNG_VERSION.tar.xz" "$LIBPNG_SHA256" \
    "https://download.sourceforge.net/libpng/libpng-$LIBPNG_VERSION.tar.xz"
  src="$(extract "libpng-$LIBPNG_VERSION.tar.xz" "libpng-$LIBPNG_VERSION")"
  configure_lib "$src" libpng --disable-tools --disable-tests

  fetch "libjpeg-turbo-$LIBJPEG_VERSION.tar.gz" "$LIBJPEG_SHA256" \
    "https://github.com/libjpeg-turbo/libjpeg-turbo/releases/download/$LIBJPEG_VERSION/libjpeg-turbo-$LIBJPEG_VERSION.tar.gz"
  src="$(extract "libjpeg-turbo-$LIBJPEG_VERSION.tar.gz" "libjpeg-turbo-$LIBJPEG_VERSION")"
  cmake_lib "$src" libjpeg -DENABLE_SHARED=OFF -DENABLE_STATIC=ON -DWITH_TURBOJPEG=OFF -DWITH_TOOLS=OFF -DWITH_TESTS=OFF

  fetch "libwebp-$LIBWEBP_VERSION.tar.gz" "$LIBWEBP_SHA256" \
    "https://storage.googleapis.com/downloads.webmproject.org/releases/webp/libwebp-$LIBWEBP_VERSION.tar.gz"
  src="$(extract "libwebp-$LIBWEBP_VERSION.tar.gz" "libwebp-$LIBWEBP_VERSION")"
  configure_lib "$src" libwebp --disable-gl --disable-sdl --disable-png --disable-jpeg \
    --disable-tiff --disable-gif --disable-wic --enable-libwebpmux --enable-libwebpdemux

  fetch "freetype-$FREETYPE_VERSION.tar.xz" "$FREETYPE_SHA256" \
    "https://download.savannah.gnu.org/releases/freetype/freetype-$FREETYPE_VERSION.tar.xz" \
    "https://downloads.sourceforge.net/project/freetype/freetype2/$FREETYPE_VERSION/freetype-$FREETYPE_VERSION.tar.xz"
  src="$(extract "freetype-$FREETYPE_VERSION.tar.xz" "freetype-$FREETYPE_VERSION")"
  configure_lib "$src" freetype --with-zlib=yes --with-png=no --with-bzip2=no \
    --with-harfbuzz=no --with-brotli=no

  fetch "libzip-$LIBZIP_VERSION.tar.xz" "$LIBZIP_SHA256" \
    "https://github.com/nih-at/libzip/releases/download/v$LIBZIP_VERSION/libzip-$LIBZIP_VERSION.tar.xz" \
    "https://libzip.org/download/libzip-$LIBZIP_VERSION.tar.xz"
  src="$(extract "libzip-$LIBZIP_VERSION.tar.xz" "libzip-$LIBZIP_VERSION")"
  # AES encryption through macOS CommonCrypto (part of libSystem).
  cmake_lib "$src" libzip -DENABLE_COMMONCRYPTO=ON -DENABLE_GNUTLS=OFF -DENABLE_MBEDTLS=OFF \
    -DENABLE_OPENSSL=OFF -DENABLE_WINDOWS_CRYPTO=OFF -DENABLE_BZIP2=ON -DENABLE_LZMA=OFF \
    -DENABLE_ZSTD=OFF -DBUILD_TOOLS=OFF -DBUILD_REGRESS=OFF -DBUILD_OSSFUZZ=OFF \
    -DBUILD_EXAMPLES=OFF -DBUILD_DOC=OFF

  fetch "libsodium-$LIBSODIUM_VERSION.tar.gz" "$LIBSODIUM_SHA256" \
    "https://github.com/jedisct1/libsodium/releases/download/$LIBSODIUM_VERSION-RELEASE/libsodium-$LIBSODIUM_VERSION.tar.gz" \
    "https://download.libsodium.org/libsodium/releases/libsodium-$LIBSODIUM_VERSION.tar.gz"
  src="$(extract "libsodium-$LIBSODIUM_VERSION.tar.gz" "libsodium-$LIBSODIUM_VERSION")"
  configure_lib "$src" libsodium

  fetch "onig-$ONIG_VERSION.tar.gz" "$ONIG_SHA256" \
    "https://github.com/kkos/oniguruma/releases/download/v$ONIG_VERSION/onig-$ONIG_VERSION.tar.gz"
  src="$(extract "onig-$ONIG_VERSION.tar.gz" "onig-$ONIG_VERSION")"
  configure_lib "$src" oniguruma

  local icu_tag="${ICU_VERSION//./-}"
  fetch "$ICU_FILE" "$ICU_SHA256" \
    "https://github.com/unicode-org/icu/releases/download/release-$icu_tag/$ICU_FILE"
  src="$(extract "$ICU_FILE" icu)"
  lib_env
  # Data linked into libicudata.a (no .dat file to find at run time).
  in_dir "$src/source" icu-configure ./runConfigureICU MacOSX --prefix="$DEPS_DIR" --libdir="$DEPS_DIR/lib" \
    --disable-shared --enable-static --with-data-packaging=static \
    --disable-samples --disable-tests --disable-extras --disable-layoutex
  in_dir "$src/source" icu-make make -j"$JOBS"
  in_dir "$src/source" icu-install make install

  unset CFLAGS CXXFLAGS LDFLAGS CPPFLAGS
  if ls "$DEPS_DIR"/lib/*.dylib >/dev/null 2>&1; then die "a library was built as a dylib: $(ls "$DEPS_DIR"/lib/*.dylib)"; fi
  local pc
  for pc in openssl libpng libjpeg libwebp freetype2 libzip libsodium oniguruma icu-uc icu-i18n icu-io; do
    "$PKG_CONFIG" --exists "$pc" || die "pkg-config can't find $pc"
  done
  echo "$stamp" >"$DEPS_DIR/STAMP"
}

# ---------------------------------------------------------------------------
# PHP
# ---------------------------------------------------------------------------
# Source fixes for a current Apple clang/SDK (PHP 7.4 predates both).
patch_php() {
  local src="$1"
  # ext/intl makes configure add -lstdc++, which current SDKs no longer ship; the C++
  # runtime on macOS is libc++.
  sed -i '' 's/LIBS="-lstdc++ \$LIBS"/LIBS="-lc++ $LIBS"/' "$src/configure"
  grep -q 'LIBS="-lc++ $LIBS"' "$src/configure" || die "configure patch (libc++) did not apply"
  # OpenSSL 3 dropped RSA_SSLV23_PADDING; PHP 8.0 guards the constant the same way.
  local ossl="$src/ext/openssl/openssl.c"
  if ! grep -q '^#ifdef RSA_SSLV23_PADDING' "$ossl"; then
    perl -0pi -e 's/(\tREGISTER_LONG_CONSTANT\("OPENSSL_SSLV23_PADDING", RSA_SSLV23_PADDING, CONST_CS\|CONST_PERSISTENT\);\n)/#ifdef RSA_SSLV23_PADDING\n$1#endif\n/' "$ossl"
  fi
  grep -q '^#ifdef RSA_SSLV23_PADDING' "$ossl" || die "openssl.c patch (RSA_SSLV23_PADDING) did not apply"
}

build_php() {
  fetch "php-$PHP_VERSION.tar.xz" "$PHP_SHA256" \
    "https://www.php.net/distributions/php-$PHP_VERSION.tar.xz" \
    "https://museum.php.net/php7/php-$PHP_VERSION.tar.xz"
  local src
  src="$(extract "php-$PHP_VERSION.tar.xz" "php-$PHP_VERSION")"
  patch_php "$src"

  # Diagnostics clang 15/16 turned into errors, for code (and configure checks) written
  # before them. -fno-strict-return: Apple clang otherwise traps when a non-void function
  # runs off its end, which older code does.
  # --without-pcre-jit (below): the PCRE2 10.35 bundled with PHP 7.4 can't allocate JIT memory on
  # Apple silicon (every regex would warn and fall back), and the build's own phar step dies of it.
  # -no_deduplicate: with -fvisibility=hidden, ld folds main() into an identical function
  # (configure's GD test has `char foobar () {}`) and then writes an entry point of 0, so
  # the test binary dies with SIGILL and configure reports "GD build test failed".
  local cwarn="-fno-strict-return -Wno-error=implicit-function-declaration -Wno-error=implicit-int -Wno-error=int-conversion -Wno-error=incompatible-function-pointer-types -Wno-error=incompatible-pointer-types -Wno-deprecated-non-prototype -Wno-deprecated-declarations -Wno-unused-but-set-variable"
  export CFLAGS="-O2 $ARCH_FLAGS $cwarn"
  export CXXFLAGS="-O2 $ARCH_FLAGS -fno-strict-return -Wno-deprecated-declarations"
  export CPPFLAGS=""
  export LDFLAGS="$ARCH_FLAGS -Wl,-no_deduplicate"
  local sdk="$SDKROOT/usr"
  in_dir "$src" php-configure ./configure \
    --prefix="$PHP_PREFIX" \
    --with-config-file-path="$PHP_PREFIX/etc" \
    --disable-rpath \
    --disable-all \
    --enable-cli --enable-fpm --disable-cgi --disable-phpdbg \
    --without-pear \
    --enable-opcache \
    --enable-bcmath --enable-calendar --enable-ctype --enable-dom --enable-exif \
    --enable-fileinfo --enable-filter --enable-ftp --enable-json --enable-mbstring \
    --enable-pcntl --enable-pdo --enable-phar --enable-posix --enable-session \
    --enable-shmop --enable-simplexml --enable-soap --enable-sockets \
    --enable-sysvmsg --enable-sysvsem --enable-sysvshm --enable-tokenizer \
    --enable-xml --enable-xmlreader --enable-xmlwriter --with-libxml \
    --enable-intl \
    --enable-gd --with-jpeg --with-webp --with-freetype \
    --with-openssl --with-curl --with-zlib --with-zip --with-sodium \
    --with-xsl --with-sqlite3 --with-pdo-sqlite \
    --enable-mysqlnd --with-mysqli=mysqlnd --with-pdo-mysql=mysqlnd \
    --with-bz2="$sdk" --with-iconv="$sdk" --with-libedit \
    --without-pcre-jit
  in_dir "$src" php-make make -j"$JOBS"
  PHP_SRC="$src"
  for f in sapi/cli/php sapi/fpm/php-fpm modules/opcache.so; do
    [ -f "$src/$f" ] || die "$f was not built"
  done

  # Headers + phpize + php-config for building Xdebug, installed into a scratch root
  # and re-pointed there (the real prefix is the always-empty /var/empty path).
  local root="$STAGE_DIR/php-root"
  rm -rf "$root"
  in_dir "$src" php-install-dev make install-headers install-build install-programs INSTALL_ROOT="$root"
  PHP_DEV="$root$PHP_PREFIX"
  # Point the dev tools at the staged tree (php-config quotes the prefix with ", phpize with ').
  sed -i '' -E "s#^prefix=[\"']$PHP_PREFIX[\"']#prefix=\"$PHP_DEV\"#" "$PHP_DEV/bin/php-config" "$PHP_DEV/bin/phpize"
  local tool
  for tool in php-config phpize; do
    grep -q "^prefix=\"$PHP_DEV\"" "$PHP_DEV/bin/$tool" || die "could not re-point $tool at $PHP_DEV"
  done
  sed -i '' "s#^php_cli_binary=.*#php_cli_binary=\"$src/sapi/cli/php\"#" "$PHP_DEV/bin/php-config"
  sed -i '' "s#^extension_dir=.*#extension_dir=\"$STAGE_DIR/ext-unused\"#" "$PHP_DEV/bin/php-config"
  unset CFLAGS CXXFLAGS CPPFLAGS LDFLAGS
}

build_xdebug() {
  fetch "xdebug-$XDEBUG_VERSION.tgz" "$XDEBUG_SHA256" "https://xdebug.org/files/xdebug-$XDEBUG_VERSION.tgz"
  local src
  src="$(extract "xdebug-$XDEBUG_VERSION.tgz" "xdebug-$XDEBUG_VERSION")"
  # phpize needs autoconf: use an installed one (Homebrew's is fine, it's a build tool).
  local ac
  ac="$(PATH="/opt/homebrew/bin:/usr/local/bin:$PATH" command -v autoconf || true)"
  [ -n "$ac" ] || die "phpize needs autoconf (brew install autoconf)"
  export PHP_AUTOCONF="$ac" PHP_AUTOHEADER="${ac%autoconf}autoheader"
  export CFLAGS="-O2 $ARCH_FLAGS -Wno-deprecated-non-prototype" LDFLAGS="$ARCH_FLAGS"
  in_dir "$src" xdebug-phpize "$PHP_DEV/bin/phpize"
  in_dir "$src" xdebug-configure ./configure --with-php-config="$PHP_DEV/bin/php-config" --enable-xdebug
  in_dir "$src" xdebug-make make -j"$JOBS"
  unset CFLAGS LDFLAGS PHP_AUTOCONF PHP_AUTOHEADER
  [ -f "$src/modules/xdebug.so" ] || die "xdebug.so was not built"
  XDEBUG_SO="$src/modules/xdebug.so"
}

stage_package() {
  local pkg="$STAGE_DIR/$PKG_NAME"
  rm -rf "$pkg"
  mkdir -p "$pkg"
  cp "$PHP_SRC/sapi/cli/php" "$pkg/php"
  cp "$PHP_SRC/sapi/fpm/php-fpm" "$pkg/php-fpm"
  cp "$PHP_SRC/modules/opcache.so" "$pkg/opcache.so"
  cp "$XDEBUG_SO" "$pkg/xdebug.so"
  local f
  for f in php php-fpm opcache.so xdebug.so; do
    finalize_binary "$pkg/$f"
    check_binary "$pkg/$f"
  done
  cp "$PHP_SRC/LICENSE" "$pkg/LICENSE"
  # The licenses of everything linked in, straight from the verified source tarballs.
  mkdir -p "$pkg/licenses"
  local entry tarball member dest
  for entry in \
    "xdebug-$XDEBUG_VERSION.tgz:xdebug-$XDEBUG_VERSION/LICENSE:xdebug-LICENSE.txt" \
    "openssl-$OPENSSL_VERSION.tar.gz:openssl-$OPENSSL_VERSION/LICENSE.txt:openssl-LICENSE.txt" \
    "$ICU_FILE:icu/LICENSE:icu-LICENSE.txt" \
    "libpng-$LIBPNG_VERSION.tar.xz:libpng-$LIBPNG_VERSION/LICENSE:libpng-LICENSE.txt" \
    "libjpeg-turbo-$LIBJPEG_VERSION.tar.gz:libjpeg-turbo-$LIBJPEG_VERSION/LICENSE.md:libjpeg-turbo-LICENSE.md" \
    "libjpeg-turbo-$LIBJPEG_VERSION.tar.gz:libjpeg-turbo-$LIBJPEG_VERSION/README.ijg:libjpeg-turbo-README.ijg" \
    "libwebp-$LIBWEBP_VERSION.tar.gz:libwebp-$LIBWEBP_VERSION/COPYING:libwebp-COPYING.txt" \
    "freetype-$FREETYPE_VERSION.tar.xz:freetype-$FREETYPE_VERSION/LICENSE.TXT:freetype-LICENSE.txt" \
    "libzip-$LIBZIP_VERSION.tar.xz:libzip-$LIBZIP_VERSION/LICENSE:libzip-LICENSE.txt" \
    "libsodium-$LIBSODIUM_VERSION.tar.gz:libsodium-$LIBSODIUM_VERSION/LICENSE:libsodium-LICENSE.txt" \
    "onig-$ONIG_VERSION.tar.gz:onig-$ONIG_VERSION/COPYING:oniguruma-COPYING.txt"; do
    IFS=: read -r tarball member dest <<<"$entry"
    tar -xOf "$DL_DIR/$tarball" "$member" >"$pkg/licenses/$dest" || die "no $member in $tarball"
  done
  {
    printf 'php=%s xdebug=%s macos-%s rev-%s\n' "$PHP_VERSION" "$XDEBUG_VERSION" "$MACOS_MIN" "$RECIPE_REV"
    printf 'Built by WP Dock scripts/build-php74.sh from php-%s.tar.xz (sha256 %s)\n' "$PHP_VERSION" "$PHP_SHA256"
    printf 'static: openssl-%s icu-%s libpng-%s libjpeg-turbo-%s libwebp-%s freetype-%s libzip-%s libsodium-%s oniguruma-%s\n' \
      "$OPENSSL_VERSION" "$ICU_VERSION" "$LIBPNG_VERSION" "$LIBJPEG_VERSION" "$LIBWEBP_VERSION" \
      "$FREETYPE_VERSION" "$LIBZIP_VERSION" "$LIBSODIUM_VERSION" "$ONIG_VERSION"
    printf 'from macOS: libxml2 libxslt libexslt libcurl sqlite3 zlib bzip2 iconv libedit\n'
    printf 'extensions: %s\n' "$EXPECTED_MODULES"
    printf 'toolchain: %s; SDK %s\n' "$(clang --version | head -n 1)" "$(xcrun --sdk macosx --show-sdk-version)"
    printf 'macos_min=%s arch=%s\n' "$MACOS_MIN" "$ARCH"
    printf 'built=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  } >"$pkg/BUILD_INFO"
  PKG_DIR="$pkg"
}

# ---------------------------------------------------------------------------
# Load test
# ---------------------------------------------------------------------------
FPM_PID=""
stop_fpm() {
  if [ -n "$FPM_PID" ]; then
    kill "$FPM_PID" 2>/dev/null || true
    wait "$FPM_PID" 2>/dev/null || true
  fi
  FPM_PID=""
}
trap stop_fpm EXIT

free_port() {
  local p
  for p in $(seq 29400 29499); do
    if ! nc -z 127.0.0.1 "$p" 2>/dev/null; then
      echo "$p"
      return 0
    fi
  done
  die "no free port for the load test"
}

load_test() {
  local pkg="$1"
  local t="$BUILD_DIR/test"
  rm -rf "$t"
  mkdir -p "$t"
  local php="$pkg/php" out
  out="$("$php" -n -v)" || die "php -v failed"
  [[ "$out" == "PHP $PHP_VERSION (cli)"* ]] || die "php -v reports:\n$out"
  step "load test: $(printf '%s' "$out" | head -n 1)"

  local mods missing="" m
  mods="$("$php" -n -m | tr 'A-Z' 'a-z')"
  for m in $EXPECTED_MODULES; do
    printf '%s\n' "$mods" | grep -qx "$m" || missing="$missing $m"
  done
  [ -z "$missing" ] || die "php -m is missing:$missing"
  step "load test: all $(echo "$EXPECTED_MODULES" | wc -w | tr -d ' ') extensions present"

  cat >"$t/smoke.php" <<'PHP'
<?php
$fail = [];
$check = function ($name, $ok) use (&$fail) { if (!$ok) $fail[] = $name; };
$gd = gd_info();
$check('gd jpeg', !empty($gd['JPEG Support']));
$check('gd png', !empty($gd['PNG Support']));
$check('gd webp', !empty($gd['WebP Support']));
$check('gd freetype', !empty($gd['FreeType Support']));
$im = imagecreatetruecolor(4, 4);
ob_start(); imagewebp($im); $webp = ob_get_clean();
$check('gd webp encode', substr($webp, 0, 4) === 'RIFF');
ob_start(); imagejpeg($im); $check('gd jpeg encode', substr(ob_get_clean(), 0, 2) === "\xFF\xD8");
$check('openssl version', strpos(OPENSSL_VERSION_TEXT, 'OpenSSL 3.') === 0);
$check('openssl random', strlen(openssl_random_pseudo_bytes(16)) === 16);
$check('openssl encrypt', openssl_decrypt(openssl_encrypt('x', 'aes-256-cbc', str_repeat('k', 32), 0, str_repeat('i', 16)), 'aes-256-cbc', str_repeat('k', 32), 0, str_repeat('i', 16)) === 'x');
$check('openssl pkey', openssl_pkey_new(['private_key_bits' => 2048]) !== false);
$check('openssl cafile', is_file(openssl_get_cert_locations()['default_cert_file']));
$check('curl', isset(curl_version()['version']));
$check('intl', (new NumberFormatter('de_DE', NumberFormatter::DECIMAL))->format(1234.5) === '1.234,5');
$check('intl idn', idn_to_ascii('bücher.example') === 'xn--bcher-kva.example');
$check('sodium', strlen(sodium_crypto_box_keypair()) === SODIUM_CRYPTO_BOX_KEYPAIRBYTES);
$check('mbregex', mb_ereg_replace('b+', 'x', 'abbbc') === 'axc');
$check('iconv', iconv('UTF-8', 'ISO-8859-1', 'é') === "\xE9");
$z = new ZipArchive();
$f = sys_get_temp_dir() . '/wpd-' . getmypid() . '.zip';
$check('zip write', $z->open($f, ZipArchive::CREATE | ZipArchive::OVERWRITE) === true && $z->addFromString('a.txt', 'hi') && $z->close());
$check('zip read', $z->open($f) === true && $z->getFromName('a.txt') === 'hi');
@unlink($f);
$check('pdo drivers', !array_diff(['mysql', 'sqlite'], PDO::getAvailableDrivers()));
$db = new PDO('sqlite::memory:');
$check('pdo sqlite', $db->query('select sqlite_version()')->fetchColumn() !== false);
$check('mysqli', class_exists('mysqli'));
$check('xsl', class_exists('XSLTProcessor'));
$check('soap', class_exists('SoapClient'));
$check('json', json_decode('{"a":1}', true) === ['a' => 1]);
$check('bz2', bzdecompress(bzcompress('abc')) === 'abc');
$check('zlib', gzdecode(gzencode('abc')) === 'abc');
$check('exif', function_exists('exif_read_data'));
ob_start(); imagepng($im); $png = ob_get_clean();
$check('fileinfo', (new finfo(FILEINFO_MIME_TYPE))->buffer($png) === 'image/png');
echo $fail ? 'FAIL: ' . implode(', ', $fail) : 'OK', "\n";
PHP
  out="$("$php" -n -d openssl.cafile= "$t/smoke.php" 2>&1)" || true
  [ "$out" = OK ] || die "smoke test: $out"
  step "load test: feature smoke test passed"

  out="$("$php" -n -d "zend_extension=$pkg/opcache.so" -d opcache.enable_cli=1 -r 'echo json_encode([opcache_get_status() !== false, phpversion("Zend OPcache")]);' 2>&1)"
  [ "$out" = "[true,\"$PHP_VERSION\"]" ] || die "OPcache did not load in the CLI: $out"
  out="$("$php" -n -d "zend_extension=$pkg/xdebug.so" -d xdebug.mode=debug -r 'echo phpversion("xdebug"), " ", implode(",", xdebug_info("mode"));' 2>&1)"
  [ "$out" = "$XDEBUG_VERSION debug" ] || die "Xdebug did not load in the CLI: $out"
  step "load test: OPcache and Xdebug $XDEBUG_VERSION load in the CLI"

  # One FastCGI request to php-fpm with OPcache and Xdebug loaded.
  cat >"$t/fcgi.php" <<'PHP'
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
fwrite($sock, $record(1, pack('nCx5', 1, 0)) . $record(4, $params) . $record(4, '') . $record(5, ''));
$stdout = $stderr = '';
while (strlen($hdr = (string) stream_get_contents($sock, 8)) === 8) {
    $h = unpack('Cversion/Ctype/nid/nlength/Cpadding', $hdr);
    $body = $h['length'] ? (string) stream_get_contents($sock, $h['length']) : '';
    if ($h['padding']) stream_get_contents($sock, $h['padding']);
    if ($h['type'] === 6) $stdout .= $body;
    elseif ($h['type'] === 7) $stderr .= $body;
    elseif ($h['type'] === 3) break;
}
if ($stderr !== '') fwrite(STDERR, $stderr);
echo $stdout;
PHP
  cat >"$t/info.php" <<'PHP'
<?php
echo json_encode(['sapi' => PHP_SAPI, 'php' => PHP_VERSION,
    'opcache' => function_exists('opcache_get_status') && opcache_get_status() !== false,
    'xdebug' => phpversion('xdebug')]);
PHP
  local port
  port="$(free_port)"
  cat >"$t/php-fpm.conf" <<EOF
[global]
pid = $t/php-fpm.pid
error_log = $t/php-fpm.log
daemonize = no

[www]
listen = 127.0.0.1:$port
listen.allowed_clients = 127.0.0.1
pm = static
pm.max_children = 1
catch_workers_output = yes
EOF
  "$pkg/php-fpm" --nodaemonize -n -d "zend_extension=$pkg/opcache.so" -d "zend_extension=$pkg/xdebug.so" \
    -d opcache.enable=1 -d xdebug.mode=develop --fpm-config "$t/php-fpm.conf" >"$t/php-fpm.out" 2>&1 &
  FPM_PID=$!
  for _ in $(seq 1 50); do
    grep -q 'ready to handle connections' "$t/php-fpm.log" 2>/dev/null && break
    kill -0 "$FPM_PID" 2>/dev/null || break
    sleep 0.2
  done
  grep -q 'ready to handle connections' "$t/php-fpm.log" 2>/dev/null ||
    die "php-fpm did not start:\n$(cat "$t/php-fpm.out" "$t/php-fpm.log" 2>/dev/null)"
  out="$("$php" -n "$t/fcgi.php" 127.0.0.1 "$port" "$t/info.php" 2>&1)" || true
  stop_fpm
  [[ "$out" == *"{\"sapi\":\"fpm-fcgi\",\"php\":\"$PHP_VERSION\",\"opcache\":true,\"xdebug\":\"$XDEBUG_VERSION\"}"* ]] ||
    die "unexpected php-fpm response:\n$out\n$(cat "$t/php-fpm.log")"
  if grep -qiE 'failed loading|symbol not found|ERROR:|ALERT:' "$t/php-fpm.out" "$t/php-fpm.log"; then
    die "php-fpm logged errors:\n$(cat "$t/php-fpm.out" "$t/php-fpm.log")"
  fi
  step "load test: php-fpm served a FastCGI request with OPcache and Xdebug"
  rm -rf "$t"
  step "load test: passed"
}

package() {
  mkdir -p "$OUT_DIR"
  local tarball="$OUT_DIR/$PKG_NAME.tar.gz"
  rm -f "$tarball" "$tarball.sha256"
  xattr -cr "$PKG_DIR" 2>/dev/null || true
  COPYFILE_DISABLE=1 tar -czf "$tarball" -C "$PKG_DIR" php php-fpm opcache.so xdebug.so LICENSE BUILD_INFO licenses
  (cd "$OUT_DIR" && shasum -a 256 "$PKG_NAME.tar.gz" >"$PKG_NAME.tar.gz.sha256")
  log "wrote $tarball ($(du -h "$tarball" | awk '{print $1}'), unpacked $(du -sh "$PKG_DIR" | awk '{print $1}'))"
  log "sha256 $(awk '{print $1}' "$tarball.sha256")"
}

install_into() {
  local dest="$1/services/php/$MINOR"
  rm -rf "$dest.new"
  mkdir -p "$(dirname "$dest")"
  cp -R "$PKG_DIR" "$dest.new"
  rm -rf "$dest"
  mv "$dest.new" "$dest"
  log "installed into $dest"
}

# ---------------------------------------------------------------------------

[ "$CLEAN" = 0 ] || rm -rf "$SRC_DIR" "$DEPS_DIR" "$STAGE_DIR" "$LOG_DIR" "$BUILD_DIR/test"
mkdir -p "$DL_DIR" "$SRC_DIR" "$STAGE_DIR" "$LOG_DIR" "$TOOLS_DIR"
rm -f "$LOG_DIR"/*.log

STAMP="php=$PHP_VERSION xdebug=$XDEBUG_VERSION macos-$MACOS_MIN rev-$RECIPE_REV"
if [ "$FORCE" = 0 ] && [ -f "$OUT_DIR/$PKG_NAME.tar.gz" ] && [ -f "$STAGE_DIR/$PKG_NAME/BUILD_INFO" ] &&
  [ "$(head -n 1 "$STAGE_DIR/$PKG_NAME/BUILD_INFO")" = "$STAMP" ]; then
  log "$OUT_DIR/$PKG_NAME.tar.gz is up to date (use --force to rebuild)"
  PKG_DIR="$STAGE_DIR/$PKG_NAME"
  [ -z "$INSTALL_DATA_DIR" ] || install_into "$INSTALL_DATA_DIR"
  exit 0
fi

log "scratch dir: $BUILD_DIR"
log "toolchain: $(clang --version | head -n 1); SDK $SDKROOT; target macOS $MACOS_MIN $ARCH; make -j$JOBS"
log "PHP $PHP_VERSION + Xdebug $XDEBUG_VERSION"
setup_tools
build_deps
build_php
build_xdebug
stage_package
load_test "$PKG_DIR"
package
[ -z "$INSTALL_DATA_DIR" ] || install_into "$INSTALL_DATA_DIR"

log "done in $((SECONDS / 60))m $((SECONDS % 60))s"
