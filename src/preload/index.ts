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
  createSite: (input) => invoke('site:create', input),
  importSite: (input) => invoke('site:import', input),
  startSite: (id) => invoke('site:start', id),
  stopSite: (id) => invoke('site:stop', id),
  deleteSite: (id) => invoke('site:delete', id),
  openSite: (id) => invoke('open:site', id),
  openAdmin: (id) => invoke('open:admin', id),
  openFolder: (id) => invoke('open:folder', id),
  openEditor: (id) => invoke('open:editor', id),
  openShell: (id) => invoke('open:shell', id),
  openAdminer: (id) => invoke('open:adminer', id),
  openMailpit: () => invoke('open:mailpit'),
  updatePhpLimits: (id, limits) => invoke('site:php-limits', id, limits),
  pickFile: (kind) => invoke('dialog:pick', kind),
  wpVersions: () => invoke('wp:versions'),
  dismissTask: (id) => invoke('task:dismiss', id),
}

contextBridge.exposeInMainWorld('wpdock', api)
