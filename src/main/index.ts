import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  shell,
  type MenuItemConstructorOptions,
  type MessageBoxOptions,
} from 'electron'
import { execFile } from 'node:child_process'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {
  Blueprint,
  BlueprintDraft,
  CreateSiteInput,
  ExtensionRef,
  ImportSiteInput,
  LiveConnection,
  LogKind,
  MenuItemSpec,
  PhpLimits,
  PullNewSiteInput,
  PullOptions,
  SearchReplaceInput,
  SerializedQuery,
  SerializedRef,
  SiteChanges,
  WpressInfo,
} from '../shared/types'
import { searchReplace } from './tools/search-replace'
import { convertSerialized, findSerialized, readSerialized, writeSerialized } from './tools/serialized'
import { deleteWpConfig, readWpConfig, setWpConfig, shuffleSalts, undoWpConfig } from './tools/wp-config'
import { deleteCron, listCron, runCron } from './tools/cron'
import {
  blueprintFile,
  blueprintFromSite,
  createSite,
  deleteBlueprint,
  findBlueprint,
  addBlueprint,
  readBlueprintFile,
  saveBlueprint,
} from './blueprints'
import { AutoBackups } from './auto-backups'
import { addToClaudeDesktop, connectClaudeCode, ControlServer, mcpInfo } from './control'
import { checkUpdatesLater, listExtensions, setExtensionActive, updateExtensions } from './extensions'
import { isCaTrusted, trustCa } from './https'
import { dataDir, standardDataDir } from './paths'
import { isMac, isWin } from './platform'
import { runSmokeTest } from './smoke-test'
import { listLocalSites, migrateFromLocal, migrateManyFromLocal } from './local-migration'
import {
  cloneSite,
  createBackup,
  createCheckpoint,
  deleteBackup,
  exportSite,
  listBackups,
  restoreBackup,
  updateWordPress,
} from './site-ops'
import { openSiteShell } from './site-shell'
import { SiteManager, slugify } from './sites'
import { saveSettings } from './store'
import { MenuBar } from './tray'
import { run } from './util/proc'
import { wordpressVersions } from './wp-versions'
import { isWpress, readWpress, wpressProblem } from './wpress'
import { checkConnection, probeLive, pullNewSite, pullSite } from './live'
import { nearestMysql, nearestPhp } from './catalog'
import { playgroundUrl, toPlaygroundJson } from './playground'

const REPO_URL = 'https://github.com/wpankit/WP-Dock'

// Development only: run a second, separate copy (its own sites, settings and ports) next to an installed one.
if (!app.isPackaged && process.env.WPDOCK_DATA_DIR) app.setPath('userData', path.resolve(process.env.WPDOCK_DATA_DIR))
else if (isWin) app.setPath('userData', standardDataDir())
/** A development run that only does the end-to-end check in smoke-test.ts, with no window. */
const smokeTest = !app.isPackaged && process.env.WPDOCK_SMOKE_TEST === '1'
/** What the system calls the place deleted files go. */
const TRASH = isWin ? 'Recycle Bin' : 'Trash'
if (!app.requestSingleInstanceLock()) app.exit(0)
// Keep Chromium's caches out of the way of WP Dock's own data (sites.json, mysql/, logs/…).
app.setPath('sessionData', path.join(app.getPath('userData'), 'Chromium'))

let win: BrowserWindow | null = null
let manager: SiteManager
let control: ControlServer
let autoBackups: AutoBackups
let menuBar: MenuBar

/** Bring the window back (making it again if it was closed), optionally showing one site. */
function showWindow(siteId?: string) {
  const send = () => siteId && win?.webContents.send('app:select-site', siteId)
  if (!win) {
    createWindow()
    // Give the page a moment to subscribe before asking it to select the site.
    win!.webContents.once('did-finish-load', () => setTimeout(send, 400))
  } else {
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    send()
  }
  app.focus({ steal: true })
}

