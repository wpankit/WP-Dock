import { useEffect, useRef, useState } from 'react'
import type { AppState, PhpLimits, Site } from '../../../shared/types'
import type { Run } from '../App'

interface Props {
  site: Site
  state: AppState
  run: Run
}

const STATUS_LABEL: Record<string, string> = {
  provisioning: 'Setting up',
  stopped: 'Stopped',
  starting: 'Starting',
  running: 'Running',
  stopping: 'Stopping',
  error: 'Error',
}

function CopyIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="5" y="5" width="9" height="9" rx="2" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path
        d="M11 3.5V3a1 1 0 0 0-1-1H3a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
      />
    </svg>
  )
}

function Copyable({ value, display, secret = false }: { value: string; display?: string; secret?: boolean }) {
  const [shown, setShown] = useState(!secret)
  const [copied, setCopied] = useState(false)
  return (
    <span className="copyable">
      <code title={shown ? value : undefined}>{shown ? (display ?? value) : '•'.repeat(10)}</code>
      {secret && (
        <button className="mini" onClick={() => setShown(!shown)}>
          {shown ? 'Hide' : 'Show'}
        </button>
      )}
      <button
        className="icon-btn"
        title={copied ? 'Copied' : 'Copy'}
        aria-label={`Copy ${display ?? value}`}
        onClick={() => {
          void navigator.clipboard.writeText(value)
          setCopied(true)
          setTimeout(() => setCopied(false), 1200)
        }}
      >
        {copied ? '✓' : <CopyIcon />}
      </button>
    </span>
  )
}

/** Task output that stays scrolled to the newest line unless the user scrolls up to read. */
function TaskLog({ lines }: { lines: string[] }) {
  const ref = useRef<HTMLPreElement>(null)
  const pinned = useRef(true)
  useEffect(() => {
    const el = ref.current
    if (el && pinned.current) el.scrollTop = el.scrollHeight
  }, [lines.length])
  return (
    <pre
      ref={ref}
      className="log"
      onScroll={(e) => {
        const el = e.currentTarget
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
      }}
    >
      {lines.join('\n') || 'Working…'}
    </pre>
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

export function SiteDetail({ site, state, run }: Props) {
  const rt = state.runtime[site.id] ?? { status: 'stopped' }
  const busy = ['provisioning', 'starting', 'stopping'].includes(rt.status)
  const running = rt.status === 'running'
  const ready = rt.status !== 'provisioning'
  const url = `http://${site.domain}:${state.settings.ports.http}`
  const task = [...state.tasks].reverse().find((t) => t.siteId === site.id)
  const api = window.wpdock

  return (
    <div className="detail">
      <header className="detail-head">
        <div>
          <h1>{site.name}</h1>
          <a
            className="url"
            href={url}
            onClick={(e) => (e.preventDefault(), run('Open site', () => api.openSite(site.id)))}
          >
            {url}
          </a>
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
        </div>
      </header>

      {rt.status === 'error' && rt.error && <div className="banner error">{rt.error}</div>}

      <div className="actions">
        <button className="action" disabled={!ready} onClick={() => run('Open site', () => api.openSite(site.id))}>
          <strong>Open site</strong>
          <span>In your browser</span>
        </button>
        <button
          className="action accent"
          disabled={!ready || !site.admin.user}
          onClick={() => run('WP Admin', () => api.openAdmin(site.id))}
        >
          <strong>WP Admin</strong>
          <span>{site.admin.user ? `Logged in as ${site.admin.user}` : 'No admin user found'}</span>
        </button>
        <button className="action" disabled={!ready} onClick={() => run('Folder', () => api.openFolder(site.id))}>
          <strong>Folder</strong>
          <span>Reveal in Finder</span>
        </button>
        <button className="action" disabled={!ready} onClick={() => run('Editor', () => api.openEditor(site.id))}>
          <strong>Editor</strong>
          <span>VS Code or Cursor</span>
        </button>
        <button className="action" disabled={!ready} onClick={() => run('Shell', () => api.openShell(site.id))}>
          <strong>Site shell</strong>
          <span>PHP {site.phpVersion} + WP-CLI</span>
        </button>
        <button className="action" disabled={!ready} onClick={() => run('Database', () => api.openAdminer(site.id))}>
          <strong>Database</strong>
          <span>Adminer</span>
        </button>
      </div>

      {task && (
        <section className={`card task ${task.status}`}>
          <div className="card-head">
            <h2>
              {task.title}
              {task.status === 'running' && <span className="spinner" />}
            </h2>
            {task.status !== 'running' && (
              <button className="mini" onClick={() => api.dismissTask(task.id)}>
                Dismiss
              </button>
            )}
          </div>
          {task.progress !== undefined && (
            <div className="progress">
              <div style={{ width: `${Math.round(task.progress * 100)}%` }} />
            </div>
          )}
          {task.error && <div className="banner error">{task.error}</div>}
          <TaskLog lines={task.lines} />
        </section>
      )}

      {ready && (
        <>
          <div className="cards">
            <section className="card">
              <h2>Site</h2>
              <dl>
                <dt>URL</dt>
                <dd>
                  <Copyable value={url} display={`${site.domain}:${state.settings.ports.http}`} />
                </dd>
                <dt>WordPress</dt>
                <dd>{site.wpVersion || '—'}</dd>
                <dt>PHP</dt>
                <dd>{site.phpVersion}</dd>
                <dt>Folder</dt>
                <dd className="path" title={site.path}>
                  {site.path.replace(/^\/Users\/[^/]+/, '~')}
                </dd>
              </dl>
            </section>
            <section className="card">
              <h2>WP Admin</h2>
              <dl>
                <dt>Username</dt>
                <dd>{site.admin.user ? <Copyable value={site.admin.user} /> : '—'}</dd>
                <dt>Password</dt>
                <dd>
                  {site.admin.password ? <Copyable value={site.admin.password} secret /> : 'Imported (unchanged)'}
                </dd>
                {site.admin.email && (
                  <>
                    <dt>Email</dt>
                    <dd>{site.admin.email}</dd>
                  </>
                )}
              </dl>
            </section>
            <section className="card">
              <h2>Database</h2>
              <dl>
                <dt>Name</dt>
                <dd>
                  <Copyable value={site.db.name} />
                </dd>
                <dt>Host</dt>
                <dd>
                  <Copyable value={`127.0.0.1:${state.settings.ports.mysql}`} />
                </dd>
                <dt>User / pass</dt>
                <dd>
                  <code>
                    {site.db.user} / {site.db.password}
                  </code>
                </dd>
              </dl>
            </section>
          </div>

          <PhpLimitsForm key={JSON.stringify(site.phpLimits)} site={site} run={run} />

          <section className="danger">
            <div>
              <strong>Delete site</strong>
              <span>Moves the folder to the Trash and drops the database.</span>
            </div>
            <button className="btn danger" disabled={busy} onClick={() => run('Delete', () => api.deleteSite(site.id))}>
              Delete…
            </button>
          </section>
        </>
      )}
    </div>
  )
}
