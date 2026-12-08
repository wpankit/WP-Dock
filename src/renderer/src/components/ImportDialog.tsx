import { useState } from 'react'
import type { AppState } from '../../../shared/types'
import { Modal, slugPreview } from './NewSiteDialog'

interface Props {
  state: AppState
  onClose(): void
  onCreated(id: string): void
}

const base = (p: string) => p.split('/').pop()

export function ImportDialog({ state, onClose, onCreated }: Props) {
  const [name, setName] = useState('')
  const [php, setPhp] = useState(state.phpVersions[0] ?? '')
  const [zipPath, setZip] = useState('')
  const [sqlPath, setSql] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const pick = async (kind: 'zip' | 'sql') => {
    const file = await window.wpdock.pickFile(kind)
    if (!file) return
    if (kind === 'zip') {
      setZip(file)
      if (!name) setName((base(file) ?? '').replace(/\.zip$/i, '').replace(/[-_]+/g, ' '))
    } else setSql(file)
  }

  const submit = async () => {
    setSubmitting(true)
    setError(null)
    try {
      onCreated(await window.wpdock.importSite({ name, phpVersion: php, zipPath, sqlPath }))
    } catch (err) {
      setError((err as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
      setSubmitting(false)
    }
  }

  return (
    <Modal title="Import a site" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <div className="field">
          <span>Site files</span>
          <button type="button" className="file-pick" onClick={() => pick('zip')}>
            {zipPath ? base(zipPath) : 'Choose .zip…'}
          </button>
          <small>The whole WordPress folder, or just wp-content.</small>
        </div>
        <div className="field">
          <span>Database dump</span>
          <button type="button" className="file-pick" onClick={() => pick('sql')}>
            {sqlPath ? base(sqlPath) : 'Choose .sql or .sql.gz…'}
          </button>
          <small>Streamed into MySQL, so multi-GB dumps are fine.</small>
        </div>
        <div className="grid2">
          <label className="field">
            <span>Site name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Client site" />
            <small>
              {slugPreview(name)}.localhost:{state.settings.ports.http}
            </small>
          </label>
          <label className="field">
            <span>PHP</span>
            <select value={php} onChange={(e) => setPhp(e.target.value)}>
              {state.phpVersions.map((v) => (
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
          <button className="btn primary" disabled={!name.trim() || !zipPath || !sqlPath || submitting}>
            Import site
          </button>
        </div>
      </form>
    </Modal>
  )
}
