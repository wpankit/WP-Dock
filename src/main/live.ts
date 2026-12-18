import { spawn } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { LiveConnection, LiveInfo, PullNewSiteInput, PullOptions } from '../shared/types'
import { nearestMysql, nearestPhp } from './catalog'
import { configureWpConfig, finishImport, humanSize, importDump, tablePrefix, wpVersionOf } from './importer'
import { dataPath, sitePaths } from './paths'
import { isWin, notInWindowsBeta } from './platform'
import { wpCli } from './services/php'
import { writeBackup } from './site-ops'
import type { SiteManager } from './sites'
import type { Task } from './tasks'
import { run } from './util/proc'

/*
 * Copying a live WordPress site over SSH. WP Dock signs in the way `ssh` does on this Mac (keys, the
 * agent and ~/.ssh/config), never with a password, and only reads from the server:
 *   - the database through the server's WP-CLI (`wp db export`), or mysqldump with the credentials in
 *     wp-config.php when the server has no WP-CLI;
 *   - the files with rsync, or tar when the server has no rsync.
 * New host keys are remembered in WP Dock's own known_hosts file; ~/.ssh/known_hosts is read, never written.
 */

const SSH = '/usr/bin/ssh'
const RSYNC = '/usr/bin/rsync'

/** Never copied from the server: its config and PHP settings, caches, and backup plugins' archives. */
const EXCLUDES = [
  'wp-config.php',
  '.user.ini',
  'php.ini',
  'wp-content/cache/',
  'wp-content/object-cache.php',
  'wp-content/advanced-cache.php',
  'wp-content/db.php',
  'wp-content/ai1wm-backups/',
  'wp-content/updraft/',
  'wp-content/backups-dup-lite/',
  'wp-content/backups-dup-pro/',
  'wp-content/wpvividbackups/',
]

export const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

/** Check what the user typed, and return it trimmed. */
export function checkConnection(c: LiveConnection): LiveConnection {
  // It drives ssh, rsync and tar the Unix way; Windows needs its own version of that.
  if (isWin) notInWindowsBeta('Pulling a site from a live server')
  const ssh = (c.ssh ?? '').trim()
  const remotePath = (c.path ?? '').trim().replace(/\/+$/, '') || '/'
  const identityFile = c.identityFile?.trim() || undefined
  if (!/^[A-Za-z0-9_.%+-]+(@[A-Za-z0-9_.:[\]-]+)?$/.test(ssh) || ssh.startsWith('-')) {
    throw new Error('Enter the SSH address as user@host (or a Host name from your ~/.ssh/config)')
  }
  if (c.port !== undefined && (!Number.isInteger(c.port) || c.port < 1 || c.port > 65535)) {
    throw new Error('The SSH port must be a number from 1 to 65535')
  }
  if (!remotePath.startsWith('/') || /[\0\n\r]/.test(remotePath)) {
    throw new Error('Enter the full path of the WordPress folder on the server, starting with /')
  }
  if (identityFile && !(path.isAbsolute(expand(identityFile)) && existsSync(expand(identityFile)))) {
    throw new Error(`SSH key not found: ${identityFile}`)
  }
  return {
    ssh,
    path: remotePath,
    ...(c.port && c.port !== 22 ? { port: c.port } : {}),
    ...(identityFile ? { identityFile } : {}),
  }
}

const expand = (p: string) => p.replace(/^~(?=\/)/, os.homedir())

/** Options for every ssh call: no prompts, and WP Dock's own known_hosts for new servers. */
function sshOptions(c: LiveConnection): string[] {
  const knownHosts = dataPath('ssh', 'known_hosts')
  mkdirSync(path.dirname(knownHosts), { recursive: true })
  const args = [
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=20',
    '-o',
    'ServerAliveInterval=30',
    '-o',
    'StrictHostKeyChecking=accept-new',
    '-o',
    `UserKnownHostsFile="${knownHosts}" ~/.ssh/known_hosts`,
  ]
  if (c.port) args.push('-p', String(c.port))
  if (c.identityFile) args.push('-i', expand(c.identityFile), '-o', 'IdentitiesOnly=yes')
  return args
}

