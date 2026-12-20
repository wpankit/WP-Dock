import { createHash } from 'node:crypto'
import {
  chmodSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
} from 'node:fs'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import spec from '../../scripts/binaries.json'
import type { Environment, VersionOption, WebServer } from '../shared/types'
import { bin, dataPath, hasApache, hasNginx, vendorDir } from './paths'
import { exe, isWin, tarBin } from './platform'
import { runOk } from './util/proc'

/**
 * Versioned runtimes. Bundled versions ship in vendor/<kind>/<minor>; the rest are downloaded on first
 * use into ~/Library/Application Support/WP Dock/services/<kind>/<minor>, from the same pinned URLs
 * `npm run fetch-binaries` uses (scripts/binaries.json). On Windows they are the official builds named in
 * each `win32` block there: PHP from windows.php.net (php-cgi.exe instead of php-fpm), MySQL from Oracle.
 */
export type RuntimeKind = 'php' | 'mysql'

const byVersion = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })
export const PHP_VERSIONS = Object.keys(spec.php.versions).sort(byVersion)
export const MYSQL_VERSIONS = Object.keys(spec.mysql.versions).sort(byVersion)
export const DEFAULT_PHP = spec.php.default
export const DEFAULT_MYSQL = spec.mysql.default

const LABEL: Record<RuntimeKind, string> = { php: 'PHP', mysql: 'MySQL' }
const MARKER: Record<RuntimeKind, string> = {
  php: isWin ? 'php-cgi.exe' : 'php-fpm',
  mysql: path.join('bin', exe('mysqld')),
}
const sha256s = (spec as { sha256?: Record<string, string> }).sha256 ?? {}

/**
 * PHP versions static-php-cli doesn't build (7.4) come from WP Dock's own builds (scripts/build-php74.sh):
 * one archive with php, php-fpm and the zend_extensions it needs (opcache.so, and xdebug.so when `xdebug`).
 */
interface PhpBuild {
  url: string
  xdebug?: boolean
}
const phpBuilds: Record<string, PhpBuild> = isWin
  ? {}
  : ((spec.php as { builds?: Record<string, PhpBuild> }).builds ?? {})

interface WinPhp {
  urls: string[]
  vs: Record<string, string>
}
const winPhp = (spec.php as { win32?: WinPhp }).win32
const winMysqlUrls = (spec.mysql as { win32?: { urls: string[] } }).win32?.urls ?? []

export function fullVersion(kind: RuntimeKind, minor: string): string {
  if (kind === 'php') return (spec.php.versions as Record<string, string>)[minor] ?? minor
  return (spec.mysql.versions as Record<string, { version: string }>)[minor]?.version ?? minor
}

function candidates(kind: RuntimeKind, minor: string): string[] {
  return [path.join(vendorDir(), kind, minor), dataPath('services', kind, minor)]
}

export function installDir(kind: RuntimeKind, minor: string): string | null {
  return candidates(kind, minor).find((d) => existsSync(path.join(d, MARKER[kind]))) ?? null
}

export const isInstalled = (kind: RuntimeKind, minor: string) => installDir(kind, minor) !== null

function requireDir(kind: RuntimeKind, minor: string): string {
  const dir = installDir(kind, minor)
  if (!dir) throw new Error(`${LABEL[kind]} ${minor} is not installed`)
  return dir
}

export const phpBin = (minor: string) => path.join(requireDir('php', minor), exe('php'))
export const phpFpmBin = (minor: string) => path.join(requireDir('php', minor), 'php-fpm')
/** Windows has no PHP-FPM: php-cgi.exe serves FastCGI there, with its own pool of workers. */
export const phpCgiBin = (minor: string) => path.join(requireDir('php', minor), 'php-cgi.exe')

/**
 * A zend_extension shipped next to the PHP binaries (PHP 7.4's opcache.so and xdebug.so). The 8.x static
 * builds have OPcache compiled in and take Xdebug from vendor/xdebug instead. On Windows it's a DLL in ext/.
 */
export function phpZendExtension(minor: string, name: 'opcache' | 'xdebug'): string | null {
  const dir = installDir('php', minor)
  const so = dir ? (isWin ? path.join(dir, 'ext', `php_${name}.dll`) : path.join(dir, `${name}.so`)) : null
  return so && existsSync(so) ? so : null
}

/**
 * The extensions WordPress and its plugins expect, in load order (exif after mbstring). The Windows builds
 * ship them as DLLs in ext/ that php.ini has to load; the macOS static builds have them compiled in.
 */
const WIN_EXTENSIONS = [
  'bz2',
  'curl',
  'fileinfo',
  'gd',
  'gd2',
  'gettext',
  'gmp',
  'intl',
  'mbstring',
  'exif',
  'mysqli',
  'openssl',
  'pdo_mysql',
  'pdo_sqlite',
  'sqlite3',
  'soap',
  'sockets',
  'sodium',
  'xsl',
  'zip',
]

