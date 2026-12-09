import { useEffect, useState } from 'react'
import type { LocalSite } from '../../../shared/types'
import { Modal, errMsg } from './common'

interface Props {
  onClose(): void
  onCreated(id: string): void
}

/** Lists sites from Local (localwp.com) and copies one into WP Dock. Local itself is never changed. */
export function LocalDialog({ onClose, onCreated }: Props) {
  const [sites, setSites] = useState<LocalSite[] | null>(null)
  const [filter, setFilter] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  useEffect(() => {
    window.wpdock
      .localSites()
      .then(setSites)
      .catch((err) => setError(errMsg(err)))
  }, [])

  const migrate = async (s: LocalSite) => {
    setBusy(s.id)
    setError(null)
    try {
      onCreated(await window.wpdock.migrateFromLocal(s.id))
    } catch (err) {
      setError(errMsg(err))
      setBusy(null)
    }
  }

  const shown = (sites ?? []).filter(
    (s) => !filter || `${s.name} ${s.domain}`.toLowerCase().includes(filter.toLowerCase()),
  )

  return (
    <Modal title="Migrate from Local" onClose={onClose} wide>
      <p className="muted small">
        Copies a site's files and database into WP Dock. Local and its copy of the site are left exactly as they
        are, so you can switch back any time. Running sites are exported live; stopped ones are copied directly. Sites
        in a Local group go into a WP Dock folder with the same name.
      </p>
      {sites && sites.length > 6 && (
        <input
          className="search"
          autoFocus
          placeholder="Filter sites…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      )}
      {error && <div className="banner error">{error}</div>}
      <div className="local-list">
        {sites === null && !error && <div className="muted">Reading Local's site list…</div>}
        {sites?.length === 0 && <div className="muted">No Local sites found on this Mac.</div>}
        {shown.map((s) => (
          <div key={s.id} className="local-row">
            <div className="local-main">
              <strong>
                {s.name}
                {s.running && <span className="tag live">running in Local</span>}
                {s.alreadyMigrated && <span className="tag">already in WP Dock</span>}
              </strong>
              <span className="muted small">
                {s.domain} · PHP {s.php || '?'} · MySQL {s.mysql || '?'} · {s.webServer}
                {s.group && <> · group “{s.group}”</>}
              </span>
              {s.warning && <span className="warn small">{s.warning}</span>}
            </div>
            <button className="btn small" disabled={s.multisite || !!busy} onClick={() => void migrate(s)}>
              {busy === s.id ? 'Starting…' : s.alreadyMigrated ? 'Migrate again' : 'Migrate'}
            </button>
          </div>
        ))}
      </div>
      <div className="modal-actions">
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  )
}
