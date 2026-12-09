import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CaddyService } from './services/caddy'
import { run, runOk } from './util/proc'

/** True when macOS trusts WP Dock's local certificate authority (so https:// sites show as secure). */
export async function isCaTrusted(): Promise<boolean> {
  const cert = CaddyService.rootCertPath()
  if (!existsSync(cert)) return false
  const res = await run('/usr/bin/security', ['verify-cert', '-c', cert, '-L', '-q'])
  return res.code === 0
}

/**
 * Add the local CA to the login keychain as a trusted root, for the current user only. macOS asks for
 * the user's password (or Touch ID) itself; WP Dock never sees it. Undo by deleting "WP Dock Local CA"
 * from Keychain Access.
 */
export async function trustCa(): Promise<void> {
  const cert = CaddyService.rootCertPath()
  if (!existsSync(cert)) throw new Error('The local certificate authority has not been created yet; start a site first')
  const keychain = path.join(os.homedir(), 'Library', 'Keychains', 'login.keychain-db')
  await runOk('/usr/bin/security', ['add-trusted-cert', '-r', 'trustRoot', '-p', 'ssl', '-k', keychain, cert])
}
