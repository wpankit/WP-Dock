import http from 'node:http'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { promisify } from 'node:util'
import { bin, dataPath } from '../paths'
import { isWin, windowsPortListeners } from '../platform'
import { ManagedProcess, canConnect, findFreePort, isPortFree, sleep, waitForPort } from '../util/proc'

const execFileP = promisify(execFile)

/** Names of the processes listening on a TCP port, as far as lsof (netstat on Windows) can see them. */
async function listeners(port: number): Promise<string[]> {
  if (isWin) return windowsPortListeners(port)
  const { stdout } = await execFileP('/usr/sbin/lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fc']).catch(() => ({
    stdout: '',
  }))
  return [
    ...new Set(
      stdout
        .split('\n')
        .filter((l) => l.startsWith('c'))
        .map((l) => l.slice(1)),
    ),
  ]
}

/** True when something already answers on this port on the loopback interface (IPv4 or IPv6). */
async function portAnswers(port: number): Promise<boolean> {
  return (await canConnect(port, '127.0.0.1')) || (await canConnect(port, '::1'))
}

/**
 * Who holds a TCP port on this Mac: null when it's free, otherwise the app names lsof can see (or
 * "another app"). Below 1024 it only asks whether anything answers: a test bind on 127.0.0.1 is
 * refused there even when the port is free.
 */
export async function portHolder(port: number): Promise<string | null> {
  const busy = (await portAnswers(port)) || (port >= 1024 && !(await isPortFree(port)))
  if (!busy) return null
  return (await listeners(port)).join(', ') || 'another app'
}

/** A site served by Caddy itself (PHP over FastCGI), or by its own nginx/Apache that Caddy proxies to. */
export type CaddySite = { id: string; domain: string; https?: boolean } & (
  { root: string; fpmPort: number } | { upstreamPort: number }
)

const SERVERS = ['wpdock_http', 'wpdock_https'] as const

/**
 * A single Caddy process is the web server and router for every site. It starts with an empty
 * skeleton config; sites are added and removed at runtime through Caddy's admin API (each route is
 * tagged with an "@id" so it can be addressed directly), so no config files are regenerated.
 */
export class CaddyService {
  private proc: ManagedProcess

  constructor(
    private ports: { http: number; https: number; admin: number },
    runDir: string,
  ) {
    this.proc = new ManagedProcess('caddy', runDir, dataPath('logs', 'caddy.log'))
  }

  get running() {
    return this.proc.running
  }

  /** The admin API's port: the one in settings, or the next free one if another app had it. */
  get adminPort() {
    return this.ports.admin
  }

  onExit(fn: (code: number | null) => void) {
    this.proc.onExit(fn)
  }

  /** Change the web ports; takes effect on the next start. */
  setPorts(ports: { http: number; https: number }) {
    if (this.running) throw new Error('Stop the router before changing its ports')
    this.ports = { ...this.ports, ...ports }
  }

  private skeleton() {
    // macOS lets an ordinary app open ports below 1024 only on all interfaces, not on 127.0.0.1
    // alone. On those ports the first route below turns away anything that isn't from this Mac.
    // Windows lets any user bind loopback on low ports, and listening on every interface there would
    // bring up a firewall prompt, so it always uses loopback.
    const listen = (port: number) => (port < 1024 && !isWin ? [`:${port}`] : [`127.0.0.1:${port}`, `[::1]:${port}`])
    const thisMacOnly = {
      match: [{ not: [{ remote_ip: { ranges: ['127.0.0.0/8', '::1/128'] } }] }],
      handle: [
        {
          handler: 'static_response',
          status_code: 403,
          body: `WP Dock only serves this ${isWin ? 'PC' : 'Mac'}.`,
          close: true,
        },
      ],
      terminal: true,
    }
    const notRunning = {
      handle: [
        {
          handler: 'static_response',
          status_code: 404,
          headers: { 'Content-Type': ['text/html; charset=utf-8'] },
          body:
            '<!doctype html><meta charset="utf-8"><title>Not running</title>' +
            '<body style="font:16px -apple-system,system-ui,sans-serif;display:grid;place-items:center;height:90vh;color:#334">' +
            '<div style="text-align:center"><h1 style="font-weight:600">{http.request.host} is not running</h1>' +
            '<p>Start the site in WP Dock, then reload this page.</p></div>',
        },
      ],
    }
    return {
      admin: { listen: `127.0.0.1:${this.ports.admin}` },
      apps: {
        http: {
          http_port: this.ports.http,
          https_port: this.ports.https,
          servers: {
            wpdock_http: {
              listen: listen(this.ports.http),
              routes: [thisMacOnly, notRunning],
              automatic_https: { disable: true },
            },
            wpdock_https: {
              listen: listen(this.ports.https),
              routes: [thisMacOnly, notRunning],
              automatic_https: { disable_redirects: true },
              tls_connection_policies: [{}],
            },
          },
        },
        tls: { automation: { policies: [{ issuers: [{ module: 'internal' }] }] } },
        // Never touch the system trust store without asking; trusting the CA is a separate, explicit step.
        pki: { certificate_authorities: { local: { name: 'WP Dock Local CA', install_trust: false } } },
      },
    }
  }

