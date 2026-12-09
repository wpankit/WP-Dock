import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Backup, Site } from '../shared/types'
import { fullVersion } from './catalog'
import { configureWpConfig, humanSize, importDump, rewriteSiteUrl, tablePrefix, wpVersionOf } from './importer'
import { dataPath, sitePaths } from './paths'
import { wpCli } from './services/php'
import { cloneDir, type SiteManager } from './sites'
import type { Task } from './tasks'
import { run, runOk } from './util/proc'

/** Folder of one site's backups: ~/Library/Application Support/WP Dock/backups/<site>/<backup-id>/ */
const backupsRoot = (id: string) => dataPath('backups', id)

const stamp = () =>
  new Date()
    .toISOString()
    .replace(/[:.]/g, '-')
    .replace(/-\d{3}Z$/, 'Z')

async function folderSize(dir: string): Promise<number> {
  const res = await run('/usr/bin/du', ['-sk', dir])
  return (Number(res.stdout.split(/\s+/)[0]) || 0) * 1024
}

/**
 * Export a site as one portable .zip: `public/` (the WordPress files), `database.sql` and
 * `wpdock-site.json`. WP Dock's importer reads it back directly, and so can most other tools.
 */
export function exportSite(m: SiteManager, id: string, dest: string): Promise<void> {
  const site = m.get(id)
  return m.exclusive(id, () =>
    m.tasks.run(id, `Exporting ${site.name}`, async (task) => {
      const staging = dataPath('tmp', `export-${id}-${Date.now()}`)
      mkdirSync(staging, { recursive: true })
      try {
        task.log('Dumping the database…')
        await m.withDb(site, (db) => db.dump(site.db.name, path.join(staging, 'database.sql')), task)
        task.log('Copying files…')
        await cloneDir(sitePaths(site.path).public, path.join(staging, 'public'))
        rmSync(path.join(staging, 'public', 'wp-content', 'mu-plugins', 'wpdock-login.php'), { force: true })
        writeFileSync(
          path.join(staging, 'wpdock-site.json'),
          JSON.stringify(
            {
              exportedBy: 'WP Dock',
              exportedAt: new Date().toISOString(),
              name: site.name,
              url: m.siteUrl(site),
              wordpress: site.wpVersion,
              php: fullVersion('php', site.php),
              mysql: fullVersion('mysql', site.mysql),
              webServer: site.webServer,
              tablePrefix: tablePrefix(site.path) ?? 'wp_',
            },
            null,
            2,
          ),
        )
        task.log('Compressing…')
        rmSync(dest, { force: true })
        await runOk('/usr/bin/ditto', ['-c', '-k', '--norsrc', '--noextattr', staging, dest])
        task.log(`Saved ${path.basename(dest)} (${humanSize(statSync(dest).size)})`)
      } finally {
        rmSync(staging, { recursive: true, force: true })
      }
    }),
  )
}

// ---- backups ---------------------------------------------------------------------------------------

