import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import path from 'node:path'
import type { CreateSiteInput, ImportSiteInput, PhpLimits } from '../shared/types'
import { openSiteShell } from './site-shell'
import { SiteManager } from './sites'
import { run } from './util/proc'

if (!app.requestSingleInstanceLock()) app.exit(0)
// Keep Chromium's caches out of the way of WP Dock's own data (sites.json, mysql/, logs/…).
app.setPath('sessionData', path.join(app.getPath('userData'), 'Chromium'))

let win: BrowserWindow | null = null
let manager: SiteManager

function createWindow() {
  win = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 900,
    minHeight: 560,
    title: 'WP Dock',
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#0d1b2a',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  win.once('ready-to-show', () => win?.show())
  // Links never navigate the app window; they open in the user's browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(path.join(__dirname, '../renderer/index.html'))
  win.on('closed', () => (win = null))
}

const EDITORS = [
  'com.microsoft.VSCode',
  'com.todesktop.230313mzl4w4u92' /* Cursor */,
  'com.visualstudio.code.oss',
  'dev.zed.Zed',
  'com.sublimetext.4',
]

async function openInEditor(dir: string) {
  for (const id of EDITORS) {
    const res = await run('open', ['-b', id, dir])
    if (res.code === 0) return
  }
  throw new Error('No supported editor found (VS Code, Cursor, VSCodium, Zed or Sublime Text).')
}

function registerIpc() {
  const handle = <A extends unknown[], R>(channel: string, fn: (...args: A) => R | Promise<R>) =>
    ipcMain.handle(channel, (_e, ...args) => fn(...(args as A)))

  handle('state:get', () => manager.snapshot())
  handle('site:create', (input: CreateSiteInput) => manager.createSite(input))
  handle('site:import', (input: ImportSiteInput) => manager.importSite(input))
  handle('site:start', (id: string) => manager.startSite(id))
  handle('site:stop', (id: string) => manager.stopSite(id))
  handle('site:php-limits', (id: string, limits: PhpLimits) => manager.updatePhpLimits(id, limits))
  handle('task:dismiss', (id: string) => manager.dismissTask(id))

  handle('site:delete', async (id: string) => {
    const site = manager.get(id)
    const { response } = await dialog.showMessageBox(win!, {
      type: 'warning',
      buttons: ['Delete site', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: `Delete ${site.name}?`,
      detail: `The site folder is moved to the Trash:\n${site.path}\n\nThe database "${site.db.name}" is dropped. That part can't be undone.`,
    })
    if (response !== 0) return false
    await manager.deleteSite(id, (p) => shell.trashItem(p))
    return true
  })

  handle('open:site', async (id: string) => {
    if (manager.status(id) !== 'running') await manager.startSite(id)
    await shell.openExternal(manager.siteUrl(manager.get(id)))
  })
  handle('open:admin', async (id: string) => shell.openExternal(await manager.loginUrl(id)))
  handle('open:folder', async (id: string) => {
    const err = await shell.openPath(manager.get(id).path)
    if (err) throw new Error(err)
  })
  handle('open:editor', (id: string) => openInEditor(manager.get(id).path))
  handle('open:shell', (id: string) => openSiteShell(manager.get(id), manager.mysql.clientCnf))
  handle('open:adminer', async (id: string) => shell.openExternal(await manager.adminerUrl(id)))
  handle('open:mailpit', async () => {
    await manager.boot()
    await shell.openExternal(manager.mailpit.uiUrl)
  })

  handle('dialog:pick', async (kind: 'zip' | 'sql') => {
    const filters =
      kind === 'zip'
        ? [{ name: 'Site files (.zip)', extensions: ['zip'] }]
        : [{ name: 'Database dump (.sql, .sql.gz)', extensions: ['sql', 'gz'] }]
    const res = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters })
    return res.canceled ? null : res.filePaths[0]
  })

  handle('wp:versions', async () => {
    try {
      const res = await fetch('https://api.wordpress.org/core/stable-check/1.0/')
      const data = (await res.json()) as Record<string, string>
      const versions = Object.keys(data)
        .filter((v) => /^\d+\.\d+(\.\d+)?$/.test(v) && Number(v.split('.')[0]) >= 6)
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      // Newest patch release of each minor version.
      const seen = new Set<string>()
      return versions.filter((v) => {
        const minor = v.split('.').slice(0, 2).join('.')
        if (seen.has(minor)) return false
        seen.add(minor)
        return true
      })
    } catch {
      return []
    }
  })
}

app.whenReady().then(() => {
  manager = new SiteManager()
  manager.onChange(() => win?.webContents.send('state:changed', manager.snapshot()))
  registerIpc()
  createWindow()
  // Start the shared servers right away so the first site starts quickly; errors show in the UI.
  manager.boot().catch((err) => console.error('[wp-dock] service start failed:', err.message))
})

app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore()
    win.focus()
  }
})

app.on('activate', () => {
  if (!win) createWindow()
})

// Closing the window quits: every server WP Dock started is stopped cleanly first.
app.on('window-all-closed', () => app.quit())

let quitting = false
app.on('before-quit', (e) => {
  if (quitting || !manager) return
  e.preventDefault()
  quitting = true
  manager
    .shutdown()
    .catch((err) => console.error('[wp-dock] shutdown error:', err))
    .finally(() => app.exit(0))
})

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => app.quit())
}