/** Windows: the ext/ folder and the extensions in it to load (those this PHP version has). */
export function phpWindowsExtensions(minor: string): { dir: string; names: string[] } {
  const dir = path.join(requireDir('php', minor), 'ext')
  return { dir, names: WIN_EXTENSIONS.filter((n) => existsSync(path.join(dir, `php_${n}.dll`))) }
}

/** Xdebug for a PHP version: the one in its download, else the one built into vendor/xdebug. */
export function xdebugSo(minor: string): string | null {
  const own = phpZendExtension(minor, 'xdebug')
  if (own) return own
  return existsSync(bin.xdebug(minor)) ? bin.xdebug(minor) : null
}

/** PHP versions that have Xdebug, installed or not (a download that ships Xdebug counts). */
function xdebugVersions(): string[] {
  return PHP_VERSIONS.filter((v) => xdebugSo(v) !== null || phpBuilds[v]?.xdebug === true)
}

export const mysqlBase = (minor: string) => requireDir('mysql', minor)
export const mysqlBinDir = (minor: string) => path.join(requireDir('mysql', minor), 'bin')

/** MySQL client tools for jobs that don't care about the server version (8.x clients talk to any 5.7+/8.x server). */
export function clientBinDir(prefer?: string): string {
  const order = [prefer, DEFAULT_MYSQL, ...[...MYSQL_VERSIONS].reverse()].filter(Boolean) as string[]
  for (const v of order) {
    const dir = installDir('mysql', v)
    if (dir) return path.join(dir, 'bin')
  }
  throw new Error('No MySQL installation found. Run "npm run fetch-binaries".')
}

/** Newest installed PHP, for tools (Adminer) that don't belong to a site. */
export function anyPhp(): string {
  const v = [...PHP_VERSIONS].reverse().find((m) => isInstalled('php', m))
  if (!v) throw new Error('No PHP installation found. Run "npm run fetch-binaries".')
  return v
}

/** Closest supported PHP for a version string like "7.4.30" or "8.2.23". */
export function nearestPhp(version: string): string {
  const minor = version.split('.').slice(0, 2).join('.')
  if (PHP_VERSIONS.includes(minor)) return minor
  return byVersion(minor, PHP_VERSIONS[0]) < 0 ? PHP_VERSIONS[0] : PHP_VERSIONS[PHP_VERSIONS.length - 1]
}

/** Closest supported MySQL for a server version like "5.7.28" or "8.0.35" (5.6 maps to 5.7, 8.1+ to the newest). */
export function nearestMysql(version: string): string {
  const minor = version.split('.').slice(0, 2).join('.')
  if (MYSQL_VERSIONS.includes(minor)) return minor
  return byVersion(minor, MYSQL_VERSIONS[0]) < 0 ? MYSQL_VERSIONS[0] : MYSQL_VERSIONS[MYSQL_VERSIONS.length - 1]
}

export function environment(): Environment {
  const opts = (kind: RuntimeKind, list: string[]): VersionOption[] =>
    [...list].reverse().map((v) => ({ version: v, full: fullVersion(kind, v), installed: isInstalled(kind, v) }))
  const webServers: Environment['webServers'] = [
    { id: 'nginx', label: 'nginx', available: hasNginx() },
    { id: 'apache', label: 'Apache', available: hasApache() },
    { id: 'caddy', label: 'Caddy', available: true },
  ]
  const defaultWeb: WebServer = hasNginx() ? 'nginx' : 'caddy'
  return {
    php: opts('php', PHP_VERSIONS),
    mysql: opts('mysql', MYSQL_VERSIONS),
    webServers,
    defaults: { php: DEFAULT_PHP, mysql: DEFAULT_MYSQL, webServer: defaultWeb },
    xdebug: xdebugVersions(),
  }
}

// ---- on-demand installer --------------------------------------------------------------------------

export interface InstallReporter {
  log: (line: string) => void
  progress: (fraction: number | undefined) => void
}

const fill = (tpl: string, vars: Record<string, string>) => tpl.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? `{${k}}`)
const inflight = new Map<string, Promise<void>>()

export async function download(url: string, dest: string, report: InstallReporter): Promise<void> {
  const res = await fetch(url, { redirect: 'follow' })
  if (!res.ok || !res.body) throw new Error(`Download failed: ${url} (HTTP ${res.status})`)
  const total = Number(res.headers.get('content-length')) || 0
  let got = 0
  let last = 0
  const counter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      got += chunk.length
      if (total && got / total - last >= 0.01) {
        last = got / total
        report.progress(last)
      }
      cb(null, chunk)
    },
  })
  report.log(`Downloading ${path.basename(url)}${total ? ` (${(total / 1048576).toFixed(0)} MB)` : ''}…`)
  await pipeline(Readable.fromWeb(res.body as never), counter, createWriteStream(dest))
  report.progress(undefined)
}

