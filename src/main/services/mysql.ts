import { spawn } from 'node:child_process'
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip, createGzip } from 'node:zlib'
import path from 'node:path'
import { mysqlBase, mysqlBinDir } from '../catalog'
import { mysqlPaths } from '../paths'
import { ManagedProcess, isPortFree, run, runOk, sleep, waitForPort } from '../util/proc'

export const MYSQL_USER = 'root'
export const MYSQL_PASSWORD = 'root'

export interface MysqlServerOptions {
  siteId: string
  version: string
  port: number
  logFile: string
  runDir: string
  /** Use a different data folder (while switching versions); the default is mysql/<site>/data. */
  dataDir?: string
}

/**
 * One MySQL server per site, like Local: each site picks its own MySQL version and its data lives in
 * ~/Library/Application Support/WP Dock/mysql/<site>/data. It only listens on 127.0.0.1, and the
 * credentials are root/root like most local WordPress tools.
 */
export class MysqlServer {
  readonly user = MYSQL_USER
  readonly password = MYSQL_PASSWORD
  readonly proc: ManagedProcess
  readonly dataDir: string
  private readonly paths: ReturnType<typeof mysqlPaths>
  private readonly alt: boolean

  constructor(readonly opts: MysqlServerOptions) {
    this.paths = mysqlPaths(opts.siteId)
    this.alt = !!opts.dataDir && opts.dataDir !== this.paths.data
    this.dataDir = opts.dataDir ?? this.paths.data
    this.proc = new ManagedProcess(`mysqld-${opts.siteId}${this.alt ? '-alt' : ''}`, opts.runDir, opts.logFile)
  }

  get running() {
    return this.proc.running
  }

  get port() {
    return this.opts.port
  }

  get version() {
    return this.opts.version
  }

  get host(): string {
    return `127.0.0.1:${this.opts.port}`
  }

  get clientCnf(): string {
    return this.alt ? path.join(this.paths.root, 'client-alt.cnf') : this.paths.clientCnf
  }

  private get socket(): string {
    return this.alt ? this.paths.socket.replace(/\.sock$/, 'a.sock') : this.paths.socket
  }

  /** The data folder's MySQL version is recorded next to it, e.g. data/ -> data.version */
  private get versionFile(): string {
    return `${this.dataDir}.version`
  }

  bin(tool: string): string {
    return path.join(mysqlBinDir(this.opts.version), tool)
  }

  /** MySQL version a site's data folder was created with (null when there's no data yet). */
  static dataVersion(siteId: string): string | null {
    const f = `${mysqlPaths(siteId).data}.version`
    return existsSync(f) ? readFileSync(f, 'utf8').trim() : null
  }

  private baseArgs(): string[] {
    return ['--no-defaults', `--basedir=${mysqlBase(this.opts.version)}`, `--datadir=${this.dataDir}`]
  }

  private writeClientCnf(): void {
    mkdirSync(path.dirname(this.clientCnf), { recursive: true })
    writeFileSync(
      this.clientCnf,
      `[client]\nuser=${this.user}\npassword=${this.password}\nhost=127.0.0.1\nport=${this.opts.port}\n`,
      { mode: 0o600 },
    )
  }

