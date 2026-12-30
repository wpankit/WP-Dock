import { useEffect, useState } from 'react'
import type { CronEvent, CronInfo, Site } from '../../../../shared/types'
import { Done, Note, useAction } from './site-ui'

/** T4: a site's scheduled events, with run now and delete, and whether WP-Cron can fire at all. */
export function CronTool({ site, running }: { site: Site; running: boolean }) {
  const [info, setInfo] = useState<CronInfo | null>(null)
  const [filter, setFilter] = useState('')
  const [ran, setRan] = useState<{ hook: string; output: string; checkpoint: string } | null>(null)
  const { busy, error, act } = useAction()

  const load = () => act('load', async () => setInfo(await window.wpdock.listCron(site.id)))

  useEffect(() => {
    setInfo(null)
    setRan(null)
    void load()
    // Reload when the site starts or stops: the loopback check only runs on a running site.
  }, [site.id, running])

  const run = (hook: string) =>
    act(`run:${hook}`, async () => {
      const r = await window.wpdock.runCron(site.id, hook)
      setInfo(r.info)
      setRan({ hook, output: r.output, checkpoint: r.checkpoint })
    })

  const remove = (hook: string) =>
    act(`delete:${hook}`, async () => {
      setInfo(await window.wpdock.deleteCron(site.id, hook))
      setRan(null)
    })

  const events = (info?.events ?? []).filter((e) => !filter || e.hook.toLowerCase().includes(filter.toLowerCase()))
  const due = (info?.events ?? []).filter((e) => isDue(e)).length

  return (
    <div className="tool-body">
      <div className="tool-actions">
        <input
          className="filter-input"
          placeholder="Filter hooks…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <button className="btn" disabled={!!busy} onClick={load}>
          {busy === 'load' ? 'Reading…' : 'Refresh'}
        </button>
      </div>

      {info && (
        <Note kind={info.spawn === null ? 'info' : info.spawn.ok ? 'ok' : 'warn'}>
          {info.spawn === null
            ? 'Start the site to check that WP-Cron can run on its own. You can still run events here.'
            : info.spawn.ok
              ? 'WP-Cron can run: WordPress reached its own wp-cron.php.'
              : `WP-Cron may not run on its own: ${info.spawn.message || 'WordPress could not reach wp-cron.php'}.`}
          {due > 0 && ` ${due} event${due === 1 ? ' is' : 's are'} overdue.`}
        </Note>
      )}
      {error && <Note kind="error">{error}</Note>}
      {ran && (
        <>
          <Done site={site} checkpoint={ran.checkpoint} message={`Ran ${ran.hook}.`} />
          {ran.output && <pre className="cron-output mono">{ran.output}</pre>}
        </>
      )}

      {!info && !error && <p className="muted">Reading scheduled events…</p>}
      {info && (
        <table className="table cron-table">
          <thead>
            <tr>
              <th>Hook</th>
              <th>Next run</th>
              <th>Repeats</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {events.length === 0 && (
              <tr>
                <td colSpan={4} className="muted">
                  {filter ? 'No hooks match.' : 'Nothing is scheduled.'}
                </td>
              </tr>
            )}
            {events.map((e, i) => (
              <tr key={`${e.hook}-${e.nextRunGmt}-${i}`}>
                <td>
                  <span className="mono">{e.hook}</span>
                  {e.args.length > 0 && <div className="muted small mono">{JSON.stringify(e.args)}</div>}
                </td>
                <td title={`${e.nextRunGmt} UTC`} className={isDue(e) ? 'overdue' : ''}>
                  {isDue(e) ? 'Overdue' : `in ${e.nextRunRelative}`}
                </td>
                <td className="muted">{e.schedule ? e.recurrence : 'Once'}</td>
                <td className="actions-cell">
                  <button className="btn small" disabled={!!busy} onClick={() => run(e.hook)}>
                    {busy === `run:${e.hook}` ? 'Running…' : 'Run now'}
                  </button>
                  <button className="btn small" disabled={!!busy} onClick={() => remove(e.hook)}>
                    Delete
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {info && info.schedules.length > 0 && (
        <p className="muted small">Schedules: {info.schedules.map((s) => `${s.display} (${s.name})`).join(', ')}</p>
      )}
    </div>
  )
}

/** WP-CLI says "now" or a negative-looking relative time for events whose time has passed. */
function isDue(e: CronEvent): boolean {
  const t = Date.parse(e.nextRunGmt.replace(' ', 'T') + 'Z')
  return Number.isFinite(t) && t <= Date.now()
}
