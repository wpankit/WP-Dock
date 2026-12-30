import { app } from 'electron'
import { execFile } from 'node:child_process'
import {
  accessSync,
  appendFileSync,
  chmodSync,
  constants as fsConstants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { LogKind, McpInfo, SearchReplaceInput, Site, SiteChanges, WebServer } from '../shared/types'
import { environment } from './catalog'
import { dataDir, dataPath, shortHash, sitePaths, standardDataDir } from './paths'
import { isWin } from './platform'
import { wpCli } from './services/php'
import { compareWpVersions } from '../shared/wp-version'
import { createBackup, createCheckpoint, listBackups, restoreBackup, updateWordPress } from './site-ops'
import { listExtensions, updateExtensions } from './extensions'
import type { ExtensionRef } from '../shared/types'
import type { SiteManager } from './sites'
import { wordpressVersions } from './wp-versions'
import { blueprintEnv, createSite, findBlueprint } from './blueprints'
import { wpArgs } from './util/wp-args'
import { run } from './util/proc'
import { aiAppName } from '../shared/ai-client'
import { searchReplace } from './tools/search-replace'
import { deleteCron, listCron, runCron } from './tools/cron'
import { SCAFFOLD_KINDS, listAbilities, runAbility, scaffold, type ScaffoldKind } from './site-tools'

/**
 * The connection between WP Dock and AI tools (Claude Desktop, Claude Code, any MCP client).
 *
 * The MCP server itself (src/mcp/server.ts) is a small script the AI tool starts; it forwards each tool
 * call here over a unix socket in WP Dock's data folder. The socket is mode 0600, so only this macOS
 * user can connect, and no TCP port is opened, so web pages can never reach it. Every request is logged
 * to logs/mcp.log. AI tools can manage and inspect sites, but they cannot delete them.
 *
 * Windows has no unix sockets here, so it's a named pipe whose name comes from the data folder (the MCP
 * server works out the same name). Windows' default pipe permissions let only this user (and administrators) write to it.
 *
 * Wire format: one JSON line in ({ method, params, client }), one JSON line out ({ ok, result | error }).
 */

export const controlSocket = () =>
  isWin ? `\\\\.\\pipe\\wp-dock-${shortHash(dataDir())}` : dataPath('run', 'control.sock')

/** Where a user pastes a command: Terminal on macOS, PowerShell on Windows. */
const TERMINAL = isWin ? 'PowerShell' : 'Terminal'

const MAX_TEXT = 60_000

function clip(text: string, max = MAX_TEXT): string {
  return text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more characters not shown)` : text
}

/** Quote for zsh, or for PowerShell on Windows (where '' is a quote inside single quotes). */
const shellQuote = (s: string) =>
  /^[\w@%+=:,./-]+$/.test(s) ? s : isWin ? `'${s.replace(/'/g, "''")}'` : `'${s.replace(/'/g, `'\\''`)}'`

const clamp = (n: unknown, min: number, max: number, fallback: number) => {
  const v = Number(n)
  return Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback
}

// ---- read-only SQL ---------------------------------------------------------------------------------

/** True if the statement has a `;` outside quotes (a second statement). Comments count, to be safe. */
function hasSecondStatement(sql: string): boolean {
  let quote: string | null = null
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i]
    if (quote) {
      if (c === '\\' && quote !== '`') i++
      else if (c === quote) quote = null
    } else if (c === "'" || c === '"' || c === '`') quote = c
    else if (c === ';') return true
  }
  return false
}

/**
 * query_database only reads. Checked here by statement type, and enforced by MySQL with a READ ONLY
 * transaction (see MysqlServer.readOnlyQuery). Changes go through WP-CLI (`wp db query`), which the AI
 * tool shows to the user before running.
 */