  /**
   * Start the server, initialising a fresh data folder first. `adoptPassword` is for a data folder
   * copied from another tool (Local): its root password is used once, over the socket, to add our users.
   */
  async start(adoptPassword?: string): Promise<void> {
    if (this.running) return
    if (!(await isPortFree(this.opts.port))) throw new Error(`MySQL port ${this.opts.port} is already in use`)
    const recorded = existsSync(this.versionFile) ? readFileSync(this.versionFile, 'utf8').trim() : null
    // Newer servers upgrade older data in place (8.0 -> 8.4); going back down is impossible.
    if (recorded && recorded.localeCompare(this.opts.version, undefined, { numeric: true }) > 0) {
      throw new Error(
        `This database was written by MySQL ${recorded} and can't be opened by MySQL ${this.opts.version}`,
      )
    }
    mkdirSync(this.paths.tmp, { recursive: true })
    mkdirSync(path.dirname(this.socket), { recursive: true })
    mkdirSync(path.dirname(this.opts.logFile), { recursive: true })
    this.writeClientCnf()

    const firstRun = !existsSync(path.join(this.dataDir, 'mysql'))
    if (firstRun) {
      mkdirSync(this.dataDir, { recursive: true })
      await runOk(this.bin('mysqld'), [...this.baseArgs(), '--initialize-insecure', `--log-error=${this.opts.logFile}`])
    }

    this.proc.start(this.bin('mysqld'), [
      ...this.baseArgs(),
      `--port=${this.opts.port}`,
      '--bind-address=127.0.0.1',
      `--socket=${this.socket}`,
      '--mysqlx=OFF',
      '--skip-name-resolve',
      `--pid-file=${this.dataDir}.pid`,
      `--log-error=${this.opts.logFile}`,
      `--tmpdir=${this.paths.tmp}`,
      '--max-allowed-packet=1G',
      '--innodb-buffer-pool-size=128M',
      '--performance-schema=OFF',
      '--skip-log-bin',
      '--character-set-server=utf8mb4',
      '--collation-server=utf8mb4_unicode_ci',
      // The modes WordPress itself runs with: real-world dumps often have zero-date defaults
      // ('0000-00-00 00:00:00') that MySQL 8's strict default mode rejects.
      '--sql-mode=ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION',
    ])
    // The first start after an in-place upgrade (older 8.0 data, or 8.0 -> 8.4) can take a while.
    await waitForPort(this.opts.port, 180000, () => this.proc.running)

    if (firstRun) await this.addUsers('')
    else if (adoptPassword !== undefined) await this.addUsers(adoptPassword)
    await this.waitUntilAcceptingQueries()
    writeFileSync(this.versionFile, this.opts.version + '\n')
  }

  /** Make root/root work over TCP (127.0.0.1 and ::1) as well as over the socket. */
  private async addUsers(currentPassword: string): Promise<void> {
    const pw = this.password
    const sql = [
      `ALTER USER 'root'@'localhost' IDENTIFIED BY '${pw}'`,
      `CREATE USER IF NOT EXISTS 'root'@'127.0.0.1' IDENTIFIED BY '${pw}'`,
      `ALTER USER 'root'@'127.0.0.1' IDENTIFIED BY '${pw}'`,
      `GRANT ALL PRIVILEGES ON *.* TO 'root'@'127.0.0.1' WITH GRANT OPTION`,
      `CREATE USER IF NOT EXISTS 'root'@'::1' IDENTIFIED BY '${pw}'`,
      `ALTER USER 'root'@'::1' IDENTIFIED BY '${pw}'`,
      `GRANT ALL PRIVILEGES ON *.* TO 'root'@'::1' WITH GRANT OPTION`,
      'FLUSH PRIVILEGES',
    ].join(';\n')
    const cnf = path.join(this.paths.root, 'adopt.cnf')
    writeFileSync(cnf, `[client]\nuser=root\npassword=${currentPassword}\nsocket=${this.socket}\n`, { mode: 0o600 })
    try {
      await runOk(this.bin('mysql'), [`--defaults-file=${cnf}`, '-e', sql])
    } finally {
      writeFileSync(cnf, '')
    }
  }

  private async waitUntilAcceptingQueries(): Promise<void> {
    for (let i = 0; i < 240; i++) {
      const res = await run(this.bin('mysql'), [`--defaults-extra-file=${this.clientCnf}`, '-e', 'SELECT 1'])
      if (res.code === 0) return
      if (!this.running) break
      await sleep(250)
    }
    throw new Error(`MySQL started but is not accepting queries; see ${this.opts.logFile}`)
  }

  async stop(): Promise<void> {
    await this.proc.stop(60000)
  }

