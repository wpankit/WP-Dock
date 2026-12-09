import { mkdir, open, stat, utimes, type FileHandle } from 'node:fs/promises'
import path from 'node:path'
import { crc32 } from 'node:zlib'

/*
 * Reader for All-in-One WP Migration backups (.wpress). The format is a flat list of entries, each a
 * fixed 4377-byte header followed by the file's bytes:
 *
 *   0..255     file name
 *   255..269   size in bytes (decimal)
 *   269..281   modification time (Unix seconds, decimal)
 *   281..4369  folder, relative to wp-content ("." for wp-content itself)
 *   4369..4377 CRC-32 of the data, as 8 hex digits (newer plugin versions; older ones leave it blank)
 *
 * Text fields are NUL-padded. A header with an empty name ends the archive. The plugin's own files
 * (package.json, database.sql, …) sit in "." next to wp-content's own files. In database.sql every table
 * prefix is written as SERVMASK_PREFIX_, to be replaced with the importing site's prefix.
 */

const HEADER = 4377
const NAME: Field = [0, 255]
const SIZE: Field = [255, 269]
const MTIME: Field = [269, 281]
const DIR: Field = [281, 4369]
const CRC: Field = [4369, 4377]
type Field = readonly [start: number, end: number]

export const SERVMASK_PREFIX = 'SERVMASK_PREFIX_'

export const isWpress = (file: string) => /\.wpress$/i.test(file)

/** The plugin's own files, never copied into wp-content. */
const META = new Set(['package.json', 'database.sql', 'multisite.json', 'blogs.json', 'settings.json'])

/** Drop-ins that need something this Mac doesn't run (a cache server, a cache plugin's database layer). */
const DROPINS: Record<string, string> = {
  'object-cache.php': 'it needs the live site’s object cache server',
  'advanced-cache.php': 'it belongs to the live site’s page cache',
  'db.php': 'it replaces WordPress’s database layer; the plugin that made it recreates it if needed',
}

const CHUNK = 4 * 1024 * 1024

interface Entry {
  /** Folder inside wp-content, with forward slashes ("." for wp-content itself). */
  dir: string
  name: string
  size: number
  /** Unix seconds, or 0 if unknown. */
  mtime: number
  /** CRC-32 of the data, if the archive records one. */
  crc: number | null
  /** Where the data starts in the archive. */
  offset: number
}

/** What package.json in a .wpress says about the site it came from (only the fields WP Dock uses). */
export interface WpressPackage {
  SiteURL?: string
  HomeURL?: string
  Plugin?: { Version?: string }
  WordPress?: { Version?: string }
  PHP?: { Version?: string }
  Database?: { Version?: string; Prefix?: string }
  Encrypted?: boolean
  /** The active theme and plugins: the dump leaves them out or blank, for the importer to switch back on. */
  Template?: string
  Stylesheet?: string
  Plugins?: string[]
}

export interface WpressContents {
  pkg: WpressPackage
  /** Files that would be copied into wp-content. */
  files: number
  /** Their total size in bytes. */
  bytes: number
  hasDatabase: boolean
  multisite: boolean
}

function field(h: Buffer, [start, end]: Field): string {
  const nul = h.indexOf(0, start)
  return h.toString('utf8', start, nul === -1 || nul > end ? end : nul)
}

function parseHeader(h: Buffer, at: number): Entry | null {
  const name = field(h, NAME)
  if (!name) return null
  const size = field(h, SIZE)
  if (!/^\d+$/.test(size)) throw new Error(`This isn't a readable .wpress backup (bad entry at byte ${at})`)
  const mtime = field(h, MTIME)
  const crc = field(h, CRC)
  return {
    dir: field(h, DIR).replace(/\\/g, '/') || '.',
    name,
    size: Number(size),
    mtime: /^\d+$/.test(mtime) ? Number(mtime) : 0,
    crc: /^[0-9a-f]{8}$/i.test(crc) ? parseInt(crc, 16) : null,
    offset: at + HEADER,
  }
}

