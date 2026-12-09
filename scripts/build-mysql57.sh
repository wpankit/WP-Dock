#!/usr/bin/env bash
# Builds MySQL 5.7 for WP Dock (macOS arm64) from Oracle's source tarball, as an
# on-demand runtime the app downloads the first time a site picks MySQL 5.7.
#
# Oracle never shipped MySQL 5.7 for Apple Silicon, so this compiles the last 5.7
# release (with the Boost 1.59 headers it bundles) against a static OpenSSL 3.5.
# The result is self-contained: every binary links only macOS system libraries.
#
# Output (in --out, default ./dist/binaries, gitignored):
#   mysql-<version>-macos14-arm64.tar.gz          unpacks into mysql-<version>-macos14-arm64/
#       bin/   mysqld, mysql, mysqldump, mysqladmin, mysqlcheck, mysqlimport, mysqlshow,
#              mysqlbinlog, mysql_upgrade, mysql_tzinfo_to_sql, my_print_defaults, perror
#       share/ error messages and character sets (mysqld --basedir=<dir> finds them)
#       LICENSE, README   Oracle's (GPL-2.0 and the notices for what MySQL bundles)
#       SOURCE            where the source is and the exact changes made to it
#       licenses/         OpenSSL's license (linked statically)
#       BUILD_INFO
#   mysql-<version>-macos14-arm64.tar.gz.sha256
#
# The tarball has the same layout as Oracle's, so src/main/catalog.ts installs it like
# the 8.x downloads. Upload it to a GitHub release and add its sha256 to
# scripts/binaries.json.
#
# Before packaging, the build is load-tested: a throwaway data folder is initialised
# with --initialize-insecure, the server is started on 127.0.0.1 with the options the
# app uses, and the client tools run a few queries and a dump against it.
#
# Usage:
#   scripts/build-mysql57.sh              # build unless the output is already current
#   scripts/build-mysql57.sh --force      # rebuild even if the output is current
#   scripts/build-mysql57.sh --clean      # wipe the scratch build dir first (keeps downloads)
#   scripts/build-mysql57.sh --out DIR    # write the tarball to DIR
#   scripts/build-mysql57.sh --install DIR
#                                         # also unpack it into DIR/services/mysql/5.7, i.e. a
#                                         # WP Dock data folder (for testing without a release)
#
# Scratch dir: $WPDOCK_BUILD_DIR, default $TMPDIR/wp-dock-mysql57-build. A full build
# takes about 4 minutes on an 8-core M-series Mac and needs about 3 GB of disk.
#
# Needs Xcode (clang) and curl; CMake is downloaded into the scratch dir.
set -euo pipefail

# ---------------------------------------------------------------------------
# Pinned versions. MySQL: the SHA-256 of the tarball whose MD5 matched the one Oracle
# publishes on its archive download page (1a637fce4599d9bf5f1c81699f086274).
# OpenSSL and CMake: the SHA-256 values published next to their release files.
# ---------------------------------------------------------------------------
MYSQL_VERSION=5.7.44
MYSQL_SHA256=b8fe262c4679cb7bbc379a3f1addc723844db168628ce2acf78d33906849e491

OPENSSL_VERSION=3.5.10
OPENSSL_SHA256=809c73022dfbda5dc7c6c6908cb838d59cbbace61c02f4e6b5cbf0b3c456ca03

# Build tool only (never shipped). 3.31 is the last CMake that still configures
# projects declaring cmake_minimum_required < 3.5, as MySQL 5.7 does.
CMAKE_VERSION=3.31.10
CMAKE_SHA256=be9f3faeeaf7921cc2d77cea711dd5e6f72c63af2810cacd9205b3ce8d1593c9

MACOS_MIN=14.0
ARCH=arm64
MINOR="${MYSQL_VERSION%.*}"
PKG_NAME="mysql-$MYSQL_VERSION-macos${MACOS_MIN%%.*}-$ARCH"

# Compile-time prefix: a root-owned, always-empty directory. The app always passes
# --basedir/--datadir, so nothing is ever read from or written to it.
MYSQL_PREFIX=/var/empty/wp-dock/mysql-$MINOR

# Bump when the recipe changes in a way that should force a rebuild.
RECIPE_REV=2

# Programs that go into the package (everything else the build installs is dropped).
KEEP_BIN="mysqld mysql mysqldump mysqladmin mysqlcheck mysqlimport mysqlshow mysqlbinlog mysql_upgrade mysql_tzinfo_to_sql my_print_defaults perror"