  query(sql: string, database?: string) {
    const args = [`--defaults-extra-file=${this.clientCnf}`, '--batch', '--skip-column-names', '-e', sql]
    if (database) args.push(database)
    return runOk(this.bin('mysql'), args)
  }

  /**
   * One statement inside a READ ONLY transaction, with column names, for AI tools and other callers that
   * must not change data. The caller also checks the statement type: DDL commits implicitly and would
   * escape the transaction.
   */
  readOnlyQuery(sql: string, database: string, timeoutMs = 30000) {
    const wrapped = `SET SESSION TRANSACTION READ ONLY;\nSTART TRANSACTION READ ONLY;\n${sql};\nROLLBACK;`
    const args = [`--defaults-extra-file=${this.clientCnf}`, '--batch', '-e', wrapped, database]
    return runOk(this.bin('mysql'), args, { timeout: timeoutMs, killSignal: 'SIGKILL' })
  }

  async createDatabase(name: string): Promise<void> {
    await this.query(`CREATE DATABASE IF NOT EXISTS \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`)
  }

  async dropDatabase(name: string): Promise<void> {
    await this.query(`DROP DATABASE IF EXISTS \`${name}\``)
  }

  async databaseExists(name: string): Promise<boolean> {
    const { stdout } = await this.query(`SHOW DATABASES LIKE '${name.replace(/_/g, '\\_')}'`)
    return stdout.trim() === name
  }

  /** Stream a .sql or .sql.gz file into a database (never loads it into memory). */
  importSql(database: string, file: string, onProgress?: (fraction: number) => void): Promise<void> {
    return importSqlFile(this.bin('mysql'), this.clientCnf, database, file, onProgress)
  }

  /** Dump one database to .sql or .sql.gz. */
  dump(database: string, file: string): Promise<void> {
    return dumpDatabase(this.bin('mysqldump'), [`--defaults-extra-file=${this.clientCnf}`], database, file)
  }
}

export async function importSqlFile(
  mysqlBin: string,
  clientCnf: string,
  database: string,
  file: string,
  onProgress?: (fraction: number) => void,
): Promise<void> {
  const size = statSync(file).size || 1
  let read = 0
  let last = 0
  const counter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      read += chunk.length
      const frac = read / size
      if (onProgress && frac - last >= 0.01) {
        last = frac
        onProgress(frac)
      }
      cb(null, chunk)
    },
  })
  let input: NodeJS.ReadableStream = createReadStream(file).pipe(counter)
  if (file.endsWith('.gz')) input = input.pipe(createGunzip())
  await runOk(
    mysqlBin,
    [`--defaults-extra-file=${clientCnf}`, '--default-character-set=utf8mb4', '--max-allowed-packet=1G', database],
    { input },
  )
  onProgress?.(1)
}

/** mysqldump with options that keep a dump portable between servers and consistent on a live site. */
export async function dumpDatabase(
  mysqldumpBin: string,
  connArgs: string[],
  database: string,
  file: string,
): Promise<void> {
  mkdirSync(path.dirname(file), { recursive: true })
  const child = spawn(
    mysqldumpBin,
    [
      ...connArgs,
      '--single-transaction',
      '--quick',
      '--routines',
      '--triggers',
      '--events',
      '--no-tablespaces',
      '--hex-blob',
      '--default-character-set=utf8mb4',
      '--add-drop-table',
      database,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  let stderr = ''
  child.stderr.on('data', (c: Buffer) => (stderr += c.toString()))
  const exited = new Promise<number>((resolve, reject) => {
    child.on('error', reject)
    child.on('close', (code) => resolve(code ?? -1))
  })
  const out = createWriteStream(file)
  if (file.endsWith('.gz')) await pipeline(child.stdout, createGzip({ level: 6 }), out)
  else await pipeline(child.stdout, out)
  const code = await exited
  if (code !== 0) throw new Error(`mysqldump failed: ${stderr.trim().split('\n').slice(-4).join('\n')}`)
}
