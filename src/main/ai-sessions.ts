import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { lstat, mkdir, readdir, rm, rmdir } from 'node:fs/promises'
import path from 'node:path'
import { aiAppName } from '../shared/ai-client'
import type { AiChanges, AiSessionInfo, Site } from '../shared/types'
import { sitePaths } from './paths'
import { backupsRoot, createCheckpoint, restoreDatabase, writeBackup } from './site-ops'
import type { SiteManager } from './sites'
import { run } from './util/proc'

/*
 * AI sessions: what one AI conversation (one MCP connection, e.g. one Claude Code session) changed
 * on a site, and putting it back.
 *
 * The first time a session names a site, WP Dock notes every file in the WordPress folder (size and
 * modification time) and keeps an APFS clone of them: instant, and no extra disk space until a file
 * changes. Media uploads, caches and backup-plugin folders are left out. Before the session's first
 * change through WP Dock it also saves a database checkpoint. Claude edits files with its own tools,
 * so the file list is "changed since the session started", whoever changed them.
 *
 * Undo backs up the current state, then puts the files (from the clones) and the database (from the
 * checkpoint) back the way they were. Everything lives in <site>/ai-sessions/<session>/.
 */

/** Sessions kept per site; the oldest goes when a new one starts. */
const KEEP = 3
/** Folders under the WordPress root that are neither noted nor compared: media, caches, backups. */
const SKIP_PATHS = new Set([
  'wp-content/uploads',
  'wp-content/cache',
  'wp-content/upgrade',
  'wp-content/upgrade-temp-backup',
  'wp-content/debug.log',
  'wp-content/ai1wm-backups',
  'wp-content/updraft',
  'wp-content/backups-dup-lite',
  'wp-content/backups-dup-pro',
  'wp-content/wpvividbackups',
])
/** Never noted, wherever they are: dependency and version-control folders, Finder clutter. */
const SKIP_NAMES = new Set(['node_modules', '.git', '.svn', '.DS_Store'])
const LIST_MAX = 500
/** MCP connection ids (see src/mcp/server.ts). */
const SESSION_ID = /^[a-z0-9-]{8,64}$/

/** relative path → [size, mtimeMs]; folders are [-1, 0]. */
type Manifest = Record<string, [number, number]>

interface Stored extends AiSessionInfo {
  siteId: string
}

const sessionsRoot = (site: Site) => path.join(site.path, 'ai-sessions')
const sessionDir = (site: Site, id: string) => path.join(sessionsRoot(site), id)
const skipped = (rel: string, name: string) => SKIP_NAMES.has(name) || SKIP_PATHS.has(rel)

/** Every file and folder under `root` that undo looks after. */
async function scan(root: string): Promise<Manifest> {
  const out: Manifest = {}
  const walk = async (rel: string): Promise<void> => {
    let entries
    try {
      entries = await readdir(path.join(root, rel), { withFileTypes: true })
    } catch {
      return
    }
    await Promise.all(
      entries.map(async (e) => {
        const r = rel ? `${rel}/${e.name}` : e.name
        if (skipped(r, e.name)) return
        if (e.isDirectory()) {
          out[r] = [-1, 0]
          return walk(r)
        }
        if (!e.isFile()) return // symlinks, sockets: left alone
        try {
          const st = await lstat(path.join(root, r))
          out[r] = [st.size, Math.round(st.mtimeMs)]
        } catch {
          /* gone meanwhile */
        }
      }),
    )
  }
  await walk('')
  return out
}

async function sameBytes(a: string, b: string): Promise<boolean> {
  const read = (f: string) =>
    new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = []
      createReadStream(f)
        .on('data', (c) => chunks.push(c as Buffer))
        .on('end', () => resolve(Buffer.concat(chunks)))
        .on('error', reject)
    })
  try {
    return (await read(a)).equals(await read(b))
  } catch {
    return false
  }
}

/** Run jobs a few at a time. */
async function pool<T>(items: T[], size: number, fn: (item: T) => Promise<void>): Promise<void> {
  let i = 0
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (i < items.length) await fn(items[i++])
    }),
  )
}

/** APFS-clone the WordPress folder into `dest`, leaving out what scan() leaves out. False if cloning isn't possible here. */
async function cloneTree(root: string, dest: string): Promise<boolean> {
  const jobs: string[] = []
  const collect = (rel: string, depth: number) => {
    for (const name of readdirSync(path.join(root, rel))) {
      const r = rel ? `${rel}/${name}` : name
      if (skipped(r, name)) continue
      // Go one level into wp-content so uploads and caches can be left out; clone the rest whole.
      if (depth === 0 && name === 'wp-content') collect(r, 1)
      else jobs.push(r)
    }
  }
  collect('', 0)
  mkdirSync(path.join(dest, 'wp-content'), { recursive: true })
  let ok = true
  await pool(jobs, 8, async (r) => {
    if (!ok) return
    const res = await run('/bin/cp', ['-cR', path.join(root, r), path.join(dest, r)])
    if (res.code !== 0) ok = false
  })
  return ok
}

