import { app } from 'electron'

const SOURCE = 'https://api.wordpress.org/core/stable-check/1.0/'
const FRESH_MS = 60 * 60 * 1000

let cache: { at: number; versions: string[] } | null = null
let pending: Promise<string[]> | null = null

/**
 * WordPress releases from 6.0 on, newest first: the newest patch release of each minor version.
 * Fetched from api.wordpress.org at most once an hour; an empty list when offline.
 */
export function wordpressVersions(): Promise<string[]> {
  if (cache && Date.now() - cache.at < FRESH_MS) return Promise.resolve(cache.versions)
  pending ??= fetchVersions().finally(() => {
    pending = null
  })
  return pending
}

async function fetchVersions(): Promise<string[]> {
  try {
    const res = await fetch(SOURCE, {
      headers: { 'User-Agent': `WP Dock/${app.getVersion()}` },
      signal: AbortSignal.timeout(15000),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = (await res.json()) as Record<string, string>
    const all = Object.keys(data)
      .filter((v) => /^\d+\.\d+(\.\d+)?$/.test(v) && Number(v.split('.')[0]) >= 6)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
    const seen = new Set<string>()
    const versions = all.filter((v) => {
      const minor = v.split('.').slice(0, 2).join('.')
      if (seen.has(minor)) return false
      seen.add(minor)
      return true
    })
    if (versions.length) cache = { at: Date.now(), versions }
    return versions
  } catch {
    // Offline: an older list is better than none.
    return cache?.versions ?? []
  }
}
