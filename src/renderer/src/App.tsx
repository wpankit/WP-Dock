import { useCallback, useEffect, useState } from 'react'
import type { AppState } from '../../shared/types'
import { Sidebar } from './components/Sidebar'
import { SiteDetail } from './components/SiteDetail'
import { NewSiteDialog } from './components/NewSiteDialog'
import { ImportDialog } from './components/ImportDialog'
import { Logo } from './components/Logo'

export type Run = (label: string, fn: () => Promise<unknown>) => Promise<void>

export function App() {
  const [state, setState] = useState<AppState | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [dialog, setDialog] = useState<'new' | 'import' | null>(null)
  const [toast, setToast] = useState<string | null>(null)

  useEffect(() => {
    void window.wpdock.getState().then(setState)
    return window.wpdock.onState(setState)
  }, [])

  // Keep a valid selection as sites come and go.
  useEffect(() => {
    if (!state) return
    if (!selected || !state.sites.some((s) => s.id === selected)) setSelected(state.sites[0]?.id ?? null)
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
      const msg = (err as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
      setToast(`${label}: ${msg}`)
    }
  }, [])

  // The new site is already in the main process's list; fetch it before selecting it, otherwise the
  // selection guard above would fall back to the first site until the next state push arrives.
  const onCreated = useCallback(async (id: string) => {
    setState(await window.wpdock.getState())
    setSelected(id)
    setDialog(null)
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
        <p className="muted">They download into {state.vendorDir}. Then restart WP Dock.</p>
      </div>
    )
  }

  const site = state.sites.find((s) => s.id === selected) ?? null

  return (
    <div className="app">
      <Sidebar
        state={state}
        selected={selected}
        onSelect={setSelected}
        onNew={() => setDialog('new')}
        onImport={() => setDialog('import')}
        run={run}
      />
      <main className="main">
        <div className="drag" />
        {site ? (
          <SiteDetail key={site.id} site={site} state={state} run={run} />
        ) : (
          <div className="empty">
            <Logo size={64} />
            <h1>No sites yet</h1>
            <p>Create a fresh WordPress site, or import one from a .zip and a .sql dump.</p>
            <div className="row">
              <button className="btn primary" onClick={() => setDialog('new')}>
                New site
              </button>
              <button className="btn" onClick={() => setDialog('import')}>
                Import site
              </button>
            </div>
          </div>
        )}
      </main>
      {dialog === 'new' && <NewSiteDialog state={state} onClose={() => setDialog(null)} onCreated={onCreated} />}
      {dialog === 'import' && <ImportDialog state={state} onClose={() => setDialog(null)} onCreated={onCreated} />}
      {toast && (
        <div className="toast" role="alert" onClick={() => setToast(null)}>
          {toast}
        </div>
      )}
    </div>
  )
}
