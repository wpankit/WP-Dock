/**
 * WP Dock's MCP server (stdio transport), for Claude Desktop, Claude Code and other MCP clients.
 *
 * The client starts it with the WP Dock app binary running as plain Node:
 *   ELECTRON_RUN_AS_NODE=1 "/Applications/WP Dock.app/Contents/MacOS/WP Dock" <Resources>/app.asar.unpacked/out/main/mcp.js
 *
 * It does no work itself: each tool call is forwarded to the running WP Dock app over a unix socket only
 * this macOS user can open (see src/main/control.ts), so progress shows in the app and every request is
 * logged there. If WP Dock isn't open, the first tool call opens it in the background.
 *
 * Messages are newline-delimited JSON-RPC 2.0 on stdin/stdout; diagnostics go to stderr only.
 */
import { execFile, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'

declare const __APP_VERSION__: string

const isWin = process.platform === 'win32'
/** The app's data folder, worked out the way src/main/paths.ts (standardDataDir) does. */
const DATA_DIR =
  process.env.WPDOCK_DATA_DIR ||
  (isWin
    ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'WP Dock')
    : path.join(os.homedir(), 'Library', 'Application Support', 'WP Dock'))
/** src/main/control.ts (controlSocket): a unix socket, or on Windows a named pipe named after the data folder. */
const SOCKET = isWin
  ? `\\\\.\\pipe\\wp-dock-${createHash('sha1').update(DATA_DIR).digest('hex').slice(0, 10)}`
  : path.join(DATA_DIR, 'run', 'control.sock')
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']

type Json = null | boolean | number | string | Json[] | { [k: string]: Json }
type Schema = { [k: string]: Json }

interface Tool {
  name: string
  title: string
  description: string
  inputSchema: Schema
  annotations: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean }
}

const SITE: Schema = { type: 'string', description: 'The site: its id, name or address, as list_sites shows them.' }
const object = (properties: Schema, required: string[] = []): Schema => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})
const readOnly = { readOnlyHint: true, openWorldHint: false }
const changes = { readOnlyHint: false, destructiveHint: false, openWorldHint: false }

