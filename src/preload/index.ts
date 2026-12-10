import { contextBridge, ipcRenderer } from 'electron'
import type { AppState, WpDockApi } from '../shared/types'

const invoke = (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args)

const api: WpDockApi = {
  getState: () => invoke('state:get'),
  onState: (cb) => {
    const listener = (_e: unknown, state: AppState) => cb(state)
    ipcRenderer.on('state:changed', listener)
    return () => ipcRenderer.removeListener('state:changed', listener)
  },
  onSelectSite: (cb) => {
    const listener = (_e: unknown, id: string) => cb(id)
    ipcRenderer.on('app:select-site', listener)
    return () => ipcRenderer.removeListener('app:select-site', listener)
  },
  createSite: (input) => invoke('site:create', input),
  importSite: (input) => invoke('site:import', input),
  inspectWpress: (file) => invoke('import:inspect-wpress', file),
  inspectLive: (live) => invoke('live:inspect', live),
  pullNewSite: (input) => invoke('live:new-site', input),
  pullSite: (id, live, opts) => invoke('live:pull', id, live, opts),
  aiChanges: (siteId, sessionId) => invoke('ai:changes', siteId, sessionId),
  undoAiSession: (siteId, sessionId) => invoke('ai:undo', siteId, sessionId),
  dismissAiSession: (siteId, sessionId) => invoke('ai:dismiss', siteId, sessionId),
  shareSite: (id) => invoke('share:start', id),
  stopSharing: (id) => invoke('share:stop', id),
  localSites: () => invoke('local:list'),
  migrateFromLocal: (localId) => invoke('local:migrate', localId),
  migrateManyFromLocal: (localIds) => invoke('local:migrate-many', localIds),
  cloneSite: (id, name) => invoke('site:clone', id, name),
  startSite: (id) => invoke('site:start', id),
  stopSite: (id) => invoke('site:stop', id),
  deleteSite: (id) => invoke('site:delete', id),
  changeSite: (id, changes) => invoke('site:change', id, changes),
  changeDomain: (id, name) => invoke('site:domain', id, name),
  setWebPorts: (ports) => invoke('settings:web-ports', ports),
  retryServices: () => invoke('services:retry'),
  updatePhpLimits: (id, limits) => invoke('site:php-limits', id, limits),
  exportSite: (id, dest) => invoke('site:export', id, dest),
  listBackups: (id) => invoke('backup:list', id),
  createBackup: (id, label) => invoke('backup:create', id, label),
  createCheckpoint: (id, label) => invoke('backup:checkpoint', id, label),
  setAutoBackup: (id, plan) => invoke('backup:auto', id, plan),
  restoreBackup: (id, backupId) => invoke('backup:restore', id, backupId),
  deleteBackup: (id, backupId) => invoke('backup:delete', id, backupId),
  readLog: (id, kind) => invoke('log:read', id, kind),
  setWpDebug: (id, on) => invoke('wp:debug', id, on),
  wpDebugEnabled: (id) => invoke('wp:debug-get', id),
  trustHttps: () => invoke('https:trust'),
  openSite: (id) => invoke('open:site', id),
  openAdmin: (id) => invoke('open:admin', id),
  openFolder: (id) => invoke('open:folder', id),
  openEditor: (id) => invoke('open:editor', id),
  openShell: (id) => invoke('open:shell', id),
  openAdminer: (id) => invoke('open:adminer', id),
  openMailpit: () => invoke('open:mailpit'),
  revealPath: (p) => invoke('open:path', p),
  pickFile: (kind) => invoke('dialog:pick', kind),
  wpVersions: () => invoke('wp:versions'),
  listExtensions: (id, refresh) => invoke('ext:list', id, refresh),
  updateExtensions: (id, items, backup) => invoke('ext:update', id, items, backup),
  setExtensionActive: (id, ref, on) => invoke('ext:active', id, ref, on),
  updateWordPress: (id, version) => invoke('wp:update', id, version),
  saveBlueprint: (draft) => invoke('blueprint:save', draft),
  blueprintFromSite: (siteId, opts) => invoke('blueprint:from-site', siteId, opts),
  deleteBlueprint: (id) => invoke('blueprint:delete', id),
  exportBlueprint: (id, format) => invoke('blueprint:export', id, format),
  tryInPlayground: (id) => invoke('blueprint:try-playground', id),
  importBlueprint: () => invoke('blueprint:import'),
  dismissTask: (id) => invoke('task:dismiss', id),
  createFolder: (name) => invoke('folder:create', name),
  renameFolder: (id, name) => invoke('folder:rename', id, name),
  deleteFolder: (id) => invoke('folder:delete', id),
  setFolderCollapsed: (id, collapsed) => invoke('folder:collapse', id, collapsed),
  moveFolder: (id, index) => invoke('folder:move', id, index),
  moveSiteToFolder: (siteId, folderId) => invoke('site:folder', siteId, folderId),
  showMenu: (items) => invoke('menu:popup', items),
  mcpInfo: () => invoke('mcp:info'),
  setAiAccess: (on) => invoke('mcp:set-enabled', on),
  setMenuBar: (opts) => invoke('settings:menu-bar', opts),
  setUpdateCheck: (on) => invoke('settings:update-check', on),
  checkForUpdates: () => invoke('app:check-updates'),
  addToClaudeDesktop: () => invoke('mcp:add-claude-desktop'),
  connectClaudeCode: () => invoke('mcp:connect-claude-code'),
}

contextBridge.exposeInMainWorld('wpdock', api)
