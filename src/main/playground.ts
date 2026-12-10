import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Blueprint, BlueprintSettings, PlaygroundSteps, Site } from '../shared/types'
import { download } from './catalog'
import { sitePaths } from './paths'
import { wpCli } from './services/php'
import type { Task } from './tasks'
import type { RunResult } from './util/proc'
import { wpArgs } from './util/wp-args'

/*
 * WordPress Playground blueprints (blueprint.json, version 1): the format Playground and Studio by
 * WordPress.com use to set up a site. WP Dock reads them into a blueprint that runs their steps with
 * WP-CLI after WordPress is installed, and writes its own settings blueprints as blueprint.json.
 *
 * Playground runs in a browser sandbox with WordPress in /wordpress. Here the steps run on the Mac,
 * against the new site: /wordpress/… paths mean the site's WordPress folder, and file steps can't
 * reach outside it. Steps that make no sense locally (multisite, HTTP requests, logging in) are
 * skipped, and the import says which.
 *
 * Schema: https://playground.wordpress.net/blueprint-schema.json
 */

export const PLAYGROUND_SCHEMA = 'https://playground.wordpress.net/blueprint-schema.json'

type Json = Record<string, unknown>
type Step = Json & { step: string }

const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v)
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/
const MAX_STEPS = 300

/** Does this parsed JSON look like a Playground blueprint rather than a WP Dock one? */
export function isPlaygroundBlueprint(data: Json): boolean {
  if (data.wpdockBlueprint !== undefined) return false
  if (typeof data.$schema === 'string' && /playground/i.test(data.$schema)) return true
  return ['steps', 'preferredVersions', 'landingPage', 'plugins', 'siteOptions', 'constants', 'login', 'version'].some(
    (k) => data[k] !== undefined,
  )
}

// ---- reading ---------------------------------------------------------------------------------------

/** "hello-dolly" or "https://…/plugin.zip", as the `plugins` shorthand allows. */
function shorthandRef(p: string, kind: 'plugins' | 'themes'): Json {
  return /^https:\/\//i.test(p) ? { resource: 'url', url: p } : { resource: `wordpress.org/${kind}`, slug: p }
}

/** The blueprint's shorthands and steps as one list, in the order Playground runs them. */
function stepsOf(bp: Json): Step[] {
  const steps: Step[] = []
  if (Array.isArray(bp.plugins)) {
    for (const p of bp.plugins) {
      const ref = typeof p === 'string' ? shorthandRef(p.trim(), 'plugins') : p
      steps.push({ step: 'installPlugin', pluginData: ref, options: { activate: true } })
    }
  }
  if (isObj(bp.siteOptions)) steps.push({ step: 'setSiteOptions', options: bp.siteOptions })
  if (isObj(bp.constants)) steps.push({ step: 'defineWpConfigConsts', consts: bp.constants })
  for (const s of Array.isArray(bp.steps) ? bp.steps : []) {
    if (isObj(s) && typeof s.step === 'string') steps.push(s as Step)
  }
  return steps
}

const hostOf = (url: unknown) => {
  try {
    return new URL(String(url)).host
  } catch {
    return String(url)
  }
}

/** A short name for a file resource, for showing. */
function refLabel(ref: unknown): string {
  if (!isObj(ref)) return 'a file'
  switch (ref.resource) {
    case 'wordpress.org/plugins':
    case 'wordpress.org/themes':
      return String(ref.slug)
    case 'url':
      return `${path.posix.basename(new URL(String(ref.url), 'https://x/').pathname) || 'a file'} from ${hostOf(ref.url)}`
    case 'literal':
      return String(ref.name || 'a file')
    case 'vfs':
      return shown(ref.path)
    default:
      return `a ${String(ref.resource)} resource`
  }
}

const SUPPORTED_REFS = ['wordpress.org/plugins', 'wordpress.org/themes', 'url', 'literal', 'vfs']

interface Described {
  text: string
  /** run: WP Dock runs it; skip: it can't here; silent: not needed here (WP Dock does it its own way). */
  kind: 'run' | 'skip' | 'silent'
  /** Runs code or commands, writes files, or downloads from somewhere other than WordPress.org. */
  trust?: boolean
}

/** A /wordpress/… path as the user sees it in the site's folder ("wp-content/…"). */
const shown = (p: unknown) => String(p ?? '').replace(/^\/wordpress\/?/, '') || 'the WordPress folder'

