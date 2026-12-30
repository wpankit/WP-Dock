import { useDeferredValue, useMemo, useRef, useState, type DragEvent } from 'react'
import { CopyButton, formatBytes } from '../common'
import { csvToJson, formatJson, jsonToCsv, minifyJson, parseJson, type Indent } from './json-utils'

/** Exact bytes for small text (the app's formatBytes starts at 1 KB, which reads oddly for a snippet). */
const sizeOf = (text: string) => {
  const b = new Blob([text]).size
  return b < 1024 ? `${b} byte${b === 1 ? '' : 's'}` : formatBytes(b)
}

type Source = 'json' | 'csv'
type Action = 'format' | 'minify' | 'csv'

const SAMPLE =
  '{"site":"acme-store.localhost","php":"8.3","plugins":[{"slug":"woocommerce","active":true},{"slug":"query-monitor","active":false}]}'

/** E1: format, validate, minify, and convert JSON to and from CSV. Runs in the window, nothing is sent anywhere. */
export function JsonTool() {
  const [input, setInput] = useState('')
  const [source, setSource] = useState<Source>('json')
  const [action, setAction] = useState<Action>('format')
  const [indent, setIndent] = useState<Indent>('2')
  const [sortKeys, setSortKeys] = useState(false)
  const [detectTypes, setDetectTypes] = useState(true)
  const [dropping, setDropping] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const text = useDeferredValue(input)

  const result = useMemo(() => {
    if (!text.trim()) return null
    if (source === 'csv') {
      try {
        const rows = csvToJson(text, detectTypes)
        return { ok: true as const, output: formatJson(rows, indent, sortKeys), summary: `${rows.length} rows` }
      } catch (err) {
        return { ok: false as const, error: { message: String(err) } }
      }
    }
    const parsed = parseJson(text)
    if (!parsed.ok) return parsed
    const v = parsed.value
    const summary = Array.isArray(v)
      ? `Array of ${v.length}`
      : v && typeof v === 'object'
        ? `Object with ${Object.keys(v).length} key${Object.keys(v).length === 1 ? '' : 's'}`
        : typeof v
    let output: string
    try {
      output =
        action === 'csv'
          ? jsonToCsv(v)
          : action === 'minify'
            ? minifyJson(v, sortKeys)
            : formatJson(v, indent, sortKeys)
    } catch (err) {
      return { ok: false as const, error: { message: String(err) } }
    }
    return { ok: true as const, output, summary }
  }, [text, source, action, indent, sortKeys, detectTypes])

  const output = result?.ok ? result.output : ''
  const outIsCsv = source === 'json' && action === 'csv'

  const load = (content: string, name?: string) => {
    setInput(content)
    const csv = name ? /\.(csv|tsv)$/i.test(name) : !/^\s*[[{"]/.test(content) && /[,;\t]/.test(content.split('\n')[0])
    setSource(csv ? 'csv' : 'json')
  }

  const openFile = async (file: File) => load(await file.text(), file.name)

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDropping(false)
    const file = e.dataTransfer.files[0]
    if (file) void openFile(file)
    else load(e.dataTransfer.getData('text/plain'))
  }

  const showError = () => {
    if (result && !result.ok && result.error.offset !== undefined && inputRef.current) {
      const el = inputRef.current
      el.focus()
      el.setSelectionRange(result.error.offset, Math.min(result.error.offset + 1, input.length))
    }
  }

  const save = () => {
    const blob = new Blob([output], { type: outIsCsv ? 'text/csv' : 'application/json' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = outIsCsv ? 'data.csv' : 'data.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }

  return (
    <div className="json-tool">
      <div className="tool-options">
        <div className="segmented" role="group" aria-label="Input is">
          <span className="seg-label">Input</span>
          <button className={source === 'json' ? 'on' : ''} onClick={() => setSource('json')}>
            JSON
          </button>
          <button className={source === 'csv' ? 'on' : ''} onClick={() => setSource('csv')}>
            CSV
          </button>
        </div>
        {source === 'json' && (
          <div className="segmented" role="group" aria-label="Output">
            <span className="seg-label">Output</span>
            {(
              [
                ['format', 'Formatted'],
                ['minify', 'Minified'],
                ['csv', 'CSV'],
              ] as const
            ).map(([id, label]) => (
              <button key={id} className={action === id ? 'on' : ''} onClick={() => setAction(id)}>
                {label}
              </button>
            ))}
          </div>
        )}
        {!outIsCsv && action !== 'minify' && (
          <label className="inline-field">
            Indent
            <select value={indent} onChange={(e) => setIndent(e.target.value as Indent)}>
              <option value="2">2 spaces</option>
              <option value="4">4 spaces</option>
              <option value="tab">Tabs</option>
            </select>
          </label>
        )}
        {!outIsCsv && (
          <label className="inline-check">
            <input type="checkbox" checked={sortKeys} onChange={(e) => setSortKeys(e.target.checked)} />
            Sort keys
          </label>
        )}
        {source === 'csv' && (
          <label className="inline-check" title="Turn 42, true, false and null into JSON values instead of text">
            <input type="checkbox" checked={detectTypes} onChange={(e) => setDetectTypes(e.target.checked)} />
            Detect numbers and true/false
          </label>
        )}
      </div>

      <div className="tool-panes">
        <section className={`tool-pane ${dropping ? 'dropping' : ''}`}>
          <div className="tool-pane-head">
            <strong>{source === 'csv' ? 'CSV' : 'JSON'}</strong>
            <div className="row-tight">
              <button className="btn small" onClick={() => fileRef.current?.click()}>
                Open file…
              </button>
              <button
                className="btn small"
                onClick={() => void navigator.clipboard.readText().then((t) => t && load(t))}
              >
                Paste
              </button>
              {input ? (
                <button className="btn small" onClick={() => setInput('')}>
                  Clear
                </button>
              ) : (
                <button className="btn small" onClick={() => load(SAMPLE)}>
                  Try a sample
                </button>
              )}
            </div>
            <input
              ref={fileRef}
              type="file"
              accept=".json,.csv,.tsv,.txt,application/json,text/csv"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) void openFile(f)
                e.target.value = ''
              }}
            />
          </div>
          <textarea
            ref={inputRef}
            className="code-area wrap"
            spellCheck={false}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onDragOver={(e) => {
              e.preventDefault()
              setDropping(true)
            }}
            onDragLeave={() => setDropping(false)}
            onDrop={onDrop}
            placeholder={
              source === 'csv'
                ? 'Paste CSV here, or drop a .csv file. The first row names the keys.'
                : 'Paste JSON here, or drop a .json file.'
            }
            aria-label="Input"
          />
          <div className={`tool-status ${result && !result.ok ? 'bad' : result ? 'good' : ''}`} role="status">
            {!result && <span className="muted">{sizeOf(input)}</span>}
            {result?.ok && (
              <span>
                ✓ Valid {source === 'csv' ? 'CSV' : 'JSON'} · {result.summary} · {sizeOf(input)}
              </span>
            )}
            {result && !result.ok && (
              <>
                <span>
                  {result.error.line !== undefined && (
                    <strong>
                      Line {result.error.line}, column {result.error.column}:{' '}
                    </strong>
                  )}
                  {result.error.message}
                </span>
                {result.error.offset !== undefined && (
                  <button className="link" onClick={showError}>
                    Show
                  </button>
                )}
              </>
            )}
          </div>
        </section>

        <section className="tool-pane">
          <div className="tool-pane-head">
            <strong>{outIsCsv ? 'CSV' : 'JSON'}</strong>
            <div className="row-tight">
              {output && <CopyButton value={output} label="output" />}
              <button className="btn small" disabled={!output} onClick={save}>
                Save…
              </button>
              <button
                className="btn small"
                disabled={!output}
                title="Work on the output next"
                onClick={() => load(output, outIsCsv ? 'output.csv' : 'output.json')}
              >
                Use as input
              </button>
            </div>
          </div>
          <textarea className="code-area" readOnly spellCheck={false} value={output} aria-label="Output" />
          <div className="tool-status" role="status">
            <span className="muted">{output ? sizeOf(output) : 'Output appears here'}</span>
          </div>
        </section>
      </div>
    </div>
  )
}