const TOOLS: Tool[] = [
  {
    name: 'list_sites',
    title: 'List sites',
    description:
      'Lists the WordPress sites in WP Dock with their URL, status (running/stopped), sidebar folder, PHP, MySQL and web server versions, and wordpressRoot: the folder with WordPress files, which you can read and edit directly. Also lists the PHP/MySQL versions and web servers available for create_site and change_environment.',
    inputSchema: object({}),
    annotations: readOnly,
  },
  {
    name: 'get_site',
    title: 'Site details',
    description:
      'Details of one site: URL, paths, WordPress admin user, database name and credentials (local only), PHP limits, whether WP_DEBUG is on, log file paths and backups.',
    inputSchema: object({ site: SITE }, ['site']),
    annotations: readOnly,
  },
  {
    name: 'start_site',
    title: 'Start site',
    description: 'Starts a site (its PHP, MySQL and web server) and returns its URL.',
    inputSchema: object({ site: SITE }, ['site']),
    annotations: { ...changes, idempotentHint: true },
  },
  {
    name: 'stop_site',
    title: 'Stop site',
    description: 'Stops a running site.',
    inputSchema: object({ site: SITE }, ['site']),
    annotations: { ...changes, idempotentHint: true },
  },
  {
    name: 'run_wp_cli',
    title: 'Run WP-CLI',
    description:
      'Runs a WP-CLI command on a site with its own PHP and database (a stopped site gets its database started for the command). Pass the arguments without "wp", e.g. ["plugin", "list", "--format=json"] or ["option", "update", "blogname", "My Site"]. Use it for plugins, themes, options, users, posts, cache, cron, search-replace and "db query" (the way to change data with SQL). Returns the exit code, stdout and stderr. Prefer --format=json for lists.',
    inputSchema: object(
      {
        site: SITE,
        args: {
          type: 'array',
          items: { type: 'string' },
          description: 'WP-CLI arguments without the leading "wp", one per item.',
        },
        timeout_seconds: {
          type: 'integer',
          minimum: 5,
          maximum: 900,
          description: 'Stop the command after this long. Default 120.',
        },
      },
      ['site', 'args'],
    ),
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  },
  {
    name: 'read_log',
    title: 'Read a log',
    description:
      'The last lines of a site log: "php" (PHP errors), "debug" (wp-content/debug.log, written when WP_DEBUG is on), "web" (nginx/Apache/Caddy errors), "fpm" (PHP-FPM) or "mysql". Start with php and debug when a page shows an error.',
    inputSchema: object(
      {
        site: SITE,
        log: { type: 'string', enum: ['php', 'debug', 'web', 'fpm', 'mysql'] },
        lines: { type: 'integer', minimum: 1, maximum: 2000, description: 'How many lines from the end. Default 100.' },
      },
      ['site', 'log'],
    ),
    annotations: readOnly,
  },
  {
    name: 'query_database',
    title: 'Query the database',
    description:
      'Runs one read-only SQL statement (SELECT, SHOW, DESCRIBE, EXPLAIN or WITH … SELECT) on the site\'s WordPress database and returns tab-separated rows with a header line, up to 500 rows. Table names use the site\'s prefix (usually wp_; SHOW TABLES lists them). To change data, use run_wp_cli with ["db", "query", "…"].',
    inputSchema: object({ site: SITE, sql: { type: 'string', description: 'One SQL statement.' } }, ['site', 'sql']),
    annotations: readOnly,
  },
  {
    name: 'create_site',
    title: 'Create site',
    description:
      'Creates a new WordPress site with its own PHP, MySQL and web server, installs WordPress and starts it (about a minute). Returns its URL, folder and admin login. Versions default to WP Dock’s defaults (or the blueprint’s); list_sites shows what is available.',
    inputSchema: object(
      {
        name: { type: 'string', description: 'Site name; the address becomes <name>.localhost.' },
        php: { type: 'string', description: 'PHP version, e.g. "8.3".' },
        mysql: { type: 'string', description: 'MySQL version, e.g. "8.4".' },
        web_server: { type: 'string', enum: ['nginx', 'apache', 'caddy'] },
        wordpress_version: { type: 'string', description: 'e.g. "6.8" or "latest" (default).' },
        folder: { type: 'string', description: 'Sidebar folder to file the site in; created if needed.' },
        blueprint: {
          type: 'string',
          description:
            'Name of a blueprint (list_sites lists them) to set the site up from: its plugins, theme and settings, or a saved copy of a site. Versions given here override its own.',
        },
      },
      ['name'],
    ),
    annotations: { ...changes, openWorldHint: true },
  },
  {
    name: 'change_environment',
    title: 'Change PHP, MySQL or web server',
    description:
      "Switches a site to another PHP version, MySQL version or web server, restarting it if it's running. Changing MySQL moves the data with a dump and import. Useful for testing code on several PHP versions.",
    inputSchema: object(
      {
        site: SITE,
        php: { type: 'string', description: 'e.g. "8.4"' },
        mysql: { type: 'string', description: 'e.g. "8.0"' },
        web_server: { type: 'string', enum: ['nginx', 'apache', 'caddy'] },
      },
      ['site'],
    ),
    annotations: changes,
  },
  {
    name: 'set_wp_debug',
    title: 'Turn WP_DEBUG on or off',
    description:
      'Turns WP_DEBUG on or off in wp-config.php. When on, PHP notices and WordPress errors are written to wp-content/debug.log (read_log with log "debug") and never shown on the page.',
    inputSchema: object({ site: SITE, enabled: { type: 'boolean' } }, ['site', 'enabled']),
    annotations: { ...changes, idempotentHint: true },
  },
  {
    name: 'create_backup',
    title: 'Back up a site',
    description:
      "Saves a backup of the site's files and database inside WP Dock. Make one before risky changes; the user can restore it from the site's Backups tab.",
    inputSchema: object(
      { site: SITE, label: { type: 'string', description: 'A short note, e.g. "Before updating plugins".' } },
      ['site'],
    ),
    annotations: changes,
  },
  {
    name: 'update_wordpress',
    title: 'Update WordPress',
    description:
      "Updates a site's WordPress core files and database to the latest release, or to a newer version you name. Plugins, themes and content are left alone. Makes a backup first unless backup is false.",
    inputSchema: object(
      {
        site: SITE,
        version: { type: 'string', description: 'A newer release, e.g. "7.2.1". Defaults to the latest.' },
        backup: { type: 'boolean', description: 'Back up the site first (default true).' },
      },
      ['site'],
    ),
    annotations: changes,
  },
  {
    name: 'list_plugins',
    title: 'List plugins and themes',
    description:
      "Lists a site's plugins and themes with their status, version and any available update (checked with wordpress.org).",
    inputSchema: object(
      {
        site: SITE,
        refresh: { type: 'boolean', description: 'Check for updates again (default true); false uses the last check.' },
      },
      ['site'],
    ),
    annotations: readOnly,
  },
  {
    name: 'update_plugins',
    title: 'Update plugins and themes',
    description:
      'Updates plugins and themes to their latest versions. Name them, or leave both lists empty to update everything that has an update. Makes a backup first unless backup is false.',
    inputSchema: object(
      {
        site: SITE,
        plugins: { type: 'array', items: { type: 'string' }, description: 'Plugin names (folder slugs) to update.' },
        themes: { type: 'array', items: { type: 'string' }, description: 'Theme names (folder slugs) to update.' },
        backup: { type: 'boolean', description: 'Back up the site first (default true).' },
      },
      ['site'],
    ),
    annotations: changes,
  },
  {
    name: 'checkpoint_database',
    title: 'Checkpoint the database',
    description:
      "Saves just the site's database, in seconds. Make one before changing data with WP-CLI or a plugin, then restore_backup rolls it back if needed.",
    inputSchema: object(
      { site: SITE, label: { type: 'string', description: 'A short note, e.g. "Before the import".' } },
      ['site'],
    ),
    annotations: changes,
  },
  {
    name: 'list_backups',
    title: 'List backups',
    description: "Lists a site's backups and database checkpoints, newest first, with their ids.",
    inputSchema: object({ site: SITE }, ['site']),
    annotations: readOnly,
  },
  {
    name: 'restore_backup',
    title: 'Restore a backup',
    description:
      'Puts a site back to a backup (files and database) or a database checkpoint (database only). The current state is saved first, so the restore can be undone the same way.',
    inputSchema: object({ site: SITE, backup: { type: 'string', description: 'The backup id, from list_backups.' } }, [
      'site',
      'backup',
    ]),
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  },
  {
    name: 'list_abilities',
    title: "List the site's abilities",
    description:
      "Lists the abilities registered on a site through the WordPress Abilities API (WordPress 6.9+): what WordPress itself and the site's plugins say they can do, each with a name, description, category, input and output JSON schemas and whether it's read-only or destructive. Run one with run_ability. No MCP Adapter plugin is needed.",
    inputSchema: object(
      { site: SITE, category: { type: 'string', description: 'Only abilities in this category, e.g. "site".' } },
      ['site'],
    ),
    annotations: readOnly,
  },
  {
    name: 'run_ability',
    title: 'Run an ability',
    description:
      "Runs one of a site's abilities (from list_abilities) as the site's administrator, with input matching its input schema, and returns its result. WordPress checks the input, the permission and the output as it would for any caller. Abilities that aren't read-only can change the site.",
    inputSchema: object(
      {
        site: SITE,
        ability: { type: 'string', description: 'The ability\'s name, e.g. "core/get-site-info".' },
        input: { description: "The ability's input, matching its input_schema. Leave out when it takes none." },
        timeout_seconds: {
          type: 'integer',
          minimum: 5,
          maximum: 900,
          description: 'Stop after this long. Default 120.',
        },
      },
      ['site', 'ability'],
    ),
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  },
  {
    name: 'scaffold',
    title: 'Scaffold a plugin, block, theme or tests',
    description:
      'Creates starter code on a site and returns its folder and files: "plugin" (a plugin with readme, via WP-CLI), "block" (a plugin with one dynamic block: block.json, render.php and plain-JavaScript editor code, no build step), "block_theme" (theme.json, templates and template parts), "child_theme" (of parent, or of the active theme), "plugin_tests" or "theme_tests" (PHPUnit setup and a GitHub Actions workflow for an existing plugin or theme). Then edit the files directly.',
    inputSchema: object(
      {
        site: SITE,
        kind: {
          type: 'string',
          enum: ['plugin', 'block', 'block_theme', 'child_theme', 'plugin_tests', 'theme_tests'],
        },
        slug: {
          type: 'string',
          description:
            'The folder name: lowercase letters, digits and dashes, e.g. "team-members". For plugin_tests/theme_tests, the existing plugin or theme folder.',
        },
        name: {
          type: 'string',
          description: 'The human name, e.g. "Team Members". Defaults to one made from the slug.',
        },
        parent: {
          type: 'string',
          description: "child_theme only: the parent theme's folder. Defaults to the active theme.",
        },
        namespace: {
          type: 'string',
          description: 'block only: the first part of the block name (namespace/slug). Defaults to the slug.',
        },
        activate: { type: 'boolean', description: 'Activate the new plugin or theme. Default false.' },
      },
      ['site', 'kind', 'slug'],
    ),
    annotations: changes,
  },
  {
    name: 'list_ai_changes',
    title: 'List AI changes',
    description:
      'What AI sessions (this conversation and up to two before it) changed on a site: the files added, changed or deleted in the WordPress folder since each session started (outside uploads and caches, by anyone), and whether a database checkpoint was saved before its first change. WP Dock keeps track automatically from the first tool call that names the site.',
    inputSchema: object({ site: SITE }, ['site']),
    annotations: readOnly,
  },
  {
    name: 'undo_ai_changes',
    title: 'Undo AI changes',
    description:
      "Puts a site back the way it was when an AI session started: changed and deleted files are restored, added files removed, and the database rolled back to the checkpoint saved before the session's first change. The current state is backed up first, so this can be undone with restore_backup. Without session, undoes this conversation's changes. Only when the user asks for it.",
    inputSchema: object(
      {
        site: SITE,
        session: { type: 'string', description: 'A session id from list_ai_changes. Defaults to this conversation.' },
      },
      ['site'],
    ),
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  },
  {
    name: 'preview_search_replace',
    title: 'Preview a search & replace',
    description:
      "A dry run of a search & replace across a site's database: which tables and columns would change, how many rows, and up to 40 examples with context. Changes nothing. Serialized PHP values are unserialized first, so their lengths stay right. Show the user the result before search_replace.",
    inputSchema: object(
      {
        site: SITE,
        search: { type: 'string', description: 'The text to find, e.g. "http://old.test".' },
        replace: { type: 'string', description: 'What to put in its place.' },
        escaped: {
          type: 'boolean',
          description:
            'Also replace the JSON-escaped form (http:\\/\\/old.test), as block attributes and JSON options store URLs. Default true.',
        },
        regex: {
          type: 'boolean',
          description: 'search is a PCRE regular expression, without delimiters. Default false.',
        },
        all_tables: {
          type: 'boolean',
          description: "Every table in the database, not only those with the site's table prefix. Default false.",
        },
        skip_guid: { type: 'boolean', description: 'Leave wp_posts.guid alone. Default true.' },
      },
      ['site', 'search', 'replace'],
    ),
    annotations: readOnly,
  },
  {
    name: 'search_replace',
    title: 'Search & replace',
    description:
      'Runs a search & replace across the database, with the same options as preview_search_replace (run that first). A database checkpoint is saved just before; restore_backup with the returned checkpoint id undoes it.',
    inputSchema: object(
      {
        site: SITE,
        search: { type: 'string' },
        replace: { type: 'string' },
        escaped: { type: 'boolean' },
        regex: { type: 'boolean' },
        all_tables: { type: 'boolean' },
        skip_guid: { type: 'boolean' },
      },
      ['site', 'search', 'replace'],
    ),
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  },
  {
    name: 'list_cron_events',
    title: 'List cron events',
    description:
      "A site's scheduled WP-Cron events (hook, next run, schedule, arguments), the schedules registered, and on a running site whether WordPress can reach its own wp-cron.php so events fire by themselves.",
    inputSchema: object({ site: SITE }, ['site']),
    annotations: readOnly,
  },
  {
    name: 'run_cron_event',
    title: 'Run a cron event now',
    description:
      'Runs every scheduled event with this hook now, as WP-Cron would, and returns its output. A database checkpoint is saved first.',
    inputSchema: object({ site: SITE, hook: { type: 'string', description: 'The hook, from list_cron_events.' } }, [
      'site',
      'hook',
    ]),
    annotations: changes,
  },
  {
    name: 'delete_cron_event',
    title: 'Delete a cron event',
    description:
      'Unschedules every event with this hook (a database checkpoint is saved first). A plugin that schedules it on load will add it back. Only when the user asks.',
    inputSchema: object({ site: SITE, hook: { type: 'string' } }, ['site', 'hook']),
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  },
]