/** ssh arguments that run `script` with POSIX sh on the server, with `args` as $1, $2, … */
function sshCommand(c: LiveConnection, script: string, args: string[]): string[] {
  return [...sshOptions(c), '--', c.ssh, ['sh', '-c', shq(script), 'wpdock', ...args.map(shq)].join(' ')]
}

/** Turn ssh's own errors into something a person can act on. */
function sshError(stderr: string, code: number | null): Error {
  const text = stderr.trim()
  const last =
    text
      .split('\n')
      .filter((l) => !/^Warning: Permanently added/.test(l))
      .pop() ?? ''
  if (/Permission denied \(/.test(text)) {
    return new Error(
      "The server didn't accept your SSH key. WP Dock signs in with your SSH keys or ssh-agent (not a password): check that `ssh` works in Terminal without asking for a password, or choose the key to use.",
    )
  }
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed/.test(text)) {
    return new Error(
      "The server's SSH host key doesn't match the one seen before. If the server was rebuilt, remove its old key from known_hosts.",
    )
  }
  if (/Could not resolve hostname/.test(text)) return new Error(`Can't find that server: ${last}`)
  if (/Connection refused|timed out|No route to host/.test(text))
    return new Error(`Can't connect to the server: ${last}`)
  return new Error(last || `ssh failed (exit code ${code})`)
}

async function remote(c: LiveConnection, script: string, args: string[] = [], timeoutMs = 120_000): Promise<string> {
  const res = await run(SSH, sshCommand(c, script, args), { timeout: timeoutMs })
  if (res.code !== 0) throw sshError(res.stderr, res.code)
  return res.stdout
}

// ---- looking at the server -------------------------------------------------------------------------

const PROBE = String.raw`
cd "$1" 2>/dev/null || { echo "error=nofolder"; exit 0; }
if [ -f wp-config.php ]; then cfg=wp-config.php; elif [ -f ../wp-config.php ]; then cfg=../wp-config.php; else cfg=; fi
if [ -z "$cfg" ] || [ ! -f wp-includes/version.php ]; then echo "error=nowp"; exit 0; fi
echo "wpversion=$(sed -n "s/^\$wp_version *= *'\([^']*\)'.*/\1/p" wp-includes/version.php)"
echo "php=$(php -r 'echo PHP_VERSION;' 2>/dev/null)"
if command -v wp >/dev/null 2>&1 && wp core is-installed --skip-plugins --skip-themes >/dev/null 2>&1; then
  echo "wpcli=1"
  echo "home=$(wp option get home --skip-plugins --skip-themes 2>/dev/null)"
  echo "prefix=$(wp config get table_prefix --skip-plugins --skip-themes 2>/dev/null)"
  echo "mysql=$(wp db query 'SELECT VERSION()' --skip-column-names --skip-plugins --skip-themes 2>/dev/null)"
fi
command -v mysqldump >/dev/null 2>&1 && echo "mysqldump=1"
command -v rsync >/dev/null 2>&1 && echo "rsync=1"
command -v gzip >/dev/null 2>&1 && echo "gzip=1"
echo "total=$(du -sk . 2>/dev/null | cut -f1)"
echo "uploads=$(du -sk wp-content/uploads 2>/dev/null | cut -f1)"
echo "config-begin"
cat "$cfg"
echo
echo "config-end"
`

/** Database credentials from wp-config.php, for servers without WP-CLI. */
interface DbCredentials {
  name: string
  user: string
  password: string
  host: string
}

/** What a look at the server found, including what only the main process needs. */
export interface Probe {
  info: LiveInfo
  creds: DbCredentials | null
  gzip: boolean
}

