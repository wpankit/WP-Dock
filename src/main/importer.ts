import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs'
import { createGunzip } from 'node:zlib'
import path from 'node:path'
import type { Site } from '../shared/types'
import { sitePaths } from './paths'
import type { MysqlServer } from './services/mysql'
import { wpCli } from './services/php'
import type { Task } from './tasks'
import { runOk } from './util/proc'
import { extractWpress, readWpress, wpressProblem, type WpressPackage } from './wpress'

export function humanSize(b: number): string {
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(2)} GB`
  if (b >= 1024 ** 2) return `${(b / 1024 ** 2).toFixed(1)} MB`
  return `${Math.max(1, Math.round(b / 1024))} KB`
}

const size = (file: string) => humanSize(statSync(file).size)

const SKIP_DIRS = new Set(['__MACOSX', '.git', 'node_modules'])

/** Breadth-first search (a few levels deep) for the folder that holds wp-content. */
function findWpRoot(dir: string, depth = 0): string | null {
  const entries = readdirSync(dir, { withFileTypes: true })
  if (entries.some((e) => e.isDirectory() && e.name === 'wp-content')) return dir
  if (depth >= 3) return null
  for (const e of entries) {
    if (!e.isDirectory() || SKIP_DIRS.has(e.name)) continue
    const found = findWpRoot(path.join(dir, e.name), depth + 1)
    if (found) return found
  }
  return null
}

/** Largest .sql / .sql.gz in an unpacked archive, outside the WordPress folder (WP Dock and Local exports ship one). */
function findSqlDump(dir: string, wpRoot: string | null): string | null {
  let best: { file: string; size: number } | null = null
  const walk = (d: string, level: number) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name)
      if (e.isDirectory()) {
        if (level < 3 && !SKIP_DIRS.has(e.name) && full !== wpRoot) walk(full, level + 1)
      } else if (/\.sql(\.gz)?$/i.test(e.name)) {
        const s = statSync(full).size
        if (!best || s > best.size) best = { file: full, size: s }
      }
    }
  }
  walk(dir, 0)
  return (best as { file: string } | null)?.file ?? null
}

/** A zip of just wp-content (themes/plugins/uploads at its top level). */
function looksLikeWpContent(dir: string): boolean {
  const names = new Set(readdirSync(dir))
  return ['themes', 'plugins'].every((n) => names.has(n))
}

/** Read the start of a (possibly gzipped) SQL dump without loading the whole file. */
async function sqlHead(file: string, bytes = 8 * 1024 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    let out = ''
    const raw = createReadStream(file, file.endsWith('.gz') ? {} : { end: bytes })
    const stream = file.endsWith('.gz') ? raw.pipe(createGunzip()) : raw
    stream.on('data', (c: Buffer) => {
      out += c.toString('utf8')
      if (out.length >= bytes) {
        raw.destroy()
        resolve(out)
      }
    })
    stream.on('end', () => resolve(out))
    stream.on('close', () => resolve(out))
    stream.on('error', (e: Error) => (out ? resolve(out) : reject(e)))
  })
}

export function tablePrefix(sitePath: string): string | null {
  const wpConfig = path.join(sitePaths(sitePath).public, 'wp-config.php')
  if (!existsSync(wpConfig)) return null
  const m = readFileSync(wpConfig, 'utf8').match(/\$table_prefix\s*=\s*['"]([A-Za-z0-9_]+)['"]/)
  return m ? m[1] : null
}

function prefixFromSql(head: string): string | null {
  const m = head.match(/CREATE TABLE (?:IF NOT EXISTS )?[`"]?([A-Za-z0-9_]*?)options[`"]?\s*\(/i)
  return m ? m[1] : null
}

export function wpVersionOf(publicDir: string): string {
  const file = path.join(publicDir, 'wp-includes', 'version.php')
  if (!existsSync(file)) return ''
  return readFileSync(file, 'utf8').match(/\$wp_version\s*=\s*'([^']+)'/)?.[1] ?? ''
}

const SAFE = ['--skip-plugins', '--skip-themes']
const wpOf = (site: Site, task?: Task) => ({
  sitePath: site.path,
  php: site.php,
  mysql: site.mysql,
  onLine: task?.log,
})