const INSTRUCTIONS = `WP Dock runs local WordPress sites on this ${isWin ? 'PC' : 'Mac'}, each with its own PHP, MySQL and web server.
Start with list_sites: it gives each site's URL, status and wordpressRoot (the WordPress files, which you can read and edit directly).
Use run_wp_cli for WordPress changes (plugins, themes, options, users, content), preview_search_replace then search_replace to swap text such as a domain across the database, list_cron_events / run_cron_event for scheduled tasks, query_database for read-only SQL, and read_log to debug errors (set_wp_debug turns on wp-content/debug.log).
Make a backup with create_backup before risky changes, or checkpoint_database before changing data; restore_backup undoes either. list_plugins and update_plugins handle plugin and theme updates. Sites can only be deleted by the user, in the WP Dock app.
WP Dock also keeps track of what this conversation changes on each site it names (files, and a database checkpoint before the first change): list_ai_changes shows it, and undo_ai_changes puts it all back when the user asks.
list_abilities and run_ability use what a site's own plugins offer through the WordPress Abilities API. scaffold starts new plugins, blocks, themes and test setups.`

// ---- talking to the WP Dock app --------------------------------------------------------------------

let clientName = 'MCP client'
/** This connection (one per conversation), so WP Dock can list and undo what it changed. */
const SESSION = randomUUID()