function defineIn(config: string, name: string): string | null {
  const m = config.match(new RegExp(`define\\(\\s*['"]${name}['"]\\s*,\\s*(['"])((?:\\\\.|(?!\\1).)*)\\1\\s*\\)`))
  return m ? m[2].replace(/\\(['"\\])/g, '$1') : null
}

function parseProbe(out: string): Probe {
  const [head, rest = ''] = out.split('\nconfig-begin\n')
  const config = rest.replace(/\n?config-end\n?$/, '')
  const kv: Record<string, string> = {}
  for (const line of head.split('\n')) {
    const i = line.indexOf('=')
    if (i > 0) kv[line.slice(0, i).trim()] = line.slice(i + 1).trim()
  }
  if (kv.error === 'nofolder') throw new Error("That folder doesn't exist on the server")
  if (kv.error === 'nowp')
    throw new Error("That folder on the server isn't a WordPress site (no wp-config.php or wp-includes)")
  const name = defineIn(config, 'DB_NAME')
  const user = defineIn(config, 'DB_USER')
  const creds =
    name && user
      ? {
          name,
          user,
          password: defineIn(config, 'DB_PASSWORD') ?? '',
          host: defineIn(config, 'DB_HOST') ?? 'localhost',
        }
      : null
  const prefix = kv.prefix || config.match(/\$table_prefix\s*=\s*['"]([A-Za-z0-9_]+)['"]/)?.[1] || 'wp_'
  const dbVia = kv.wpcli ? 'wp-cli' : kv.mysqldump && creds ? 'mysqldump' : null
  if (!dbVia) {
    throw new Error(
      kv.mysqldump
        ? "The server has no WP-CLI, and the database settings in wp-config.php can't be read, so the database can't be copied"
        : 'The server has neither WP-CLI nor mysqldump, so the database can’t be copied',
    )
  }
  const kb = (v?: string) => (v && /^\d+$/.test(v) ? Number(v) * 1024 : null)
  const mysqlVersion = (kv.mysql ?? '').split('-')[0]
  return {
    info: {
      homeUrl: kv.home ?? '',
      wpVersion: kv.wpversion ?? '',
      phpVersion: kv.php ?? '',
      mysqlVersion,
      bytes: kb(kv.total),
      uploadsBytes: kb(kv.uploads),
      prefix: /^[A-Za-z0-9_]+$/.test(prefix) ? prefix : 'wp_',
      dbVia,
      filesVia: kv.rsync ? 'rsync' : 'tar',
      suggested: { php: nearestPhp(kv.php || '8.2'), mysql: nearestMysql(mysqlVersion || '8.0') },
    },
    creds: dbVia === 'mysqldump' ? creds : null,
    gzip: !!kv.gzip,
  }
}

/** Sign in to the server and look at the site: versions, sizes, and how to copy it. */
export async function probeLive(c: LiveConnection): Promise<Probe> {
  return parseProbe(await remote(c, PROBE, [c.path], 180_000))
}

function logProbe({ info }: Probe, task: Task) {
  const size = info.bytes ? `, ${humanSize(info.bytes)}` : ''
  task.log(
    `Live site: ${info.homeUrl || '(address unknown)'}, WordPress ${info.wpVersion || '?'}, PHP ${info.phpVersion || '?'}${size}`,
  )
  task.log(`Database through ${info.dbVia === 'wp-cli' ? 'WP-CLI' : 'mysqldump'}, files through ${info.filesVia}`)
}

// ---- copying the database --------------------------------------------------------------------------

/** host, host:port or host:/socket, as in DB_HOST (an optional "p:" asks for a persistent connection). */
export function parseDbHost(host: string): { host?: string; port?: string; socket?: string } {
  const h = host.replace(/^p:/, '').trim()
  const i = h.indexOf(':', h.startsWith('[') ? h.indexOf(']') : 0)
  if (i === -1) return { host: h || 'localhost' }
  const name = h.slice(0, i) || 'localhost'
  const extra = h.slice(i + 1)
  return extra.startsWith('/')
    ? { host: name, socket: extra }
    : /^\d+$/.test(extra)
      ? { host: name, port: extra }
      : { host: h }
}

const WPCLI_DUMP = String.raw`
cd "$1" || exit 3
{ wp db export - --single-transaction --quick --skip-plugins --skip-themes; echo "wpdock-exit=$?" >&2; } | $2
`
const MYSQLDUMP = String.raw`
IFS= read -r MYSQL_PWD; export MYSQL_PWD
db=$1; user=$2; host=$3; port=$4; socket=$5; pack=$6
set -- --single-transaction --quick --no-tablespaces --user="$user"
[ -n "$host" ] && set -- "$@" --host="$host"
[ -n "$port" ] && set -- "$@" --port="$port"
[ -n "$socket" ] && set -- "$@" --socket="$socket"
{ mysqldump "$@" "$db"; echo "wpdock-exit=$?" >&2; } | $pack
`

/**
 * Dump the live database into `dir`, gzipped when the server has gzip. Returns the dump's path.
 */
export async function pullDatabase(c: LiveConnection, probe: Probe, dir: string, task: Task): Promise<string> {
  mkdirSync(dir, { recursive: true })
  const pack = probe.gzip ? 'gzip -c' : 'cat'
  const file = path.join(dir, probe.gzip ? 'database.sql.gz' : 'database.sql')
  let args: string[]
  let input: string | undefined
  if (probe.info.dbVia === 'wp-cli') {
    task.log('Exporting the database with WP-CLI on the server…')
    args = sshCommand(c, WPCLI_DUMP, [c.path, pack])
  } else {
    const creds = probe.creds!
    const h = parseDbHost(creds.host)
    task.log('Exporting the database with mysqldump on the server…')
    args = sshCommand(c, MYSQLDUMP, [creds.name, creds.user, h.host ?? '', h.port ?? '', h.socket ?? '', pack])
    input = `${creds.password}\n`
  }

  let received = 0
  let nextLog = 25 * 1024 ** 2
  task.progress(undefined)
  const stderr = await new Promise<string>((resolve, reject) => {
    const child = spawn(SSH, args, { stdio: ['pipe', 'pipe', 'pipe'] })
    const out = createWriteStream(file)
    let err = ''
    child.stdout.on('data', (chunk: Buffer) => {
      received += chunk.length
      if (received >= nextLog) {
        task.log(`  ${humanSize(received)} received`)
        nextLog += 25 * 1024 ** 2
      }
    })
    child.stdout.pipe(out)
    child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString()))
    child.on('error', (e) => {
      out.destroy()
      reject(e)
    })
    child.stdin.end(input ?? '')
    let exitCode: number | null = null
    let finished = false
    const done = () => {
      if (exitCode === null || !finished) return
      if (exitCode !== 0 && !/wpdock-exit=/.test(err)) reject(sshError(err, exitCode))
      else resolve(err)
    }
    out.on('finish', () => {
      finished = true
      done()
    })
    out.on('error', reject)
    child.on('close', (code) => {
      exitCode = code ?? 1
      done()
    })
  })
  const status = stderr.match(/wpdock-exit=(\d+)/)?.[1]
  if (status !== '0') {
    const why = stderr
      .split('\n')
      .filter(
        (l) => l.trim() && !/^wpdock-exit=|^Warning: Permanently added|Using a password on the command line/.test(l),
      )
      .pop()
    throw new Error(`The database export on the server failed${why ? `: ${why.trim()}` : ''}`)
  }
  const head = readFileSync(file).subarray(0, 2)
  if (probe.gzip && !(head[0] === 0x1f && head[1] === 0x8b))
    throw new Error('The database export from the server is empty or damaged')
  task.log(`Database downloaded (${humanSize(received)})`)
  return file
}

// ---- copying the files -----------------------------------------------------------------------------

function warnPartial(task: Task, stderr: string) {
  const lines = stderr
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^Warning: Permanently added/.test(l))
  task.log("Warning: some files on the server couldn't be read or changed while copying, so they were skipped:")
  for (const l of lines.slice(-5)) task.log(`  ${l}`)
}

const TAR = String.raw`
cd "$1" || exit 3
shift
tar -cf - "$@" .
`

/**
 * Copy the site's files from the server into `dest` (the WordPress folder), leaving out wp-config.php,
 * server-specific PHP settings, caches and backup archives, and uploads unless `uploads` is set. Files
 * only on this Mac are kept.
 */
export async function pullFiles(
  c: LiveConnection,
  probe: Probe,
  dest: string,
  uploads: boolean,
  task: Task,
): Promise<void> {
  mkdirSync(dest, { recursive: true })
  const excludes = [...EXCLUDES, ...(uploads ? [] : ['wp-content/uploads/'])]
  task.progress(undefined)
  if (probe.info.filesVia === 'rsync') {
    // rsync takes the ssh command as one string it splits on spaces, so hand it a script without spaces in its path.
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'wpdock-ssh-'))
    const wrapper = path.join(tmp, 'ssh')
    writeFileSync(wrapper, `#!/bin/sh\nexec ${[SSH, ...sshOptions(c)].map(shq).join(' ')} "$@"\n`, { mode: 0o700 })
    try {
      task.log(`Copying files with rsync${uploads ? '' : ' (without uploads)'}…`)
      const res = await run(
        RSYNC,
        [
          '-az',
          '--stats',
          '--timeout=300',
          '-e',
          wrapper,
          ...excludes.map((e) => `--exclude=/${e}`),
          `${c.ssh}:${shq(`${c.path}/`)}`,
          `${dest}/`,
        ],
        {
          onLine: (l) =>
            /^(Number of files transferred|Total transferred file size)/.test(l) && task.log(`  ${l.trim()}`),
        },
      )
      // 23: some files couldn't be read on the server; 24: some vanished while copying (caches, sessions).
      if (res.code === 23 || res.code === 24) warnPartial(task, res.stderr)
      else if (res.code !== 0) throw sshError(res.stderr, res.code)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  } else {
    task.log(`Copying files with tar (the server has no rsync)${uploads ? '' : ', without uploads'}…`)
    const args = sshCommand(c, TAR, [c.path, ...excludes.map((e) => `--exclude=./${e.replace(/\/$/, '')}`)])
    await new Promise<void>((resolve, reject) => {
      const ssh = spawn(SSH, args, { stdio: ['ignore', 'pipe', 'pipe'] })
      const tar = spawn('/usr/bin/tar', ['-xf', '-', '-C', dest], { stdio: ['pipe', 'ignore', 'pipe'] })
      let sshErr = ''
      let tarErr = ''
      ssh.stdout.pipe(tar.stdin)
      ssh.stderr.on('data', (c: Buffer) => (sshErr += c.toString()))
      tar.stderr.on('data', (c: Buffer) => (tarErr += c.toString()))
      let sshCode: number | null = null
      let tarCode: number | null = null
      const done = () => {
        if (sshCode === null || tarCode === null) return
        // GNU tar exits with 1 when files changed while it read them; the archive is still complete.
        if (sshCode === 1) warnPartial(task, sshErr)
        else if (sshCode !== 0) return reject(sshError(sshErr, sshCode))
        if (tarCode !== 0) reject(new Error(`Unpacking the files failed: ${tarErr.trim().split('\n').pop()}`))
        else resolve()
      }
      ssh.on('error', reject)
      tar.on('error', reject)
      ssh.on('close', (code) => {
        sshCode = code ?? 1
        done()
      })
      tar.on('close', (code) => {
        tarCode = code ?? 1
        done()
      })
    })
  }
  task.log('Files copied')
}

// ---- the two ways to pull --------------------------------------------------------------------------

/** A new site, copied from a live one: files first, then the database, a local wp-config and the URLs. */
export function pullNewSite(m: SiteManager, input: PullNewSiteInput): string {
  const conn = checkConnection(input.live)
  const { name, slug } = m.reserveIdentity(input.name)
  const site = m.newSiteRecord(name, slug, input, 'live')
  site.admin = { user: '', password: null, email: '' }
  site.live = conn
  return m.provision(site, `Copying ${name} from ${conn.ssh}`, async (task) => {
    task.log(`Connecting to ${conn.ssh}…`)
    const probe = await probeLive(conn)
    logProbe(probe, task)
    const p = sitePaths(site.path)
    await pullFiles(conn, probe, p.public, input.uploads, task)
    site.wpVersion = wpVersionOf(p.public)
    task.log(`Starting MySQL ${site.mysql}…`)
    const db = await m.startDb(site, task)
    await db.createDatabase(site.db.name)
    const dumpDir = path.join(site.path, '.pull-db')
    try {
      const dump = await pullDatabase(conn, probe, dumpDir, task)
      task.log(`Table prefix: ${probe.info.prefix}`)
      await configureWpConfig(site, db, task, probe.info.prefix)
      await importDump(site, db, dump, task)
    } finally {
      rmSync(dumpDir, { recursive: true, force: true })
    }
    await finishImport(site, db, m.siteUrl(site), task)
  })
}

/**
 * Replace an existing site's database and/or files with the live site's, backing it up first if asked.
 * wp-config.php stays as it is (only the table prefix follows the live site); files only here are kept.
 */
export function pullSite(m: SiteManager, id: string, input: LiveConnection, opts: PullOptions): Promise<void> {
  const site = m.get(id)
  const conn = checkConnection(input)
  if (!opts.database && !opts.files) return Promise.reject(new Error('Choose the database, the files, or both'))
  return m.exclusive(id, () =>
    m.tasks.run(id, `Pulling from ${conn.ssh}`, async (task) => {
      task.log(`Connecting to ${conn.ssh}…`)
      const probe = await probeLive(conn)
      logProbe(probe, task)
      site.live = conn
      m.persist()
      if (opts.backupFirst) {
        task.log('Backing up this site first…')
        await writeBackup(m, site, `Before pulling from ${conn.ssh}`, task, { kind: opts.files ? 'full' : 'database' })
      }
      const wasRunning = m.status(id) === 'running'
      const p = sitePaths(site.path)
      const dumpDir = path.join(site.path, '.pull-db')
      try {
        m.setStatus(id, 'busy')
        if (opts.files) {
          await pullFiles(conn, probe, p.public, opts.uploads, task)
          site.wpVersion = wpVersionOf(p.public) || site.wpVersion
        }
        if (opts.database) {
          const dump = await pullDatabase(conn, probe, dumpDir, task)
          await m.withDb(
            site,
            async (db) => {
              task.log('Replacing the database…')
              await db.dropDatabase(site.db.name)
              await db.createDatabase(site.db.name)
              if (tablePrefix(site.path) !== probe.info.prefix) {
                task.log(`Table prefix: ${probe.info.prefix}`)
                const wp = { sitePath: site.path, php: site.php, mysql: site.mysql }
                await wpCli(wp, ['config', 'set', 'table_prefix', probe.info.prefix, '--type=variable'])
              }
              await importDump(site, db, dump, task)
              await configureWpConfig(site, db, task)
              await finishImport(site, db, m.siteUrl(site), task)
            },
            task,
          )
        }
        m.persist()
        task.log('Pulled from the live site')
      } finally {
        rmSync(dumpDir, { recursive: true, force: true })
        m.setStatus(id, wasRunning ? 'running' : 'stopped')
      }
    }),
  )
}
