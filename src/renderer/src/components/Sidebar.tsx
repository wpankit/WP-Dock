import { useRef, useState, type DragEvent } from 'react'
import type { AppState, Folder, MenuItemSpec, ServiceName, Site } from '../../../shared/types'
import type { Run } from '../App'
import { Logo } from './Logo'
import { FILE_MANAGER, PALETTE_KEY, isWin } from '../platform'
import { TOOLS, toolById } from '../../../shared/tools'
import { ToolIcon, GRID_ICON } from './tools/ToolIcon'
import { useToolPrefs } from './tools/store'

const SERVICE_LABELS: Record<ServiceName, string> = { caddy: 'Router (Caddy)', mailpit: 'Mail (Mailpit)' }

interface Props {
  state: AppState
  selected: string | null
  onSelect(id: string): void
  onNew(): void
  onImport(): void
  onLocal(): void
  onSettings(): void
  onBlueprints(): void
  onSaveBlueprint(siteId: string): void
  /** What the main area shows: a site, or the Tools area (with the open tool, if any). */
  view: { kind: 'site' } | { kind: 'tools'; tool?: string }
  onTools(): void
  onOpenTool(id: string): void
  onPalette(): void
  run: Run
}

type Editing = { kind: 'new'; siteId?: string } | { kind: 'rename'; id: string } | null
type Dragging = { kind: 'site'; id: string; folder?: string } | { kind: 'folder'; id: string } | null
/** Where a drag would land: a folder id, or 'out' (the list itself = no folder). */
type DropTarget = string | 'out' | null

const SETTLED = new Set(['running', 'stopped', 'error'])
/** The version whose update notice the user put off with Later. */
const LATER_KEY = 'wpdock.update-later'

