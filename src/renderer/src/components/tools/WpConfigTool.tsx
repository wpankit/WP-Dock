import { useEffect, useState } from 'react'
import type { Site, WpConfigEntry, WpConfigInfo } from '../../../../shared/types'
import { Note, useAction } from './site-ui'

/** Constants worth one click; each is set to the value shown. */
const QUICK: { name: string; value: string; label: string }[] = [
  { name: 'WP_DEBUG', value: 'true', label: 'Debug mode' },
  { name: 'WP_DEBUG_LOG', value: 'true', label: 'Log errors to debug.log' },
  { name: 'WP_DEBUG_DISPLAY', value: 'false', label: "Don't show errors on pages" },
  { name: 'SCRIPT_DEBUG', value: 'true', label: 'Unminified core scripts' },
  { name: 'SAVEQUERIES', value: 'true', label: 'Record database queries' },
  { name: 'DISABLE_WP_CRON', value: 'true', label: 'Turn off WP-Cron' },
  { name: 'WP_DISABLE_FATAL_ERROR_HANDLER', value: 'true', label: 'Turn off recovery mode' },
]

const isRaw = (v: string) => /^(true|false|null|-?\d+(\.\d+)?)$/i.test(v.trim())

/** T3: the constants in wp-config.php, with set, remove, fresh salts and an undo of the last change. */
export function WpConfigTool({ site }: { site: Site }) {
  const [info, setInfo] = useState<WpConfigInfo | null>(null)
  const [shown, setShown] = useState<Set<string>>(new Set())
  const [editing, setEditing] = useState<{ name: string; value: string; isNew: boolean } | null>(null)
  const [filter, setFilter] = useState('')
  const [done, setDone] = useState<string | null>(null)
  const { busy, error, act } = useAction()

  useEffect(() => {
    setInfo(null)
    setEditing(null)
    setDone(null)
    act('load', async () => setInfo(await window.wpdock.readWpConfig(site.id)))
  }, [site.id, act])

  const run = (label: string, fn: () => Promise<WpConfigInfo>, message: string) =>
    act(label, async () => {
      setInfo(await fn())
      setDone(message)
      setEditing(null)
    })

  const save = () => {
    if (!editing) return
    const { name, value } = editing
    void run('save', () => window.wpdock.setWpConfig(site.id, name, value, isRaw(value)), `Set ${name}.`)
  }

  if (!info)
    return (
      <div className="tool-body">
        {error ? <Note kind="error">{error}</Note> : <p className="muted">Reading wp-config.php…</p>}
      </div>
    )

  const byName = new Map(info.entries.map((e) => [e.name, e]))
  const list = info.entries.filter(
    (e) => e.type === 'constant' && (!filter || e.name.toLowerCase().includes(filter.toLowerCase())),
  )
  const salts = info.entries.filter((e) => e.secret)

  return (
    <div className="tool-body">
      <div className="tool-actions">
        <input
          className="filter-input"
          placeholder="Filter constants…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <button className="btn" disabled={!!busy} onClick={() => setEditing({ name: '', value: '', isNew: true })}>
          Add constant
        </button>
        <span className="spacer" />
        <button
          className="btn"
          disabled={!info.canUndo || !!busy}
          title="Put back the copy saved before the last change made here"
          onClick={() =>
            run('undo', () => window.wpdock.undoWpConfig(site.id), 'Put back the earlier copy of wp-config.php.')
          }
        >
          Undo last change
        </button>
        <button
          className="btn"
          disabled={!!busy}
          onClick={() =>
            run('salts', () => window.wpdock.shuffleSalts(site.id), `Made ${salts.length || 'new'} new keys and salts.`)
          }
        >
          {busy === 'salts' ? 'Making…' : 'New salts'}
        </button>
      </div>
      {error && <Note kind="error">{error}</Note>}
      {done && !error && <Note kind="ok">{done}</Note>}

      <div className="quick-flags" aria-label="Common switches">
        {QUICK.map((q) => {
          const current = byName.get(q.name)?.value
          const on = current !== undefined && current.toLowerCase() === q.value
          return (
            <label key={q.name} className="inline-check" title={q.name}>
              <input
                type="checkbox"
                checked={on}
                disabled={!!busy}
                onChange={() =>
                  on
                    ? run(
                        'quick',
                        () => window.wpdock.setWpConfig(site.id, q.name, q.value === 'true' ? 'false' : 'true', true),
                        `Set ${q.name}.`,
                      )
                    : run('quick', () => window.wpdock.setWpConfig(site.id, q.name, q.value, true), `Set ${q.name}.`)
                }
              />
              {q.label}
            </label>
          )
        })}
      </div>

      {editing && (
        <div className="config-edit">
          <label className="field">
            <span>Name</span>
            <input
              className="mono"
              value={editing.name}
              readOnly={!editing.isNew}
              autoFocus={editing.isNew}
              spellCheck={false}
              placeholder="MY_CONSTANT"
              onChange={(e) =>
                setEditing({ ...editing, name: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_') })
              }
            />
          </label>
          <label className="field grow">
            <span>Value</span>
            <input
              className="mono"
              value={editing.value}
              autoFocus={!editing.isNew}
              spellCheck={false}
              onChange={(e) => setEditing({ ...editing, value: e.target.value })}
              onKeyDown={(e) => e.key === 'Enter' && save()}
            />
            <small>
              {isRaw(editing.value) ? 'Written as PHP: ' : 'Written as text: '}
              <code>{isRaw(editing.value) ? editing.value.trim().toLowerCase() : `'${editing.value}'`}</code>
            </small>
          </label>
          <div className="row-tight">
            <button className="btn" onClick={() => setEditing(null)}>
              Cancel
            </button>
            <button className="btn primary" disabled={!editing.name || !!busy} onClick={save}>
              {busy === 'save' ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      )}

      <table className="table config-table">
        <tbody>
          {list.map((e) => (
            <Row
              key={e.name}
              entry={e}
              shown={shown.has(e.name)}
              busy={!!busy}
              onShow={() => setShown((s) => new Set(s).add(e.name))}
              onEdit={() => setEditing({ name: e.name, value: e.value, isNew: false })}
              onDelete={() => run('delete', () => window.wpdock.deleteWpConfig(site.id, e.name), `Removed ${e.name}.`)}
            />
          ))}
        </tbody>
      </table>
      <p className="muted small mono">{info.path}</p>
    </div>
  )
}

function Row(p: {
  entry: WpConfigEntry
  shown: boolean
  busy: boolean
  onShow(): void
  onEdit(): void
  onDelete(): void
}) {
  const { entry: e } = p
  const hidden = e.secret && !p.shown
  return (
    <tr>
      <td className="mono">{e.name}</td>
      <td className="mono config-value">
        {hidden ? (
          <button className="link" onClick={p.onShow}>
            Show
          </button>
        ) : (
          e.value || <span className="muted">(empty)</span>
        )}
      </td>
      <td className="actions-cell">
        {e.locked ? (
          <span className="muted small" title="WP Dock sets this so the site can reach its database">
            Managed by WP Dock
          </span>
        ) : (
          <>
            <button className="btn small" disabled={p.busy} onClick={p.onEdit}>
              Edit
            </button>
            {!e.secret && (
              <button className="btn small" disabled={p.busy} onClick={p.onDelete}>
                Remove
              </button>
            )}
          </>
        )}
      </td>
    </tr>
  )
}
