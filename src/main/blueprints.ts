import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import path from 'node:path'
import type { Blueprint, BlueprintDraft, BlueprintSettings, CreateSiteInput, Site, WebServer } from '../shared/types'
import { MYSQL_VERSIONS, PHP_VERSIONS, nearestMysql, nearestPhp } from './catalog'
import { configureWpConfig, importDump, rewriteSiteUrl, wpVersionOf } from './importer'
import { dataPath, sitePaths } from './paths'
import { DEFAULT_PHP_LIMITS, validateLimits, wpCli } from './services/php'
import { isPlaygroundBlueprint, readPlaygroundBlueprint, runPlaygroundSteps, toPlaygroundJson } from './playground'
import type { PlaygroundRead } from './playground'
import { cloneDir, type SiteManager } from './sites'
import type { Task } from './tasks'
import { run } from './util/proc'

/**
 * Blueprints: recipes for new sites.
 *
 *   settings  the environment plus WordPress.org plugins and theme, permalinks, timezone, WP_DEBUG…
 *             Applied with WP-CLI after WordPress is installed. Shareable as a small JSON file.
 *   snapshot  the same settings plus a saved copy of a site's files and database, in
 *             <data>/blueprints/<id>/{files,database.sql.gz}. New sites start as that copy.
 *
 * The user's blueprints are in <data>/blueprints.json; the starters are in blueprint-starters.ts.
 */

const snapshotDir = (id: string) => dataPath('blueprints', path.basename(id))

/** File format for sharing a settings blueprint. */
const FILE_FORMAT = 1

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/
const WEB_SERVERS: WebServer[] = ['nginx', 'apache', 'caddy']

const asString = (v: unknown, max = 200): string | undefined =>
  typeof v === 'string' ? v.trim().slice(0, max) : undefined

function slugList(v: unknown, what: 'plugin' | 'theme'): string[] {
  const raw = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\s,]+/) : []
  const out: string[] = []
  for (const item of raw) {
    const slug = String(item ?? '')
      .trim()
      .toLowerCase()
    if (!slug) continue
    if (!SLUG.test(slug) || slug.length > 100) {
      throw new Error(`"${slug}" isn't a WordPress.org ${what} slug (like "query-monitor")`)
    }
    if (!out.includes(slug)) out.push(slug)
  }
  if (out.length > 50) throw new Error(`A blueprint can install up to 50 ${what}s`)
  return out
}

/** A region timezone PHP knows, like Europe/London (aliases such as Asia/Kolkata included), or UTC. */
function validTimezone(tz: string): boolean {
  if (tz === 'UTC') return true
  if (!/^[A-Za-z]+(\/[A-Za-z0-9_+-]+)+$/.test(tz)) return false
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

/**
 * Check and tidy blueprint settings from the UI, an AI tool or a shared file. Unknown keys are
 * dropped; anything malformed is an error that says what's wrong.
 */
export function cleanSettings(raw: unknown): BlueprintSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const out: BlueprintSettings = {}

  const web = asString(r.webServer, 10)
  if (web) {
    if (!WEB_SERVERS.includes(web as WebServer)) throw new Error(`Unknown web server "${web}"`)
    out.webServer = web as WebServer
  }
  for (const k of ['php', 'mysql'] as const) {
    const v = asString(r[k], 10)
    if (!v) continue
    if (!/^\d+\.\d+$/.test(v)) throw new Error(`${k === 'php' ? 'PHP' : 'MySQL'} version "${v}" should look like 8.3`)
    out[k] = v
  }
  const wp = asString(r.wordpress, 20)
  if (wp && wp !== 'latest') {
    if (!/^\d+\.\d+(\.\d+)?$/.test(wp)) throw new Error(`WordPress version "${wp}" should be "latest" or like 6.8`)
    out.wordpress = wp
  }
  for (const k of ['https', 'xdebug', 'wpDebug', 'cleanStart', 'discourageSearch'] as const) {
    if (typeof r[k] === 'boolean') out[k] = r[k] as boolean
  }

  if (r.phpLimits && typeof r.phpLimits === 'object') {
    const given = r.phpLimits as Record<string, unknown>
    const keys = (['memoryLimit', 'uploadMaxFilesize', 'postMaxSize', 'maxExecutionTime'] as const).filter(
      (k) => given[k] !== undefined && given[k] !== '',
    )
    if (keys.length) {
      const checked = validateLimits({
        ...DEFAULT_PHP_LIMITS,
        ...Object.fromEntries(keys.map((k) => [k, k === 'maxExecutionTime' ? Number(given[k]) : String(given[k])])),
      })
      out.phpLimits = Object.fromEntries(keys.map((k) => [k, checked[k]]))
    }
  }

  const plugins = slugList(r.plugins, 'plugin')
  if (plugins.length) out.plugins = plugins
  const theme = slugList(r.theme, 'theme')
  if (theme.length > 1) throw new Error('Name one theme to activate')
  if (theme[0]) out.theme = theme[0]

  if (typeof r.permalinks === 'string') {
    const p = r.permalinks.trim()
    if (p && !/^\/[A-Za-z0-9%_/.-]*$/.test(p)) throw new Error(`"${p}" isn't a permalink structure (like /%postname%/)`)
    out.permalinks = p
  }
  const tz = asString(r.timezone, 60)
  if (tz) {
    if (!validTimezone(tz)) throw new Error(`Unknown timezone "${tz}" (use one like Europe/London or UTC)`)
    out.timezone = tz
  }
  const folder = asString(r.folder, 60)
  if (folder) out.folder = folder.replace(/\s+/g, ' ')
  return out
}