export function checkReadOnlySql(input: string): string {
  const sql = input.trim().replace(/;\s*$/, '')
  if (!sql) throw new Error('Empty query')
  if (!/^(select|show|describe|desc|explain|with)\b/i.test(sql.replace(/^\(+\s*/, ''))) {
    throw new Error(
      'Only SELECT, SHOW, DESCRIBE, EXPLAIN and WITH … SELECT queries can run here. Use run_wp_cli with "db query" to change data.',
    )
  }
  if (hasSecondStatement(sql)) throw new Error('Run one statement at a time')
  if (/\/\*!/.test(sql)) throw new Error('MySQL executable comments (/*! … */) are not allowed')
  if (/\binto\s+(outfile|dumpfile)\b/i.test(sql)) throw new Error('SELECT … INTO OUTFILE is not allowed')
  return sql
}

// ---- WP-CLI arguments --------------------------------------------------------------------------------

// ---- sites -----------------------------------------------------------------------------------------

const LOGS: LogKind[] = ['php', 'debug', 'fpm', 'web', 'mysql']
const WEB_SERVERS: WebServer[] = ['nginx', 'apache', 'caddy']

function resolveSite(m: SiteManager, ref: unknown): Site {
  const raw = String(ref ?? '').trim()
  if (!raw) throw new Error('Name a site (its id, name or address); list_sites shows them')
  const key = raw.toLowerCase()
  const host = key.replace(/^https?:\/\//, '').replace(/[:/].*$/, '')
  const site =
    m.sites.find((s) => s.id === key) ??
    m.sites.find((s) => s.name.toLowerCase() === key) ??
    m.sites.find((s) => s.domain === host)
  if (!site) {
    const known = m.sites.map((s) => s.id).join(', ') || 'none yet'
    throw new Error(`No site called "${raw}". Sites: ${known}`)
  }
  return site
}

function summary(m: SiteManager, s: Site) {
  return {
    id: s.id,
    name: s.name,
    url: m.siteUrl(s),
    status: m.status(s.id),
    folder: m.folders.find((f) => f.id === s.folder)?.name ?? null,
    wordpress: s.wpVersion || null,
    php: s.php,
    mysql: s.mysql,
    webServer: s.webServer,
    https: s.https,
    xdebug: s.xdebug,
    wordpressRoot: sitePaths(s.path).public,
  }
}

/** Wait for the newest task of a site that started at or after `since`; resolve early after `waitMs`. */
async function waitForTask(m: SiteManager, siteId: string, since: number, waitMs: number) {
  const until = Date.now() + waitMs
  for (;;) {
    const task = m.tasks.items.filter((t) => t.siteId === siteId && t.startedAt >= since).pop()
    if (task?.status === 'done') return 'done' as const
    if (task?.status === 'error') throw new Error(task.error || `${task.title} failed`)
    if (!task && !m.sites.some((s) => s.id === siteId)) throw new Error('Setting up the site failed; see WP Dock')
    if (Date.now() > until) return 'still working' as const
    await new Promise((r) => setTimeout(r, 500))
  }
}

type Params = Record<string, unknown>
/** Who's asking: the AI app, and its MCP connection (one per conversation). */
interface Ctx {
  client: string
  session: string
}
type Handler = (p: Params, ctx: Ctx) => Promise<unknown>

/**
 * Tools that name a site, and whether they may change it. The first one in an AI session notes the
 * site's files (so the session's changes can be listed and undone); the first that may change it
 * also saves a database checkpoint. See ai-sessions.ts.
 */
const TOUCHES: Record<string, 'read' | 'change'> = {
  get_site: 'read',
  start_site: 'read',
  stop_site: 'read',
  read_log: 'read',
  query_database: 'read',
  change_environment: 'read',
  set_wp_debug: 'read',
  create_backup: 'read',
  checkpoint_database: 'read',
  list_backups: 'read',
  list_plugins: 'read',
  list_abilities: 'read',
  list_ai_changes: 'read',
  run_wp_cli: 'change',
  restore_backup: 'change',
  update_plugins: 'change',
  update_wordpress: 'change',
  run_ability: 'change',
  scaffold: 'change',
  preview_search_replace: 'read',
  list_cron_events: 'read',
  search_replace: 'change',
  run_cron_event: 'change',
  delete_cron_event: 'change',
}

function handlers(m: SiteManager): Record<string, Handler> {
  return {
    async ping() {
      return 'pong'
    },

    async list_sites() {
      const env = environment()
      return {
        sites: m.sites.map((s) => summary(m, s)),
        folders: m.folders.map((f) => ({
          name: f.name,
          sites: m.sites.filter((s) => s.folder === f.id).map((s) => s.id),
        })),
        available: {
          php: env.php.map((v) => v.version),
          mysql: env.mysql.map((v) => v.version),
          webServers: env.webServers.filter((w) => w.available).map((w) => w.id),
          defaults: env.defaults,
        },
        blueprints: m.allBlueprints().map((b) => ({
          name: b.name,
          kind: b.kind,
          description: b.description,
          ...(b.snapshot ? { copyOf: b.snapshot.from } : {}),
        })),
      }
    },

    async get_site(p) {
      const s = resolveSite(m, p.site)
      const backups = await listBackups(s.id)
      return {
        ...summary(m, s),
        siteFolder: s.path,
        admin: { user: s.admin.user || null, password: s.admin.password, email: s.admin.email || null },
        database: {
          name: s.db.name,
          user: s.db.user,
          password: s.db.password,
          host: '127.0.0.1',
          port: s.ports.db || null,
        },
        phpLimits: s.phpLimits,
        wpDebug: m.status(s.id) === 'running' ? await m.wpDebugEnabled(s.id) : null,
        logs: Object.fromEntries(LOGS.map((k) => [k, m.logFile(s, k)])),
        backups: backups.map((b) => ({ id: b.id, label: b.label, createdAt: b.createdAt, kind: b.kind })),
      }
    },

    async start_site(p) {
      const s = resolveSite(m, p.site)
      await m.startSite(s.id)
      return summary(m, s)
    },

    async stop_site(p) {
      const s = resolveSite(m, p.site)
      await m.stopSite(s.id)
      return summary(m, s)
    },

    async run_wp_cli(p) {
      const s = resolveSite(m, p.site)
      const args = wpArgs(p.args)
      const timeoutMs = clamp(p.timeout_seconds, 5, 900, 120) * 1000
      // A stopped site gets its database started just for the command.
      const res = await m.exclusive(s.id, () =>
        m.withDb(s, () => wpCli({ sitePath: s.path, php: s.php, mysql: s.mysql, timeoutMs }, args, false)),
      )
      return {
        command: ['wp', ...args].map(shellQuote).join(' '),
        exitCode: res.code,
        ...(res.code === -1 ? { note: `Stopped after ${timeoutMs / 1000} seconds` } : {}),
        stdout: clip(res.stdout),
        stderr: clip(res.stderr, 20_000),
      }
    },

    async read_log(p) {
      const s = resolveSite(m, p.site)
      const kind = String(p.log ?? 'php') as LogKind
      if (!LOGS.includes(kind)) throw new Error(`log must be one of ${LOGS.join(', ')}`)
      const log = m.readLog(s.id, kind)
      const lines = clamp(p.lines, 1, 2000, 100)
      if (!log.exists) {
        const hint = kind === 'debug' ? ' WP_DEBUG is off or nothing was logged yet; set_wp_debug turns it on.' : ''
        return `${log.path} doesn't exist yet.${hint}`
      }
      const tail = log.text
        .split('\n')
        .slice(-lines - 1)
        .join('\n')
        .trim()
      return `${log.path} (last ${lines} lines)\n\n${clip(tail) || '(empty)'}`
    },

    async query_database(p) {
      const s = resolveSite(m, p.site)
      const sql = checkReadOnlySql(String(p.sql ?? ''))
      const res = await m.exclusive(s.id, () => m.withDb(s, (db) => db.readOnlyQuery(sql, s.db.name)))
      const rows = res.stdout.replace(/\n$/, '').split('\n')
      const max = 500
      const shown = rows.slice(0, max + 1).join('\n')
      const more = rows.length > max + 1 ? `\n… ${rows.length - max - 1} more rows not shown` : ''
      return rows.length <= 1 && !rows[0] ? 'No rows.' : `${clip(shown)}${more}`
    },

    async create_site(p) {
      const env = environment()
      const name = String(p.name ?? '').trim()
      if (!name) throw new Error('Give the site a name')
      const webServer = String(p.web_server ?? env.defaults.webServer) as WebServer
      if (!WEB_SERVERS.includes(webServer)) throw new Error(`web_server must be one of ${WEB_SERVERS.join(', ')}`)
      const since = Date.now()
      // A blueprint supplies the environment unless the call names one.
      const bp = p.blueprint ? findBlueprint(m, String(p.blueprint)) : null
      const base = bp ? blueprintEnv(bp, env.defaults) : { ...env.defaults, wpVersion: 'latest' }
      const id = createSite(m, {
        name,
        php: String(p.php ?? base.php),
        mysql: String(p.mysql ?? base.mysql),
        webServer: p.web_server ? webServer : base.webServer,
        wpVersion: String(p.wordpress_version ?? base.wpVersion),
        ...(bp ? { blueprint: bp.id } : {}),
      })
      if (p.folder) m.moveSiteToFolder(id, m.findOrCreateFolder(String(p.folder)).id)
      const state = await waitForTask(m, id, since, clamp(p.wait_seconds, 10, 600, 240) * 1000)
      const s = m.get(id)
      return {
        ...(state === 'still working' ? { note: 'Still being set up; list_sites shows when it is running.' } : {}),
        ...summary(m, s),
        admin: { user: s.admin.user, password: s.admin.password },
      }
    },

    async change_environment(p) {
      const s = resolveSite(m, p.site)
      const changes: SiteChanges = {}
      if (p.php !== undefined) changes.php = String(p.php)
      if (p.mysql !== undefined) changes.mysql = String(p.mysql)
      if (p.web_server !== undefined) {
        const w = String(p.web_server) as WebServer
        if (!WEB_SERVERS.includes(w)) throw new Error(`web_server must be one of ${WEB_SERVERS.join(', ')}`)
        changes.webServer = w
      }
      if (!Object.keys(changes).length) throw new Error('Give php, mysql or web_server')
      await m.changeSite(s.id, changes)
      return summary(m, s)
    },

    async set_wp_debug(p) {
      const s = resolveSite(m, p.site)
      const on = p.enabled === true || p.enabled === 'true'
      await m.exclusive(s.id, () => m.setWpDebug(s.id, on))
      return on
        ? `WP_DEBUG is on for ${s.name}: errors go to ${m.logFile(s, 'debug')} (read_log with log "debug"), never to the page.`
        : `WP_DEBUG is off for ${s.name}.`
    },

    async create_backup(p) {
      const s = resolveSite(m, p.site)
      const label = p.label ? String(p.label).slice(0, 80) : 'Backup made by an AI assistant'
      await createBackup(m, s.id, label)
      const latest = (await listBackups(s.id)).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
      return { site: s.id, backup: latest ?? null, restore: 'Restore it from the Backups tab in WP Dock.' }
    },

    async checkpoint_database(p) {
      const s = resolveSite(m, p.site)
      const label = p.label ? String(p.label).slice(0, 80) : 'Checkpoint made by an AI assistant'
      const backupId = await createCheckpoint(m, s.id, label)
      const latest = (await listBackups(s.id)).find((b) => b.id === backupId)
      return {
        site: s.id,
        checkpoint: latest ?? null,
        restore: 'restore_backup with this id rolls the database back; files are not touched.',
      }
    },

    async preview_search_replace(p) {
      const s = resolveSite(m, p.site)
      return { site: s.id, ...(await searchReplace(m, s.id, srInput(p, false))) }
    },

    async search_replace(p) {
      const s = resolveSite(m, p.site)
      const r = await searchReplace(m, s.id, srInput(p, true))
      return {
        site: s.id,
        replaced: r.total,
        columns: r.rows,
        checkpoint: r.checkpoint,
        undo: 'restore_backup with this checkpoint id rolls the database back.',
      }
    },

    async list_cron_events(p) {
      const s = resolveSite(m, p.site)
      return { site: s.id, ...(await listCron(m, s.id)) }
    },

    async run_cron_event(p) {
      const s = resolveSite(m, p.site)
      const r = await runCron(m, s.id, String(p.hook ?? ''))
      return { site: s.id, output: r.output, checkpoint: r.checkpoint }
    },

    async delete_cron_event(p) {
      const s = resolveSite(m, p.site)
      const hook = String(p.hook ?? '')
      const info = await deleteCron(m, s.id, hook)
      return { site: s.id, deleted: hook, remaining: info.events.filter((e) => e.hook === hook).length }
    },

    async list_backups(p) {
      const s = resolveSite(m, p.site)
      return (await listBackups(s.id)).map((b) => ({
        id: b.id,
        label: b.label,
        createdAt: b.createdAt,
        kind: b.kind === 'database' ? 'database checkpoint' : 'files and database',
        ...(b.auto ? { automatic: true } : {}),
        size: b.size,
      }))
    },

    async restore_backup(p) {
      const s = resolveSite(m, p.site)
      const backup = (await listBackups(s.id)).find((b) => b.id === String(p.backup ?? ''))
      if (!backup) throw new Error('No backup with that id; list_backups shows them')
      // Always keep the current state, so an AI-driven restore can be undone.
      const saved = await restoreBackup(m, s.id, backup.id, { saveFirst: true })
      return {
        site: s.id,
        restored: { id: backup.id, label: backup.label, kind: backup.kind },
        undo: saved
          ? `The state before the restore was saved as backup ${saved}; restore_backup with it undoes this.`
          : null,
      }
    },

    async list_plugins(p) {
      const s = resolveSite(m, p.site)
      const list = await listExtensions(m, s.id, p.refresh !== false && p.refresh !== 'false')
      const row = (e: (typeof list.plugins)[number]) => ({
        name: e.name,
        title: e.title,
        status: e.status,
        version: e.version,
        ...(e.update ? { update: e.update, ...(e.canUpdate === false ? { canUpdate: false } : {}) } : {}),
      })
      return {
        site: s.id,
        checkedAt: list.checkedAt,
        ...(list.note ? { note: list.note } : {}),
        plugins: list.plugins.map(row),
        themes: list.themes.map(row),
      }
    },

    async update_plugins(p) {
      const s = resolveSite(m, p.site)
      const names = (v: unknown) => (Array.isArray(v) ? v.map(String) : v ? [String(v)] : [])
      let refs: ExtensionRef[] = [
        ...names(p.plugins).map((name) => ({ kind: 'plugin' as const, name })),
        ...names(p.themes).map((name) => ({ kind: 'theme' as const, name })),
      ]
      if (!refs.length) {
        // Nothing named: everything with an update WordPress can install.
        const list = await listExtensions(m, s.id, true)
        refs = [...list.plugins, ...list.themes]
          .filter((e) => e.update && e.canUpdate !== false)
          .map((e) => ({ kind: e.kind, name: e.name }))
        if (!refs.length) return `Every plugin and theme on ${s.name} is up to date.`
      }
      const backup = p.backup !== false && p.backup !== 'false'
      const results = await updateExtensions(m, s.id, refs, { backup })
      if (results.every((r) => r.status === 'Already up to date')) {
        return { site: s.id, results, note: 'Nothing needed an update, so nothing was changed or backed up.' }
      }
      return {
        site: s.id,
        results,
        backup: backup
          ? 'A backup was made first; restore_backup (or the Backups tab) undoes the update.'
          : 'No backup was made.',
      }
    },

    async update_wordpress(p) {
      const s = resolveSite(m, p.site)
      const latest = (await wordpressVersions())[0]
      const version = p.version ? String(p.version).trim() : latest
      if (!version) throw new Error("Couldn't reach wordpress.org to find the latest WordPress release")
      const before = s.wpVersion
      if (before && compareWpVersions(version, before) <= 0) {
        if (!p.version) return `${s.name} already runs WordPress ${before}, the latest release.`
        throw new Error(`${s.name} runs WordPress ${before}; WordPress ${version} isn't newer. WP Dock only updates.`)
      }
      const backup = p.backup !== false && p.backup !== 'false'
      const after = await updateWordPress(m, s.id, { version, backup })
      return {
        site: s.id,
        before: before || null,
        after,
        backup: backup
          ? 'A backup was made first; the user can restore it from the Backups tab.'
          : 'No backup was made.',
      }
    },

    async list_abilities(p) {
      const s = resolveSite(m, p.site)
      const all = (await listAbilities(m, s)) as Array<{ category?: string | null }>
      const category = p.category ? String(p.category) : ''
      const abilities = category ? all.filter((a) => a.category === category) : all
      return { site: s.id, count: abilities.length, abilities }
    },

    async run_ability(p) {
      const s = resolveSite(m, p.site)
      const timeoutMs = clamp(p.timeout_seconds, 5, 900, 120) * 1000
      const result = await runAbility(m, s, String(p.ability ?? ''), p.input, timeoutMs)
      return { site: s.id, ability: String(p.ability), result }
    },

    async scaffold(p) {
      const s = resolveSite(m, p.site)
      const kind = String(p.kind ?? '') as ScaffoldKind
      if (!SCAFFOLD_KINDS.includes(kind)) throw new Error(`kind must be one of ${SCAFFOLD_KINDS.join(', ')}`)
      return scaffold(m, s, {
        kind,
        slug: String(p.slug ?? ''),
        name: p.name ? String(p.name) : undefined,
        parent: p.parent ? String(p.parent) : undefined,
        namespace: p.namespace ? String(p.namespace) : undefined,
        activate: p.activate === true,
      })
    },

    async list_ai_changes(p, ctx) {
      const s = resolveSite(m, p.site)
      const sessions = await Promise.all(
        m.ai.list(s.id).map(async (x) => ({
          session: x.id,
          thisConversation: x.id === ctx.session,
          app: aiAppName(x.client),
          startedAt: x.startedAt,
          lastActiveAt: x.lastActiveAt,
          databaseCheckpoint: x.checkpoint ?? null,
          filesCanBePutBack: x.snapshot,
          filesChangedSinceStart: await m.ai.changes(s.id, x.id),
        })),
      )
      return {
        site: s.id,
        note: 'Files are those added, changed or deleted in the WordPress folder since the session started (outside uploads and caches), by anyone. undo_ai_changes puts a session back.',
        sessions,
      }
    },

    async undo_ai_changes(p, ctx) {
      const s = resolveSite(m, p.site)
      const id = p.session ? String(p.session) : ctx.session
      if (!id || !m.ai.list(s.id).some((x) => x.id === id)) {
        throw new Error(
          p.session
            ? 'No AI session with that id is kept for this site; list_ai_changes shows them'
            : "This conversation hasn't worked on this site through WP Dock, so there's nothing of its to undo; list_ai_changes shows other sessions",
        )
      }
      const res = await m.ai.undo(s.id, id)
      return {
        site: s.id,
        filesPutBack: res.files,
        databaseRolledBack: res.database,
        undo: `The state before this was backed up as ${res.backup}; restore_backup with it brings the changes back.`,
      }
    },
  }
}

// ---- the socket server -------------------------------------------------------------------------------

function answers(file: string): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.connect(file)
    sock.once('connect', () => {
      sock.destroy()
      resolve(true)
    })
    sock.once('error', () => resolve(false))
  })
}