  async start(): Promise<void> {
    if (this.running) return
    for (const port of [this.ports.http, this.ports.https]) {
      // WP Dock never shares a web port with another app.
      const who = await portHolder(port)
      if (who) {
        throw new Error(
          `Port ${port} is already used by ${who}. ` +
            (port < 1024 ? "If that's Local, quit Local and press Retry, or " : 'Free it and press Retry, or ') +
            'choose other ports for WP Dock.',
        )
      }
    }
    // Nobody types the admin port, so if another app has it, quietly take the next free one.
    if (!(await isPortFree(this.ports.admin))) {
      this.ports.admin = await findFreePort(this.ports.admin + 1, new Set([this.ports.http, this.ports.https]))
    }
    mkdirSync(dataPath('caddy'), { recursive: true })
    const configFile = dataPath('caddy', 'skeleton.json')
    writeFileSync(configFile, JSON.stringify(this.skeleton(), null, 2))
    this.proc.start(bin.caddy(), ['run', '--config', configFile], {
      env: {
        ...process.env,
        // Keep Caddy's CA, certificates and autosave inside WP Dock's data folder.
        XDG_DATA_HOME: dataPath('caddy', 'data'),
        XDG_CONFIG_HOME: dataPath('caddy', 'config'),
      },
    })
    await waitForPort(this.ports.admin, 15000, () => this.proc.running)
  }

  async stop(): Promise<void> {
    await this.proc.stop(5000)
  }

