/** The JSON tool's logic, kept free of React so it is easy to test. */

export type Indent = '2' | '4' | 'tab'

export interface ParseError {
  message: string
  /** 0-based offset into the text, when the parser said where. */
  offset?: number
  line?: number
  column?: number
}

export type ParseResult = { ok: true; value: unknown } | { ok: false; error: ParseError }

/** Parses JSON and, on failure, says where (line and column, 1-based) in words people can act on. */
export function parseJson(text: string): ParseResult {
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err)
    // V8: "… in JSON at position 42 (line 3 column 5)" or "… at position 42".
    const pos = /at position (\d+)/.exec(raw)
    let offset = pos ? Number(pos[1]) : undefined
    if (offset === undefined && /Unexpected end of JSON input/.test(raw)) offset = text.length
    const message = raw
      .replace(/^JSON\.parse: /, '')
      // "Unexpected token 'a', "abc" is not valid JSON": the quoted input adds nothing.
      .replace(/, ".*" is not valid JSON$/s, '')
      .replace(/( in JSON)? at position \d+.*$/, '')
      .replace(/ \(line \d+ column \d+\)$/, '')
    if (offset === undefined) return { ok: false, error: { message } }
    const before = text.slice(0, offset)
    const line = before.split('\n').length
    const column = offset - before.lastIndexOf('\n')
    return { ok: false, error: { message, offset, line, column } }
  }
}

function sortDeep(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortDeep)
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {}
    for (const k of Object.keys(v).sort((a, b) => a.localeCompare(b)))
      out[k] = sortDeep((v as Record<string, unknown>)[k])
    return out
  }
  return v
}

export function formatJson(value: unknown, indent: Indent, sortKeys: boolean): string {
  return JSON.stringify(sortKeys ? sortDeep(value) : value, null, indent === 'tab' ? '\t' : Number(indent))
}

export function minifyJson(value: unknown, sortKeys: boolean): string {
  return JSON.stringify(sortKeys ? sortDeep(value) : value)
}

// ---- CSV ---------------------------------------------------------------------------------------------

/** Nested objects become dot-separated columns; arrays inside a row stay as JSON text. */
function flatten(v: unknown, prefix: string, out: Record<string, unknown>) {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const entries = Object.entries(v)
    if (!entries.length && prefix) out[prefix] = '{}'
    for (const [k, inner] of entries) flatten(inner, prefix ? `${prefix}.${k}` : k, out)
  } else {
    out[prefix || 'value'] = v
  }
}

function cell(v: unknown): string {
  if (v === null || v === undefined) return ''
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v)
  return /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** JSON → CSV. Takes an array of objects (one row each), an array of arrays, or one object. */
export function jsonToCsv(value: unknown): string {
  const rows = Array.isArray(value) ? value : [value]
  if (!rows.length) return ''
  if (rows.every(Array.isArray)) return (rows as unknown[][]).map((r) => r.map(cell).join(',')).join('\r\n')
  const flat = rows.map((r) => {
    const out: Record<string, unknown> = {}
    flatten(r, '', out)
    return out
  })
  const headers: string[] = []
  const seen = new Set<string>()
  for (const r of flat)
    for (const k of Object.keys(r))
      if (!seen.has(k)) {
        seen.add(k)
        headers.push(k)
      }
  return [headers.map(cell).join(','), ...flat.map((r) => headers.map((h) => cell(r[h])).join(','))].join('\r\n')
}

/** Comma, semicolon or tab: whichever appears most in the first line, outside quotes. */
export function detectDelimiter(text: string): string {
  const first = text.split(/\r?\n/, 1)[0].replace(/"[^"]*"/g, '')
  const counts = [',', ';', '\t'].map((d) => [d, first.split(d).length - 1] as const)
  counts.sort((a, b) => b[1] - a[1])
  return counts[0][1] > 0 ? counts[0][0] : ','
}

/** RFC 4180 parsing: quoted fields may hold the delimiter, quotes ("") and line breaks. */
export function parseCsv(text: string, delimiter = detectDelimiter(text)): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  const src = text.replace(/^\uFEFF/, '')
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"'
          i++
        } else quoted = false
      } else field += ch
    } else if (ch === '"' && field === '') quoted = true
    else if (ch === delimiter) {
      row.push(field)
      field = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else field += ch
  }
  if (field !== '' || row.length) {
    row.push(field)
    rows.push(row)
  }
  return rows.filter((r) => r.length > 1 || r[0] !== '')
}

function typed(s: string): unknown {
  if (s === '') return null
  if (s === 'true') return true
  if (s === 'false') return false
  if (s === 'null') return null
  if (/^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/.test(s) && Number.isFinite(Number(s))) {
    // Keep long digit strings (IDs, phone numbers) as text: a number would lose digits.
    if (/^-?\d{16,}$/.test(s)) return s
    return Number(s)
  }
  return s
}

/** CSV → JSON: the first row names the keys, and each later row becomes an object. */
export function csvToJson(text: string, detectTypes: boolean): Record<string, unknown>[] {
  const [head, ...body] = parseCsv(text)
  if (!head) return []
  const keys = head.map((h, i) => h.trim() || `column${i + 1}`)
  return body.map((r) => {
    const o: Record<string, unknown> = {}
    keys.forEach((k, i) => {
      const v = r[i] ?? ''
      o[k] = detectTypes ? typed(v) : v
    })
    return o
  })
}
