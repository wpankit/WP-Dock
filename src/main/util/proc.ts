import { spawn, execFile, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { promisify } from 'node:util'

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
    const child = spawn(cmd, args, { ...spawnOpts, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] })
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

/** Like run() but rejects with the command's stderr when it exits non-zero. */
export async function runOk(cmd: string, args: string[], opts: Parameters<typeof run>[2] = {}): Promise<RunResult> {
  const res = await run(cmd, args, opts)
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
    const child = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] })
    child.stdout?.pipe(log, { end: false })
    child.stderr?.pipe(log, { end: false })
    this.child = child
    const pidFile = this.pidFile()
    if (child.pid) writeFileSync(pidFile, JSON.stringify({ pid: child.pid, cmd }))
    child.on('exit', (code) => {
      log.write(`--- exited with ${code ?? child.signalCode}\n`)
      log.end()
      if (this.child === child) this.child = null
      rmSync(pidFile, { force: true })
      for (const fn of this.exitHandlers) fn(code)
    })
    child.on('error', (err) => log.write(`--- spawn error: ${err.message}\n`))
    return child
  }

  async stop(timeoutMs = 10000): Promise<void> {
    const child = this.child
    if (!child || !this.running) return
    const exited = new Promise<void>((r) => child.once('exit', () => r()))
    child.kill('SIGTERM')
    const timer = sleep(timeoutMs).then(() => 'timeout')
    if ((await Promise.race([exited.then(() => 'ok'), timer])) === 'timeout') {
      child.kill('SIGKILL')
      await exited
    }
  }

  private pidFile(): string {
    return path.join(this.runDir, `${this.name}.pid`)
  }
}

/**
 * Kill processes left behind by a previous WP Dock run that crashed. Only touches pids whose command
 * line still points into one of our own folders (vendor, data or sites; php-fpm rewrites its title to
 * show its config path), so other apps such as Local or Homebrew services are never affected.
 */
export async function reapOrphans(runDir: string, markers: string[]): Promise<void> {
  if (!existsSync(runDir)) return
  for (const f of readdirSync(runDir).filter((n) => n.endsWith('.pid'))) {
    const file = path.join(runDir, f)
    try {
      const { pid } = JSON.parse(readFileSync(file, 'utf8')) as { pid: number }
      const { stdout } = await execFileP('ps', ['-o', 'command=', '-p', String(pid)]).catch(() => ({ stdout: '' }))
      if (stdout.trim() && markers.some((m) => stdout.includes(m))) {
        process.kill(pid, 'SIGTERM')
        for (let i = 0; i < 100; i++) {
          await sleep(200)
          try {
            process.kill(pid, 0)
          } catch {
            break
          }
        }
      }
    } catch {
      /* stale or unreadable pid file */
    }
    rmSync(file, { force: true })
  }
}
