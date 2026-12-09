import type { Folder, Site, SiteRuntime, UpdateCounts } from '../shared/types'

/**
 * What the menu bar menu shows, as plain data (no Electron), so it's easy to reason about and test.
 * tray.ts turns it into a native menu and wires up the actions.
 */

export type TrayAction =
  | { type: 'start' | 'stop' | 'open-site' | 'open-admin' | 'show-files' | 'show-site'; siteId: string }
  | { type: 'stop-all' | 'open-app' | 'quit' }

export interface TrayItem {
  label?: string
  type?: 'separator'
  enabled?: boolean
  action?: TrayAction
  submenu?: TrayItem[]
}

const BUSY = new Set(['provisioning', 'starting', 'stopping', 'busy'])

const STATUS_WORD: Record<string, string> = {
  provisioning: 'Setting up…',
  starting: 'Starting…',
  stopping: 'Stopping…',
  busy: 'Working…',
  error: 'Error',
}

function siteItem(site: Site, rt: SiteRuntime | undefined, updates: UpdateCounts | undefined, indent: boolean) {
  const status = rt?.status ?? 'stopped'
  const running = status === 'running'
  const busy = BUSY.has(status)
  const ready = status !== 'provisioning'
  const mark = running ? '●' : busy ? '◐' : '○'
  const extra = STATUS_WORD[status] ? ` — ${STATUS_WORD[status]}` : ''
  const pending = (updates?.plugins ?? 0) + (updates?.themes ?? 0)
  const submenu: TrayItem[] = [
    running
      ? { label: 'Stop', enabled: !busy, action: { type: 'stop', siteId: site.id } }
      : { label: 'Start', enabled: !busy && ready, action: { type: 'start', siteId: site.id } },
    { type: 'separator' },
    { label: 'Open Site', enabled: ready, action: { type: 'open-site', siteId: site.id } },
    { label: 'WP Admin', enabled: ready && !!site.admin.user, action: { type: 'open-admin', siteId: site.id } },
    { label: 'Show in Finder', enabled: ready, action: { type: 'show-files', siteId: site.id } },
    { type: 'separator' },
    {
      label: pending ? `Show in WP Dock (${pending} update${pending === 1 ? '' : 's'})` : 'Show in WP Dock',
      action: { type: 'show-site', siteId: site.id },
    },
  ]
  return { label: `${indent ? '    ' : ''}${mark} ${site.name}${extra}`, submenu }
}

export function trayMenu(input: {
  sites: Site[]
  folders: Folder[]
  runtime: Record<string, SiteRuntime>
  updates: Record<string, UpdateCounts>
}): TrayItem[] {
  const { sites, folders, runtime, updates } = input
  const byName = (a: Site, b: Site) => a.name.localeCompare(b.name)
  const known = new Set(folders.map((f) => f.id))
  const loose = sites.filter((s) => !s.folder || !known.has(s.folder)).sort(byName)
  const items: TrayItem[] = []
  const running = sites.filter((s) => runtime[s.id]?.status === 'running').length

  items.push({ label: running ? `${running} of ${sites.length} running` : 'No sites running', enabled: false })
  items.push({ type: 'separator' })
  if (!sites.length) items.push({ label: 'No sites yet', enabled: false })
  for (const s of loose) items.push(siteItem(s, runtime[s.id], updates[s.id], false))
  for (const f of folders) {
    const inside = sites.filter((s) => s.folder === f.id).sort(byName)
    if (!inside.length) continue
    items.push({ label: f.name, enabled: false })
    for (const s of inside) items.push(siteItem(s, runtime[s.id], updates[s.id], true))
  }
  items.push({ type: 'separator' })
  items.push({ label: 'Stop All Sites', enabled: running > 0, action: { type: 'stop-all' } })
  items.push({ label: 'Open WP Dock', action: { type: 'open-app' } })
  items.push({ type: 'separator' })
  items.push({ label: 'Quit WP Dock', action: { type: 'quit' } })
  return items
}

/** Changes whenever the menu would look different; the menu is only rebuilt then. */
export function trayMenuKey(input: Parameters<typeof trayMenu>[0]): string {
  return JSON.stringify(trayMenu(input))
}
