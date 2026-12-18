#!/usr/bin/env node
// Downloads the pinned server binaries listed in scripts/binaries.json into ./vendor (gitignored).
//
//   npm run fetch-binaries            # fetch anything missing or out of date
//   npm run fetch-binaries -- --force # re-download everything
//   npm run fetch-binaries -- php caddy  # only these components
//
// Layout produced:
//   vendor/php/<major.minor>/{php,php-fpm}
//   vendor/mysql/<major.minor>/{bin,lib,share}
//   vendor/caddy/caddy
//   vendor/mailpit/mailpit
//   vendor/wp-cli/wp-cli.phar
//   vendor/adminer/adminer.php
//   vendor/manifest.json   (installed versions)
//
// On Windows (the x64 beta) the same folders get each component's `win32` download from binaries.json:
//   vendor/php/<major.minor>/{php.exe,php-cgi.exe,ext/…}, vendor/mysql/<major.minor>/bin/mysqld.exe,
//   vendor/caddy/caddy.exe, vendor/mailpit/mailpit.exe, and vendor/cacert/cacert.pem.

import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile, chmod, readdir } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const run = promisify(execFile)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const vendor = path.join(root, 'vendor')
const tmpRoot = path.join(vendor, '.tmp')
const spec = JSON.parse(await readFile(path.join(root, 'scripts', 'binaries.json'), 'utf8'))

const args = process.argv.slice(2)
const force = args.includes('--force')
const only = args.filter((a) => !a.startsWith('--'))

const win = process.platform === 'win32'
const target = `${process.platform}/${process.arch}`
if (target !== 'darwin/arm64' && target !== 'win32/x64') {
  console.error(`WP Dock ships binaries for Apple Silicon (darwin/arm64) and Windows x64 only; this is ${target}.`)
  process.exit(1)
}
/** A program's file name here: `caddy` is `caddy.exe` on Windows. */
const exe = (name) => (win ? `${name}.exe` : name)
/** Windows' own bsdtar reads .zip files; a Git for Windows tar earlier on PATH can't. */
const tarBin = win ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar'
/** chmod +x, which Windows doesn't need. */
const makeExecutable = (file) => (win ? Promise.resolve() : chmod(file, 0o755))

const manifestPath = path.join(vendor, 'manifest.json')
const manifest = existsSync(manifestPath) ? JSON.parse(await readFile(manifestPath, 'utf8')) : {}

const fill = (tpl, vars) => tpl.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? `{${k}}`)

async function download(url, dest) {
  const res = await fetch(url, { redirect: 'follow' })
  if (!res.ok || !res.body) throw new Error(`GET ${url} -> HTTP ${res.status}`)
  const total = Number(res.headers.get('content-length')) || 0
  let got = 0
  let lastPct = -1
  const body = Readable.fromWeb(res.body)
  body.on('data', (chunk) => {
    got += chunk.length
    if (!total || !process.stdout.isTTY) return
    const pct = Math.floor((got / total) * 100)
    if (pct !== lastPct) {
      lastPct = pct
      process.stdout.write(`\r    ${pct}% of ${(total / 1048576).toFixed(1)} MB`)
    }
  })
  await pipeline(body, createWriteStream(dest))
  if (total && process.stdout.isTTY) process.stdout.write('\n')
  return dest
}

async function downloadFirst(urls, dest) {
  let lastErr
  for (const url of urls) {
    try {
      console.log(`    ${url}`)
      return await download(url, dest)
    } catch (err) {
      lastErr = err
      console.log(`    ! ${err.message}`)
    }
  }
  throw lastErr
}

async function fetchText(url) {
  const res = await fetch(url, { redirect: 'follow' })
  if (!res.ok) throw new Error(`GET ${url} -> HTTP ${res.status}`)
  return res.text()
}

async function hashFile(file, algo) {
  const h = createHash(algo)
  await pipeline(createReadStream(file), h)
  return h.digest('hex')
}

// Check a download against the `sha256` map in binaries.json, when it has an entry for it.
async function verifySha256(file, key) {
  const expected = spec.sha256?.[key]
  if (!expected) return
  if ((await hashFile(file, 'sha256')) !== expected) throw new Error(`${key}: SHA-256 mismatch`)
  console.log('    sha256 verified')
}

async function untar(archive, dir) {
  await mkdir(dir, { recursive: true })
  await run(tarBin, [archive.endsWith('.zip') ? '-xf' : '-xzf', archive, '-C', dir])
}

