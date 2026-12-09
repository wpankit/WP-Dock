import type { WebPortsMode } from './types'

/** Standard ports give addresses without a port (http://site.localhost); they need Local's router to be quit. */
export const STANDARD_WEB_PORTS = { http: 80, https: 443 } as const
/** Alternate ports let WP Dock run next to Local, whose router keeps 80 and 443. */
export const ALTERNATE_WEB_PORTS = { http: 8880, https: 8443 } as const

/**
 * Ports from 1024 up that browsers refuse to open ("bad ports" in the Fetch standard), so a site on
 * them would never load.
 */
const BROWSER_BLOCKED = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
])

export function webPortsMode(ports: { http: number; https: number }): WebPortsMode {
  if (ports.http === STANDARD_WEB_PORTS.http && ports.https === STANDARD_WEB_PORTS.https) return 'standard'
  if (ports.http === ALTERNATE_WEB_PORTS.http && ports.https === ALTERNATE_WEB_PORTS.https) return 'alternate'
  return 'custom'
}

/** What's wrong with a pair of web ports on its own (the app also checks they're free), or null. */
export function webPortsProblem(ports: { http: number; https: number }): string | null {
  const standard = webPortsMode(ports) === 'standard'
  for (const [label, p] of [
    ['HTTP', ports.http],
    ['HTTPS', ports.https],
  ] as const) {
    if (!Number.isInteger(p) || p < 1 || p > 65535) return `Enter an ${label} port from 1024 to 65535.`
    if (p < 1024 && !standard) return `Port ${p} is below 1024. Use 1024 to 65535, or the standard pair (80 and 443).`
    if (BROWSER_BLOCKED.has(p)) return `Browsers refuse to open port ${p}. Pick another port.`
  }
  if (ports.http === ports.https) return 'The HTTP and HTTPS ports must be different.'
  return null
}
