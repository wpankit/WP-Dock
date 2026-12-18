import { spawn, execFile, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { promisify } from 'node:util'
import { isWin, killTree, windowsProcesses } from '../platform'

const execFileP = promisify(execFile)

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export interface RunResult {
  code: number
  stdout: string
  stderr: string
}

/** Run a command to completion and capture its output. Never uses a shell. */
export function run(
  cmd: string,
  args: string[],
  opts: SpawnOptions & { onLine?: (line: string) => void; input?: NodeJS.ReadableStream } = {},
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const { onLine, input, ...spawnOpts } = opts
    const child = spawn(cmd, args, {
      windowsHide: true,
      ...spawnOpts,
      stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    const lineSplitter = () => {
      let buf = ''
      return (chunk: Buffer) => {
        if (!onLine) return
        buf += chunk.toString()
        const lines = buf.split(/\r?\n/)
        buf = lines.pop() ?? ''
        for (const l of lines) if (l.trim()) onLine(l)
      }
    }
    const outLines = lineSplitter()
    const errLines = lineSplitter()
    child.stdout!.on('data', (c: Buffer) => {
      stdout += c.toString()
      outLines(c)
    })
    child.stderr!.on('data', (c: Buffer) => {
      stderr += c.toString()
      errLines(c)
    })
    if (input && child.stdin) {
      input.pipe(child.stdin)
      child.stdin.on('error', () => {
        /* reported through the exit code */
      })
    }
    child.on('error', reject)
    child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }))
  })
}

/** Windows' "a DLL is missing" exit status (0xC0000135), as Node reports it. */
const WIN_DLL_NOT_FOUND = [0xc0000135, 0xc0000135 - 2 ** 32]

/** Like run() but rejects with the command's stderr when it exits non-zero. */
export async function runOk(cmd: string, args: string[], opts: Parameters<typeof run>[2] = {}): Promise<RunResult> {
  const res = await run(cmd, args, opts)
  if (isWin && WIN_DLL_NOT_FOUND.includes(res.code)) {
    // The official PHP and MySQL builds for Windows need Microsoft's C++ runtime, which most PCs have.
    throw new Error(
      `${path.basename(cmd)} couldn't start because the Microsoft Visual C++ Redistributable (x64) isn't installed. ` +
        'Install it from https://aka.ms/vs/17/release/vc_redist.x64.exe, then try again.',
    )
  }
  if (res.code !== 0) {
    const msg = (res.stderr || res.stdout).trim().split('\n').slice(-8).join('\n')
    throw new Error(msg || `${path.basename(cmd)} exited with code ${res.code}`)
  }
  return res
}

/** True when nothing is listening on host:port. */
export function isPortFree(port: number, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer()
    srv.once('error', () => resolve(false))
    srv.once('listening', () => srv.close(() => resolve(true)))
    srv.listen(port, host)
  })
}

export async function findFreePort(start: number, taken: Set<number> = new Set()): Promise<number> {
  for (let p = start; p < start + 2000; p++) {
    if (taken.has(p)) continue
    if (await isPortFree(p)) return p
  }
  throw new Error(`No free port found from ${start}`)
}

export function canConnect(port: number, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host })
    sock.once('connect', () => {
      sock.destroy()
      resolve(true)
    })
    sock.once('error', () => resolve(false))
    sock.setTimeout(1000, () => {
      sock.destroy()
      resolve(false)
    })
  })
}

export async function waitForPort(port: number, timeoutMs: number, isAlive?: () => boolean): Promise<void> {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    if (await canConnect(port)) return
    if (isAlive && !isAlive()) throw new Error('process exited before it was ready')
    await sleep(150)
  }
  throw new Error(`timed out waiting for port ${port}`)
}

/**
 * A long-running child process owned by WP Dock. Output goes to a log file and a pid file is kept in
 * the run directory so a crashed app can clean up its own orphans on next launch (see reapOrphans).
 */
export class ManagedProcess {
  child: ChildProcess | null = null
  private exitHandlers: Array<(code: number | null) => void> = []

  constructor(
    readonly name: string,
    private readonly runDir: string,
    private readonly logFile: string,
  ) {}

  get running(): boolean {
    return !!this.child && this.child.exitCode === null && this.child.signalCode === null
  }

  onExit(fn: (code: number | null) => void): void {
    this.exitHandlers.push(fn)
  }

