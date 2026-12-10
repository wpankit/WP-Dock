import { app } from 'electron'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type {
  AppState,
  Blueprint,
  CreateSiteInput,
  Folder,
  ImportSiteInput,
  LogKind,
  PhpLimits,
  ServiceName,
  ServiceState,
  Settings,
  Site,
  SiteChanges,
  SiteExtensions,
  SiteRuntime,
  UpdateCounts,
  WebServer,
} from '../shared/types'
import {
  MYSQL_VERSIONS,
  PHP_VERSIONS,
  anyPhp,
  clientBinDir,
  ensureInstalled,
  environment,
  isInstalled,
  type RuntimeKind,
} from './catalog'
import {
  importDump,
  importSiteFiles,
  importWpress,
  rewriteSiteUrl,
  tablePrefix,
  updateDbHost,
  wpVersionOf,
} from './importer'
import { adminerIndexPhp } from './adminer'
import { bin, dataPath, hasApache, hasNginx, mysqlPaths, sitePaths, vendorDir } from './paths'
import { webPortsProblem } from '../shared/ports'
import { CaddyService, portHolder, type CaddySite } from './services/caddy'
import { MailpitService } from './services/mailpit'
import { MYSQL_PASSWORD, MYSQL_USER, MysqlServer } from './services/mysql'
import { DEFAULT_PHP_LIMITS, PhpFpm, validateLimits, wpCli, writeFpmConf, writePhpIni } from './services/php'
import { SiteWebServer } from './services/webserver'
import { STARTER_BLUEPRINTS } from './blueprint-starters'
import {
  loadBlueprints,
  loadFolders,
  loadSettings,
  loadSites,
  saveBlueprints,
  saveFolders,
  saveSettings,
  saveSites,
} from './store'
import { Task, TaskList } from './tasks'
import { AiSessions } from './ai-sessions'
import { AppUpdates } from './app-update'
import { ShareManager } from './share'
import { findFreePort, isPortFree, reapOrphans, run, waitForPort, type ManagedProcess } from './util/proc'
import { installMuPlugin } from './wp-assets'
import { isWpress } from './wpress'

const RESERVED_SLUGS = new Set(['adminer', 'mail', 'www', 'wpdock'])

const randomPassword = (len = 20) =>
  randomBytes(len * 2)
    .toString('base64')
    .replace(/[^a-zA-Z0-9]/g, '')
    .slice(0, len)

export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/, '') || 'site'
  )
}

interface SiteProcs {
  mysql?: MysqlServer
  fpm?: PhpFpm
  web?: SiteWebServer
}

export interface SiteEnv {
  php: string
  mysql: string
  webServer: WebServer
}

/** Copy a folder, as an instant APFS clone when possible. Never modifies the source. */
export async function cloneDir(from: string, to: string): Promise<void> {
  mkdirSync(path.dirname(to), { recursive: true })
  const res = await run('/bin/cp', ['-cR', from, to])
  if (res.code === 0) return
  rmSync(to, { recursive: true, force: true })
  const plain = await run('/bin/cp', ['-R', from, to])
  if (plain.code !== 0) throw new Error(`Copy failed: ${(plain.stderr || res.stderr).trim().split('\n').pop()}`)
}

export class SiteManager {
  settings: Settings
  sites: Site[]
  folders: Folder[]
  /** The user's own blueprints; `allBlueprints()` adds the starters. */
  blueprints: Blueprint[]
  /** Each site's plugins and themes from the last check (see extensions.ts), and their update counts. */
  readonly extensions = new Map<string, SiteExtensions>()
  updates: Record<string, UpdateCounts> = {}
  /** Called after a site has started (from the app, the menu bar or an AI tool). */
  private startedHooks = new Set<(id: string) => void>()
  readonly tasks: TaskList
  httpsTrusted = false
  private runtime: Record<string, SiteRuntime> = {}
  private services: Record<ServiceName, ServiceState> = {
    caddy: { status: 'stopped' },
    mailpit: { status: 'stopped' },
  }
  private procs = new Map<string, SiteProcs>()
  private locks = new Map<string, Promise<unknown>>()
  private toolsFpm: PhpFpm | null = null
  /** Adminer's PHP-FPM port once it has started (0 before). */
  private adminerPort = 0
  private listeners = new Set<() => void>()
  private notifyTimer: NodeJS.Timeout | null = null
  private ready: Promise<void> | null = null
  private shuttingDown = false
  private routerRestarting = false

  readonly caddy: CaddyService
  readonly mailpit: MailpitService
  /** Share links (public links through Cloudflare), per site. */
  readonly shares: ShareManager
  /** What AI sessions changed on each site, so it can be undone. */
  readonly ai: AiSessions
  /** Whether a newer WP Dock is out. */
  readonly appUpdates: AppUpdates
  readonly runDir = dataPath('run')

  constructor() {
    this.settings = loadSettings()
    this.sites = loadSites()
    this.folders = loadFolders()
    this.blueprints = loadBlueprints()
    // A site filed in a folder that no longer exists is simply listed on its own.
    const folderIds = new Set(this.folders.map((f) => f.id))
    for (const s of this.sites) if (s.folder && !folderIds.has(s.folder)) delete s.folder
    this.tasks = new TaskList(this.changed)
    for (const s of this.sites) this.runtime[s.id] = { status: 'stopped' }
    const { ports } = this.settings
    this.caddy = new CaddyService({ http: ports.http, https: ports.https, admin: ports.caddyAdmin }, this.runDir)
    this.mailpit = new MailpitService(ports.mailpitSmtp, ports.mailpitUi, this.runDir, () => this.reservedPorts())
    this.shares = new ShareManager(this)
    this.shares.clearLeftovers(this.sites)
    this.ai = new AiSessions(this)
    this.ai.load(this.sites)
    this.appUpdates = new AppUpdates(() => this.settings.updateCheck, this.changed)

    const watch = (name: ServiceName, svc: { onExit(fn: (c: number | null) => void): void }) =>
      svc.onExit((code) => {
        if (this.shuttingDown || this.routerRestarting) return
        this.setService(name, { status: 'error', error: `exited unexpectedly (code ${code}); see logs/${name}.log` })
      })
    watch('caddy', this.caddy)
    watch('mailpit', this.mailpit)
  }

