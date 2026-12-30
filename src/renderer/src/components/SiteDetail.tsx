import { useCallback, useEffect, useState } from 'react'
import type {
  AppState,
  AutoBackup,
  Backup,
  LogKind,
  MenuItemSpec,
  PhpLimits,
  Site,
  SiteChanges,
  WebServer,
} from '../../../shared/types'
import type { Run } from '../App'
import { CopyButton, Copyable, LogView, TaskCard, Toggle, errMsg, formatBytes, siteUrl } from './common'
import { DomainDialog } from './DomainDialog'
import { PullDialog } from './PullDialog'
import { ShareRow } from './ShareRow'
import { AiChangesRows } from './AiChanges'
import { CodeIcon, DashboardIcon, DatabaseIcon, FolderIcon, GlobeIcon, TerminalIcon } from './icons'
import { PluginsTab, updatesLabel } from './PluginsTab'
import { wpUpdateFor } from '../../../shared/wp-version'
import { FILE_MANAGER } from '../platform'
import { SiteToolsTab } from './tools/SiteToolsTab'

interface Props {
  site: Site
  state: AppState
  run: Run
  onClone(): void
  onSaveBlueprint(): void
  /** Opens a tool from the Tools area, set to this site. */
  onOpenTool(tool: string): void
}

const STATUS_LABEL: Record<string, string> = {
  provisioning: 'Setting up',
  stopped: 'Stopped',
  starting: 'Starting',
  running: 'Running',
  stopping: 'Stopping',
  busy: 'Working',
  error: 'Error',
}

const WEB_LABEL: Record<WebServer, string> = { nginx: 'nginx', apache: 'Apache', caddy: 'Caddy' }

type Tab = 'overview' | 'plugins' | 'database' | 'logs' | 'backups' | 'tools' | 'settings'

const TABS: Record<Tab, string> = {
  overview: 'Overview',
  plugins: 'Plugins',
  database: 'Database',
  logs: 'Logs',
  backups: 'Backups',
  tools: 'Tools',
  settings: 'Settings',
}