export class ControlServer {
  private server: net.Server | null = null
  private readonly handlers: Record<string, Handler>

  constructor(private readonly m: SiteManager) {
    this.handlers = handlers(m)
  }

  get running(): boolean {
    return !!this.server
  }

  async start(): Promise<void> {
    if (this.server) return
    const file = controlSocket()
    if (isWin && (await answers(file))) throw new Error('Another copy of WP Dock is already serving AI tools')
    if (!isWin) mkdirSync(path.dirname(file), { recursive: true })
    // A socket file left behind by a crash would block listen(); remove it unless something answers.
    if (!isWin && existsSync(file)) {
      if (await answers(file)) throw new Error('Another copy of WP Dock is already serving AI tools')
      rmSync(file, { force: true })
    }
    const server = net.createServer((sock) => this.serve(sock))
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(file, () => resolve())
    })
    if (!isWin) chmodSync(file, 0o600)
    this.server = server
  }

  async stop(): Promise<void> {
    const server = this.server
    if (!server) return
    this.server = null
    await new Promise<void>((resolve) => server.close(() => resolve()))
    if (!isWin) rmSync(controlSocket(), { force: true })
  }

  private serve(sock: net.Socket) {
    let buf = ''
    sock.setEncoding('utf8')
    sock.on('error', () => {})
    sock.on('data', (chunk: string) => {
      buf += chunk
      if (buf.length > 1_000_000) return sock.destroy()
      const nl = buf.indexOf('\n')
      if (nl === -1) return
      const line = buf.slice(0, nl)
      buf = ''
      sock.pause()
      void this.handle(line).then((reply) => {
        if (!sock.destroyed) sock.end(JSON.stringify(reply) + '\n')
      })
    })
  }

  private async handle(line: string): Promise<{ ok: true; result: unknown } | { ok: false; error: string }> {
    let method = '?'
    let params: Params = {}
    let client = 'unknown client'
    let session = ''
    try {
      const msg = JSON.parse(line) as { method?: unknown; params?: unknown; client?: unknown; session?: unknown }
      method = String(msg.method)
      params = msg.params && typeof msg.params === 'object' ? (msg.params as Params) : {}
      if (typeof msg.client === 'string') client = msg.client.slice(0, 60)
      if (typeof msg.session === 'string' && /^[a-z0-9-]{8,64}$/.test(msg.session)) session = msg.session
    } catch {
      return { ok: false, error: 'Bad request' }
    }
    const handler = Object.hasOwn(this.handlers, method) ? this.handlers[method] : undefined
    const started = Date.now()
    try {
      if (!handler) throw new Error(`Unknown method ${method}`)
      await this.noteSession(method, params, client, session)
      const result = await handler(params, { client, session })
      this.log(client, method, params, `ok ${Date.now() - started}ms`)
      return { ok: true, result }
    } catch (err) {
      const error = (err as Error).message || String(err)
      this.log(client, method, params, `error: ${error.split('\n')[0]}`)
      return { ok: false, error }
    }
  }

  /** Keep track of what this AI session does to the site the tool names (see TOUCHES). */
  private async noteSession(method: string, params: Params, client: string, session: string) {
    const touch = Object.hasOwn(TOUCHES, method) ? TOUCHES[method] : undefined
    if (!touch || !session || params.site === undefined) return
    let site: Site
    try {
      site = resolveSite(this.m, params.site)
    } catch {
      return // the tool itself reports the bad site
    }
    try {
      await this.m.ai.touch(site, session, client, touch === 'change')
    } catch (err) {
      // Never block the tool, but say why its changes can't be undone.
      this.log(client, 'ai-session', { site: site.id }, `error: ${(err as Error).message.split('\n')[0]}`)
    }
  }

  /** logs/mcp.log: what AI tools asked WP Dock to do, one line per request. */
  private log(client: string, method: string, params: Params, outcome: string) {
    try {
      const detail = Object.entries(params)
        .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
        .join(' ')
        .slice(0, 300)
      mkdirSync(dataPath('logs'), { recursive: true })
      appendFileSync(
        dataPath('logs', 'mcp.log'),
        `${new Date().toISOString()} [${client}] ${method} ${detail} → ${outcome}\n`,
      )
    } catch {
      /* logging never breaks a request */
    }
  }
}

