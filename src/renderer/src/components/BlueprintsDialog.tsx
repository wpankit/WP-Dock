import { useEffect, useMemo, useState } from 'react'
import type { AppState, Blueprint, BlueprintSettings, MenuItemSpec, Site, WebServer } from '../../../shared/types'
import type { Run } from '../App'
import { EnvFields, Modal, errMsg, formatBytes, type EnvChoice } from './common'
import { THIS_COMPUTER } from '../platform'

const WEB_LABEL: Record<WebServer, string> = { nginx: 'nginx', apache: 'Apache', caddy: 'Caddy' }

export const PERMALINKS: { value: string; label: string }[] = [
  { value: '/%postname%/', label: 'Post name  /sample-post/' },
  { value: '/%year%/%monthnum%/%day%/%postname%/', label: 'Day and name  /2026/12/09/sample-post/' },
  { value: '/%year%/%monthnum%/%postname%/', label: 'Month and name  /2026/12/sample-post/' },
  { value: '/archives/%post_id%', label: 'Numeric  /archives/123' },
  { value: '', label: 'Plain  /?p=123' },
]

/** One or two short lines saying what a blueprint sets up. */
export function blueprintSummary(bp: Blueprint): string[] {
  const s = bp.settings
  const out: string[] = []
  if (bp.snapshot) {
    out.push(
      `Copy of ${bp.snapshot.from}: WordPress ${bp.snapshot.wordpress || '?'}, files and database (${formatBytes(bp.snapshot.size)})`,
    )
  }
  const env = [
    s.webServer && WEB_LABEL[s.webServer],
    s.php && `PHP ${s.php}`,
    s.mysql && `MySQL ${s.mysql}`,
    !bp.snapshot && s.wordpress && `WordPress ${s.wordpress}`,
  ].filter(Boolean)
  if (env.length) out.push(env.join(' · '))
  if (s.plugins?.length) out.push(`Plugins: ${s.plugins.join(', ')}`)
  if (s.theme) out.push(`Theme: ${s.theme}`)
  const extras = [
    s.cleanStart && 'no sample content',
    s.wpDebug && 'WP_DEBUG logging',
    s.https && 'HTTPS',
    s.xdebug && 'Xdebug',
    s.discourageSearch && 'hidden from search engines',
    // Post-name permalinks are what every new site gets anyway.
    s.permalinks !== undefined && s.permalinks !== '/%postname%/' && `permalinks ${s.permalinks || 'plain'}`,
    s.timezone && `timezone ${s.timezone}`,
    s.phpLimits?.memoryLimit && `PHP memory ${s.phpLimits.memoryLimit}`,
    s.phpLimits?.uploadMaxFilesize && `uploads up to ${s.phpLimits.uploadMaxFilesize}`,
    s.folder && `folder “${s.folder}”`,
  ].filter(Boolean) as string[]
  if (extras.length) out.push(extras.join(', ').replace(/^./, (c) => c.toUpperCase()))
  if (bp.playground) {
    const steps = bp.playground.summary
    out.push(
      steps.length
        ? `Playground steps: ${steps.slice(0, 4).join('; ')}${steps.length > 4 ? `; and ${steps.length - 4} more` : ''}`
        : 'No Playground steps WP Dock can run',
    )
    if (bp.playground.skipped.length) out.push(`Skipped here: ${bp.playground.skipped.join('; ')}`)
  }
  return out
}

// ---- the manager --------------------------------------------------------------------------------------

interface Props {
  state: AppState
  run: Run
  onClose(): void
  /** Start a new site from this blueprint. */
  onUse(id: string): void
}

