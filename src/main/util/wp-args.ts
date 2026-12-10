/* WP-CLI command lines from AI tools and blueprints. */

/** Split a command line the way a shell would for plain words and quotes (no variables, no globbing). */
export function splitArgs(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let quote: string | null = null
  let has = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quote) {
      if (c === quote) quote = null
      else if (c === '\\' && quote === '"' && i + 1 < line.length) cur += line[++i]
      else cur += c
    } else if (c === '"' || c === "'") {
      quote = c
      has = true
    } else if (c === '\\' && i + 1 < line.length) {
      cur += line[++i]
      has = true
    } else if (/\s/.test(c)) {
      if (has || cur) out.push(cur)
      cur = ''
      has = false
    } else {
      cur += c
    }
  }
  if (quote) throw new Error('Unclosed quote in the WP-CLI command')
  if (has || cur) out.push(cur)
  return out
}

export function wpArgs(raw: unknown): string[] {
  let args = Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' ? splitArgs(raw) : []
  if (args[0] === 'wp') args = args.slice(1)
  if (!args.length) throw new Error('Give the WP-CLI command without "wp", e.g. ["plugin", "list", "--format=json"]')
  const bad = args.find((a) => /^--(path|ssh|http)(=|$)/.test(a))
  if (bad) throw new Error(`${bad.split('=')[0]} can't be used here: commands always run on the site you name`)
  return args
}
