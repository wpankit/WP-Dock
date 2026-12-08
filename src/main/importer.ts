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
import type { MysqlService } from './services/mysql'
import { wpCli } from './services/php'
import type { Task } from './sites'
import { runOk } from './util/proc'

interface ImportArgs {
  site: Site
  zipPath: string
  sqlPath: string
  newUrl: string
  mysql: MysqlService
  task: Task
}

function size(file: string): string {
  const b = statSync(file).size
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(2)} GB`
  if (b >= 1024 ** 2) return `${(b / 1024 ** 2).toFixed(1)} MB`
  return `${Math.max(1, Math.round(b / 1024))} KB`
}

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

function prefixFromConfig(wpConfig: string): string | null {
  if (!existsSync(wpConfig)) return null
  const m = readFileSync(wpConfig, 'utf8').match(/\$table_prefix\s*=\s*['"]([A-Za-z0-9_]+)['"]/)
  return m ? m[1] : null
}

function prefixFromSql(head: string): string | null {
  const m = head.match(/CREATE TABLE (?:IF NOT EXISTS )?[`"]?([A-Za-z0-9_]*?)options[`"]?\s*\(/i)
  return m ? m[1] : null
}

function wpVersionOf(publicDir: string): string {
  const file = path.join(publicDir, 'wp-includes', 'version.php')
  if (!existsSync(file)) return ''
  return readFileSync(file, 'utf8').match(/\$wp_version\s*=\s*'([^']+)'/)?.[1] ?? ''
}

/**
 * Import a site from a .zip of the WordPress files (full install or just wp-content) and a .sql or
 * .sql.gz dump: unpack, point wp-config at the local database, stream the dump in, then rewrite the
 * old URL to the local one with WP-CLI's serialization-safe search-replace.
 */
export async function importSiteFiles({ site, zipPath, sqlPath, newUrl, mysql, task }: ImportArgs): Promise<void> {
  const p = sitePaths(site.path)
  const wp = { sitePath: site.path, phpVersion: site.phpVersion, onLine: task.log }
  const staging = path.join(site.path, '.import')
  rmSync(staging, { recursive: true, force: true })

  task.log(`Unpacking ${path.basename(zipPath)} (${size(zipPath)})…`)
  await runOk('/usr/bin/ditto', ['-x', '-k', zipPath, staging])
  rmSync(path.join(staging, '__MACOSX'), { recursive: true, force: true })

  const root = findWpRoot(staging)
  let hasCore = false
  if (root) {
    hasCore = existsSync(path.join(root, 'wp-includes'))
    renameSync(root, p.public)
  } else if (
    looksLikeWpContent(staging) ||
    (readdirSync(staging).length === 1 && looksLikeWpContent(path.join(staging, readdirSync(staging)[0])))
  ) {
    const content = looksLikeWpContent(staging) ? staging : path.join(staging, readdirSync(staging)[0])
    mkdirSync(p.public, { recursive: true })
    renameSync(content, path.join(p.public, 'wp-content'))
  } else {
    throw new Error('No wp-content folder found in the archive')
  }
  rmSync(staging, { recursive: true, force: true })

  if (!hasCore) {
    task.log('Archive has no WordPress core; downloading it…')
    await wpCli(wp, ['core', 'download', '--skip-content', '--force'])
  }
  site.wpVersion = wpVersionOf(p.public)

  const wpConfig = path.join(p.public, 'wp-config.php')
  const head = await sqlHead(sqlPath)
  const prefix = prefixFromConfig(wpConfig) ?? prefixFromSql(head) ?? 'wp_'
  task.log(`Table prefix: ${prefix}`)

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
    for (const k of ['WP_HOME', 'WP_SITEURL']) {
      // Only rewrite these if the site defines them; never add them.
      const quiet = { sitePath: site.path, phpVersion: site.phpVersion }
      if ((await wpCli(quiet, ['config', 'has', k, '--type=constant'], false)).code === 0) {
        await wpCli(wp, ['config', 'set', k, newUrl, '--type=constant'])
      }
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

  task.log(`Importing ${path.basename(sqlPath)} (${size(sqlPath)})…`)
  let lastPct = -1
  await mysql.importSql(site.db.name, sqlPath, (frac) => {
    task.progress(frac)
    const pct = Math.floor(frac * 10) * 10
    if (pct !== lastPct) {
      lastPct = pct
      task.log(`  ${pct}%`)
    }
  })
  task.progress(undefined)

  const option = async (name: string) =>
    (
      await mysql.query(
        `SELECT option_value FROM \`${prefix}options\` WHERE option_name = '${name}' LIMIT 1`,
        site.db.name,
      )
    ).stdout.trim()
  const oldHome = (await option('home')).replace(/\/+$/, '')
  const oldSiteurl = (await option('siteurl')).replace(/\/+$/, '')
  if (!oldHome)
    throw new Error(`No home URL found in ${prefix}options; is this a WordPress dump with prefix "${prefix}"?`)

  const safe = ['--skip-plugins', '--skip-themes']
  const from = new Set([oldHome])
  // Also catch the other scheme, which old content often still contains.
  from.add(
    oldHome.startsWith('https://') ? oldHome.replace('https://', 'http://') : oldHome.replace('http://', 'https://'),
  )
  for (const old of from) {
    if (old === newUrl) continue
    task.log(`Replacing ${old} → ${newUrl}`)
    const { stdout } = await wpCli({ sitePath: site.path, phpVersion: site.phpVersion }, [
      'search-replace',
      old,
      newUrl,
      '--all-tables-with-prefix',
      '--skip-columns=guid',
      '--precise',
      '--format=count',
      ...safe,
    ])
    task.log(`  ${stdout.trim() || 0} replacements`)
  }
  const newSiteurl = oldSiteurl.startsWith(oldHome) ? newUrl + oldSiteurl.slice(oldHome.length) : newUrl
  await wpCli(wp, ['option', 'update', 'home', newUrl, ...safe])
  await wpCli(wp, ['option', 'update', 'siteurl', newSiteurl, ...safe])

  const admin = (
    await wpCli(
      { sitePath: site.path, phpVersion: site.phpVersion },
      ['user', 'list', '--role=administrator', '--field=user_login', '--orderby=ID', '--number=1', ...safe],
      false,
    )
  ).stdout.trim()
  site.admin = { user: admin.split('\n')[0] ?? '', password: null, email: '' }
  task.log(admin ? `One-click login will use the "${site.admin.user}" administrator` : 'No administrator account found')
  await wpCli(wp, ['cache', 'flush', ...safe], false)
}
