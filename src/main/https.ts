import { X509Certificate } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isWin } from './platform'
import { CaddyService } from './services/caddy'
import { run, runOk } from './util/proc'

/** The CA's SHA-1 thumbprint, which is how Windows' certificate stores name a certificate. */
const thumbprint = (cert: string) => new X509Certificate(readFileSync(cert)).fingerprint.replace(/:/g, '')

/** True when the system trusts WP Dock's local certificate authority (so https:// sites show as secure). */
export async function isCaTrusted(): Promise<boolean> {
  const cert = CaddyService.rootCertPath()
  if (!existsSync(cert)) return false
  if (isWin) return (await run('certutil', ['-user', '-store', 'Root', thumbprint(cert)])).code === 0
  const res = await run('/usr/bin/security', ['verify-cert', '-c', cert, '-L', '-q'])
  return res.code === 0
}

/**
 * Add the local CA to the login keychain as a trusted root, for the current user only. macOS asks for
 * the user's password (or Touch ID) itself; WP Dock never sees it. Undo by deleting "WP Dock Local CA"
 * from Keychain Access.
 *
 * On Windows it goes into the current user's Trusted Root store, and Windows asks the user to confirm
 * (no password). Undo with certmgr.msc → Trusted Root Certification Authorities → WP Dock Local CA.
 */
export async function trustCa(): Promise<void> {
  const cert = CaddyService.rootCertPath()
  if (!existsSync(cert)) throw new Error('The local certificate authority has not been created yet; start a site first')
  if (isWin) {
    await runOk('certutil', ['-user', '-addstore', 'Root', cert])
    return
  }
  const keychain = path.join(os.homedir(), 'Library', 'Keychains', 'login.keychain-db')
  await runOk('/usr/bin/security', ['add-trusted-cert', '-r', 'trustRoot', '-p', 'ssl', '-k', keychain, cert])
}
