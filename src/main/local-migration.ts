import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { LocalBatch, LocalSite, WebServer } from '../shared/types'
import { clientBinDir, nearestMysql, nearestPhp } from './catalog'
import { configureWpConfig, detectAdmin, importDump, rewriteSiteUrl, wpVersionOf } from './importer'
import { dataPath, hasApache, hasNginx, mysqlPaths, sitePaths } from './paths'
import { exe, isWin, notInWindowsBeta } from './platform'
import { dumpDatabase } from './services/mysql'
import { cloneDir, type SiteManager } from './sites'
import { canConnect } from './util/proc'

/**
 * Migrating from Local (localwp.com). WP Dock only ever READS Local's data: it copies the site's files
 * and database and never changes, stops or reconfigures Local or its sites.
 *
 *   ~/Library/Application Support/Local/sites.json          site list (path, domain, versions, ports)
 *   ~/Library/Application Support/Local/site-statuses.json  running / halted
 *   ~/Library/Application Support/Local/site-groups.json    sidebar groups (become WP Dock folders)
 *   ~/Library/Application Support/Local/run/<id>/mysql/data  the site's MySQL data folder
 *   <site path>/app/public                                   WordPress files
 */
const localData = () => path.join(os.homedir(), 'Library', 'Application Support', 'Local')

interface LocalSiteRecord {
  id: string
  name: string
  path: string
  domain: string
  mysql?: { database?: string; user?: string; password?: string }
  services?: Record<string, { name?: string; version?: string; role?: string; ports?: Record<string, number[]> }>
  multiSite?: string
  xdebugEnabled?: boolean
  oneClickAdminID?: number
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch {
    return null
  }
}

const expandHome = (p: string) => (p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p)

function records(): LocalSiteRecord[] {
  const data = readJson<Record<string, LocalSiteRecord>>(path.join(localData(), 'sites.json'))
  return data ? Object.values(data).filter((s) => s && s.id && s.path) : []
}

interface LocalGroups {
  siteMap?: Record<string, string>
  groups?: Record<string, { id?: string; name?: string }>
}

/** Name of the Local group a site is in; undefined for Local's built-in "Sites" group. */
function localGroupNames(): (siteId: string) => string | undefined {
  const data = readJson<LocalGroups>(path.join(localData(), 'site-groups.json'))
  return (siteId) => {
    const groupId = data?.siteMap?.[siteId]
    if (!groupId || groupId === 'default') return undefined
    const name = data?.groups?.[groupId]?.name?.trim()
    return name || undefined
  }
}

function describe(s: LocalSiteRecord) {
  const svc = s.services ?? {}
  const web = svc.nginx ? 'nginx' : svc.apache ? 'apache' : 'nginx'
  return {
    php: svc.php?.version ?? '',
    mysql: svc.mysql?.version ?? '',
    mysqlPort: svc.mysql?.ports?.MYSQL?.[0],
    webServer: web,
  }
}