/** A path for display: the home folder as ~, and long paths shortened in the middle (the end is what matters). */
function shortPath(p: string): string {
  const home = p.replace(/^\/Users\/[^/]+/, '~')
  const parts = home.split('/')
  if (home.length <= 48 || parts.length <= 4) return home
  return [parts[0] || '/', '…', ...parts.slice(-2)].join('/').replace(/^\/\//, '/')
}

/** The newest WordPress release (from wordpress.org, cached by the main process), once known. */
function useLatestWordPress(): string | undefined {
  const [latest, setLatest] = useState<string>()
  useEffect(() => {
    let live = true
    window.wpdock
      .wpVersions()
      .then((v) => live && setLatest(v[0]))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [])
  return latest
}

export function SiteDetail({ site, state, run, onClone, onSaveBlueprint, onOpenTool }: Props) {
  const [tab, setTab] = useState<Tab>('overview')
  const rt = state.runtime[site.id] ?? { status: 'stopped' }
  const busy = ['provisioning', 'starting', 'stopping', 'busy'].includes(rt.status)
  const running = rt.status === 'running'
  const ready = rt.status !== 'provisioning'
  const url = siteUrl(state, site.domain, site.https)
  const task = [...state.tasks].reverse().find((t) => t.siteId === site.id)
  const api = window.wpdock
  const wpUpdate = wpUpdateFor(site.wpVersion, useLatestWordPress())
  const counts = state.updates[site.id]
  const extUpdates = (counts?.plugins ?? 0) + (counts?.themes ?? 0)

  /** One-off actions, kept out of the way in the ⋯ menu (the sidebar's right-click menu has them too). */
  const more = async () => {
    const items: MenuItemSpec[] = [
      { id: 'clone', label: 'Clone…' },
      { id: 'blueprint', label: 'Save as Blueprint…' },
      { id: 'export', label: 'Export…' },
      { type: 'separator' },
      { id: 'delete', label: 'Delete Site…' },
    ]
    switch (await api.showMenu(items)) {
      case 'clone':
        return onClone()
      case 'blueprint':
        return onSaveBlueprint()
      case 'export':
        return run('Export', () => api.exportSite(site.id))
      case 'delete':
        return run('Delete', () => api.deleteSite(site.id))
    }
  }

  return (
    <div className="detail">
      <header className="detail-head">
        <div className="title-block">
          <h1>{site.name}</h1>
          <div className="url-row">
            <a
              className="url"
              href={url}
              onClick={(e) => (e.preventDefault(), run('Open site', () => api.openSite(site.id)))}
            >
              {url}
            </a>
            <CopyButton value={url} label="the site's address" />
          </div>
          <div className="env-chips">
            <span>{WEB_LABEL[site.webServer]}</span>
            <span>PHP {site.php}</span>
            <span>MySQL {site.mysql}</span>
            {state.shares?.[site.id]?.status === 'on' && (
              <span className="chip-shared" title={state.shares[site.id].url}>
                Shared publicly
              </span>
            )}
            {site.https && <span>HTTPS</span>}
            {site.xdebug && <span>Xdebug</span>}
            {site.wpVersion &&
              (wpUpdate && ready ? (
                <button
                  type="button"
                  className="chip-update"
                  disabled={busy}
                  title={`WordPress ${wpUpdate} is out. Updates WordPress core and its database; offers to back up first.`}
                  onClick={() => run('Update WordPress', () => api.updateWordPress(site.id, wpUpdate))}
                >
                  WordPress {site.wpVersion} · update to {wpUpdate}…
                </button>
              ) : (
                <span>WordPress {site.wpVersion}</span>
              ))}
            {ready && extUpdates > 0 && (
              <button type="button" className="chip-update" onClick={() => setTab('plugins')}>
                {updatesLabel(counts!.plugins, counts!.themes)}
              </button>
            )}
          </div>
        </div>
        <div className="head-right">
          <span className={`pill ${rt.status}`}>
            <span className={`dot ${rt.status}`} />
            {STATUS_LABEL[rt.status]}
          </span>
          {running ? (
            <button className="btn" disabled={busy} onClick={() => run('Stop', () => api.stopSite(site.id))}>
              Stop
            </button>
          ) : (
            <button
              className="btn primary"
              disabled={busy || !ready}
              onClick={() => run('Start', () => api.startSite(site.id))}
            >
              {rt.status === 'starting' ? 'Starting…' : 'Start'}
            </button>
          )}
          <button
            className="btn"
            aria-label={`More actions for ${site.name}`}
            title="Clone, save as blueprint, export or delete"
            disabled={busy || !ready}
            onClick={() => void more()}
          >
            ⋯
          </button>
        </div>
      </header>

      {rt.status === 'error' && rt.error && <div className="banner error">{rt.error}</div>}

      <div className="actions">
        <button className="action" disabled={!ready} onClick={() => run('Open site', () => api.openSite(site.id))}>
          <strong>
            <GlobeIcon />
            Open site
          </strong>
          <span>In your browser</span>
        </button>
        <button
          className="action accent"
          disabled={!ready || !site.admin.user}
          onClick={() => run('WP Admin', () => api.openAdmin(site.id))}
        >
          <strong>
            <DashboardIcon />
            WP Admin
          </strong>
          <span>{site.admin.user ? `Logged in as ${site.admin.user}` : 'No admin user found'}</span>
        </button>
        <button className="action" disabled={!ready} onClick={() => run('Files', () => api.openFolder(site.id))}>
          <strong>
            <FolderIcon />
            Files
          </strong>
          <span>Show in {FILE_MANAGER}</span>
        </button>
        <button className="action" disabled={!ready} onClick={() => run('Editor', () => api.openEditor(site.id))}>
          <strong>
            <CodeIcon />
            Editor
          </strong>
          <span>VS Code, Cursor, Zed…</span>
        </button>
        <button className="action" disabled={!ready} onClick={() => run('Shell', () => api.openShell(site.id))}>
          <strong>
            <TerminalIcon />
            Site shell
          </strong>
          <span>PHP {site.php} + WP-CLI</span>
        </button>
        <button className="action" disabled={!ready} onClick={() => run('Database', () => api.openAdminer(site.id))}>
          <strong>
            <DatabaseIcon />
            Database
          </strong>
          <span>Adminer</span>
        </button>
      </div>

      {task && <TaskCard task={task} />}

      {ready && (
        <>
          <nav className="tabs" role="tablist">
            {(Object.keys(TABS) as Tab[]).map((t) => (
              <button
                key={t}
                role="tab"
                aria-selected={tab === t}
                className={tab === t ? 'active' : ''}
                onClick={() => setTab(t)}
              >
                {TABS[t]}
                {t === 'plugins' && extUpdates > 0 && <span className="tab-count">{extUpdates}</span>}
              </button>
            ))}
          </nav>
          {tab === 'overview' && <Overview site={site} state={state} run={run} busy={busy} />}
          {tab === 'plugins' && <PluginsTab site={site} state={state} run={run} busy={busy} />}
          {tab === 'database' && <DatabaseTab site={site} run={run} />}
          {tab === 'logs' && <LogsTab site={site} run={run} />}
          {tab === 'backups' && <BackupsTab site={site} state={state} run={run} busy={busy} />}
          {tab === 'tools' && <SiteToolsTab onOpen={onOpenTool} />}
          {tab === 'settings' && <SettingsTab site={site} state={state} run={run} busy={busy} />}
        </>
      )}
    </div>
  )
}

// ---- Overview ---------------------------------------------------------------------------------------

function Overview({ site, state, run, busy }: { site: Site; state: AppState; run: Run; busy: boolean }) {
  const [pulling, setPulling] = useState(false)
  return (
    <>
      {pulling && <PullDialog site={site} run={run} onClose={() => setPulling(false)} />}
      <div className="cards">
        <section className="card">
          <h2>Site</h2>
          <dl>
            <dt>Location</dt>
            <dd className="path" title={site.path}>
              {shortPath(site.path)}
            </dd>
            <dt>Folder</dt>
            <dd>
              <FolderField site={site} state={state} run={run} />
            </dd>
          </dl>
        </section>
        <section className="card">
          <h2>Login</h2>
          <dl>
            <dt>Username</dt>
            <dd>{site.admin.user ? <Copyable value={site.admin.user} /> : '—'}</dd>
            <dt>Password</dt>
            <dd>
              {site.admin.password ? <Copyable value={site.admin.password} secret /> : 'Unchanged from the original'}
            </dd>
            {site.admin.email && (
              <>
                <dt>Email</dt>
                <dd>{site.admin.email}</dd>
              </>
            )}
          </dl>
        </section>
      </div>

      <AiChangesRows site={site} state={state} run={run} busy={busy} />
      <ShareRow site={site} state={state} run={run} busy={busy} />
      <section className="tools-row">
        <div>
          <strong>Live site</strong>
          <span>
            {site.live
              ? `Pull the database and files again from ${site.live.ssh}.`
              : 'Copy the database and files from the live site over SSH.'}
          </span>
        </div>
        <button className="btn" disabled={busy} onClick={() => setPulling(true)}>
          Pull…
        </button>
      </section>
    </>
  )
}

// ---- Settings ---------------------------------------------------------------------------------------

function SettingsTab({ site, state, run, busy }: { site: Site; state: AppState; run: Run; busy: boolean }) {
  const url = siteUrl(state, site.domain, site.https)
  const envKey = `${site.php}-${site.mysql}-${site.webServer}-${site.https}-${site.xdebug}`
  const [changingDomain, setChangingDomain] = useState(false)
  return (
    <>
      {changingDomain && <DomainDialog site={site} state={state} onClose={() => setChangingDomain(false)} />}
      <EnvironmentCard key={envKey} site={site} state={state} run={run} busy={busy} />
      <PhpLimitsForm key={JSON.stringify(site.phpLimits)} site={site} run={run} />
      <section className="card">
        <div className="card-head">
          <h2>Address</h2>
        </div>
        <div className="dd-row">
          <Copyable value={url} display={url.replace(/^https?:\/\//, '')} />
          <button className="btn small" disabled={busy} onClick={() => setChangingDomain(true)}>
            Change…
          </button>
        </div>
      </section>
    </>
  )
}

const NEW_FOLDER = '__new__'

/** Pick the sidebar folder the site is filed in, or name a new one and file it there. */
function FolderField({ site, state, run }: { site: Site; state: AppState; run: Run }) {
  const api = window.wpdock
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState('')
  const current = state.folders.some((f) => f.id === site.folder) ? site.folder : ''

  if (naming) {
    const create = () =>
      run('New folder', async () => {
        const folder = await api.createFolder(name)
        await api.moveSiteToFolder(site.id, folder.id)
        setNaming(false)
        setName('')
      })
    return (
      <form
        className="dd-row"
        onSubmit={(e) => {
          e.preventDefault()
          if (name.trim()) void create()
        }}
      >
        <input
          className="inline-input"
          autoFocus
          aria-label="New folder name"
          placeholder="Folder name"
          value={name}
          maxLength={60}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), setNaming(false))}
        />
        <button className="btn small primary" disabled={!name.trim()}>
          Create
        </button>
        <button type="button" className="btn small" onClick={() => setNaming(false)}>
          Cancel
        </button>
      </form>
    )
  }

  return (
    <select
      className="inline-select"
      aria-label="Sidebar folder"
      value={current}
      onChange={(e) => {
        if (e.target.value === NEW_FOLDER) return setNaming(true)
        run('Move site', () => api.moveSiteToFolder(site.id, e.target.value || null))
      }}
    >
      <option value="">No folder</option>
      {state.folders.map((f) => (
        <option key={f.id} value={f.id}>
          {f.name}
        </option>
      ))}
      <option disabled>──────────</option>
      <option value={NEW_FOLDER}>New folder…</option>
    </select>
  )
}

function EnvironmentCard({ site, state, run, busy }: { site: Site; state: AppState; run: Run; busy: boolean }) {
  const initial = {
    webServer: site.webServer,
    php: site.php,
    mysql: site.mysql,
    https: site.https,
    xdebug: site.xdebug,
  }
  const [draft, setDraft] = useState(initial)
  const [saving, setSaving] = useState(false)
  const changes: SiteChanges = {}
  for (const k of Object.keys(draft) as (keyof typeof draft)[]) {
    if (draft[k] !== site[k]) (changes as Record<string, unknown>)[k] = draft[k]
  }
  const dirty = Object.keys(changes).length > 0
  const xdebugAvailable = state.env.xdebug.includes(draft.php)
  const phpOpt = state.env.php.find((v) => v.version === draft.php)
  const mysqlOpt = state.env.mysql.find((v) => v.version === draft.mysql)
  const downloads = [
    phpOpt && !phpOpt.installed ? `PHP ${phpOpt.full}` : null,
    mysqlOpt && !mysqlOpt.installed ? `MySQL ${mysqlOpt.full}` : null,
  ].filter(Boolean)
  const running = state.runtime[site.id]?.status === 'running'
  const restarts = !!(changes.php || changes.mysql || changes.webServer || changes.xdebug !== undefined)

  const apply = () => {
    setSaving(true)
    void run('Environment', () => window.wpdock.changeSite(site.id, changes)).finally(() => setSaving(false))
  }

  return (
    <section className="card">
      <div className="card-head">
        <h2>Environment</h2>
        {dirty && (
          <div className="row">
            <button className="btn small" onClick={() => setDraft(initial)} disabled={saving}>
              Reset
            </button>
            <button className="btn small primary" onClick={apply} disabled={saving || busy}>
              {saving ? 'Applying…' : 'Apply changes'}
            </button>
          </div>
        )}
      </div>
      <div className="env-grid">
        <label>
          <span>Web server</span>
          <select
            value={draft.webServer}
            onChange={(e) => setDraft({ ...draft, webServer: e.target.value as WebServer })}
          >
            {state.env.webServers.map((w) => (
              <option key={w.id} value={w.id} disabled={!w.available}>
                {w.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>PHP</span>
          <select
            value={draft.php}
            onChange={(e) =>
              setDraft({
                ...draft,
                php: e.target.value,
                xdebug: draft.xdebug && state.env.xdebug.includes(e.target.value),
              })
            }
          >
            {state.env.php.map((v) => (
              <option key={v.version} value={v.version}>
                {v.full}
                {v.installed ? '' : ' (download)'}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>MySQL</span>
          <select value={draft.mysql} onChange={(e) => setDraft({ ...draft, mysql: e.target.value })}>
            {state.env.mysql.map((v) => (
              <option key={v.version} value={v.version}>
                {v.full}
                {v.installed ? '' : ' (download)'}
              </option>
            ))}
          </select>
        </label>
        <div className="env-toggle">
          <span>HTTPS</span>
          <Toggle label="HTTPS" checked={draft.https} onChange={(v) => setDraft({ ...draft, https: v })} />
        </div>
        <div className="env-toggle">
          <span>Xdebug</span>
          <Toggle
            label="Xdebug"
            checked={draft.xdebug}
            disabled={!xdebugAvailable}
            onChange={(v) => setDraft({ ...draft, xdebug: v })}
          />
        </div>
      </div>
      {dirty && (
        <p className="hint">
          {changes.mysql
            ? `The database is exported from MySQL ${site.mysql} and imported into MySQL ${changes.mysql}. `
            : ''}
          {changes.https !== undefined
            ? `URLs in the database are rewritten to ${changes.https ? 'https' : 'http'}://. `
            : ''}
          {downloads.length ? `${downloads.join(' and ')} will be downloaded first. ` : ''}
          {running && restarts ? 'The site restarts.' : ''}
        </p>
      )}
      {!xdebugAvailable && <p className="hint">Xdebug isn’t available for PHP {draft.php} in this build of WP Dock.</p>}
      {draft.xdebug && (
        <p className="hint">
          Xdebug connects to your editor on port 9003 for every request. In VS Code, install “PHP Debug” and start
          “Listen for Xdebug”; no path mappings are needed.
        </p>
      )}
      {(site.https || draft.https) && !state.httpsTrusted && (
        <div className="banner">
          <span>
            Browsers warn about the certificate until you trust WP Dock’s local certificate authority (once per Mac).
          </span>
          <button className="btn small" onClick={() => run('Trust certificate', () => window.wpdock.trustHttps())}>
            Trust certificate…
          </button>
        </div>
      )}
    </section>
  )
}

function PhpLimitsForm({ site, run }: { site: Site; run: Run }) {
  const [limits, setLimits] = useState<PhpLimits>(site.phpLimits)
  const [saving, setSaving] = useState(false)
  const dirty = JSON.stringify(limits) !== JSON.stringify(site.phpLimits)
  const field = (key: keyof PhpLimits, label: string, hint: string) => (
    <label className="field">
      <span>{label}</span>
      <input
        value={String(limits[key])}
        onChange={(e) =>
          setLimits({ ...limits, [key]: key === 'maxExecutionTime' ? Number(e.target.value) || 0 : e.target.value })
        }
        spellCheck={false}
      />
      <small>{hint}</small>
    </label>
  )
  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault()
        setSaving(true)
        void run('PHP limits', () => window.wpdock.updatePhpLimits(site.id, limits)).finally(() => setSaving(false))
      }}
    >
      <div className="card-head">
        <h2>PHP limits</h2>
        <button className="btn small primary" disabled={!dirty || saving}>
          {saving ? 'Saving…' : 'Save & restart PHP'}
        </button>
      </div>
      <div className="grid4">
        {field('uploadMaxFilesize', 'upload_max_filesize', 'e.g. 1024M')}
        {field('postMaxSize', 'post_max_size', '≥ upload size')}
        {field('memoryLimit', 'memory_limit', 'e.g. 512M, -1')}
        {field('maxExecutionTime', 'max_execution_time', 'seconds, 0 = none')}
      </div>
    </form>
  )
}

// ---- Database ---------------------------------------------------------------------------------------

function DatabaseTab({ site, run }: { site: Site; run: Run }) {
  const host = `127.0.0.1:${site.ports.db || '—'}`
  return (
    <div className="cards">
      <section className="card">
        <h2>Connection</h2>
        <dl>
          <dt>Database</dt>
          <dd>
            <Copyable value={site.db.name} />
          </dd>
          <dt>Host</dt>
          <dd>
            <Copyable value={host} />
          </dd>
          <dt>User</dt>
          <dd>
            <Copyable value={site.db.user} />
          </dd>
          <dt>Password</dt>
          <dd>
            <Copyable value={site.db.password} />
          </dd>
          <dt>Server</dt>
          <dd>MySQL {site.mysql}, this site only</dd>
        </dl>
      </section>
      <section className="card">
        <h2>Tools</h2>
        <p className="muted small">
          Adminer opens already signed in. TablePlus, Sequel Ace or DBeaver connect with these details while the site is
          running. In the site shell, <code>wp db cli</code> and <code>mysql</code> already point here.
        </p>
        <div className="row">
          <button className="btn" onClick={() => run('Adminer', () => window.wpdock.openAdminer(site.id))}>
            Open Adminer
          </button>
          <button className="btn" onClick={() => run('Shell', () => window.wpdock.openShell(site.id))}>
            Open site shell
          </button>
        </div>
      </section>
    </div>
  )
}

// ---- Logs -------------------------------------------------------------------------------------------

const LOG_KINDS: { id: LogKind; label: string }[] = [
  { id: 'php', label: 'PHP errors' },
  { id: 'debug', label: 'debug.log' },
  { id: 'web', label: 'Web server' },
  { id: 'fpm', label: 'PHP-FPM' },
  { id: 'mysql', label: 'MySQL' },
]

function LogsTab({ site, run }: { site: Site; run: Run }) {
  const [kind, setKind] = useState<LogKind>('php')
  const [log, setLog] = useState<{ path: string; text: string; exists: boolean } | null>(null)
  const [debugOn, setDebugOn] = useState<boolean | null>(null)

  const refresh = useCallback(() => {
    window.wpdock
      .readLog(site.id, kind)
      .then(setLog)
      .catch(() => {})
  }, [site.id, kind])

  useEffect(() => {
    setLog(null)
    refresh()
    const t = setInterval(refresh, 2500)
    return () => clearInterval(t)
  }, [refresh])

  useEffect(() => {
    window.wpdock
      .wpDebugEnabled(site.id)
      .then(setDebugOn)
      .catch(() => setDebugOn(null))
  }, [site.id])

  return (
    <section className="card">
      <div className="card-head wrap">
        <div className="segmented" role="tablist">
          {LOG_KINDS.map((k) => (
            <button key={k.id} className={kind === k.id ? 'active' : ''} onClick={() => setKind(k.id)}>
              {k.label}
            </button>
          ))}
        </div>
        <div className="row">
          <span className="inline-toggle" title="WP_DEBUG and WP_DEBUG_LOG on: errors go to wp-content/debug.log">
            <span>WP_DEBUG</span>
            <Toggle
              label="WP_DEBUG"
              checked={!!debugOn}
              disabled={debugOn === null}
              onChange={(v) =>
                void run('WP_DEBUG', async () => {
                  await window.wpdock.setWpDebug(site.id, v)
                  setDebugOn(v)
                })
              }
            />
          </span>
          {log?.exists && (
            <button className="btn small" onClick={() => run('Reveal', () => window.wpdock.revealPath(log.path))}>
              Show in {FILE_MANAGER}
            </button>
          )}
        </div>
      </div>
      <LogView
        className="log tall"
        text={log?.text ?? ''}
        empty={
          log === null
            ? 'Loading…'
            : log.exists
              ? 'Empty so far.'
              : kind === 'debug'
                ? 'No debug.log yet. Turn on WP_DEBUG to have WordPress write one.'
                : 'Nothing logged yet.'
        }
      />
      {log && <p className="muted small path-line">{log.path.replace(/^\/Users\/[^/]+/, '~')}</p>}
    </section>
  )
}

// ---- Backups ----------------------------------------------------------------------------------------

function BackupsTab({ site, state, run, busy }: { site: Site; state: AppState; run: Run; busy: boolean }) {
  const api = window.wpdock
  const [backups, setBackups] = useState<Backup[] | null>(null)
  const [label, setLabel] = useState('')
  const [error, setError] = useState<string | null>(null)
  const plan = site.autoBackup ?? { schedule: 'off' as const, keep: 5 }
  const [keep, setKeep] = useState(String(plan.keep))
  const siteTasks = state.tasks.filter((t) => t.siteId === site.id)
  const lastTask = siteTasks.at(-1)
  const taskKey = `${siteTasks.length}-${lastTask?.id}-${lastTask?.status}`

  const load = useCallback(() => {
    window.wpdock
      .listBackups(site.id)
      .then(setBackups)
      .catch((err) => setError(errMsg(err)))
  }, [site.id])

  // Reload whenever a task for this site changes state (a backup or restore just finished).
  useEffect(load, [load, taskKey])
  useEffect(() => setKeep(String(plan.keep)), [plan.keep])

  const savePlan = (next: Partial<AutoBackup>) =>
    run('Automatic backups', async () => {
      await api.setAutoBackup(site.id, { ...plan, ...next })
      load()
    })

  const take = (kind: Backup['kind']) =>
    run(kind === 'database' ? 'Checkpoint' : 'Backup', async () => {
      if (kind === 'database') await api.createCheckpoint(site.id, label)
      else await api.createBackup(site.id, label)
      setLabel('')
      load()
    })

  const checkpoints = backups?.filter((b) => b.kind === 'database') ?? []

  return (
    <section className="card">
      <div className="card-head wrap">
        <h2>Backups</h2>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault()
            void take('full')
          }}
        >
          <input
            className="inline-input"
            placeholder="Label (optional)"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
          <button
            type="button"
            className="btn small"
            disabled={busy}
            title="Saves just the database, in seconds"
            onClick={() => void take('database')}
          >
            Checkpoint DB
          </button>
          <button className="btn small primary" disabled={busy}>
            Back up now
          </button>
        </form>
      </div>
      <p className="muted small">
        Backups save the files and database; file copies are APFS clones, so they take almost no extra space until files
        change. Database checkpoints save only the database, for rolling back a data change in seconds.
        {checkpoints.length > 0 && ' '}
        {checkpoints.length > 0 && (
          <button
            className="link"
            disabled={busy}
            onClick={() => run('Roll back', () => api.restoreBackup(site.id, checkpoints[0].id).then(load))}
          >
            Roll back to the last checkpoint…
          </button>
        )}
      </p>
      <div className="auto-backup">
        <strong>Automatic backups</strong>
        <select
          aria-label="Automatic backup schedule"
          value={plan.schedule}
          onChange={(e) => void savePlan({ schedule: e.target.value as AutoBackup['schedule'] })}
        >
          <option value="off">Off</option>
          <option value="daily">Daily</option>
          <option value="weekly">Weekly</option>
        </select>
        {plan.schedule !== 'off' && (
          <label className="check-inline">
            Keep the last
            <input
              type="number"
              min={1}
              max={50}
              aria-label="Automatic backups to keep"
              value={keep}
              onChange={(e) => setKeep(e.target.value)}
              onBlur={() => Number(keep) !== plan.keep && void savePlan({ keep: Number(keep) })}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            />
          </label>
        )}
        <span className="muted">
          {plan.schedule === 'off'
            ? 'Back this site up every day or week while WP Dock is open.'
            : `While WP Dock is open, the site is backed up ${plan.schedule === 'daily' ? 'once a day' : 'once a week'} if it was used since the last one. Older automatic backups are deleted; your own backups are kept.`}
        </span>
      </div>
      {error && <div className="banner error">{error}</div>}
      {backups?.length === 0 && <div className="muted">No backups yet.</div>}
      {backups && backups.length > 0 && (
        <table className="table">
          <tbody>
            {backups.map((b) => (
              <tr key={b.id}>
                <td>{new Date(b.createdAt).toLocaleString()}</td>
                <td>{b.label}</td>
                <td className="backup-kind">
                  <span className="tag">{b.kind === 'database' ? 'Database' : 'Files + database'}</span>
                  {b.auto && <span className="tag">Automatic</span>}
                </td>
                <td className="muted">{formatBytes(b.size)}</td>
                <td className="actions-cell">
                  <button
                    className="btn small"
                    disabled={busy}
                    onClick={() => run('Restore', () => api.restoreBackup(site.id, b.id).then(load))}
                  >
                    {b.kind === 'database' ? 'Roll back…' : 'Restore…'}
                  </button>
                  <button
                    className="btn small ghost-danger"
                    onClick={() => run('Delete backup', () => api.deleteBackup(site.id, b.id).then(load))}
                  >
                    Delete
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
