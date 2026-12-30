import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { AppState, Site } from '../../../../shared/types'
import { TOOLS } from '../../../../shared/tools'
import { FILE_MANAGER, TERMINAL } from '../../platform'
import { ToolIcon, GRID_ICON } from './ToolIcon'

export type AppAction = 'new' | 'import' | 'blueprints' | 'settings' | 'mail' | 'tools'

interface Props {
  state: AppState
  /** The site on screen, whose actions come first. */
  site: Site | null
  onClose(): void
  onOpenTool(tool: string, site?: string): void
  onSelectSite(id: string): void
  onAppAction(action: AppAction): void
  runSite(label: string, fn: () => Promise<unknown>): void
}

interface Item {
  key: string
  group: string
  label: ReactNode
  /** What search matches against. */
  text: string
  hint?: string
  icon: string
  run(): void
}

const ICON = {
  site: 'M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
  play: 'M7 5l12 7-12 7z',
  stop: 'M6 6h12v12H6z',
  admin: 'M4 5h16v14H4zM4 9h16M8 13h4',
  folder: 'M3 6h7l2 2h9v11H3z',
  shell: 'M4 6l5 6-5 6M12 18h8',
  plus: 'M12 5v14M5 12h14',
  gear: 'M12 9a3 3 0 1 0 0 6a3 3 0 0 0 0-6zM12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1',
  mail: 'M3 6h18v12H3zM3 7l9 6 9-6',
}

/** ⌘K / Ctrl+K: one search box for tools, sites and actions. */
export function Palette({ state, site, onClose, onOpenTool, onSelectSite, onAppAction, runSite }: Props) {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)
  const api = window.wpdock

  const items = useMemo(() => {
    const out: Item[] = []
    if (site) {
      const status = state.runtime[site.id]?.status ?? 'stopped'
      const n = site.name
      if (status === 'running')
        out.push({
          key: 'stop',
          group: n,
          label: `Stop ${n}`,
          text: `stop ${n}`,
          icon: ICON.stop,
          run: () => runSite('Stop', () => api.stopSite(site.id)),
        })
      if (status === 'stopped' || status === 'error')
        out.push({
          key: 'start',
          group: n,
          label: `Start ${n}`,
          text: `start run ${n}`,
          icon: ICON.play,
          run: () => runSite('Start', () => api.startSite(site.id)),
        })
      out.push({
        key: 'open',
        group: n,
        label: `Open ${n} in the browser`,
        text: `open site browser view ${n}`,
        icon: ICON.site,
        run: () => runSite('Open site', () => api.openSite(site.id)),
      })
      if (status === 'running')
        out.push({
          key: 'admin',
          group: n,
          label: `WP Admin for ${n}`,
          text: `wp admin dashboard login ${n}`,
          icon: ICON.admin,
          run: () => runSite('WP Admin', () => api.openAdmin(site.id)),
        })
      out.push(
        {
          key: 'finder',
          group: n,
          label: `Show ${n} in ${FILE_MANAGER}`,
          text: `show files folder finder explorer ${n}`,
          icon: ICON.folder,
          run: () => runSite(`Show in ${FILE_MANAGER}`, () => api.openFolder(site.id)),
        },
        {
          key: 'shell',
          group: n,
          label: `Site shell for ${n}`,
          text: `shell terminal wp-cli cli ${TERMINAL} ${n}`,
          icon: ICON.shell,
          run: () => runSite('Shell', () => api.openShell(site.id)),
        },
      )
    }
    for (const t of TOOLS)
      if (t.status === 'ready')
        out.push({
          key: `tool:${t.id}`,
          group: 'Tools',
          label: t.name,
          text: `${t.name} ${t.description} ${t.keywords} tool`,
          hint: t.scope === 'site' && site ? site.name : undefined,
          icon: t.icon,
          run: () => onOpenTool(t.id, t.scope === 'site' ? site?.id : undefined),
        })
    out.push({
      key: 'tools',
      group: 'Tools',
      label: 'All tools',
      text: 'all tools toolbox',
      icon: GRID_ICON,
      run: () => onAppAction('tools'),
    })
    for (const s of state.sites)
      if (s.id !== site?.id)
        out.push({
          key: `site:${s.id}`,
          group: 'Sites',
          label: s.name,
          text: `${s.name} ${s.domain} site go`,
          hint: s.domain,
          icon: ICON.site,
          run: () => onSelectSite(s.id),
        })
    const app: [AppAction, string, string, string][] = [
      ['new', 'New site…', 'new create add site wordpress', ICON.plus],
      ['import', 'Import site…', 'import zip sql wpress backup', ICON.folder],
      ['blueprints', 'Blueprints…', 'blueprints recipes playground', ICON.admin],
      ['mail', 'Open mail inbox', 'mail mailpit email inbox', ICON.mail],
      ['settings', 'Settings…', 'settings preferences ports https ai claude', ICON.gear],
    ]
    for (const [id, label, text, icon] of app)
      out.push({
        key: `app:${id}`,
        group: 'WP Dock',
        label,
        text: `${label} ${text}`,
        icon,
        run: () => onAppAction(id),
      })
    return out
  }, [state, site, api, onOpenTool, onSelectSite, onAppAction, runSite])

  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const shown = words.length ? items.filter((i) => words.every((w) => i.text.toLowerCase().includes(w))) : items
  const active = Math.min(index, Math.max(shown.length - 1, 0))

  useEffect(() => setIndex(0), [query])
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const choose = (i: Item | undefined) => {
    if (!i) return
    onClose()
    i.run()
  }

  let lastGroup = ''
  return (
    <div className="overlay palette-overlay" onMouseDown={onClose}>
      <div
        className="palette"
        role="dialog"
        aria-label="Command palette"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose()
          else if (e.key === 'ArrowDown') {
            e.preventDefault()
            setIndex((active + 1) % Math.max(shown.length, 1))
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            setIndex((active - 1 + shown.length) % Math.max(shown.length, 1))
          } else if (e.key === 'Enter') {
            e.preventDefault()
            choose(shown[active])
          }
        }}
      >
        <input
          autoFocus
          className="palette-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search tools, sites and actions…"
          aria-label="Search tools, sites and actions"
          aria-controls="palette-list"
        />
        <div className="palette-list" id="palette-list" role="listbox" ref={listRef}>
          {shown.map((i, n) => {
            const head = i.group !== lastGroup ? <div className="palette-group">{i.group}</div> : null
            lastGroup = i.group
            return (
              <div key={i.key}>
                {head}
                <button
                  role="option"
                  aria-selected={n === active}
                  className={`palette-item ${n === active ? 'active' : ''}`}
                  onMouseMove={() => n !== active && setIndex(n)}
                  onClick={() => choose(i)}
                >
                  <ToolIcon path={i.icon} size={16} />
                  <span className="palette-label">{i.label}</span>
                  {i.hint && <span className="palette-hint">{i.hint}</span>}
                </button>
              </div>
            )
          })}
          {shown.length === 0 && <div className="palette-empty">Nothing matches “{query}”.</div>}
        </div>
        <div className="palette-foot">
          <span>↑↓ to move</span>
          <span>↵ to open</span>
          <span>esc to close</span>
        </div>
      </div>
    </div>
  )
}