function createWindow() {
  win = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 900,
    minHeight: 560,
    title: 'WP Dock',
    // macOS draws the window buttons over the sidebar; Windows keeps its normal title bar, menu hidden until Alt.
    ...(isMac ? { titleBarStyle: 'hiddenInset' as const } : { autoHideMenuBar: true }),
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

/** WP Dock → Check for Updates…: ask GitHub now, and say what it found. */
async function checkForUpdatesFromMenu() {
  const show = (opts: MessageBoxOptions) => (win ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts))
  await manager.appUpdates.check()
  const { current, available, error } = manager.appUpdates.state
  if (error) {
    await show({ type: 'warning', message: 'WP Dock couldn’t check for updates', detail: error })
    return
  }
  if (!available) {
    await show({ type: 'info', message: 'WP Dock is up to date', detail: `${current} is the newest version.` })
    return
  }
  const { response } = await show({
    type: 'info',
    buttons: ['Download…', 'Later'],
    defaultId: 0,
    cancelId: 1,
    message: `WP Dock ${available.version} is available`,
    detail: isWin
      ? `You have ${current}. Download the new installer from GitHub, quit WP Dock, and run it. Your sites and settings are kept.`
      : `You have ${current}. Download the new version from GitHub, quit WP Dock, and drag the new app over ` +
        'this one in Applications. Your sites and settings are kept.',
  })
  if (response === 0) void shell.openExternal(available.url)
}

function buildMenu() {
  app.setAboutPanelOptions({
    applicationName: 'WP Dock',
    applicationVersion: app.getVersion(),
    copyright: 'Copyright © 2026 WP Dock contributors',
    credits:
      'Local WordPress sites with PHP, MySQL, Caddy, nginx and Apache.\nFree software under the GNU GPL, version 2 or later.\nBundled open-source software: Help → Third-Party Licenses.',
  })
  const notices = app.isPackaged
    ? path.join(process.resourcesPath, 'THIRD_PARTY_NOTICES.md')
    : path.join(app.getAppPath(), 'resources', 'THIRD_PARTY_NOTICES.md')
  const devOnly: MenuItemConstructorOptions[] = app.isPackaged
    ? []
    : [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }]
  // Windows has no app menu: its items go in File, and Help gets an About box.
  const appMenu: MenuItemConstructorOptions[] = isMac
    ? []
    : [
        {
          label: 'File',
          submenu: [
            { label: 'Check for Updates…', click: () => void checkForUpdatesFromMenu() },
            { type: 'separator' },
            { role: 'quit' },
          ],
        },
      ]
  const template: MenuItemConstructorOptions[] = [
    ...appMenu,
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { label: 'Check for Updates…', click: () => void checkForUpdatesFromMenu() },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    ...(isMac ? [{ role: 'fileMenu' as const }] : []),
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        ...devOnly,
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        ...(isMac ? [] : [{ role: 'about' as const }, { type: 'separator' as const }]),
        { label: 'WP Dock on GitHub', click: () => void shell.openExternal(REPO_URL) },
        { label: 'Report an Issue…', click: () => void shell.openExternal(`${REPO_URL}/issues/new/choose`) },
        { type: 'separator' },
        { label: 'Third-Party Licenses', click: () => void shell.openPath(notices) },
        {
          label: isWin ? 'Show WP Dock Data in File Explorer' : 'Show WP Dock Data in Finder',
          click: () => void shell.openPath(dataDir()),
        },
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(isMac ? template : template.filter((m) => m.label !== app.name)))
}

const EDITORS = [
  'com.microsoft.VSCode',
  'com.todesktop.230313mzl4w4u92' /* Cursor */,
  'com.visualstudio.code.oss',
  'dev.zed.Zed',
  'com.sublimetext.4',
]

/** Editors' command-line launchers on Windows (each installer puts its own on PATH). */
const WIN_EDITORS = ['code', 'cursor', 'codium', 'zed', 'subl']

/**
 * Run an editor's command-line launcher (a .cmd file, which only runs through cmd.exe) on a folder.
 * The folder goes in through an environment variable expanded inside quotes, so cmd.exe never reads any
 * of it as a command: a folder name can hold & or ^, but never a double quote. Kept apart from run(),
 * which never uses a shell.
 */
function openWithWindowsCli(cli: string, dir: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(
      'cmd.exe',
      ['/d', '/v:off', '/s', '/c', `""${cli}" "%WPDOCK_OPEN_DIR%""`],
      { env: { ...process.env, WPDOCK_OPEN_DIR: dir }, windowsVerbatimArguments: true, windowsHide: true },
      (err) => resolve(!err),
    )
  })
}