export function BlueprintsDialog({ state, run, onClose, onUse }: Props) {
  const api = window.wpdock
  const [editing, setEditing] = useState<{ base: Blueprint | null; duplicate: boolean } | null>(null)

  if (editing) {
    return (
      <BlueprintEditor
        state={state}
        base={editing.base}
        duplicate={editing.duplicate}
        onDone={() => setEditing(null)}
      />
    )
  }

  const more = async (bp: Blueprint) => {
    const items: MenuItemSpec[] = [
      { id: 'duplicate', label: 'Duplicate…', enabled: bp.kind === 'settings' && !bp.playground },
      { id: 'export', label: 'Export for WP Dock…', enabled: bp.kind === 'settings' && !bp.playground },
      {
        id: 'export-playground',
        label: 'Export as blueprint.json (Playground, Studio)…',
        enabled: bp.kind === 'settings',
      },
      { id: 'playground', label: 'Open in WordPress Playground', enabled: bp.kind === 'settings' },
      { type: 'separator' },
      { id: 'delete', label: 'Delete…' },
    ]
    switch (await api.showMenu(items)) {
      case 'duplicate':
        return setEditing({ base: bp, duplicate: true })
      case 'export':
        return run('Export blueprint', () => api.exportBlueprint(bp.id, 'wpdock'))
      case 'export-playground':
        return run('Export blueprint', () => api.exportBlueprint(bp.id, 'playground'))
      case 'playground':
        return run('Open in Playground', () => api.tryInPlayground(bp.id))
      case 'delete':
        return run('Delete blueprint', () => api.deleteBlueprint(bp.id))
    }
  }

  const starters = state.blueprints.filter((b) => b.builtIn)
  const mine = state.blueprints.filter((b) => !b.builtIn)

  const row = (bp: Blueprint) => (
    <div key={bp.id} className="bp-row">
      <div className="bp-main">
        <strong>
          {bp.name}
          {bp.builtIn && <span className="tag">starter</span>}
          {bp.kind === 'snapshot' && <span className="tag live">snapshot</span>}
          {bp.playground && <span className="tag">Playground</span>}
        </strong>
        {bp.description && <span className="small">{bp.description}</span>}
        {blueprintSummary(bp).map((line) => (
          <span key={line} className="muted small">
            {line}
          </span>
        ))}
      </div>
      <div className="bp-actions">
        <button className="btn small primary" onClick={() => onUse(bp.id)}>
          New site…
        </button>
        <button className="btn small" onClick={() => setEditing({ base: bp, duplicate: !!bp.builtIn })}>
          {bp.builtIn ? 'Duplicate…' : 'Edit…'}
        </button>
        {!bp.builtIn && (
          <button className="btn small" aria-label={`More for ${bp.name}`} onClick={() => void more(bp)}>
            ⋯
          </button>
        )}
      </div>
    </div>
  )

  return (
    <Modal title="Blueprints" onClose={onClose} wide>
      <p className="muted small">
        A blueprint sets new sites up your way: the environment, plugins and a theme from WordPress.org, and settings
        such as permalinks, timezone and WP_DEBUG. A snapshot also keeps a full copy of a site, so new sites start as
        that copy. To make one from a site, right-click it in the sidebar and choose Save as Blueprint. Import also
        reads blueprint.json files from WordPress Playground and Studio, and ⋯ saves yours as one.
      </p>
      <div className="bp-toolbar">
        <button className="btn" onClick={() => setEditing({ base: null, duplicate: false })}>
          New blueprint…
        </button>
        <button className="btn" onClick={() => run('Import blueprint', () => api.importBlueprint())}>
          Import…
        </button>
      </div>
      <div className="bp-list">
        {mine.length > 0 && <h3 className="bp-group">Yours</h3>}
        {mine.map(row)}
        <h3 className="bp-group">Starters</h3>
        {starters.map(row)}
      </div>
      <div className="modal-actions">
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  )
}

// ---- creating and changing one ----------------------------------------------------------------------

interface Draft {
  name: string
  description: string
  env: EnvChoice
  wordpress: string
  plugins: string
  theme: string
  permalinks: string
  timezone: string
  cleanStart: boolean
  wpDebug: boolean
  discourageSearch: boolean
  https: boolean
  xdebug: boolean
  memory: string
  upload: string
  folder: string
}

/** A blueprint's version if this copy of WP Dock offers it, else the default. */
const offered = (list: { version: string }[], v: string | undefined, fallback: string) =>
  v && list.some((o) => o.version === v) ? v : fallback

function toDraft(state: AppState, bp: Blueprint | null, duplicate: boolean): Draft {
  const s: BlueprintSettings = bp?.settings ?? { cleanStart: true, permalinks: '/%postname%/' }
  const d = state.env.defaults
  const web =
    s.webServer && state.env.webServers.some((w) => w.id === s.webServer && w.available) ? s.webServer : d.webServer
  return {
    name: bp ? (duplicate ? `${bp.name} copy` : bp.name) : '',
    description: bp?.description ?? '',
    env: {
      webServer: web,
      php: offered(state.env.php, s.php, d.php),
      mysql: offered(state.env.mysql, s.mysql, d.mysql),
    },
    wordpress: s.wordpress ?? 'latest',
    plugins: (s.plugins ?? []).join('\n'),
    theme: s.theme ?? '',
    permalinks: s.permalinks ?? '/%postname%/',
    timezone: s.timezone ?? '',
    cleanStart: !!s.cleanStart,
    wpDebug: !!s.wpDebug,
    discourageSearch: !!s.discourageSearch,
    https: !!s.https,
    xdebug: !!s.xdebug,
    memory: s.phpLimits?.memoryLimit ?? '',
    upload: s.phpLimits?.uploadMaxFilesize ?? '',
    folder: s.folder ?? '',
  }
}

