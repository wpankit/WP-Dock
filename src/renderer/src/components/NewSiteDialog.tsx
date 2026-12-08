import { useEffect, useState, type ReactNode } from 'react'
import type { AppState } from '../../../shared/types'

export function slugPreview(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'site'
  )
}

export function Modal({ title, onClose, children }: { title: string; onClose(): void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  )
}

interface Props {
  state: AppState
  onClose(): void
  onCreated(id: string): void
}

export function NewSiteDialog({ state, onClose, onCreated }: Props) {
  const [name, setName] = useState('')
  const [php, setPhp] = useState(state.phpVersions[0] ?? '')
  const [wp, setWp] = useState('latest')
  const [versions, setVersions] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    void window.wpdock.wpVersions().then(setVersions)
  }, [])

  const submit = async () => {
    setSubmitting(true)
    setError(null)
    try {
      onCreated(await window.wpdock.createSite({ name, phpVersion: php, wpVersion: wp }))
    } catch (err) {
      setError((err as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
      setSubmitting(false)
    }
  }

  return (
    <Modal title="New WordPress site" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <label className="field">
          <span>Site name</span>
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Acme Corp" />
          <small>
            {slugPreview(name)}.localhost:{state.settings.ports.http}
          </small>
        </label>
        <div className="grid2">
          <label className="field">
            <span>PHP</span>
            <select value={php} onChange={(e) => setPhp(e.target.value)}>
              {state.phpVersions.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>WordPress</span>
            <select value={wp} onChange={(e) => setWp(e.target.value)}>
              <option value="latest">Latest{versions[0] ? ` (${versions[0]})` : ''}</option>
              {versions.slice(1).map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
        </div>
        {error && <div className="banner error">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!name.trim() || !php || submitting}>
            Create site
          </button>
        </div>
      </form>
    </Modal>
  )
}