/** Point an existing wp-config.php at the site's own MySQL server (or create one). */
export async function configureWpConfig(site: Site, mysql: MysqlServer, task: Task, prefix = 'wp_'): Promise<void> {
  const wpConfig = path.join(sitePaths(site.path).public, 'wp-config.php')
  const wp = wpOf(site, task)
  if (existsSync(wpConfig)) {
    task.log('Pointing wp-config.php at the local database')
    for (const [k, v] of [
      ['DB_NAME', site.db.name],
      ['DB_USER', site.db.user],
      ['DB_PASSWORD', site.db.password],
      ['DB_HOST', mysql.host],
    ]) {
      await wpCli(wp, ['config', 'set', k, v, '--type=constant'])
    }
  } else {
    await wpCli(wp, [
      'config',
      'create',
      `--dbname=${site.db.name}`,
      `--dbuser=${site.db.user}`,
      `--dbpass=${site.db.password}`,
      `--dbhost=${mysql.host}`,
      `--dbprefix=${prefix}`,
      '--skip-check',
    ])
  }
  await wpCli(wp, ['config', 'set', 'WP_ENVIRONMENT_TYPE', 'local'])
}

/** Only DB_HOST changes when a site's MySQL port moves. */
export async function updateDbHost(site: Site, host: string): Promise<void> {
  await wpCli(wpOf(site), ['config', 'set', 'DB_HOST', host, '--type=constant'])
}

/**
 * Rewrite the site's stored URL (home, siteurl, content) to `newUrl` with WP-CLI's serialization-safe
 * search-replace. The old URL is read from the database, in both its http and https forms.
 */
export async function rewriteSiteUrl(site: Site, mysql: MysqlServer, newUrl: string, task: Task): Promise<void> {
  const prefix = tablePrefix(site.path) ?? 'wp_'
  const option = async (name: string) =>
    (
      await mysql.query(
        `SELECT option_value FROM \`${prefix}options\` WHERE option_name = '${name}' LIMIT 1`,
        site.db.name,
      )
    ).stdout.trim()
  const oldHome = (await option('home')).replace(/\/+$/, '')
  const oldSiteurl = (await option('siteurl')).replace(/\/+$/, '')
  if (!oldHome) {
    throw new Error(`No home URL found in ${prefix}options; is this a WordPress database with prefix "${prefix}"?`)
  }
  const quiet = wpOf(site)

  const from = new Set([oldHome])
  // Also catch the other scheme, which old content often still contains.
  from.add(
    oldHome.startsWith('https://') ? oldHome.replace('https://', 'http://') : oldHome.replace('http://', 'https://'),
  )
  for (const old of from) {
    if (old === newUrl) continue
    task.log(`Replacing ${old} → ${newUrl}`)
    const { stdout } = await wpCli(quiet, [
      'search-replace',
      old,
      newUrl,
      '--all-tables-with-prefix',
      '--skip-columns=guid',
      '--precise',
      '--format=count',
      ...SAFE,
    ])
    task.log(`  ${stdout.trim() || 0} replacements`)
  }
  const newSiteurl = oldSiteurl.startsWith(oldHome) ? newUrl + oldSiteurl.slice(oldHome.length) : newUrl
  await wpCli(quiet, ['option', 'update', 'home', newUrl, ...SAFE])
  await wpCli(quiet, ['option', 'update', 'siteurl', newSiteurl, ...SAFE])
  for (const k of ['WP_HOME', 'WP_SITEURL']) {
    // Only rewrite these if the site defines them; never add them.
    if ((await wpCli(quiet, ['config', 'has', k, '--type=constant'], false)).code === 0) {
      await wpCli(quiet, ['config', 'set', k, k === 'WP_HOME' ? newUrl : newSiteurl, '--type=constant'])
    }
  }
  await wpCli(quiet, ['cache', 'flush', ...SAFE], false)
}

/** Login name for one-click admin: a specific user id if known (Local records one), else the first administrator. */
export async function detectAdmin(site: Site, preferId?: number): Promise<string> {
  const quiet = wpOf(site)
  if (preferId) {
    const res = await wpCli(quiet, ['user', 'get', String(preferId), '--field=user_login', ...SAFE], false)
    if (res.code === 0 && res.stdout.trim()) return res.stdout.trim()
  }
  const res = await wpCli(
    quiet,
    ['user', 'list', '--role=administrator', '--field=user_login', '--orderby=ID', '--number=1', ...SAFE],
    false,
  )
  return res.stdout.trim().split('\n')[0] ?? ''
}