function request(method: string, params: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(SOCKET)
    let buf = ''
    sock.setEncoding('utf8')
    sock.once('connect', () =>
      sock.write(JSON.stringify({ method, params, client: clientName, session: SESSION }) + '\n'),
    )
    sock.on('data', (chunk: string) => (buf += chunk))
    sock.once('error', reject)
    sock.once('close', () => {
      if (!buf) return reject(Object.assign(new Error('WP Dock closed the connection'), { code: 'ECLOSED' }))
      try {
        const reply = JSON.parse(buf) as { ok: boolean; result?: unknown; error?: string }
        if (reply.ok) resolve(reply.result)
        else reject(new Error(reply.error || 'WP Dock reported an error'))
      } catch {
        reject(new Error('WP Dock sent an unreadable reply'))
      }
    })
  })
}

const notRunning = (err: unknown) => ['ENOENT', 'ECONNREFUSED'].includes((err as { code?: string }).code ?? '')
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** The installed app this script belongs to, e.g. /Applications/WP Dock.app or WP Dock.exe (not in development). */
function appBundle(): string | null {
  if (isWin) return path.basename(process.execPath) === 'WP Dock.exe' ? process.execPath : null
  const bundle = path.resolve(process.execPath, '..', '..', '..')
  return path.basename(bundle) === 'WP Dock.app' ? bundle : null
}