function describe(s: Step): Described {
  const unsupportedRef = (ref: unknown) =>
    isObj(ref) && !SUPPORTED_REFS.includes(String(ref.resource)) ? String(ref.resource) : null
  switch (s.step) {
    case 'installPlugin':
    case 'installTheme': {
      const kind = s.step === 'installPlugin' ? 'plugin' : 'theme'
      const ref = s.step === 'installPlugin' ? (s.pluginData ?? s.pluginZipFile) : (s.themeData ?? s.themeZipFile)
      const bad = unsupportedRef(ref)
      const label = refLabel(ref)
      if (bad || (isObj(ref) && ['literal', 'vfs'].includes(String(ref.resource)))) {
        return { text: `Install the ${kind} ${label}`, kind: 'skip' }
      }
      const activate = !isObj(s.options) || s.options.activate !== false
      const wporg = isObj(ref) && String(ref.resource).startsWith('wordpress.org/')
      return {
        text: `Install ${wporg ? `the ${label} ${kind}` : `a ${kind}: ${label}`}${activate ? '' : ' (not activated)'}`,
        kind: 'run',
        trust: !wporg,
      }
    }
    case 'activatePlugin':
      return { text: `Activate the ${pluginSlug(s.pluginPath)} plugin`, kind: 'run' }
    case 'activateTheme':
      return { text: `Activate the ${String(s.themeFolderName)} theme`, kind: 'run' }
    case 'setSiteOptions':
      return { text: `Set ${Object.keys(isObj(s.options) ? s.options : {}).join(', ') || 'options'}`, kind: 'run' }
    case 'defineWpConfigConsts':
      return { text: `Define ${Object.keys(isObj(s.consts) ? s.consts : {}).join(', ') || 'constants'}`, kind: 'run' }
    case 'wp-cli': {
      const cmd = Array.isArray(s.command) ? s.command.join(' ') : String(s.command ?? '')
      return { text: `Run ${cmd.startsWith('wp ') ? cmd : `wp ${cmd}`}`.slice(0, 120), kind: 'run', trust: true }
    }
    case 'runPHP':
    case 'runPHPWithOptions':
      return { text: 'Run PHP code', kind: 'run', trust: true }
    case 'setSiteLanguage':
      return { text: `Switch the language to ${String(s.language)}`, kind: 'run' }
    case 'importWxr':
      return unsupportedRef(s.file)
        ? { text: `Import content from ${refLabel(s.file)}`, kind: 'skip' }
        : {
            text: `Import content from ${refLabel(s.file)}`,
            kind: 'run',
            trust: isObj(s.file) && s.file.resource === 'url',
          }
    case 'runSql':
      return unsupportedRef(s.sql)
        ? { text: 'Run SQL', kind: 'skip' }
        : { text: `Run SQL from ${refLabel(s.sql)}`, kind: 'run', trust: isObj(s.sql) && s.sql.resource === 'url' }
    case 'writeFile':
      return unsupportedRef(s.data)
        ? { text: `Write ${shown(s.path)}`, kind: 'skip' }
        : { text: `Write ${shown(s.path)}`, kind: 'run', trust: true }
    case 'writeFiles':
      return isObj(s.filesTree) && s.filesTree.resource === 'literal:directory'
        ? { text: `Write files into ${shown(s.writeToPath)}`, kind: 'run', trust: true }
        : { text: `Write files into ${shown(s.writeToPath)}`, kind: 'skip' }
    case 'mkdir':
      return { text: `Make the folder ${shown(s.path)}`, kind: 'run' }
    case 'rm':
    case 'rmdir':
      return { text: `Delete ${shown(s.path)}`, kind: 'run' }
    case 'cp':
      return { text: `Copy ${shown(s.fromPath)} to ${shown(s.toPath)}`, kind: 'run' }
    case 'mv':
      return { text: `Move ${shown(s.fromPath)} to ${shown(s.toPath)}`, kind: 'run' }
    case 'resetData':
      return { text: 'Delete the posts and comments', kind: 'run' }
    case 'updateUserMeta':
      return { text: `Update user ${String(s.userId)}'s settings`, kind: 'run' }
    // WP Dock installs WordPress, sets the site's address and has one-click login of its own.
    case 'login':
    case 'defineSiteUrl':
    case 'runWpInstallationWizard':
      return { text: s.step, kind: 'silent' }
    case 'enableMultisite':
      return { text: 'Turn on multisite', kind: 'skip' }
    case 'importThemeStarterContent':
      return { text: "Import the theme's starter content", kind: 'skip' }
    case 'importWordPressFiles':
      return { text: 'Replace WordPress with files from a zip', kind: 'skip' }
    case 'unzip':
      return { text: `Unzip into ${shown(s.extractToPath)}`, kind: 'skip' }
    case 'request':
      return { text: 'Send an HTTP request to the site', kind: 'skip' }
    default:
      return { text: `${s.step} (a step WP Dock doesn't know)`, kind: 'skip' }
  }
}

