import { app } from 'electron'
import type { AppUpdateState } from '../shared/types'

const REPO = 'wpankit/WP-Dock'
const LATEST_RELEASE = `https://api.github.com/repos/${REPO}/releases/latest`
const DAY_MS = 24 * 60 * 60 * 1000
/** How often to see whether the daily check is due, so a Mac that slept through it checks soon after. */
const TICK_MS = 60 * 60 * 1000
/** The first check waits a little, so it never slows down starting the app. */
const FIRST_CHECK_MS = 20 * 1000

/** "1.2.3" or "v1.2.3" → [1, 2, 3]; null for anything else, pre-releases included. */
function parse(version: string): number[] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version.trim())
  return m ? m.slice(1).map(Number) : null
}

/** Whether version `a` is newer than `b`. */
export function isNewer(a: string, b: string): boolean {
  const x = parse(a)
  const y = parse(b)
  if (!x || !y) return false
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]
  return false
}

/**
 * Tells the user when a newer WP Dock is out. Once a day (when Settings allows it), and whenever they
 * choose Check for Updates, it asks GitHub for the latest release. Only the app's version is sent, in
 * the User-Agent. It never downloads or installs anything: the user gets the new DMG from GitHub.
 */
export class AppUpdates {
  state: AppUpdateState
  private lastSuccess = 0
  private timers: NodeJS.Timeout[] = []
  private pending: Promise<void> | null = null

  constructor(
    private readonly enabled: () => boolean,
    private readonly changed: () => void,
  ) {
    this.state = { current: this.current(), available: null, checkedAt: null, error: null }
  }

  /** This copy's version. A development build can pretend to be older (WPDOCK_PRETEND_VERSION) to try the notice. */
  private current(): string {
    const pretend = app.isPackaged ? undefined : process.env.WPDOCK_PRETEND_VERSION
    return pretend && parse(pretend) ? pretend : app.getVersion()
  }

  /** Check soon after launch and then once a day, while the setting is on. */
  start(): void {
    this.stop()
    const due = () => this.enabled() && Date.now() - this.lastSuccess >= DAY_MS
    const first = setTimeout(() => due() && void this.check(), FIRST_CHECK_MS)
    const tick = setInterval(() => due() && void this.check(), TICK_MS)
    first.unref()
    tick.unref()
    this.timers = [first, tick]
  }

  stop(): void {
    for (const t of this.timers) clearTimeout(t)
    this.timers = []
  }

  /** Forget what the last check found (when the user turns checking off). */
  clear(): void {
    this.state = { current: this.current(), available: null, checkedAt: null, error: null }
    this.changed()
  }

  /** Ask GitHub now. Calls made while a check is running share it. */
  check(): Promise<void> {
    this.pending ??= this.fetchLatest().finally(() => {
      this.pending = null
    })
    return this.pending
  }

  private async fetchLatest(): Promise<void> {
    const current = this.current()
    try {
      // A development build can point at another address, to try what happens when the check fails.
      const url = (!app.isPackaged && process.env.WPDOCK_UPDATE_URL) || LATEST_RELEASE
      const res = await fetch(url, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': `WP Dock/${app.getVersion()}` },
        signal: AbortSignal.timeout(15000),
      })
      if (!res.ok) throw new Error(`GitHub answered with HTTP ${res.status}.`)
      const release = (await res.json()) as { tag_name?: unknown; draft?: unknown; prerelease?: unknown }
      const tag = typeof release.tag_name === 'string' ? release.tag_name : ''
      const version = tag.replace(/^v/, '')
      if (!parse(version)) throw new Error('GitHub’s latest release has an unexpected version number.')
      const newer = !release.draft && !release.prerelease && isNewer(version, current)
      this.state = {
        current,
        available: newer ? { version, url: `https://github.com/${REPO}/releases/tag/v${version}` } : null,
        checkedAt: new Date().toISOString(),
        error: null,
      }
      this.lastSuccess = Date.now()
    } catch (err) {
      // Offline, or GitHub is down: keep what the last check found, and try again within the hour.
      const e = err as Error
      const error =
        e.name === 'TimeoutError'
          ? 'GitHub didn’t answer in time.'
          : e.message === 'fetch failed'
            ? 'WP Dock couldn’t reach GitHub. Check your internet connection.'
            : e.message
      this.state = { ...this.state, current, checkedAt: new Date().toISOString(), error }
    }
    this.changed()
  }
}
