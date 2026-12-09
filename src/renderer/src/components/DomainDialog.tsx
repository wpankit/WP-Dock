import { useState } from 'react'
import type { AppState, Site } from '../../../shared/types'
import { Modal, errMsg, hostSuffix, slugPreview } from './common'

/** Change a site's address (<name>.localhost). The folder and database keep their names. */
export function DomainDialog({ site, state, onClose }: { site: Site; state: AppState; onClose(): void }) {
  const [name, setName] = useState(site.domain.replace(/\.localhost$/, ''))
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const next = `${slugPreview(name)}.localhost`
  const unchanged = next === site.domain
  return (
    <Modal title="Change site address" onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          setSubmitting(true)
          try {
            await window.wpdock.changeDomain(site.id, name)
            onClose()
          } catch (err) {
            setError(errMsg(err))
            setSubmitting(false)
          }
        }}
      >
        <label className="field">
          <span>Address</span>
          <div className="suffix-input">
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} />
            <span>{hostSuffix(state)}</span>
          </div>
          <small>
            {site.https ? 'https' : 'http'}://{slugPreview(name)}
            {hostSuffix(state, site.https)} · links and settings stored in the database are updated
            {state.runtime[site.id]?.status === 'running' ? '; the site restarts' : ''}
          </small>
        </label>
        {error && <div className="banner error">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!name.trim() || unchanged || submitting}>
            {submitting ? 'Changing…' : 'Change address'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