export function Sidebar({
  state,
  selected,
  onSelect,
  onNew,
  onImport,
  onLocal,
  onSettings,
  onBlueprints,
  onSaveBlueprint,
  view,
  onTools,
  onOpenTool,
  onPalette,
  run,
}: Props) {
  const { pinned } = useToolPrefs()
  const pinnedTools = pinned.map(toolById).filter((t) => t && t.status === 'ready')
  const readyCount = TOOLS.filter((t) => t.status === 'ready').length
  const api = window.wpdock
  // A new version's notice stays until the user downloads it or chooses Later; the next version shows again.
  const update = state.appUpdate.available
  const [laterFor, setLaterFor] = useState(() => localStorage.getItem(LATER_KEY))
  const later = () => {
    if (!update) return
    localStorage.setItem(LATER_KEY, update.version)
    setLaterFor(update.version)
  }
  const router = state.services.caddy
  const [editing, setEditing] = useState<Editing>(null)
  const [dragging, setDragging] = useState<Dragging>(null)
  const [drop, setDrop] = useState<DropTarget>(null)
  // The first click of a double-click (rename) already folded or unfolded the folder; remember how it was.
  const lastToggle = useRef<{ id: string; collapsed: boolean } | null>(null)

  const folderIds = new Set(state.folders.map((f) => f.id))
  const folderOf = (s: Site) => (s.folder && folderIds.has(s.folder) ? s.folder : undefined)
  const loose = state.sites.filter((s) => !folderOf(s))
  const sitesIn = (f: Folder) => state.sites.filter((s) => folderOf(s) === f.id)
  const statusOf = (s: Site) => state.runtime[s.id]?.status ?? 'stopped'

  /** Runs `fn`, showing any error as a toast; resolves true when it worked. */
  const attempt = async (label: string, fn: () => Promise<unknown>) => {
    let ok = false
    await run(label, async () => {
      await fn()
      ok = true
    })
    return ok
  }

  const createFolder = (name: string, siteId?: string) =>
    attempt('New folder', async () => {
      const folder = await api.createFolder(name)
      if (siteId) await api.moveSiteToFolder(siteId, folder.id)
      setEditing(null)
    })

  const renameFolder = (id: string, name: string) =>
    attempt('Rename folder', async () => {
      await api.renameFolder(id, name)
      setEditing(null)
    })

  // ---- context menus -------------------------------------------------------------------------------

  const siteMenu = async (site: Site) => {
    const status = statusOf(site)
    const settled = SETTLED.has(status)
    const current = folderOf(site)
    const items: MenuItemSpec[] = [
      status === 'running'
        ? { id: 'stop', label: 'Stop Site' }
        : { id: 'start', label: 'Start Site', enabled: settled },
      { id: 'open', label: 'Open Site', enabled: settled },
      { id: 'admin', label: 'WP Admin', enabled: status === 'running' },
      { id: 'finder', label: `Show in ${FILE_MANAGER}`, enabled: status !== 'provisioning' },
      { type: 'separator' },
      {
        label: 'Move to Folder',
        submenu: [
          { id: 'folder:', label: 'No Folder', checked: !current },
          ...(state.folders.length ? [{ type: 'separator' as const }] : []),
          ...state.folders.map((f) => ({ id: `folder:${f.id}`, label: f.name, checked: current === f.id })),
          { type: 'separator' },
          { id: 'new-folder', label: 'New Folder…' },
        ],
      },
      { type: 'separator' },
      { id: 'blueprint', label: 'Save as Blueprint…', enabled: status === 'running' || status === 'stopped' },
      { type: 'separator' },
      { id: 'delete', label: 'Delete Site…', enabled: settled },
    ]
    const pick = await api.showMenu(items)
    if (!pick) return
    if (pick.startsWith('folder:')) {
      const to = pick.slice('folder:'.length) || null
      if (to !== (current ?? null)) await run('Move site', () => api.moveSiteToFolder(site.id, to))
      return
    }
    switch (pick) {
      case 'start':
        return run('Start', () => api.startSite(site.id))
      case 'stop':
        return run('Stop', () => api.stopSite(site.id))
      case 'open':
        return run('Open site', () => api.openSite(site.id))
      case 'admin':
        return run('WP Admin', () => api.openAdmin(site.id))
      case 'finder':
        return run(`Show in ${FILE_MANAGER}`, () => api.openFolder(site.id))
      case 'new-folder':
        return setEditing({ kind: 'new', siteId: site.id })
      case 'blueprint':
        return onSaveBlueprint(site.id)
      case 'delete':
        return run('Delete', () => api.deleteSite(site.id))
    }
  }

  const folderMenu = async (folder: Folder) => {
    const sites = sitesIn(folder)
    const items: MenuItemSpec[] = [
      { id: 'rename', label: 'Rename…' },
      { id: 'new', label: 'New Folder…' },
      { type: 'separator' },
      { id: 'start-all', label: 'Start All Sites', enabled: sites.some((s) => statusOf(s) === 'stopped') },
      { id: 'stop-all', label: 'Stop All Sites', enabled: sites.some((s) => statusOf(s) === 'running') },
      { type: 'separator' },
      { id: 'delete', label: sites.length ? 'Delete Folder…' : 'Delete Folder' },
    ]
    switch (await api.showMenu(items)) {
      case 'rename':
        return setEditing({ kind: 'rename', id: folder.id })
      case 'new':
        return setEditing({ kind: 'new' })
      case 'start-all':
        // One at a time: each site starts its own MySQL, and starting a dozen at once is slower overall.
        return run(`Start ${folder.name}`, async () => {
          for (const s of sites) if (statusOf(s) === 'stopped') await api.startSite(s.id)
        })
      case 'stop-all':
        return run(`Stop ${folder.name}`, () =>
          Promise.all(sites.filter((s) => statusOf(s) === 'running').map((s) => api.stopSite(s.id))),
        )
      case 'delete':
        return run('Delete folder', () => api.deleteFolder(folder.id))
    }
  }

  // ---- drag and drop -------------------------------------------------------------------------------
  // Sites drop onto a folder (into it) or anywhere else in the list (out of their folder).
  // Folders drop onto another folder to take its place in the order.

  const endDrag = () => {
    setDragging(null)
    setDrop(null)
  }

  const overList = (e: DragEvent) => {
    if (dragging?.kind !== 'site') return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    setDrop('out')
  }

  const dropOnList = (e: DragEvent) => {
    e.preventDefault()
    const d = dragging
    endDrag()
    if (d?.kind === 'site' && d.folder) void run('Move site', () => api.moveSiteToFolder(d.id, null))
  }

  const overFolder = (e: DragEvent, f: Folder) => {
    if (!dragging || (dragging.kind === 'folder' && dragging.id === f.id)) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'move'
    setDrop(f.id)
  }

  const dropOnFolder = (e: DragEvent, f: Folder) => {
    e.preventDefault()
    e.stopPropagation()
    const d = dragging
    endDrag()
    if (d?.kind === 'site' && d.folder !== f.id) void run('Move site', () => api.moveSiteToFolder(d.id, f.id))
    if (d?.kind === 'folder' && d.id !== f.id) {
      void run('Move folder', () =>
        api.moveFolder(
          d.id,
          state.folders.findIndex((x) => x.id === f.id),
        ),
      )
    }
  }

  // ---- rendering -----------------------------------------------------------------------------------

  const siteRow = (s: Site) => {
    const status = statusOf(s)
    return (
      <button
        key={s.id}
        className={`site-item ${view.kind === 'site' && s.id === selected ? 'active' : ''} ${dragging?.id === s.id ? 'dragging' : ''}`}
        onClick={() => onSelect(s.id)}
        onContextMenu={(e) => {
          e.preventDefault()
          onSelect(s.id)
          void siteMenu(s)
        }}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData('text/plain', s.name)
          e.dataTransfer.effectAllowed = 'move'
          setDragging({ kind: 'site', id: s.id, folder: folderOf(s) })
        }}
        onDragEnd={endDrag}
      >
        <span className={`dot ${status}`} title={status} />
        <span className="site-item-text">
          <span className="site-item-name">{s.name}</span>
          <span className="site-item-domain">
            {s.domain} · PHP {s.php}
          </span>
        </span>
      </button>
    )
  }

  const hasFolders = state.folders.length > 0 || editing?.kind === 'new'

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
        <div className="side-row">
          <button className="btn ghost block" onClick={onImport}>
            Import
          </button>
          {!isWin && (
            <button className="btn ghost block" onClick={onLocal} title="Copy sites from Local into WP Dock">
              From Local
            </button>
          )}
        </div>
        <button className="btn ghost block" onClick={onBlueprints} title="Recipes for setting up new sites">
          Blueprints
        </button>
      </div>
      <div className="list-head">
        <span>Sites</span>
        <button
          className="list-head-btn"
          title="New folder"
          aria-label="New folder"
          onClick={() => setEditing({ kind: 'new' })}
        >
          <FolderPlusIcon />
        </button>
      </div>
      <nav
        className="site-list"
        aria-label="Sites"
        onDragOver={overList}
        onDrop={dropOnList}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(null)
        }}
      >
        {dragging?.kind === 'site' && dragging.folder && (
          <div className={`drop-out ${drop === 'out' ? 'drop' : ''}`}>Drop here to take it out of its folder</div>
        )}
        {loose.map(siteRow)}
        {hasFolders && loose.length > 0 && <div className="list-gap" />}
        {state.folders.map((f) => {
          const sites = sitesIn(f)
          const running = sites.filter((s) => statusOf(s) === 'running').length
          const open = !f.collapsed
          const holdsSelected = sites.some((s) => s.id === selected)
          return (
            <div
              key={f.id}
              className={`folder ${drop === f.id ? 'drop' : ''} ${dragging?.id === f.id ? 'dragging' : ''}`}
              onDragOver={(e) => overFolder(e, f)}
              onDrop={(e) => dropOnFolder(e, f)}
            >
              {editing?.kind === 'rename' && editing.id === f.id ? (
                <div className="folder-head editing">
                  <FolderIcon />
                  <FolderInput
                    initial={f.name}
                    onSubmit={(name) => renameFolder(f.id, name)}
                    onCancel={() => setEditing(null)}
                  />
                </div>
              ) : (
                <button
                  className={`folder-head ${!open && holdsSelected ? 'has-active' : ''}`}
                  aria-expanded={open}
                  title={`${f.name}: ${sites.length} site${sites.length === 1 ? '' : 's'}${running ? `, ${running} running` : ''}`}
                  onClick={(e) => {
                    if (e.detail > 1) return
                    lastToggle.current = { id: f.id, collapsed: f.collapsed }
                    void run('Folder', () => api.setFolderCollapsed(f.id, open))
                  }}
                  onDoubleClick={() => {
                    const before = lastToggle.current
                    if (before?.id === f.id) void run('Folder', () => api.setFolderCollapsed(f.id, before.collapsed))
                    setEditing({ kind: 'rename', id: f.id })
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    void folderMenu(f)
                  }}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData('text/plain', f.name)
                    e.dataTransfer.effectAllowed = 'move'
                    setDragging({ kind: 'folder', id: f.id })
                  }}
                  onDragEnd={endDrag}
                >
                  <Chevron />
                  <FolderIcon />
                  <span className="folder-name">{f.name}</span>
                  <span className="folder-count">
                    {running > 0 && <span className="dot running" />}
                    {sites.length}
                  </span>
                </button>
              )}
              {open && (
                <div className="folder-sites">
                  {sites.map(siteRow)}
                  {sites.length === 0 && <div className="folder-empty">Drag sites here</div>}
                </div>
              )}
            </div>
          )
        })}
        {editing?.kind === 'new' && (
          <div className="folder-head editing">
            <FolderIcon />
            <FolderInput
              initial=""
              onSubmit={(name) => createFolder(name, editing.siteId)}
              onCancel={() => setEditing(null)}
            />
          </div>
        )}
      </nav>
      <div className="list-head tools-list-head">
        <span>Tools</span>
        <button className="kbd-btn" title="Command palette: tools, sites and actions" onClick={onPalette}>
          {PALETTE_KEY}
        </button>
      </div>
      <nav className="tool-list" aria-label="Tools">
        <button className={`tool-item ${view.kind === 'tools' && !view.tool ? 'active' : ''}`} onClick={onTools}>
          <ToolIcon path={GRID_ICON} size={16} />
          <span>All tools</span>
          <span className="tool-item-meta">{readyCount}</span>
        </button>
        {pinnedTools.map(
          (t) =>
            t && (
              <button
                key={t.id}
                className={`tool-item ${view.kind === 'tools' && view.tool === t.id ? 'active' : ''}`}
                onClick={() => onOpenTool(t.id)}
              >
                <ToolIcon path={t.icon} size={16} />
                <span>{t.name}</span>
              </button>
            ),
        )}
      </nav>
      {router.status === 'error' && (
        <div className="side-alert" role="alert">
          <strong>The router isn’t running</strong>
          <p>{router.error}</p>
          <div className="side-row">
            <button className="btn small" onClick={() => run('Router', () => window.wpdock.retryServices())}>
              Retry
            </button>
            <button className="btn small ghost" onClick={onSettings}>
              {/\bports?\b/i.test(router.error ?? '') ? 'Change ports…' : 'Settings…'}
            </button>
          </div>
        </div>
      )}
      {update && laterFor !== update.version && (
        <div className="side-note" role="status">
          <strong>WP Dock {update.version} is available</strong>
          <p>
            {isWin
              ? 'Download the installer, quit WP Dock, then run it. Your sites are kept.'
              : 'Download it, quit WP Dock, then drag the new app over this one in Applications. Your sites are kept.'}
          </p>
          <div className="side-row">
            <button className="btn small primary" onClick={() => window.open(update.url)}>
              Download…
            </button>
            <button className="btn small ghost" onClick={later}>
              Later
            </button>
          </div>
        </div>
      )}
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
        <div className="side-links">
          <button className="link" onClick={() => run('Mailpit', () => window.wpdock.openMailpit())}>
            Open mail inbox →
          </button>
          <button className="link muted" onClick={onSettings}>
            Settings
          </button>
        </div>
      </div>
    </aside>
  )
}

