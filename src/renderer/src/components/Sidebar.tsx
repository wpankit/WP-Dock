import type { AppState, ServiceName } from '../../../shared/types'
import type { Run } from '../App'
import { Logo } from './Logo'

const SERVICE_LABELS: Record<ServiceName, string> = { caddy: 'Caddy', mysql: 'MySQL', mailpit: 'Mailpit' }

interface Props {
  state: AppState
  selected: string | null
  onSelect(id: string): void
  onNew(): void
  onImport(): void
  run: Run
}

export function Sidebar({ state, selected, onSelect, onNew, onImport, run }: Props) {
  return (
    <aside className="sidebar">
      <div className="brand">
        <Logo />
        <span>WP Dock</span>
      </div>
      <div className="side-actions">
        <button className="btn primary block" onClick={onNew}>
          + New site
        </button>
        <button className="btn ghost block" onClick={onImport}>
          Import
        </button>
      </div>
      <nav className="site-list" aria-label="Sites">
        {state.sites.map((s) => {
          const status = state.runtime[s.id]?.status ?? 'stopped'
          return (
            <button
              key={s.id}
              className={`site-item ${s.id === selected ? 'active' : ''}`}
              onClick={() => onSelect(s.id)}
            >
              <span className={`dot ${status}`} title={status} />
              <span className="site-item-text">
                <span className="site-item-name">{s.name}</span>
                <span className="site-item-domain">{s.domain}</span>
              </span>
            </button>
          )
        })}
      </nav>
      <div className="services">
        {(Object.keys(SERVICE_LABELS) as ServiceName[]).map((name) => {
          const svc = state.services[name]
          return (
            <div key={name} className="service" title={svc.error ?? svc.status}>
              <span className={`dot ${svc.status}`} />
              <span>{SERVICE_LABELS[name]}</span>
              <span className="service-meta">{svc.status === 'running' ? svc.version : svc.status}</span>
            </div>
          )
        })}
        <button className="link" onClick={() => run('Mailpit', () => window.wpdock.openMailpit())}>
          Open mail inbox →
        </button>
      </div>
    </aside>
  )
}
