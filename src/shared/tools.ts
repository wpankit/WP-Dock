/**
 * Every tool in the Tools area, listed once. The Tools home, its search, the ⌘K palette, a site's
 * Tools tab and the sidebar all read this list. IDs match docs/TOOLS-PLAN.md.
 *
 * A tool marked `soon` is planned and shown, but can't be opened yet.
 */

export type ToolCategory = 'site' | 'images' | 'data' | 'code' | 'text' | 'security'

export interface ToolDef {
  /** Stable id, used in recent/pinned lists. */
  id: string
  /** The plan's feature id (T1, E1, …). */
  planId: string
  name: string
  description: string
  /** 'site' tools work on one of the user's sites; 'any' tools need no site. */
  scope: 'site' | 'any'
  categories: ToolCategory[]
  /** Extra words search should find it by: what people call the job. */
  keywords: string
  /** An SVG path in a 24×24 box, stroked. */
  icon: string
  status: 'ready' | 'soon'
}

export const TOOL_CATEGORIES: { id: ToolCategory | 'all'; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'site', label: 'Your sites' },
  { id: 'images', label: 'Images' },
  { id: 'data', label: 'Data & JSON' },
  { id: 'code', label: 'Code' },
  { id: 'text', label: 'Text' },
  { id: 'security', label: 'Security' },
]

const I = {
  search: 'M10 4a6 6 0 1 0 0 12a6 6 0 0 0 0-12zM20 20l-5.5-5.5',
  braces:
    'M8 4c-2 0-3 1-3 3v2c0 1-1 2-2 2c1 0 2 1 2 2v2c0 2 1 3 3 3M16 4c2 0 3 1 3 3v2c0 1 1 2 2 2c-1 0-2 1-2 2v2c0 2-1 3-3 3',
  lines: 'M4 7h16M4 12h10M4 17h7',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 8.5h.01',
  key: 'M3 12a4 4 0 1 0 8 0a4 4 0 1 0-8 0M11 12h10M18 12v3M21 12v2',
  clock: 'M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18zM12 7v5l3 3',
  hook: 'M9 4v9a4 4 0 0 0 8 0v-2M15 13l2-2 2 2',
  db: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  globe: 'M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9c-4.5-1-8-4-8-9V6zM9 12l2 2 4-4',
  layers: 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5',
  check: 'M4 12l5 5L20 6',
  regex: 'M5 18h.01M15 4v9M11 6.5l8 4M19 6.5l-8 4',
  code: 'M8 6l-6 6 6 6M16 6l6 6-6 6',
  hash: 'M5 9h14M5 15h14M10 4L8 20M16 4l-2 16',
  id: 'M4 6h16v12H4zM8 10h4M8 14h8',
  lock: 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3',
  cal: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4',
  drop: 'M12 3c3 4 6 7 6 11a6 6 0 0 1-12 0c0-4 3-7 6-11z',
  square: 'M5 5h14v14H5zM9 9h6v6H9z',
  arrow: 'M4 12h12M12 6l6 6-6 6M20 5v14',
  diff: 'M8 4v16M16 4v16M4 8h4M16 16h4',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
}

