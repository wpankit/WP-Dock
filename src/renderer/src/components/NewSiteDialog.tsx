import { useEffect, useState } from 'react'
import type { AppState, Blueprint } from '../../../shared/types'
import { blueprintSummary } from './BlueprintsDialog'
import { EnvFields, Modal, defaultEnv, errMsg, slugPreview, hostSuffix, type EnvChoice } from './common'

interface Props {
  state: AppState
  /** Blueprint to start with (from the Blueprints window). */
  blueprint?: string
  onClose(): void
  onCreated(id: string): void
  onManageBlueprints(): void
}

/**
 * The environment a blueprint asks for, where this copy of WP Dock offers it; the defaults otherwise.
 * `notes` says what had to change.
 */
function envFor(state: AppState, bp: Blueprint | undefined): { env: EnvChoice; wp: string; notes: string[] } {
  const env = defaultEnv(state)
  const notes: string[] = []
  if (!bp) return { env, wp: 'latest', notes }
  const s = bp.settings
  for (const k of ['php', 'mysql'] as const) {
    if (!s[k]) continue
    if (state.env[k].some((o) => o.version === s[k])) env[k] = s[k]!
    else notes.push(`It asks for ${k === 'php' ? 'PHP' : 'MySQL'} ${s[k]}, which isn't available; ${env[k]} is used.`)
  }
  if (s.webServer) {
    if (state.env.webServers.some((w) => w.id === s.webServer && w.available)) env.webServer = s.webServer
    else notes.push(`It asks for ${s.webServer}, which isn't in this build.`)
  }
  return { env, wp: bp.snapshot ? bp.snapshot.wordpress : (s.wordpress ?? 'latest'), notes }
}

export function NewSiteDialog({ state, blueprint, onClose, onCreated, onManageBlueprints }: Props) {
  const [name, setName] = useState('')
  const [bpId, setBpId] = useState(blueprint ?? '')
  const bp = state.blueprints.find((b) => b.id === bpId)
  const [env, setEnv] = useState(() => envFor(state, bp).env)
  const [wp, setWp] = useState(() => envFor(state, bp).wp)
  const [versions, setVersions] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const notes = envFor(state, bp).notes

  useEffect(() => {
    void window.wpdock.wpVersions().then(setVersions)
  }, [])

  const pick = (id: string) => {
    setBpId(id)
    const next = envFor(
      state,
      state.blueprints.find((b) => b.id === id),
    )
    setEnv(next.env)
    setWp(next.wp)
  }

  const submit = async () => {
    setSubmitting(true)
    setError(null)
    try {
      onCreated(await window.wpdock.createSite({ name, wpVersion: wp, ...env, ...(bp ? { blueprint: bp.id } : {}) }))
    } catch (err) {
      setError(errMsg(err))
      setSubmitting(false)
    }
  }

  const starters = state.blueprints.filter((b) => b.builtIn)
  const settings = state.blueprints.filter((b) => !b.builtIn && b.kind === 'settings')
  const snapshots = state.blueprints.filter((b) => b.kind === 'snapshot')

  return (
    <Modal title="New WordPress site" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <label className="field">
          <span className="field-head">
            Blueprint
            <button type="button" className="link small" onClick={onManageBlueprints}>
              Manage blueprints…
            </button>
          </span>
          <select value={bpId} onChange={(e) => pick(e.target.value)}>
            <option value="">None: a fresh WordPress install</option>
            {settings.length > 0 && (
              <optgroup label="Your blueprints">
                {settings.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </optgroup>
            )}
            {snapshots.length > 0 && (
              <optgroup label="Snapshots">
                {snapshots.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label="Starters">
              {starters.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </optgroup>
          </select>
        </label>
        {bp && (
          <div className="bp-summary">
            {bp.description && <span>{bp.description}</span>}
            {blueprintSummary(bp).map((line) => (
              <span key={line} className="muted">
                {line}
              </span>
            ))}
            {notes.map((n) => (
              <span key={n} className="warn">
                {n}
              </span>
            ))}
          </div>
        )}
        <div className="grid2">
          <label className="field">
            <span>Site name</span>
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Acme Corp" />
            <small>
              {slugPreview(name)}
              {hostSuffix(state)}
            </small>
          </label>
          <label className="field">
            <span>WordPress</span>
            {bp?.snapshot ? (
              <select value={wp} disabled>
                <option value={wp}>{wp || 'From the snapshot'}</option>
              </select>
            ) : (
              <select value={wp} onChange={(e) => setWp(e.target.value)}>
                <option value="latest">Latest{versions[0] ? ` (${versions[0]})` : ''}</option>
                {wp !== 'latest' && !versions.slice(1).includes(wp) && <option value={wp}>{wp}</option>}
                {versions.slice(1).map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            )}
          </label>
        </div>
        <EnvFields env={state.env} value={env} onChange={setEnv} />
        {error && <div className="banner error">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!name.trim() || submitting}>
            Create site
          </button>
        </div>
      </form>
    </Modal>
  )
}
