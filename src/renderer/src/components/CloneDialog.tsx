import { useState } from 'react'
import type { AppState, Site } from '../../../shared/types'
import { Modal, errMsg, hostSuffix, slugPreview } from './common'

export function CloneDialog({
  site,
  state,
  onClose,
  onCreated,
}: {
  site: Site
  state: AppState
  onClose(): void
  onCreated(id: string): void
}) {
  const [name, setName] = useState(`${site.name} copy`)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  return (
    <Modal title={`Clone ${site.name}`} onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          setSubmitting(true)
          try {
            onCreated(await window.wpdock.cloneSite(site.id, name))
          } catch (err) {
            setError(errMsg(err))
            setSubmitting(false)
          }
        }}
      >
        <label className="field">
          <span>New site name</span>
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
          <small>
            {slugPreview(name)}
            {hostSuffix(state)} · same PHP, MySQL and web server, its own database
          </small>
        </label>
        {error && <div className="banner error">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!name.trim() || submitting}>
            Clone site
          </button>
        </div>
      </form>
    </Modal>
  )
}
