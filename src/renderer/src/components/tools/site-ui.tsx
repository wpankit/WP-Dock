import { useCallback, useState, type ReactNode } from 'react'
import type { Site } from '../../../../shared/types'
import { errMsg } from '../common'

/** A message under a tool's controls. */
export function Note({ kind = 'info', children }: { kind?: 'info' | 'ok' | 'warn' | 'error'; children: ReactNode }) {
  return (
    <div className={`tool-note ${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      {children}
    </div>
  )
}

/** "Saved. A checkpoint was taken first." with an Undo that rolls the database back (it asks first). */
export function Done({ site, message, checkpoint }: { site: Site; message: string; checkpoint?: string }) {
  const [undone, setUndone] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  if (undone) return <Note kind="info">The database was rolled back to the checkpoint.</Note>
  return (
    <Note kind="ok">
      <span>
        {message}
        {checkpoint && ' A database checkpoint was saved first, so this can be undone.'}
        {err && <strong className="note-err"> {err}</strong>}
      </span>
      {checkpoint && (
        <button
          className="btn small"
          onClick={() =>
            window.wpdock
              .restoreBackup(site.id, checkpoint)
              .then((ok) => ok && setUndone(true))
              .catch((e) => setErr(errMsg(e)))
          }
        >
          Undo
        </button>
      )}
    </Note>
  )
}

/** Runs one action at a time, with its error kept for display. */
export function useAction() {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const act = useCallback(async <T,>(label: string, fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(label)
    setError(null)
    try {
      return await fn()
    } catch (e) {
      setError(errMsg(e))
      return undefined
    } finally {
      setBusy(null)
    }
  }, [])
  return { busy, error, setError, act }
}

/** For a site tool opened with no site chosen yet. */
export function PickSite() {
  return <div className="tools-none">Choose a site above to use this tool.</div>
}
