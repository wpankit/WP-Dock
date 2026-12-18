import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { ShareState, Site } from '../shared/types'
import { download, type InstallReporter } from './catalog'
import { dataPath, shortHash, sitePaths } from './paths'
import { exe, isWin, tarBin } from './platform'
import type { SiteManager } from './sites'
import { ManagedProcess, runOk } from './util/proc'
import { installShareMuPlugin, removeShareFiles, writeShareFile } from './wp-assets'

/*
 * Share links: a temporary public https:// address for a running site, through a Cloudflare quick
 * tunnel (no account needed). cloudflared connects out to Cloudflare and passes the link's requests
 * to the router's local HTTP port. The router has a route for the link's host only while it's open,
 * and that route turns away logins and wp-admin (see CaddyService.addShare); the share mu-plugin
 * serves WordPress at the public address for those requests only. Nothing changes in the database.
 */

const RELEASES = 'https://api.github.com/repos/cloudflare/cloudflared/releases/latest'
const toolDir = () => dataPath('cloudflared')
export const cloudflaredBin = () => path.join(toolDir(), exe('cloudflared'))
export const hasCloudflared = () => existsSync(cloudflaredBin())

let installing: Promise<void> | null = null

/** Download Cloudflare's cloudflared once, from its GitHub releases, checking the SHA-256 GitHub lists for it. */
function ensureCloudflared(report: InstallReporter): Promise<void> {
  if (hasCloudflared()) return Promise.resolve()
  installing ??= installCloudflared(report).finally(() => (installing = null))
  return installing
}

