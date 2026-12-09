import { useState } from 'react'
import type { LiveInfo, Site } from '../../../shared/types'
import type { Run } from '../App'
import { Modal } from './common'
import { LiveFields, liveDraft, toConnection } from './LiveFields'

/** Replace a site's database and/or files with its live copy's, over SSH. */
export function PullDialog({ site, run, onClose }: { site: Site; run: Run; onClose(): void }) {
  const [draft, setDraft] = useState(liveDraft(site.live))
  const [info, setInfo] = useState<LiveInfo | null>(null)
  const [database, setDatabase] = useState(true)
  const [files, setFiles] = useState(true)
  const [uploads, setUploads] = useState(true)
  const [backupFirst, setBackupFirst] = useState(true)

  const what = database && files ? 'database and files' : database ? 'database' : 'files'
  return (
    <Modal title="Pull from the live site" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const live = toConnection(draft)
          onClose()
          void run('Pull', () => window.wpdock.pullSite(site.id, live, { database, files, uploads, backupFirst }))
        }}
      >
        <LiveFields value={draft} onChange={setDraft} info={info} onChecked={setInfo} />
        <div className="check-grid">
          <label className="check-row">
            <input type="checkbox" checked={database} onChange={(e) => setDatabase(e.target.checked)} />
            <span>
              Database
              <small>Replaces this site’s database. The URLs are rewritten to this site’s.</small>
            </span>
          </label>
          <label className="check-row">
            <input type="checkbox" checked={files} onChange={(e) => setFiles(e.target.checked)} />
            <span>
              Files
              <small>WordPress, plugins and themes. wp-config.php and files only here are kept.</small>
            </span>
          </label>
          <label className="check-row">
            <input type="checkbox" checked={uploads} disabled={!files} onChange={(e) => setUploads(e.target.checked)} />
            <span>
              Uploads
              <small>
                wp-content/uploads
                {info?.uploadsBytes ? ` (${Math.round(info.uploadsBytes / 1024 ** 2).toLocaleString()} MB)` : ''}. Only
                new and changed files are copied.
              </small>
            </span>
          </label>
          <label className="check-row">
            <input type="checkbox" checked={backupFirst} onChange={(e) => setBackupFirst(e.target.checked)} />
            <span>
              Back up this site first
              <small>So you can restore it from the Backups tab.</small>
            </span>
          </label>
        </div>
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!info || (!database && !files)}>
            Pull {what}
          </button>
        </div>
      </form>
    </Modal>
  )
}
