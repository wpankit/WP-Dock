import { useEffect, useState } from 'react'
import type { AiChanges, AiSessionInfo, AppState, Site } from '../../../shared/types'
import type { Run } from '../App'
import { aiAppName as appName } from '../../../shared/ai-client'
import { Modal, errMsg } from './common'

function when(iso: string): string {
  const d = new Date(iso)
  const today = new Date().toDateString() === d.toDateString()
  return today
    ? `today at ${d.toLocaleTimeString([], { timeStyle: 'short' })}`
    : d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
}

/** Overview rows for the AI sessions WP Dock is keeping track of on this site, newest first. */
/**
 * How many files each conversation without a database checkpoint changed (it may have edited files
 * directly, with its own tools). Checked when the site is shown and when WP Dock comes to the front.
 */
function useFileCounts(siteId: string, sessions: AiSessionInfo[]): Record<string, number> {
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [focus, setFocus] = useState(0)
  useEffect(() => {
    const onFocus = () => setFocus((n) => n + 1)
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])
  const unsaved = sessions.filter((s) => !s.checkpoint)
  const key = unsaved.map((s) => `${s.id}@${s.lastActiveAt}`).join(',')
  useEffect(() => {
    let live = true
    for (const s of unsaved) {
      window.wpdock.aiChanges(siteId, s.id).then(
        (c) => live && setCounts((m) => ({ ...m, [s.id]: c.total })),
        // If the files can't be compared, show the row anyway.
        () => live && setCounts((m) => ({ ...m, [s.id]: -1 })),
      )
    }
    return () => {
      live = false
    }
  }, [siteId, key, focus])
  return counts
}

export function AiChangesRows({ site, state, run, busy }: { site: Site; state: AppState; run: Run; busy: boolean }) {
  const all = state.aiSessions?.[site.id] ?? []
  const [open, setOpen] = useState<AiSessionInfo | null>(null)
  const files = useFileCounts(site.id, all)
  // A conversation that only looked at the site has nothing to review, so it gets no row.
  const sessions = all.filter((s) => s.checkpoint || (files[s.id] ?? 0) !== 0)
  if (!sessions.length && !open) return null
  return (
    <>
      {open && <AiChangesDialog site={site} session={open} run={run} onClose={() => setOpen(null)} />}
      {sessions.map((s) => (
        <section key={s.id} className="tools-row ai-row">
          <div>
            <strong>AI changes · {appName(s.client)}</strong>
            <span>
              Started {when(s.startedAt)}
              {when(s.lastActiveAt) !== when(s.startedAt) && `, last used ${when(s.lastActiveAt)}`}.{' '}
              {s.checkpoint
                ? 'The database was saved before its first change.'
                : files[s.id] > 0
                  ? `${files[s.id]} file${files[s.id] === 1 ? ' has' : 's have'} changed since it started. It didn’t change the database through WP Dock.`
                  : 'Its changes couldn’t be checked.'}
            </span>
          </div>
          <button className="btn" disabled={busy} onClick={() => setOpen(s)}>
            Review…
          </button>
        </section>
      ))}
    </>
  )
}

function FileList({ label, files, kind }: { label: string; files: string[]; kind: 'added' | 'modified' | 'deleted' }) {
  if (!files.length) return null
  return (
    <div className="ai-files">
      <h3>
        {label} <span className="muted">{files.length}</span>
      </h3>
      <ul>
        {files.map((f) => (
          <li key={f} className={kind}>
            <code>{f}</code>
          </li>
        ))}
      </ul>
    </div>
  )
}

function AiChangesDialog({
  site,
  session,
  run,
  onClose,
}: {
  site: Site
  session: AiSessionInfo
  run: Run
  onClose(): void
}) {
  const api = window.wpdock
  const [changes, setChanges] = useState<AiChanges | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    api.aiChanges(site.id, session.id).then(setChanges, (err) => setError(errMsg(err)))
  }, [api, site.id, session.id])

  const name = appName(session.client)
  const files = changes ? changes.total : 0
  const nothing = changes && !files && !session.checkpoint
  const cantPutBack = changes && files > 0 && !session.snapshot
  return (
    <Modal title={`What ${name} changed`} onClose={onClose} wide>
      <p className="small muted">
        Files in the WordPress folder added, changed or deleted since {name} started working on this site{' '}
        {when(session.startedAt)} (uploads and caches aren’t tracked). Changes made by you or other apps in that time
        are included.
      </p>
      {error && <p className="share-error">{error}</p>}
      {!changes && !error && <p className="muted">Comparing files…</p>}
      {changes && (
        <div className="ai-changes">
          {files === 0 && <p className="muted">No files changed.</p>}
          <FileList label="Changed" files={changes.modified} kind="modified" />
          <FileList label="Added" files={changes.added} kind="added" />
          <FileList label="Deleted" files={changes.deleted} kind="deleted" />
          {changes.truncated && <p className="small muted">Only the first 500 of each are shown.</p>}
          <p className="small">
            <strong>Database: </strong>
            {session.checkpoint
              ? 'saved before its first change. Undoing rolls it back, including anything else changed since.'
              : 'not changed through WP Dock, so undoing leaves it as it is.'}
          </p>
          {cantPutBack && (
            <p className="small share-error">
              This disk couldn’t keep copies of the original files, so they can’t be put back. Restore a backup instead.
            </p>
          )}
        </div>
      )}
      <div className="modal-actions">
        <button
          className="btn"
          title="Stop keeping track of this session. Its database checkpoint stays in Backups."
          onClick={() => {
            onClose()
            void run('Keep changes', () => api.dismissAiSession(site.id, session.id))
          }}
        >
          Keep changes
        </button>
        <button
          className="btn danger"
          disabled={!changes || !!nothing || !!cantPutBack}
          title="WP Dock backs up the current state first, so this can be undone from Backups."
          onClick={() => {
            onClose()
            void run('Undo AI changes', () => api.undoAiSession(site.id, session.id))
          }}
        >
          Undo all of it
        </button>
      </div>
    </Modal>
  )
}
