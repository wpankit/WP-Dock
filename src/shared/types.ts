// Types shared by the main process, the preload bridge and the React renderer.

export type WebServer = 'nginx' | 'apache' | 'caddy'

export interface PhpLimits {
  memoryLimit: string
  uploadMaxFilesize: string
  postMaxSize: string
  maxExecutionTime: number
}

/** Each site runs its own PHP-FPM pool, MySQL server and (for nginx/Apache) web server, like Local. */
export interface Site {
  id: string
  name: string
  /** Host name the router serves the site on, e.g. `acme.localhost`. */
  domain: string
  /** Site folder: `public/` is the WordPress root, plus `conf/`, `logs/` and `backups/`. */
  path: string
  php: string
  mysql: string
  webServer: WebServer
  https: boolean
  xdebug: boolean
  wpVersion: string
  db: { name: string; user: string; password: string }
  admin: { user: string; password: string | null; email: string }
  phpLimits: PhpLimits
  ports: { fpm: number; db: number; web: number }
  multisite?: boolean
  createdAt: string
  source?: 'created' | 'imported' | 'local' | 'clone'
  /** Local's site id, for sites migrated from Local. */
  localId?: string
  /** Id of the sidebar folder the site is filed in; none means it's listed on its own. */
  folder?: string
}

/** A sidebar folder for arranging sites. It's only a label: nothing on disk moves. */
export interface Folder {
  id: string
  name: string
  collapsed: boolean
}

export type SiteStatus = 'provisioning' | 'stopped' | 'starting' | 'running' | 'stopping' | 'busy' | 'error'
export type ServiceStatus = 'stopped' | 'starting' | 'running' | 'error'
export type ServiceName = 'caddy' | 'mailpit'

export interface SiteRuntime {
  status: SiteStatus
  error?: string
}

export interface ServiceState {
  status: ServiceStatus
  error?: string
  version?: string
}

export interface Ports {
  http: number
  https: number
  caddyAdmin: number
  mailpitSmtp: number
  mailpitUi: number
  /** Per-site ports (PHP-FPM, MySQL, nginx/Apache) are allocated upwards from here. */
  siteBase: number
}

export type WebPortsMode = 'standard' | 'alternate' | 'custom'

export interface Settings {
  sitesRoot: string
  ports: Ports
  /** Let AI tools (Claude Desktop, Claude Code, other MCP clients) manage sites through WP Dock. */
  aiAccess: boolean
}

export interface McpInfo {
  /** The user's setting. */
  enabled: boolean
  /** The connection AI tools use is open. */
  running: boolean
  claudeDesktop: 'not-installed' | 'not-added' | 'added' | 'outdated' | 'unreadable'
  /** Terminal command that adds WP Dock to Claude Code. */
  claudeCodeCommand: string
  logFile: string
}

export interface TaskState {
  id: string
  siteId: string
  title: string
  status: 'running' | 'done' | 'error'
  lines: string[]
  progress?: number
  error?: string
  startedAt: number
}

export interface VersionOption {
  version: string
  /** Full patch version that will be installed, e.g. 8.3.32 */
  full: string
  installed: boolean
}

export interface Environment {
  php: VersionOption[]
  mysql: VersionOption[]
  webServers: { id: WebServer; label: string; available: boolean }[]
  defaults: { php: string; mysql: string; webServer: WebServer }
  xdebug: string[]
}

export interface AppState {
  sites: Site[]
  /** In sidebar order. */
  folders: Folder[]
  runtime: Record<string, SiteRuntime>
  services: Record<ServiceName, ServiceState>
  tasks: TaskState[]
  settings: Settings
  env: Environment
  httpsTrusted: boolean
  missingBinaries: string[]
  packaged: boolean
}

export interface CreateSiteInput {
  name: string
  php: string
  mysql: string
  webServer: WebServer
  wpVersion: string
}

export interface ImportSiteInput {
  name: string
  php: string
  mysql: string
  webServer: WebServer
  zipPath: string
  /** Optional when the zip already contains a .sql dump (WP Dock and Local exports do). */
  sqlPath?: string
}