// ---- connecting AI tools -------------------------------------------------------------------------------

const SERVER_NAME = 'wp-dock'

type Launch = { command?: string; args?: string[]; env?: Record<string, string> }

/** How an MCP client starts WP Dock's MCP server: the app binary running as Node, plus the script. */
export function mcpLaunch(): { command: string; args: string[]; env: Record<string, string> } {
  const script = app.isPackaged
    ? path.join(process.resourcesPath, 'app.asar.unpacked', 'out', 'main', 'mcp.js')
    : path.join(app.getAppPath(), 'out', 'main', 'mcp.js')
  const env: Record<string, string> = { ELECTRON_RUN_AS_NODE: '1' }
  // A development copy with its own data folder (WPDOCK_DATA_DIR) must point the server at it.
  if (dataDir() !== standardDataDir()) env.WPDOCK_DATA_DIR = dataDir()
  return { command: process.execPath, args: [script], env }
}

/** Whether a client's entry starts this copy of WP Dock's MCP server. */
function launchesThisApp(entry: Launch | undefined): boolean {
  if (!entry) return false
  const want = mcpLaunch()
  return (
    entry.command === want.command &&
    JSON.stringify(entry.args ?? []) === JSON.stringify(want.args) &&
    JSON.stringify(entry.env ?? {}) === JSON.stringify(want.env)
  )
}

