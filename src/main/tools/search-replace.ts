import type {
  SearchReplaceInput,
  SearchReplaceReport,
  SearchReplaceRow,
  SearchReplaceSample,
  Site,
} from '../../shared/types'
import type { SiteManager } from '../sites'
import type { Task } from '../tasks'
import { onSite, toolCheckpoint, wpOk } from './common'

/**
 * T1: search & replace across a site's database with `wp search-replace`, which unserializes PHP
 * values before replacing (so string lengths stay right). A dry run reports what would change, with
 * samples; applying saves a database checkpoint first.
 */

const MAX_SAMPLES = 40
const TIMEOUT = 15 * 60 * 1000

function check(input: SearchReplaceInput): SearchReplaceInput {
  const search = String(input?.search ?? '')
  const replace = String(input?.replace ?? '')
  if (!search) throw new Error('Enter the text to search for')
  if (search.length > 2000 || replace.length > 2000)
    throw new Error('Search and replace text are limited to 2,000 characters')
  if (search === replace) throw new Error('The replacement is the same as the search text')
  return {
    search,
    replace,
    apply: !!input.apply,
    regex: !!input.regex,
    escaped: !!input.escaped,
    allTables: !!input.allTables,
    skipGuid: input.skipGuid !== false,
  }
}

/** `Table\tColumn\tReplacements\tType` and its rows, as WP-CLI prints them when not on a terminal. */
export function parseReport(stdout: string): SearchReplaceRow[] {
  const lines = stdout.split('\n')
  const start = lines.findIndex((l) => /^Table\tColumn\tReplacements\tType\s*$/.test(l))
  if (start < 0) return []
  const rows: SearchReplaceRow[] = []
  for (const line of lines.slice(start + 1)) {
    const cells = line.split('\t')
    if (cells.length !== 4 || !/^\d+$/.test(cells[2])) break
    rows.push({ table: cells[0], column: cells[1], count: Number(cells[2]), type: cells[3].trim() })
  }
  return rows
}

/** `--log` blocks: "table.column:row", then "< before" and "> after". */
export function parseSamples(stdout: string, max = MAX_SAMPLES): SearchReplaceSample[] {
  const out: SearchReplaceSample[] = []
  const lines = stdout.split('\n')
  for (let i = 0; i < lines.length - 2 && out.length < max; i++) {
    if (!/^[\w$.-]+\.[\w$-]+:\S+$/.test(lines[i])) continue
    if (!lines[i + 1].startsWith('< ') || !lines[i + 2].startsWith('> ')) continue
    out.push({ where: lines[i], before: lines[i + 1].slice(2), after: lines[i + 2].slice(2) })
    i += 2
  }
  return out
}

/**
 * In a dry run WP-CLI's summary counts every row its SQL LIKE matched, which can include a row the
 * replace then leaves alone (a JSON value matching only through its escaped `\/`). The log lists only
 * rows that really change, so the preview counts those, one per row, as an apply reports them.
 */
export function rowsFromLog(stdout: string): SearchReplaceRow[] {
  const types = new Map(parseReport(stdout).map((r) => [`${r.table}.${r.column}`, r.type]))
  const counts = new Map<string, number>()
  for (const s of parseSamples(stdout, Infinity)) {
    const key = s.where.replace(/:[^:]*$/, '')
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return [...counts].map(([key, count]) => {
    const dot = key.lastIndexOf('.')
    return { table: key.slice(0, dot), column: key.slice(dot + 1), count, type: types.get(key) ?? 'SQL' }
  })
}

function merge(a: SearchReplaceRow[], b: SearchReplaceRow[]): SearchReplaceRow[] {
  const map = new Map(a.map((r) => [`${r.table}.${r.column}`, { ...r }]))
  for (const r of b) {
    const k = `${r.table}.${r.column}`
    const known = map.get(k)
    if (known) known.count += r.count
    else map.set(k, { ...r })
  }
  return [...map.values()].sort((x, y) => y.count - x.count)
}

/** The passes to run: the text as typed, plus its JSON-escaped form (`\/`) when asked and it differs. */
function passes(i: SearchReplaceInput): [string, string][] {
  const list: [string, string][] = [[i.search, i.replace]]
  if (i.escaped && !i.regex && i.search.includes('/')) {
    list.push([i.search.replace(/\//g, '\\/'), i.replace.replace(/\//g, '\\/')])
  }
  return list
}

async function runPasses(site: Site, i: SearchReplaceInput, dry: boolean, task?: Task) {
  let rows: SearchReplaceRow[] = []
  let samples: SearchReplaceSample[] = []
  for (const [search, replace] of passes(i)) {
    const opts = [
      '--report-changed-only',
      i.allTables ? '--all-tables' : '--all-tables-with-prefix',
      ...(i.skipGuid ? ['--skip-columns=guid'] : []),
      ...(i.regex ? ['--regex'] : []),
      ...(dry ? ['--dry-run', '--log', '--before_context=40', '--after_context=40'] : []),
    ]
    task?.log(`Replacing ${JSON.stringify(search)}…`)
    const res = await wpOk(site, ['search-replace'], { opts, args: [search, replace], timeoutMs: TIMEOUT })
    rows = merge(rows, dry ? rowsFromLog(res.stdout) : parseReport(res.stdout))
    if (dry) samples = [...samples, ...parseSamples(res.stdout, MAX_SAMPLES - samples.length)]
  }
  return { rows, samples, total: rows.reduce((n, r) => n + r.count, 0) }
}

export function searchReplace(m: SiteManager, id: string, raw: SearchReplaceInput): Promise<SearchReplaceReport> {
  const input = check(raw)
  if (!input.apply) {
    return onSite(m, id, async (site) => ({ applied: false, ...(await runPasses(site, input, true)) }))
  }
  return onSite(m, id, (site) =>
    m.tasks.run(id, 'Search & replace', async (task) => {
      const checkpoint = await toolCheckpoint(m, site, 'Before search & replace', task)
      const result = await runPasses(site, input, false, task)
      await wpOk(site, ['cache', 'flush'], { task }).catch(() => {})
      task.log(`${result.total} replacement${result.total === 1 ? '' : 's'} made`)
      return { applied: true, ...result, samples: [], checkpoint }
    }),
  )
}