async function openInEditor(dir: string) {
  if (isWin) {
    for (const cmd of WIN_EDITORS) if (await openWithWindowsCli(cmd, dir)) return
    throw new Error('No supported editor found on PATH (VS Code, Cursor, VSCodium, Zed or Sublime Text).')
  }
  for (const id of EDITORS) {
    const res = await run('open', ['-b', id, dir])
    if (res.code === 0) return
  }
  throw new Error('No supported editor found (VS Code, Cursor, VSCodium, Zed or Sublime Text).')
}

function registerIpc() {
  const handle = <A extends unknown[], R>(channel: string, fn: (...args: A) => R | Promise<R>) =>
    ipcMain.handle(channel, (_e, ...args) => fn(...(args as A)))
  const confirm = async (message: string, detail: string, action: string) => {
    const { response } = await dialog.showMessageBox(win!, {
      type: 'warning',
      buttons: [action, 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message,
      detail,
    })
    return response === 0
  }

  handle('state:get', () => manager.snapshot())
  handle('site:create', (input: CreateSiteInput) => createSite(manager, input))
  handle('site:import', (input: ImportSiteInput) => manager.importSite(input))
  handle('live:inspect', async (live: LiveConnection) => (await probeLive(checkConnection(live))).info)
  handle('live:new-site', (input: PullNewSiteInput) => pullNewSite(manager, input))
  handle('live:pull', (id: string, live: LiveConnection, opts: PullOptions) => pullSite(manager, id, live, opts))
  handle('ai:changes', (siteId: string, sessionId: string) => manager.ai.changes(siteId, sessionId))
  handle('ai:undo', async (siteId: string, sessionId: string) => {
    await manager.ai.undo(siteId, sessionId)
  })
  handle('ai:dismiss', (siteId: string, sessionId: string) => manager.ai.dismiss(siteId, sessionId))
  handle('share:start', (id: string) => manager.shares.start(id))
  handle('share:stop', (id: string) => manager.shares.stop(id))
  handle('import:inspect-wpress', async (file: string): Promise<WpressInfo> => {
    if (!path.isAbsolute(file) || !isWpress(file)) throw new Error('Choose a .wpress file')
    const c = await readWpress(file)
    const php = c.pkg.PHP?.Version ?? ''
    const mysql = c.pkg.Database?.Version ?? ''
    return {
      homeUrl: c.pkg.HomeURL ?? c.pkg.SiteURL ?? '',
      wpVersion: c.pkg.WordPress?.Version ?? '',
      phpVersion: php,
      mysqlVersion: mysql,
      files: c.files,
      bytes: c.bytes,
      suggested: { php: nearestPhp(php || '8.2'), mysql: nearestMysql(mysql || '8.0') },
      problem: wpressProblem(c),
    }
  })
  handle('site:start', (id: string) => manager.startSite(id))
  handle('site:stop', (id: string) => manager.stopSite(id))
  handle('site:change', (id: string, changes: SiteChanges) => manager.changeSite(id, changes))
  handle('site:domain', (id: string, name: string) => manager.changeDomain(id, name))
  handle('settings:web-ports', (ports: { http: number; https: number }) =>
    manager.setWebPorts({ http: Number(ports?.http), https: Number(ports?.https) }),
  )
  handle('services:retry', () => manager.retryServices())
  handle('site:php-limits', (id: string, limits: PhpLimits) => manager.updatePhpLimits(id, limits))
  handle('task:dismiss', (id: string) => manager.dismissTask(id))

  handle('local:list', () => listLocalSites(manager))
  handle('local:migrate', (localId: string) => migrateFromLocal(manager, localId))
  handle('local:migrate-many', (localIds: string[]) =>
    migrateManyFromLocal(manager, Array.isArray(localIds) ? localIds.map(String) : []),
  )
  handle('site:clone', (id: string, name: string) => cloneSite(manager, id, name))

  handle('site:export', async (id: string, dest?: string) => {
    const site = manager.get(id)
    // A caller (a script, a test) may name the zip itself; then there is no dialog.
    if (dest) {
      if (!path.isAbsolute(dest) || !dest.endsWith('.zip')) throw new Error('Export path must be an absolute .zip path')
      await exportSite(manager, id, dest)
      return dest
    }
    const date = new Date().toISOString().slice(0, 10)
    const res = await dialog.showSaveDialog(win!, {
      title: `Export ${site.name}`,
      defaultPath: path.join(os.homedir(), 'Desktop', `${slugify(site.name)}-${date}.zip`),
      filters: [{ name: 'Zip archive', extensions: ['zip'] }],
    })
    if (res.canceled || !res.filePath) return null
    await exportSite(manager, id, res.filePath)
    shell.showItemInFolder(res.filePath)
    return res.filePath
  })

  handle('folder:create', (name: string) => manager.createFolder(name))
  handle('folder:rename', (id: string, name: string) => manager.renameFolder(id, name))
  handle('folder:collapse', (id: string, collapsed: boolean) => manager.setFolderCollapsed(id, collapsed))
  handle('folder:move', (id: string, index: number) => manager.moveFolder(id, index))
  handle('site:folder', (siteId: string, folderId: string | null) => manager.moveSiteToFolder(siteId, folderId))
  handle('folder:delete', async (id: string) => {
    const folder = manager.getFolder(id)
    const count = manager.sites.filter((s) => s.folder === id).length
    if (count) {
      const ok = await confirm(
        `Delete the folder “${folder.name}”?`,
        `Its ${count === 1 ? 'site stays' : `${count} sites stay`} in WP Dock, just no longer in a folder. Nothing on disk changes.`,
        'Delete folder',
      )
      if (!ok) return false
    }
    manager.deleteFolder(id)
    return true
  })
  handle(
    'menu:popup',
    (items: MenuItemSpec[]) =>
      new Promise<string | null>((resolve) => {
        const build = (specs: MenuItemSpec[]): MenuItemConstructorOptions[] =>
          specs.map((s) =>
            s.type === 'separator'
              ? { type: 'separator' }
              : {
                  label: String(s.label ?? ''),
                  enabled: s.enabled !== false,
                  ...(s.checked !== undefined ? { type: 'checkbox' as const, checked: !!s.checked } : {}),
                  ...(s.submenu ? { submenu: build(s.submenu) } : {}),
                  ...(s.id ? { click: () => resolve(s.id!) } : {}),
                },
          )
        // On macOS the close callback can arrive just before the click; the click wins if it comes.
        Menu.buildFromTemplate(build(items)).popup({
          window: win ?? undefined,
          callback: () => setTimeout(() => resolve(null), 150),
        })
      }),
  )

  handle('mcp:info', () => mcpInfo(control, manager.settings.aiAccess))
  handle('mcp:set-enabled', async (on: boolean) => {
    manager.settings.aiAccess = !!on
    saveSettings(manager.settings)
    if (on) await control.start()
    else await control.stop()
    manager.changed()
    return mcpInfo(control, manager.settings.aiAccess)
  })
  handle('mcp:add-claude-desktop', () => addToClaudeDesktop())
  handle('mcp:connect-claude-code', () => connectClaudeCode())

  handle('backup:list', (id: string) => listBackups(id))
  handle('backup:create', async (id: string, label?: string) => void (await createBackup(manager, id, label)))
  handle('backup:checkpoint', async (id: string, label?: string) => void (await createCheckpoint(manager, id, label)))
  handle('backup:auto', (id: string, plan: unknown) => autoBackups.set(id, plan))
  handle('backup:restore', async (id: string, backupId: string) => {
    const site = manager.get(id)
    const backup = (await listBackups(id)).find((b) => b.id === backupId)
    if (!backup) throw new Error('Backup not found')
    const dbOnly = backup.kind === 'database'
    const { response, checkboxChecked } = await dialog.showMessageBox(win!, {
      type: 'warning',
      buttons: [dbOnly ? 'Roll back' : 'Restore', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: dbOnly
        ? `Roll ${site.name}'s database back to ${new Date(backup.createdAt).toLocaleString()}?`
        : `Restore ${site.name} to ${new Date(backup.createdAt).toLocaleString()}?`,
      detail: dbOnly
        ? `The database is replaced by the checkpoint “${backup.label}”. Files aren't touched.`
        : "The site's current files and database are replaced by the backup.",
      checkboxLabel: dbOnly ? 'Save a checkpoint of the current database first' : 'Back up the current site first',
      checkboxChecked: true,
    })
    if (response !== 0) return false
    await restoreBackup(manager, id, backupId, { saveFirst: checkboxChecked })
    return true
  })
  handle('backup:delete', async (id: string, backupId: string) => {
    const ok = await confirm('Delete this backup?', `It is moved to the ${TRASH}.`, 'Delete')
    if (!ok) return false
    await deleteBackup(id, backupId, (p) => shell.trashItem(p))
    manager.changed()
    return true
  })

  handle('blueprint:save', (draft: BlueprintDraft) => saveBlueprint(manager, draft))
  handle(
    'blueprint:from-site',
    (siteId: string, opts: { name: string; description?: string; kind: Blueprint['kind'] }) =>
      blueprintFromSite(manager, siteId, opts),
  )
  handle('blueprint:delete', async (id: string) => {
    const bp = manager.blueprints.find((b) => b.id === id)
    if (!bp) throw new Error("Starter blueprints can't be deleted")
    const ok = await confirm(
      `Delete the blueprint “${bp.name}”?`,
      bp.kind === 'snapshot'
        ? `Its saved copy of the site’s files and database is moved to the ${TRASH}. Sites made from it are not affected.`
        : 'Sites made from it are not affected.',
      'Delete blueprint',
    )
    if (!ok) return false
    await deleteBlueprint(manager, id, (p) => shell.trashItem(p))
    return true
  })
  handle('blueprint:export', async (id: string, format?: 'wpdock' | 'playground') => {
    const pg = format === 'playground' || !!manager.blueprints.find((b) => b.id === id)?.playground
    const file = blueprintFile(manager, id, pg ? 'playground' : 'wpdock')
    const res = await dialog.showSaveDialog(win!, {
      title: `Save “${file.name}”${pg ? ' for WordPress Playground' : ''}`,
      defaultPath: path.join(
        os.homedir(),
        'Desktop',
        `${slugify(file.name)}.${pg ? 'blueprint' : 'wpdock-blueprint'}.json`,
      ),
      filters: [{ name: pg ? 'Playground blueprint' : 'WP Dock blueprint', extensions: ['json'] }],
    })
    if (res.canceled || !res.filePath) return null
    writeFileSync(res.filePath, file.text)
    if (file.left.length) {
      await dialog.showMessageBox(win!, {
        type: 'info',
        message: 'Saved for WordPress Playground',
        detail: `Playground and Studio set these up their own way, so the file leaves out ${file.left.join(', ').replace(/, ([^,]*)$/, ' and $1')}.`,
      })
    }
    shell.showItemInFolder(res.filePath)
    return res.filePath
  })
  handle('blueprint:try-playground', async (id: string) => {
    const bp = findBlueprint(manager, id)
    if (bp.kind === 'snapshot')
      throw new Error("Snapshot blueprints hold a whole site, so they can't open in Playground")
    await shell.openExternal(playgroundUrl(toPlaygroundJson(bp).json))
  })
  handle('blueprint:import', async () => {
    const res = await dialog.showOpenDialog(win!, {
      title: 'Import a blueprint',
      message: 'A WP Dock blueprint, or a blueprint.json from WordPress Playground or Studio',
      properties: ['openFile'],
      filters: [{ name: 'Blueprint', extensions: ['json'] }],
    })
    if (res.canceled || !res.filePaths[0]) return null
    const file = res.filePaths[0]
    if (statSync(file).size > 2_000_000) throw new Error('That file is too big to be a blueprint (over 2 MB)')
    const { bp, playground } = readBlueprintFile(manager, readFileSync(file, 'utf8'), file)
    if (playground) {
      const steps = playground.playground.summary
      const lines = [
        steps.length
          ? `New sites from it will:\n• ${steps.slice(0, 12).join('\n• ')}`
          : 'It has no steps WP Dock can run.',
        steps.length > 12 ? `…and ${steps.length - 12} more steps.` : '',
        playground.playground.skipped.length
          ? `Skipped, as WP Dock can't do them: ${playground.playground.skipped.join('; ')}.`
          : '',
        playground.needsTrust
          ? 'It runs code or commands, writes files or downloads plugins from outside WordPress.org. Here that ' +
            'happens on your Mac with your permissions, not in Playground’s browser sandbox, so only import ' +
            'blueprints from people you trust.'
          : '',
      ].filter(Boolean)
      const { response } = await dialog.showMessageBox(win!, {
        type: playground.needsTrust ? 'warning' : 'question',
        buttons: ['Import', 'Cancel'],
        defaultId: playground.needsTrust ? 1 : 0,
        cancelId: 1,
        message: `Import “${bp.name}” from WordPress Playground?`,
        detail: lines.join('\n\n'),
      })
      if (response !== 0) return null
    }
    return addBlueprint(manager, bp)
  })

  handle('log:read', (id: string, kind: LogKind) => manager.readLog(id, kind))
  handle('wp:debug', (id: string, on: boolean) => manager.setWpDebug(id, on))
  handle('wp:debug-get', (id: string) => manager.wpDebugEnabled(id))

  handle('https:trust', async () => {
    const ok = await confirm(
      'Trust WP Dock’s local certificate?',
      isWin
        ? 'This adds "WP Dock Local CA" to your trusted root certificates, so https:// sites open without warnings. ' +
            'Windows asks you to confirm. The certificate only exists on this PC; you can remove it any time in certmgr.msc.'
        : 'This adds "WP Dock Local CA" to your login keychain as a trusted root, so https:// sites open without warnings. ' +
            'macOS asks for your password to allow it. The certificate only exists on this Mac; you can remove it any time in Keychain Access.',
      'Trust certificate',
    )
    if (!ok) return false
    await manager.boot()
    await trustCa()
    manager.httpsTrusted = await isCaTrusted()
    manager.changed()
    return manager.httpsTrusted
  })

  handle('site:delete', async (id: string) => {
    const site = manager.get(id)
    const ok = await confirm(
      `Delete ${site.name}?`,
      `The site folder, its database and its backups are moved to the ${TRASH}:\n${site.path}`,
      'Delete site',
    )
    if (!ok) return false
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
  handle('open:path', (p: string) => shell.showItemInFolder(p))
  handle('open:editor', (id: string) => openInEditor(manager.get(id).path))
  handle('open:shell', (id: string) => {
    const info = manager.shellInfo(id)
    return openSiteShell(info.site, info.mysqlBinDir, info.clientCnf)
  })
  handle('open:adminer', async (id: string) => shell.openExternal(await manager.adminerUrl(id)))
  handle('open:mailpit', async () => {
    await manager.boot()
    await shell.openExternal(manager.mailpit.uiUrl)
  })

  handle('dialog:pick', async (kind: 'zip' | 'sql' | 'key') => {
    if (kind === 'key') {
      const res = await dialog.showOpenDialog(win!, {
        title: 'Choose your SSH private key',
        defaultPath: path.join(os.homedir(), '.ssh'),
        properties: ['openFile', 'showHiddenFiles'],
      })
      return res.canceled ? null : res.filePaths[0]
    }
    const filters =
      kind === 'zip'
        ? [{ name: 'Site backup (.zip, .wpress)', extensions: ['zip', 'wpress'] }]
        : [{ name: 'Database dump (.sql, .sql.gz)', extensions: ['sql', 'gz'] }]
    const res = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters })
    return res.canceled ? null : res.filePaths[0]
  })

  handle('wp:versions', () => wordpressVersions())
  handle('ext:list', (id: string, refresh?: boolean) => listExtensions(manager, id, !!refresh))
  handle('ext:update', (id: string, items: ExtensionRef[], backup: boolean) =>
    updateExtensions(manager, id, items, { backup: !!backup }),
  )
  handle('ext:active', (id: string, ref: ExtensionRef, on: boolean) => setExtensionActive(manager, id, ref, !!on))

  // Tools (src/main/tools)
  handle('tool:search-replace', (id: string, input: SearchReplaceInput) => searchReplace(manager, id, input))
  handle('tool:serialized-read', (id: string, ref: SerializedRef) => readSerialized(manager, id, ref))
  handle('tool:serialized-write', (id: string, ref: SerializedRef, json: string) =>
    writeSerialized(manager, id, ref, json),
  )
  handle('tool:serialized-find', (id: string, q: SerializedQuery) => findSerialized(manager, id, q))
  handle('tool:serialized-convert', (id: string, mode: 'decode' | 'encode', text: string) =>
    convertSerialized(manager, id, mode, text),
  )
  handle('tool:config-read', (id: string) => readWpConfig(manager, id))
  handle('tool:config-set', (id: string, name: string, value: string, raw: boolean) =>
    setWpConfig(manager, id, name, value, !!raw),
  )
  handle('tool:config-delete', async (id: string, name: string) => {
    const ok = await confirm(
      `Remove ${name} from wp-config.php?`,
      'A copy of the file is kept, so Undo puts it back.',
      'Remove',
    )
    return ok ? deleteWpConfig(manager, id, name) : readWpConfig(manager, id)
  })
  handle('tool:config-salts', async (id: string) => {
    const ok = await confirm(
      'Make new keys and salts?',
      'Everyone signed in to this site is signed out. One-click login keeps working.',
      'Make new salts',
    )
    return ok ? shuffleSalts(manager, id) : readWpConfig(manager, id)
  })
  handle('tool:config-undo', (id: string) => undoWpConfig(manager, id))
  handle('tool:cron-list', (id: string) => listCron(manager, id))
  handle('tool:cron-run', (id: string, hook: string) => runCron(manager, id, hook))
  handle('tool:cron-delete', async (id: string, hook: string) => {
    const ok = await confirm(
      `Delete every “${hook}” event?`,
      'A database checkpoint is saved first. A plugin may schedule it again the next time it loads.',
      'Delete',
    )
    return ok ? deleteCron(manager, id, hook) : listCron(manager, id)
  })
  handle('settings:menu-bar', (opts: { show: boolean; keepRunning: boolean }) => {
    manager.settings.menuBar = !!opts?.show
    manager.settings.keepRunningInMenuBar = !!opts?.keepRunning
    saveSettings(manager.settings)
    menuBar.apply(manager.settings.menuBar)
    manager.changed()
  })
  handle('settings:update-check', (on: boolean) => {
    manager.settings.updateCheck = !!on
    saveSettings(manager.settings)
    if (on) void manager.appUpdates.check()
    else manager.appUpdates.clear()
    manager.changed()
  })
  handle('app:check-updates', () => manager.appUpdates.check())
  handle('wp:update', async (id: string, version?: string) => {
    const site = manager.get(id)
    const target = version || (await wordpressVersions())[0]
    if (!target) throw new Error("Couldn't reach wordpress.org to find the latest WordPress. Check your connection.")
    const { response, checkboxChecked } = await dialog.showMessageBox(win!, {
      type: 'question',
      buttons: ['Update', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
      message: `Update ${site.name} to WordPress ${target}?`,
      detail:
        `WordPress ${site.wpVersion || '(unknown)'} → ${target}. The core files and database are updated; ` +
        'plugins, themes and your content are left as they are.',
      checkboxLabel: 'Back up the site first (recommended)',
      checkboxChecked: true,
    })
    if (response !== 0) return null
    return updateWordPress(manager, id, { version: target, backup: checkboxChecked })
  })
}

app.whenReady().then(() => {
  manager = new SiteManager()
  if (smokeTest) {
    void runSmokeTest(manager).then(async (code) => {
      await manager.shutdown().catch((err) => console.error('[smoke] shutdown error:', err))
      app.exit(code)
    })
    return
  }
  control = new ControlServer(manager)
  manager.onChange(() => win?.webContents.send('state:changed', manager.snapshot()))
  manager.onStarted((id) => checkUpdatesLater(manager, id))
  autoBackups = new AutoBackups(manager)
  autoBackups.start()
  manager.appUpdates.start()
  menuBar = new MenuBar(manager, { open: showWindow, quit: () => app.quit() })
  menuBar.apply(manager.settings.menuBar)
  if (manager.settings.aiAccess) {
    control.start().catch((err) => console.error('[wp-dock] AI tools connection not started:', err.message))
  }
  registerIpc()
  buildMenu()
  createWindow()
  // Start the router right away so the first site starts quickly; errors show in the UI.
  manager
    .boot()
    .then(async () => {
      manager.httpsTrusted = await isCaTrusted()
      manager.changed()
    })
    .catch((err) => console.error('[wp-dock] service start failed:', err.message))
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

// Closing the window quits (every server WP Dock started is stopped cleanly first), unless the user
// chose to keep WP Dock running in the menu bar.
app.on('window-all-closed', () => {
  if (manager?.settings.keepRunningInMenuBar && menuBar?.visible) return
  app.quit()
})

let quitting = false
app.on('before-quit', (e) => {
  if (quitting || !manager) return
  e.preventDefault()
  quitting = true
  autoBackups?.stop()
  manager.appUpdates.stop()
  void control?.stop()
  manager
    .shutdown()
    .catch((err) => console.error('[wp-dock] shutdown error:', err))
    .finally(() => app.exit(0))
})

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => app.quit())
}
