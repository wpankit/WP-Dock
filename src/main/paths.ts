import { app } from 'electron'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { exe, isWin } from './platform'

/** Where the bundled binaries live: ./vendor in development, Contents/Resources/vendor when packaged. */
export function vendorDir(): string {
  return app.isPackaged ? path.join(process.resourcesPath, 'vendor') : path.join(app.getAppPath(), 'vendor')
}

/** ~/Library/Application Support/WP Dock on macOS, %LOCALAPPDATA%\\WP Dock on Windows (see index.ts). */
export function dataDir(): string {
  return app.getPath('userData')
}

export const dataPath = (...parts: string[]): string => path.join(dataDir(), ...parts)

/**
 * Where an installed WP Dock keeps its data. Windows uses the local (not roaming) AppData folder, since
 * the databases and runtimes in it are large and belong to this PC; the MCP server works it out the same way.
 */
export const standardDataDir = (): string =>
  isWin
    ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'WP Dock')
    : path.join(app.getPath('appData'), 'WP Dock')

export const defaultSitesRoot = (): string => path.join(os.homedir(), 'WP Dock Sites')

/** Short stable hash, for names that must stay short (unix socket paths are limited to 104 bytes). */
export const shortHash = (s: string): string => createHash('sha1').update(s).digest('hex').slice(0, 10)

/** Versionless tools. PHP and MySQL are versioned and resolved through catalog.ts. */
export const bin = {
  caddy: () => path.join(vendorDir(), 'caddy', exe('caddy')),
  mailpit: () => path.join(vendorDir(), 'mailpit', exe('mailpit')),
  wpCli: () => path.join(vendorDir(), 'wp-cli', 'wp-cli.phar'),
  adminer: () => path.join(vendorDir(), 'adminer', 'adminer.php'),
  nginxDir: () => path.join(vendorDir(), 'nginx'),
  nginx: () => path.join(vendorDir(), 'nginx', 'nginx'),
  apacheDir: () => path.join(vendorDir(), 'apache'),
  httpd: () => path.join(vendorDir(), 'apache', 'bin', 'httpd'),
  xdebug: (phpMinor: string) => path.join(vendorDir(), 'xdebug', phpMinor, 'xdebug.so'),
  /** Mozilla's CA bundle (Windows only: macOS has /etc/ssl/cert.pem), for PHP's OpenSSL and curl. */
  cacert: () => path.join(vendorDir(), 'cacert', 'cacert.pem'),
}

export const hasNginx = () => existsSync(bin.nginx())
export const hasApache = () => existsSync(bin.httpd())

/** Site folder layout. `public/` is the WordPress root; everything else stays out of the web root. */
export const sitePaths = (sitePath: string) => ({
  root: sitePath,
  public: path.join(sitePath, 'public'),
  conf: path.join(sitePath, 'conf'),
  logs: path.join(sitePath, 'logs'),
  phpIni: path.join(sitePath, 'conf', 'php.ini'),
  fpmConf: path.join(sitePath, 'conf', 'php-fpm.conf'),
  prepend: path.join(sitePath, 'conf', 'wpdock-prepend.php'),
  loginToken: path.join(sitePath, 'conf', '.login-token'),
})

/** Per-site MySQL data lives outside the site folder (like Local), so copying a site folder never copies a live database. */
export const mysqlPaths = (siteId: string) => {
  const root = dataPath('mysql', siteId)
  return {
    root,
    data: path.join(root, 'data'),
    versionFile: path.join(root, 'VERSION'),
    clientCnf: path.join(root, 'client.cnf'),
    tmp: path.join(root, 'tmp'),
    socket: dataPath('run', `my-${shortHash(siteId)}.sock`),
  }
}
