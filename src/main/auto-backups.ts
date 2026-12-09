import type { AutoBackup } from '../shared/types'
import { createBackup, listBackups, pruneAutoBackups } from './site-ops'
import type { SiteManager } from './sites'

/**
 * Automatic backups. Every few minutes WP Dock looks for sites whose daily or weekly backup is due and
 * backs them up, one at a time, while the app is open. A site nobody has started since its last
 * automatic backup is skipped (it can't have changed), and only the newest `keep` automatic backups are
 * kept. Manual backups and database checkpoints are never pruned.
 */

const HOUR = 60 * 60 * 1000
const EVERY: Record<Exclude<AutoBackup['schedule'], 'off'>, number> = { daily: 24 * HOUR, weekly: 7 * 24 * HOUR }
const TICK_MS = 10 * 60 * 1000

export const AUTO_BACKUP_DEFAULT: AutoBackup = { schedule: 'off', keep: 5 }

export function checkAutoBackup(raw: unknown): AutoBackup {
  const plan = (raw ?? {}) as Partial<AutoBackup>
  const schedule = plan.schedule
  if (schedule !== 'off' && schedule !== 'daily' && schedule !== 'weekly') {
    throw new Error('schedule must be "off", "daily" or "weekly"')
  }
  const keep = Math.round(Number(plan.keep ?? AUTO_BACKUP_DEFAULT.keep))
  if (!Number.isFinite(keep) || keep < 1 || keep > 50) throw new Error('Keep between 1 and 50 automatic backups')
  return { schedule, keep }
}

export class AutoBackups {
  private timer: NodeJS.Timeout | null = null
  private soon: NodeJS.Timeout | null = null
  private running = false

  constructor(private readonly m: SiteManager) {}

  start(): void {
    this.timer = setInterval(() => void this.tick(), TICK_MS)
    this.kick(60_000)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    if (this.soon) clearTimeout(this.soon)
    this.timer = this.soon = null
  }

  /** Look again shortly, e.g. right after the user turns automatic backups on. */
  kick(delayMs = 5000): void {
    if (this.soon) clearTimeout(this.soon)
    this.soon = setTimeout(() => {
      this.soon = null
      void this.tick()
    }, delayMs)
  }

  /** Change a site's plan; backups beyond the new `keep` are pruned straight away. */
  async set(id: string, raw: unknown): Promise<void> {
    const site = this.m.get(id)
    const plan = checkAutoBackup(raw)
    site.autoBackup = plan
    this.m.persist()
    if (await pruneAutoBackups(id, plan.keep)) this.m.changed()
    if (plan.schedule !== 'off') this.kick()
  }

  private async tick(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      for (const site of [...this.m.sites]) {
        const plan = site.autoBackup
        if (!plan || plan.schedule === 'off') continue
        const status = this.m.status(site.id)
        if (status === 'running') this.m.touch(site.id)
        if (status !== 'running' && status !== 'stopped') continue
        const lastAuto = (await listBackups(site.id)).find((b) => b.auto)
        if (lastAuto && Date.now() - Date.parse(lastAuto.createdAt) < EVERY[plan.schedule]) continue
        // Unused since the last automatic backup: nothing can have changed.
        if (lastAuto && status !== 'running' && !(site.lastActiveAt && site.lastActiveAt > lastAuto.createdAt)) continue
        try {
          await createBackup(this.m, site.id, `Automatic ${plan.schedule} backup`, { auto: true })
          if (await pruneAutoBackups(site.id, plan.keep)) this.m.changed()
        } catch (err) {
          console.error(`[wp-dock] automatic backup of ${site.id} failed:`, (err as Error).message)
        }
      }
    } finally {
      this.running = false
    }
  }
}
