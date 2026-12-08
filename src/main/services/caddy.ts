import http from 'node:http'
import { mkdirSync, writeFileSync } from 'node:fs'
import { bin, dataPath } from '../paths'
import { ManagedProcess, isPortFree, sleep, waitForPort } from '../util/proc'

export interface CaddySite {
  id: string
  domain: string
  root: string
  fpmPort: number
}

const SERVERS = ['wpdock_http', 'wpdock_https'] as const

/**
 * A single Caddy process is the web server and router for every site. It starts with an empty
 * skeleton config; sites are added and removed at runtime through Caddy's admin API (each route is
 * tagged with an "@id" so it can be addressed directly), so no config files are regenerated.
 */
export class CaddyService {
  private proc: ManagedProcess

  constructor(
    private readonly ports: { http: number; https: number; admin: number },
    runDir: string,
  ) {
    this.proc = new ManagedProcess('caddy', runDir, dataPath('logs', 'caddy.log'))
  }

  get running() {
    return this.proc.running
  }

  onExit(fn: (code: number | null) => void) {
    this.proc.onExit(fn)
  }

  private skeleton() {
    const listen = (port: number) => [`127.0.0.1:${port}`, `[::1]:${port}`]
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
              routes: [notRunning],
              automatic_https: { disable: true },
            },
            wpdock_https: {
              listen: listen(this.ports.https),
              routes: [notRunning],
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
    for (const [label, port] of Object.entries(this.ports)) {
      if (!(await isPortFree(port))) throw new Error(`Port ${port} (${label}) is already in use`)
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

  /** Route for one WordPress site: Caddy's php_fastcgi directive, expanded to JSON. */
  private route(site: CaddySite, server: string) {
    return {
      '@id': this.routeId(site.id, server),
      match: [{ host: [site.domain] }],
      terminal: true,
      handle: [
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
      ],
    }
  }

  async addSite(site: CaddySite): Promise<void> {
    await this.removeSite(site.id)
    for (const server of SERVERS) {
      // PUT on an array index inserts, keeping the "not running" catch-all last.
      await this.api('PUT', `/config/apps/http/servers/${server}/routes/0`, this.route(site, server))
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
