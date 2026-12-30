import { useState } from 'react'
import type { AppState } from '../../../../shared/types'
import {
  TOOLS,
  TOOL_CATEGORIES,
  toolById,
  toolMatches,
  type ToolCategory,
  type ToolDef,
} from '../../../../shared/tools'
import { PALETTE_KEY, THIS_COMPUTER } from '../../platform'
import { ToolIcon } from './ToolIcon'
import { useToolPrefs } from './store'

interface Props {
  state: AppState
  onOpen(tool: string, site?: string): void
}

/** The Tools home: search by the job, category chips, Recent, then site tools and everyday tools. */
export function ToolsHome({ state, onOpen }: Props) {
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<ToolCategory | 'all'>('all')
  const { recent } = useToolPrefs()

  // Tools you can open come first; planned ones follow in plan order.
  const shown = TOOLS.filter((t) => toolMatches(t, category, query)).sort(
    (a, b) => Number(a.status === 'soon') - Number(b.status === 'soon'),
  )
  const siteTools = shown.filter((t) => t.scope === 'site')
  const everyday = shown.filter((t) => t.scope === 'any')
  const siteName = (id?: string) => state.sites.find((s) => s.id === id)?.name
  const recentShown = recent.filter((r) => !r.site || siteName(r.site))

  return (
    <div className="tools-home">
      <header className="tools-head">
        <h1>Tools</h1>
        <p className="muted">
          What you reach for while building a WordPress site. Free, and it all runs on {THIS_COMPUTER}: nothing is
          uploaded.
        </p>
      </header>

      <label className="tools-search">
        <ToolIcon path="M10 4a6 6 0 1 0 0 12a6 6 0 0 0 0-12zM20 20l-5.5-5.5" />
        <input
          type="search"
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              const first = shown.find((t) => t.status === 'ready')
              if (first) onOpen(first.id)
            }
            if (e.key === 'Escape') setQuery('')
          }}
          placeholder="Search by the job: json, webp, salts, serialized, cron…"
          aria-label="Search tools"
        />
        <kbd title="Open the command palette from anywhere">{PALETTE_KEY}</kbd>
      </label>

      <div className="chips" role="group" aria-label="Categories">
        {TOOL_CATEGORIES.map((c) => (
          <button
            key={c.id}
            className={`chip ${category === c.id ? 'on' : ''}`}
            aria-pressed={category === c.id}
            onClick={() => setCategory(c.id)}
          >
            {c.label}
          </button>
        ))}
      </div>

      {recentShown.length > 0 && !query && category === 'all' && (
        <div className="tools-recent">
          <span className="eyebrow">Recent</span>
          {recentShown.map((r) => {
            const t = toolById(r.tool)
            if (!t) return null
            const name = siteName(r.site)
            return (
              <button key={`${r.tool}:${r.site ?? ''}`} className="pill" onClick={() => onOpen(r.tool, r.site)}>
                {t.name}
                {name && <span className="muted"> · {name}</span>}
              </button>
            )
          })}
        </div>
      )}

      {siteTools.length > 0 && (
        <section className="tools-section">
          <div className="tools-section-head">
            <h2>Works on your sites</h2>
            <span className="muted">
              Pick a site, or open these from a site's Tools tab. Anything that changes a site saves a database
              checkpoint first.
            </span>
          </div>
          <div className="tool-grid">
            {siteTools.map((t) => (
              <ToolCard key={t.id} tool={t} onOpen={() => onOpen(t.id)} />
            ))}
          </div>
        </section>
      )}

      {everyday.length > 0 && (
        <section className="tools-section">
          <div className="tools-section-head">
            <h2>Everyday web tools</h2>
            <span className="muted">The small jobs you'd otherwise paste into a website.</span>
          </div>
          <div className="tool-grid small">
            {everyday.map((t) => (
              <ToolCard key={t.id} tool={t} small onOpen={() => onOpen(t.id)} />
            ))}
          </div>
        </section>
      )}

      {shown.length === 0 && (
        <div className="tools-none">
          No tool matches “{query}” yet.{' '}
          <a href="https://github.com/wpankit/WP-Dock/issues/new/choose" target="_blank" rel="noreferrer">
            Suggest one on GitHub
          </a>
          .
        </div>
      )}
    </div>
  )
}

export function ToolCard({ tool, small = false, onOpen }: { tool: ToolDef; small?: boolean; onOpen(): void }) {
  const soon = tool.status === 'soon'
  return (
    <button
      className={`tool-card ${small ? 'small' : ''} ${soon ? 'soon' : ''}`}
      disabled={soon}
      onClick={onOpen}
      title={soon ? 'Coming in a later version' : undefined}
    >
      <span className="tool-card-icon">
        <ToolIcon path={tool.icon} size={small ? 16 : 18} />
      </span>
      <span className="tool-card-text">
        <span className="tool-card-name">
          {tool.name}
          {soon && <span className="soon-badge">Soon</span>}
        </span>
        <span className="tool-card-desc">{tool.description}</span>
      </span>
    </button>
  )
}
