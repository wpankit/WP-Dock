import http from 'node:http'
import { createSite } from './blueprints'
import { DEFAULT_MYSQL, DEFAULT_PHP } from './catalog'
import { wpCli } from './services/php'
import type { SiteManager } from './sites'

/** GET a page through the router, the way a browser asks for http://<domain>/. */
function get(port: number, host: string, urlPath: string): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: urlPath, headers: { Host: host }, timeout: 60_000 },
      (res) => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', (c: string) => (text += c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text }))
      },
    )
    req.on('timeout', () => req.destroy(new Error(`GET ${urlPath} timed out`)))
    req.on('error', reject)
  })
}

const check = (ok: boolean, what: string) => {
  if (!ok) throw new Error(what)
  console.log(`[smoke] ok: ${what}`)
}

/**
 * WPDOCK_SMOKE_TEST=1, in development builds only: make a WordPress site with the default PHP and MySQL,
 * load it through the router, check PHP's extensions, mail and a request from PHP back to the site, then
 * stop it. CI runs this on Windows, where nobody can click through the app. Returns the exit code.
 */
export async function runSmokeTest(m: SiteManager): Promise<number> {
  const printed = new Map<string, number>()
  const echo = () => {
    for (const t of m.tasks.items) {
      for (const line of t.lines.slice(printed.get(t.id) ?? 0)) console.log(`[${t.title}] ${line}`)
      printed.set(t.id, t.lines.length)
    }
  }
  const timer = setInterval(echo, 500)
  try {
    await m.boot()
    const id = createSite(m, {
      name: 'Smoke Test',
      php: DEFAULT_PHP,
      mysql: DEFAULT_MYSQL,
      webServer: 'caddy',
      wpVersion: 'latest',
    })
    await m.settled(id)
    echo()
    check(m.status(id) === 'running', `the site is running (status: ${m.status(id)})`)
    const site = m.get(id)
    const port = m.settings.ports.http
    // The address WordPress has stored, port included, so it doesn't redirect to its canonical one.
    const host = new URL(m.siteUrl(site)).host
    const wp = { sitePath: site.path, php: site.php, mysql: site.mysql }

    const home = await get(port, host, '/')
    check(home.status === 200 && home.text.includes('wp-content'), `home page answers 200 (got ${home.status})`)
    const pages = await Promise.all(['/', '/wp-login.php', '/?s=dock', '/wp-json/'].map((p) => get(port, host, p)))
    check(
      pages.every((p) => p.status === 200),
      `four requests at once all answer 200 (${pages.map((p) => p.status).join(', ')})`,
    )

    const url = (await wpCli(wp, ['option', 'get', 'siteurl'])).stdout.trim()
    check(url === m.siteUrl(site), `WP-CLI reads the database (siteurl ${url})`)

    const want = ['curl', 'exif', 'fileinfo', 'gd', 'intl', 'mbstring', 'mysqli', 'openssl', 'sodium', 'zip']
    const loaded = (
      await wpCli(wp, ['eval', `echo implode(",", array_filter(${JSON.stringify(want)}, "extension_loaded"));`])
    ).stdout.trim()
    const missing = want.filter((e) => !loaded.split(',').includes(e))
    check(missing.length === 0, `PHP extensions loaded (${loaded}${missing.length ? `; missing ${missing}` : ''})`)

    const loop = (
      await wpCli(wp, [
        'eval',
        'echo wp_remote_retrieve_response_code(wp_remote_get(home_url("/"), ["timeout" => 30]));',
      ])
    ).stdout.trim()
    check(loop === '200', `PHP can reach the site at its own address (got "${loop}")`)

    const mailed = (
      await wpCli(wp, [
        'eval',
        'echo wp_mail("someone@example.com", "WP Dock smoke test", "Hello") ? "sent" : "failed";',
      ])
    ).stdout.trim()
    const inbox = await fetch(`${m.mailpit.uiUrl}/api/v1/messages`).then((r) => r.json() as Promise<{ total?: number }>)
    check(
      mailed === 'sent' && (inbox.total ?? 0) > 0,
      `mail reaches Mailpit (${mailed}, ${inbox.total ?? 0} in the inbox)`,
    )

    await m.stopSite(id)
    check(m.status(id) === 'stopped', 'the site stops')
    console.log('[smoke] passed')
    return 0
  } catch (err) {
    echo()
    console.error(`[smoke] FAILED: ${(err as Error).message}`)
    return 1
  } finally {
    clearInterval(timer)
  }
}
