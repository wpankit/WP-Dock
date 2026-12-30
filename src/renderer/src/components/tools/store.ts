import { useSyncExternalStore } from 'react'
import { toolById } from '../../../../shared/tools'

/**
 * Recent and pinned tools, kept in this window's localStorage. They are per-computer preferences,
 * so the main process doesn't need to know about them. The sidebar and the Tools home share them.
 */

export interface RecentTool {
  tool: string
  /** The site it was used on, for site tools. */
  site?: string
}

interface ToolPrefs {
  recent: RecentTool[]
  pinned: string[]
}

const KEY = 'wpdock.tools'
const MAX_RECENT = 6
const DEFAULT: ToolPrefs = { recent: [], pinned: ['json'] }

function load(): ToolPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<ToolPrefs> | null
    if (!raw) return DEFAULT
    return {
      recent: Array.isArray(raw.recent)
        ? raw.recent.filter((r) => r && typeof r.tool === 'string' && toolById(r.tool))
        : [],
      pinned: Array.isArray(raw.pinned) ? raw.pinned.filter((id) => typeof id === 'string' && toolById(id)) : [],
    }
  } catch {
    return DEFAULT
  }
}

let prefs = load()
const listeners = new Set<() => void>()

function save(next: ToolPrefs) {
  prefs = next
  localStorage.setItem(KEY, JSON.stringify(next))
  for (const l of listeners) l()
}

export function useToolPrefs(): ToolPrefs {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => prefs,
  )
}

/** Puts a tool (on a site, for site tools) at the front of Recent. */
export function noteRecent(tool: string, site?: string) {
  const same = (r: RecentTool) => r.tool === tool && r.site === site
  save({ ...prefs, recent: [{ tool, site }, ...prefs.recent.filter((r) => !same(r))].slice(0, MAX_RECENT) })
}

/** Drops Recent entries for a site that no longer exists. */
export function forgetSites(existing: Set<string>) {
  const recent = prefs.recent.filter((r) => !r.site || existing.has(r.site))
  if (recent.length !== prefs.recent.length) save({ ...prefs, recent })
}

export function togglePinned(tool: string) {
  const pinned = prefs.pinned.includes(tool) ? prefs.pinned.filter((id) => id !== tool) : [...prefs.pinned, tool]
  save({ ...prefs, pinned })
}