export interface LocalSite {
  id: string
  name: string
  domain: string
  path: string
  php: string
  mysql: string
  webServer: string
  running: boolean
  multisite: boolean
  /** Why the site can't be migrated as-is, if anything. */
  warning?: string
  alreadyMigrated: boolean
  /** Local group the site is in (not the default one); it's migrated into a folder of the same name. */
  group?: string
}

export interface SiteChanges {
  php?: string
  mysql?: string
  webServer?: WebServer
  https?: boolean
  xdebug?: boolean
}

export interface Backup {
  id: string
  createdAt: string
  label: string
  size: number
}

export type LogKind = 'php' | 'debug' | 'fpm' | 'web' | 'mysql'

/** A native context-menu item. Clicking an item with an `id` resolves `showMenu` with that id. */
export interface MenuItemSpec {
  id?: string
  label?: string
  type?: 'separator'
  enabled?: boolean
  checked?: boolean
  submenu?: MenuItemSpec[]
}

export interface WpDockApi {
  getState(): Promise<AppState>
  onState(cb: (state: AppState) => void): () => void
  createSite(input: CreateSiteInput): Promise<string>
  importSite(input: ImportSiteInput): Promise<string>
  localSites(): Promise<LocalSite[]>
  migrateFromLocal(localId: string): Promise<string>
  cloneSite(id: string, name: string): Promise<string>
  startSite(id: string): Promise<void>
  stopSite(id: string): Promise<void>
  deleteSite(id: string): Promise<boolean>
  changeSite(id: string, changes: SiteChanges): Promise<void>
  /** New address <name>.localhost; rewrites the URLs stored in the site's database. */
  changeDomain(id: string, name: string): Promise<Site>
  /** 'standard' = 80/443 (addresses without a port), 'alternate' = 8880/8443 (runs next to Local). */
  setWebPorts(ports: { http: number; https: number }): Promise<void>
  /** Start the router and mail catcher again after an error. */
  retryServices(): Promise<void>
  updatePhpLimits(id: string, limits: PhpLimits): Promise<void>
  exportSite(id: string, dest?: string): Promise<string | null>
  listBackups(id: string): Promise<Backup[]>
  createBackup(id: string, label?: string): Promise<void>
  restoreBackup(id: string, backupId: string): Promise<boolean>
  deleteBackup(id: string, backupId: string): Promise<boolean>
  readLog(id: string, kind: LogKind): Promise<{ path: string; text: string; exists: boolean }>
  setWpDebug(id: string, on: boolean): Promise<void>
  wpDebugEnabled(id: string): Promise<boolean>
  trustHttps(): Promise<boolean>
  openSite(id: string): Promise<void>
  openAdmin(id: string): Promise<void>
  openFolder(id: string): Promise<void>
  openEditor(id: string): Promise<void>
  openShell(id: string): Promise<void>
  openAdminer(id: string): Promise<void>
  openMailpit(): Promise<void>
  revealPath(p: string): Promise<void>
  pickFile(kind: 'zip' | 'sql'): Promise<string | null>
  wpVersions(): Promise<string[]>
  dismissTask(id: string): Promise<void>
  createFolder(name: string): Promise<Folder>
  renameFolder(id: string, name: string): Promise<void>
  /** Sites in the folder stay in WP Dock; they're just no longer in a folder. Asks first if it has sites. */
  deleteFolder(id: string): Promise<boolean>
  setFolderCollapsed(id: string, collapsed: boolean): Promise<void>
  /** Move a folder to position `index` in the sidebar. */
  moveFolder(id: string, index: number): Promise<void>
  /** `null` takes the site out of its folder. */
  moveSiteToFolder(siteId: string, folderId: string | null): Promise<void>
  /** Show a native context menu at the pointer; resolves with the clicked item's id, or null. */
  showMenu(items: MenuItemSpec[]): Promise<string | null>
  mcpInfo(): Promise<McpInfo>
  setAiAccess(on: boolean): Promise<McpInfo>
  /** Adds WP Dock to Claude Desktop's MCP servers; resolves with the config file's path. */
  addToClaudeDesktop(): Promise<string>
}
