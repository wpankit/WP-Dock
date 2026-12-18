import { Menu, Notification, Tray, nativeImage, nativeTheme, shell, type MenuItemConstructorOptions } from 'electron'
import { isWin } from './platform'
import type { SiteManager } from './sites'
import { trayMenu, trayMenuKey, type TrayAction, type TrayItem } from './tray-menu'

/**
 * WP Dock's menu bar icon: every site with its status, start/stop, Open Site, WP Admin and Finder, plus
 * Stop All Sites. The menu is rebuilt only when something it shows changes.
 */

/** The WP Dock mark (two containers on a wide one, on a pier) drawn as a template image, black on clear. */
function icon(): Electron.NativeImage {
  const size = 36 // 18 pt at 2x
  const scale = 0.7 * 2 // logo units → pixels; the logo's 24-unit-wide drawing becomes ~17 pt
  const offX = (size - 24 * scale) / 2 - 4 * scale
  const offY = (size - 18.5 * scale) / 2 - 8 * scale
  // [x, y, w, h, r] in the logo's 32-unit grid (see renderer/src/components/Logo.tsx).
  const shapes = [
    [7, 8, 8, 6, 1.5],
    [17, 8, 8, 6, 1.5],
    [7, 16, 18, 6, 1.5],
    [4, 24.5, 24, 2, 1],
  ]
  const inside = (x: number, y: number) =>
    shapes.some(([sx, sy, w, h, r]) => {
      const dx = Math.max(sx + r - x, 0, x - (sx + w - r))
      const dy = Math.max(sy + r - y, 0, y - (sy + h - r))
      return dx * dx + dy * dy <= r * r
    })
  const buf = Buffer.alloc(size * size * 4)
  const n = 4 // 4×4 samples per pixel for smooth edges
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let hits = 0
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
          const x = (px + (i + 0.5) / n - offX) / scale
          const y = (py + (j + 0.5) / n - offY) / scale
          if (inside(x, y)) hits++
        }
      }
      const i = (py * size + px) * 4
      // Windows has no template images: draw it white on a dark taskbar, near-black on a light one.
      if (isWin) buf.fill(nativeTheme.shouldUseDarkColorsForSystemIntegratedUI ? 255 : 32, i, i + 3)
      buf[i + 3] = Math.round((hits / (n * n)) * 255)
    }
  }
  const img = nativeImage.createFromBitmap(buf, { width: size, height: size, scaleFactor: 2 })
  if (!isWin) img.setTemplateImage(true)
  return img
}

export class MenuBar {
  private tray: Tray | null = null
  private key = ''

  constructor(
    private readonly m: SiteManager,
    private readonly app: { open(siteId?: string): void; quit(): void },
  ) {
    m.onChange(() => this.refresh())
  }

  get visible(): boolean {
    return !!this.tray
  }

  /** Show or hide the icon. */
  apply(show: boolean): void {
    if (show && !this.tray) {
      this.tray = new Tray(icon())
      // On Windows a left click opens the menu too (by default only a right click does).
      if (isWin) this.tray.on('click', () => this.tray?.popUpContextMenu())
      this.key = ''
      this.refresh()
    } else if (!show && this.tray) {
      this.tray.destroy()
      this.tray = null
    }
  }

  private refresh(): void {
    if (!this.tray) return
    const m = this.m
    const runtime = Object.fromEntries(m.sites.map((s) => [s.id, { status: m.status(s.id) }]))
    const input = { sites: m.sites, folders: m.folders, runtime, updates: m.updates }
    const key = trayMenuKey(input)
    if (key === this.key) return
    this.key = key
    const running = m.sites.filter((s) => m.status(s.id) === 'running').length
    this.tray.setToolTip(running ? `WP Dock: ${running} site${running === 1 ? '' : 's'} running` : 'WP Dock')
    this.tray.setContextMenu(Menu.buildFromTemplate(this.build(trayMenu(input))))
  }

  private build(items: TrayItem[]): MenuItemConstructorOptions[] {
    return items.map((item) =>
      item.type === 'separator'
        ? { type: 'separator' }
        : {
            label: item.label ?? '',
            enabled: item.enabled !== false,
            ...(item.submenu ? { submenu: this.build(item.submenu) } : {}),
            ...(item.action ? { click: () => void this.run(item.action!) } : {}),
          },
    )
  }

  private async run(action: TrayAction): Promise<void> {
    const m = this.m
    try {
      switch (action.type) {
        case 'start':
          return await m.startSite(action.siteId)
        case 'stop':
          return await m.stopSite(action.siteId)
        case 'open-site': {
          if (m.status(action.siteId) !== 'running') await m.startSite(action.siteId)
          return await shell.openExternal(m.siteUrl(m.get(action.siteId)))
        }
        case 'open-admin':
          return await shell.openExternal(await m.loginUrl(action.siteId))
        case 'show-files': {
          const err = await shell.openPath(m.get(action.siteId).path)
          if (err) throw new Error(err)
          return
        }
        case 'show-site':
          return this.app.open(action.siteId)
        case 'stop-all': {
          const running = m.sites.filter((s) => m.status(s.id) === 'running')
          await Promise.allSettled(running.map((s) => m.stopSite(s.id)))
          return
        }
        case 'open-app':
          return this.app.open()
        case 'quit':
          return this.app.quit()
      }
    } catch (err) {
      const message = (err as Error).message
      console.error('[wp-dock] menu bar action failed:', message)
      if (Notification.isSupported()) new Notification({ title: 'WP Dock', body: message }).show()
    }
  }
}
