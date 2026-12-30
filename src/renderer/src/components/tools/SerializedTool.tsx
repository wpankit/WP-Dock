import { useEffect, useState } from 'react'
import type {
  SerializedKey,
  SerializedKind,
  SerializedRef,
  SerializedValue,
  Site,
  ToolChange,
} from '../../../../shared/types'
import { parseJson } from './json-utils'
import { Done, Note, useAction } from './site-ui'

const KINDS: { id: SerializedKind; label: string }[] = [
  { id: 'option', label: 'Option' },
  { id: 'post', label: 'Post meta' },
  { id: 'user', label: 'User meta' },
  { id: 'term', label: 'Term meta' },
  { id: 'comment', label: 'Comment meta' },
]

/**
 * T2: find an option or meta value, edit it as JSON and save it back (WordPress serializes it). A
 * second mode turns pasted serialize() text into JSON and back, without touching the site.
 */
export function SerializedTool({ site }: { site: Site }) {
  const [mode, setMode] = useState<'site' | 'convert'>('site')
  return (
    <div className="tool-body">
      <div className="segmented" role="tablist">
        <button
          role="tab"
          aria-selected={mode === 'site'}
          className={mode === 'site' ? 'on' : ''}
          onClick={() => setMode('site')}
        >
          Edit a value
        </button>
        <button
          role="tab"
          aria-selected={mode === 'convert'}
          className={mode === 'convert' ? 'on' : ''}
          onClick={() => setMode('convert')}
        >
          Convert text
        </button>
      </div>
      {mode === 'site' ? <Editor site={site} /> : <Convert site={site} />}
    </div>
  )
}

function Editor({ site }: { site: Site }) {
  const [kind, setKind] = useState<SerializedKind>('option')
  const [objectId, setObjectId] = useState('')
  const [search, setSearch] = useState('')
  const [keys, setKeys] = useState<SerializedKey[] | null>(null)
  const [ref, setRef] = useState<SerializedRef | null>(null)
  const [value, setValue] = useState<SerializedValue | null>(null)
  const [text, setText] = useState('')
  const [saved, setSaved] = useState<ToolChange | null>(null)
  const { busy, error, setError, act } = useAction()

  const needsId = kind !== 'option'
  const id = Number(objectId)
  const idOk = !needsId || (Number.isInteger(id) && id > 0)

  useEffect(() => {
    setKeys(null)
    setRef(null)
    setValue(null)
    setSaved(null)
  }, [site.id, kind])

  const find = () =>
    act('find', async () => {
      setKeys(await window.wpdock.findSerialized(site.id, { kind, search, id: needsId ? id : undefined }))
    })

  const open = (name: string) =>
    act('open', async () => {
      const r: SerializedRef = needsId ? { kind, name, id } : { kind, name }
      const v = await window.wpdock.readSerialized(site.id, r)
      setRef(r)
      setValue(v)
      setText(v.json)
      setSaved(null)
    })

  const parsed = text ? parseJson(text) : null
  const changed = value && parsed?.ok && normal(text) !== normal(value.json)

  const save = () =>
    act('save', async () => {
      if (!ref) return
      setSaved(await window.wpdock.writeSerialized(site.id, ref, text))
      const v = await window.wpdock.readSerialized(site.id, ref)
      setValue(v)
      setText(v.json)
    })

  return (
    <>
      <div className="tool-options">
        <label className="inline-field">
          Look in
          <select value={kind} onChange={(e) => setKind(e.target.value as SerializedKind)}>
            {KINDS.map((k) => (
              <option key={k.id} value={k.id}>
                {k.label}
              </option>
            ))}
          </select>
        </label>
        {needsId && (
          <label className="inline-field">
            {KINDS.find((k) => k.id === kind)?.label.replace(' meta', '')} ID
            <input
              className="id-input"
              inputMode="numeric"
              value={objectId}
              onChange={(e) => setObjectId(e.target.value.trim())}
            />
          </label>
        )}
        <input
          className="filter-input"
          placeholder={needsId ? 'Meta key contains…' : 'Option name contains…'}
          value={search}
          spellCheck={false}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && idOk && find()}
        />
        <button className="btn" disabled={!idOk || !!busy} onClick={find}>
          {busy === 'find' ? 'Looking…' : 'Find'}
        </button>
      </div>
      {error && <Note kind="error">{error}</Note>}

      <div className="ser-layout">
        {keys && (
          <ul className="ser-keys" aria-label="Matches">
            {keys.length === 0 && <li className="muted">Nothing matches.</li>}
            {keys.map((k) => (
              <li key={k.name}>
                <button className={ref?.name === k.name ? 'active' : ''} onClick={() => open(k.name)}>
                  <span className="mono">{k.name}</span>
                  <span className="muted small">
                    {k.serialized ? 'serialized · ' : ''}
                    {k.size.toLocaleString()} B
                  </span>
                </button>
              </li>
            ))}
            {keys.length >= (needsId ? 200 : 60) && (
              <li className="muted small">Showing the first {keys.length}. Narrow the search.</li>
            )}
          </ul>
        )}
        {value && ref && (
          <div className="ser-editor">
            <div className="ser-editor-head">
              <strong className="mono">{ref.name}</strong>
              <span className="muted small">
                {value.serialized ? 'PHP serialized' : 'Plain value'}
                {value.rows > 1 && ` · ${value.rows} rows share this key; all are replaced`}
              </span>
            </div>
            {value.hasObjects && (
              <Note kind="warn">
                This value holds PHP objects. They can't be rebuilt from JSON, so it can be read here but not saved.
              </Note>
            )}
            <textarea
              className="code-area"
              value={text}
              spellCheck={false}
              readOnly={value.hasObjects}
              onChange={(e) => {
                setText(e.target.value)
                setError(null)
              }}
            />
            <div className="tool-actions">
              <span className={`tool-status ${parsed?.ok ? 'good' : 'bad'}`}>
                {parsed?.ok ? '✓ Valid JSON' : parsed ? `✕ ${parsed.error.message}` : ''}
              </span>
              <span className="spacer" />
              <button className="btn" disabled={!changed || !!busy} onClick={() => setText(value.json)}>
                Discard changes
              </button>
              <button className="btn primary" disabled={!changed || value.hasObjects || !!busy} onClick={save}>
                {busy === 'save' ? 'Saving…' : 'Save'}
              </button>
            </div>
            {saved && <Done site={site} message={saved.message + '.'} checkpoint={saved.checkpoint} />}
            <details className="ser-raw">
              <summary>Stored value</summary>
              <pre className="mono">{value.raw}</pre>
            </details>
          </div>
        )}
      </div>
    </>
  )
}

