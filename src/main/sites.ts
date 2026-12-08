import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type {
  AppState,
  CreateSiteInput,
  ImportSiteInput,
  PhpLimits,
  ServiceName,
  ServiceState,
  Settings,
  Site,
  SiteRuntime,
  TaskState,
} from '../shared/types'
import { bin, dataPath, installedPhpVersions, missingBinaries, sitePaths, vendorDir } from './paths'
import { CaddyService } from './services/caddy'
import { MailpitService } from './services/mailpit'
import { MysqlService } from './services/mysql'
import { DEFAULT_PHP_LIMITS, PhpFpm, validateLimits, wpCli, writeFpmConf, writePhpIni } from './services/php'
import { loadSettings, loadSites, saveSites } from './store'
import { findFreePort, isPortFree, reapOrphans, waitForPort } from './util/proc'
import { installMuPlugin } from './wp-assets'
import { importSiteFiles } from './importer'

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

export class Task {
  constructor(
    private readonly state: TaskState,
    private readonly changed: () => void,
  ) {}
  get id() {
    return this.state.id
  }
  log = (line: string) => {
    this.state.lines.push(line)
    if (this.state.lines.length > 400) this.state.lines.splice(0, this.state.lines.length - 400)
    this.changed()
  }
  progress(fraction: number | undefined) {
    this.state.progress = fraction
    this.changed()
  }
  done() {
    this.state.status = 'done'
    this.state.progress = undefined
    this.changed()
  }
  fail(err: unknown) {
    this.state.status = 'error'
    this.state.error = err instanceof Error ? err.message : String(err)
    this.state.progress = undefined
    this.changed()
  }
}

export class SiteManager {
  settings: Settings
  sites: Site[]
  private runtime: Record<string, SiteRuntime> = {}
  private services: Record<ServiceName, ServiceState> = {
    mysql: { status: 'stopped' },
    caddy: { status: 'stopped' },
    mailpit: { status: 'stopped' },
  }
  private tasks: TaskState[] = []
  private fpm = new Map<string, PhpFpm>()
  private toolsFpm: PhpFpm | null = null
  private listeners = new Set<() => void>()
  private notifyTimer: NodeJS.Timeout | null = null
  private ready: Promise<void> | null = null
  private shuttingDown = false

  readonly mysql: MysqlService
  readonly caddy: CaddyService
  readonly mailpit: MailpitService
  private readonly runDir = dataPath('run')

  constructor() {
    this.settings = loadSettings()
    this.sites = loadSites()
    for (const s of this.sites) this.runtime[s.id] = { status: 'stopped' }
    const { ports } = this.settings
    this.mysql = new MysqlService(ports.mysql, this.runDir)
    this.caddy = new CaddyService({ http: ports.http, https: ports.https, admin: ports.caddyAdmin }, this.runDir)
    this.mailpit = new MailpitService(ports.mailpitSmtp, ports.mailpitUi, this.runDir)

    const watch = (name: ServiceName, svc: { onExit(fn: (c: number | null) => void): void }) =>
      svc.onExit((code) => {
        if (this.shuttingDown) return
        this.setService(name, { status: 'error', error: `exited unexpectedly (code ${code}); see logs/${name}.log` })
      })
    watch('mysql', this.mysql)
    watch('caddy', this.caddy)
    watch('mailpit', this.mailpit)
  }

  // ---- state -------------------------------------------------------------------------------

