import type { Site } from '../../shared/types'
import { cliReason } from '../extensions'
import { wpCli } from '../services/php'
import { writeBackup } from '../site-ops'
import type { SiteManager } from '../sites'
import type { Task } from '../tasks'
import type { RunResult } from '../util/proc'

/**
 * Shared plumbing for the Tools area's site tools (docs/TOOLS-PLAN.md, T1–T4).
 *
 * Every WP-CLI call puts its options first and user text after `--`, so text that starts with a dash
 * (a search term, a constant's value, a hook name) is never read as an option.
 */

export interface WpCall {
  /** Options such as --dry-run or --format=json. */
  opts?: string[]
  /** User-supplied positional arguments, passed after `--`. */
  args?: string[]
  timeoutMs?: number
  task?: Task
}

/** `wp <command…> <opts…> -- <args…>`, with the site's PHP. Needs the database up (see `onSite`). */
export function wp(site: Site, command: string[], call: WpCall = {}): Promise<RunResult> {
  const argv = [...command, ...(call.opts ?? []), ...(call.args?.length ? ['--', ...call.args] : [])]
  return wpCli(
    {
      sitePath: site.path,
      php: site.php,
      mysql: site.mysql,
      timeoutMs: call.timeoutMs ?? 120_000,
      onLine: call.task?.log,
    },
    argv,
    false,
  )
}

/** Like `wp`, but throws WP-CLI's own reason when it fails. */
export async function wpOk(site: Site, command: string[], call: WpCall = {}): Promise<RunResult> {
  const res = await wp(site, command, call)
  if (res.code !== 0) throw new Error(res.code === -1 ? 'WP-CLI took too long and was stopped' : cliReason(res))
  return res
}

/** The JSON WP-CLI printed, skipping any PHP notices around it. */
export function jsonOut<T>(stdout: string): T {
  const lines = stdout.split('\n').reverse()
  for (const line of lines) {
    const t = line.trim()
    if (!t.startsWith('[') && !t.startsWith('{') && !t.startsWith('"')) continue
    try {
      return JSON.parse(t) as T
    } catch {
      /* not the JSON line */
    }
  }
  throw new Error('WP-CLI gave no readable answer')
}

/**
 * Runs `fn` with the site locked against other work and its database up: a stopped site gets
 * MySQL started for the call and stopped again afterwards.
 */
export function onSite<T>(m: SiteManager, id: string, fn: (site: Site) => Promise<T>): Promise<T> {
  const site = m.get(id)
  if (m.status(id) === 'provisioning') return Promise.reject(new Error('Wait for the site to finish setting up'))
  return m.exclusive(id, () => m.withDb(site, () => fn(site)))
}

/**
 * The database checkpoint to take before a tool changes a site. Every change gets its own, so Undo
 * goes back exactly one change. Call it from inside `onSite` (it assumes the lock is held and MySQL is up).
 */
export function toolCheckpoint(m: SiteManager, site: Site, label: string, task: Task): Promise<string> {
  return writeBackup(m, site, label, task, { kind: 'database' })
}

/** Hook and option names: WordPress allows most characters, but not control characters or huge lengths. */
export function checkName(value: unknown, what: string, max = 191): string {
  const s = String(value ?? '')
  if (!s.trim()) throw new Error(`Enter ${what}`)
  if (s.length > max) throw new Error(`That ${what} is too long`)
  if (/[\u0000-\u001f]/.test(s)) throw new Error(`That ${what} has characters it can't contain`)
  return s
}