function Convert({ site }: { site: Site }) {
  const [input, setInput] = useState('')
  const [output, setOutput] = useState('')
  const { busy, error, act } = useAction()
  const looksSerialized = /^\s*(a|O|s|i|d|b|N):/.test(input)
  const run = (mode: 'decode' | 'encode') =>
    act(mode, async () => setOutput(await window.wpdock.convertSerialized(site.id, mode, input)))

  return (
    <>
      <p className="muted small">Uses the site's PHP. Nothing is read from or written to the site.</p>
      <div className="tool-panes">
        <div className="tool-pane">
          <div className="tool-pane-head">Input</div>
          <textarea
            className="code-area wrap"
            value={input}
            spellCheck={false}
            placeholder={'a:1:{s:4:"site";s:7:"WP Dock";}   or   {"site": "WP Dock"}'}
            onChange={(e) => setInput(e.target.value)}
          />
        </div>
        <div className="tool-pane">
          <div className="tool-pane-head">
            Output
            {output && (
              <button className="btn small" onClick={() => navigator.clipboard.writeText(output)}>
                Copy
              </button>
            )}
          </div>
          <textarea className="code-area wrap" value={output} readOnly spellCheck={false} />
        </div>
      </div>
      <div className="tool-actions">
        <button
          className={`btn ${looksSerialized ? 'primary' : ''}`}
          disabled={!input || !!busy}
          onClick={() => run('decode')}
        >
          Serialized → JSON
        </button>
        <button
          className={`btn ${!looksSerialized && input ? 'primary' : ''}`}
          disabled={!input || !!busy}
          onClick={() => run('encode')}
        >
          JSON → Serialized
        </button>
      </div>
      {error && <Note kind="error">{error}</Note>}
    </>
  )
}

const normal = (s: string) => {
  try {
    return JSON.stringify(JSON.parse(s))
  } catch {
    return s
  }
}
