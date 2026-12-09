import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Site } from '../shared/types'
import { phpBin } from './catalog'
import { bin, dataPath, sitePaths } from './paths'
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
