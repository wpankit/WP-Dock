import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Settings, Site } from '../shared/types'
import { dataPath, defaultSitesRoot } from './paths'

export const DEFAULT_PORTS: Settings['ports'] = {
  http: 8880,
  https: 8443,
  caddyAdmin: 2099,
  mysql: 13306,
  mailpitSmtp: 11025,
  mailpitUi: 18025,
  fpmBase: 19100,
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
    ports: { ...DEFAULT_PORTS, ...(saved.ports ?? {}) },
  }
  if (!existsSync(file)) writeJson(file, settings)
  return settings
}

export function loadSites(): Site[] {
  return readJson<Site[]>(dataPath('sites.json'), [])
}

export function saveSites(sites: Site[]): void {
  writeJson(dataPath('sites.json'), sites)
}