export class AiSessions {
  private byId = new Map<string, Stored>()
  private starting = new Map<string, Promise<Stored | null>>()

  constructor(private readonly m: SiteManager) {}

  /** Read the sessions kept in each site's folder. */
  load(sites: Site[]) {
    for (const site of sites) {
      const dir = sessionsRoot(site)
      if (!existsSync(dir)) continue
      for (const id of readdirSync(dir)) {
        if (!SESSION_ID.test(id)) continue // not ours
        try {
          const s = JSON.parse(readFileSync(path.join(dir, id, 'session.json'), 'utf8')) as AiSessionInfo
          if (s.id !== id || typeof s.client !== 'string' || typeof s.startedAt !== 'string') throw new Error('bad')
          if (s.checkpoint !== undefined && !/^[\w.-]+$/.test(String(s.checkpoint))) delete s.checkpoint
          this.byId.set(`${site.id}:${id}`, { ...s, snapshot: s.snapshot === true, siteId: site.id })
        } catch {
          rmSync(path.join(dir, id), { recursive: true, force: true }) // half-made
        }
      }
    }
  }

  /** For the app: each site's sessions, newest first. */
  get state(): Record<string, AiSessionInfo[]> {
    const out: Record<string, AiSessionInfo[]> = {}
    for (const s of this.byId.values()) {
      const { siteId, ...info } = s
      ;(out[siteId] ??= []).push(info)
    }
    for (const list of Object.values(out)) list.sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    return out
  }

  list(siteId: string): AiSessionInfo[] {
    return this.state[siteId] ?? []
  }

  private get(siteId: string, id: string): Stored {
    const s = this.byId.get(`${siteId}:${id}`)
    if (!s) throw new Error('That AI session is no longer kept for this site')
    return s
  }

  private save(site: Site, s: Stored) {
    const { siteId: _site, ...info } = s
    writeFileSync(path.join(sessionDir(site, s.id), 'session.json'), JSON.stringify(info, null, 2))
    this.m.changed()
  }

  /**
   * An AI session named this site: start keeping track of it, the first time. With `changing`, the
   * tool may change the site, so make sure there's a database checkpoint first.
   */
  async touch(site: Site, session: string, client: string, changing: boolean): Promise<void> {
    if (!SESSION_ID.test(session) || this.m.status(site.id) === 'provisioning') return
    const key = `${site.id}:${session}`
    let s = this.byId.get(key) ?? null
    if (!s) {
      let starting = this.starting.get(key)
      if (!starting) {
        starting = this.begin(site, session, client).finally(() => this.starting.delete(key))
        this.starting.set(key, starting)
      }
      s = await starting
      if (!s) return
    }
    s.lastActiveAt = new Date().toISOString()
    if (changing && !s.checkpoint) {
      s.checkpoint = await createCheckpoint(
        this.m,
        site.id,
        `Before ${aiAppName(s.client)} changed anything (AI session)`,
      )
    }
    this.save(site, s)
  }