export interface PlaygroundRead {
  name?: string
  description?: string
  settings: BlueprintSettings
  playground: PlaygroundSteps
  /** It runs code or commands, writes files or downloads from outside WordPress.org. */
  needsTrust: boolean
}

/** Read a Playground blueprint: what it would do here, what's skipped, and the environment it asks for. */
export function readPlaygroundBlueprint(data: Json): PlaygroundRead {
  if (data.version !== undefined && data.version !== 1) {
    throw new Error(
      `This is a version ${String(data.version)} Playground blueprint. WP Dock reads version 1 blueprints (the kind without a "version" field) for now.`,
    )
  }
  const steps = stepsOf(data)
  if (steps.length > MAX_STEPS)
    throw new Error(`That blueprint has ${steps.length} steps; WP Dock runs up to ${MAX_STEPS}`)
  const summary: string[] = []
  const skipped: string[] = []
  let needsTrust = false
  for (const s of steps) {
    const d = describe(s)
    if (d.kind === 'run') summary.push(d.text)
    else if (d.kind === 'skip') skipped.push(d.text)
    if (d.kind === 'run' && d.trust) needsTrust = true
  }

  const settings: BlueprintSettings = {}
  const pv = isObj(data.preferredVersions) ? data.preferredVersions : {}
  if (typeof pv.php === 'string' && /^\d+\.\d+$/.test(pv.php)) settings.php = pv.php
  // "latest", "nightly", "beta" or a zip URL all become the latest release here.
  if (typeof pv.wp === 'string' && /^\d+\.\d+(\.\d+)?$/.test(pv.wp)) settings.wordpress = pv.wp

  const meta = isObj(data.meta) ? data.meta : {}
  const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)
  return {
    name: text(meta.title, 80),
    description: text(meta.description, 300) ?? text(data.description, 300),
    settings,
    playground: { json: data, summary, skipped },
    needsTrust,
  }
}

// ---- running ---------------------------------------------------------------------------------------

