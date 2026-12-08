import { app } from 'electron'
import { existsSync, readdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Where the server binaries live: ./vendor in development, Contents/Resources/vendor when packaged. */
export function vendorDir(): string {
  return app.isPackaged ? path.join(process.resourcesPath, 'vendor') : path.join(app.getAppPath(), 'vendor')
}

/** ~/Library/Application Support/WP Dock */
export function dataDir(): string {
  return app.getPath('userData')
}

export const dataPath = (...parts: string[]): string => path.join(dataDir(), ...parts)

export const defaultSitesRoot = (): string => path.join(os.homedir(), 'WP Dock Sites')

export const bin = {
  php: (version: string) => path.join(vendorDir(), 'php', version, 'php'),
  phpFpm: (version: string) => path.join(vendorDir(), 'php', version, 'php-fpm'),
  mysqlBase: () => path.join(vendorDir(), 'mysql'),
  mysqld: () => path.join(vendorDir(), 'mysql', 'bin', 'mysqld'),
  mysql: () => path.join(vendorDir(), 'mysql', 'bin', 'mysql'),
  mysqlBinDir: () => path.join(vendorDir(), 'mysql', 'bin'),
  caddy: () => path.join(vendorDir(), 'caddy', 'caddy'),
  mailpit: () => path.join(vendorDir(), 'mailpit', 'mailpit'),
  wpCli: () => path.join(vendorDir(), 'wp-cli', 'wp-cli.phar'),
  adminer: () => path.join(vendorDir(), 'adminer', 'adminer.php'),
}

/** PHP versions present in vendor/php/<major.minor>, newest first. */
export function installedPhpVersions(): string[] {
  const dir = path.join(vendorDir(), 'php')
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((v) => /^\d+\.\d+$/.test(v) && existsSync(path.join(dir, v, 'php-fpm')))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
}

/** Binaries the app can't run without; shown in the UI with a pointer to `npm run fetch-binaries`. */
export function missingBinaries(): string[] {
  const missing: string[] = []
  if (installedPhpVersions().length === 0) missing.push('php')
  if (!existsSync(bin.mysqld())) missing.push('mysql')
  if (!existsSync(bin.caddy())) missing.push('caddy')
  if (!existsSync(bin.mailpit())) missing.push('mailpit')
  if (!existsSync(bin.wpCli())) missing.push('wp-cli')
  return missing
}

/** Site layout helpers. */
export const sitePaths = (sitePath: string) => ({
  root: sitePath,
  public: path.join(sitePath, 'public'),
  conf: path.join(sitePath, 'conf'),
  logs: path.join(sitePath, 'logs'),
  phpIni: path.join(sitePath, 'conf', 'php.ini'),
  fpmConf: path.join(sitePath, 'conf', 'php-fpm.conf'),
  loginToken: path.join(sitePath, 'conf', '.login-token'),
})
