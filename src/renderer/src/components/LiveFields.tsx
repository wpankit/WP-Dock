import { useState } from 'react'
import type { LiveConnection, LiveInfo } from '../../../shared/types'
import { errMsg, formatBytes } from './common'

/** The connection form as typed (the port as text). */
export interface LiveDraft {
  ssh: string
  port: string
  path: string
  identityFile: string
}

export const liveDraft = (c?: LiveConnection): LiveDraft => ({
  ssh: c?.ssh ?? '',
  port: c?.port ? String(c.port) : '',
  path: c?.path ?? '',
  identityFile: c?.identityFile ?? '',
})

export const toConnection = (d: LiveDraft): LiveConnection => ({
  ssh: d.ssh.trim(),
  path: d.path.trim(),
  ...(d.port.trim() ? { port: Number(d.port.trim()) } : {}),
  ...(d.identityFile.trim() ? { identityFile: d.identityFile.trim() } : {}),
})

/** "example.com · WordPress 6.9 · PHP 8.2 · 1.2 GB (uploads 900 MB)" */
export function liveSummary(i: LiveInfo): string {
  const size =
    i.bytes !== null
      ? `${formatBytes(i.bytes)}${i.uploadsBytes ? ` (uploads ${formatBytes(i.uploadsBytes)})` : ''}`
      : ''
  return [
    i.homeUrl.replace(/^https?:\/\//, ''),
    i.wpVersion && `WordPress ${i.wpVersion}`,
    i.phpVersion && `PHP ${i.phpVersion}`,
    size,
  ]
    .filter(Boolean)
    .join(' · ')
}

const base = (p: string) => p.split('/').pop()

/**
 * SSH address, port, WordPress folder and key, plus Check connection. `info` is the last successful
 * check; any edit clears it, so a pull always uses a connection that was just checked.
 */
export function LiveFields({
  value,
  onChange,
  info,
  onChecked,
  disabled,
}: {
  value: LiveDraft
  onChange(v: LiveDraft): void
  info: LiveInfo | null
  onChecked(info: LiveInfo | null): void
  disabled?: boolean
}) {
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const set = (k: keyof LiveDraft, v: string) => {
    onChange({ ...value, [k]: v })
    onChecked(null)
    setError(null)
  }
  const check = async () => {
    setChecking(true)
    setError(null)
    try {
      onChecked(await window.wpdock.inspectLive(toConnection(value)))
    } catch (err) {
      setError(errMsg(err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
      onChecked(null)
    } finally {
      setChecking(false)
    }
  }
  const pickKey = async () => {
    const file = await window.wpdock.pickFile('key')
    if (file) set('identityFile', file)
  }

  return (
    <>
      <div className="grid-ssh">
        <label className="field">
          <span>SSH address</span>
          <input
            autoFocus
            value={value.ssh}
            placeholder="user@example.com"
            spellCheck={false}
            disabled={disabled}
            onChange={(e) => set('ssh', e.target.value)}
          />
        </label>
        <label className="field">
          <span>Port</span>
          <input
            value={value.port}
            placeholder="22"
            inputMode="numeric"
            disabled={disabled}
            onChange={(e) => set('port', e.target.value.replace(/\D/g, ''))}
          />
        </label>
      </div>
      <label className="field">
        <span>WordPress folder on the server</span>
        <input
          value={value.path}
          placeholder="/var/www/html"
          spellCheck={false}
          disabled={disabled}
          onChange={(e) => set('path', e.target.value)}
        />
      </label>
      <div className="field">
        <span>SSH key</span>
        <div className="row">
          <button type="button" className="file-pick" disabled={disabled} onClick={pickKey}>
            {value.identityFile ? base(value.identityFile) : 'Your usual keys (ssh-agent and ~/.ssh)'}
          </button>
          {value.identityFile && (
            <button type="button" className="btn small" disabled={disabled} onClick={() => set('identityFile', '')}>
              Use usual keys
            </button>
          )}
        </div>
        <small>
          WP Dock signs in the way ssh does in Terminal, with a key, never a password. It only reads from the server.
        </small>
      </div>
      <div className="live-check">
        <button
          type="button"
          className="btn"
          disabled={checking || disabled || !value.ssh.trim() || !value.path.trim()}
          onClick={check}
        >
          {checking ? 'Checking…' : 'Check connection'}
        </button>
        {info && (
          <span>
            <strong>✓ {liveSummary(info)}</strong>
            <small>
              Database through {info.dbVia === 'wp-cli' ? 'WP-CLI' : 'mysqldump'}, files through {info.filesVia}
            </small>
          </span>
        )}
      </div>
      {error && <div className="banner error">{error}</div>}
    </>
  )
}