/** Inline name field for a new or renamed folder. Enter saves, Escape cancels, clicking away saves. */
function FolderInput({
  initial,
  onSubmit,
  onCancel,
}: {
  initial: string
  onSubmit(name: string): Promise<boolean>
  onCancel(): void
}) {
  const [value, setValue] = useState(initial)
  const settled = useRef(false)
  const submit = async (fromBlur: boolean) => {
    if (settled.current) return
    const name = value.trim()
    settled.current = true
    if (!name || name === initial) return onCancel()
    if (await onSubmit(name)) return
    // Enter keeps the field open to fix the name; clicking away gives up.
    if (fromBlur) onCancel()
    else settled.current = false
  }
  return (
    <input
      className="folder-input"
      autoFocus
      value={value}
      maxLength={60}
      placeholder="Folder name"
      aria-label="Folder name"
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') void submit(false)
        if (e.key === 'Escape') {
          settled.current = true
          onCancel()
        }
      }}
      onBlur={() => void submit(true)}
    />
  )
}

const Chevron = () => (
  <svg className="chev" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
    <path d="M3.5 1.5 7 5l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
)

const FolderIcon = () => (
  <svg className="folder-icon" width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
    <path
      d="M1.75 4.25c0-.83.67-1.5 1.5-1.5h3.1l1.5 1.5h4.9c.83 0 1.5.67 1.5 1.5v6c0 .83-.67 1.5-1.5 1.5H3.25c-.83 0-1.5-.67-1.5-1.5z"
      fill="currentColor"
      fillOpacity=".22"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinejoin="round"
    />
  </svg>
)

const FolderPlusIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
    <path
      d="M1.75 4.25c0-.83.67-1.5 1.5-1.5h3.1l1.5 1.5h4.9c.83 0 1.5.67 1.5 1.5v6c0 .83-.67 1.5-1.5 1.5H3.25c-.83 0-1.5-.67-1.5-1.5z"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinejoin="round"
    />
    <path d="M8 6.75v4M6 8.75h4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
  </svg>
)
