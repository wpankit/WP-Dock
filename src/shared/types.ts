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
  source?: 'created' | 'imported' | 'local' | 'clone' | 'blueprint' | 'live'
  /** Local's site id, for sites migrated from Local. */
  localId?: string
  /** Id of the sidebar folder the site is filed in; none means it's listed on its own. */
  folder?: string
  /** Automatic backups; none means off. */
  autoBackup?: AutoBackup
  /** When the site last started, stopped or was seen running (ISO time); automatic backups skip unused sites. */
  lastActiveAt?: string
  /** The live copy of the site, for pulling from it again. */
  live?: LiveConnection
}

/** How to reach a live copy of a site over SSH. Sign-in is by key or ssh-agent, never a password. */
export interface LiveConnection {
  /** user@host, or a Host name from ~/.ssh/config. */
  ssh: string
  /** Leave out for 22 (or whatever ~/.ssh/config says). */
  port?: number
  /** A private key to use instead of ssh's defaults. */
  identityFile?: string
  /** The WordPress folder on the server. */
  path: string
}

/** What WP Dock found on the live server. */
export interface LiveInfo {
  homeUrl: string
  wpVersion: string
  phpVersion: string
  mysqlVersion: string
  /** Size of the WordPress folder and of its uploads, if the server could tell. */
  bytes: number | null
  uploadsBytes: number | null
  prefix: string
  /** How the database and files will be copied. */
  dbVia: 'wp-cli' | 'mysqldump'
  filesVia: 'rsync' | 'tar'
  /** The nearest PHP and MySQL versions WP Dock has. */
  suggested: { php: string; mysql: string }
}

export interface PullNewSiteInput {
  name: string
  php: string
  mysql: string
  webServer: WebServer
  live: LiveConnection
  /** Copy wp-content/uploads too. */
  uploads: boolean
}

export interface PullOptions {
  database: boolean
  files: boolean
  /** With files: copy wp-content/uploads too. */
  uploads: boolean
  /** Save a backup of this site first, so the pull can be undone. */
  backupFirst: boolean
}

export interface AutoBackup {
  schedule: 'off' | 'daily' | 'weekly'
  /** How many automatic backups to keep; older automatic ones are deleted. Manual backups are never pruned. */
  keep: number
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
  /** Show WP Dock's icon and site menu in the macOS menu bar. */
  menuBar: boolean
  /** Closing the window leaves WP Dock (and its running sites) in the menu bar instead of quitting. */
  keepRunningInMenuBar: boolean
  /** Once a day, ask GitHub whether a newer WP Dock is out. */
  updateCheck: boolean
}

/** Whether a newer WP Dock is out, from the daily check or Check for Updates. */
export interface AppUpdateState {
  /** This copy's version. */
  current: string
  /** The newest release on GitHub, when it's newer than this copy. */
  available: { version: string; url: string } | null
  /** When the last check finished (ISO), and why it failed if it did. */
  checkedAt: string | null
  error: string | null
}