/** Start WP Dock without bringing it to the front (macOS), or as its own process (Windows). */
function launch(bundle: string): Promise<void> {
  if (!isWin) return new Promise<void>((resolve) => execFile('/usr/bin/open', ['-g', bundle], () => resolve()))
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  spawn(bundle, [], { detached: true, stdio: 'ignore', env }).unref()
  return Promise.resolve()
}

/** True when the user switched off "Allow AI tools" in WP Dock → Settings (the app then closes the socket). */
function aiToolsOff(): boolean {
  try {
    return (
      (JSON.parse(readFileSync(path.join(DATA_DIR, 'settings.json'), 'utf8')) as { aiAccess?: boolean }).aiAccess ===
      false
    )
  } catch {
    return false
  }
}

async function openApp(): Promise<void> {
  if (aiToolsOff()) {
    throw new Error(
      'AI tools are turned off in WP Dock. Turn on "Allow AI tools" in WP Dock → Settings, then try again.',
    )
  }
  const bundle = appBundle()
  if (!bundle) throw new Error("WP Dock isn't running. Open it and try again.")
  await launch(bundle)
  for (let i = 0; i < 60; i++) {
    await sleep(500)
    try {
      await request('ping', {})
      return
    } catch (err) {
      if (!notRunning(err)) return // it answered (an unknown-method error is fine)
    }
  }
  throw new Error("Couldn't reach WP Dock. Make sure it's open and that AI tools are allowed in WP Dock → Settings.")
}

