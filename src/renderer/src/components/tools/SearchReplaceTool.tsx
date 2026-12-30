import { useEffect, useState } from 'react'
import type { SearchReplaceInput, SearchReplaceReport, Site } from '../../../../shared/types'
import { Done, Note, useAction } from './site-ui'

/** T1: preview a search & replace across the site's database, then apply it with a checkpoint first. */
export function SearchReplaceTool({ site, siteUrl }: { site: Site; siteUrl: string }) {
  const [search, setSearch] = useState('')
  const [replace, setReplace] = useState('')
  const [regex, setRegex] = useState(false)
  const [escaped, setEscaped] = useState(true)
  const [allTables, setAllTables] = useState(false)
  const [skipGuid, setSkipGuid] = useState(true)
  const [preview, setPreview] = useState<{ key: string; report: SearchReplaceReport } | null>(null)
  const [applied, setApplied] = useState<SearchReplaceReport | null>(null)
  const { busy, error, act } = useAction()

  const input: SearchReplaceInput = { search, replace, apply: false, regex, escaped, allTables, skipGuid }
  const key = JSON.stringify(input)
  const fresh = preview?.key === key ? preview.report : null

  // A new site means a new database: nothing from the old one applies.
  useEffect(() => {
    setPreview(null)
    setApplied(null)
  }, [site.id])

  const runPreview = () =>
    act('preview', async () => {
      setApplied(null)
      const report = await window.wpdock.searchReplace(site.id, input)
      setPreview({ key, report })
    })

  const apply = () =>
    act('apply', async () => {
      const report = await window.wpdock.searchReplace(site.id, { ...input, apply: true })
      setApplied(report)
      setPreview(null)
    })

  return (
    <div className="tool-body">
      <div className="sr-fields">
        <label className="field">
          <span>Search for</span>
          <input
            className="mono"
            value={search}
            spellCheck={false}
            placeholder={siteUrl}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && search && runPreview()}
          />
        </label>
        <label className="field">
          <span>Replace with</span>
          <input
            className="mono"
            value={replace}
            spellCheck={false}
            placeholder="https://example.com"
            onChange={(e) => setReplace(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && search && runPreview()}
          />
        </label>
      </div>
      <div className="tool-options">
        <label className="inline-check">
          <input type="checkbox" checked={escaped} disabled={regex} onChange={(e) => setEscaped(e.target.checked)} />
          Also the escaped form (<code>https:\/\/</code>, used in blocks and JSON)
        </label>
        <label className="inline-check">
          <input type="checkbox" checked={skipGuid} onChange={(e) => setSkipGuid(e.target.checked)} />
          Leave post GUIDs alone
        </label>
        <label className="inline-check">
          <input type="checkbox" checked={regex} onChange={(e) => setRegex(e.target.checked)} />
          Regular expression
        </label>
        <label className="inline-check">
          <input type="checkbox" checked={allTables} onChange={(e) => setAllTables(e.target.checked)} />
          Every table, not only ones with the site's table prefix
        </label>
      </div>
      <div className="tool-actions">
        <button className="btn" disabled={!search || !!busy} onClick={runPreview}>
          {busy === 'preview' ? 'Checking…' : 'Preview changes'}
        </button>
        <button
          className="btn primary"
          disabled={!fresh || fresh.total === 0 || !!busy}
          title={fresh ? undefined : 'Preview first, so you can see what will change'}
          onClick={apply}
        >
          {busy === 'apply'
            ? 'Replacing…'
            : fresh && fresh.total > 0
              ? `Replace ${fresh.total.toLocaleString()}`
              : 'Replace'}
        </button>
        <span className="muted small">Nothing changes until you press Replace. A checkpoint is saved first.</span>
      </div>

      {error && <Note kind="error">{error}</Note>}
      {applied && (
        <Done
          site={site}
          checkpoint={applied.checkpoint}
          message={`Made ${applied.total.toLocaleString()} replacement${applied.total === 1 ? '' : 's'} in ${applied.rows.length} column${applied.rows.length === 1 ? '' : 's'}.`}
        />
      )}
      {preview && !fresh && !busy && (
        <Note>The settings changed since this preview. Preview again before replacing.</Note>
      )}
      {preview && <Report report={preview.report} />}
    </div>
  )
}

function Report({ report }: { report: SearchReplaceReport }) {
  if (report.total === 0) return <Note>No matches. Nothing would change.</Note>
  return (
    <div className="sr-report">
      <h3>
        {report.total.toLocaleString()} replacement{report.total === 1 ? '' : 's'} in {report.rows.length} column
        {report.rows.length === 1 ? '' : 's'}
      </h3>
      <table className="table sr-table">
        <thead>
          <tr>
            <th>Table</th>
            <th>Column</th>
            <th className="num">Changes</th>
            <th title="PHP: values were unserialized first, so serialized data stays valid">How</th>
          </tr>
        </thead>
        <tbody>
          {report.rows.map((r) => (
            <tr key={`${r.table}.${r.column}`}>
              <td className="mono">{r.table}</td>
              <td className="mono">{r.column}</td>
              <td className="num">{r.count.toLocaleString()}</td>
              <td className="muted">{r.type === 'PHP' ? 'Serialized-safe' : 'Plain text'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {report.samples.length > 0 && (
        <>
          <h3>Examples</h3>
          <ul className="sr-samples">
            {report.samples.map((s, i) => (
              <li key={i}>
                <div className="muted small mono">{s.where.replace(/:(\S+)$/, ' · row $1')}</div>
                <div className="diff del mono">{s.before}</div>
                <div className="diff add mono">{s.after}</div>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}