  private request(method: string, urlPath: string, body?: unknown): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      const data = body === undefined ? undefined : JSON.stringify(body)
      const req = http.request(
        {
          host: '127.0.0.1',
          port: this.ports.admin,
          path: urlPath,
          method,
          headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
        },
        (res) => {
          let out = ''
          res.on('data', (c) => (out += c))
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: out }))
        },
      )
      req.on('error', reject)
      if (data) req.write(data)
      req.end()
    })
  }

  private async api(method: string, urlPath: string, body?: unknown): Promise<void> {
    // Caddy applies each change with a graceful reload; retry briefly if a previous reload is in flight.
    for (let attempt = 0; ; attempt++) {
      const res = await this.request(method, urlPath, body)
      if (res.status >= 200 && res.status < 300) return
      if (attempt < 3 && res.status >= 500) {
        await sleep(200)
        continue
      }
      throw new Error(`Caddy admin API ${method} ${urlPath}: ${res.status} ${res.body.trim()}`)
    }
  }

  private routeId(siteId: string, server: string) {
    return `site-${siteId}-${server}`
  }

  /** The local CA's root certificate (created on first start); trusting it makes https:// green. */
  static rootCertPath(): string {
    return dataPath('caddy', 'data', 'caddy', 'pki', 'authorities', 'local', 'root.crt')
  }

  static hasRootCert(): boolean {
    return existsSync(CaddyService.rootCertPath())
  }

  private route(site: CaddySite, server: string) {
    if (site.https && server === 'wpdock_http') {
      // HTTPS sites: send plain-HTTP visitors to the https:// port.
      const port = this.ports.https === 443 ? '' : `:${this.ports.https}`
      return {
        '@id': this.routeId(site.id, server),
        match: [{ host: [site.domain] }],
        terminal: true,
        handle: [
          {
            handler: 'static_response',
            status_code: 308,
            headers: { Location: [`https://{http.request.host}${port}{http.request.uri}`] },
          },
        ],
      }
    }
    return {
      '@id': this.routeId(site.id, server),
      match: [{ host: [site.domain] }],
      terminal: true,
      handle: this.siteHandle(site),
    }
  }

  /** How a site's requests are served: proxied to its own nginx/Apache, or PHP over FastCGI by Caddy. */
  private siteHandle(site: CaddySite): object[] {
    if ('upstreamPort' in site) {
      return [
        {
          handler: 'reverse_proxy',
          upstreams: [{ dial: `127.0.0.1:${site.upstreamPort}` }],
          // Stream responses (server-sent events, long imports) instead of buffering them.
          flush_interval: -1,
        },
      ]
    }
    // Caddy's php_fastcgi directive, expanded to JSON.
    return [
      {
        handler: 'subroute',
        routes: [
          { handle: [{ handler: 'vars', root: site.root }] },
          {
            // /dir -> /dir/ when /dir/index.php exists
            match: [{ file: { try_files: ['{http.request.uri.path}/index.php'] }, not: [{ path: ['*/'] }] }],
            handle: [
              {
                handler: 'static_response',
                status_code: 308,
                headers: {
                  Location: ['./{http.request.orig_uri.path.file_escaped}/{http.request.orig_uri.prefixed_query}'],
                },
              },
            ],
          },
          {
            // Pretty permalinks: fall back to index.php when no file matches.
            match: [
              {
                file: {
                  split_path: ['.php'],
                  try_files: ['{http.request.uri.path}', '{http.request.uri.path}/index.php', 'index.php'],
                  try_policy: 'first_exist_fallback',
                },
              },
            ],
            handle: [{ handler: 'rewrite', uri: '{http.matchers.file.relative}' }],
          },
          {
            match: [{ path: ['*.php'] }],
            handle: [
              {
                handler: 'reverse_proxy',
                transport: { protocol: 'fastcgi', split_path: ['.php'] },
                upstreams: [{ dial: `127.0.0.1:${site.fpmPort}` }],
              },
            ],
          },
          { handle: [{ handler: 'file_server' }] },
        ],
      },
    ]
  }

  /**
   * Serve a site on a share link's host as well (plain HTTP from cloudflared on this Mac), turning
   * away everything to do with logging in: wp-login.php, wp-admin (except the two endpoints
   * front-end features post to), XML-RPC and WP Dock's one-click login.
   */
  async addShare(site: CaddySite, host: string): Promise<void> {
    await this.removeShare(site.id)
    const blocked = {
      match: [
        { path: ['/wp-login.php', '/xmlrpc.php', '/wp-admin'] },
        {
          path: ['/wp-admin/*'],
          not: [
            {
              path: [
                '/wp-admin/admin-ajax.php',
                '/wp-admin/admin-post.php',
                '/wp-admin/css/*',
                '/wp-admin/js/*',
                '/wp-admin/images/*',
              ],
            },
          ],
        },
        { query: { wpdock_login: ['*'] } },
      ],
      handle: [
        {
          handler: 'static_response',
          status_code: 403,
          headers: { 'Content-Type': ['text/html; charset=utf-8'], 'Cache-Control': ['no-store'] },
          body:
            '<!doctype html><meta charset="utf-8"><title>Not available</title>' +
            '<p style="font:16px system-ui,sans-serif;margin:3em">Logging in isn’t available on a share link.</p>',
        },
      ],
      terminal: true,
    }
    await this.api('PUT', '/config/apps/http/servers/wpdock_http/routes/1', {
      '@id': this.shareId(site.id),
      match: [{ host: [host] }],
      terminal: true,
      handle: [{ handler: 'subroute', routes: [blocked, { handle: this.siteHandle(site) }] }],
    })
  }

  async removeShare(siteId: string): Promise<void> {
    const res = await this.request('DELETE', `/id/${this.shareId(siteId)}`)
    if (res.status >= 300 && res.status !== 404 && !/unknown object ID/i.test(res.body)) {
      throw new Error(`Caddy admin API DELETE share route: ${res.status} ${res.body.trim()}`)
    }
  }

  private shareId(siteId: string) {
    return `share-${siteId}`
  }

  async addSite(site: CaddySite): Promise<void> {
    await this.removeSite(site.id)
    for (const server of SERVERS) {
      // PUT on an array index inserts: after the this-Mac-only guard, before the "not running" catch-all.
      await this.api('PUT', `/config/apps/http/servers/${server}/routes/1`, this.route(site, server))
    }
  }

  async removeSite(siteId: string): Promise<void> {
    for (const server of SERVERS) {
      const res = await this.request('DELETE', `/id/${this.routeId(siteId, server)}`)
      if (res.status >= 300 && res.status !== 404 && !/unknown object ID/i.test(res.body)) {
        throw new Error(`Caddy admin API DELETE route: ${res.status} ${res.body.trim()}`)
      }
    }
  }
}