const tilde = (p: string) =>
  p === os.homedir() || p.startsWith(os.homedir() + '/') ? '~' + p.slice(os.homedir().length) : p

export function claudeCodeCommand(): string {
  const { command, args, env } = mcpLaunch()
  const envFlags = Object.entries(env).map(([k, v]) => `--env ${shellQuote(`${k}=${v}`)}`)
  return ['claude mcp add', SERVER_NAME, '--scope user', ...envFlags, '--', ...[command, ...args].map(shellQuote)].join(
    ' ',
  )
}

/** The JSON most other MCP apps (Cursor, VS Code, Windsurf…) take in their MCP settings. */
function otherAppsJson(): string {
  return JSON.stringify({ mcpServers: { [SERVER_NAME]: mcpLaunch() } }, null, 2)
}

/**
 * A copy of WP Dock that macOS runs from a temporary place (straight from the disk image, or "translocated"
 * because it was opened from Downloads) has a path that goes away, and so would any connection made to it.
 */
function locationProblem(): string | null {
  if (!app.isPackaged) return null
  const exe = process.execPath
  if (exe.startsWith('/Volumes/'))
    return 'WP Dock is running from its disk image. Drag it to Applications and open it from there before connecting, or the connection stops working when the disk image is ejected.'
  if (exe.includes('/AppTranslocation/'))
    return 'macOS is running WP Dock from a temporary copy. Move WP Dock to Applications and open it from there before connecting, or the connection stops working.'
  return null
}

