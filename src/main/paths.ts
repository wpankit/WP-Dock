import { app } from 'electron'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Where the bundled binaries live: ./vendor in development, Contents/Resources/vendor when packaged. */
export function vendorDir(): string {
  return app.isPackaged ? path.join(process.resourcesPath, 'vendor') : path.join(app.getAppPath(), 'vendor')
}

/** ~/Library/Application Support/WP Dock */
export function dataDir(): string {
  return app.getPath('userData')
}

export const dataPath = (...parts: string[]): string => path.join(dataDir(), ...parts)

export const defaultSitesRoot = (): string => path.join(os.homedir(), 'WP Dock Sites')

/** Short stable hash, for names that must stay short (unix socket paths are limited to 104 bytes). */
export const shortHash = (s: string): string => createHash('sha1').update(s).digest('hex').slice(0, 10)

/** Versionless tools. PHP and MySQL are versioned and resolved through catalog.ts. */
export const bin = {
  caddy: () => path.join(vendorDir(), 'caddy', 'caddy'),
  mailpit: () => path.join(vendorDir(), 'mailpit', 'mailpit'),
  wpCli: () => path.join(vendorDir(), 'wp-cli', 'wp-cli.phar'),
  adminer: () => path.join(vendorDir(), 'adminer', 'adminer.php'),
  nginxDir: () => path.join(vendorDir(), 'nginx'),
  nginx: () => path.join(vendorDir(), 'nginx', 'nginx'),
  apacheDir: () => path.join(vendorDir(), 'apache'),
  httpd: () => path.join(vendorDir(), 'apache', 'bin', 'httpd'),
  xdebug: (phpMinor: string) => path.join(vendorDir(), 'xdebug', phpMinor, 'xdebug.so'),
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