async function verify(file: string, key: string): Promise<void> {
  const expected = sha256s[key]
  if (!expected) return
  const h = createHash('sha256')
  await pipeline(createReadStream(file), h)
  if (h.digest('hex') !== expected) throw new Error(`Checksum mismatch for ${path.basename(file)}`)
}

async function downloadFirst(urls: string[], dest: string, key: string, report: InstallReporter): Promise<void> {
  let lastErr: unknown
  for (const url of urls) {
    try {
      await download(url, dest, report)
      await verify(dest, key)
      return
    } catch (err) {
      lastErr = err
      report.log(`  ${(err as Error).message}`)
    }
  }
  throw lastErr
}

async function installPhp(minor: string, report: InstallReporter): Promise<void> {
  const version = fullVersion('php', minor)
  const tmp = dataPath('services', '.tmp', `php-${minor}`)
  rmSync(tmp, { recursive: true, force: true })
  const out = path.join(tmp, 'out')
  mkdirSync(out, { recursive: true })
  try {
    const own = phpBuilds[minor]
    if (isWin) {
      if (!winPhp) throw new Error('No Windows PHP downloads are listed')
      const archive = path.join(tmp, 'php.zip')
      const vars = { version, vs: winPhp.vs[minor] ?? '' }
      await downloadFirst(
        winPhp.urls.map((u) => fill(u, vars)),
        archive,
        `php-${version}-win32`,
        report,
      )
      report.log('Unpacking…')
      await runOk(tarBin(), ['-xf', archive, '-C', out])
      rmSync(archive, { force: true })
    } else if (own) {
      // WP Dock's own build: one flat archive (php, php-fpm, opcache.so, xdebug.so).
      const archive = path.join(tmp, 'php.tar.gz')
      await downloadFirst([fill(own.url, { version })], archive, `php-${version}`, report)
      await runOk(tarBin(), ['-xzf', archive, '-C', out])
    } else {
      for (const kind of ['cli', 'fpm']) {
        const archive = path.join(tmp, `${kind}.tar.gz`)
        await downloadFirst([fill(spec.php.url, { version, kind })], archive, `php-${version}-${kind}`, report)
        await runOk(tarBin(), ['-xzf', archive, '-C', out])
      }
    }
    if (!isWin) for (const b of ['php', 'php-fpm']) chmodSync(path.join(out, b), 0o755)
    const dest = dataPath('services', 'php', minor)
    rmSync(dest, { recursive: true, force: true })
    mkdirSync(path.dirname(dest), { recursive: true })
    renameSync(out, dest)
    report.log(`PHP ${version} installed`)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

async function installMysql(minor: string, report: InstallReporter): Promise<void> {
  const entry = (spec.mysql.versions as Record<string, { version: string; urls: string[] }>)[minor]
  if (!entry) throw new Error(`Unknown MySQL version ${minor}`)
  const tmp = dataPath('services', '.tmp', `mysql-${minor}`)
  rmSync(tmp, { recursive: true, force: true })
  const out = path.join(tmp, 'out')
  mkdirSync(out, { recursive: true })
  try {
    const archive = path.join(tmp, isWin ? 'mysql.zip' : 'mysql.tar.gz')
    const urls = (isWin ? winMysqlUrls : entry.urls).map((u) => fill(u, { version: entry.version, minor }))
    await downloadFirst(urls, archive, `mysql-${entry.version}${isWin ? '-win32' : ''}`, report)
    report.log('Unpacking…')
    await runOk(tarBin(), [isWin ? '-xf' : '-xzf', archive, '-C', out])
    rmSync(archive, { force: true })
    const top = readdirSync(out).find((n) => n.startsWith('mysql-'))
    if (!top) throw new Error('Unexpected MySQL archive layout')
    const base = path.join(out, top)
    for (const p of spec.mysql.prune) rmSync(path.join(base, p), { recursive: true, force: true })
    const dest = dataPath('services', 'mysql', minor)
    rmSync(dest, { recursive: true, force: true })
    mkdirSync(path.dirname(dest), { recursive: true })
    renameSync(base, dest)
    report.log(`MySQL ${entry.version} installed`)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

/** Make sure a runtime version is available, downloading it once if needed (concurrent callers share the download). */
export function ensureInstalled(kind: RuntimeKind, minor: string, report: InstallReporter): Promise<void> {
  const list = kind === 'php' ? PHP_VERSIONS : MYSQL_VERSIONS
  if (!list.includes(minor)) return Promise.reject(new Error(`${LABEL[kind]} ${minor} is not available`))
  if (isInstalled(kind, minor)) return Promise.resolve()
  const key = `${kind}-${minor}`
  let job = inflight.get(key)
  if (!job) {
    report.log(`${LABEL[kind]} ${minor} isn't installed yet; downloading it once…`)
    job = (kind === 'php' ? installPhp : installMysql)(minor, report).finally(() => inflight.delete(key))
    inflight.set(key, job)
  }
  return job
}
