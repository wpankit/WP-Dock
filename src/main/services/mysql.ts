import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { createGunzip } from 'node:zlib'
import { Transform } from 'node:stream'
import path from 'node:path'
import { bin, dataPath } from '../paths'
import { ManagedProcess, isPortFree, runOk, run, sleep, waitForPort } from '../util/proc'

/**
 * One MySQL server for every site (one database per site), listening on 127.0.0.1 only.
 * Data lives in ~/Library/Application Support/WP Dock/mysql/data.
 * Credentials are root/root, like most local WordPress tools: it never listens beyond loopback.
 */
export class MysqlService {
  readonly user = 'root'
  readonly password = 'root'
  private proc: ManagedProcess

  constructor(
    readonly port: number,
    runDir: string,
  ) {
    this.proc = new ManagedProcess('mysqld', runDir, dataPath('logs', 'mysql.log'))
  }

  get running() {
    return this.proc.running
  }

  onExit(fn: (code: number | null) => void) {
    this.proc.onExit(fn)
  }

  private get dataDir() {
    return dataPath('mysql', 'data')
  }

  private get socket() {
    return dataPath('run', 'mysqld.sock')
  }

  /** Client option file so the password never appears on a command line. */
  get clientCnf(): string {
    return dataPath('mysql', 'client.cnf')
  }

  get host(): string {
    return `127.0.0.1:${this.port}`
  }

  private baseArgs(): string[] {
    return ['--no-defaults', `--basedir=${bin.mysqlBase()}`, `--datadir=${this.dataDir}`]
  }

  async start(): Promise<void> {
    if (this.running) return
    if (!(await isPortFree(this.port))) {
      throw new Error(`Port ${this.port} is already in use. Change ports.mysql in settings.json.`)
    }
    mkdirSync(dataPath('mysql'), { recursive: true })
    mkdirSync(dataPath('logs'), { recursive: true })
    writeFileSync(
      this.clientCnf,
      `[client]\nuser=${this.user}\npassword=${this.password}\nhost=127.0.0.1\nport=${this.port}\n`,
      { mode: 0o600 },
    )

    const firstRun = !existsSync(path.join(this.dataDir, 'mysql'))
    if (firstRun) {
      mkdirSync(this.dataDir, { recursive: true })
      await runOk(bin.mysqld(), [
        ...this.baseArgs(),
        '--initialize-insecure',
        `--log-error=${dataPath('logs', 'mysql-init.log')}`,
      ])
    }

    this.proc.start(bin.mysqld(), [
      ...this.baseArgs(),
      `--port=${this.port}`,
      '--bind-address=127.0.0.1',
      `--socket=${this.socket}`,
      '--mysqlx=OFF',
      `--pid-file=${dataPath('mysql', 'mysqld.pid')}`,
      `--log-error=${dataPath('logs', 'mysql-error.log')}`,
      `--tmpdir=${dataPath('mysql')}`,
      '--max-allowed-packet=1G',
      '--innodb-buffer-pool-size=256M',
      '--skip-log-bin',
      '--character-set-server=utf8mb4',
      '--collation-server=utf8mb4_unicode_ci',
      // The modes WordPress itself runs with: real-world dumps often have zero-date defaults
      // ('0000-00-00 00:00:00') that MySQL 8's strict default mode rejects.
      '--sql-mode=ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION',
    ])
    await waitForPort(this.port, 60000, () => this.proc.running)

    if (firstRun) await this.secureRoot()
    await this.waitUntilAcceptingQueries()
  }

  /** --initialize-insecure leaves root@localhost without a password; set root/root over the socket. */
  private async secureRoot(): Promise<void> {
    const sql = [
      `ALTER USER 'root'@'localhost' IDENTIFIED BY '${this.password}'`,
      `CREATE USER IF NOT EXISTS 'root'@'127.0.0.1' IDENTIFIED BY '${this.password}'`,
      `GRANT ALL PRIVILEGES ON *.* TO 'root'@'127.0.0.1' WITH GRANT OPTION`,
      `CREATE USER IF NOT EXISTS 'root'@'::1' IDENTIFIED BY '${this.password}'`,
      `GRANT ALL PRIVILEGES ON *.* TO 'root'@'::1' WITH GRANT OPTION`,
      'FLUSH PRIVILEGES',
    ].join(';\n')
    await runOk(bin.mysql(), ['--no-defaults', `--socket=${this.socket}`, '-uroot', '-e', sql])
  }

  private async waitUntilAcceptingQueries(): Promise<void> {
    for (let i = 0; i < 60; i++) {
      const res = await run(bin.mysql(), [`--defaults-extra-file=${this.clientCnf}`, '-e', 'SELECT 1'])
      if (res.code === 0) return
      await sleep(250)
    }
    throw new Error('MySQL started but is not accepting queries')
  }

  async stop(): Promise<void> {
    await this.proc.stop(60000)
  }

  query(sql: string, database?: string) {
    const args = [`--defaults-extra-file=${this.clientCnf}`, '--batch', '--skip-column-names', '-e', sql]
    if (database) args.push(database)
    return runOk(bin.mysql(), args)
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

  /**
   * Stream a .sql or .sql.gz file into a database through the mysql client, so multi-GB dumps never
   * have to fit in memory. Progress is reported as a 0..1 fraction of the file read.
   */
  async importSql(database: string, file: string, onProgress?: (fraction: number) => void): Promise<void> {
    const size = statSync(file).size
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
      bin.mysql(),
      [
        `--defaults-extra-file=${this.clientCnf}`,
        '--default-character-set=utf8mb4',
        '--max-allowed-packet=1G',
        database,
      ],
      { input },
    )
    onProgress?.(1)
  }
}
