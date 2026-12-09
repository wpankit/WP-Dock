import { useEffect, useState } from 'react'
import type { LocalBatch, LocalSite } from '../../../shared/types'
import { Modal, errMsg } from './common'

interface Props {
  onClose(): void
  onCreated(id: string): void
}

/** A Local site WP Dock can copy (multisite and sites whose folder is gone can't be). */
const canMigrate = (s: LocalSite) => !s.multisite && s.warning !== 'Site folder not found'

/** Lists sites from Local (localwp.com) and copies one or several into WP Dock. Local itself is never changed. */
export function LocalDialog({ onClose, onCreated }: Props) {
  const [sites, setSites] = useState<LocalSite[] | null>(null)
  const [filter, setFilter] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [skipped, setSkipped] = useState<LocalBatch['skipped']>([])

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
  const pickable = shown.filter(canMigrate)
  // Keep Local's order (alphabetical), not the order the boxes were ticked in.
  const chosen = (sites ?? []).filter((s) => picked.has(s.id))
  const allPicked = pickable.length > 0 && pickable.every((s) => picked.has(s.id))

  const toggle = (id: string, on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })

  const toggleAll = (on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev)
      for (const s of pickable) {
        if (on) next.add(s.id)
        else next.delete(s.id)
      }
      return next
    })

  const migrateChosen = async () => {
    setBusy('batch')
    setError(null)
    setSkipped([])
    try {
      const batch = await window.wpdock.migrateManyFromLocal(chosen.map((s) => s.id))
      if (batch.skipped.length) {
        // Leave the dialog open so the reasons can be read; the rest are already on their way.
        setSkipped(batch.skipped)
        setPicked(new Set())
        setSites(await window.wpdock.localSites())
        setBusy(null)
        return
      }
      if (batch.started[0]) onCreated(batch.started[0])
      else onClose()
    } catch (err) {
      setError(errMsg(err))
      setBusy(null)
    }
  }

  return (
    <Modal title="Migrate from Local" onClose={onClose} wide>
      <p className="muted small">
        Copies sites' files and databases into WP Dock. Local and its copies are left exactly as they are, so you can
        switch back any time. Running sites are exported live; stopped ones are copied directly. Sites in a Local group
        go into a WP Dock folder with the same name. Tick several to migrate them one after another.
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
      {skipped.length > 0 && (
        <div className="banner error">
          Not migrated:
          <ul className="plain-list">
            {skipped.map((s) => (
              <li key={s.name}>
                <strong>{s.name}</strong>: {s.reason}
              </li>
            ))}
          </ul>
        </div>
      )}
      {pickable.length > 1 && (
        <label className="local-all">
          <input type="checkbox" checked={allPicked} disabled={!!busy} onChange={(e) => toggleAll(e.target.checked)} />
          <span>
            Select all{filter ? ' shown' : ''} ({pickable.length})
          </span>
        </label>
      )}
      <div className="local-list">
        {sites === null && !error && <div className="muted">Reading Local's site list…</div>}
        {sites?.length === 0 && <div className="muted">No Local sites found on this Mac.</div>}
        {shown.map((s) => (
          <div key={s.id} className="local-row">
            <input
              type="checkbox"
              aria-label={`Select ${s.name}`}
              checked={picked.has(s.id)}
              disabled={!canMigrate(s) || !!busy}
              onChange={(e) => toggle(s.id, e.target.checked)}
            />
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
            <button className="btn small" disabled={!canMigrate(s) || !!busy} onClick={() => void migrate(s)}>
              {busy === s.id ? 'Starting…' : s.alreadyMigrated ? 'Migrate again' : 'Migrate'}
            </button>
          </div>
        ))}
      </div>
      <div className="modal-actions">
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
        {(sites?.length ?? 0) > 1 && (
          <button className="btn primary" disabled={!chosen.length || !!busy} onClick={() => void migrateChosen()}>
            {busy === 'batch'
              ? 'Starting…'
              : chosen.length
                ? `Migrate ${chosen.length} site${chosen.length === 1 ? '' : 's'}`
                : 'Migrate selected'}
          </button>
        )}
      </div>
    </Modal>
  )
}
