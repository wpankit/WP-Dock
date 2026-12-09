import { useEffect, useState } from 'react'
import type { AppState } from '../../../shared/types'
import { EnvFields, Modal, defaultEnv, errMsg, slugPreview, hostSuffix } from './common'

interface Props {
  state: AppState
  onClose(): void
  onCreated(id: string): void
}

export function NewSiteDialog({ state, onClose, onCreated }: Props) {
  const [name, setName] = useState('')
  const [env, setEnv] = useState(defaultEnv(state))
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
      onCreated(await window.wpdock.createSite({ name, wpVersion: wp, ...env }))
    } catch (err) {
      setError(errMsg(err))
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
            <select value={wp} onChange={(e) => setWp(e.target.value)}>
              <option value="latest">Latest{versions[0] ? ` (${versions[0]})` : ''}</option>
              {versions.slice(1).map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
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
