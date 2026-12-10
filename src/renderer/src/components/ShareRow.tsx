import type { AppState, Site } from '../../../shared/types'
import type { Run } from '../App'
import { Copyable } from './common'

/** Overview row for a site's share link: a temporary public address through Cloudflare. */
export function ShareRow({ site, state, run, busy }: { site: Site; state: AppState; run: Run; busy: boolean }) {
  const api = window.wpdock
  const share = state.shares?.[site.id]
  const running = state.runtime[site.id]?.status === 'running'
  const url = share?.status === 'on' ? share.url : undefined
  const starting = share?.status === 'starting'

  return (
    <section className={`tools-row share-row${url ? ' on' : ''}`}>
      <div>
        <strong>Share link</strong>
        {url ? (
          <>
            <span className="share-link">
              <Copyable value={url} display={url.replace(/^https:\/\//, '')} />
              <button className="btn small" onClick={() => window.open(url)}>
                Open
              </button>
            </span>
            <span>
              Anyone with the link can see this site until you stop sharing, stop the site or quit WP Dock. Logging in
              and wp-admin are turned off on the link.
            </span>
          </>
        ) : (
          <span>
            {starting
              ? 'Opening a public link through Cloudflare…'
              : 'A temporary public link through Cloudflare, to show this site to someone. Logging in and wp-admin are turned off on the link.'}
          </span>
        )}
        {share?.status === 'error' && <span className="share-error">{share.error}</span>}
      </div>
      {url || starting ? (
        <button className="btn" onClick={() => run('Stop sharing', () => api.stopSharing(site.id))}>
          {starting ? 'Cancel' : 'Stop sharing'}
        </button>
      ) : (
        <button
          className="btn"
          disabled={busy || !running}
          title={running ? undefined : 'Start the site to share it'}
          onClick={() =>
            run('Share', async () => {
              await api.shareSite(site.id).catch((err: Error) => {
                // Cancelling isn't an error worth a message.
                if (!/Sharing was stopped/.test(err.message)) throw err
              })
            })
          }
        >
          Share
        </button>
      )}
    </section>
  )
}