export interface McpInfo {
  /** The user's setting. */
  enabled: boolean
  /** The connection AI tools use is open. */
  running: boolean
  claudeDesktop: 'not-installed' | 'not-added' | 'added' | 'outdated' | 'unreadable'
  /** Claude Code (Terminal, and the Claude app's Code tab). */
  claudeCode: {
    state: 'not-installed' | 'not-added' | 'added' | 'outdated' | 'unreadable'
    /** WP Dock found the `claude` command, so it can connect it with a click. */
    cli: boolean
    /** Folders (shown with ~) whose own wp-dock entry doesn't start WP Dock; it wins over the user one there. */
    brokenFolders: string[]
  }
  /** Terminal command that adds WP Dock to Claude Code. */
  claudeCodeCommand: string
  /** The mcpServers JSON for other MCP apps. */
  otherAppsJson: string
  /** Why connecting now would break later (WP Dock running from its disk image or a temporary copy). */
  locationProblem: string | null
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

/** A site's share link: a temporary public https:// address through a Cloudflare quick tunnel. */
export interface ShareState {
  status: 'starting' | 'on' | 'error'
  url?: string
  /** When the link opened (ISO time). */
  since?: string
  error?: string
}

/** One AI conversation's work on a site, kept so it can be undone (see ai-sessions.ts). */
export interface AiSessionInfo {
  /** The MCP connection's id. */
  id: string
  /** The AI app, e.g. "claude-code" or "Claude Desktop". */
  client: string
  startedAt: string
  lastActiveAt: string
  /** The database checkpoint saved before its first change through WP Dock, if it made one. */
  checkpoint?: string
  /** Whether the original files were kept (APFS clones), so file changes can be put back. */
  snapshot: boolean
}

/** Files in the WordPress folder (outside uploads and caches) changed since an AI session started. */
export interface AiChanges {
  added: string[]
  modified: string[]
  deleted: string[]
  total: number
  /** Each list shows at most 500. */
  truncated?: boolean
}

export interface AppState {
  sites: Site[]
  /** In sidebar order. */
  folders: Folder[]
  /** The starter blueprints first, then the user's own, newest first. */
  blueprints: Blueprint[]
  runtime: Record<string, SiteRuntime>
  /** Plugin and theme updates per site, from the last check. */
  updates: Record<string, UpdateCounts>
  services: Record<ServiceName, ServiceState>
  /** Sites with a share link open (or opening, or that just failed). */
  shares: Record<string, ShareState>
  /** AI sessions kept per site, newest first. */
  aiSessions: Record<string, AiSessionInfo[]>
  tasks: TaskState[]
  settings: Settings
  env: Environment
  httpsTrusted: boolean
  missingBinaries: string[]
  packaged: boolean
  appUpdate: AppUpdateState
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

/** A WordPress Playground blueprint.json imported into a blueprint; its steps run after the settings. */
export interface PlaygroundSteps {
  /** The blueprint.json as it was imported, so it can be exported unchanged. */
  json: Record<string, unknown>
  /** What it does here, one line per step. */
  summary: string[]
  /** Steps WP Dock can't run (multisite, HTTP requests…); they're skipped. */
  skipped: string[]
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
  /** Imported from a WordPress Playground blueprint.json: its steps, run after the settings. */
  playground?: PlaygroundSteps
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
  /** A .zip of the site files, or an All-in-One WP Migration backup (.wpress). */
  zipPath: string
  /** Optional when the zip already contains a .sql dump (WP Dock and Local exports do). Not used for .wpress. */
  sqlPath?: string
}

/** What an All-in-One WP Migration backup (.wpress) says about its site, read before importing it. */
export interface WpressInfo {
  homeUrl: string
  wpVersion: string
  phpVersion: string
  mysqlVersion: string
  /** Files in wp-content, and their total size in bytes. */
  files: number
  bytes: number
  /** The nearest PHP and MySQL versions WP Dock has. */
  suggested: { php: string; mysql: string }
  /** Why it can't be imported, if it can't. */
  problem: string | null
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
  /** `full` = files and database; `database` = a database checkpoint only. */
  kind: 'full' | 'database'
  /** Made by the automatic schedule (and pruned by it). */
  auto?: boolean
}

/** A plugin or theme, as WP-CLI lists it. */
export interface Extension {
  kind: 'plugin' | 'theme'
  /** WP-CLI's name for it: its folder (or file) slug. */
  name: string
  title: string
  /** Plugins: active, inactive, active-network, must-use, dropin. Themes: active, inactive, parent. */
  status: string
  version: string
  /** A newer version, if there is one. */
  update?: string
  /** False when the update needs a licence or download WordPress doesn't have (common for paid plugins). */
  canUpdate?: boolean
}

export interface SiteExtensions {
  plugins: Extension[]
  themes: Extension[]
  checkedAt: string
  /** Something worth showing about the check, e.g. that plugins were skipped because one broke WP-CLI. */
  note?: string
}

export interface UpdateCounts {
  plugins: number
  themes: number
  checkedAt: string
}

export interface ExtensionRef {
  kind: Extension['kind']
  name: string
}

export interface ExtensionUpdateResult extends ExtensionRef {
  from: string
  to: string
  ok: boolean
  /** WP-CLI's word for what happened, e.g. "Updated" or "Error". */
  status: string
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

// ---- Tools ---------------------------------------------------------------------------------------

/** A change a tool made: the checkpoint saved before it, to undo it from Backups. */
export interface ToolChange {
  /** Backup id of the database checkpoint taken just before the change. */
  checkpoint: string
  message: string
}

export interface SearchReplaceInput {
  search: string
  replace: string
  /** false = a dry run that changes nothing. */
  apply: boolean
  /** Treat `search` as a regular expression (PCRE, without delimiters). */
  regex?: boolean
  /** Also replace the JSON-escaped form (`https:\/\/…`), as block attributes and JSON options store URLs. */
  escaped?: boolean
  /** Every table in the database, not only the ones with the site's table prefix. */
  allTables?: boolean
  /** Leave the guid column alone (default true): WordPress uses it as an id, not a link. */
  skipGuid?: boolean
}

export interface SearchReplaceRow {
  table: string
  column: string
  count: number
  /** 'PHP' when values were unserialized and walked; 'SQL' for a plain REPLACE. */
  type: string
}

export interface SearchReplaceSample {
  where: string
  before: string
  after: string
}

export interface SearchReplaceReport {
  applied: boolean
  total: number
  rows: SearchReplaceRow[]
  /** Up to 40 changed values, with a little context. */
  samples: SearchReplaceSample[]
  /** Set when applied. */
  checkpoint?: string
}

export type SerializedKind = 'option' | 'post' | 'user' | 'term' | 'comment'

/** An option by name, or one object's meta value (`id` and `name` = meta key). */
export interface SerializedRef {
  kind: SerializedKind
  name: string
  id?: number
}

export interface SerializedValue {
  exists: boolean
  /** The value as stored. */
  raw: string
  /** Was it PHP-serialized? */
  serialized: boolean
  /** The unserialized value as pretty JSON. */
  json: string
  /** PHP objects can't round-trip through JSON, so such values are read-only here. */
  hasObjects: boolean
  /** Meta keys can repeat; how many rows share this key (all are updated together). */
  rows: number
}

export interface SerializedQuery {
  kind: SerializedKind
  search: string
  id?: number
}

export interface SerializedKey {
  name: string
  size: number
  serialized: boolean
}

export interface WpConfigEntry {
  name: string
  value: string
  type: 'constant' | 'variable' | string
  /** Managed by WP Dock (database settings): shown, not editable. */
  locked?: boolean
  /** A salt or key: hidden until shown. */
  secret?: boolean
}

export interface WpConfigInfo {
  path: string
  entries: WpConfigEntry[]
  /** A copy from before the last change made here exists. */
  canUndo: boolean
}

export interface CronEvent {
  hook: string
  nextRunGmt: string
  nextRunRelative: string
  recurrence: string
  schedule: string | false
  args: unknown[]
}

export interface CronInfo {
  events: CronEvent[]
  schedules: { name: string; display: string; interval: number }[]
  /** `wp cron test`: can WordPress reach itself to run cron? Unknown while the site is stopped. */
  spawn: { ok: boolean; message: string } | null
}

export interface CronRunResult {
  info: CronInfo
  output: string
  checkpoint: string
}

export interface WpDockApi {
  /** The system WP Dock runs on, as Node names it: 'darwin' (macOS) or 'win32' (the Windows beta). */
  platform: string
  getState(): Promise<AppState>
  onState(cb: (state: AppState) => void): () => void
  /** The menu bar asked to show a site. */
  onSelectSite(cb: (id: string) => void): () => void
  createSite(input: CreateSiteInput): Promise<string>
  importSite(input: ImportSiteInput): Promise<string>
  inspectWpress(file: string): Promise<WpressInfo>
  inspectLive(live: LiveConnection): Promise<LiveInfo>
  pullNewSite(input: PullNewSiteInput): Promise<string>
  pullSite(id: string, live: LiveConnection, opts: PullOptions): Promise<void>
  aiChanges(siteId: string, sessionId: string): Promise<AiChanges>
  /** Put a site back the way it was when an AI session started; the current state is backed up first. */
  undoAiSession(siteId: string, sessionId: string): Promise<void>
  /** Keep an AI session's changes and stop tracking it. */
  dismissAiSession(siteId: string, sessionId: string): Promise<void>
  /** Open a public link to a running site through Cloudflare; resolves with the link. */
  shareSite(id: string): Promise<string>
  stopSharing(id: string): Promise<void>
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
  /** Save just the database, in seconds. */
  createCheckpoint(id: string, label?: string): Promise<void>
  setAutoBackup(id: string, plan: AutoBackup): Promise<void>
  /** Asks first (offering to save the current state); resolves false if cancelled. */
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
  pickFile(kind: 'zip' | 'sql' | 'key'): Promise<string | null>
  wpVersions(): Promise<string[]>
  /** The site's plugins and themes with available updates; `refresh` checks again instead of using the last check. */
  listExtensions(id: string, refresh?: boolean): Promise<SiteExtensions>
  /** Update plugins and themes, optionally backing up first. */
  updateExtensions(id: string, items: ExtensionRef[], backup: boolean): Promise<ExtensionUpdateResult[]>
  /** Activate or deactivate a plugin, or activate a theme. */
  setExtensionActive(id: string, ref: ExtensionRef, on: boolean): Promise<SiteExtensions>
  // ---- Tools (src/main/tools) ----
  /** T1: a dry run when `input.apply` is false; otherwise saves a checkpoint and replaces. */
  searchReplace(id: string, input: SearchReplaceInput): Promise<SearchReplaceReport>
  /** T2: one option or meta value, unserialized for editing. */
  readSerialized(id: string, ref: SerializedRef): Promise<SerializedValue>
  /** T2: write a value back (serialized by WordPress), after a checkpoint. */
  writeSerialized(id: string, ref: SerializedRef, json: string): Promise<ToolChange>
  /** T2: option names, or one object's meta keys, matching `search`. */
  findSerialized(id: string, query: SerializedQuery): Promise<SerializedKey[]>
  /** T2: PHP serialize() text ↔ JSON, with the site's PHP. */
  convertSerialized(id: string, mode: 'decode' | 'encode', text: string): Promise<string>
  /** T3 */
  readWpConfig(id: string): Promise<WpConfigInfo>
  setWpConfig(id: string, name: string, value: string, raw: boolean): Promise<WpConfigInfo>
  deleteWpConfig(id: string, name: string): Promise<WpConfigInfo>
  shuffleSalts(id: string): Promise<WpConfigInfo>
  /** Put wp-config.php back to the copy saved before the last change made here. */
  undoWpConfig(id: string): Promise<WpConfigInfo>
  /** T4 */
  listCron(id: string): Promise<CronInfo>
  runCron(id: string, hook: string): Promise<CronRunResult>
  deleteCron(id: string, hook: string): Promise<CronInfo>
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
  /** Save a blueprint as a file, in WP Dock's format or as Playground's blueprint.json. */
  exportBlueprint(id: string, format?: 'wpdock' | 'playground'): Promise<string | null>
  /** Open a blueprint in WordPress Playground, in the browser. */
  tryInPlayground(id: string): Promise<void>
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
  setMenuBar(opts: { show: boolean; keepRunning: boolean }): Promise<void>
  setUpdateCheck(on: boolean): Promise<void>
  /** Ask GitHub now; the answer arrives in AppState.appUpdate. */
  checkForUpdates(): Promise<void>
  /** Adds WP Dock to Claude Desktop's MCP servers; resolves with the config file's path. */
  addToClaudeDesktop(): Promise<string>
  /** Adds WP Dock to Claude Code for every folder (and removes wp-dock entries that point elsewhere). */
  connectClaudeCode(): Promise<void>
}
