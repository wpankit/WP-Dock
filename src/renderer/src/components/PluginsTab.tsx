import { useCallback, useEffect, useState } from 'react'
import type { AppState, Extension, ExtensionRef, Site, SiteExtensions } from '../../../shared/types'
import type { Run } from '../App'
import { errMsg } from './common'

const STATUS: Record<string, { label: string; live?: boolean }> = {
  active: { label: 'Active', live: true },
  'active-network': { label: 'Network active', live: true },
  inactive: { label: 'Inactive' },
  'must-use': { label: 'Must-use', live: true },
  dropin: { label: 'Drop-in', live: true },
  parent: { label: 'Parent theme', live: true },
}

const updatable = (e: Extension) => !!e.update && e.canUpdate !== false
const ref = (e: Extension): ExtensionRef => ({ kind: e.kind, name: e.name })

/** "just now", "5 minutes ago", "3 hours ago", or a date. */
export function ago(iso: string): string {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)} minute${Math.round(s / 60) === 1 ? '' : 's'} ago`
  if (s < 86400) return `${Math.round(s / 3600)} hour${Math.round(s / 3600) === 1 ? '' : 's'} ago`
  return new Date(iso).toLocaleString()
}

/** "2 plugin updates", "1 theme update", "3 plugin and theme updates". */
export function updatesLabel(plugins: number, themes: number): string {
  const n = plugins + themes
  const what = plugins && themes ? 'plugin and theme' : plugins ? 'plugin' : 'theme'
  return `${n} ${what} update${n === 1 ? '' : 's'}`
}

export function PluginsTab({ site, state, run, busy }: { site: Site; state: AppState; run: Run; busy: boolean }) {
  const api = window.wpdock
  const [list, setList] = useState<SiteExtensions | null>(null)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [backup, setBackup] = useState(true)
  /** The row being activated or deactivated. */
  const [toggling, setToggling] = useState<string | null>(null)
  const siteTasks = state.tasks.filter((t) => t.siteId === site.id)
  const lastTask = siteTasks.at(-1)
  // A finished task (an update) or a background check means there's a newer list.
  const taskKey = `${siteTasks.length}-${lastTask?.id}-${lastTask?.status}-${state.updates[site.id]?.checkedAt}`

  const load = useCallback(
    async (refresh: boolean) => {
      setChecking(true)
      setError(null)
      try {
        setList(await window.wpdock.listExtensions(site.id, refresh))
      } catch (err) {
        setError(errMsg(err))
      } finally {
        setChecking(false)
      }
    },
    [site.id],
  )

  useEffect(() => setList(null), [site.id])
  // The last check comes back at once; an update or a background check refreshes it (see taskKey).
  useEffect(() => void load(false), [load, taskKey])

  const pending = list ? [...list.plugins, ...list.themes].filter(updatable) : []
  const plugins = pending.filter((e) => e.kind === 'plugin').length

  const update = (items: Extension[]) =>
    run(items.length === 1 ? `Update ${items[0].title}` : 'Update', async () => {
      await api.updateExtensions(site.id, items.map(ref), backup)
      await load(false)
    })

  const toggle = (e: Extension, on: boolean) =>
    run(on ? `Activate ${e.title}` : `Deactivate ${e.title}`, async () => {
      setToggling(`${e.kind}:${e.name}`)
      try {
        setList(await api.setExtensionActive(site.id, ref(e), on))
      } finally {
        setToggling(null)
      }
    })

  const table = (items: Extension[], kind: Extension['kind']) =>
    items.length === 0 ? (
      <div className="muted">No {kind}s installed.</div>
    ) : (
      <table className="table ext-table">
        <tbody>
          {items.map((e) => {
            const status = STATUS[e.status] ?? { label: e.status }
            const key = `${e.kind}:${e.name}`
            const fixed = e.status === 'must-use' || e.status === 'dropin'
            return (
              <tr key={key}>
                <td>
                  <strong>{e.title}</strong>
                  {e.title !== e.name && <div className="muted small">{e.name}</div>}
                </td>
                <td className="ext-version">
                  {e.version || '—'}
                  {e.update && (
                    <span
                      className={`tag ${e.canUpdate === false ? '' : 'update'}`}
                      title={
                        e.canUpdate === false
                          ? 'WordPress can’t download this update (often a paid plugin that needs a licence key).'
                          : undefined
                      }
                    >
                      → {e.update}
                    </span>
                  )}
                </td>
                <td>
                  <span className={`tag ${status.live ? 'live' : ''}`}>{status.label}</span>
                </td>
                <td className="actions-cell">
                  {updatable(e) && (
                    <button className="btn small primary" disabled={busy || checking} onClick={() => update([e])}>
                      Update
                    </button>
                  )}
                  {!fixed && kind === 'plugin' && (e.status === 'active' || e.status === 'inactive') && (
                    <button
                      className="btn small"
                      disabled={busy || toggling === key}
                      onClick={() => toggle(e, e.status !== 'active')}
                    >
                      {e.status === 'active' ? 'Deactivate' : 'Activate'}
                    </button>
                  )}
                  {kind === 'theme' && e.status !== 'active' && (
                    <button className="btn small" disabled={busy || toggling === key} onClick={() => toggle(e, true)}>
                      Activate
                    </button>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    )

  return (
    <>
      <section className="card">
        <div className="card-head wrap">
          <h2>Updates</h2>
          <div className="row">
            <label
              className="check-inline"
              title="Saves the files and database first, so you can undo the update from Backups"
            >
              <input type="checkbox" checked={backup} onChange={(e) => setBackup(e.target.checked)} />
              Back up first
            </label>
            <button className="btn small" disabled={checking || busy} onClick={() => void load(true)}>
              {checking ? 'Checking…' : 'Check again'}
            </button>
            <button
              className="btn small primary"
              disabled={!pending.length || busy || checking}
              onClick={() => update(pending)}
            >
              {pending.length ? `Update all (${pending.length})` : 'Update all'}
            </button>
          </div>
        </div>
        <p className="muted small">
          {!list
            ? checking
              ? 'Checking with WordPress.org…'
              : ' '
            : pending.length
              ? `${updatesLabel(plugins, pending.length - plugins)} available. Checked ${ago(list.checkedAt)}.`
              : `Everything is up to date. Checked ${ago(list.checkedAt)}.`}
        </p>
        {list?.note && <div className="banner note">{list.note}</div>}
        {error && <div className="banner error">{error}</div>}
      </section>
      {list && (
        <>
          <section className="card">
            <div className="card-head">
              <h2>Plugins</h2>
            </div>
            {table(list.plugins, 'plugin')}
          </section>
          <section className="card">
            <div className="card-head">
              <h2>Themes</h2>
            </div>
            {table(list.themes, 'theme')}
          </section>
        </>
      )}
    </>
  )
}
