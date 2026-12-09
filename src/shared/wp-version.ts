// Comparing WordPress version strings ("6.8.3", "7.2", "7.3-beta1"); shared by the main process and the UI.

/** The numeric part of a version: "7.3-beta1" → [7, 3]. */
const numbers = (v: string): number[] => (v.match(/^\d+(\.\d+)*/)?.[0] ?? '').split('.').filter(Boolean).map(Number)

/** Negative when a is older than b, positive when newer, 0 when the same release. */
export function compareWpVersions(a: string, b: string): number {
  const x = numbers(a)
  const y = numbers(b)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0)
    if (d) return d
  }
  // Same numbers: a pre-release ("7.3-beta1") comes before the release ("7.3").
  const pre = (v: string) => /-/.test(v)
  return pre(a) === pre(b) ? 0 : pre(a) ? -1 : 1
}

/** The release a site on `current` can update to, or null when it's up to date (or unknown). */
export function wpUpdateFor(current: string, latest: string | undefined): string | null {
  if (!current || !latest || !numbers(current).length) return null
  return compareWpVersions(latest, current) > 0 ? latest : null
}