async function callApp(method: string, params: unknown): Promise<unknown> {
  try {
    return await request(method, params)
  } catch (err) {
    if (!notRunning(err)) throw err
  }
  await openApp()
  return request(method, params)
}

async function callTool(name: string, args: unknown) {
  if (!TOOLS.some((t) => t.name === name)) {
    return { content: [{ type: 'text', text: `Unknown tool ${name}` }], isError: true }
  }
  try {
    const result = await callApp(name, args ?? {})
    const text = typeof result === 'string' ? result : JSON.stringify(result, null, 2)
    return { content: [{ type: 'text', text }] }
  } catch (err) {
    return { content: [{ type: 'text', text: (err as Error).message }], isError: true }
  }
}

// ---- JSON-RPC over stdio -----------------------------------------------------------------------------

interface Message {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: Record<string, unknown>
}

const send = (msg: unknown) => process.stdout.write(JSON.stringify(msg) + '\n')
const reply = (id: Message['id'], result: unknown) => ({ jsonrpc: '2.0', id, result })
const fail = (id: Message['id'], code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } })

async function handle(msg: Message): Promise<unknown | null> {
  const isRequest = msg.id !== undefined && msg.id !== null
  if (typeof msg.method !== 'string') return isRequest ? fail(msg.id, -32600, 'Invalid request') : null
  switch (msg.method) {
    case 'initialize': {
      const p = msg.params ?? {}
      const asked = String(p.protocolVersion ?? '')
      const info = p.clientInfo as { name?: unknown } | undefined
      if (typeof info?.name === 'string') clientName = info.name.slice(0, 60)
      return reply(msg.id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[1],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'wp-dock', title: 'WP Dock', version: __APP_VERSION__ },
        instructions: INSTRUCTIONS,
      })
    }
    case 'ping':
      return reply(msg.id, {})
    case 'tools/list':
      return reply(msg.id, { tools: TOOLS })
    case 'tools/call': {
      const p = msg.params ?? {}
      return reply(msg.id, await callTool(String(p.name ?? ''), p.arguments))
    }
    default:
      // Notifications (initialized, cancelled, …) need no answer.
      return isRequest ? fail(msg.id, -32601, `Method not found: ${msg.method}`) : null
  }
}

const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  if (!line.trim()) return
  let parsed: Message | Message[]
  try {
    parsed = JSON.parse(line) as Message | Message[]
  } catch {
    send(fail(null, -32700, 'Parse error'))
    return
  }
  if (Array.isArray(parsed)) {
    void Promise.all(parsed.map(handle)).then((out) => {
      const replies = out.filter((r) => r !== null)
      if (replies.length) send(replies)
    })
  } else {
    void handle(parsed).then((r) => r !== null && send(r))
  }
})
rl.on('close', () => process.exit(0))
process.stdout.on('error', () => process.exit(0))