async function* entries(fh: FileHandle, size: number): AsyncGenerator<Entry> {
  const h = Buffer.alloc(HEADER)
  let at = 0
  while (at < size) {
    const { bytesRead } = await fh.read(h, 0, HEADER, at)
    if (bytesRead < HEADER) break
    const e = parseHeader(h, at)
    if (!e) return
    if (e.offset + e.size > size) break
    yield e
    at = e.offset + e.size
  }
  if (at < size || at === 0) throw new Error('The backup is incomplete (it ends early); download it again')
}

const atRoot = (e: Entry) => e.dir === '.' || e.dir === ''
const isMeta = (e: Entry) => atRoot(e) && (META.has(e.name) || e.name.endsWith('.list'))

/** Read a backup's package.json and count its files, without unpacking anything. */
export async function readWpress(file: string): Promise<WpressContents> {
  const fh = await open(file, 'r')
  try {
    const size = (await fh.stat()).size
    const out: WpressContents = { pkg: {}, files: 0, bytes: 0, hasDatabase: false, multisite: false }
    for await (const e of entries(fh, size)) {
      if (atRoot(e) && e.name === 'package.json') {
        const buf = Buffer.alloc(e.size)
        await fh.read(buf, 0, e.size, e.offset)
        try {
          out.pkg = JSON.parse(buf.toString('utf8')) as WpressPackage
        } catch {
          throw new Error("This backup's package.json can't be read")
        }
      } else if (atRoot(e) && e.name === 'database.sql') out.hasDatabase = true
      else if (atRoot(e) && e.name === 'multisite.json') out.multisite = true
      else if (!isMeta(e)) {
        out.files++
        out.bytes += e.size
      }
    }
    return out
  } finally {
    await fh.close()
  }
}

/** Why WP Dock can't import a backup, or null if it can. */
export function wpressProblem(c: WpressContents): string | null {
  if (c.pkg.Encrypted) return 'This backup is password-protected. Export it again without a password.'
  if (c.multisite) return "This is a multisite backup, and WP Dock doesn't support multisite yet."
  if (!c.hasDatabase) return 'This backup has no database. Export it again with the database included.'
  return null
}

/** Replaces SERVMASK_PREFIX_ in a stream of chunks, including where it's split across two chunks. */
export function prefixReplacer(prefix: string) {
  const needle = Buffer.from(SERVMASK_PREFIX)
  const repl = Buffer.from(prefix)
  let carry = Buffer.alloc(0)
  let count = 0
  return {
    push(chunk: Buffer): Buffer {
      const data = carry.length ? Buffer.concat([carry, chunk]) : chunk
      const parts: Buffer[] = []
      let from = 0
      for (let i = data.indexOf(needle); i !== -1; i = data.indexOf(needle, from)) {
        parts.push(data.subarray(from, i), repl)
        from = i + needle.length
        count++
      }
      // Hold back a tail that could be the start of a split needle.
      const keep = Math.max(from, data.length - (needle.length - 1))
      parts.push(data.subarray(from, keep))
      carry = Buffer.from(data.subarray(keep))
      return Buffer.concat(parts)
    },
    end(): Buffer {
      const rest = carry
      carry = Buffer.alloc(0)
      return rest
    },
    get count() {
      return count
    },
  }
}

async function writeAll(out: FileHandle, data: Buffer): Promise<void> {
  for (let off = 0; off < data.length;) off += (await out.write(data, off, data.length - off)).bytesWritten
}

/** Copy one entry's data to `dest`, returning the CRC-32 of the bytes read. */
async function copyOut(
  fh: FileHandle,
  e: Entry,
  dest: string,
  buf: Buffer,
  onChunk: (done: number) => void,
  transform?: { push(c: Buffer): Buffer; end(): Buffer },
): Promise<number> {
  const out = await open(dest, 'w')
  let crc = 0
  try {
    for (let done = 0; done < e.size;) {
      const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, e.size - done), e.offset + done)
      if (!bytesRead) throw new Error(`The backup ends early, in ${e.name}`)
      const chunk = buf.subarray(0, bytesRead)
      crc = crc32(chunk, crc)
      await writeAll(out, transform ? transform.push(chunk) : chunk)
      done += bytesRead
      onChunk(e.offset + done)
    }
    if (transform) await writeAll(out, transform.end())
  } finally {
    await out.close()
  }
  return crc >>> 0
}

