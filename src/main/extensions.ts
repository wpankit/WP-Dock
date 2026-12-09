import type { Extension, ExtensionRef, ExtensionUpdateResult, Site, SiteExtensions } from '../shared/types'
import { wpCli } from './services/php'
import { writeBackup } from './site-ops'
import type { SiteManager } from './sites'
import type { Task } from './tasks'

/**
 * Plugins and themes: list them with their available updates, update them, and switch them on or off,
 * all through WP-CLI. The last list per site is kept in memory, and its update counts go into the app
 * state so the site header can show them.
 */

/** After a site starts, check for updates in the background if the last check is older than this. */
const RECHECK_MS = 6 * 60 * 60 * 1000

/** WP-CLI names: a folder or file slug. Never starts with "-", so it can't be read as an option. */
const NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,199}$/

/** WP Dock's own must-use plugin (one-click login); not the user's business. */
const HIDDEN = new Set(['wpdock-login'])

const FIELDS = 'name,title,status,version,update,update_version'

interface CliItem {
  name: string
  title?: string
  status: string
  version: string
  update: string
  update_version?: string | null
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

/** WP-CLI prints JSON on one line, but PHP notices or upgrader messages can surround it. */
function jsonLine<T>(stdout: string): T | null {
  const lines = stdout.split('\n').reverse()
  for (const line of lines) {
    const t = line.trim()
    if (!t.startsWith('[')) continue
    try {
      return JSON.parse(t) as T
    } catch {
      /* not the JSON line */
    }
  }
  return null
}

function toExtension(kind: Extension['kind'], item: CliItem): Extension {
  const update = item.update === 'available' || item.update === 'unavailable' ? item.update_version || '' : ''
  return {
    kind,
    name: item.name,
    title: decodeEntities(item.title || item.name),
    status: item.status,
    version: item.version || '',
    ...(update ? { update, canUpdate: item.update === 'available' } : {}),
  }
}

const updatable = (e: Extension) => !!e.update && e.canUpdate !== false

function wpOpts(site: Site, task?: Task, timeoutMs = 180_000) {
  return { sitePath: site.path, php: site.php, mysql: site.mysql, onLine: task?.log, timeoutMs }
}

function publish(m: SiteManager, id: string, list: SiteExtensions): SiteExtensions {
  m.extensions.set(id, list)
  m.updates[id] = {
    plugins: list.plugins.filter(updatable).length,
    themes: list.themes.filter(updatable).length,
    checkedAt: list.checkedAt,
  }
  m.changed()
  return list
}

/**
 * The most useful line of a failed WP-CLI run: the PHP error behind WordPress's generic "critical
 * error" message if there is one, with the site's own path shortened to wp-content/….
 */
export function cliReason(res: { stdout: string; stderr: string; code: number }): string {
  const lines = `${res.stderr}\n${res.stdout}`.split('\n').map((l) => l.trim())
  const php = lines.find((l) => /^(PHP )?(Uncaught|Fatal error|Parse error)/.test(l))
  const line = php || lines.find((l) => l.startsWith('Error:')) || lines.find((l) => /error/i.test(l))
  if (!line) return `WP-CLI stopped with exit code ${res.code}`
  return line
    .replace(/^(PHP )?Fatal error:\s*/, '')
    .replace(/^(PHP )?Uncaught\s+/, '')
    .replace(/^(Error|Exception):\s*/, '')
    .replace(/\S*\/(wp-content\/)/g, '$1')
}

/** Read the lists with WP-CLI. Needs the database up; callers take care of that. */
async function readExtensions(site: Site): Promise<SiteExtensions> {
  const list = async (kind: Extension['kind'], skip: string[]) => {
    const res = await wpCli(wpOpts(site), [kind, 'list', `--fields=${FIELDS}`, '--format=json', ...skip], false)
    const items = res.code === 0 ? jsonLine<CliItem[]>(res.stdout) : null
    if (!items) {
      throw new Error(cliReason(res))
    }
    return items.filter((i) => !HIDDEN.has(i.name)).map((i) => toExtension(kind, i))
  }
  const read = async (skip: string[]) => ({
    plugins: await list('plugin', skip),
    themes: await list('theme', skip),
    checkedAt: new Date().toISOString(),
  })
  try {
    // Plugins load as they do in wp-admin, so plugins with their own updater report their updates too.
    return await read([])
  } catch (err) {
    // A plugin or theme that breaks WP-CLI shouldn't hide the list.
    const plain = await read(['--skip-plugins', '--skip-themes'])
    return {
      ...plain,
      note:
        `WordPress stops with an error when its plugins load: ${(err as Error).message}\n` +
        'The list was read without loading plugins, so updates offered by a plugin’s own updater may be missing. ' +
        'Deactivating or updating the plugin named above usually fixes it.',
    }
  }
}

/** The site's plugins and themes. Uses the last check unless `refresh`, or there isn't one. */
export function listExtensions(m: SiteManager, id: string, refresh = false): Promise<SiteExtensions> {
  const site = m.get(id)
  const known = m.extensions.get(id)
  if (known && !refresh) return Promise.resolve(known)
  if (m.status(id) === 'provisioning') return Promise.reject(new Error('Wait for the site to finish setting up'))
  return m.exclusive(id, () => m.withDb(site, () => readExtensions(site))).then((list) => publish(m, id, list))
}

/** Called after a site starts: check for updates in the background, at most every few hours. */
export function checkUpdatesLater(m: SiteManager, id: string): void {
  const last = m.extensions.get(id)?.checkedAt
  if (last && Date.now() - Date.parse(last) < RECHECK_MS) return
  setTimeout(() => {
    if (m.status(id) !== 'running') return
    listExtensions(m, id, true).catch((err) => console.error(`[wp-dock] update check for ${id} failed:`, err.message))
  }, 3000)
}

function checkRefs(refs: ExtensionRef[]): ExtensionRef[] {
  const seen = new Set<string>()
  const out: ExtensionRef[] = []
  for (const r of refs) {
    const kind = r?.kind
    const name = String(r?.name ?? '')
    if (kind !== 'plugin' && kind !== 'theme') throw new Error('Each item needs kind "plugin" or "theme"')
    if (!NAME.test(name)) throw new Error(`Not a plugin or theme name: ${name}`)
    if (HIDDEN.has(name)) continue
    const key = `${kind}:${name}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ kind, name })
  }
  return out
}

const UP_TO_DATE = 'Already up to date'

interface Triage {
  missing: ExtensionRef[]
  pending: ExtensionRef[]
  current: ExtensionUpdateResult[]
}

/**
 * Sort `refs` by the site's list: names it doesn't have, ones with an update, and ones already up to date.
 * The list is read again unless the last one shows an update for every name.
 */
async function triage(m: SiteManager, site: Site, refs: ExtensionRef[], task: Task): Promise<Triage> {
  const sort = (list: SiteExtensions | undefined): Triage => {
    const t: Triage = { missing: [], pending: [], current: [] }
    for (const r of refs) {
      const e = (r.kind === 'plugin' ? list?.plugins : list?.themes)?.find((x) => x.name === r.name)
      if (!e) t.missing.push(r)
      else if (e.update) t.pending.push(r)
      else t.current.push({ ...r, from: e.version, to: e.version, ok: false, status: UP_TO_DATE })
    }
    return t
  }
  const last = sort(m.extensions.get(site.id))
  if (last.pending.length === refs.length) return last
  task.log('Checking for updates…')
  return sort(publish(m, site.id, await m.withDb(site, () => readExtensions(site), task)))
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

function describe(refs: ExtensionRef[]): string {
  if (refs.length === 1) return refs[0].name
  const plugins = refs.filter((r) => r.kind === 'plugin').length
  const themes = refs.length - plugins
  return [plugins && plural(plugins, 'plugin'), themes && plural(themes, 'theme')].filter(Boolean).join(' and ')
}

/**
 * Update plugins and themes with WP-CLI (the same upgrader wp-admin uses). With `backup`, the site is
 * backed up first so the update can be undone from the Backups tab.
 */
export function updateExtensions(
  m: SiteManager,
  id: string,
  items: ExtensionRef[],
  opts: { backup?: boolean } = {},
): Promise<ExtensionUpdateResult[]> {
  const site = m.get(id)
  let refs: ExtensionRef[]
  try {
    refs = checkRefs(Array.isArray(items) ? items : [])
  } catch (err) {
    return Promise.reject(err)
  }
  if (!refs.length) return Promise.reject(new Error('Nothing to update'))
  const status = m.status(id)
  if (status === 'provisioning' || status === 'busy') {
    return Promise.reject(new Error('Wait for the current job on this site to finish'))
  }
  const what = describe(refs)
  return m.exclusive(id, () =>
    m.tasks.run(id, `Updating ${what}`, async (task) => {
      // WP-CLI's JSON output says nothing about a name that isn't installed, so check first; and skip the
      // backup when there's nothing to update.
      const { missing, pending, current } = await triage(m, site, refs, task)
      if (missing.length) {
        throw new Error(`Not installed on ${site.name}: ${missing.map((r) => `${r.name} (${r.kind})`).join(', ')}`)
      }
      if (!pending.length) {
        task.log(`${what}: ${UP_TO_DATE.toLowerCase()}`)
        return current
      }
      if (opts.backup) {
        task.log('Backing up first…')
        await writeBackup(m, site, `Before updating ${describe(pending)}`, task)
      }
      const wasRunning = m.status(id) === 'running'
      m.setStatus(id, 'busy')
      const results: ExtensionUpdateResult[] = []
      const reasons: string[] = []
      try {
        await m.withDb(
          site,
          async () => {
            for (const kind of ['plugin', 'theme'] as const) {
              const names = pending.filter((r) => r.kind === kind).map((r) => r.name)
              if (!names.length) continue
              task.log(`Updating ${plural(names.length, kind)}: ${names.join(', ')}`)
              const log = (line: string) => {
                if (!line.trim().startsWith('[')) task.log(line)
              }
              const res = await wpCli(
                { ...wpOpts(site, task, 600_000), onLine: log },
                [kind, 'update', ...names, '--format=json'],
                false,
              )
              const rows = jsonLine<{ name: string; old_version: string; new_version: string; status: string }[]>(
                res.stdout,
              )
              for (const name of names) {
                const row = rows?.find((r) => r.name === name)
                const ok = !!row && /^updated$/i.test(row.status)
                results.push({
                  kind,
                  name,
                  from: row?.old_version ?? '',
                  to: row?.new_version ?? '',
                  ok,
                  status: row?.status ?? (res.code === 0 ? UP_TO_DATE : 'Error'),
                })
              }
              if (res.code !== 0) {
                const why = cliReason(res)
                task.log(why)
                reasons.push(why)
              }
            }
            task.log('Checking for more updates…')
            publish(m, id, await readExtensions(site))
          },
          task,
        )
      } finally {
        m.setStatus(id, wasRunning ? 'running' : 'stopped')
      }
      results.push(...current)
      for (const r of results) {
        task.log(r.ok ? `${r.name}: ${r.from} → ${r.to}` : `${r.name}: ${r.status.toLowerCase()}`)
      }
      const failed = results.filter((r) => !r.ok && r.status === 'Error')
      if (failed.length) {
        const why = [...new Set(reasons)].join('; ') || 'WP-CLI reported an error'
        throw new Error(`Couldn't update ${failed.map((r) => r.name).join(', ')}: ${why}`)
      }
      return results
    }),
  )
}

/** Activate or deactivate a plugin, or activate a theme (a theme is switched off by activating another). */
export function setExtensionActive(
  m: SiteManager,
  id: string,
  ref: ExtensionRef,
  on: boolean,
): Promise<SiteExtensions> {
  const site = m.get(id)
  const [checked] = checkRefs([ref])
  if (!checked) return Promise.reject(new Error("That one can't be changed here"))
  if (checked.kind === 'theme' && !on) {
    return Promise.reject(new Error('Activate another theme instead; WordPress always has one active theme'))
  }
  const verb = on ? 'activate' : 'deactivate'
  return m.exclusive(id, () =>
    m.withDb(site, async () => {
      let res = await wpCli(wpOpts(site), [checked.kind, verb, checked.name], false)
      // A plugin that crashes WordPress must still be switchable off: do it without loading plugins.
      if (res.code !== 0 && verb === 'deactivate') {
        res = await wpCli(wpOpts(site), [checked.kind, verb, checked.name, '--skip-plugins', '--skip-themes'], false)
      }
      if (res.code !== 0) throw new Error(`Couldn't ${verb} ${checked.name}: ${cliReason(res)}`)
      return publish(m, id, await readExtensions(site))
    }),
  )
}
