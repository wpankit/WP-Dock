import { useState } from 'react'
import type { AppState, LiveInfo, WpressInfo } from '../../../shared/types'
import { EnvFields, Modal, defaultEnv, errMsg, formatBytes, slugPreview, hostSuffix } from './common'
import { LiveFields, liveDraft, toConnection } from './LiveFields'

interface Props {
  state: AppState
  onClose(): void
  onCreated(id: string): void
}

const base = (p: string) => p.split('/').pop()
const isWpress = (p: string) => /\.wpress$/i.test(p)

/** A name for the new site: the backup's own host (without www. or a local-only suffix), or the file name without its date stamp. */
function suggestName(file: string, homeUrl = ''): string {
  try {
    if (homeUrl) return new URL(homeUrl).hostname.replace(/^www\./, '').replace(/\.(local|test|localhost)$/, '')
  } catch {
    // fall through to the file name
  }
  return (base(file) ?? '')
    .replace(/\.(zip|wpress)$/i, '')
    .replace(/-\d{8}-\d{6}-[a-z0-9]+$/i, '')
    .replace(/[-_]+/g, ' ')
}

export function ImportDialog({ state, onClose, onCreated }: Props) {
  const [source, setSource] = useState<'file' | 'live'>('file')
  const [live, setLive] = useState(liveDraft())
  const [liveInfo, setLiveInfo] = useState<LiveInfo | null>(null)
  const [uploads, setUploads] = useState(true)
  const [name, setName] = useState('')
  const [env, setEnv] = useState(defaultEnv(state))
  const [zipPath, setZip] = useState('')
  const [sqlPath, setSql] = useState('')
  const [wpress, setWpress] = useState<WpressInfo | null>(null)
  const [reading, setReading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const pick = async (kind: 'zip' | 'sql') => {
    const file = await window.wpdock.pickFile(kind)
    if (!file) return
    if (kind === 'sql') return setSql(file)
    setZip(file)
    setWpress(null)
    setError(null)
    if (!isWpress(file)) {
      if (!name) setName(suggestName(file))
      return
    }
    setSql('')
    setReading(true)
    try {
      const info = await window.wpdock.inspectWpress(file)
      setWpress(info)
      setEnv((e) => ({ ...e, ...info.suggested }))
      if (!name) setName(suggestName(file, info.homeUrl))
      if (info.problem) setError(info.problem)
    } catch (err) {
      setError(errMsg(err))
    } finally {
      setReading(false)
    }
  }

  const from = wpress
    ? [
        wpress.homeUrl && `From ${wpress.homeUrl.replace(/^https?:\/\//, '')}`,
        wpress.wpVersion && `WordPress ${wpress.wpVersion}`,
        wpress.phpVersion && `PHP ${wpress.phpVersion}`,
        `${wpress.files.toLocaleString()} files (${formatBytes(wpress.bytes)})`,
      ]
        .filter(Boolean)
        .join(' · ')
    : ''
  const blocked = source === 'file' ? !zipPath || !!wpress?.problem || reading : !liveInfo

  const onLiveChecked = (info: LiveInfo | null) => {
    setLiveInfo(info)
    if (!info) return
    setEnv((e) => ({ ...e, ...info.suggested }))
    if (!name && info.homeUrl) setName(suggestName('', info.homeUrl))
  }

  const submit = async () => {
    setSubmitting(true)
    setError(null)
    try {
      if (source === 'live') {
        onCreated(await window.wpdock.pullNewSite({ name, ...env, live: toConnection(live), uploads }))
        return
      }
      const sql = isWpress(zipPath) ? undefined : sqlPath || undefined
      onCreated(await window.wpdock.importSite({ name, zipPath, sqlPath: sql, ...env }))
    } catch (err) {
      setError(errMsg(err))
      setSubmitting(false)
    }
  }

  return (
    <Modal title="Import a site" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <div className="segmented import-source" role="tablist">
          {(
            [
              ['file', 'Backup file'],
              ['live', 'Live site (SSH)'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={source === id}
              className={source === id ? 'active' : ''}
              onClick={() => {
                setSource(id)
                setError(null)
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {source === 'live' ? (
          <>
            <LiveFields value={live} onChange={setLive} info={liveInfo} onChecked={onLiveChecked} />
            <label className="check-row import-uploads">
              <input type="checkbox" checked={uploads} onChange={(e) => setUploads(e.target.checked)} />
              <span>
                Copy uploads
                <small>
                  wp-content/uploads
                  {liveInfo?.uploadsBytes ? ` (${formatBytes(liveInfo.uploadsBytes)})` : ''}. Leave it out for a quicker
                  copy without media.
                </small>
              </span>
            </label>
          </>
        ) : (
          <div className="grid2">
            <div className="field">
              <span>Site files</span>
              <button type="button" className="file-pick" onClick={() => pick('zip')}>
                {zipPath ? base(zipPath) : 'Choose .zip or .wpress…'}
              </button>
              <small>
                {reading
                  ? 'Reading the backup…'
                  : from ||
                    'A .zip of a WordPress folder, just wp-content, or a WP Dock / Local export; or an All-in-One WP Migration backup (.wpress).'}
              </small>
            </div>
            {!isWpress(zipPath) && (
              <div className="field">
                <span>Database dump</span>
                <button type="button" className="file-pick" onClick={() => pick('sql')}>
                  {sqlPath ? base(sqlPath) : 'Choose .sql or .sql.gz…'}
                </button>
                <small>Optional when the .zip already contains one.</small>
              </div>
            )}
          </div>
        )}
        <label className="field">
          <span>Site name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Client site" />
          <small>
            {slugPreview(name)}
            {hostSuffix(state)}
          </small>
        </label>
        <EnvFields env={state.env} value={env} onChange={setEnv} />
        {error && <div className="banner error">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!name.trim() || blocked || submitting}>
            {source === 'live' ? 'Copy site' : 'Import site'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
