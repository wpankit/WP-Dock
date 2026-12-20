import { execFile, spawn } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'

/**
 * The few places macOS and Windows differ. WP Dock was built for macOS; Windows support is a beta, so
 * everything Windows-specific goes through here and the macOS code paths stay as they were.
 */
export const isWin = process.platform === 'win32'
export const isMac = process.platform === 'darwin'

/** A program's file name on this system: `php` is `php.exe` on Windows. */
export const exe = (name: string): string => (isWin ? `${name}.exe` : name)

/**
 * The system tar. Windows 10 and later ship bsdtar in System32, which also reads and writes .zip files;
 * a GNU tar from Git for Windows that comes first on PATH can't, so it's always called by its full path.
 */
export const tarBin = (): string =>
  isWin ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar'

/**
 * An environment with `dirs` first on PATH. Windows spells the variable Path and treats names
 * case-insensitively, so any spelling already there is replaced rather than duplicated.
 */
export function withPath(env: NodeJS.ProcessEnv, dirs: string[]): NodeJS.ProcessEnv {
  const out = { ...env }
  const keys = Object.keys(out).filter((k) => k.toUpperCase() === 'PATH')
  const key = isWin ? (keys[0] ?? 'Path') : 'PATH'
  const rest = keys.map((k) => out[k]).find(Boolean) ?? (isWin ? '' : '/usr/bin:/bin')
  for (const k of keys) delete out[k]
  out[key] = [...dirs, rest].filter(Boolean).join(path.delimiter)
  return out
}

/** What a feature that isn't in the Windows beta yet says when it's used there. */
export function notInWindowsBeta(feature: string): never {
  throw new Error(`${feature} isn't in the Windows beta of WP Dock yet.`)
}

// ---- Windows processes -------------------------------------------------------------------------------

const execFileP = promisify(execFile)

/** Run a PowerShell script without any quoting trouble (it goes in base64, as -EncodedCommand). */
async function powershell(script: string): Promise<string> {
  const encoded = Buffer.from(`[Console]::OutputEncoding = [Text.Encoding]::UTF8\n${script}`, 'utf16le').toString(
    'base64',
  )
  const { stdout } = await execFileP('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
    timeout: 30_000,
  })
  return stdout
}

export interface WinProcess {
  pid: number
  ppid: number
  command: string
}

/** Every running process with its parent and command line. */
export async function windowsProcesses(): Promise<WinProcess[]> {
  const out = await powershell(
    'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId)|$($_.ParentProcessId)|$($_.CommandLine)" }',
  ).catch(() => '')
  const list: WinProcess[] = []
  for (const line of out.split(/\r?\n/)) {
    const m = /^(\d+)\|(\d+)\|(.*)$/.exec(line)
    if (m) list.push({ pid: Number(m[1]), ppid: Number(m[2]), command: m[3] })
  }
  return list
}

/** End a process and everything it started (Windows has no process groups or SIGTERM). */
export function killTree(pid: number): Promise<void> {
  return new Promise((resolve) => {
    const child = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    child.once('error', () => resolve())
    child.once('close', () => resolve())
  })
}

/** Pids listening on a TCP port, from netstat. */
async function windowsListeners(port: number): Promise<number[]> {
  const { stdout } = await execFileP('netstat', ['-ano', '-p', 'TCP'], { windowsHide: true }).catch(() => ({
    stdout: '',
  }))
  const { stdout: v6 } = await execFileP('netstat', ['-ano', '-p', 'TCPv6'], { windowsHide: true }).catch(() => ({
    stdout: '',
  }))
  const pids = new Set<number>()
  for (const line of `${stdout}\n${v6}`.split(/\r?\n/)) {
    const cols = line.trim().split(/\s+/)
    if (cols[0] === 'TCP' && cols[3] === 'LISTENING' && cols[1]?.endsWith(`:${port}`)) pids.add(Number(cols[4]))
  }
  return [...pids]
}

/** Names of the programs listening on a TCP port. Pid 4 is Windows itself (HTTP.sys, which IIS uses). */
export async function windowsPortListeners(port: number): Promise<string[]> {
  const names: string[] = []
  for (const pid of await windowsListeners(port)) {
    if (pid === 4) {
      names.push('Windows (HTTP.sys, used by IIS and some other apps)')
      continue
    }
    const { stdout } = await execFileP('tasklist', ['/FO', 'CSV', '/NH', '/FI', `PID eq ${pid}`], {
      windowsHide: true,
    }).catch(() => ({ stdout: '' }))
    const name = /^"([^"]+)"/.exec(stdout.trim())?.[1]
    if (name) names.push(name)
  }
  return [...new Set(names)]
}