async function freshTmp(name) {
  const dir = path.join(tmpRoot, name)
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true })
  return dir
}

// Swap a fully prepared directory into place so a failed download never leaves a half-installed component.
async function install(fromDir, toDir) {
  await rm(toDir, { recursive: true, force: true })
  await mkdir(path.dirname(toDir), { recursive: true })
  await rename(fromDir, toDir)
}

function upToDate(key, version, files) {
  if (force) return false
  return manifest[key] === version && files.every((f) => existsSync(f))
}

const components = {
  async php() {
    for (const minor of spec.php.bundled) {
      const version = spec.php.versions[minor]
      const dir = path.join(vendor, 'php', minor)
      const key = `php-${minor}`
      const bins = win ? ['php.exe', 'php-cgi.exe'] : ['php', 'php-fpm']
      if (
        upToDate(
          key,
          version,
          bins.map((b) => path.join(dir, b)),
        )
      ) {
        console.log(`  php ${version}: up to date`)
        continue
      }
      const tmp = await freshTmp(key)
      const out = path.join(tmp, 'out')
      const own = spec.php.builds?.[minor]
      if (win) {
        console.log(`  php ${version} (windows.php.net, non-thread-safe x64)`)
        const archive = path.join(tmp, 'php.zip')
        const vars = { version, vs: spec.php.win32.vs[minor] }
        await downloadFirst(
          spec.php.win32.urls.map((u) => fill(u, vars)),
          archive,
        )
        await untar(archive, out)
      } else if (own) {
        // WP Dock's own build (scripts/build-php74.sh): one archive with php, php-fpm and its .so files.
        console.log(`  php ${version} (WP Dock build)`)
        const archive = path.join(tmp, 'php.tar.gz')
        await downloadFirst([fill(own.url, { version })], archive)
        await verifySha256(archive, `php-${version}`)
        await untar(archive, out)
      } else {
        console.log(`  php ${version} (static-php-cli "bulk" build: cli + fpm)`)
        for (const kind of ['cli', 'fpm']) {
          const archive = path.join(tmp, `${kind}.tar.gz`)
          await downloadFirst([fill(spec.php.url, { version, kind })], archive)
          await verifySha256(archive, `php-${version}-${kind}`)
          await untar(archive, out)
        }
      }
      for (const bin of bins) await makeExecutable(path.join(out, bin))
      await install(out, dir)
      await rm(tmp, { recursive: true, force: true })
      manifest[key] = version
    }
  },

  async mysql() {
    for (const minor of spec.mysql.bundled) {
      const { version, urls } = spec.mysql.versions[minor]
      const dir = path.join(vendor, 'mysql', minor)
      const key = `mysql-${minor}`
      if (upToDate(key, version, [path.join(dir, 'bin', exe('mysqld')), path.join(dir, 'bin', exe('mysql'))])) {
        console.log(`  mysql ${version}: up to date`)
        continue
      }
      console.log(`  mysql ${version} (${win ? 'Windows x64 zip' : 'macOS arm64 tarball'})`)
      const tmp = await freshTmp(key)
      const archive = path.join(tmp, win ? 'mysql.zip' : 'mysql.tar.gz')
      await downloadFirst(
        (win ? spec.mysql.win32.urls : urls).map((u) => fill(u, { version, minor })),
        archive,
      )
      if (!win) await verifySha256(archive, `mysql-${version}`)
      const out = path.join(tmp, 'out')
      await untar(archive, out)
      const [top] = (await readdir(out)).filter((n) => n.startsWith('mysql-'))
      if (!top) throw new Error('Unexpected MySQL archive layout')
      const base = path.join(out, top)
      // Drop what a local dev server never needs (debug builds, headers, docs, test suite, MeCab dictionaries).
      for (const p of spec.mysql.prune) await rm(path.join(base, p), { recursive: true, force: true })
      await install(base, dir)
      await rm(tmp, { recursive: true, force: true })
      manifest[key] = version
    }
  },

  async caddy() {
    const { version } = spec.caddy
    const dir = path.join(vendor, 'caddy')
    if (upToDate('caddy', version, [path.join(dir, exe('caddy'))])) {
      console.log(`  caddy ${version}: up to date`)
      return
    }
    console.log(`  caddy ${version}`)
    const tmp = await freshTmp('caddy')
    const url = fill(win ? spec.caddy.win32.url : spec.caddy.url, { version })
    const archive = path.join(tmp, path.basename(url))
    await downloadFirst([url], archive)
    const sums = await fetchText(fill(spec.caddy.checksums, { version }))
    const line = sums.split('\n').find((l) => l.trim().endsWith(path.basename(url)))
    if (!line) throw new Error('Caddy checksum not found')
    const expected = line.split(/\s+/)[0]
    const actual = await hashFile(archive, 'sha512')
    if (expected !== actual) throw new Error('Caddy checksum mismatch')
    console.log('    sha512 verified')
    const out = path.join(tmp, 'out')
    await untar(archive, out)
    await makeExecutable(path.join(out, 'caddy'))
    await install(out, dir)
    await rm(tmp, { recursive: true, force: true })
    manifest.caddy = version
  },

  async mailpit() {
    const { version } = spec.mailpit
    const dir = path.join(vendor, 'mailpit')
    if (upToDate('mailpit', version, [path.join(dir, exe('mailpit'))])) {
      console.log(`  mailpit ${version}: up to date`)
      return
    }
    console.log(`  mailpit ${version}`)
    const tmp = await freshTmp('mailpit')
    const archive = path.join(tmp, win ? 'mailpit.zip' : 'mailpit.tar.gz')
    await downloadFirst([fill(win ? spec.mailpit.win32.url : spec.mailpit.url, { version })], archive)
    const out = path.join(tmp, 'out')
    await untar(archive, out)
    await makeExecutable(path.join(out, 'mailpit'))
    await install(out, dir)
    await rm(tmp, { recursive: true, force: true })
    manifest.mailpit = version
  },

  async wpcli() {
    const { version } = spec.wpcli
    const dir = path.join(vendor, 'wp-cli')
    if (upToDate('wpcli', version, [path.join(dir, 'wp-cli.phar')])) {
      console.log(`  wp-cli ${version}: up to date`)
      return
    }
    console.log(`  wp-cli ${version}`)
    const tmp = await freshTmp('wp-cli')
    const out = path.join(tmp, 'out')
    await mkdir(out)
    const phar = path.join(out, 'wp-cli.phar')
    await downloadFirst([fill(spec.wpcli.url, { version })], phar)
    const expected = (await fetchText(fill(spec.wpcli.sha512, { version }))).trim().split(/\s+/)[0]
    if (expected !== (await hashFile(phar, 'sha512'))) throw new Error('WP-CLI checksum mismatch')
    console.log('    sha512 verified')
    await install(out, dir)
    await rm(tmp, { recursive: true, force: true })
    manifest.wpcli = version
  },

  async adminer() {
    const { version } = spec.adminer
    const dir = path.join(vendor, 'adminer')
    if (upToDate('adminer', version, [path.join(dir, 'adminer.php')])) {
      console.log(`  adminer ${version}: up to date`)
      return
    }
    console.log(`  adminer ${version}`)
    const tmp = await freshTmp('adminer')
    const out = path.join(tmp, 'out')
    await mkdir(out)
    await downloadFirst([fill(spec.adminer.url, { version })], path.join(out, 'adminer.php'))
    await install(out, dir)
    await rm(tmp, { recursive: true, force: true })
    manifest.adminer = version
  },

  // Windows only: PHP's OpenSSL and curl need a CA bundle there (macOS has /etc/ssl/cert.pem).
  async cacert() {
    if (!win) return
    const { version } = spec.cacert
    const dir = path.join(vendor, 'cacert')
    if (upToDate('cacert', version, [path.join(dir, 'cacert.pem')])) {
      console.log(`  cacert ${version}: up to date`)
      return
    }
    console.log(`  cacert ${version}`)
    const tmp = await freshTmp('cacert')
    const out = path.join(tmp, 'out')
    await mkdir(out)
    const file = path.join(out, 'cacert.pem')
    await downloadFirst([fill(spec.cacert.url, { version })], file)
    await verifySha256(file, `cacert-${version}`)
    await install(out, dir)
    await rm(tmp, { recursive: true, force: true })
    manifest.cacert = version
  },
}

const unknown = only.filter((n) => !components[n])
if (unknown.length) {
  console.error(`Unknown component(s): ${unknown.join(', ')}. Known: ${Object.keys(components).join(', ')}`)
  process.exit(1)
}

await mkdir(vendor, { recursive: true })
console.log(`Fetching WP Dock binaries into ${path.relative(process.cwd(), vendor) || vendor}`)
try {
  for (const [name, fn] of Object.entries(components)) {
    if (only.length && !only.includes(name)) continue
    await fn()
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
  }
} finally {
  await rm(tmpRoot, { recursive: true, force: true })
}
console.log('Done.')
