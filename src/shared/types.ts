// Types shared by the main process, the preload bridge and the React renderer.

export interface PhpLimits {
  memoryLimit: string
  uploadMaxFilesize: string
  postMaxSize: string
  maxExecutionTime: number
}

export interface Site {
  id: string
  name: string
  /** Host name the router serves the site on, e.g. `acme.localhost`. */
  domain: string
  /** Site folder: `<root>/public` is the WordPress root, plus `conf/` and `logs/`. */
  path: string
  phpVersion: string
  wpVersion: string
  db: { name: string; user: string; password: string }
  admin: { user: string; password: string | null; email: string }
  phpLimits: PhpLimits
  fpmPort: number
  createdAt: string
  imported?: boolean
}

export type SiteStatus = 'provisioning' | 'stopped' | 'starting' | 'running' | 'stopping' | 'error'
export type ServiceStatus = 'stopped' | 'starting' | 'running' | 'error'
export type ServiceName = 'mysql' | 'caddy' | 'mailpit'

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
  mysql: number
  mailpitSmtp: number
  mailpitUi: number
  fpmBase: number
}

export interface Settings {
  sitesRoot: string
  ports: Ports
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

export interface AppState {
  sites: Site[]
  runtime: Record<string, SiteRuntime>
  services: Record<ServiceName, ServiceState>
  tasks: TaskState[]
  settings: Settings
  phpVersions: string[]
  missingBinaries: string[]
  vendorDir: string
}

export interface CreateSiteInput {
  name: string
  phpVersion: string
  wpVersion: string
}

export interface ImportSiteInput {
  name: string
  phpVersion: string
  zipPath: string
  sqlPath: string
}

export interface WpDockApi {
  getState(): Promise<AppState>
  onState(cb: (state: AppState) => void): () => void
  createSite(input: CreateSiteInput): Promise<string>
  importSite(input: ImportSiteInput): Promise<string>
  startSite(id: string): Promise<void>
  stopSite(id: string): Promise<void>
  deleteSite(id: string): Promise<boolean>
  openSite(id: string): Promise<void>
  openAdmin(id: string): Promise<void>
  openFolder(id: string): Promise<void>
  openEditor(id: string): Promise<void>
  openShell(id: string): Promise<void>
  openAdminer(id: string): Promise<void>
  openMailpit(): Promise<void>
  updatePhpLimits(id: string, limits: PhpLimits): Promise<void>
  pickFile(kind: 'zip' | 'sql'): Promise<string | null>
  wpVersions(): Promise<string[]>
  dismissTask(id: string): Promise<void>
}
