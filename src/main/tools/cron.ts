import type { CronEvent, CronInfo, CronRunResult, Site } from '../../shared/types'
import type { SiteManager } from '../sites'
import { checkName, jsonOut, onSite, toolCheckpoint, wp, wpOk } from './common'

/**
 * T4: a site's scheduled events through `wp cron`. Running or deleting an event changes the site, so
 * a database checkpoint comes first.
 */

interface CliEvent {
  hook: string
  next_run_gmt: string
  next_run_relative: string
  recurrence: string
  schedule: string | false
  args: unknown[]
}

async function read(m: SiteManager, site: Site): Promise<CronInfo> {
  const [events, schedules] = await Promise.all([
    wpOk(site, ['cron', 'event', 'list'], {
      opts: ['--fields=hook,next_run_gmt,next_run_relative,recurrence,schedule,args', '--format=json'],
    }),
    wpOk(site, ['cron', 'schedule', 'list'], { opts: ['--format=json'] }),
  ])
  let spawn: CronInfo['spawn'] = null
  if (m.status(site.id) === 'running') {
    // WP-Cron runs when WordPress can request its own wp-cron.php; this checks that loopback.
    const test = await wp(site, ['cron', 'test'], { timeoutMs: 20_000 })
    const text = `${test.stdout}\n${test.stderr}`
      .split('\n')
      .map((l) => l.trim())
      .find((l) => /^(Success|Error|Warning):/.test(l))
    spawn = { ok: test.code === 0, message: (text ?? '').replace(/^(Success|Error|Warning):\s*/, '') }
  }
  return {
    events: jsonOut<CliEvent[]>(events.stdout).map((e): CronEvent => ({
      hook: e.hook,
      nextRunGmt: e.next_run_gmt,
      nextRunRelative: e.next_run_relative,
      recurrence: e.recurrence,
      schedule: e.schedule,
      args: Array.isArray(e.args) ? e.args : [],
    })),
    schedules: jsonOut<CronInfo['schedules']>(schedules.stdout),
    spawn,
  }
}

export function listCron(m: SiteManager, id: string): Promise<CronInfo> {
  return onSite(m, id, (site) => read(m, site))
}

/** Runs every event with this hook now, as WP-Cron would. */
export function runCron(m: SiteManager, id: string, hook: string): Promise<CronRunResult> {
  const h = checkName(hook, 'a hook name')
  return onSite(m, id, (site) =>
    m.tasks.run(id, `Running cron event ${h}`, async (task) => {
      const checkpoint = await toolCheckpoint(m, site, 'Before running cron events', task)
      const res = await wpOk(site, ['cron', 'event', 'run'], { args: [h], timeoutMs: 10 * 60 * 1000, task })
      return { info: await read(m, site), output: res.stdout.trim(), checkpoint }
    }),
  )
}

/** Unschedules every event with this hook. A plugin that schedules it again on load will bring it back. */
export function deleteCron(m: SiteManager, id: string, hook: string): Promise<CronInfo> {
  const h = checkName(hook, 'a hook name')
  return onSite(m, id, (site) =>
    m.tasks.run(id, `Deleting cron event ${h}`, async (task) => {
      await toolCheckpoint(m, site, 'Before deleting cron events', task)
      await wpOk(site, ['cron', 'event', 'delete'], { args: [h], task })
      return read(m, site)
    }),
  )
}
