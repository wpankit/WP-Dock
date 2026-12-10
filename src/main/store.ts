import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Blueprint, Folder, Settings, Site } from '../shared/types'
import { STANDARD_WEB_PORTS } from '../shared/ports'
import { dataPath, defaultSitesRoot } from './paths'

export const DEFAULT_PORTS: Settings['ports'] = {
  ...STANDARD_WEB_PORTS,
  caddyAdmin: 2099,
  mailpitSmtp: 11025,
  mailpitUi: 18025,
  // Per-site PHP-FPM, MySQL and nginx/Apache ports count up from here (Local uses 10000+).
  siteBase: 19100,
}

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch {
    return fallback
  }
}

// Write to a temp file then rename, so a crash mid-write never corrupts the store.
function writeJson(file: string, data: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n')
  renameSync(tmp, file)
}

export function loadSettings(): Settings {
  const file = dataPath('settings.json')
  const saved = readJson<Partial<Settings>>(file, {})
  const settings: Settings = {
    sitesRoot: saved.sitesRoot || defaultSitesRoot(),
    ports: Object.fromEntries(
      Object.entries(DEFAULT_PORTS).map(([k, v]) => [
        k,
        Number((saved.ports as unknown as Record<string, number> | undefined)?.[k]) || v,
      ]),
    ) as Settings['ports'],
    aiAccess: saved.aiAccess !== false,
    menuBar: saved.menuBar !== false,
    keepRunningInMenuBar: saved.keepRunningInMenuBar === true,
    updateCheck: saved.updateCheck !== false,
  }
  if (!existsSync(file)) writeJson(file, settings)
  return settings
}

export function saveSettings(settings: Settings): void {
  writeJson(dataPath('settings.json'), settings)
}

export function loadSites(): Site[] {
  return readJson<Site[]>(dataPath('sites.json'), [])
}

export function saveSites(sites: Site[]): void {
  writeJson(dataPath('sites.json'), sites)
}

export function loadFolders(): Folder[] {
  const saved = readJson<Folder[]>(dataPath('folders.json'), [])
  return Array.isArray(saved)
    ? saved
        .filter((f) => f && typeof f.id === 'string' && typeof f.name === 'string')
        .map((f) => ({ id: f.id, name: f.name, collapsed: !!f.collapsed }))
    : []
}

export function saveFolders(folders: Folder[]): void {
  writeJson(dataPath('folders.json'), folders)
}

/** The user's own blueprints (the starters live in code). */
export function loadBlueprints(): Blueprint[] {
  const saved = readJson<Blueprint[]>(dataPath('blueprints.json'), [])
  return Array.isArray(saved)
    ? saved.filter((b) => b && typeof b.id === 'string' && typeof b.name === 'string' && b.settings)
    : []
}

export function saveBlueprints(blueprints: Blueprint[]): void {
  writeJson(dataPath('blueprints.json'), blueprints)
}