function cleanName(m: SiteManager, name: unknown, except?: string): string {
  const clean = asString(name, 200)?.replace(/\s+/g, ' ') ?? ''
  if (!clean) throw new Error('Give the blueprint a name')
  if (clean.length > 80) throw new Error('Blueprint names can be up to 80 characters')
  const clash = m.allBlueprints().find((b) => b.id !== except && b.name.toLowerCase() === clean.toLowerCase())
  if (clash) throw new Error(`There's already a blueprint called ${clash.name}`)
  return clean
}

/** A name that isn't taken yet: "Name", then "Name 2", "Name 3"… */
function freeName(m: SiteManager, name: string): string {
  const taken = new Set(m.allBlueprints().map((b) => b.name.toLowerCase()))
  if (!taken.has(name.toLowerCase())) return name
  for (let n = 2; ; n++) if (!taken.has(`${name} ${n}`.toLowerCase())) return `${name} ${n}`
}

const newId = () => `bp-${randomBytes(5).toString('hex')}`

/** A blueprint by id, or by name (any case), as AI tools refer to them. */
export function findBlueprint(m: SiteManager, ref: string): Blueprint {
  const all = m.allBlueprints()
  const bp = all.find((b) => b.id === ref) ?? all.find((b) => b.name.toLowerCase() === ref.trim().toLowerCase())
  if (!bp) throw new Error(`No blueprint called "${ref}"`)
  return bp
}

function userBlueprint(m: SiteManager, id: string): Blueprint {
  const bp = m.blueprints.find((b) => b.id === id)
  if (!bp) {
    if (m.allBlueprints().some((b) => b.id === id))
      throw new Error("Starter blueprints can't be changed; duplicate one")
    throw new Error('That blueprint no longer exists')
  }
  return bp
}

// ---- managing blueprints --------------------------------------------------------------------------

/** Settings a snapshot keeps when edited: its environment, not what it installs (the copy has that). */
const SNAPSHOT_KEYS: (keyof BlueprintSettings)[] = [
  'webServer',
  'php',
  'mysql',
  'https',
  'xdebug',
  'phpLimits',
  'folder',
]

export function saveBlueprint(m: SiteManager, draft: BlueprintDraft): Blueprint {
  const settings = cleanSettings(draft.settings)
  const description = asString(draft.description, 300) ?? ''
  if (draft.id) {
    const bp = userBlueprint(m, draft.id)
    bp.name = cleanName(m, draft.name, bp.id)
    bp.description = description
    bp.settings =
      bp.kind === 'snapshot'
        ? Object.fromEntries(SNAPSHOT_KEYS.filter((k) => settings[k] !== undefined).map((k) => [k, settings[k]]))
        : settings
    m.saveBlueprints()
    return bp
  }
  const bp: Blueprint = {
    id: newId(),
    name: cleanName(m, draft.name),
    description,
    kind: 'settings',
    createdAt: new Date().toISOString(),
    settings,
  }
  m.blueprints.unshift(bp)
  m.saveBlueprints()
  return bp
}

