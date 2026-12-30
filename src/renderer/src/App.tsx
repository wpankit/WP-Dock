import { useCallback, useEffect, useState } from 'react'
import type { AppState } from '../../shared/types'
import { Sidebar } from './components/Sidebar'
import { SiteDetail } from './components/SiteDetail'
import { NewSiteDialog } from './components/NewSiteDialog'
import { ImportDialog } from './components/ImportDialog'
import { LocalDialog } from './components/LocalDialog'
import { CloneDialog } from './components/CloneDialog'
import { SettingsDialog } from './components/SettingsDialog'
import { BlueprintsDialog, SaveBlueprintDialog } from './components/BlueprintsDialog'
import { Logo } from './components/Logo'
import { errMsg } from './components/common'
import { ToolsHome } from './components/tools/ToolsHome'
import { ToolView } from './components/tools/ToolView'
import { Palette, type AppAction } from './components/tools/Palette'
import { forgetSites, noteRecent } from './components/tools/store'
import { toolById } from '../../shared/tools'

/** What the main area shows: the selected site, or the Tools area (a tool, maybe set to a site). */
type View = { kind: 'site' } | { kind: 'tools'; tool?: string; site?: string }

export type Run = (label: string, fn: () => Promise<unknown>) => Promise<void>

export function App() {
  const [state, setState] = useState<AppState | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [dialog, setDialog] = useState<
    'new' | 'import' | 'local' | 'clone' | 'settings' | 'blueprints' | 'save-blueprint' | null
  >(null)
  /** Blueprint the New site dialog opens with. */
  const [newFrom, setNewFrom] = useState<string | undefined>()
  const [toast, setToast] = useState<string | null>(null)
  const [view, setView] = useState<View>({ kind: 'site' })
  const [palette, setPalette] = useState(false)

  const selectSite = useCallback((id: string) => {
    setSelected(id)
    setView({ kind: 'site' })
  }, [])

  const openTool = useCallback((tool: string, site?: string) => {
    const def = toolById(tool)
    if (!def || def.status !== 'ready') return
    const on = def.scope === 'site' ? site : undefined
    noteRecent(tool, on)
    setView({ kind: 'tools', tool, site: on })
  }, [])

  // ⌘K on a Mac, Ctrl+K on Windows toggles the command palette (it stays hidden while a dialog is open).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = window.wpdock.platform === 'darwin' ? e.metaKey : e.ctrlKey
      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPalette((open) => !open)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    void window.wpdock.getState().then(setState)
    return window.wpdock.onState(setState)
  }, [])

  // "Show in WP Dock" in the menu bar.
  useEffect(
    () =>
      window.wpdock.onSelectSite((id) => {
        setDialog(null)
        selectSite(id)
      }),
    [selectSite],
  )

  // Keep a valid selection as sites come and go, and drop deleted sites from recent tools.
  useEffect(() => {
    if (!state) return
    if (!selected || !state.sites.some((s) => s.id === selected)) setSelected(state.sites[0]?.id ?? null)
    forgetSites(new Set(state.sites.map((s) => s.id)))
  }, [state, selected])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 7000)
    return () => clearTimeout(t)
  }, [toast])

  const run: Run = useCallback(async (label, fn) => {
    try {
      await fn()
    } catch (err) {
      setToast(`${label}: ${errMsg(err)}`)
    }
  }, [])

  // The new site is already in the main process's list; fetch it before selecting it, otherwise the
  // selection guard above would fall back to the first site until the next state push arrives.
  const onCreated = useCallback(async (id: string) => {
    setState(await window.wpdock.getState())
    setSelected(id)
    setView({ kind: 'site' })
    setDialog(null)
  }, [])

  const appAction = useCallback((a: AppAction) => {
    if (a === 'tools') return setView({ kind: 'tools' })
    if (a === 'mail') return void window.wpdock.openMailpit().catch((err) => setToast(`Mailpit: ${errMsg(err)}`))
    if (a === 'new') setNewFrom(undefined)
    setDialog(a)
  }, [])

  if (!state) return <div className="boot" />

  if (state.missingBinaries.length) {
    return (
      <div className="setup">
        <div className="drag" />
        <Logo size={56} />
        <h1>WP Dock needs its server binaries</h1>
        <p>
          Missing: <strong>{state.missingBinaries.join(', ')}</strong>. From the project folder, run:
        </p>
        <pre>npm run fetch-binaries</pre>
        <p className="muted">
          {state.packaged
            ? 'This copy of WP Dock is incomplete; download it again.'
            : 'They download into ./vendor. Then restart WP Dock.'}
        </p>
      </div>
    )
  }

  const site = state.sites.find((s) => s.id === selected) ?? null

  return (
    <div className="app">
      <Sidebar
        state={state}
        selected={selected}
        onSelect={selectSite}
        view={view}
        onTools={() => setView({ kind: 'tools' })}
        onOpenTool={(id) => openTool(id, site?.id)}
        onPalette={() => setPalette(true)}
        onNew={() => (setNewFrom(undefined), setDialog('new'))}
        onImport={() => setDialog('import')}
        onLocal={() => setDialog('local')}
        onSettings={() => setDialog('settings')}
        onBlueprints={() => setDialog('blueprints')}
        onSaveBlueprint={(id) => (setSelected(id), setDialog('save-blueprint'))}
        run={run}
      />
      <main className="main">
        <div className="drag" />
        {view.kind === 'tools' ? (
          view.tool ? (
            <ToolView
              key={view.tool}
              state={state}
              toolId={view.tool}
              siteId={view.site}
              onSite={(id) => openTool(view.tool!, id)}
              onBack={() => setView({ kind: 'tools' })}
            />
          ) : (
            <ToolsHome state={state} onOpen={openTool} />
          )
        ) : site ? (
          <SiteDetail
            key={site.id}
            site={site}
            state={state}
            run={run}
            onClone={() => setDialog('clone')}
            onSaveBlueprint={() => setDialog('save-blueprint')}
            onOpenTool={(tool) => openTool(tool, site.id)}
          />
        ) : (
          <div className="empty">
            <Logo size={64} />
            <h1>No sites yet</h1>
            <p>Create a fresh WordPress site, import one from a .zip, or bring your sites over from Local.</p>
            <div className="row">
              <button className="btn primary" onClick={() => (setNewFrom(undefined), setDialog('new'))}>
                New site
              </button>
              <button className="btn" onClick={() => setDialog('import')}>
                Import site
              </button>
              <button className="btn" onClick={() => setDialog('local')}>
                Migrate from Local
              </button>
            </div>
          </div>
        )}
      </main>
      {dialog === 'new' && (
        <NewSiteDialog
          state={state}
          blueprint={newFrom}
          onClose={() => setDialog(null)}
          onCreated={onCreated}
          onManageBlueprints={() => setDialog('blueprints')}
        />
      )}
      {dialog === 'blueprints' && (
        <BlueprintsDialog
          state={state}
          run={run}
          onClose={() => setDialog(null)}
          onUse={(id) => (setNewFrom(id), setDialog('new'))}
        />
      )}
      {dialog === 'save-blueprint' && site && (
        <SaveBlueprintDialog site={site} state={state} run={run} onClose={() => setDialog(null)} />
      )}
      {dialog === 'import' && <ImportDialog state={state} onClose={() => setDialog(null)} onCreated={onCreated} />}
      {dialog === 'settings' && <SettingsDialog state={state} onClose={() => setDialog(null)} />}
      {dialog === 'local' && <LocalDialog onClose={() => setDialog(null)} onCreated={onCreated} />}
      {dialog === 'clone' && site && (
        <CloneDialog site={site} state={state} onClose={() => setDialog(null)} onCreated={onCreated} />
      )}
      {palette && !dialog && (
        <Palette
          state={state}
          site={view.kind === 'site' ? site : (state.sites.find((s) => s.id === view.site) ?? site)}
          onClose={() => setPalette(false)}
          onOpenTool={openTool}
          onSelectSite={selectSite}
          onAppAction={appAction}
          runSite={(label, fn) => void run(label, fn)}
        />
      )}
      {toast && (
        <div className="toast" role="alert" onClick={() => setToast(null)}>
          {toast}
        </div>
      )}
    </div>
  )
}