/** The plugin's folder (or file) name from a pluginPath like /wordpress/wp-content/plugins/x/x.php. */
function pluginSlug(p: unknown): string {
  const rel = String(p ?? '')
    .replace(/^\/?wordpress\/wp-content\/plugins\//, '')
    .replace(/^\/+/, '')
  return rel.split('/')[0].replace(/\.php$/, '')
}

/** Why a WP-CLI command failed: its first warning or error, without the prefix. */
function cliError(res: RunResult): string {
  const lines = `${res.stderr}\n${res.stdout}`
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  return (
    lines.find((l) => l.startsWith('Warning:')) ??
    lines.find((l) => l.startsWith('Error:')) ??
    lines.at(-1) ??
    `exit code ${res.code}`
  ).replace(/^(Warning|Error):\s*/, '')
}

/** A value as a PHP literal, for wp-config constants. */
function phpLiteral(v: unknown): string {
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  if (v === null || v === undefined) return 'null'
  return `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
}

/** Run a Playground blueprint's steps on a freshly installed site. Failures are noted and the rest carry on. */
export async function runPlaygroundSteps(
  site: Site,
  playground: PlaygroundSteps,
  task: Task,
  problems: string[],
): Promise<void> {
  const root = realpathSync(sitePaths(site.path).public)
  const opts = { sitePath: site.path, php: site.php, mysql: site.mysql, timeoutMs: 300_000 }
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'wpdock-blueprint-'))
  let n = 0

  const wp = async (args: string[]) => {
    const res = await wpCli(opts, args, false)
    if (res.code !== 0) throw new Error(cliError(res))
    return res.stdout
  }

  /** A /wordpress/… path from the blueprint, as a path in the site's WordPress folder. */
  const local = (p: unknown): string => {
    const raw = String(p ?? '')
    if (!/^\/wordpress(\/|$)/.test(raw)) throw new Error(`${raw || 'That path'} is outside the WordPress folder`)
    const full = path.resolve(root, `.${raw.slice('/wordpress'.length)}`)
    if (full !== root && !full.startsWith(root + path.sep)) throw new Error(`${raw} is outside the WordPress folder`)
    return full
  }
  /** Make a folder, and check it's really inside the WordPress folder (no symlinks out). */
  const folder = (dir: string) => {
    mkdirSync(dir, { recursive: true })
    const real = realpathSync(dir)
    if (real !== root && !real.startsWith(root + path.sep)) throw new Error(`${dir} is outside the WordPress folder`)
    return dir
  }
  /** Make the folder a file goes in; returns the file. */
  const parentOf = (file: string) => {
    folder(path.dirname(file))
    return file
  }
  /** A path from the blueprint to delete, copy or move, checked through symlinks (the path's own included). */
  const existing = (p: unknown): string => {
    const full = local(p)
    for (const candidate of [full, path.dirname(full)]) {
      if (!existsSync(candidate)) continue
      const real = realpathSync(candidate)
      if (real !== root && !real.startsWith(root + path.sep))
        throw new Error(`${String(p)} is outside the WordPress folder`)
      break
    }
    return full
  }

  /** A local copy of a file resource. */
  const fetchRef = async (ref: unknown): Promise<string> => {
    if (!isObj(ref)) throw new Error("The step doesn't say which file to use")
    switch (ref.resource) {
      case 'url': {
        const url = String(ref.url)
        if (!/^https:\/\//i.test(url)) throw new Error(`Only https:// downloads are allowed (${url})`)
        const file = path.join(
          tmp,
          `${++n}-${path.posix.basename(new URL(url).pathname).replace(/[^\w.-]/g, '_') || 'file'}`,
        )
        await download(url, file, { log: () => {}, progress: () => {} })
        return file
      }
      case 'literal': {
        const file = path.join(tmp, `${++n}-${path.basename(String(ref.name || 'file')).replace(/[^\w.-]/g, '_')}`)
        writeFileSync(file, typeof ref.contents === 'string' ? ref.contents : '', { mode: 0o600 })
        return file
      }
      case 'vfs':
        return existing(ref.path)
      default:
        throw new Error(`WP Dock can't use a ${String(ref.resource)} resource here`)
    }
  }
  const contents = async (data: unknown): Promise<string | Buffer> => {
    if (typeof data === 'string') return data
    return readFileSync(await fetchRef(data))
  }

  const install = async (kind: 'plugin' | 'theme', ref: unknown, options: unknown) => {
    const activate = !isObj(options) || options.activate !== false
    if (!isObj(ref)) throw new Error(`The step doesn't say which ${kind} to install`)
    let source: string
    if (ref.resource === `wordpress.org/${kind}s`) {
      source = String(ref.slug ?? '')
        .trim()
        .toLowerCase()
      if (!SLUG.test(source)) throw new Error(`"${source}" isn't a WordPress.org ${kind} slug`)
    } else if (ref.resource === 'url') {
      source = String(ref.url)
      if (!/^https:\/\//i.test(source)) throw new Error(`Only https:// downloads are allowed (${source})`)
    } else {
      throw new Error(`WP Dock can't install a ${kind} from a ${String(ref.resource)} resource`)
    }
    await wp([kind, 'install', source, '--force', ...(activate ? ['--activate'] : [])])
  }

  /** WP-CLI takes a JSON value with --format=json; strings go as they are. */
  const valueArgs = (v: unknown): string[] =>
    typeof v === 'string'
      ? [v]
      : typeof v === 'boolean'
        ? [v ? '1' : '0']
        : typeof v === 'number'
          ? [String(v)]
          : [JSON.stringify(v), '--format=json']

  const runPhp = async (code: unknown) => {
    // Playground's WordPress is at /wordpress; here it's the site's folder.
    const mapped = String(code ?? '').replace(/(['"])\/?wordpress\//g, `$1${root}/`)
    const file = path.join(tmp, `${++n}-code.php`)
    writeFileSync(file, mapped, { mode: 0o600 })
    // As in Playground, the code loads WordPress itself if it needs it (require 'wordpress/wp-load.php').
    await wp(['eval-file', file, '--skip-wordpress'])
  }

  const step = async (s: Step) => {
    switch (s.step) {
      case 'installPlugin':
        return install('plugin', s.pluginData ?? s.pluginZipFile, s.options)
      case 'installTheme':
        return install('theme', s.themeData ?? s.themeZipFile, s.options)
      case 'activatePlugin':
        return wp(['plugin', 'activate', pluginSlug(s.pluginPath)])
      case 'activateTheme':
        return wp(['theme', 'activate', String(s.themeFolderName ?? '')])
      case 'setSiteOptions':
        for (const [k, v] of Object.entries(isObj(s.options) ? s.options : {})) {
          if (!/^[\w.:-]{1,191}$/.test(k)) throw new Error(`"${k}" isn't an option name`)
          if (k === 'permalink_structure') await wp(['rewrite', 'structure', String(v ?? '')])
          else await wp(['option', 'update', k, ...valueArgs(v)])
        }
        return
      case 'defineWpConfigConsts':
        for (const [k, v] of Object.entries(isObj(s.consts) ? s.consts : {})) {
          if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) throw new Error(`"${k}" isn't a constant name`)
          await wp(['config', 'set', k, phpLiteral(v), '--raw', '--type=constant'])
        }
        return
      case 'wp-cli':
        return wp(wpArgs(s.command))
      case 'runPHP':
        return runPhp(s.code)
      case 'runPHPWithOptions':
        return runPhp(isObj(s.options) ? s.options.code : '')
      case 'setSiteLanguage': {
        const lang = String(s.language ?? '')
        if (!/^[a-z]{2,3}(_[A-Z]{2})?(_[a-z]+)?$/.test(lang))
          throw new Error(`"${lang}" isn't a language code like de_DE`)
        await wp(['language', 'core', 'install', lang, '--activate'])
        // Translations for what's installed; not every plugin and theme has one.
        await wp(['language', 'plugin', 'install', '--all', lang]).catch(() => {})
        await wp(['language', 'theme', 'install', '--all', lang]).catch(() => {})
        return
      }
      case 'importWxr': {
        const file = await fetchRef(s.file)
        await wp(['plugin', 'install', 'wordpress-importer', '--activate'])
        return wp(['import', file, '--authors=create'])
      }
      case 'runSql':
        return wp(['db', 'import', await fetchRef(s.sql)])
      case 'writeFile':
        return writeFileSync(parentOf(local(s.path)), await contents(s.data))
      case 'writeFiles': {
        const base = local(s.writeToPath)
        const tree = isObj(s.filesTree) && isObj(s.filesTree.files) ? s.filesTree.files : {}
        const write = (dir: string, t: Json) => {
          for (const [name, v] of Object.entries(t)) {
            if (!name || name.includes('/') || name === '.' || name === '..')
              throw new Error(`"${name}" isn't a file name`)
            const p = path.join(dir, name)
            if (isObj(v)) write(p, v)
            else writeFileSync(parentOf(p), typeof v === 'string' ? v : '')
          }
        }
        return write(base, tree)
      }
      case 'mkdir':
        return folder(local(s.path))
      case 'rm':
        return rmSync(existing(s.path), { force: true })
      case 'rmdir':
        return rmSync(existing(s.path), { recursive: true, force: true })
      case 'cp': {
        const from = existing(s.fromPath)
        const to = parentOf(local(s.toPath))
        return statSync(from).isDirectory() ? cpSync(from, to, { recursive: true }) : copyFileSync(from, to)
      }
      case 'mv':
        return renameSync(existing(s.fromPath), parentOf(local(s.toPath)))
      case 'resetData':
        return wp([
          'eval',
          'global $wpdb; foreach ( array( $wpdb->posts, $wpdb->postmeta, $wpdb->comments, $wpdb->commentmeta ) as $t ) { $wpdb->query( "DELETE FROM $t" ); $wpdb->query( "ALTER TABLE $t AUTO_INCREMENT = 1" ); }',
        ])
      case 'updateUserMeta':
        for (const [k, v] of Object.entries(isObj(s.meta) ? s.meta : {})) {
          await wp(['user', 'meta', 'update', String(Number(s.userId) || 1), k, ...valueArgs(v)])
        }
        return
    }
  }

  try {
    for (const s of stepsOf(playground.json)) {
      const d = describe(s)
      if (d.kind === 'silent') continue
      if (d.kind === 'skip') {
        task.log(`  Skipped (not available in WP Dock): ${d.text}`)
        continue
      }
      task.log(`${d.text}…`)
      try {
        await step(s)
      } catch (err) {
        const why = (err as Error).message.split('\n')[0]
        problems.push(`${d.text}: ${why}`)
        task.log(`  Couldn't: ${why}`)
      }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

// ---- writing ---------------------------------------------------------------------------------------

/** Removes the sample content and the plugins WordPress comes with, where they exist (a step must never fail in Playground). */
const CLEAN_START_PHP = `<?php
require_once '/wordpress/wp-load.php';
wp_delete_post( 1, true );
wp_delete_post( 2, true );
wp_delete_comment( 1, true );
if ( file_exists( WP_PLUGIN_DIR . '/hello.php' ) ) {
	unlink( WP_PLUGIN_DIR . '/hello.php' );
}
$wpdock_dir = WP_PLUGIN_DIR . '/akismet';
if ( is_dir( $wpdock_dir ) ) {
	$wpdock_files = new RecursiveIteratorIterator( new RecursiveDirectoryIterator( $wpdock_dir, FilesystemIterator::SKIP_DOTS ), RecursiveIteratorIterator::CHILD_FIRST );
	foreach ( $wpdock_files as $wpdock_file ) {
		$wpdock_file->isDir() ? rmdir( $wpdock_file->getPathname() ) : unlink( $wpdock_file->getPathname() );
	}
	rmdir( $wpdock_dir );
}
`

/**
 * A blueprint as Playground's blueprint.json. A blueprint imported from Playground is written back as
 * it came. `left` lists what Playground has no equivalent for.
 */
export function toPlaygroundJson(bp: Blueprint): { json: Json; left: string[] } {
  if (bp.playground) return { json: bp.playground.json, left: [] }
  const s = bp.settings
  const steps: Json[] = []
  if (s.cleanStart) steps.push({ step: 'runPHP', code: CLEAN_START_PHP })
  if (s.theme) {
    steps.push({
      step: 'installTheme',
      themeData: { resource: 'wordpress.org/themes', slug: s.theme },
      options: { activate: true },
    })
  }
  for (const p of s.plugins ?? []) {
    steps.push({
      step: 'installPlugin',
      pluginData: { resource: 'wordpress.org/plugins', slug: p },
      options: { activate: true },
    })
  }
  const options: Json = {}
  if (s.timezone) options.timezone_string = s.timezone
  if (s.discourageSearch) options.blog_public = '0'
  if (Object.keys(options).length) steps.push({ step: 'setSiteOptions', options })
  if (s.permalinks !== undefined) {
    // Setting the option alone leaves the old rewrite rules; this refreshes them too. (Playground's
    // wp-cli step is less dependable, so PHP it is.) Permalink structures never contain quotes.
    steps.push({
      step: 'runPHP',
      code: `<?php\nrequire_once '/wordpress/wp-load.php';\nglobal $wp_rewrite;\n$wp_rewrite->set_permalink_structure( '${s.permalinks}' );\nflush_rewrite_rules();\n`,
    })
  }
  if (s.wpDebug) {
    steps.push({
      step: 'defineWpConfigConsts',
      consts: { WP_DEBUG: true, WP_DEBUG_LOG: true, WP_DEBUG_DISPLAY: false },
    })
  }

  const left = [
    s.webServer && 'the web server',
    s.mysql && 'the MySQL version',
    s.https && 'HTTPS',
    s.xdebug && 'Xdebug',
    s.phpLimits && Object.keys(s.phpLimits).length && 'the PHP limits',
    s.folder && 'the sidebar folder',
  ].filter(Boolean) as string[]

  const json: Json = {
    $schema: PLAYGROUND_SCHEMA,
    meta: { title: bp.name, ...(bp.description ? { description: bp.description } : {}), author: '' },
    landingPage: '/wp-admin/',
    preferredVersions: { php: s.php ?? 'latest', wp: s.wordpress ?? 'latest' },
    login: true,
    steps,
  }
  return { json, left }
}

/** A link that opens the blueprint in WordPress Playground, in the browser. The blueprint travels in the
 * part of the link after #, which browsers don't send to the server. */
export function playgroundUrl(json: Json): string {
  return `https://playground.wordpress.net/#${encodeURIComponent(JSON.stringify(json))}`
}