export const TOOLS: ToolDef[] = [
  // ---- site tools ----
  {
    id: 'search-replace',
    planId: 'T1',
    name: 'Search & replace',
    description: 'Swap a domain or any text across the database. Safe for serialized data, with a preview first.',
    scope: 'site',
    categories: ['site', 'data', 'text'],
    keywords: 'domain url migrate replace serialized find',
    icon: I.search,
    status: 'ready',
  },
  {
    id: 'serialized',
    planId: 'T2',
    name: 'Serialized data',
    description: 'Read and edit PHP serialized options and meta as plain JSON.',
    scope: 'site',
    categories: ['site', 'data'],
    keywords: 'serialize unserialize php meta option',
    icon: I.lines,
    status: 'ready',
  },
  {
    id: 'wp-config',
    planId: 'T3',
    name: 'wp-config & salts',
    description: 'Change constants and make fresh salts without opening the file.',
    scope: 'site',
    categories: ['site', 'security', 'code'],
    keywords: 'salts keys debug constants wp-config',
    icon: I.key,
    status: 'ready',
  },
  {
    id: 'cron',
    planId: 'T4',
    name: 'Cron events',
    description: 'See every scheduled event, then run or delete it.',
    scope: 'site',
    categories: ['site'],
    keywords: 'cron schedule wp-cron events',
    icon: I.clock,
    status: 'ready',
  },
  {
    id: 'optimize-images',
    planId: 'T5',
    name: 'Optimize images',
    description: 'Convert uploads to WebP or AVIF, resize them, and rebuild thumbnails.',
    scope: 'site',
    categories: ['site', 'images'],
    keywords: 'webp avif compress resize thumbnails media uploads shrink',
    icon: I.image,
    status: 'soon',
  },
  {
    id: 'hooks-rest',
    planId: 'T6',
    name: 'Hooks & REST routes',
    description: 'Every action, filter and REST endpoint the site registers.',
    scope: 'site',
    categories: ['site', 'code'],
    keywords: 'actions filters api endpoints rest hooks',
    icon: I.hook,
    status: 'soon',
  },
  {
    id: 'autoload',
    planId: 'T7',
    name: 'Autoload & transients',
    description: 'Find options loaded on every page, and clear stale transients.',
    scope: 'site',
    categories: ['site', 'data'],
    keywords: 'autoload options transients slow performance',
    icon: I.db,
    status: 'soon',
  },
  {
    id: 'make-pot',
    planId: 'T8',
    name: 'Translation template',
    description: 'Build a .pot file for a plugin or theme.',
    scope: 'site',
    categories: ['site', 'code', 'text'],
    keywords: 'pot i18n translate languages make-pot',
    icon: I.globe,
    status: 'soon',
  },
  {
    id: 'json-schemas',
    planId: 'T9',
    name: 'theme.json & block.json',
    description: 'Check them against the schema and see what each setting does.',
    scope: 'site',
    categories: ['site', 'data', 'code'],
    keywords: 'theme.json block.json schema validate blocks fse',
    icon: I.check,
    status: 'soon',
  },
  {
    id: 'plugin-check',
    planId: 'T10',
    name: 'Plugin Check',
    description: 'Run the WordPress.org Plugin Check on a plugin or theme.',
    scope: 'site',
    categories: ['site', 'code', 'security'],
    keywords: 'phpcs wpcs standards lint review plugin check',
    icon: I.shield,
    status: 'soon',
  },
  {
    id: 'php-compat',
    planId: 'T11',
    name: 'PHP compatibility',
    description: 'Try a copy of the site on another PHP version and list what breaks.',
    scope: 'site',
    categories: ['site', 'code'],
    keywords: 'php 8.4 8.5 upgrade compatibility deprecated',
    icon: I.layers,
    status: 'soon',
  },

  // ---- everyday tools ----
  {
    id: 'json',
    planId: 'E1',
    name: 'JSON',
    description: 'Format, validate, minify and convert to and from CSV.',
    scope: 'any',
    categories: ['data'],
    keywords: 'json format pretty validate minify csv beautify lint',
    icon: I.braces,
    status: 'ready',
  },
  {
    id: 'base64',
    planId: 'E2',
    name: 'Base64',
    description: 'Encode and decode text and files.',
    scope: 'any',
    categories: ['data'],
    keywords: 'base64 encode decode',
    icon: I.code,
    status: 'soon',
  },
  {
    id: 'url-encode',
    planId: 'E3',
    name: 'URL encode',
    description: 'Encode, decode and split query strings.',
    scope: 'any',
    categories: ['data', 'text'],
    keywords: 'url encode decode query string',
    icon: I.link,
    status: 'soon',
  },
  {
    id: 'hash',
    planId: 'E4',
    name: 'Hash',
    description: 'MD5, SHA-1 and SHA-256 of text or a file.',
    scope: 'any',
    categories: ['security', 'data'],
    keywords: 'hash md5 sha checksum',
    icon: I.hash,
    status: 'soon',
  },
  {
    id: 'uuid',
    planId: 'E5',
    name: 'UUID',
    description: 'Make v4 and v7 UUIDs.',
    scope: 'any',
    categories: ['data'],
    keywords: 'uuid guid id',
    icon: I.id,
    status: 'soon',
  },
  {
    id: 'jwt',
    planId: 'E6',
    name: 'JWT decoder',
    description: "Read a token's header and claims.",
    scope: 'any',
    categories: ['security', 'data'],
    keywords: 'jwt token auth bearer',
    icon: I.lock,
    status: 'soon',
  },
  {
    id: 'unix-time',
    planId: 'E7',
    name: 'Unix time',
    description: 'Timestamps to dates and back.',
    scope: 'any',
    categories: ['data'],
    keywords: 'timestamp epoch date time',
    icon: I.cal,
    status: 'soon',
  },
  {
    id: 'regex',
    planId: 'E8',
    name: 'Regex tester',
    description: "PHP's own engine, so matches are WordPress's.",
    scope: 'any',
    categories: ['code', 'text'],
    keywords: 'regex preg pcre pattern',
    icon: I.regex,
    status: 'soon',
  },
  {
    id: 'colour',
    planId: 'E9',
    name: 'Colour converter',
    description: 'Hex, RGB, HSL and OKLCH, with contrast.',
    scope: 'any',
    categories: ['code'],
    keywords: 'color colour hex rgb hsl oklch contrast',
    icon: I.drop,
    status: 'soon',
  },
  {
    id: 'compare-text',
    planId: 'E10',
    name: 'Compare text',
    description: 'Every change between two versions.',
    scope: 'any',
    categories: ['text', 'code'],
    keywords: 'diff compare text',
    icon: I.diff,
    status: 'soon',
  },
  {
    id: 'redirects',
    planId: 'E11',
    name: 'Redirect rules',
    description: 'For .htaccess, nginx and Caddy.',
    scope: 'any',
    categories: ['code'],
    keywords: 'redirect 301 302 htaccess nginx caddy',
    icon: I.arrow,
    status: 'soon',
  },
  {
    id: 'convert-images',
    planId: 'E12',
    name: 'Convert images',
    description: 'To WebP, AVIF, PNG or JPEG, resized.',
    scope: 'any',
    categories: ['images'],
    keywords: 'webp avif png jpeg convert resize shrink compress',
    icon: I.image,
    status: 'soon',
  },
  {
    id: 'site-icon',
    planId: 'E13',
    name: 'Site icon',
    description: 'Favicons and manifest from one image.',
    scope: 'any',
    categories: ['images'],
    keywords: 'favicon icon manifest apple-touch',
    icon: I.square,
    status: 'soon',
  },
]

export const toolById = (id: string) => TOOLS.find((t) => t.id === id)

/** Does `t` match a category chip and a search? Search looks at the name, description and keywords. */
export function toolMatches(t: ToolDef, category: ToolCategory | 'all', query: string): boolean {
  if (category !== 'all' && !t.categories.includes(category)) return false
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return true
  const hay = `${t.name} ${t.description} ${t.keywords}`.toLowerCase()
  return words.every((w) => hay.includes(w))
}