export async function listLocalSites(m: SiteManager): Promise<LocalSite[]> {
  // Local keeps its data elsewhere on Windows, and its MySQL there has no socket to adopt; not in the beta yet.
  if (isWin) return []
  const statuses = readJson<Record<string, string>>(path.join(localData(), 'site-statuses.json')) ?? {}
  const groupOf = localGroupNames()
  const out: LocalSite[] = []
  for (const s of records()) {
    if (statuses[s.id] === 'deleting') continue
    const d = describe(s)
    const running = statuses[s.id] === 'running' && !!d.mysqlPort && (await canConnect(d.mysqlPort))
    let warning: string | undefined
    if (s.multiSite) warning = "Multisite sites aren't supported yet"
    else if (!existsSync(path.join(expandHome(s.path), 'app', 'public'))) warning = 'Site folder not found'
    else if (d.php && nearestPhp(d.php) !== d.php.split('.').slice(0, 2).join('.')) {
      warning = `PHP ${d.php} isn't available; it will run on PHP ${nearestPhp(d.php)}`
    }
    out.push({
      id: s.id,
      name: s.name,
      domain: s.domain,
      path: expandHome(s.path),
      php: d.php,
      mysql: d.mysql,
      webServer: d.webServer,
      running,
      multisite: !!s.multiSite,
      warning,
      alreadyMigrated: m.sites.some((x) => x.localId === s.id),
      group: groupOf(s.id),
    })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

export function migrateFromLocal(m: SiteManager, localId: string, after?: Promise<unknown>): string {
  if (isWin) notInWindowsBeta('Moving sites from Local')
  const rec = records().find((s) => s.id === localId)
  if (!rec) throw new Error('That site is no longer in Local')
  if (rec.multiSite) throw new Error('Multisite sites cannot be migrated yet')
  const srcRoot = expandHome(rec.path)
  const srcPublic = path.join(srcRoot, 'app', 'public')
  if (!existsSync(srcPublic)) throw new Error(`Site folder not found: ${srcPublic}`)
  const d = describe(rec)
  const preferred: WebServer = d.webServer === 'apache' ? 'apache' : 'nginx'
  const webServer: WebServer =
    preferred === 'apache' && hasApache() ? 'apache' : preferred === 'nginx' && hasNginx() ? 'nginx' : 'caddy'

  const { name, slug } = m.reserveIdentity(rec.name)
  const site = m.newSiteRecord(
    name,
    slug,
    { php: nearestPhp(d.php || '8.2'), mysql: nearestMysql(d.mysql || '8.0'), webServer },
    'local',
  )
  site.localId = rec.id
  site.xdebug = !!rec.xdebugEnabled
  site.db = { name: rec.mysql?.database || 'local', user: site.db.user, password: site.db.password }
  site.admin = { user: '', password: null, email: '' }
  const localUser = rec.mysql?.user || 'root'
  const localPassword = rec.mysql?.password ?? 'root'
  const group = localGroupNames()(rec.id)

  return m.provision(
    site,
    `Migrating ${rec.name} from Local`,
    async (task) => {
      task.log(`Local site: ${rec.domain} (PHP ${d.php}, MySQL ${d.mysql}, ${d.webServer})`)
      if (d.php && nearestPhp(d.php) !== d.php.split('.').slice(0, 2).join('.')) {
        task.log(`PHP ${d.php} isn't available in WP Dock; using PHP ${site.php}`)
      }
      task.log("Copying files (APFS clone, Local's copy is not touched)…")
      await cloneDir(srcPublic, sitePaths(site.path).public)
      site.wpVersion = wpVersionOf(sitePaths(site.path).public)

      const statuses = readJson<Record<string, string>>(path.join(localData(), 'site-statuses.json')) ?? {}
      const runDir = path.join(localData(), 'run', rec.id, 'mysql')
      const localSocket = path.join(runDir, 'mysqld.sock')
      const liveOnPort = d.mysqlPort && (await canConnect(d.mysqlPort)) ? d.mysqlPort : undefined
      const localDataDir = path.join(runDir, 'data')
      const sqlFallback = path.join(srcRoot, 'app', 'sql', 'local.sql')

      let db
      if (liveOnPort) {
        // Local has the site running: take a consistent, read-only dump over TCP.
        task.log('Local is running this site; taking a read-only dump of its database…')
        const cnf = dataPath('tmp', `local-${slug}.cnf`)
        const dump = dataPath('tmp', `local-${slug}.sql.gz`)
        // Local's MySQL only lets root in over its unix socket (root@localhost with skip-name-resolve).
        const where = existsSync(localSocket) ? `socket=${localSocket}` : `host=127.0.0.1\nport=${liveOnPort}`
        mkdirSync(path.dirname(cnf), { recursive: true })
        writeFileSync(cnf, `[client]\nuser=${localUser}\npassword=${localPassword}\n${where}\n`, { mode: 0o600 })
        try {
          await dumpDatabase(
            path.join(clientBinDir(site.mysql), exe('mysqldump')),
            [`--defaults-file=${cnf}`],
            site.db.name,
            dump,
          )
          db = await m.startDb(site, task)
          await db.createDatabase(site.db.name)
          await importDump(site, db, dump, task)
        } finally {
          rmSync(cnf, { force: true })
          rmSync(dump, { force: true })
        }
      } else if (existsSync(path.join(localDataDir, 'mysql'))) {
        if (statuses[rec.id] === 'running')
          throw new Error(
            'Local reports this site as running but its database is not reachable; stop it in Local and try again',
          )
        // Site is stopped in Local: clone its data folder and open the copy with our own MySQL server.
        task.log("Copying the database folder (Local's copy is not touched)…")
        await cloneDir(localDataDir, mysqlPaths(site.id).data)
        task.log(`Opening it with MySQL ${site.mysql} (upgrades the copy in place)…`)
        db = await m.startDb(site, task, localPassword)
      } else if (existsSync(sqlFallback)) {
        task.log('No database folder found; importing app/sql/local.sql instead')
        db = await m.startDb(site, task)
        await db.createDatabase(site.db.name)
        await importDump(site, db, sqlFallback, task)
      } else {
        throw new Error("Couldn't find this site's database in Local")
      }

      await configureWpConfig(site, db, task)
      await rewriteSiteUrl(site, db, m.siteUrl(site), task)
      site.admin = { user: await detectAdmin(site, rec.oneClickAdminID), password: null, email: '' }
      task.log(site.admin.user ? `One-click login will use "${site.admin.user}"` : 'No administrator account found')
      if (group) {
        site.folder = m.findOrCreateFolder(group).id
        task.log(`Filed in the "${group}" folder, like its group in Local`)
      }
    },
    after,
  )
}

/**
 * Migrate several Local sites. They all show up in the sidebar right away, but are copied one at a
 * time: each runs its own MySQL server while copying, and one failing doesn't stop the rest.
 */
export function migrateManyFromLocal(m: SiteManager, localIds: string[]): LocalBatch {
  const names = new Map(records().map((r) => [r.id, r.name]))
  const batch: LocalBatch = { started: [], skipped: [] }
  let previous: Promise<unknown> | undefined
  for (const localId of new Set(localIds)) {
    try {
      const id = migrateFromLocal(m, localId, previous)
      batch.started.push(id)
      previous = m.settled(id)
    } catch (err) {
      batch.skipped.push({ name: names.get(localId) ?? localId, reason: (err as Error).message })
    }
  }
  return batch
}