// -- Claude Desktop

function claudeDesktopConfigFile(): string {
  const override = !app.isPackaged && process.env.WPDOCK_CLAUDE_DESKTOP_CONFIG
  if (override) return override
  if (isWin)
    return path.join(
      process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
      'Claude',
      'claude_desktop_config.json',
    )
  return path.join(os.homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
}

type DesktopConfig = { mcpServers?: Record<string, Launch> }

function readDesktopConfig(file: string): DesktopConfig {
  if (!existsSync(file)) return {}
  const text = readFileSync(file, 'utf8')
  if (!text.trim()) return {}
  try {
    const data = JSON.parse(text) as unknown
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('not an object')
    return data as DesktopConfig
  } catch {
    throw new Error(`Couldn't read ${file}; it isn't valid JSON. Fix it (or remove it), then try again.`)
  }
}

export function claudeDesktopStatus(): McpInfo['claudeDesktop'] {
  const file = claudeDesktopConfigFile()
  if (!existsSync(path.dirname(file))) return 'not-installed'
  try {
    const entry = readDesktopConfig(file).mcpServers?.[SERVER_NAME]
    if (!entry) return 'not-added'
    return launchesThisApp(entry) ? 'added' : 'outdated'
  } catch {
    return 'unreadable'
  }
}

/** Add (or update) the wp-dock entry in Claude Desktop's config, keeping everything else as it was. */
export function addToClaudeDesktop(): string {
  const file = claudeDesktopConfigFile()
  const config = readDesktopConfig(file)
  if (existsSync(file)) copyFileSync(file, `${file}.wpdock-backup`)
  config.mcpServers = { ...config.mcpServers, [SERVER_NAME]: mcpLaunch() }
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.wpdock-tmp`
  writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n')
  renameSync(tmp, file)
  return file
}

// -- Claude Code (in Terminal, and in the Claude app's Code tab)
//
// Claude Code keeps its MCP servers in ~/.claude.json: user-scope ones (every folder) under mcpServers, and
// local-scope ones (one folder only) under projects[<folder>].mcpServers. WP Dock only reads that file; changes
// go through Claude Code's own `claude mcp` commands.

/** A development copy can point everything at a scratch Claude Code config folder instead of the real one. */
const devClaudeConfigDir = () => (!app.isPackaged && process.env.WPDOCK_CLAUDE_CONFIG_DIR) || ''

function claudeCodeConfigFile(): string {
  const dir = devClaudeConfigDir()
  return dir ? path.join(dir, '.claude.json') : path.join(os.homedir(), '.claude.json')
}

type ClaudeCodeConfig = {
  mcpServers?: Record<string, Launch>
  projects?: Record<string, { mcpServers?: Record<string, Launch> } | null>
}

let loginPath: Promise<string> | null = null

/**
 * The PATH a Terminal window gets. Apps opened from the Dock get a bare one, which misses where Claude Code is
 * usually installed (and the node an npm-installed claude needs).
 */
function terminalPath(): Promise<string> {
  // Windows apps get the user's full PATH already.
  if (isWin) return Promise.resolve(process.env.PATH ?? process.env.Path ?? '')
  loginPath ??= new Promise((resolve) => {
    const shell = process.env.SHELL || '/bin/zsh'
    const marker = '__WPDOCK_PATH__'
    execFile(
      shell,
      ['-ilc', `printf '\\n${marker}%s${marker}\\n' "$PATH"`],
      { timeout: 8000, env: { ...process.env, TERM: 'dumb' } },
      (_err, stdout) => {
        const m = new RegExp(`${marker}(.*)${marker}`).exec(String(stdout ?? ''))
        resolve(m?.[1] || process.env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin')
      },
    )
  })
  return loginPath
}

async function findClaude(): Promise<{ bin: string; PATH: string } | null> {
  const PATH = await terminalPath()
  const home = os.homedir()
  const dirs = [path.join(home, '.local', 'bin'), path.join(home, '.claude', 'local'), ...PATH.split(path.delimiter)]
  if (!isWin) dirs.push('/opt/homebrew/bin', '/usr/local/bin')
  for (const dir of dirs) {
    // On Windows only the native claude.exe: an npm-installed claude.cmd can't be run without a shell.
    const bin = path.join(dir, isWin ? 'claude.exe' : 'claude')
    try {
      accessSync(bin, fsConstants.X_OK)
      if (statSync(bin).isFile()) return { bin, PATH }
    } catch {
      /* not here */
    }
  }
  return null
}

interface ClaudeCodeState {
  state: McpInfo['claudeCode']['state']
  cli: { bin: string; PATH: string } | null
  /** Folders with their own (local-scope) wp-dock entry that doesn't start WP Dock; it wins over ours there. */
  brokenFolders: string[]
}

async function claudeCodeState(): Promise<ClaudeCodeState> {
  const cli = await findClaude()
  const file = claudeCodeConfigFile()
  if (!existsSync(file)) return { state: cli ? 'not-added' : 'not-installed', cli, brokenFolders: [] }
  let config: ClaudeCodeConfig
  try {
    config = JSON.parse(readFileSync(file, 'utf8')) as ClaudeCodeConfig
    if (!config || typeof config !== 'object') throw new Error('not an object')
  } catch {
    return { state: 'unreadable', cli, brokenFolders: [] }
  }
  const entry = config.mcpServers?.[SERVER_NAME]
  const brokenFolders = Object.entries(config.projects ?? {})
    .filter(
      ([dir, p]) => p?.mcpServers?.[SERVER_NAME] && !launchesThisApp(p.mcpServers[SERVER_NAME]) && existsSync(dir),
    )
    .map(([dir]) => dir)
  return { state: !entry ? 'not-added' : launchesThisApp(entry) ? 'added' : 'outdated', cli, brokenFolders }
}

/**
 * Connect Claude Code in every folder: remove wp-dock entries that don't start WP Dock (the user-scope one, and
 * any for single folders, which would win there), then add ours with `claude mcp add-json --scope user`.
 */
export async function connectClaudeCode(): Promise<void> {
  const before = await claudeCodeState()
  if (before.state === 'unreadable')
    throw new Error(`${tilde(claudeCodeConfigFile())} isn't valid JSON, so WP Dock won't touch it.`)
  if (!before.cli)
    throw new Error(
      `WP Dock couldn't find the claude command. Install Claude Code, or paste the command shown into ${TERMINAL}.`,
    )
  const { bin, PATH } = before.cli
  const env: NodeJS.ProcessEnv = { ...process.env, PATH }
  if (devClaudeConfigDir()) env.CLAUDE_CONFIG_DIR = devClaudeConfigDir()
  const claude = async (args: string[], cwd = os.homedir()) => {
    const res = await run(bin, args, { cwd, env, timeout: 30_000 })
    if (res.code !== 0)
      throw new Error(`claude ${args.slice(0, 2).join(' ')} failed: ${(res.stderr || res.stdout).trim()}`)
  }
  for (const dir of before.brokenFolders) await claude(['mcp', 'remove', SERVER_NAME, '--scope', 'local'], dir)
  if (before.state !== 'not-added') await claude(['mcp', 'remove', SERVER_NAME, '--scope', 'user'])
  await claude(['mcp', 'add-json', SERVER_NAME, JSON.stringify({ type: 'stdio', ...mcpLaunch() }), '--scope', 'user'])
  const after = await claudeCodeState()
  if (after.state !== 'added' || after.brokenFolders.length)
    throw new Error(`Claude Code didn't keep the connection. Paste the command shown into ${TERMINAL} instead.`)
}

export async function mcpInfo(control: ControlServer, enabled: boolean): Promise<McpInfo> {
  const code = await claudeCodeState()
  return {
    enabled,
    running: control.running,
    claudeDesktop: claudeDesktopStatus(),
    claudeCode: { state: code.state, cli: !!code.cli, brokenFolders: code.brokenFolders.map(tilde) },
    claudeCodeCommand: claudeCodeCommand(),
    otherAppsJson: otherAppsJson(),
    locationProblem: locationProblem(),
    logFile: dataPath('logs', 'mcp.log'),
  }
}

/** search_replace and its preview take snake_case options; escaped and skip_guid default to true. */
function srInput(p: Params, apply: boolean): SearchReplaceInput {
  return {
    search: String(p.search ?? ''),
    replace: String(p.replace ?? ''),
    apply,
    escaped: p.escaped !== false,
    regex: p.regex === true,
    allTables: p.all_tables === true,
    skipGuid: p.skip_guid !== false,
  }
}