# ---------------------------------------------------------------------------

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUILD_DIR="${WPDOCK_BUILD_DIR:-${TMPDIR:-/tmp}}"
BUILD_DIR="${BUILD_DIR%/}"
[ -n "${WPDOCK_BUILD_DIR:-}" ] || BUILD_DIR="$BUILD_DIR/wp-dock-mysql57-build"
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
# Keep Homebrew/MacPorts (openssl, zlib, icu, pkg-config...) out of sight so nothing
# links against a non-system library.
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
unset CPATH C_INCLUDE_PATH CPLUS_INCLUDE_PATH OBJC_INCLUDE_PATH LIBRARY_PATH \
  PKG_CONFIG PKG_CONFIG_PATH PKG_CONFIG_LIBDIR CFLAGS CPPFLAGS CXXFLAGS LDFLAGS LIBS \
  CC CXX CPP LD AR RANLIB DYLD_LIBRARY_PATH DYLD_FALLBACK_LIBRARY_PATH \
  DYLD_INSERT_LIBRARIES MAKEFLAGS MFLAGS ACLOCAL_PATH CMAKE_PREFIX_PATH 2>/dev/null || true
export MACOSX_DEPLOYMENT_TARGET="$MACOS_MIN"
SDKROOT="$(xcrun --sdk macosx --show-sdk-path)"
export SDKROOT
export CC=clang CXX=clang++
ARCH_FLAGS="-arch $ARCH -mmacosx-version-min=$MACOS_MIN"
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
    grep -E 'error:|Error [0-9]|CMake Error' "$LOG_DIR/$name.log" | head -n 20 >&2 || true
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