  // ---- state ---------------------------------------------------------------------------------------

  onStarted(fn: (id: string) => void): void {
    this.startedHooks.add(fn)
  }

  /** Note that a site is in use now; automatic backups skip sites nobody has used since the last one. */
  touch(id: string) {
    const site = this.sites.find((s) => s.id === id)
    if (!site) return
    site.lastActiveAt = new Date().toISOString()
    this.persist()
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  changed = () => {
    if (this.notifyTimer) return
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null
      for (const fn of this.listeners) fn()
    }, 50)
  }

  snapshot(): AppState {
    return {
      sites: this.sites,
      folders: this.folders,
      blueprints: this.allBlueprints(),
      runtime: this.runtime,
      updates: this.updates,
      services: this.services,
      tasks: this.tasks.items,
      settings: this.settings,
      env: environment(),
      shares: this.shares.state,
      aiSessions: this.ai.state,
      httpsTrusted: this.httpsTrusted,
      missingBinaries: this.missingBinaries(),
      packaged: app.isPackaged,
      appUpdate: this.appUpdates.state,
    }
  }

  missingBinaries(): string[] {
    const missing: string[] = []
    if (!PHP_VERSIONS.some((v) => isInstalled('php', v))) missing.push('php')
    if (!MYSQL_VERSIONS.some((v) => isInstalled('mysql', v))) missing.push('mysql')
    if (!existsSync(bin.caddy())) missing.push('caddy')
    if (!existsSync(bin.mailpit())) missing.push('mailpit')
    if (!existsSync(bin.wpCli())) missing.push('wp-cli')
    return missing
  }

  private setService(name: ServiceName, state: ServiceState) {
    this.services[name] = state
    this.changed()
  }

  setStatus(id: string, status: SiteRuntime['status'], error?: string) {
    this.runtime[id] = { status, error }
    this.changed()
  }

  /** Sites still being set up are kept out of sites.json, so a crash mid-setup leaves nothing half-registered. */
  persist() {
    saveSites(this.sites.filter((s) => this.runtime[s.id]?.status !== 'provisioning'))
    this.changed()
  }

  get(id: string): Site {
    const site = this.sites.find((s) => s.id === id)
    if (!site) throw new Error(`Unknown site ${id}`)
    return site
  }

  status(id: string) {
    return this.runtime[id]?.status ?? 'stopped'
  }

  siteUrl(site: Site, https = site.https): string {
    return this.origin(site.domain, https)
  }

  /** http(s)://host, with the router's port unless it's the standard one for the scheme. */
  origin(host: string, https = false): string {
    const port = https ? this.settings.ports.https : this.settings.ports.http
    const omit = port === (https ? 443 : 80)
    return `${https ? 'https' : 'http'}://${host}${omit ? '' : `:${port}`}`
  }

  /** Serialise operations per site (start, stop, environment changes, backups…). */
  exclusive<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(id) ?? Promise.resolve()
    const next = prev.then(fn, fn)
    this.locks.set(
      id,
      next.catch(() => {}),
    )
    return next
  }

  allBlueprints(): Blueprint[] {
    return [...STARTER_BLUEPRINTS, ...this.blueprints]
  }

  saveBlueprints() {
    saveBlueprints(this.blueprints)
    this.changed()
  }

  dismissTask(id: string) {
    this.tasks.dismiss(id)
  }

  // ---- router services (Caddy, Mailpit) -------------------------------------------------------------

  private reaped = false

  /** Start the router and Mailpit again after either failed to start or stopped unexpectedly. */
  retryServices(): Promise<void> {
    const failed = (['caddy', 'mailpit'] as const).some((n) => this.services[n].status === 'error')
    if (failed) this.ready = null
    return this.boot()
  }

  /** Start Caddy and Mailpit once; every site operation awaits this. */
  boot(): Promise<void> {
    if (!this.ready) {
      this.ready = this.bootServices()
      this.ready.catch(() => {
        this.ready = null // allow a retry from the UI
      })
    }
    return this.ready
  }

  private async bootServices(): Promise<void> {
    const missing = this.missingBinaries()
    if (missing.length) throw new Error(`Missing binaries: ${missing.join(', ')}. Run "npm run fetch-binaries".`)
    // Only once per launch: a retried boot must not sweep processes this run has started since.
    if (!this.reaped) {
      await reapOrphans(this.runDir, [vendorDir(), dataPath(), this.settings.sitesRoot])
      this.reaped = true
    }
    const manifest = this.vendorManifest()
    const startOne = async (name: ServiceName, svc: { start(): Promise<void>; running: boolean }) => {
      if (svc.running) return
      this.setService(name, { status: 'starting' })
      try {
        await svc.start()
        this.setService(name, { status: 'running', version: manifest[name] })
      } catch (err) {
        this.setService(name, { status: 'error', error: (err as Error).message })
        throw err
      }
    }
    const results = await Promise.allSettled([startOne('caddy', this.caddy), startOne('mailpit', this.mailpit)])
    const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined
    if (failed) throw failed.reason
  }

  private vendorManifest(): Record<string, string> {
    try {
      return JSON.parse(readFileSync(path.join(vendorDir(), 'manifest.json'), 'utf8'))
    } catch {
      return {}
    }
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true
    for (const id of this.procs.keys()) if (this.status(id) === 'running') this.touch(id)
    await Promise.allSettled([...this.procs.keys()].map((id) => this.stopProcs(id)))
    await this.toolsFpm?.stop()
    await Promise.allSettled([this.caddy.stop(), this.mailpit.stop()])
  }

  // ---- runtimes and ports ---------------------------------------------------------------------------

  /** Download any PHP/MySQL version the site needs that isn't installed yet. */
  async ensureRuntimes(site: Pick<Site, 'id' | 'php' | 'mysql'>, task?: Task): Promise<void> {
    const missing = (['php', 'mysql'] as RuntimeKind[]).filter((k) => !isInstalled(k, site[k]))
    if (!missing.length) return
    const install = async (t: Task) => {
      for (const k of missing) await ensureInstalled(k, site[k], t)
      this.changed()
    }
    if (task) await install(task)
    else {
      const names = missing.map((k) => `${k === 'php' ? 'PHP' : 'MySQL'} ${site[k]}`).join(' and ')
      await this.tasks.run(site.id, `Downloading ${names}`, install)
    }
  }

  /** Site ports are picked from `siteBase` up; this is how far up they can go. */
  private static readonly SITE_PORT_SPAN = 2000

  /**
   * Ports WP Dock keeps for itself: the router's (web and admin), the mail catcher's, Adminer's, and the
   * range site ports come from. Mailpit and the admin API never fall back into these.
   */
  private reservedPorts(): Set<number> {
    const { http, https, caddyAdmin, mailpitSmtp, mailpitUi, siteBase } = this.settings.ports
    const set = new Set([http, https, caddyAdmin, mailpitSmtp, mailpitUi, this.adminerPort])
    if (this.caddy) set.add(this.caddy.adminPort)
    if (this.mailpit) set.add(this.mailpit.smtpPort).add(this.mailpit.uiPort)
    for (let p = siteBase - 1; p < siteBase + SiteManager.SITE_PORT_SPAN; p++) set.add(p)
    return set
  }

  private takenPorts(site: Site, except: keyof Site['ports']): Set<number> {
    const { siteBase, ...router } = this.settings.ports
    const taken = new Set<number>([...Object.values(router), siteBase - 1, this.adminerPort])
    taken.add(this.caddy.adminPort).add(this.mailpit.smtpPort).add(this.mailpit.uiPort)
    for (const s of this.sites) {
      for (const [k, p] of Object.entries(s.ports)) if (p && !(s.id === site.id && k === except)) taken.add(p)
    }
    return taken
  }

  /** Keep the site's ports if they're still free, otherwise pick new ones. Returns true if anything moved. */
  private async ensurePort(site: Site, key: keyof Site['ports']): Promise<boolean> {
    const current = site.ports[key]
    const taken = this.takenPorts(site, key)
    if (current && !taken.has(current) && (await isPortFree(current))) return false
    site.ports[key] = await findFreePort(this.settings.ports.siteBase, taken)
    this.persist()
    return !!current
  }

  // ---- per-site processes ---------------------------------------------------------------------------

  private procsFor(id: string): SiteProcs {
    let p = this.procs.get(id)
    if (!p) {
      p = {}
      this.procs.set(id, p)
    }
    return p
  }

  /** Mark a site as failed when one of its processes dies on its own, and stop the rest. */
  private watch(id: string, key: keyof SiteProcs, proc: ManagedProcess, label: string, logHint: string) {
    proc.onExit((code) => {
      const cur = this.procs.get(id)
      if (!cur || (cur[key] as { proc: ManagedProcess } | undefined)?.proc !== proc) return
      cur[key] = undefined
      if (this.shuttingDown || this.status(id) !== 'running') return
      void (async () => {
        await this.caddy.removeSite(id).catch(() => {})
        await this.stopProcs(id)
        this.setStatus(id, 'error', `${label} exited (code ${code}); see ${logHint}`)
      })()
    })
  }

  /** Start (or reuse) the site's MySQL server. */
  async startDb(site: Site, task?: Task, adoptPassword?: string): Promise<MysqlServer> {
    const procs = this.procsFor(site.id)
    if (procs.mysql?.running) return procs.mysql
    await this.ensureRuntimes(site, task)
    const moved = await this.ensurePort(site, 'db')
    const logFile = path.join(sitePaths(site.path).logs, 'mysql-error.log')
    const server = new MysqlServer({
      siteId: site.id,
      version: site.mysql,
      port: site.ports.db,
      logFile,
      runDir: this.runDir,
    })
    this.watch(site.id, 'mysql', server.proc, 'MySQL', logFile)
    procs.mysql = server
    try {
      await server.start(adoptPassword)
    } catch (err) {
      procs.mysql = undefined
      await server.stop()
      throw err
    }
    if (moved && existsSync(path.join(sitePaths(site.path).public, 'wp-config.php'))) {
      await updateDbHost(site, server.host)
    }
    return server
  }

  async stopDb(id: string): Promise<void> {
    const procs = this.procs.get(id)
    const server = procs?.mysql
    if (!server) return
    procs.mysql = undefined
    await server.stop()
  }

  /** Run `fn` with the site's database up, starting MySQL just for the job if the site is stopped. */
  async withDb<T>(site: Site, fn: (db: MysqlServer) => Promise<T>, task?: Task): Promise<T> {
    const wasUp = !!this.procs.get(site.id)?.mysql?.running
    const db = await this.startDb(site, task)
    try {
      return await fn(db)
    } finally {
      if (!wasUp && this.status(site.id) !== 'running') await this.stopDb(site.id)
    }
  }

  private async stopProcs(id: string): Promise<void> {
    // A share link only lives as long as the site runs.
    await this.shares.stop(id)
    const procs = this.procs.get(id)
    if (!procs) return
    this.procs.delete(id)
    await Promise.allSettled([procs.web?.stop(), procs.fpm?.stop()])
    await procs.mysql?.stop()
  }

  writeSiteConfig(site: Site) {
    writePhpIni(site.path, {
      php: site.php,
      limits: site.phpLimits,
      sendmailPath: this.mailpit.sendmailPath(),
      xdebug: site.xdebug,
    })
    writeFpmConf(site.path, site.ports.fpm)
  }

  private async startUnlocked(id: string, task?: Task): Promise<void> {
    const site = this.get(id)
    const status = this.status(id)
    if (status === 'running') return
    this.setStatus(id, 'starting')
    try {
      await this.boot()
      const p = sitePaths(site.path)
      if (!existsSync(p.public)) throw new Error(`Site folder is missing: ${site.path}`)
      // WordPress may have been updated from wp-admin since WP Dock last looked.
      const onDisk = wpVersionOf(p.public)
      if (onDisk && onDisk !== site.wpVersion) {
        site.wpVersion = onDisk
        this.persist()
      }
      if (site.webServer === 'nginx' && !hasNginx()) throw new Error('nginx is not installed in this build')
      if (site.webServer === 'apache' && !hasApache()) throw new Error('Apache is not installed in this build')
      await this.ensureRuntimes(site, task)
      const db = await this.startDb(site, task)
      await this.syncSiteUrl(site, db, task)

      await this.ensurePort(site, 'fpm')
      if (site.webServer !== 'caddy') await this.ensurePort(site, 'web')
      this.writeSiteConfig(site)
      installMuPlugin(site.path)

      const procs = this.procsFor(id)
      const fpm = new PhpFpm(id, site.path, site.php, this.runDir)
      this.watch(id, 'fpm', fpm.proc, 'PHP-FPM', path.join(p.logs, 'php-fpm.log'))
      procs.fpm = fpm
      fpm.start()
      await waitForPort(site.ports.fpm, 10000, () => fpm.proc.running)

      if (site.webServer !== 'caddy') {
        const web = new SiteWebServer(site.webServer, site, this.runDir)
        this.watch(id, 'web', web.proc, site.webServer, p.logs)
        procs.web = web
        await web.start()
        await this.caddy.addSite({ id, domain: site.domain, https: site.https, upstreamPort: site.ports.web })
      } else {
        await this.caddy.addSite({
          id,
          domain: site.domain,
          https: site.https,
          root: p.public,
          fpmPort: site.ports.fpm,
        })
      }
      this.setStatus(id, 'running')
    } catch (err) {
      await this.caddy.removeSite(id).catch(() => {})
      await this.stopProcs(id)
      this.setStatus(id, 'error', (err as Error).message)
      throw err
    }
  }

  /** How the router serves a site: through its own nginx/Apache, or PHP over FastCGI. */
  caddySite(site: Site): CaddySite {
    return site.webServer === 'caddy'
      ? {
          id: site.id,
          domain: site.domain,
          https: site.https,
          root: sitePaths(site.path).public,
          fpmPort: site.ports.fpm,
        }
      : { id: site.id, domain: site.domain, https: site.https, upstreamPort: site.ports.web }
  }

  /** Re-register a running site's router routes (after toggling HTTPS). */
  private async refreshRoute(site: Site): Promise<void> {
    await this.caddy.addSite(this.caddySite(site))
  }

  /**
   * Bring the URL WordPress has stored in line with the site's address, after the router's ports or
   * the site's domain changed. Only a WP Dock address (something.localhost) is rewritten; a URL the
   * user set to anything else is left alone, as is a database WordPress isn't installed in yet.
   */
  private async syncSiteUrl(site: Site, db: MysqlServer, task?: Task): Promise<void> {
    const prefix = tablePrefix(site.path) ?? 'wp_'
    const res = await db
      .query(`SELECT option_value FROM \`${prefix}options\` WHERE option_name = 'home' LIMIT 1`, site.db.name)
      .catch(() => null)
    const stored = res?.code === 0 ? res.stdout.trim().replace(/\/+$/, '') : ''
    const want = this.siteUrl(site)
    if (!stored || stored === want || !/^https?:\/\/[a-z0-9.-]+\.localhost(:\d+)?$/i.test(stored)) return
    const rewrite = async (t: Task) => {
      t.log(`The site's address changed: ${stored} → ${want}`)
      await rewriteSiteUrl(site, db, want, t)
    }
    if (task) await rewrite(task)
    else await this.tasks.run(site.id, 'Updating the site address', rewrite)
  }

  /** Give a site a new address, <name>.localhost. Its folder and database stay as they are. */
  changeDomain(id: string, name: string): Promise<Site> {
    const site = this.get(id)
    const slug = slugify(name)
    // slugify() falls back to "site" for input with no letters or digits.
    if (!slug || (slug === 'site' && !/site/i.test(name))) throw new Error('Enter a name for the address')
    if (RESERVED_SLUGS.has(slug)) throw new Error(`${slug}.localhost is reserved by WP Dock`)
    const domain = `${slug}.localhost`
    if (domain === site.domain) return Promise.resolve(site)
    if (this.sites.some((s) => s.id !== id && s.domain === domain))
      throw new Error(`${domain} is already used by another site`)
    const status = this.status(id)
    if (status === 'provisioning' || status === 'busy')
      throw new Error('Wait for the current job on this site to finish')
    return this.exclusive(id, () =>
      this.tasks.run(id, 'Changing the site address', async (task) => {
        const wasRunning = this.status(id) === 'running'
        if (wasRunning) await this.stopUnlocked(id)
        const before = this.siteUrl(site)
        site.domain = domain
        this.persist()
        task.log(`${before} → ${this.siteUrl(site)}`)
        // Starting rewrites the stored URLs; a stopped site gets its database started just for that.
        if (wasRunning) await this.startUnlocked(id, task)
        else await this.withDb(site, (db) => this.syncSiteUrl(site, db, task), task)
        task.log(`Done: ${this.siteUrl(site)}`)
        return site
      }),
    )
  }

  /**
   * Move the router to other web ports (80/443 or 8880/8443). Running sites are stopped, the router
   * restarts on the new ports, and the sites start again, which rewrites their stored URLs.
   */
  async setWebPorts(ports: { http: number; https: number }): Promise<void> {
    const cur = this.settings.ports
    if (cur.http === ports.http && cur.https === ports.https) return
    const problem = webPortsProblem(ports) ?? (await this.webPortsInUse(ports))
    if (problem) throw new Error(problem)
    const running = this.sites.filter((s) => this.status(s.id) === 'running').map((s) => s.id)
    await Promise.all(running.map((id) => this.stopSite(id)))
    await this.ready?.catch(() => {})
    this.routerRestarting = true
    try {
      await this.toolsFpm?.stop()
      this.toolsFpm = null
      await this.caddy.stop()
      this.settings.ports = { ...cur, ...ports }
      saveSettings(this.settings)
      this.caddy.setPorts(ports)
      this.setService('caddy', { status: 'stopped' })
    } finally {
      this.routerRestarting = false
    }
    this.ready = null
    await this.boot()
    for (const id of running) await this.startSite(id).catch(() => {})
  }

  /** Why these web ports can't be used right now (WP Dock needs them, or another app has them), or null. */
  private async webPortsInUse(ports: { http: number; https: number }): Promise<string | null> {
    const { siteBase } = this.settings.ports
    const own: Array<[number, string]> = [
      [this.caddy.adminPort, 'the router’s admin API'],
      [this.mailpit.smtpPort, 'the mail catcher'],
      [this.mailpit.uiPort, 'the mail inbox'],
      [this.adminerPort, 'Adminer'],
    ]
    for (const p of [ports.http, ports.https]) {
      const mine = own.find(([q]) => q === p)
      if (mine) return `WP Dock uses port ${p} for ${mine[1]}. Pick another port.`
      if (p >= siteBase - 1 && p < siteBase + SiteManager.SITE_PORT_SPAN) {
        return `Ports ${siteBase - 1} to ${siteBase + SiteManager.SITE_PORT_SPAN - 1} are kept for WP Dock’s sites. Pick another port.`
      }
    }
    const cur = this.settings.ports
    for (const p of [ports.http, ports.https]) {
      if (this.caddy.running && (p === cur.http || p === cur.https)) continue // the router has it now
      const who = await portHolder(p)
      if (who) {
        return (
          `Port ${p} is already used by ${who}. ` +
          (p < 1024 ? "Quit that app first (if it's Local, quit Local), then switch." : 'Pick another port.')
        )
      }
    }
    return null
  }

  private async stopUnlocked(id: string): Promise<void> {
    if (!this.procs.has(id) && this.status(id) === 'stopped') return
    if (this.status(id) === 'running') this.touch(id)
    this.setStatus(id, 'stopping')
    try {
      await this.shares.stop(id)
      if (this.caddy.running) await this.caddy.removeSite(id).catch(() => {})
      await this.stopProcs(id)
    } finally {
      this.setStatus(id, 'stopped')
    }
  }

  startSite(id: string): Promise<void> {
    const started = this.exclusive(id, () => this.startUnlocked(id))
    started.then(
      () => {
        this.touch(id)
        for (const fn of this.startedHooks) fn(id)
      },
      () => {},
    )
    return started
  }

  stopSite(id: string): Promise<void> {
    if (this.status(id) === 'provisioning') return Promise.reject(new Error('Wait for the site to finish setting up'))
    return this.exclusive(id, () => this.stopUnlocked(id))
  }

  // ---- creating sites -------------------------------------------------------------------------------

  reserveIdentity(name: string) {
    const trimmed = name.trim()
    if (!trimmed) throw new Error('Give the site a name')
    let base = slugify(trimmed)
    if (RESERVED_SLUGS.has(base)) base = `${base}-site`
    const taken = (slug: string) =>
      this.sites.some((s) => s.id === slug) ||
      existsSync(path.join(this.settings.sitesRoot, slug)) ||
      existsSync(mysqlPaths(slug).root)
    let slug = base
    for (let n = 2; taken(slug); n++) slug = `${base}-${n}`
    return { name: trimmed, slug }
  }

  validateEnv(env: SiteEnv): SiteEnv {
    if (!PHP_VERSIONS.includes(env.php)) throw new Error(`PHP ${env.php} isn't available`)
    if (!MYSQL_VERSIONS.includes(env.mysql)) throw new Error(`MySQL ${env.mysql} isn't available`)
    if (env.webServer === 'nginx' && !hasNginx()) throw new Error('nginx is not installed in this build')
    if (env.webServer === 'apache' && !hasApache()) throw new Error('Apache is not installed in this build')
    if (!['nginx', 'apache', 'caddy'].includes(env.webServer)) throw new Error(`Unknown web server ${env.webServer}`)
    return env
  }

  newSiteRecord(name: string, slug: string, env: SiteEnv, source: Site['source']): Site {
    this.validateEnv(env)
    return {
      id: slug,
      name,
      domain: `${slug}.localhost`,
      path: path.join(this.settings.sitesRoot, slug),
      php: env.php,
      mysql: env.mysql,
      webServer: env.webServer,
      https: false,
      xdebug: false,
      wpVersion: '',
      db: { name: 'wordpress', user: MYSQL_USER, password: MYSQL_PASSWORD },
      admin: { user: 'admin', password: randomPassword(16), email: `admin@${slug}.localhost` },
      phpLimits: { ...DEFAULT_PHP_LIMITS },
      ports: { fpm: 0, db: 0, web: 0 },
      createdAt: new Date().toISOString(),
      source,
    }
  }

  /** Remove everything a failed setup created. */
  private async rollback(site: Site) {
    await this.caddy.removeSite(site.id).catch(() => {})
    await this.stopProcs(site.id)
    this.sites = this.sites.filter((s) => s.id !== site.id)
    delete this.runtime[site.id]
    this.persist()
    rmSync(site.path, { recursive: true, force: true })
    rmSync(mysqlPaths(site.id).root, { recursive: true, force: true })
  }

  /**
   * Shared skeleton for every way a site comes into being (create, import, clone, migrate): reserve
   * the record, make sure runtimes and router are up, run `body`, then start the site. Any failure
   * rolls everything back. Returns the new site's id immediately; progress shows as a task.
   * With `after`, the work waits for that to settle first (bulk jobs run one site at a time).
   */
  provision(site: Site, title: string, body: (task: Task) => Promise<void>, after?: Promise<unknown>): string {
    this.sites.push(site)
    this.setStatus(site.id, 'provisioning')
    void this.exclusive(site.id, () =>
      this.tasks.run(site.id, title, async (task) => {
        if (after) {
          task.log('Queued: waiting for the sites before it to finish…')
          await after.catch(() => {})
        }
        try {
          mkdirSync(site.path, { recursive: true })
          await this.ensureRuntimes(site, task)
          task.log('Starting the router…')
          await this.boot()
          this.writeSiteConfig(site)
          await body(task)
          installMuPlugin(site.path)
          this.setStatus(site.id, 'stopped')
          this.persist()
          await this.startUnlocked(site.id, task)
          task.log(`Running at ${this.siteUrl(site)}`)
        } catch (err) {
          await this.rollback(site)
          throw err
        }
      }),
    ).catch(() => {})
    return site.id
  }

  /** Settles once the jobs queued on a site so far (setting it up, say) have finished, whatever their outcome. */
  settled(id: string): Promise<void> {
    return this.exclusive(id, async () => {})
  }

  /**
   * A new WordPress site. A blueprint passes `extras`: `prepare` adjusts the record before anything is
   * set up (HTTPS, PHP limits, folder…), `afterInstall` runs once WordPress is installed.
   */
  createSite(
    input: CreateSiteInput,
    extras: { title?: string; prepare?(site: Site): void; afterInstall?(site: Site, task: Task): Promise<void> } = {},
  ): string {
    const { name, slug } = this.reserveIdentity(input.name)
    const site = this.newSiteRecord(name, slug, input, extras.afterInstall ? 'blueprint' : 'created')
    extras.prepare?.(site)
    return this.provision(site, extras.title ?? `Creating ${name}`, async (task) => {
      const wp = { sitePath: site.path, php: site.php, mysql: site.mysql, onLine: task.log }
      mkdirSync(sitePaths(site.path).public, { recursive: true })
      const version = input.wpVersion && input.wpVersion !== 'latest' ? [`--version=${input.wpVersion}`] : []
      task.log(`Downloading WordPress ${input.wpVersion || 'latest'}…`)
      await wpCli(wp, ['core', 'download', '--locale=en_US', ...version])

      task.log(`Starting MySQL ${site.mysql}…`)
      const db = await this.startDb(site, task)
      await db.createDatabase(site.db.name)
      await wpCli(wp, [
        'config',
        'create',
        `--dbname=${site.db.name}`,
        `--dbuser=${site.db.user}`,
        `--dbpass=${site.db.password}`,
        `--dbhost=${db.host}`,
        '--skip-check',
      ])
      await wpCli(wp, ['config', 'set', 'WP_ENVIRONMENT_TYPE', 'local'])

      task.log('Installing WordPress…')
      await wpCli(wp, [
        'core',
        'install',
        `--url=${this.siteUrl(site)}`,
        `--title=${site.name}`,
        `--admin_user=${site.admin.user}`,
        `--admin_password=${site.admin.password}`,
        `--admin_email=${site.admin.email}`,
        '--skip-email',
      ])
      await wpCli(wp, ['rewrite', 'structure', '/%postname%/'])
      site.wpVersion = (await wpCli({ ...wp, onLine: undefined }, ['core', 'version'])).stdout.trim()
      task.log(`WordPress ${site.wpVersion} installed at ${site.path}`)
      await extras.afterInstall?.(site, task)
    })
  }

  importSite(input: ImportSiteInput): string {
    const { name, slug } = this.reserveIdentity(input.name)
    for (const [label, f] of [
      ['Site archive', input.zipPath],
      ['Database dump', input.sqlPath],
    ] as const) {
      if (f && !existsSync(f)) throw new Error(`${label} not found: ${f}`)
    }
    if (!input.zipPath) throw new Error('Choose a .zip or .wpress backup of the site')
    const site = this.newSiteRecord(name, slug, input, 'imported')
    site.admin = { user: '', password: null, email: '' }
    return this.provision(site, `Importing ${name}`, async (task) => {
      task.log(`Starting MySQL ${site.mysql}…`)
      const db = await this.startDb(site, task)
      await db.createDatabase(site.db.name)
      const newUrl = this.siteUrl(site)
      if (isWpress(input.zipPath)) {
        await importWpress({ site, wpressPath: input.zipPath, newUrl, mysql: db, task })
      } else {
        await importSiteFiles({ site, zipPath: input.zipPath, sqlPath: input.sqlPath, newUrl, mysql: db, task })
      }
    })
  }

  // ---- changing a site --------------------------------------------------------------------------------

  /** Change PHP, MySQL, web server, HTTPS or Xdebug, restarting the site if it was running. */
  changeSite(id: string, changes: SiteChanges): Promise<void> {
    return this.exclusive(id, () =>
      this.tasks.run(id, 'Updating the environment', async (task) => {
        const site = this.get(id)
        const next = {
          php: changes.php ?? site.php,
          mysql: changes.mysql ?? site.mysql,
          webServer: changes.webServer ?? site.webServer,
          https: changes.https ?? site.https,
          xdebug: changes.xdebug ?? site.xdebug,
        }
        this.validateEnv(next)
        const wasRunning = this.status(id) === 'running'
        const restart =
          next.php !== site.php ||
          next.mysql !== site.mysql ||
          next.webServer !== site.webServer ||
          next.xdebug !== site.xdebug
        await this.ensureRuntimes({ id, php: next.php, mysql: next.mysql }, task)
        if (restart && wasRunning) {
          task.log('Stopping the site…')
          await this.stopUnlocked(id)
        }
        try {
          this.setStatus(id, 'busy')
          if (next.mysql !== site.mysql) await this.switchMysql(site, next.mysql, task)
          if (next.https !== site.https) {
            await this.withDb(site, (db) => rewriteSiteUrl(site, db, this.siteUrl(site, next.https), task), task)
          }
          for (const [k, v] of Object.entries(next)) {
            if ((site as unknown as Record<string, unknown>)[k] !== v) task.log(`${k}: ${v}`)
          }
          Object.assign(site, next)
          this.persist()
          if (wasRunning && !restart && changes.https !== undefined) await this.refreshRoute(site)
        } finally {
          this.setStatus(id, wasRunning && !restart ? 'running' : 'stopped')
        }
        if (wasRunning && restart) {
          task.log('Starting the site…')
          await this.startUnlocked(id, task)
        }
      }),
    )
  }

  /** Move the site's data to another MySQL version: dump, fresh server, import, swap folders. */
  private async switchMysql(site: Site, to: string, task: Task): Promise<void> {
    const mp = mysqlPaths(site.id)
    const dump = path.join(mp.root, 'switch.sql.gz')
    task.log(`Exporting the database from MySQL ${site.mysql}…`)
    await this.withDb(site, (db) => db.dump(site.db.name, dump), task)

    const newDir = `${mp.data}-new`
    rmSync(newDir, { recursive: true, force: true })
    rmSync(`${newDir}.version`, { force: true })
    const server = new MysqlServer({
      siteId: site.id,
      version: to,
      port: site.ports.db,
      logFile: path.join(sitePaths(site.path).logs, 'mysql-error.log'),
      runDir: this.runDir,
      dataDir: newDir,
    })
    task.log(`Setting up MySQL ${to}…`)
    try {
      await server.start()
      await server.createDatabase(site.db.name)
      await importDump(site, server, dump, task)
    } catch (err) {
      await server.stop()
      rmSync(newDir, { recursive: true, force: true })
      rmSync(`${newDir}.version`, { force: true })
      throw err
    } finally {
      await server.stop()
      rmSync(dump, { force: true })
    }
    const oldDir = `${mp.data}-old`
    rmSync(oldDir, { recursive: true, force: true })
    renameSync(mp.data, oldDir)
    renameSync(newDir, mp.data)
    renameSync(`${newDir}.version`, `${mp.data}.version`)
    rmSync(oldDir, { recursive: true, force: true })
    rmSync(path.join(mp.root, 'client-alt.cnf'), { force: true })
    site.mysql = to
    this.persist()
    task.log(`Database moved to MySQL ${to}`)
  }

  async updatePhpLimits(id: string, limits: PhpLimits): Promise<void> {
    const site = this.get(id)
    site.phpLimits = validateLimits(limits)
    this.persist()
    this.writeSiteConfig(site)
    if (this.status(id) === 'running') {
      await this.exclusive(id, async () => {
        await this.stopUnlocked(id)
        await this.startUnlocked(id)
      })
    }
  }

  async deleteSite(id: string, trash: (p: string) => Promise<void>): Promise<void> {
    await this.exclusive(id, async () => {
      const site = this.get(id)
      await this.stopUnlocked(id).catch(() => {})
      for (const p of [site.path, mysqlPaths(id).root, dataPath('backups', id)]) {
        if (existsSync(p)) await trash(p)
      }
      rmSync(dataPath('shells', id), { recursive: true, force: true })
      this.sites = this.sites.filter((s) => s.id !== id)
      this.ai.dropSite(id)
      delete this.runtime[id]
      this.extensions.delete(id)
      delete this.updates[id]
      this.tasks.forSite(id)
      this.persist()
    })
  }

  // ---- folders ---------------------------------------------------------------------------------------
  // Folders only arrange the sidebar (like groups in Local): nothing on disk moves.

  private saveFolders() {
    saveFolders(this.folders)
    this.changed()
  }

  getFolder(id: string): Folder {
    const folder = this.folders.find((f) => f.id === id)
    if (!folder) throw new Error('That folder no longer exists')
    return folder
  }

  private folderName(name: string, except?: string): string {
    const clean = String(name ?? '')
      .trim()
      .replace(/\s+/g, ' ')
    if (!clean) throw new Error('Give the folder a name')
    if (clean.length > 60) throw new Error('Folder names can be up to 60 characters')
    const clash = this.folders.find((f) => f.id !== except && f.name.toLowerCase() === clean.toLowerCase())
    if (clash) throw new Error(`There's already a folder called ${clash.name}`)
    return clean
  }

  createFolder(name: string): Folder {
    const folder: Folder = { id: `f-${randomBytes(4).toString('hex')}`, name: this.folderName(name), collapsed: false }
    this.folders.push(folder)
    this.saveFolders()
    return folder
  }

  /** The folder with this name (any case), created if there isn't one. */
  findOrCreateFolder(name: string): Folder {
    const clean = name.trim().replace(/\s+/g, ' ')
    return this.folders.find((f) => f.name.toLowerCase() === clean.toLowerCase()) ?? this.createFolder(clean)
  }

  renameFolder(id: string, name: string): void {
    const folder = this.getFolder(id)
    folder.name = this.folderName(name, id)
    this.saveFolders()
  }

  deleteFolder(id: string): void {
    this.getFolder(id)
    this.folders = this.folders.filter((f) => f.id !== id)
    for (const s of this.sites) if (s.folder === id) delete s.folder
    this.persist()
    this.saveFolders()
  }

  setFolderCollapsed(id: string, collapsed: boolean): void {
    this.getFolder(id).collapsed = !!collapsed
    this.saveFolders()
  }

  moveFolder(id: string, index: number): void {
    const folder = this.getFolder(id)
    const rest = this.folders.filter((f) => f.id !== id)
    const at = Math.max(0, Math.min(rest.length, Math.trunc(Number(index)) || 0))
    rest.splice(at, 0, folder)
    this.folders = rest
    this.saveFolders()
  }

  moveSiteToFolder(siteId: string, folderId: string | null): void {
    const site = this.get(siteId)
    if (folderId) site.folder = this.getFolder(folderId).id
    else delete site.folder
    this.persist()
  }

  // ---- conveniences -----------------------------------------------------------------------------------

  /** One-time login URL for wp-admin; see wp-assets.ts for the mu-plugin that consumes it. */
  async loginUrl(id: string): Promise<string> {
    const site = this.get(id)
    if (this.status(id) !== 'running') await this.startSite(id)
    const token = randomBytes(24).toString('hex')
    writeFileSync(
      sitePaths(site.path).loginToken,
      JSON.stringify({ token, user: site.admin.user, expires: Math.floor(Date.now() / 1000) + 60 }),
      { mode: 0o600 },
    )
    return `${this.siteUrl(site)}/?wpdock_login=${token}`
  }

  logFile(site: Site, kind: LogKind): string {
    const logs = sitePaths(site.path).logs
    switch (kind) {
      case 'php':
        return path.join(logs, 'php-error.log')
      case 'debug':
        return path.join(sitePaths(site.path).public, 'wp-content', 'debug.log')
      case 'fpm':
        return path.join(logs, 'php-fpm.log')
      case 'mysql':
        return path.join(logs, 'mysql-error.log')
      case 'web':
        if (site.webServer === 'nginx') return path.join(logs, 'nginx-error.log')
        if (site.webServer === 'apache') return path.join(logs, 'apache-error.log')
        return dataPath('logs', 'caddy.log')
    }
  }

  /** The last ~256 KB of a log. */
  readLog(id: string, kind: LogKind): { path: string; text: string; exists: boolean } {
    const file = this.logFile(this.get(id), kind)
    if (!existsSync(file)) return { path: file, text: '', exists: false }
    const size = statSync(file).size
    const max = 256 * 1024
    const buf = readFileSync(file)
    const text = buf.subarray(Math.max(0, size - max)).toString('utf8')
    return { path: file, text: size > max ? text.slice(text.indexOf('\n') + 1) : text, exists: true }
  }

  async wpDebugEnabled(id: string): Promise<boolean> {
    const site = this.get(id)
    const res = await wpCli(
      { sitePath: site.path, php: site.php },
      ['config', 'get', 'WP_DEBUG', '--type=constant'],
      false,
    )
    return res.code === 0 && ['1', 'true'].includes(res.stdout.trim().toLowerCase())
  }

  /** WP_DEBUG on = errors logged to wp-content/debug.log, never displayed. */
  async setWpDebug(id: string, on: boolean): Promise<void> {
    const site = this.get(id)
    const wp = { sitePath: site.path, php: site.php }
    const set = (k: string, v: string) => wpCli(wp, ['config', 'set', k, v, '--raw', '--type=constant'])
    await set('WP_DEBUG', on ? 'true' : 'false')
    if (on) {
      await set('WP_DEBUG_LOG', 'true')
      await set('WP_DEBUG_DISPLAY', 'false')
    }
  }

  /** Adminer runs as a tiny PHP app on its own FPM pool at http://adminer.localhost. */
  async adminerUrl(id: string): Promise<string> {
    const site = this.get(id)
    if (!existsSync(bin.adminer())) throw new Error('Adminer is not installed. Run "npm run fetch-binaries".')
    if (this.status(id) !== 'running') await this.startSite(id)
    if (!this.toolsFpm?.proc.running) {
      const toolsPath = dataPath('tools')
      const p = sitePaths(toolsPath)
      mkdirSync(p.public, { recursive: true })
      // Its own port just below the sites' range, or the first free one if another app has that.
      const allSitePorts = new Set(this.sites.flatMap((s) => Object.values(s.ports)))
      const port = await findFreePort(this.settings.ports.siteBase - 1, allSitePorts)
      const php = anyPhp()
      writePhpIni(toolsPath, {
        php,
        limits: { ...DEFAULT_PHP_LIMITS },
        sendmailPath: this.mailpit.sendmailPath(),
        xdebug: false,
      })
      writeFpmConf(toolsPath, port)
      writeFileSync(path.join(p.public, 'index.php'), adminerIndexPhp(bin.adminer(), MYSQL_USER, MYSQL_PASSWORD))
      const fpm = new PhpFpm('adminer', toolsPath, php, this.runDir)
      fpm.start()
      await waitForPort(port, 10000, () => fpm.proc.running)
      this.toolsFpm = fpm
      this.adminerPort = port
      await this.caddy.addSite({ id: 'adminer', domain: 'adminer.localhost', root: p.public, fpmPort: port })
    }
    return `${this.origin('adminer.localhost')}/?wpdock_port=${site.ports.db}&db=${encodeURIComponent(site.db.name)}`
  }

  /** Shell environment bits for site-shell.ts. */
  shellInfo(id: string) {
    const site = this.get(id)
    return { site, mysqlBinDir: clientBinDir(site.mysql), clientCnf: mysqlPaths(id).clientCnf }
  }
}
