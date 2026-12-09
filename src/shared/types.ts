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
  source?: 'created' | 'imported' | 'local' | 'clone' | 'blueprint'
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
  /** The starter blueprints first, then the user's own, newest first. */
  blueprints: Blueprint[]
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
  /** Id of the blueprint to set the site up from. */
  blueprint?: string
}

/**
 * What a blueprint sets up on a new site. Every field is optional; anything left out gets WP Dock's
 * usual default. Plugins and themes are WordPress.org slugs.
 */
export interface BlueprintSettings {
  webServer?: WebServer
  php?: string
  mysql?: string
  /** "latest" or a release such as "6.8". */
  wordpress?: string
  https?: boolean
  xdebug?: boolean
  /** WP_DEBUG on, logging to wp-content/debug.log. */
  wpDebug?: boolean
  phpLimits?: Partial<PhpLimits>
  /** Installed and activated, in this order. */
  plugins?: string[]
  /** Installed and activated. */
  theme?: string
  /** Permalink structure such as "/%postname%/"; "" for plain links. */
  permalinks?: string
  /** A timezone such as "Europe/London" or "UTC". */
  timezone?: string
  /** Delete the sample post, page and comment, and the Hello Dolly and Akismet plugins. */
  cleanStart?: boolean
  /** Ask search engines not to index the site. */
  discourageSearch?: boolean
  /** Sidebar folder new sites go in (made if it doesn't exist). */
  folder?: string
}

/**
 * A recipe for new sites. A "settings" blueprint describes the setup (and can be shared as a JSON
 * file); a "snapshot" also holds a saved copy of a site's files and database, and new sites start as
 * that copy.
 */
export interface Blueprint {
  id: string
  name: string
  description: string
  kind: 'settings' | 'snapshot'
  /** One of WP Dock's starters: it can be duplicated, not changed or deleted. */
  builtIn?: boolean
  createdAt: string
  settings: BlueprintSettings
  snapshot?: {
    /** Name of the site it was saved from. */
    from: string
    wordpress: string
    size: number
    admin: Site['admin']
  }
}

export interface BlueprintDraft {
  /** Set when changing an existing blueprint. */
  id?: string
  name: string
  description: string
  settings: BlueprintSettings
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

export interface LocalBatch {
  /** WP Dock ids of the sites being migrated, in order. */
  started: string[]
  /** Sites that couldn't be queued, with the reason. */
  skipped: { name: string; reason: string }[]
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
  /** Queue several Local sites; they're copied one at a time. */
  migrateManyFromLocal(localIds: string[]): Promise<LocalBatch>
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
  /** Asks first (with an optional backup); resolves with the new version, or null if cancelled. */
  updateWordPress(id: string, version?: string): Promise<string | null>
  /** Create a settings blueprint, or change one (`draft.id`). */
  saveBlueprint(draft: BlueprintDraft): Promise<Blueprint>
  /** Save a site's setup (`settings`) or a full copy of it (`snapshot`) as a blueprint. */
  blueprintFromSite(
    siteId: string,
    opts: { name: string; description?: string; kind: Blueprint['kind'] },
  ): Promise<Blueprint>
  /** Asks first; resolves false if cancelled. */
  deleteBlueprint(id: string): Promise<boolean>
  /** Save a settings blueprint as a .json file; resolves with its path, or null if cancelled. */
  exportBlueprint(id: string): Promise<string | null>
  /** Pick a blueprint .json file and add it; resolves null if cancelled. */
  importBlueprint(): Promise<Blueprint | null>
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