  onChange(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private changed = () => {
    if (this.notifyTimer) return
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null
      for (const fn of this.listeners) fn()
    }, 50)
  }

  snapshot(): AppState {
    return {
      sites: this.sites,
      runtime: this.runtime,
      services: this.services,
      tasks: this.tasks,
      settings: this.settings,
      phpVersions: installedPhpVersions(),
      missingBinaries: missingBinaries(),
      vendorDir: vendorDir(),
    }
  }

  private setService(name: ServiceName, state: ServiceState) {
    this.services[name] = state
    this.changed()
  }

  private setStatus(id: string, status: SiteRuntime['status'], error?: string) {
    this.runtime[id] = { status, error }
    this.changed()
  }

  private persist() {
    saveSites(this.sites)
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

  siteUrl(site: Site): string {
    return `http://${site.domain}:${this.settings.ports.http}`
  }

  private newTask(siteId: string, title: string): Task {
    const state: TaskState = {
      id: randomBytes(6).toString('hex'),
      siteId,
      title,
      status: 'running',
      lines: [],
      startedAt: Date.now(),
    }
    this.tasks = [...this.tasks.filter((t) => t.siteId !== siteId || t.status === 'running'), state]
    this.changed()
    return new Task(state, this.changed)
  }

  dismissTask(id: string) {
    this.tasks = this.tasks.filter((t) => t.id !== id)
    this.changed()
  }

  // ---- shared services ------------------------------------------------------------------------

  /** Start MySQL, Caddy and Mailpit once; every site operation awaits this. */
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
    const missing = missingBinaries()
    if (missing.length) throw new Error(`Missing binaries: ${missing.join(', ')}. Run "npm run fetch-binaries".`)
    await reapOrphans(this.runDir, [vendorDir(), dataPath(), this.settings.sitesRoot])
    const startOne = async (name: ServiceName, svc: { start(): Promise<void> }, version?: string) => {
      if ((svc as { running?: boolean }).running) return
      this.setService(name, { status: 'starting' })
      try {
        await svc.start()
        this.setService(name, { status: 'running', version })
      } catch (err) {
        this.setService(name, { status: 'error', error: (err as Error).message })
        throw err
      }
    }
    const manifest = this.vendorManifest()
    const results = await Promise.allSettled([
      startOne('mysql', this.mysql, manifest.mysql),
      startOne('caddy', this.caddy, manifest.caddy),
      startOne('mailpit', this.mailpit, manifest.mailpit),
    ])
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
    await Promise.allSettled([...this.fpm.values()].map((f) => f.stop()))
    await this.toolsFpm?.stop()
    await Promise.allSettled([this.caddy.stop(), this.mailpit.stop(), this.mysql.stop()])
  }

  // ---- create / import ------------------------------------------------------------------------

  private reserveIdentity(name: string) {
    const trimmed = name.trim()
    if (!trimmed) throw new Error('Give the site a name')
    let base = slugify(trimmed)
    if (RESERVED_SLUGS.has(base)) base = `${base}-site`
    let slug = base
    for (
      let n = 2;
      this.sites.some((s) => s.id === slug) || existsSync(path.join(this.settings.sitesRoot, slug));
      n++
    ) {
      slug = `${base}-${n}`
    }
    return { name: trimmed, slug }
  }

  private async allocateFpmPort(exclude?: string): Promise<number> {
    const taken = new Set(this.sites.filter((s) => s.id !== exclude).map((s) => s.fpmPort))
    taken.add(this.settings.ports.fpmBase - 1) // tools pool
    return findFreePort(this.settings.ports.fpmBase, taken)
  }

  private newSiteRecord(name: string, slug: string, phpVersion: string, fpmPort: number): Site {
    if (!installedPhpVersions().includes(phpVersion)) throw new Error(`PHP ${phpVersion} is not installed`)
    return {
      id: slug,
      name,
      domain: `${slug}.localhost`,
      path: path.join(this.settings.sitesRoot, slug),
      phpVersion,
      wpVersion: '',
      db: { name: `wp_${slug.replace(/-/g, '_')}`.slice(0, 64), user: this.mysql.user, password: this.mysql.password },
      admin: { user: 'admin', password: randomPassword(16), email: `admin@${slug}.localhost` },
      phpLimits: { ...DEFAULT_PHP_LIMITS },
      fpmPort,
      createdAt: new Date().toISOString(),
    }
  }

  private writeSiteConfig(site: Site) {
    writePhpIni(site.path, site.phpLimits, this.mailpit.sendmailPath())
    writeFpmConf(site.path, site.fpmPort)
  }

  /** Shared by create and import: undo everything a failed provisioning created. */
  private async rollback(site: Site, createdDb: boolean) {
    this.sites = this.sites.filter((s) => s.id !== site.id)
    delete this.runtime[site.id]
    this.persist()
    if (createdDb) await this.mysql.dropDatabase(site.db.name).catch(() => {})
    rmSync(site.path, { recursive: true, force: true })
  }

  createSite(input: CreateSiteInput): string {
    const { name, slug } = this.reserveIdentity(input.name)
    const task = this.newTask(slug, `Creating ${name}`)
    // Reserve the id synchronously so a double-click can't create two sites with the same slug.
    const site = this.newSiteRecord(name, slug, input.phpVersion, 0)
    this.sites.push(site)
    this.setStatus(site.id, 'provisioning')

    void (async () => {
      let createdDb = false
      try {
        site.fpmPort = await this.allocateFpmPort(site.id)
        const p = sitePaths(site.path)
        mkdirSync(p.public, { recursive: true })
        this.writeSiteConfig(site)
        task.log('Starting MySQL, Caddy and Mailpit…')
        await this.boot()

        const wp = { sitePath: site.path, phpVersion: site.phpVersion, onLine: task.log }
        const version = input.wpVersion && input.wpVersion !== 'latest' ? [`--version=${input.wpVersion}`] : []
        task.log(`Downloading WordPress ${input.wpVersion || 'latest'}…`)
        await wpCli(wp, ['core', 'download', '--locale=en_US', ...version])

        task.log(`Creating database ${site.db.name}`)
        if (await this.mysql.databaseExists(site.db.name)) throw new Error(`Database ${site.db.name} already exists`)
        await this.mysql.createDatabase(site.db.name)
        createdDb = true

        await wpCli(wp, [
          'config',
          'create',
          `--dbname=${site.db.name}`,
          `--dbuser=${site.db.user}`,
          `--dbpass=${site.db.password}`,
          `--dbhost=${this.mysql.host}`,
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
        installMuPlugin(site.path)
        this.persist()
        this.setStatus(site.id, 'stopped')
        task.log(`WordPress ${site.wpVersion} installed at ${site.path}`)
        await this.startSite(site.id)
        task.log(`Running at ${this.siteUrl(site)}`)
        task.done()
      } catch (err) {
        task.fail(err)
        await this.rollback(site, createdDb)
      }
    })()
    return site.id
  }

  importSite(input: ImportSiteInput): string {
    const { name, slug } = this.reserveIdentity(input.name)
    for (const [label, f] of [
      ['Site archive', input.zipPath],
      ['Database dump', input.sqlPath],
    ]) {
      if (!f || !existsSync(f)) throw new Error(`${label} not found: ${f}`)
    }
    const task = this.newTask(slug, `Importing ${name}`)
    const site = this.newSiteRecord(name, slug, input.phpVersion, 0)
    site.imported = true
    site.admin = { user: '', password: null, email: '' }
    this.sites.push(site)
    this.setStatus(site.id, 'provisioning')

    void (async () => {
      let createdDb = false
      try {
        site.fpmPort = await this.allocateFpmPort(site.id)
        mkdirSync(site.path, { recursive: true })
        this.writeSiteConfig(site)
        task.log('Starting MySQL, Caddy and Mailpit…')
        await this.boot()
        if (await this.mysql.databaseExists(site.db.name)) throw new Error(`Database ${site.db.name} already exists`)
        await this.mysql.createDatabase(site.db.name)
        createdDb = true
        await importSiteFiles({
          site,
          zipPath: input.zipPath,
          sqlPath: input.sqlPath,
          newUrl: this.siteUrl(site),
          mysql: this.mysql,
          task,
        })
        installMuPlugin(site.path)
        this.persist()
        this.setStatus(site.id, 'stopped')
        await this.startSite(site.id)
        task.log(`Running at ${this.siteUrl(site)}`)
        task.done()
      } catch (err) {
        task.fail(err)
        await this.rollback(site, createdDb)
      }
    })()
    return site.id
  }

  // ---- start / stop ---------------------------------------------------------------------------

  async startSite(id: string): Promise<void> {
    const site = this.get(id)
    const status = this.status(id)
    if (status === 'running' || status === 'starting') return
    this.setStatus(id, 'starting')
    try {
      await this.boot()
      if (!existsSync(sitePaths(site.path).public)) throw new Error(`Site folder is missing: ${site.path}`)
      if (!(await isPortFree(site.fpmPort))) {
        site.fpmPort = await this.allocateFpmPort(site.id)
        this.persist()
      }
      this.writeSiteConfig(site)
      installMuPlugin(site.path)

      const fpm = new PhpFpm(site.id, site.path, site.phpVersion, this.runDir)
      fpm.proc.onExit((code) => {
        if (this.fpm.get(id) !== fpm) return
        this.fpm.delete(id)
        if (this.shuttingDown || this.status(id) === 'stopping') return
        void this.caddy.removeSite(id).catch(() => {})
        this.setStatus(id, 'error', `PHP-FPM exited (code ${code}); see ${path.join(site.path, 'logs')}`)
      })
      this.fpm.set(id, fpm)
      fpm.start()
      await waitForPort(site.fpmPort, 10000, () => fpm.proc.running)
      await this.caddy.addSite({ id, domain: site.domain, root: sitePaths(site.path).public, fpmPort: site.fpmPort })
      this.setStatus(id, 'running')
    } catch (err) {
      await this.fpm.get(id)?.stop()
      this.fpm.delete(id)
      this.setStatus(id, 'error', (err as Error).message)
      throw err
    }
  }

  async stopSite(id: string): Promise<void> {
    const status = this.status(id)
    if (status === 'provisioning') throw new Error('Wait for the site to finish setting up')
    this.setStatus(id, 'stopping')
    try {
      if (this.caddy.running) await this.caddy.removeSite(id)
      await this.fpm.get(id)?.stop()
      this.fpm.delete(id)
    } finally {
      this.setStatus(id, 'stopped')
    }
  }

  async updatePhpLimits(id: string, limits: PhpLimits): Promise<void> {
    const site = this.get(id)
    site.phpLimits = validateLimits(limits)
    this.persist()
    writePhpIni(site.path, site.phpLimits, this.mailpit.sendmailPath())
    if (this.status(id) === 'running') {
      await this.stopSite(id)
      await this.startSite(id)
    }
  }

  async deleteSite(id: string, trash: (p: string) => Promise<void>): Promise<void> {
    const site = this.get(id)
    await this.stopSite(id).catch(() => {})
    await this.boot()
    await this.mysql.dropDatabase(site.db.name)
    if (existsSync(site.path)) await trash(site.path)
    rmSync(dataPath('shells', id), { recursive: true, force: true })
    this.sites = this.sites.filter((s) => s.id !== id)
    delete this.runtime[id]
    this.tasks = this.tasks.filter((t) => t.siteId !== id)
    this.persist()
  }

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

  // ---- Adminer ---------------------------------------------------------------------------------

  /** Adminer runs as a tiny PHP app on its own FPM pool at http://adminer.localhost:<port>. */
  async adminerUrl(id: string): Promise<string> {
    const site = this.get(id)
    await this.boot()
    if (!existsSync(bin.adminer())) throw new Error('Adminer is not installed. Run "npm run fetch-binaries".')
    if (!this.toolsFpm?.proc.running) {
      const toolsPath = dataPath('tools')
      const p = sitePaths(toolsPath)
      mkdirSync(p.public, { recursive: true })
      const port = this.settings.ports.fpmBase - 1
      writePhpIni(toolsPath, { ...DEFAULT_PHP_LIMITS }, this.mailpit.sendmailPath())
      writeFpmConf(toolsPath, port)
      writeFileSync(
        path.join(p.public, 'index.php'),
        `<?php
// WP Dock wrapper around Adminer: signs in to the local MySQL server automatically.
namespace {
  function adminer_object() {
    class WPDockAdminer extends \\Adminer\\Adminer {
      function name() { return 'WP Dock'; }
      function login($login, $password) { return true; }
      function verifyLoginToken() { return false; }
    }
    return new WPDockAdminer();
  }
  if ( ! isset( $_GET['username'] ) && empty( $_POST ) ) {
    $_POST['auth'] = array(
      'driver' => 'server', 'server' => ${JSON.stringify(this.mysql.host)},
      'username' => 'root', 'password' => 'root',
      'db' => isset( $_GET['db'] ) ? (string) $_GET['db'] : '', 'permanent' => 1,
    );
  }
  include ${JSON.stringify(bin.adminer())};
}
`,
      )
      const fpm = new PhpFpm('adminer', toolsPath, installedPhpVersions()[0], this.runDir)
      fpm.start()
      await waitForPort(port, 10000, () => fpm.proc.running)
      this.toolsFpm = fpm
      await this.caddy.addSite({ id: 'adminer', domain: 'adminer.localhost', root: p.public, fpmPort: port })
    }
    return `http://adminer.localhost:${this.settings.ports.http}/?db=${encodeURIComponent(site.db.name)}`
  }
}
