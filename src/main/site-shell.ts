import { spawn } from 'node:child_process'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Site } from '../shared/types'
import { phpBin } from './catalog'
import { bin, dataPath, sitePaths } from './paths'
import { exe, isWin, withPath } from './platform'
import { windowsIniEnv } from './services/php'
import { run } from './util/proc'

/** Single-quote for /bin/sh and zsh. */
const sq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

function writeExec(file: string, body: string) {
  writeFileSync(file, body)
  chmodSync(file, 0o755)
}

/**
 * Opens Terminal in the site's WordPress folder with that site's PHP, WP-CLI and the MySQL client
 * first on PATH. A per-site ZDOTDIR loads the user's own zsh config first and then prepends our
 * bin folder, so Homebrew's php (or Local's) can't shadow the site's PHP.
 */
export async function openSiteShell(site: Site, mysqlBinDir: string, mysqlClientCnf: string): Promise<void> {
  if (isWin) return openWindowsShell(site, mysqlBinDir, mysqlClientCnf)
  const p = sitePaths(site.path)
  const dir = dataPath('shells', site.id)
  const binDir = path.join(dir, 'bin')
  mkdirSync(binDir, { recursive: true })

  const php = phpBin(site.php)
  writeExec(path.join(binDir, 'php'), `#!/bin/sh\nexec ${sq(php)} -c ${sq(p.phpIni)} "$@"\n`)
  writeExec(
    path.join(binDir, 'wp'),
    `#!/bin/sh\nexec ${sq(php)} -c ${sq(p.phpIni)} -d memory_limit=1024M ${sq(bin.wpCli())} "$@"\n`,
  )
  // Use our credentials unless the caller manages its own (WP-CLI's `wp db` passes --no-defaults).
  for (const tool of ['mysql', 'mysqldump']) {
    const real = path.join(mysqlBinDir, tool)
    writeExec(
      path.join(binDir, tool),
      `#!/bin/sh\ncase "$1" in --no-defaults|--defaults-file=*|--defaults-extra-file=*) exec ${sq(real)} "$@";; esac\n` +
        `exec ${sq(real)} --defaults-extra-file=${sq(mysqlClientCnf)} "$@"\n`,
    )
  }

  writeFileSync(path.join(dir, '.zshenv'), `[ -f "$HOME/.zshenv" ] && source "$HOME/.zshenv"\n`)
  writeFileSync(path.join(dir, '.zprofile'), `[ -f "$HOME/.zprofile" ] && source "$HOME/.zprofile"\n`)
  writeFileSync(
    path.join(dir, '.zshrc'),
    [
      'ZDOTDIR="$HOME"',
      '[ -f "$HOME/.zshrc" ] && source "$HOME/.zshrc"',
      `export PATH=${sq(binDir)}:${sq(mysqlBinDir)}:"$PATH"`,
      `export WP_CLI_CACHE_DIR=${sq(dataPath('cache', 'wp-cli'))}`,
      `cd ${sq(p.public)}`,
      `print -P "%F{cyan}WP Dock%f shell for %B${site.name.replace(/[%"`$\\]/g, '')}%b  (PHP ${site.php}, MySQL ${site.mysql}, WP-CLI)"`,
      '',
    ].join('\n'),
  )
  const launcher = path.join(dir, 'open-shell.command')
  writeExec(
    launcher,
    `#!/bin/zsh\nclear\nexport WPDOCK_SITE=${sq(site.id)}\nexport ZDOTDIR=${sq(dir)}\nexec /bin/zsh -l -i\n`,
  )
  await run('open', ['-a', 'Terminal', launcher])
}

/**
 * A double-quoted argument inside a .cmd file. Windows paths never contain double quotes, and & | < > ^
 * are plain text inside them, but a batch file expands %…% even there, so % is doubled.
 */
const dq = (s: string) => `"${s.replace(/%/g, '%%')}"`

/**
 * Windows: a Command Prompt window in the site's WordPress folder, with .cmd wrappers for php, wp, mysql
 * and mysqldump first on PATH (so another PHP on PATH can't shadow the site's).
 */
function openWindowsShell(site: Site, mysqlBinDir: string, mysqlClientCnf: string): void {
  const p = sitePaths(site.path)
  const dir = dataPath('shells', site.id)
  const binDir = path.join(dir, 'bin')
  mkdirSync(binDir, { recursive: true })
  const php = phpBin(site.php)
  writeFileSync(path.join(binDir, 'php.cmd'), `@${dq(php)} -c ${dq(p.phpIni)} %*\r\n`)
  writeFileSync(
    path.join(binDir, 'wp.cmd'),
    `@${dq(php)} -c ${dq(p.phpIni)} -d memory_limit=1024M ${dq(bin.wpCli())} %*\r\n`,
  )
  for (const tool of ['mysql', 'mysqldump']) {
    const real = path.join(mysqlBinDir, exe(tool))
    writeFileSync(path.join(binDir, `${tool}.cmd`), `@${dq(real)} --defaults-extra-file=${dq(mysqlClientCnf)} %*\r\n`)
  }
  const name = site.name.replace(/[&|<>^%"]/g, '')
  const init = path.join(dir, 'open-shell.cmd')
  writeFileSync(
    init,
    [
      '@echo off',
      `title WP Dock: ${name}`,
      `echo WP Dock shell for ${name}  (PHP ${site.php}, MySQL ${site.mysql}, WP-CLI)`,
      '',
    ].join('\r\n'),
  )
  const env = {
    ...withPath(process.env, [binDir, mysqlBinDir]),
    ...windowsIniEnv(p.phpIni),
    WPDOCK_SITE: site.id,
    WP_CLI_CACHE_DIR: dataPath('cache', 'wp-cli'),
  }
  // detached gives cmd.exe a console window of its own.
  spawn('cmd.exe', ['/k', 'call', init], { cwd: p.public, env, detached: true, stdio: 'ignore' }).unref()
}