export async function listBackups(id: string): Promise<Backup[]> {
  const root = backupsRoot(id)
  if (!existsSync(root)) return []
  const out: Backup[] = []
  for (const name of readdirSync(root)) {
    const metaFile = path.join(root, name, 'backup.json')
    if (!existsSync(metaFile)) continue
    try {
      const meta = JSON.parse(readFileSync(metaFile, 'utf8')) as Omit<Backup, 'id'>
      out.push({ ...meta, id: name })
    } catch {
      /* unreadable backup; skip */
    }
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/**
 * A backup is an APFS clone of the site's files (instant, and shares disk blocks until files change)
 * plus a gzipped database dump.
 */
export function createBackup(m: SiteManager, id: string, label?: string): Promise<void> {
  const site = m.get(id)
  return m.exclusive(id, () => m.tasks.run(id, 'Backing up', (task) => writeBackup(m, site, label, task)))
}

/** The backup itself, for callers that already hold the site's lock (see `exclusive`). */
async function writeBackup(m: SiteManager, site: Site, label: string | undefined, task: Task): Promise<void> {
  const backupId = stamp()
  const dir = path.join(backupsRoot(site.id), backupId)
  const tmp = `${dir}.partial`
  rmSync(tmp, { recursive: true, force: true })
  mkdirSync(tmp, { recursive: true })
  try {
    task.log('Dumping the database…')
    await m.withDb(site, (db) => db.dump(site.db.name, path.join(tmp, 'database.sql.gz')), task)
    task.log('Copying files…')
    await cloneDir(sitePaths(site.path).public, path.join(tmp, 'files'))
    const size = await folderSize(tmp)
    const meta: Omit<Backup, 'id'> = {
      createdAt: new Date().toISOString(),
      label: label?.trim() || 'Manual backup',
      size,
    }
    writeFileSync(
      path.join(tmp, 'backup.json'),
      JSON.stringify({ ...meta, url: m.siteUrl(site), php: site.php, mysql: site.mysql }, null, 2),
    )
    renameSync(tmp, dir)
    task.log(`Backup saved (${humanSize(size)})`)
  } catch (err) {
    rmSync(tmp, { recursive: true, force: true })
    throw err
  }
  m.changed()
}

/** Put the site's files and database back to how they were in a backup. */
export function restoreBackup(m: SiteManager, id: string, backupId: string): Promise<void> {
  const site = m.get(id)
  const dir = path.join(backupsRoot(id), path.basename(backupId))
  if (!existsSync(path.join(dir, 'backup.json'))) return Promise.reject(new Error('Backup not found'))
  return m.exclusive(id, () =>
    m.tasks.run(id, 'Restoring a backup', async (task) => {
      const wasRunning = m.status(id) === 'running'
      const p = sitePaths(site.path)
      const previous = `${p.public}.before-restore`
      try {
        m.setStatus(id, 'busy')
        task.log('Restoring files…')
        rmSync(previous, { recursive: true, force: true })
        await cloneDir(path.join(dir, 'files'), `${p.public}.restoring`)
        renameSync(p.public, previous)
        renameSync(`${p.public}.restoring`, p.public)
        await m.withDb(
          site,
          async (db) => {
            task.log('Restoring the database…')
            await db.dropDatabase(site.db.name)
            await db.createDatabase(site.db.name)
            await importDump(site, db, path.join(dir, 'database.sql.gz'), task)
            // The backup's wp-config may predate a port or URL change.
            await configureWpConfig(site, db, task)
            await rewriteSiteUrl(site, db, m.siteUrl(site), task)
          },
          task,
        )
        rmSync(previous, { recursive: true, force: true })
        task.log('Backup restored')
      } catch (err) {
        if (existsSync(previous) && !existsSync(p.public)) renameSync(previous, p.public)
        throw err
      } finally {
        m.setStatus(id, wasRunning ? 'running' : 'stopped')
        rmSync(`${p.public}.restoring`, { recursive: true, force: true })
      }
    }),
  )
}

export function deleteBackup(id: string, backupId: string, trash: (p: string) => Promise<void>): Promise<void> {
  const dir = path.join(backupsRoot(id), path.basename(backupId))
  if (!existsSync(dir)) return Promise.resolve()
  return trash(dir)
}

// ---- clone ----------------------------------------------------------------------------------------

/** Duplicate a site under a new name: same environment, its own database server and URL. */
export function cloneSite(m: SiteManager, id: string, name: string): string {
  const source = m.get(id)
  const ident = m.reserveIdentity(name)
  const site = m.newSiteRecord(ident.name, ident.slug, source, 'clone')
  site.xdebug = source.xdebug
  site.https = source.https
  site.phpLimits = { ...source.phpLimits }
  site.admin = { ...source.admin }
  site.wpVersion = source.wpVersion
  site.db = { ...source.db }
  if (source.folder) site.folder = source.folder
  return m.provision(site, `Cloning ${source.name}`, async (task) => {
    const dump = dataPath('tmp', `clone-${site.id}.sql.gz`)
    try {
      task.log(`Dumping ${source.name}'s database…`)
      await m.exclusive(source.id, () => m.withDb(source, (db) => db.dump(source.db.name, dump), task))
      task.log('Copying files…')
      await cloneDir(sitePaths(source.path).public, sitePaths(site.path).public)
      const db = await m.startDb(site, task)
      await db.createDatabase(site.db.name)
      await importDump(site, db, dump, task)
      await configureWpConfig(site, db, task)
      await rewriteSiteUrl(site, db, m.siteUrl(site), task)
    } finally {
      rmSync(dump, { force: true })
    }
  })
}

// ---- WordPress core update -------------------------------------------------------------------------

/**
 * Update WordPress core (files and database) to `version`, or the latest release. Plugins and themes
 * are left alone. With `backup`, a backup is taken first so the update can be undone from Backups.
 */
export function updateWordPress(
  m: SiteManager,
  id: string,
  opts: { version?: string; backup?: boolean } = {},
): Promise<string> {
  const site = m.get(id)
  const version = opts.version?.trim()
  if (version && !/^\d+\.\d+(\.\d+)?$/.test(version))
    return Promise.reject(new Error(`Not a WordPress version: ${version}`))
  const status = m.status(id)
  if (status === 'provisioning' || status === 'busy') {
    return Promise.reject(new Error('Wait for the current job on this site to finish'))
  }
  return m.exclusive(id, () =>
    m.tasks.run(id, `Updating WordPress${version ? ` to ${version}` : ''}`, async (task) => {
      const before = wpVersionOf(sitePaths(site.path).public) || site.wpVersion
      if (opts.backup) {
        task.log('Backing up first…')
        await writeBackup(m, site, `Before WordPress ${version || 'update'} (was ${before || 'unknown'})`, task)
      }
      const wasRunning = m.status(id) === 'running'
      m.setStatus(id, 'busy')
      try {
        const wp = { sitePath: site.path, php: site.php, mysql: site.mysql, onLine: task.log }
        await m.withDb(
          site,
          async () => {
            task.log(`Updating from WordPress ${before || '(unknown)'}…`)
            await wpCli(wp, ['core', 'update', ...(version ? [`--version=${version}`] : [])])
            task.log('Updating the database…')
            await wpCli(wp, ['core', 'update-db', ...(site.multisite ? ['--network'] : [])])
          },
          task,
        )
      } finally {
        m.setStatus(id, wasRunning ? 'running' : 'stopped')
      }
      site.wpVersion = wpVersionOf(sitePaths(site.path).public) || site.wpVersion
      m.persist()
      task.log(site.wpVersion === before ? `Already up to date (${before})` : `WordPress ${before} → ${site.wpVersion}`)
      return site.wpVersion
    }),
  )
}