function toSettings(d: Draft, snapshot: boolean): BlueprintSettings {
  const limits = {
    ...(d.memory.trim() ? { memoryLimit: d.memory.trim() } : {}),
    // Uploads are capped by both, so they move together.
    ...(d.upload.trim() ? { uploadMaxFilesize: d.upload.trim(), postMaxSize: d.upload.trim() } : {}),
  }
  const env: BlueprintSettings = {
    ...d.env,
    https: d.https,
    xdebug: d.xdebug,
    ...(Object.keys(limits).length ? { phpLimits: limits } : {}),
    ...(d.folder.trim() ? { folder: d.folder.trim() } : {}),
  }
  if (snapshot) return env
  return {
    ...env,
    ...(d.wordpress !== 'latest' ? { wordpress: d.wordpress } : {}),
    plugins: d.plugins.split(/[\s,]+/).filter(Boolean),
    ...(d.theme.trim() ? { theme: d.theme.trim() } : {}),
    permalinks: d.permalinks,
    ...(d.timezone.trim() ? { timezone: d.timezone.trim() } : {}),
    cleanStart: d.cleanStart,
    wpDebug: d.wpDebug,
    discourageSearch: d.discourageSearch,
  }
}

function BlueprintEditor({
  state,
  base,
  duplicate,
  onDone,
}: {
  state: AppState
  base: Blueprint | null
  duplicate: boolean
  onDone(): void
}) {
  const [draft, setDraft] = useState(() => toDraft(state, base, duplicate))
  const [versions, setVersions] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const editingId = base && !duplicate && !base.builtIn ? base.id : undefined
  const snapshot = !!editingId && base?.kind === 'snapshot'
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }))
  const timezones = useMemo(() => {
    try {
      return ['UTC', ...Intl.supportedValuesOf('timeZone')]
    } catch {
      return ['UTC']
    }
  }, [])

  useEffect(() => {
    void window.wpdock.wpVersions().then(setVersions)
  }, [])

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      await window.wpdock.saveBlueprint({
        id: editingId,
        name: draft.name,
        description: draft.description,
        settings: toSettings(draft, snapshot),
      })
      onDone()
    } catch (err) {
      setError(errMsg(err))
      setSaving(false)
    }
  }

  const permalinkOptions = PERMALINKS.some((p) => p.value === draft.permalinks)
    ? PERMALINKS
    : [{ value: draft.permalinks, label: `Custom  ${draft.permalinks}` }, ...PERMALINKS]
  const check = (
    k: 'cleanStart' | 'wpDebug' | 'discourageSearch' | 'https' | 'xdebug',
    label: string,
    hint: string,
  ) => (
    <label className="check-row">
      <input type="checkbox" checked={draft[k]} onChange={(e) => set(k, e.target.checked)} />
      <span>
        <strong>{label}</strong>
        <small>{hint}</small>
      </span>
    </label>
  )

  return (
    <Modal title={editingId ? `Edit “${base?.name}”` : 'New blueprint'} onClose={onDone} wide>
      <form
        className="bp-editor"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <div className="grid2">
          <label className="field">
            <span>Name</span>
            <input autoFocus value={draft.name} maxLength={80} onChange={(e) => set('name', e.target.value)} />
          </label>
          <label className="field">
            <span>Description</span>
            <input
              value={draft.description}
              maxLength={300}
              placeholder="Optional"
              onChange={(e) => set('description', e.target.value)}
            />
          </label>
        </div>

        <h3>Environment</h3>
        <EnvFields env={state.env} value={draft.env} onChange={(v) => set('env', v)} />
        {!snapshot && (
          <label className="field">
            <span>WordPress</span>
            <select value={draft.wordpress} onChange={(e) => set('wordpress', e.target.value)}>
              <option value="latest">Latest at the time</option>
              {draft.wordpress !== 'latest' && !versions.includes(draft.wordpress) && (
                <option value={draft.wordpress}>{draft.wordpress}</option>
              )}
              {versions.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
        )}

        {!snapshot && (
          <>
            <h3>Plugins and theme</h3>
            <div className="grid2">
              <label className="field">
                <span>Plugins</span>
                <textarea
                  rows={4}
                  value={draft.plugins}
                  placeholder={'query-monitor\nwoocommerce'}
                  onChange={(e) => set('plugins', e.target.value)}
                />
                <small>WordPress.org slugs, one per line. Installed and activated in this order.</small>
              </label>
              <label className="field">
                <span>Theme</span>
                <input
                  value={draft.theme}
                  placeholder="WordPress default"
                  onChange={(e) => set('theme', e.target.value)}
                />
                <small>A WordPress.org slug, like “astra”. Installed and activated.</small>
              </label>
            </div>

            <h3>WordPress settings</h3>
            <div className="grid2">
              <label className="field">
                <span>Permalinks</span>
                <select value={draft.permalinks} onChange={(e) => set('permalinks', e.target.value)}>
                  {permalinkOptions.map((p) => (
                    <option key={p.value} value={p.value}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Timezone</span>
                <input
                  list="bp-timezones"
                  value={draft.timezone}
                  placeholder="WordPress default (UTC)"
                  onChange={(e) => set('timezone', e.target.value)}
                />
                <datalist id="bp-timezones">
                  {timezones.map((tz) => (
                    <option key={tz} value={tz} />
                  ))}
                </datalist>
              </label>
            </div>
          </>
        )}

        <h3>Options</h3>
        <div className="check-grid">
          {!snapshot &&
            check('cleanStart', 'Clean start', 'No sample post, page or comment; no Hello Dolly or Akismet')}
          {!snapshot && check('wpDebug', 'WP_DEBUG', 'Errors logged to wp-content/debug.log, not shown')}
          {!snapshot && check('discourageSearch', 'Hide from search engines', 'Sets “Discourage search engines”')}
          {check('https', 'HTTPS', 'Serve the site on https://')}
          {check('xdebug', 'Xdebug', 'Step debugging on port 9003')}
        </div>
        <div className="grid3">
          <label className="field">
            <span>PHP memory limit</span>
            <input value={draft.memory} placeholder="512M" onChange={(e) => set('memory', e.target.value)} />
          </label>
          <label className="field">
            <span>Max upload size</span>
            <input value={draft.upload} placeholder="1024M" onChange={(e) => set('upload', e.target.value)} />
          </label>
          <label className="field">
            <span>Folder</span>
            <input
              list="bp-folders"
              value={draft.folder}
              placeholder="None"
              maxLength={60}
              onChange={(e) => set('folder', e.target.value)}
            />
            <datalist id="bp-folders">
              {state.folders.map((f) => (
                <option key={f.id} value={f.name} />
              ))}
            </datalist>
          </label>
        </div>

        {base?.playground && !duplicate && (
          <p className="muted small">
            After these settings, new sites also run the {base.playground.summary.length} steps from its Playground
            blueprint
            {base.playground.summary.length ? `: ${base.playground.summary.join('; ')}` : ''}.
          </p>
        )}
        {error && <div className="banner error">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onDone}>
            Cancel
          </button>
          <button className="btn primary" disabled={!draft.name.trim() || saving}>
            {editingId ? 'Save changes' : 'Create blueprint'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

// ---- saving a site as a blueprint -------------------------------------------------------------------

export function SaveBlueprintDialog({
  site,
  state,
  run,
  onClose,
}: {
  site: Site
  state: AppState
  run: Run
  onClose(): void
}) {
  const [name, setName] = useState(`${site.name} setup`)
  const [description, setDescription] = useState('')
  const [kind, setKind] = useState<Blueprint['kind']>('settings')
  const taken = state.blueprints.some((b) => b.name.toLowerCase() === name.trim().toLowerCase())

  const save = () => {
    // It runs as a job on the site's page (a snapshot copies the whole site), so don't wait here.
    void run('Save as blueprint', () =>
      window.wpdock.blueprintFromSite(site.id, { name: name.trim(), description: description.trim(), kind }),
    )
    onClose()
  }

  return (
    <Modal title={`Save ${site.name} as a blueprint`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (name.trim() && !taken) save()
        }}
      >
        <label className="field">
          <span>Name</span>
          <input autoFocus value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          {taken && <small className="warn">There's already a blueprint with this name.</small>}
        </label>
        <label className="field">
          <span>Description</span>
          <input
            value={description}
            maxLength={300}
            placeholder="Optional"
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
        <div className="kind-choice">
          <label className={`kind-option ${kind === 'settings' ? 'on' : ''}`}>
            <input type="radio" name="bp-kind" checked={kind === 'settings'} onChange={() => setKind('settings')} />
            <span>
              <strong>Settings</strong>
              <small>
                PHP, MySQL and web server, the active plugins and theme from WordPress.org, permalinks, timezone and
                WP_DEBUG. New sites get a fresh WordPress set up the same way. Small, and can be shared as a file.
              </small>
            </span>
          </label>
          <label className={`kind-option ${kind === 'snapshot' ? 'on' : ''}`}>
            <input type="radio" name="bp-kind" checked={kind === 'snapshot'} onChange={() => setKind('snapshot')} />
            <span>
              <strong>Snapshot</strong>
              <small>
                A full copy of the site’s files and database, including custom plugins and content. New sites start as
                exact copies. Stays on {THIS_COMPUTER}.
              </small>
            </span>
          </label>
        </div>
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!name.trim() || taken}>
            Save blueprint
          </button>
        </div>
      </form>
    </Modal>
  )
}
