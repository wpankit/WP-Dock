import { TOOLS } from '../../../../shared/tools'
import { ToolCard } from './ToolsHome'

/** A site's Tools tab: the tools that work on a site, opening already set to this one. */
export function SiteToolsTab({ onOpen }: { onOpen(tool: string): void }) {
  const tools = TOOLS.filter((t) => t.scope === 'site')
  const ready = tools.filter((t) => t.status === 'ready').length
  return (
    <div className="site-tools">
      <p className="muted">
        {ready
          ? 'These open set to this site. Anything that changes the site saves a database checkpoint first, so you can undo it.'
          : 'Tools that work on this site are on the way, starting with Search & replace. Everyday tools such as JSON are in the sidebar under Tools.'}
      </p>
      <div className="tool-grid">
        {tools.map((t) => (
          <ToolCard key={t.id} tool={t} onOpen={() => onOpen(t.id)} />
        ))}
      </div>
    </div>
  )
}