export async function deleteBlueprint(m: SiteManager, id: string, trash: (p: string) => Promise<void>): Promise<void> {
  const bp = userBlueprint(m, id)
  const dir = snapshotDir(bp.id)
  if (existsSync(dir)) await trash(dir)
  m.blueprints = m.blueprints.filter((b) => b.id !== bp.id)
  m.saveBlueprints()
}

/**
 * The file written when a blueprint is shared: WP Dock's own format, or Playground's blueprint.json
 * (which Studio reads too). `left` lists settings Playground has no equivalent for. Snapshots can't be
 * shared: their files and database stay on this Mac.
 */
export function blueprintFile(
  m: SiteManager,
  id: string,
  format: 'wpdock' | 'playground' = 'wpdock',
): { name: string; text: string; left: string[] } {
  const bp = findBlueprint(m, id)
  if (bp.kind === 'snapshot') {
    throw new Error("Snapshot blueprints hold a whole site, so they can't be saved as a file. Export the site instead.")
  }
  if (format === 'playground' || bp.playground) {
    const { json, left } = toPlaygroundJson(bp)
    return { name: bp.name, text: JSON.stringify(json, null, 2) + '\n', left }
  }
  const file = { wpdockBlueprint: FILE_FORMAT, name: bp.name, description: bp.description, settings: bp.settings }
  return { name: bp.name, text: JSON.stringify(file, null, 2) + '\n', left: [] }
}

/**
 * Read a shared blueprint file: WP Dock's own format, or a Playground blueprint.json. Nothing is
 * added until addBlueprint(), so a Playground blueprint's steps can be shown first.
 */