async function installCloudflared(report: InstallReporter): Promise<void> {
  const res = await fetch(RELEASES, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'WP-Dock' } })
  if (!res.ok) throw new Error(`Couldn't look up cloudflared's latest release on GitHub (HTTP ${res.status})`)
  const release = (await res.json()) as {
    tag_name?: string
    assets?: Array<{ name: string; browser_download_url: string; digest?: string | null }>
  }
  // macOS gets a .tgz; Windows gets the .exe itself.
  const name = isWin
    ? 'cloudflared-windows-amd64.exe'
    : `cloudflared-darwin-${process.arch === 'arm64' ? 'arm64' : 'amd64'}.tgz`
  const asset = release.assets?.find((a) => a.name === name)
  const sha256 = asset?.digest?.match(/^sha256:([0-9a-f]{64})$/)?.[1]
  if (!asset || !sha256)
    throw new Error(`cloudflared ${release.tag_name ?? ''} has no checked download for this computer`)
  if (!asset.browser_download_url.startsWith('https://github.com/cloudflare/cloudflared/releases/download/')) {
    throw new Error('Unexpected cloudflared download address')
  }

  const tmp = dataPath('.tmp-cloudflared')
  rmSync(tmp, { recursive: true, force: true })
  mkdirSync(tmp, { recursive: true })
  try {
    const archive = path.join(tmp, name)
    await download(asset.browser_download_url, archive, report)
    const h = createHash('sha256')
    await pipeline(createReadStream(archive), h)
    if (h.digest('hex') !== sha256) throw new Error(`Checksum mismatch for ${name}; nothing was installed`)
    if (!isWin) await runOk(tarBin(), ['-xzf', archive, '-C', tmp, 'cloudflared'])
    const out = isWin ? archive : path.join(tmp, 'cloudflared')
    if (!existsSync(out)) throw new Error('Unexpected cloudflared archive layout')
    rmSync(toolDir(), { recursive: true, force: true })
    mkdirSync(toolDir(), { recursive: true })
    renameSync(out, cloudflaredBin())
    writeFileSync(path.join(toolDir(), 'version'), `${release.tag_name ?? ''}\n`)
    report.log(`cloudflared ${release.tag_name ?? ''} installed`)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

/**
 * Wait for cloudflared to print the link's address and connect to Cloudflare. Rejects if it exits,
 * or if it takes too long, with the last error it printed.
 */
function waitForLink(proc: ManagedProcess, timeoutMs: number): Promise<string> {
  const child = proc.child
  if (!child) return Promise.reject(new Error('cloudflared did not start'))
  return new Promise((resolve, reject) => {
    let buf = ''
    let host = ''
    let lastError = ''
    const finish = (err: Error | null) => {
      clearTimeout(timer)
      child.stdout?.off('data', onData)
      child.stderr?.off('data', onData)
      child.off('exit', onExit)
      if (err) reject(err)
      else resolve(host)
    }
    const onData = (chunk: Buffer) => {
      buf += chunk.toString()
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      for (const line of lines) {
        const m = line.match(/https:\/\/([a-z0-9-]+\.trycloudflare\.com)\b/)
        if (m && !host) host = m[1]
        if (/\s(ERR|FTL)\s/.test(line)) lastError = line.replace(/^\S+\s+(ERR|FTL)\s+/, '').trim()
        if (host && /Registered tunnel connection/.test(line)) return finish(null)
      }
    }
    const why = () => (lastError ? `: ${lastError}` : '')
    const onExit = () => finish(new Error(`Cloudflare didn't open a link${why()}`))
    const timer = setTimeout(
      () => finish(new Error(`Cloudflare didn't open a link in time${why() || '; check your internet connection'}`)),
      timeoutMs,
    )
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
    child.once('exit', onExit)
  })
}

interface Share {
  proc: ManagedProcess
  stopping: boolean
}

export class ShareManager {
  /** Per site, shown in the app. */
  readonly state: Record<string, ShareState> = {}
  private shares = new Map<string, Share>()

  constructor(private readonly m: SiteManager) {}

  /** A crashed run may have left a share file and mu-plugin behind; no link is open at launch. */
  clearLeftovers(sites: Site[]) {
    for (const s of sites) {
      try {
        removeShareFiles(s.path)
      } catch {
        /* the site's folder may be gone or unreadable; the next stop or share tidies it */
      }
    }
  }

  private set(id: string, s: ShareState | null) {
    if (s) this.state[id] = s
    else delete this.state[id]
    this.m.changed()
  }

  /** Open a public link to a running site; resolves with its https:// address. */
  async start(id: string): Promise<string> {
    const site = this.m.get(id)
    const cur = this.state[id]
    if (cur?.status === 'on' && cur.url) return cur.url
    if (cur?.status === 'starting') throw new Error('The share link is already opening')
    if (this.m.status(id) !== 'running') throw new Error('Start the site before sharing it')

    this.set(id, { status: 'starting' })
    const proc = new ManagedProcess(
      `cloudflared-${shortHash(id)}`,
      this.m.runDir,
      path.join(sitePaths(site.path).logs, 'cloudflared.log'),
    )
    const share: Share = { proc, stopping: false }
    try {
      if (!hasCloudflared()) {
        await this.m.tasks.run(id, 'Getting ready to share', async (task) => {
          task.log(
            "Sharing uses Cloudflare's cloudflared, which WP Dock downloads once from Cloudflare's GitHub releases.",
          )
          await ensureCloudflared(task)
        })
      }
      if (this.state[id]?.status !== 'starting') throw new Error('Sharing was stopped')
      // An empty config, so a ~/.cloudflared/config.yml the user has for their own tunnels isn't used.
      const config = path.join(toolDir(), 'quick-tunnel.yml')
      if (!existsSync(config)) writeFileSync(config, '# WP Dock runs quick tunnels with this empty config.\n')
      this.shares.set(id, share)
      proc.start(cloudflaredBin(), [
        'tunnel',
        '--config',
        config,
        '--no-autoupdate',
        '--url',
        `http://127.0.0.1:${this.m.settings.ports.http}`,
      ])
      const host = await waitForLink(proc, 60_000)
      if (share.stopping) throw new Error('Sharing was stopped')

      writeShareFile(site.path, { host, local: [this.m.siteUrl(site, false), this.m.siteUrl(site, true)] })
      installShareMuPlugin(site.path)
      await this.m.caddy.addShare(this.m.caddySite(site), host)
      if (share.stopping) throw new Error('Sharing was stopped')

      proc.onExit((code) => {
        if (share.stopping || this.shares.get(id) !== share) return
        this.shares.delete(id)
        void this.tidy(id).then(() =>
          this.set(id, {
            status: 'error',
            error: `The link closed unexpectedly (cloudflared exited with code ${code}); see the site's logs/cloudflared.log`,
          }),
        )
      })
      const url = `https://${host}`
      this.set(id, { status: 'on', url, since: new Date().toISOString() })
      return url
    } catch (err) {
      // stop() ran meanwhile (the user stopped sharing or the site): it has already tidied up.
      const cancelled = share.stopping || this.state[id]?.status !== 'starting'
      share.stopping = true
      if (this.shares.get(id) === share) this.shares.delete(id)
      await proc.stop(5000)
      await this.tidy(id)
      if (cancelled) throw new Error('Sharing was stopped')
      this.set(id, { status: 'error', error: (err as Error).message })
      throw err
    }
  }

  /** Close a site's link (if it has one) and remove everything sharing added. */
  async stop(id: string): Promise<void> {
    const share = this.shares.get(id)
    const had = !!this.state[id]
    if (!share && !had) return
    this.shares.delete(id)
    if (share) {
      share.stopping = true
      await share.proc.stop(5000)
    }
    await this.tidy(id)
    this.set(id, null)
  }

  async stopAll(): Promise<void> {
    await Promise.allSettled([...this.shares.keys()].map((id) => this.stop(id)))
  }

  private async tidy(id: string): Promise<void> {
    if (this.m.caddy.running) await this.m.caddy.removeShare(id).catch(() => {})
    const site = this.m.sites.find((s) => s.id === id)
    if (site) {
      try {
        removeShareFiles(site.path)
      } catch {
        /* nothing to tidy */
      }
    }
  }
}