/** Stream a dump into the site's database with progress. */
export async function importDump(site: Site, mysql: MysqlServer, file: string, task: Task): Promise<void> {
  task.log(`Importing ${path.basename(file)} (${size(file)})…`)
  let lastPct = -1
  await mysql.importSql(site.db.name, file, (frac) => {
    task.progress(frac)
    const pct = Math.floor(frac * 10) * 10
    if (pct !== lastPct) {
      lastPct = pct
      task.log(`  ${pct}%`)
    }
  })
  task.progress(undefined)
}

interface ImportArgs {
  site: Site
  zipPath: string
  sqlPath?: string
  newUrl: string
  mysql: MysqlServer
  task: Task
}

/**
 * Import a site from a .zip of the WordPress files (a full install, just wp-content, or a WP Dock / Local
 * export with the dump inside) plus an optional separate .sql/.sql.gz: unpack, point wp-config at the
 * site's database, stream the dump in, then rewrite the old URL to the local one.
 */
export async function importSiteFiles({ site, zipPath, sqlPath, newUrl, mysql, task }: ImportArgs): Promise<void> {
  const p = sitePaths(site.path)
  const wp = wpOf(site, task)
  const staging = path.join(site.path, '.import')
  const dumpDir = path.join(site.path, '.import-db')
  rmSync(staging, { recursive: true, force: true })

  try {
    task.log(`Unpacking ${path.basename(zipPath)} (${size(zipPath)})…`)
    await runOk('/usr/bin/ditto', ['-x', '-k', zipPath, staging])
    rmSync(path.join(staging, '__MACOSX'), { recursive: true, force: true })

    const root = findWpRoot(staging)
    let dump = sqlPath || findSqlDump(staging, root)
    if (!dump) throw new Error('No database dump found in the archive; choose a .sql or .sql.gz file as well')
    if (!sqlPath) {
      // Move a bundled dump out of the way first: it may sit inside the folder that becomes public/.
      const moved = path.join(dumpDir, path.basename(dump).endsWith('.gz') ? 'database.sql.gz' : 'database.sql')
      mkdirSync(dumpDir, { recursive: true })
      renameSync(dump, moved)
      dump = moved
    }
    let hasCore = false
    if (root) {
      hasCore = existsSync(path.join(root, 'wp-includes'))
      renameSync(root, p.public)
    } else {
      const entries = readdirSync(staging)
      const content = looksLikeWpContent(staging)
        ? staging
        : entries.length === 1 && looksLikeWpContent(path.join(staging, entries[0]))
          ? path.join(staging, entries[0])
          : null
      if (!content) throw new Error('No wp-content folder found in the archive')
      mkdirSync(p.public, { recursive: true })
      renameSync(content, path.join(p.public, 'wp-content'))
    }

    if (!hasCore) {
      task.log('Archive has no WordPress core; downloading it…')
      await wpCli(wp, ['core', 'download', '--skip-content', '--force'])
    }
    site.wpVersion = wpVersionOf(p.public)

    const prefix = tablePrefix(site.path) ?? prefixFromSql(await sqlHead(dump)) ?? 'wp_'
    task.log(`Table prefix: ${prefix}`)
    await configureWpConfig(site, mysql, task, prefix)
    await importDump(site, mysql, dump, task)
  } finally {
    rmSync(staging, { recursive: true, force: true })
    rmSync(dumpDir, { recursive: true, force: true })
  }

  await finishImport(site, mysql, newUrl, task)
}

/** After the files and database are in place: switch the URLs over and pick the one-click login user. */
export async function finishImport(site: Site, mysql: MysqlServer, newUrl: string, task: Task): Promise<void> {
  await rewriteSiteUrl(site, mysql, newUrl, task)
  site.admin = { user: await detectAdmin(site), password: null, email: '' }
  task.log(
    site.admin.user
      ? `One-click login will use the "${site.admin.user}" administrator`
      : 'No administrator account found',
  )
}