# extract <tarball> <into-dir> <top-dir>: fresh extraction (previous copy removed).
extract() {
  local tarball="$DL_DIR/$1" into="$2" top="$3"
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

# finalize_binary <path>: strip local/debug symbols and re-apply the ad-hoc signature
# arm64 requires.
finalize_binary() {
  strip -S -x "$1" 2>/dev/null
  codesign --force --sign - "$1" >/dev/null 2>&1
}

# ---------------------------------------------------------------------------
# Build tools
# ---------------------------------------------------------------------------
setup_cmake() {
  CMAKE="$TOOLS_DIR/cmake-$CMAKE_VERSION/CMake.app/Contents/bin/cmake"
  if [ -x "$CMAKE" ]; then
    step "cmake $CMAKE_VERSION (cached)"
    return 0
  fi
  fetch "cmake-$CMAKE_VERSION-macos-universal.tar.gz" "$CMAKE_SHA256" \
    "https://github.com/Kitware/CMake/releases/download/v$CMAKE_VERSION/cmake-$CMAKE_VERSION-macos-universal.tar.gz"
  rm -rf "$TOOLS_DIR/cmake-$CMAKE_VERSION"
  mkdir -p "$TOOLS_DIR"
  tar -xzf "$DL_DIR/cmake-$CMAKE_VERSION-macos-universal.tar.gz" -C "$TOOLS_DIR"
  mv "$TOOLS_DIR/cmake-$CMAKE_VERSION-macos-universal" "$TOOLS_DIR/cmake-$CMAKE_VERSION"
  # Downloaded with curl, so no quarantine attribute; make sure anyway.
  xattr -dr com.apple.quarantine "$TOOLS_DIR/cmake-$CMAKE_VERSION" 2>/dev/null || true
  [ -x "$CMAKE" ] || die "cmake not found at $CMAKE"
  step "cmake $("$CMAKE" --version | head -n 1)"
}

# ---------------------------------------------------------------------------
# OpenSSL (static libssl.a + libcrypto.a, linked into the server and clients)
# ---------------------------------------------------------------------------
build_openssl() {
  if [ -f "$DEPS_DIR/lib/libssl.a" ] && [ -f "$DEPS_DIR/.openssl-$OPENSSL_VERSION" ]; then
    step "openssl $OPENSSL_VERSION (already built)"
    return 0
  fi
  fetch "openssl-$OPENSSL_VERSION.tar.gz" "$OPENSSL_SHA256" \
    "https://github.com/openssl/openssl/releases/download/openssl-$OPENSSL_VERSION/openssl-$OPENSSL_VERSION.tar.gz"
  local src
  src="$(extract "openssl-$OPENSSL_VERSION.tar.gz" "$SRC_DIR" "openssl-$OPENSSL_VERSION")"
  rm -rf "$DEPS_DIR"
  # The OPENSSLDIR default is only read when no explicit CA file/dir is configured;
  # MySQL never reads it for its own TLS. Point it at an empty, root-owned folder.
  in_dir "$src" openssl-configure ./Configure darwin64-arm64-cc \
    no-shared no-tests no-docs no-apps no-module no-legacy \
    --prefix="$DEPS_DIR" --libdir=lib --openssldir=/var/empty/wp-dock/ssl \
    "-mmacosx-version-min=$MACOS_MIN"
  in_dir "$src" openssl-make make -j"$JOBS"
  in_dir "$src" openssl-install make install_sw
  if ls "$DEPS_DIR"/lib/*.dylib >/dev/null 2>&1; then die "OpenSSL was built as a dylib"; fi
  touch "$DEPS_DIR/.openssl-$OPENSSL_VERSION"
}

# ---------------------------------------------------------------------------
# MySQL
# ---------------------------------------------------------------------------
# Source fixes for a current Apple clang/libc++ (MySQL 5.7 predates both).
patch_mysql() {
  local src="$1"
  # Bundled zlib 1.2.13 defines fdopen() away whenever TARGET_OS_MAC is defined, which
  # current SDK headers always do (fixed upstream in zlib 1.2.13.1).
  sed -i '' 's/^#if defined(MACOS) || defined(TARGET_OS_MAC)$/#if defined(MACOS)/' \
    "$src/extra/zlib/zlib-1.2.13/zutil.h"
  grep -q '^#if defined(MACOS)$' "$src/extra/zlib/zlib-1.2.13/zutil.h" || die "zlib patch did not apply"

  # Boost 1.59's numeric conversion code (used by the GIS functions) instantiates
  # mpl::integral_c on these enums, whose prior/next members cast out-of-range values
  # to the enum in a constant expression. Clang 16+ rejects that as an error that can
  # no longer be turned off. A fixed underlying type makes every int value valid.
  local nc="$src/boost/boost_1_59_0/boost/numeric/conversion" e
  for e in int_float_mixture sign_mixture udt_builtin_mixture; do
    sed -i '' "s/^  enum ${e}_enum\$/  enum ${e}_enum : int/" "$nc/${e}_enum.hpp"
    grep -q "enum ${e}_enum : int" "$nc/${e}_enum.hpp" || die "boost $e patch did not apply"
  done
  sed -i '' 's/^enum range_check_result$/enum range_check_result : int/' "$nc/converter_policies.hpp"
  grep -q 'enum range_check_result : int' "$nc/converter_policies.hpp" || die "boost range_check_result patch did not apply"
}

build_mysql() {
  local src
  src="$(extract "mysql-boost-$MYSQL_VERSION.tar.gz" "$SRC_DIR" "mysql-$MYSQL_VERSION")"
  patch_mysql "$src"

  # Warnings clang 16+ turned into errors, for code written before them.
  local cwarn="-Wno-error=implicit-function-declaration -Wno-error=incompatible-function-pointer-types -Wno-error=int-conversion -Wno-error=incompatible-pointer-types -Wno-deprecated-non-prototype -Wno-deprecated-declarations"
  local cxxwarn="-Wno-deprecated-declarations -Wno-register -Wno-deprecated-register -Wno-enum-constexpr-conversion -Wno-c++11-narrowing -Wno-reserved-user-defined-literal"

  local bld="$SRC_DIR/mysql-build"
  rm -rf "$bld"
  mkdir -p "$bld"
  in_dir "$bld" mysql-cmake "$CMAKE" "$src" \
    -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_INSTALL_PREFIX="$MYSQL_PREFIX" \
    -DINSTALL_LAYOUT=STANDALONE \
    -DCMAKE_OSX_ARCHITECTURES="$ARCH" \
    -DCMAKE_OSX_DEPLOYMENT_TARGET="$MACOS_MIN" \
    -DCMAKE_OSX_SYSROOT="$SDKROOT" \
    -DCMAKE_C_COMPILER=clang -DCMAKE_CXX_COMPILER=clang++ \
    -DCMAKE_C_FLAGS="$cwarn" \
    -DCMAKE_CXX_FLAGS="-std=gnu++11 $cxxwarn" \
    -DCMAKE_FIND_FRAMEWORK=NEVER \
    -DCMAKE_IGNORE_PATH="/opt/homebrew;/usr/local;/opt/local" \
    -DWITH_BOOST="$src/boost" -DDOWNLOAD_BOOST=OFF \
    -DWITH_SSL="$DEPS_DIR" \
    -DWITH_ZLIB=bundled -DWITH_LZ4=bundled -DWITH_EDITLINE=bundled \
    -DWITH_LIBEVENT=bundled -DWITH_PROTOBUF=bundled \
    -DWITH_RAPID=OFF \
    -DWITH_UNIT_TESTS=OFF \
    -DWITH_EMBEDDED_SERVER=OFF \
    -DWITH_INNODB_MEMCACHED=OFF \
    -DWITH_DEBUG=OFF \
    -DENABLED_LOCAL_INFILE=ON \
    -DDEFAULT_CHARSET=utf8mb4 -DDEFAULT_COLLATION=utf8mb4_unicode_ci \
    -DINSTALL_MYSQLTESTDIR= \
    -DCOMPILATION_COMMENT="WP Dock build"
  in_dir "$bld" mysql-make make -j"$JOBS"
  rm -rf "$STAGE_DIR/install"
  in_dir "$bld" mysql-install make install DESTDIR="$STAGE_DIR/install"
  MYSQL_INSTALL="$STAGE_DIR/install$MYSQL_PREFIX"
  [ -x "$MYSQL_INSTALL/bin/mysqld" ] || die "mysqld was not installed"
}

# Copy what a local dev server needs into the package tree.
stage_package() {
  local pkg="$STAGE_DIR/$PKG_NAME"
  rm -rf "$pkg"
  mkdir -p "$pkg/bin" "$pkg/share"
  local b
  for b in $KEEP_BIN; do
    [ -x "$MYSQL_INSTALL/bin/$b" ] || die "missing program $b"
    cp "$MYSQL_INSTALL/bin/$b" "$pkg/bin/$b"
    finalize_binary "$pkg/bin/$b"
    check_binary "$pkg/bin/$b"
  done
  # share/: error messages per language, character set definitions and the SQL used by
  # mysql_upgrade. No docs, man pages or test suite.
  cp -R "$MYSQL_INSTALL/share/." "$pkg/share/"
  rm -rf "$pkg/share/man" "$pkg/share/info" "$pkg/share/aclocal" "$pkg/share/mysql-test"
  cp "$MYSQL_INSTALL/LICENSE" "$pkg/LICENSE"
  cp "$MYSQL_INSTALL/README" "$pkg/README"
  mkdir -p "$pkg/licenses"
  tar -xzOf "$DL_DIR/openssl-$OPENSSL_VERSION.tar.gz" "openssl-$OPENSSL_VERSION/LICENSE.txt" >"$pkg/licenses/openssl-LICENSE.txt"
  cat >"$pkg/SOURCE" <<EOF
MySQL Community Server $MYSQL_VERSION for WP Dock (macOS $MACOS_MIN+, $ARCH)

Complete corresponding source:
  https://cdn.mysql.com/archives/mysql-$MINOR/mysql-boost-$MYSQL_VERSION.tar.gz
  (SHA-256 $MYSQL_SHA256)
  plus the changes below, made by scripts/build-mysql57.sh in
  https://github.com/wpankit/WP-Dock, which is the complete build recipe.

Changes to the source (build fixes for current Apple clang and macOS SDKs only):
  - extra/zlib/zlib-1.2.13/zutil.h: "#if defined(MACOS) || defined(TARGET_OS_MAC)"
    becomes "#if defined(MACOS)", so fdopen() is no longer defined away (as in
    zlib 1.2.13.1).
  - boost/boost_1_59_0/boost/numeric/conversion/{int_float_mixture,sign_mixture,
    udt_builtin_mixture}_enum.hpp and converter_policies.hpp: the enums
    int_float_mixture_enum, sign_mixture_enum, udt_builtin_mixture_enum and
    range_check_result get a fixed underlying type (": int").

Linked statically: OpenSSL $OPENSSL_VERSION (Apache-2.0, licenses/openssl-LICENSE.txt),
  https://github.com/openssl/openssl/releases/download/openssl-$OPENSSL_VERSION/openssl-$OPENSSL_VERSION.tar.gz
EOF
  {
    printf 'mysql=%s openssl=%s macos-%s rev-%s\n' "$MYSQL_VERSION" "$OPENSSL_VERSION" "$MACOS_MIN" "$RECIPE_REV"
    printf 'Built by WP Dock scripts/build-mysql57.sh from mysql-boost-%s.tar.gz (sha256 %s)\n' "$MYSQL_VERSION" "$MYSQL_SHA256"
    printf 'OpenSSL %s linked statically; boost %s headers (bundled)\n' "$OPENSSL_VERSION" 1.59.0
    printf 'toolchain: %s; SDK %s\n' "$(clang --version | head -n 1)" "$(xcrun --sdk macosx --show-sdk-version)"
    printf 'macos_min=%s arch=%s\n' "$MACOS_MIN" "$ARCH"
    printf 'built=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  } >"$pkg/BUILD_INFO"
  PKG_DIR="$pkg"
}

# ---------------------------------------------------------------------------
# Load test: initialise, start, query, dump, shut down (the way the app does).
# ---------------------------------------------------------------------------
TEST_PID=""
stop_test_server() {
  if [ -n "$TEST_PID" ] && kill -0 "$TEST_PID" 2>/dev/null; then
    kill "$TEST_PID" 2>/dev/null || true
    for _ in $(seq 1 60); do kill -0 "$TEST_PID" 2>/dev/null || break; sleep 0.5; done
    kill -9 "$TEST_PID" 2>/dev/null || true
  fi
  TEST_PID=""
}
trap stop_test_server EXIT

free_port() {
  local p
  for p in $(seq 23306 23399); do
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
  mkdir -p "$t/data" "$t/tmp"
  # Unix socket paths are limited to 104 bytes; keep it short.
  local sock
  sock="$(mktemp -u /tmp/wpd57.XXXXXX).sock"
  local port
  port="$(free_port)"
  local base=(--no-defaults "--basedir=$pkg" "--datadir=$t/data")
  step "load test: initialise data folder"
  "$pkg/bin/mysqld" "${base[@]}" --initialize-insecure "--log-error=$t/error.log" ||
    { tail -n 30 "$t/error.log" >&2; die "mysqld --initialize-insecure failed"; }
  step "load test: start mysqld on 127.0.0.1:$port"
  "$pkg/bin/mysqld" "${base[@]}" "--port=$port" --bind-address=127.0.0.1 "--socket=$sock" \
    --skip-name-resolve "--pid-file=$t/mysqld.pid" "--log-error=$t/error.log" "--tmpdir=$t/tmp" \
    --max-allowed-packet=1G --innodb-buffer-pool-size=128M --performance-schema=OFF --skip-log-bin \
    --character-set-server=utf8mb4 --collation-server=utf8mb4_unicode_ci \
    --sql-mode=ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION &
  TEST_PID=$!
  local up=0
  for _ in $(seq 1 120); do
    if "$pkg/bin/mysqladmin" --no-defaults -uroot "--socket=$sock" ping >/dev/null 2>&1; then
      up=1
      break
    fi
    kill -0 "$TEST_PID" 2>/dev/null || break
    sleep 0.5
  done
  [ "$up" = 1 ] || { tail -n 30 "$t/error.log" >&2; die "mysqld did not come up"; }
  local mysql=("$pkg/bin/mysql" --no-defaults -uroot "--socket=$sock" --batch --skip-column-names)
  "${mysql[@]}" -e "ALTER USER 'root'@'localhost' IDENTIFIED BY 'root'; CREATE USER IF NOT EXISTS 'root'@'127.0.0.1' IDENTIFIED BY 'root'; GRANT ALL PRIVILEGES ON *.* TO 'root'@'127.0.0.1' WITH GRANT OPTION; FLUSH PRIVILEGES;" ||
    die "could not add users"
  local tcp=("$pkg/bin/mysql" --no-defaults -uroot -proot -h127.0.0.1 "-P$port" --default-character-set=utf8mb4 --batch --skip-column-names)
  local v
  v="$("${tcp[@]}" -e 'SELECT VERSION()' 2>/dev/null)"
  [[ "$v" == "$MYSQL_VERSION"* ]] || die "server reports version '$v'"
  step "load test: server $v over TCP"
  "${tcp[@]}" -e "CREATE DATABASE wpd CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
    CREATE TABLE wpd.t (id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, s LONGTEXT, d DATETIME NOT NULL DEFAULT '0000-00-00 00:00:00') ENGINE=InnoDB;
    INSERT INTO wpd.t (s) VALUES ('héllo ✓'), (REPEAT('x', 100000));" 2>/dev/null || die "SQL test failed"
  local n
  n="$("${tcp[@]}" -e "SELECT COUNT(*), SUM(LENGTH(s)) FROM wpd.t" 2>/dev/null)"
  [ "$n" = "$(printf '2\t100010')" ] || die "unexpected query result '$n'"
  "${tcp[@]}" -e "SHOW VARIABLES LIKE 'have_ssl'" 2>/dev/null | grep -q YES || die "server has no TLS support"
  "$pkg/bin/mysqldump" --no-defaults -uroot -proot -h127.0.0.1 "-P$port" --single-transaction \
    --routines --triggers --events --hex-blob --default-character-set=utf8mb4 wpd >"$t/dump.sql" 2>/dev/null ||
    die "mysqldump failed"
  grep -q 'CREATE TABLE `t`' "$t/dump.sql" || die "dump has no table"
  step "load test: mysqldump ok ($(wc -c <"$t/dump.sql" | tr -d ' ') bytes)"
  "$pkg/bin/mysqladmin" --no-defaults -uroot -proot -h127.0.0.1 "-P$port" shutdown 2>/dev/null ||
    die "mysqladmin shutdown failed"
  for _ in $(seq 1 60); do kill -0 "$TEST_PID" 2>/dev/null || break; sleep 0.5; done
  kill -0 "$TEST_PID" 2>/dev/null && die "mysqld did not shut down"
  TEST_PID=""
  rm -f "$sock"
  grep -E '\[ERROR\]' "$t/error.log" && die "errors in the server log ($t/error.log)"
  rm -rf "$t"
  step "load test: passed"
}

package() {
  mkdir -p "$OUT_DIR"
  local tarball="$OUT_DIR/$PKG_NAME.tar.gz"
  rm -f "$tarball" "$tarball.sha256"
  # Clear extended attributes so tar doesn't add AppleDouble (._*) entries.
  xattr -cr "$PKG_DIR" 2>/dev/null || true
  COPYFILE_DISABLE=1 tar -czf "$tarball" -C "$STAGE_DIR" "$PKG_NAME"
  (cd "$OUT_DIR" && shasum -a 256 "$PKG_NAME.tar.gz" >"$PKG_NAME.tar.gz.sha256")
  log "wrote $tarball ($(du -h "$tarball" | awk '{print $1}'), unpacked $(du -sh "$PKG_DIR" | awk '{print $1}'))"
  log "sha256 $(awk '{print $1}' "$tarball.sha256")"
}

install_into() {
  local dest="$1/services/mysql/$MINOR"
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

STAMP="mysql=$MYSQL_VERSION openssl=$OPENSSL_VERSION macos-$MACOS_MIN rev-$RECIPE_REV"
if [ "$FORCE" = 0 ] && [ -f "$OUT_DIR/$PKG_NAME.tar.gz" ] && [ -f "$STAGE_DIR/$PKG_NAME/BUILD_INFO" ] &&
  [ "$(head -n 1 "$STAGE_DIR/$PKG_NAME/BUILD_INFO")" = "$STAMP" ]; then
  log "$OUT_DIR/$PKG_NAME.tar.gz is up to date (use --force to rebuild)"
  PKG_DIR="$STAGE_DIR/$PKG_NAME"
  [ -z "$INSTALL_DATA_DIR" ] || install_into "$INSTALL_DATA_DIR"
  exit 0
fi

log "scratch dir: $BUILD_DIR"
log "toolchain: $(clang --version | head -n 1); SDK $SDKROOT; target macOS $MACOS_MIN $ARCH; make -j$JOBS"
log "MySQL $MYSQL_VERSION (OpenSSL $OPENSSL_VERSION static)"
fetch "mysql-boost-$MYSQL_VERSION.tar.gz" "$MYSQL_SHA256" \
  "https://cdn.mysql.com/archives/mysql-$MINOR/mysql-boost-$MYSQL_VERSION.tar.gz" \
  "https://downloads.mysql.com/archives/get/p/23/file/mysql-boost-$MYSQL_VERSION.tar.gz"
setup_cmake
build_openssl
build_mysql
stage_package
load_test "$PKG_DIR"
package
[ -z "$INSTALL_DATA_DIR" ] || install_into "$INSTALL_DATA_DIR"

log "done in $((SECONDS / 60))m $((SECONDS % 60))s"