/** A SQL dump starts with a comment or a statement; anything else means it's encrypted or not SQL. */
function looksLikeSql(head: Buffer): boolean {
  const text = head.toString('latin1').replace(/^﻿?\s*/, '')
  return /^(--|#|\/\*|SET\b|CREATE\b|DROP\b|INSERT\b|START\b|LOCK\b|USE\b)/i.test(text)
}

export interface ExtractOptions {
  /** wp-content of the new site. */
  contentDir: string
  /** Where to write the database dump, with the table prefix filled in. */
  dumpFile: string
  prefix: string
  log(line: string): void
  onProgress?(fraction: number | undefined): void
}

/**
 * Unpack a .wpress backup: wp-content's files into `contentDir` (leaving out cache drop-ins), and
 * database.sql into `dumpFile` with SERVMASK_PREFIX_ replaced by `prefix`. Returns how many prefixes
 * were replaced (0 for very old backups, whose dumps use the real prefix).
 */
export async function extractWpress(file: string, opts: ExtractOptions): Promise<{ prefixes: number }> {
  const root = path.resolve(opts.contentDir)
  const size = (await stat(file)).size || 1
  const fh = await open(file, 'r')
  const buf = Buffer.allocUnsafe(CHUNK)
  const made = new Set<string>()
  const damaged: string[] = []
  let lastPct = -1
  let lastTen = -1
  const progress = (pos: number) => {
    const pct = Math.floor((pos / size) * 100)
    if (pct === lastPct) return
    lastPct = pct
    opts.onProgress?.(pos / size)
    const ten = Math.floor(pct / 10) * 10
    if (ten !== lastTen) {
      lastTen = ten
      opts.log(`  ${ten}%`)
    }
  }
  const ensureDir = async (dir: string) => {
    if (made.has(dir)) return
    await mkdir(dir, { recursive: true })
    made.add(dir)
  }
  let prefixes = 0
  let sawDump = false

  try {
    for await (const e of entries(fh, size)) {
      if (atRoot(e) && e.name === 'database.sql') {
        sawDump = true
        const head = Buffer.alloc(Math.min(e.size, 4096))
        await fh.read(head, 0, head.length, e.offset)
        if (!looksLikeSql(head)) {
          throw new Error(
            "The database in this backup can't be read: it may be encrypted. Export it again without a password.",
          )
        }
        opts.log(`Unpacking the database (${(e.size / 1024 ** 2).toFixed(1)} MB)…`)
        await ensureDir(path.dirname(opts.dumpFile))
        const replacer = prefixReplacer(opts.prefix)
        const crc = await copyOut(fh, e, opts.dumpFile, buf, progress, replacer)
        if (e.crc !== null && crc !== e.crc) throw new Error('The database in this backup is damaged; export it again')
        prefixes = replacer.count
        continue
      }
      if (isMeta(e)) continue
      if (atRoot(e) && DROPINS[e.name]) {
        opts.log(`Left out wp-content/${e.name}: ${DROPINS[e.name]}`)
        continue
      }

      const rel = path.posix.normalize(`${e.dir}/${e.name}`)
      const dest = path.resolve(root, rel)
      if (
        e.name.includes('/') ||
        rel.startsWith('../') ||
        path.posix.isAbsolute(rel) ||
        !dest.startsWith(root + path.sep)
      ) {
        throw new Error(`This backup has a file outside wp-content (${e.dir}/${e.name}); it won't be imported`)
      }
      await ensureDir(path.dirname(dest))
      const crc = await copyOut(fh, e, dest, buf, progress)
      if (e.crc !== null && crc !== e.crc) damaged.push(rel)
      if (e.mtime) await utimes(dest, e.mtime, e.mtime).catch(() => {})
    }
  } finally {
    await fh.close()
    opts.onProgress?.(undefined)
  }

  if (!sawDump) throw new Error('This backup has no database. Export it again with the database included.')
  if (damaged.length) {
    opts.log(`Warning: ${damaged.length} file(s) didn't match their checksum, so the backup may be damaged:`)
    for (const f of damaged.slice(0, 5)) opts.log(`  ${f}`)
  }
  return { prefixes }
}
