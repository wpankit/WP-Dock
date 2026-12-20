import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import { copyFile, cp, lstat, readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { isWin, tarBin } from '../platform'
import { run, runOk } from './proc'

/**
 * Delete a file or folder tree as far as possible, without throwing. On Windows a file that a process
 * has only just closed (a server that just stopped, a log, the virus scanner) can block the delete for
 * a moment, so there it retries for a few seconds.
 */
export async function removeTree(target: string): Promise<void> {
  await rm(target, { recursive: true, force: true, maxRetries: isWin ? 10 : 0, retryDelay: 300 }).catch(() => {})
}

async function walkSize(dir: string): Promise<number> {
  let total = 0
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  for (const e of entries) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) total += await walkSize(p)
    else if (e.isFile()) total += (await lstat(p).catch(() => null))?.size ?? 0
  }
  return total
}

/** A folder's size on disk, in bytes. */
export async function folderSize(dir: string): Promise<number> {
  if (isWin) return walkSize(dir)
  const res = await run('/usr/bin/du', ['-sk', dir])
  return (Number(res.stdout.split(/\s+/)[0]) || 0) * 1024
}

/** Zip a folder's contents (not the folder itself) into `dest`. */
export async function zipFolder(dir: string, dest: string): Promise<void> {
  if (isWin) await runOk(tarBin(), ['-a', '-c', '-f', dest, '-C', dir, ...readdirSync(dir)])
  else await runOk('/usr/bin/ditto', ['-c', '-k', '--norsrc', '--noextattr', dir, dest])
}

/** Unpack a .zip into `dir`, which is created if needed. */
export async function unzip(zip: string, dir: string): Promise<void> {
  if (isWin) {
    mkdirSync(dir, { recursive: true })
    await runOk(tarBin(), ['-x', '-f', zip, '-C', dir])
  } else await runOk('/usr/bin/ditto', ['-x', '-k', zip, dir])
}

/**
 * Copy a file or folder to `to`, which must not exist yet: on macOS as an instant APFS clone when the
 * disk allows it. Returns cp's error text when it fails (null when it worked).
 */
export async function copyPath(from: string, to: string): Promise<string | null> {
  if (isWin) {
    try {
      const st = await lstat(from)
      if (st.isDirectory()) await cp(from, to, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true })
      else await copyFile(from, to)
      return null
    } catch (err) {
      return (err as Error).message
    }
  }
  const res = await run('/bin/cp', ['-cR', from, to])
  if (res.code === 0) return null
  rmSync(to, { recursive: true, force: true })
  const plain = await run('/bin/cp', ['-R', from, to])
  return plain.code === 0 ? null : (plain.stderr || res.stderr).trim().split('\n').pop() || 'copy failed'
}
