import type { AppState } from '../../../../shared/types'
import { toolById } from '../../../../shared/tools'
import { ToolIcon } from './ToolIcon'
import { JsonTool } from './JsonTool'
import { siteUrl } from '../common'
import { CronTool } from './CronTool'
import { SearchReplaceTool } from './SearchReplaceTool'
import { SerializedTool } from './SerializedTool'
import { PickSite } from './site-ui'
import { WpConfigTool } from './WpConfigTool'
import { togglePinned, useToolPrefs } from './store'

interface Props {
  state: AppState
  toolId: string
  /** The site a site tool works on. */
  siteId?: string
  onSite(id: string): void
  onBack(): void
}

/**
 * The frame every tool sits in: a way back, the tool's name and what it does, Pin, and for site
 * tools the site it works on. The tool itself fills the rest.
 */
export function ToolView({ state, toolId, siteId, onSite, onBack }: Props) {
  const tool = toolById(toolId)
  const { pinned } = useToolPrefs()
  if (!tool) return null
  const isPinned = pinned.includes(tool.id)
  const site = state.sites.find((s) => s.id === siteId)

  return (
    <div className="tool-view">
      <button className="link back" onClick={onBack}>
        ← All tools
      </button>
      <header className="tool-head">
        <span className="tool-head-icon">
          <ToolIcon path={tool.icon} size={22} />
        </span>
        <div className="tool-head-text">
          <h1>{tool.name}</h1>
          <p className="muted">{tool.description}</p>
        </div>
        <div className="tool-head-actions">
          {tool.scope === 'site' && (
            <label className="inline-field">
              Site
              <select value={site?.id ?? ''} onChange={(e) => onSite(e.target.value)}>
                {!site && <option value="">Choose a site…</option>}
                {state.sites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            className={`btn small ${isPinned ? 'pinned' : ''}`}
            aria-pressed={isPinned}
            title={isPinned ? 'Remove from the sidebar' : 'Keep it in the sidebar'}
            onClick={() => togglePinned(tool.id)}
          >
            {isPinned ? 'Pinned' : 'Pin'}
          </button>
        </div>
      </header>
      {tool.status === 'soon' ? (
        <div className="tools-none">This tool is coming in a later version of WP Dock.</div>
      ) : tool.id === 'json' ? (
        <JsonTool />
      ) : tool.scope === 'site' && !site ? (
        <PickSite />
      ) : site && state.runtime[site.id]?.status === 'provisioning' ? (
        <div className="tools-none">{site.name} is still being set up.</div>
      ) : site && tool.id === 'search-replace' ? (
        <SearchReplaceTool key={site.id} site={site} siteUrl={siteUrl(state, site.domain, site.https)} />
      ) : site && tool.id === 'serialized' ? (
        <SerializedTool key={site.id} site={site} />
      ) : site && tool.id === 'wp-config' ? (
        <WpConfigTool key={site.id} site={site} />
      ) : site && tool.id === 'cron' ? (
        <CronTool key={site.id} site={site} running={state.runtime[site.id]?.status === 'running'} />
      ) : null}
    </div>
  )
}