interface WpressImportArgs {
  site: Site
  wpressPath: string
  newUrl: string
  mysql: MysqlServer
  task: Task
}

/**
 * Import an All-in-One WP Migration backup (.wpress): unpack wp-content and the database, download the
 * same WordPress version the site ran, point wp-config at the site's database, import, then rewrite URLs.
 */
export async function importWpress({ site, wpressPath, newUrl, mysql, task }: WpressImportArgs): Promise<void> {
  const p = sitePaths(site.path)
  const wp = wpOf(site, task)
  const dumpFile = path.join(site.path, '.import-db', 'database.sql')

  task.log(`Reading ${path.basename(wpressPath)} (${size(wpressPath)})…`)
  const contents = await readWpress(wpressPath)
  const problem = wpressProblem(contents)
  if (problem) throw new Error(problem)
  const { pkg } = contents
  if (pkg.HomeURL) task.log(`Backup of ${pkg.HomeURL}, made with All-in-One WP Migration ${pkg.Plugin?.Version ?? ''}`)
  const wanted = pkg.Database?.Prefix ?? ''
  let prefix = /^[A-Za-z0-9_]+$/.test(wanted) ? wanted : 'wp_'

  try {
    task.log(`Unpacking ${contents.files} files (${humanSize(contents.bytes)})…`)
    mkdirSync(path.join(p.public, 'wp-content'), { recursive: true })
    const { prefixes } = await extractWpress(wpressPath, {
      contentDir: path.join(p.public, 'wp-content'),
      dumpFile,
      prefix,
      log: task.log,
      onProgress: task.progress,
    })
    if (!prefixes) prefix = prefixFromSql(await sqlHead(dumpFile)) ?? prefix

    const version = pkg.WordPress?.Version ?? ''
    task.log(`Downloading WordPress ${version || 'latest'}…`)
    const args = ['core', 'download', '--skip-content', '--force']
    const res = version ? await wpCli(wp, [...args, `--version=${version}`], false) : { code: 1 }
    if (res.code !== 0) {
      if (version) task.log(`WordPress ${version} isn't available; downloading the latest version instead`)
      await wpCli(wp, args)
    }
    site.wpVersion = wpVersionOf(p.public)

    task.log(`Table prefix: ${prefix}`)
    await configureWpConfig(site, mysql, task, prefix)
    await importDump(site, mysql, dumpFile, task)
  } finally {
    rmSync(path.dirname(dumpFile), { recursive: true, force: true })
  }

  await restoreActive(site, pkg, task)
  await finishImport(site, mysql, newUrl, task)
}

/**
 * All-in-One WP Migration leaves the active theme and plugins out of its dump (or blanks them) and lists
 * them in package.json, for its own importer to switch back on. Do the same, for what the backup contains.
 */
async function restoreActive(site: Site, pkg: WpressPackage, task: Task): Promise<void> {
  const content = path.join(sitePaths(site.path).public, 'wp-content')
  const quiet = wpOf(site)
  const missingThemes = new Set<string>()
  for (const [option, theme] of [
    ['template', pkg.Template],
    ['stylesheet', pkg.Stylesheet],
  ] as const) {
    if (!theme) continue
    if (existsSync(path.join(content, 'themes', theme))) {
      await wpCli(quiet, ['option', 'update', option, theme, ...SAFE])
    } else missingThemes.add(theme)
  }
  for (const theme of missingThemes) {
    task.log(`The active theme "${theme}" isn't in the backup; choose a theme in wp-admin → Appearance → Themes`)
  }
  if (pkg.Stylesheet && !missingThemes.has(pkg.Stylesheet)) task.log(`Active theme: ${pkg.Stylesheet}`)

  const plugins = (Array.isArray(pkg.Plugins) ? pkg.Plugins : []).filter((p) => typeof p === 'string' && p)
  const present = plugins.filter((p) => existsSync(path.join(content, 'plugins', p)))
  const missing = plugins.filter((p) => !present.includes(p))
  if (present.length) {
    await wpCli(quiet, ['option', 'update', 'active_plugins', JSON.stringify(present), '--format=json', ...SAFE])
    task.log(`Activated the ${present.length} plugin(s) the site had active`)
  }
  if (missing.length) task.log(`Not in the backup, so left inactive: ${missing.join(', ')}`)
}