export function readBlueprintFile(
  m: SiteManager,
  text: string,
  fileName = '',
): { bp: Blueprint; playground?: PlaygroundRead } {
  let data: Record<string, unknown>
  try {
    data = JSON.parse(text) as Record<string, unknown>
  } catch {
    throw new Error("That file isn't a blueprint (it isn't valid JSON)")
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error("That file isn't a blueprint")
  const base = { id: newId(), kind: 'settings' as const, createdAt: new Date().toISOString() }

  if (isPlaygroundBlueprint(data)) {
    const read = readPlaygroundBlueprint(data)
    const fromFile = path
      .basename(fileName)
      .replace(/\.json$/i, '')
      .replace(/[._-]+/g, ' ')
      .trim()
    const name = read.name || (fromFile && fromFile.toLowerCase() !== 'blueprint' ? fromFile : 'Playground blueprint')
    const bp: Blueprint = {
      ...base,
      name: freeName(m, name),
      description: read.description ?? '',
      settings: cleanSettings(read.settings),
      playground: read.playground,
    }
    return { bp, playground: read }
  }

  if (typeof data.settings !== 'object' || data.wpdockBlueprint === undefined) {
    throw new Error("That file isn't a WP Dock or WordPress Playground blueprint")
  }
  if (Number(data.wpdockBlueprint) > FILE_FORMAT) {
    throw new Error('That blueprint was made by a newer WP Dock. Update WP Dock to use it.')
  }
  const name = asString(data.name, 80) || 'Imported blueprint'
  const bp: Blueprint = {
    ...base,
    name: freeName(m, name),
    description: asString(data.description, 300) ?? '',
    settings: cleanSettings(data.settings),
  }
  return { bp }
}

export function addBlueprint(m: SiteManager, bp: Blueprint): Blueprint {
  m.blueprints.unshift(bp)
  m.saveBlueprints()
  return bp
}

// ---- making sites from blueprints -----------------------------------------------------------------

/** What a blueprint sets on the site record itself, before anything is set up. */
function prepareRecord(m: SiteManager, site: Site, s: BlueprintSettings) {
  if (s.https !== undefined) site.https = s.https
  if (s.xdebug !== undefined) site.xdebug = s.xdebug
  if (s.phpLimits) site.phpLimits = validateLimits({ ...site.phpLimits, ...s.phpLimits })
  if (s.folder) site.folder = m.findOrCreateFolder(s.folder).id
}

/**
 * The environment a blueprint asks for, falling back to the nearest version WP Dock has (a shared
 * blueprint may name one this copy doesn't offer) and to the defaults for anything it leaves out.
 */
export function blueprintEnv(
  bp: Blueprint,
  defaults: { php: string; mysql: string; webServer: WebServer },
): { php: string; mysql: string; webServer: WebServer; wpVersion: string } {
  const s = bp.settings
  return {
    php: s.php ? (PHP_VERSIONS.includes(s.php) ? s.php : nearestPhp(s.php)) : defaults.php,
    mysql: s.mysql ? (MYSQL_VERSIONS.includes(s.mysql) ? s.mysql : nearestMysql(s.mysql)) : defaults.mysql,
    webServer: s.webServer ?? defaults.webServer,
    wpVersion: s.wordpress ?? 'latest',
  }
}

/** Create a site, from a blueprint when `input.blueprint` names one. Returns the new site's id. */
export function createSite(m: SiteManager, input: CreateSiteInput): string {
  if (!input.blueprint) return m.createSite(input)
  const bp = findBlueprint(m, input.blueprint)
  const name = input.name.trim()
  if (bp.kind === 'snapshot') return createFromSnapshot(m, input, bp)
  return m.createSite(input, {
    title: `Creating ${name} from “${bp.name}”`,
    prepare: (site) => prepareRecord(m, site, bp.settings),
    afterInstall: (site, task) => applySettings(m, site, bp, task),
  })
}

/** The WordPress side of a settings blueprint, run with WP-CLI once WordPress is installed. */
async function applySettings(m: SiteManager, site: Site, bp: Blueprint, task: Task): Promise<void> {
  const s = bp.settings
  const wp = { sitePath: site.path, php: site.php, mysql: site.mysql }
  const problems: string[] = []
  /** Run a step; a failure is noted and the rest carry on (a plugin missing from WordPress.org, say). */
  const step = async (what: string, args: string[], quietFailure = false) => {
    const res = await wpCli(wp, args, false)
    if (res.code === 0) return
    if (quietFailure) return
    // WP-CLI ends with a summary ("Error: No plugins installed."); the first warning says why.
    const lines = `${res.stderr}\n${res.stdout}`
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
    const why = (
      lines.find((l) => l.startsWith('Warning:')) ??
      lines.find((l) => l.startsWith('Error:')) ??
      `exit code ${res.code}`
    ).replace(/^(Warning|Error):\s*/, '')
    problems.push(`${what}: ${why}`)
    task.log(`  Couldn't ${what}: ${why}`)
  }

  task.log(`Applying the “${bp.name}” blueprint…`)
  if (s.cleanStart) {
    task.log('Removing the sample post, page and comment, Hello Dolly and Akismet')
    await step('delete the sample post and page', ['post', 'delete', '1', '2', '--force'], true)
    await step('delete the sample comment', ['comment', 'delete', '1', '--force'], true)
    for (const p of ['hello', 'akismet']) await step(`delete ${p}`, ['plugin', 'delete', p], true)
  }
  if (s.permalinks !== undefined) {
    task.log(`Permalinks: ${s.permalinks || 'plain'}`)
    await step('set the permalinks', ['rewrite', 'structure', s.permalinks])
  }
  if (s.timezone) {
    task.log(`Timezone: ${s.timezone}`)
    await step('set the timezone', ['option', 'update', 'timezone_string', s.timezone])
  }
  if (s.discourageSearch) {
    task.log('Asking search engines not to index the site')
    await step('discourage search engines', ['option', 'update', 'blog_public', '0'])
  }
  if (s.theme) {
    task.log(`Installing the ${s.theme} theme…`)
    await step(`install the ${s.theme} theme`, ['theme', 'install', s.theme, '--activate'])
  }
  for (const p of s.plugins ?? []) {
    task.log(`Installing ${p}…`)
    await step(`install the ${p} plugin`, ['plugin', 'install', p, '--activate'])
  }
  if (s.wpDebug) {
    task.log('WP_DEBUG on, logging to wp-content/debug.log')
    await m.setWpDebug(site.id, true)
  }
  if (bp.playground) {
    task.log('Running the Playground blueprint’s steps…')
    await runPlaygroundSteps(site, bp.playground, task, problems)
  }
  task.log(problems.length ? `Blueprint applied, except: ${problems.join('; ')}` : `Blueprint “${bp.name}” applied`)
}

function createFromSnapshot(m: SiteManager, input: CreateSiteInput, bp: Blueprint): string {
  const dir = snapshotDir(bp.id)
  const files = path.join(dir, 'files')
  const dump = path.join(dir, 'database.sql.gz')
  if (!bp.snapshot || !existsSync(files) || !existsSync(dump)) {
    throw new Error(`The saved copy of the site for “${bp.name}” is missing from ${dir}`)
  }
  const ident = m.reserveIdentity(input.name)
  const site = m.newSiteRecord(ident.name, ident.slug, input, 'blueprint')
  prepareRecord(m, site, bp.settings)
  site.admin = { ...bp.snapshot.admin }
  site.wpVersion = bp.snapshot.wordpress
  return m.provision(site, `Creating ${ident.name} from “${bp.name}”`, async (task) => {
    task.log(`Copying the files saved from ${bp.snapshot!.from}…`)
    await cloneDir(files, sitePaths(site.path).public)
    const db = await m.startDb(site, task)
    await db.createDatabase(site.db.name)
    await importDump(site, db, dump, task)
    await configureWpConfig(site, db, task)
    await rewriteSiteUrl(site, db, m.siteUrl(site), task)
    site.wpVersion = wpVersionOf(sitePaths(site.path).public) || site.wpVersion
  })
}

// ---- saving a site as a blueprint -----------------------------------------------------------------

/**
 * Save a site's setup as a blueprint: just its settings (environment, WordPress.org plugins and
 * theme, permalinks, timezone…) or a snapshot with a full copy of its files and database.
 */
export function blueprintFromSite(
  m: SiteManager,
  siteId: string,
  opts: { name: string; description?: string; kind: Blueprint['kind'] },
): Promise<Blueprint> {
  const site = m.get(siteId)
  const status = m.status(siteId)
  if (status === 'provisioning' || status === 'busy') {
    return Promise.reject(new Error('Wait for the current job on this site to finish'))
  }
  const kind = opts.kind === 'snapshot' ? 'snapshot' : 'settings'
  const bp: Blueprint = {
    id: newId(),
    name: cleanName(m, opts.name),
    description: asString(opts.description, 300) ?? '',
    kind,
    createdAt: new Date().toISOString(),
    settings: {
      webServer: site.webServer,
      php: site.php,
      mysql: site.mysql,
      https: site.https,
      xdebug: site.xdebug,
      phpLimits: { ...site.phpLimits },
      ...(site.folder ? { folder: m.getFolder(site.folder).name } : {}),
    },
  }
  return m.exclusive(siteId, () =>
    m.tasks.run(siteId, `Saving the “${bp.name}” blueprint`, async (task) => {
      if (kind === 'settings') {
        await m.withDb(site, async () => Object.assign(bp.settings, await readSetup(m, site, task)), task)
      } else {
        await saveSnapshot(m, site, bp, task)
      }
      // The name was free when asked for; another blueprint may have taken it meanwhile.
      bp.name = freeName(m, bp.name)
      m.blueprints.unshift(bp)
      m.saveBlueprints()
      task.log(`Saved the blueprint “${bp.name}”. Pick it under Blueprint when you make a new site.`)
      return bp
    }),
  )
}

/** What a settings blueprint taken from a site holds, read with WP-CLI. */
async function readSetup(m: SiteManager, site: Site, task: Task): Promise<BlueprintSettings> {
  const wp = { sitePath: site.path, php: site.php, mysql: site.mysql }
  const get = async (args: string[]) => {
    const res = await wpCli(wp, [...args, '--skip-plugins', '--skip-themes'], false)
    return res.code === 0 ? res.stdout.trim() : ''
  }
  task.log('Reading the active plugins and theme…')
  const plugins = (await get(['plugin', 'list', '--status=active', '--field=name'])).split('\n').filter(Boolean)
  const theme = (await get(['theme', 'list', '--status=active', '--field=name'])).split('\n')[0] ?? ''

  task.log('Checking which are on WordPress.org…')
  const checks = await Promise.all([
    ...plugins.map((p) => onWordPressOrg('plugin', p)),
    theme ? onWordPressOrg('theme', theme) : Promise.resolve(false),
  ])
  // Unknown (offline) counts as yes: installing it later just fails with a note if it isn't.
  const keepPlugins = plugins.filter((_, i) => checks[i] !== false)
  const keepTheme = theme && checks[plugins.length] !== false ? theme : ''
  const left = [...plugins.filter((_, i) => checks[i] === false), ...(theme && !keepTheme ? [theme] : [])]
  if (left.length) {
    task.log(`Left out, as they aren't on WordPress.org: ${left.join(', ')}. A snapshot blueprint keeps them.`)
  }

  const out: BlueprintSettings = { wordpress: 'latest', cleanStart: true }
  if (keepPlugins.length) out.plugins = keepPlugins.filter((p) => SLUG.test(p))
  if (keepTheme && SLUG.test(keepTheme)) out.theme = keepTheme
  out.permalinks = await get(['option', 'get', 'permalink_structure'])
  const tz = await get(['option', 'get', 'timezone_string'])
  if (tz && validTimezone(tz)) out.timezone = tz
  if ((await get(['option', 'get', 'blog_public'])) === '0') out.discourageSearch = true
  if (await m.wpDebugEnabled(site.id)) out.wpDebug = true
  task.log(
    `Plugins: ${out.plugins?.join(', ') || 'none'} · Theme: ${out.theme || 'WordPress default'} · ` +
      `Permalinks: ${out.permalinks || 'plain'}${out.timezone ? ` · Timezone: ${out.timezone}` : ''}`,
  )
  return out
}

/** Whether WordPress.org has this plugin or theme; null when it can't be reached. */
async function onWordPressOrg(kind: 'plugin' | 'theme', slug: string): Promise<boolean | null> {
  if (!SLUG.test(slug)) return false
  const url =
    `https://api.wordpress.org/${kind}s/info/1.2/?action=${kind}_information` +
    `&request[slug]=${encodeURIComponent(slug)}&request[fields][sections]=0`
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10000) })
    if (res.status === 404) return false
    if (!res.ok) return null
    const data = (await res.json().catch(() => null)) as { slug?: string; error?: string } | null
    if (!data || data.error) return false
    return data.slug === slug
  } catch {
    return null
  }
}

async function saveSnapshot(m: SiteManager, site: Site, bp: Blueprint, task: Task): Promise<void> {
  const dir = snapshotDir(bp.id)
  const tmp = `${dir}.partial`
  rmSync(tmp, { recursive: true, force: true })
  mkdirSync(tmp, { recursive: true })
  try {
    task.log('Dumping the database…')
    await m.withDb(site, (db) => db.dump(site.db.name, path.join(tmp, 'database.sql.gz')), task)
    task.log('Copying files…')
    await cloneDir(sitePaths(site.path).public, path.join(tmp, 'files'))
    // WP Dock's login helper is installed fresh on every site it starts.
    rmSync(path.join(tmp, 'files', 'wp-content', 'mu-plugins', 'wpdock-login.php'), { force: true })
    const du = await run('/usr/bin/du', ['-sk', tmp])
    bp.snapshot = {
      from: site.name,
      wordpress: wpVersionOf(sitePaths(site.path).public) || site.wpVersion,
      size: (Number(du.stdout.split(/\s+/)[0]) || 0) * 1024,
      admin: { ...site.admin },
    }
    renameSync(tmp, dir)
  } catch (err) {
    rmSync(tmp, { recursive: true, force: true })
    throw err
  }
}
