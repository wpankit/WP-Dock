import { useState } from 'react'
import type { AppState } from '../../../shared/types'
import { EnvFields, Modal, defaultEnv, errMsg, slugPreview, hostSuffix } from './common'

interface Props {
  state: AppState
  onClose(): void
  onCreated(id: string): void
}

const base = (p: string) => p.split('/').pop()

export function ImportDialog({ state, onClose, onCreated }: Props) {
  const [name, setName] = useState('')
  const [env, setEnv] = useState(defaultEnv(state))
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
      onCreated(await window.wpdock.importSite({ name, zipPath, sqlPath: sqlPath || undefined, ...env }))
    } catch (err) {
      setError(errMsg(err))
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
        <div className="grid2">
          <div className="field">
            <span>Site files</span>
            <button type="button" className="file-pick" onClick={() => pick('zip')}>
              {zipPath ? base(zipPath) : 'Choose .zip…'}
            </button>
            <small>A WordPress folder, just wp-content, or a WP Dock / Local export.</small>
          </div>
          <div className="field">
            <span>Database dump</span>
            <button type="button" className="file-pick" onClick={() => pick('sql')}>
              {sqlPath ? base(sqlPath) : 'Choose .sql or .sql.gz…'}
            </button>
            <small>Optional when the .zip already contains one.</small>
          </div>
        </div>
        <label className="field">
          <span>Site name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Client site" />
          <small>
            {slugPreview(name)}
              {hostSuffix(state)}
          </small>
        </label>
        <EnvFields env={state.env} value={env} onChange={setEnv} />
        {error && <div className="banner error">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!name.trim() || !zipPath || submitting}>
            Import site
          </button>
        </div>
      </form>
    </Modal>
  )
}