  private async begin(site: Site, session: string, client: string): Promise<Stored | null> {
    const root = sitePaths(site.path).public
    if (!existsSync(root)) return null
    return this.m.exclusive(site.id, () =>
      this.m.tasks.run(site.id, `Noting the site’s files for ${aiAppName(client)}`, async (task) => {
        const dir = sessionDir(site, session)
        rmSync(dir, { recursive: true, force: true })
        mkdirSync(dir, { recursive: true })
        const manifest = await scan(root)
        writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest))
        const snapshot = await cloneTree(root, path.join(dir, 'files'))
        if (!snapshot) {
          rmSync(path.join(dir, 'files'), { recursive: true, force: true })
          task.log("This disk can't make instant copies, so only the list of changed files will be kept.")
        }
        const now = new Date().toISOString()
        const s: Stored = { id: session, siteId: site.id, client, startedAt: now, lastActiveAt: now, snapshot }
        this.byId.set(`${site.id}:${session}`, s)
        this.save(site, s)
        task.log(
          `${Object.keys(manifest).length.toLocaleString()} files and folders noted, so ${aiAppName(client)}'s changes can be undone`,
        )
        // Keep the newest few per site. A session that ages out takes its database checkpoint with it.
        for (const old of this.list(site.id).slice(KEEP)) {
          if (old.checkpoint)
            rmSync(path.join(backupsRoot(site.id), path.basename(old.checkpoint)), { recursive: true, force: true })
          this.forget(site, old.id)
        }
        return s
      }),
    )
  }

  /** Files added, changed and deleted in the WordPress folder since the session started (for showing). */
  async changes(siteId: string, id: string): Promise<AiChanges> {
    const { added, modified, deleted } = await this.diff(this.m.get(siteId), this.get(siteId, id))
    const total = added.length + modified.length + deleted.length
    const cut = (l: string[]) => l.slice(0, LIST_MAX)
    return {
      added: cut(added),
      modified: cut(modified),
      deleted: cut(deleted),
      total,
      ...([added, modified, deleted].some((l) => l.length > LIST_MAX) ? { truncated: true } : {}),
    }
  }

  private async diff(site: Site, s: Stored): Promise<{ added: string[]; modified: string[]; deleted: string[] }> {
    const dir = sessionDir(site, s.id)
    const before = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as Manifest
    const root = sitePaths(site.path).public
    const now = await scan(root)
    const added: string[] = []
    const modified: string[] = []
    const deleted: string[] = []
    for (const [rel, [size, mtime]] of Object.entries(now)) {
      const was = before[rel]
      if (!was) {
        if (size >= 0) added.push(rel)
      } else if (size >= 0 && (was[0] !== size || was[1] !== mtime)) {
        // Touched but identical (an editor that saves without changes, a re-extracted plugin) isn't a change.
        const same =
          s.snapshot && was[0] === size && (await sameBytes(path.join(dir, 'files', rel), path.join(root, rel)))
        if (!same) modified.push(rel)
      }
    }
    for (const [rel, [size]] of Object.entries(before)) if (size >= 0 && !now[rel]) deleted.push(rel)
    return { added: added.sort(), modified: modified.sort(), deleted: deleted.sort() }
  }

  /**
   * Put the site back the way it was when the session started: files from the snapshot, the
   * database from the checkpoint. The current state is backed up first. Resolves with that backup's id.
   */
  undo(siteId: string, id: string): Promise<{ backup: string; files: number; database: boolean }> {
    const site = this.m.get(siteId)
    const s = this.get(siteId, id)
    return this.m.exclusive(siteId, () =>
      this.m.tasks.run(siteId, `Undoing ${aiAppName(s.client)}’s changes`, async (task) => {
        const ch = await this.diff(site, s)
        const fileChanges = ch.added.length + ch.modified.length + ch.deleted.length
        if (fileChanges && !s.snapshot) {
          throw new Error(
            "This session's files can't be put back (the disk couldn't make instant copies); restore a backup instead",
          )
        }
        task.log('Backing up the current state first…')
        const backup = await writeBackup(this.m, site, `Before undoing ${aiAppName(s.client)}’s changes`, task)

        const wasRunning = this.m.status(siteId) === 'running'
        this.m.setStatus(siteId, 'busy')
        try {
          const root = sitePaths(site.path).public
          const snap = path.join(sessionDir(site, s.id), 'files')
          if (fileChanges) task.log(`Putting back ${fileChanges} file${fileChanges === 1 ? '' : 's'}…`)
          for (const rel of ch.added) await rm(path.join(root, rel), { force: true })
          for (const rel of [...ch.modified, ...ch.deleted]) {
            const to = path.join(root, rel)
            await mkdir(path.dirname(to), { recursive: true })
            await rm(to, { force: true })
            let res = await run('/bin/cp', ['-c', path.join(snap, rel), to])
            if (res.code !== 0) res = await run('/bin/cp', [path.join(snap, rel), to])
            if (res.code !== 0) throw new Error(`Couldn't put back ${rel}: ${res.stderr.trim()}`)
          }
          // Folders the session made that are empty now.
          const before = JSON.parse(
            readFileSync(path.join(sessionDir(site, s.id), 'manifest.json'), 'utf8'),
          ) as Manifest
          const dirs = new Set<string>()
          for (const rel of ch.added) {
            for (let d = path.dirname(rel); d !== '.' && !before[d]; d = path.dirname(d)) dirs.add(d)
          }
          for (const d of [...dirs].sort((a, b) => b.length - a.length)) await rmdir(path.join(root, d)).catch(() => {})

          if (s.checkpoint) {
            task.log('Rolling the database back…')
            await restoreDatabase(
              this.m,
              site,
              path.join(backupsRoot(siteId), path.basename(s.checkpoint), 'database.sql.gz'),
              task,
            )
          } else {
            task.log(`${aiAppName(s.client)} didn't change anything through WP Dock, so the database is left as it is`)
          }
        } finally {
          this.m.setStatus(siteId, wasRunning ? 'running' : 'stopped')
        }
        this.forget(site, s.id)
        task.log(`Done. The state before the undo is the backup “Before undoing ${aiAppName(s.client)}’s changes”.`)
        return { backup, files: fileChanges, database: !!s.checkpoint }
      }),
    )
  }

  /** Stop keeping a session (its file snapshot goes; its database checkpoint stays in Backups). */
  forget(site: Site, id: string) {
    this.byId.delete(`${site.id}:${id}`)
    rmSync(sessionDir(site, id), { recursive: true, force: true })
    this.m.changed()
  }

  dismiss(siteId: string, id: string) {
    this.forget(this.m.get(siteId), id)
  }

  /** A site was deleted or its folder moved: drop what's kept for it in memory. */
  dropSite(siteId: string) {
    for (const key of [...this.byId.keys()]) if (key.startsWith(`${siteId}:`)) this.byId.delete(key)
  }
}