  start(cmd: string, args: string[], opts: SpawnOptions = {}): ChildProcess {
    mkdirSync(path.dirname(this.logFile), { recursive: true })
    mkdirSync(this.runDir, { recursive: true })
    const log = createWriteStream(this.logFile, { flags: 'a' })
    log.write(`\n--- ${new Date().toISOString()} starting ${path.basename(cmd)} ${args.join(' ')}\n`)
    // detached: the child leads its own process group, so stopping it can also reach the workers it
    // forks (nginx, httpd and php-fpm keep serving on the port if only their master is killed).
    // Windows has no process groups (detached there means a console window of its own); php-cgi puts
    // its workers in a job object that ends with it, and stop() ends the whole tree.
    const child = spawn(cmd, args, {
      ...opts,
      detached: !isWin,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stdout?.pipe(log, { end: false })
    child.stderr?.pipe(log, { end: false })
    this.child = child
    const pidFile = this.pidFile()
    if (child.pid) writeFileSync(pidFile, JSON.stringify({ pid: child.pid, cmd }))
    child.on('exit', (code) => {
      // However the leader went (stopped, crashed, killed from outside), take its workers with it.
      if (child.pid && !isWin) killGroup(child.pid, 'SIGKILL')
      log.write(`--- exited with ${code ?? child.signalCode}\n`)
      log.end()
      if (this.child === child) this.child = null
      rmSync(pidFile, { force: true })
      for (const fn of this.exitHandlers) fn(code)
    })
    child.on('error', (err) => log.write(`--- spawn error: ${err.message}\n`))
    return child
  }

  /**
   * Ask the leader to shut down (SIGTERM: a graceful stop for mysqld, Caddy and Mailpit, a fast one for
   * nginx, httpd and php-fpm, whose masters then stop their own workers). If it has not exited by the
   * timeout the whole group is killed. Either way the 'exit' handler sweeps up any worker left behind.
   *
   * Windows has no SIGTERM (a signal there ends the process at once), so `graceful` is how a server is
   * asked to stop there (mysqld through mysqladmin); without it, or if it doesn't work in time, the
   * process tree is ended.
   */
  async stop(timeoutMs = 10000, graceful?: () => Promise<unknown>): Promise<void> {
    const child = this.child
    if (!child || !this.running) return
    const exited = new Promise<void>((r) => child.once('exit', () => r()))
    if (isWin) {
      if (graceful) await graceful().catch(() => {})
      const wait = graceful ? timeoutMs : 0
      if ((await Promise.race([exited.then(() => 'ok'), sleep(wait).then(() => 'timeout')])) === 'timeout') {
        if (child.pid) await killTree(child.pid)
        await Promise.race([exited, sleep(5000)])
      }
      return
    }
    child.kill('SIGTERM')
    const timer = sleep(timeoutMs).then(() => 'timeout')
    if ((await Promise.race([exited.then(() => 'ok'), timer])) === 'timeout') {
      if (child.pid) killGroup(child.pid, 'SIGKILL')
      child.kill('SIGKILL')
      await exited
    }
  }

  private pidFile(): string {
    return path.join(this.runDir, `${this.name}.pid`)
  }
}

/** Signal every process in the group led by `pgid`. Quietly does nothing when the group is gone. */
export function killGroup(pgid: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(-pgid, signal)
    return true
  } catch {
    return false
  }
}

/** pid → command line of every process in a process group. */
async function groupMembers(pgid: number): Promise<Array<{ pid: number; command: string }>> {
  const { stdout } = await execFileP('ps', ['-A', '-o', 'pid=,pgid=,command=']).catch(() => ({ stdout: '' }))
  const out: Array<{ pid: number; command: string }> = []
  for (const line of stdout.split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)
    if (m && Number(m[2]) === pgid) out.push({ pid: Number(m[1]), command: m[3] })
  }
  return out
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * Kill processes left behind by a previous WP Dock run that crashed. Each pid file names a process that
 * was started as a group leader, so the whole group goes (workers included, even when the master
 * itself already died). A group is only touched when one of its processes still has one of our own
 * folders (vendor, data or sites) on its command line, so other apps such as Local or Homebrew
 * services are never affected; a recycled pid fails that test.
 */
export async function reapOrphans(runDir: string, markers: string[]): Promise<void> {
  if (!existsSync(runDir)) return
  if (isWin) return reapWindowsOrphans(runDir, markers)
  for (const f of readdirSync(runDir).filter((n) => n.endsWith('.pid'))) {
    const file = path.join(runDir, f)
    try {
      const { pid } = JSON.parse(readFileSync(file, 'utf8')) as { pid: number }
      const members = await groupMembers(pid)
      if (members.some((p) => markers.some((m) => p.command.includes(m)))) {
        killGroup(pid, 'SIGTERM')
        for (let i = 0; i < 50 && members.some((p) => alive(p.pid)); i++) await sleep(200)
        killGroup(pid, 'SIGKILL')
      } else if (members.length === 0) {
        // Started before WP Dock used process groups: the pid alone, with the same marker check.
        const { stdout } = await execFileP('ps', ['-o', 'command=', '-p', String(pid)]).catch(() => ({ stdout: '' }))
        if (stdout.trim() && markers.some((m) => stdout.includes(m))) {
          process.kill(pid, 'SIGTERM')
          for (let i = 0; i < 50 && alive(pid); i++) await sleep(200)
        }
      }
    } catch {
      /* stale or unreadable pid file */
    }
    rmSync(file, { force: true })
  }
  // nginx and httpd write their own pid files (*.nginx-pid, *.httpd-pid); a master that was killed
  // outright leaves its file behind. Nothing of ours is running at this point, so they can all go.
  for (const f of readdirSync(runDir).filter((n) => /\.(nginx|httpd)-pid$/.test(n)))
    rmSync(path.join(runDir, f), { force: true })
}

/** reapOrphans on Windows: the same marker check, against the command lines Windows reports. */
async function reapWindowsOrphans(runDir: string, markers: string[]): Promise<void> {
  const files = readdirSync(runDir).filter((n) => n.endsWith('.pid'))
  if (!files.length) return
  const procs = await windowsProcesses()
  for (const f of files) {
    const file = path.join(runDir, f)
    try {
      const { pid } = JSON.parse(readFileSync(file, 'utf8')) as { pid: number }
      const me = procs.find((p) => p.pid === pid)
      if (me && markers.some((m) => me.command.toLowerCase().includes(m.toLowerCase()))) await killTree(pid)
    } catch {
      /* stale or unreadable pid file */
    }
    rmSync(file, { force: true })
  }
}
