import { useEffect, useState } from 'react'
import { ALTERNATE_WEB_PORTS, STANDARD_WEB_PORTS, webPortsMode, webPortsProblem } from '../../../shared/ports'
import type { AppState, McpInfo, WebPortsMode } from '../../../shared/types'
import { CopyButton, Modal, Toggle, errMsg } from './common'
import { ago } from './PluginsTab'
import { MENU_BAR, TERMINAL, THIS_COMPUTER, isWin } from '../platform'

const OPTIONS: Array<{ mode: WebPortsMode; title: string; detail: string }> = [
  {
    mode: 'standard',
    title: 'Standard ports (80 and 443)',
    detail: 'Addresses without a port. Only one app can use these ports, so quit Local while WP Dock runs.',
  },
  {
    mode: 'alternate',
    title: 'Alternate ports (8880 and 8443)',
    detail: 'Runs next to Local, which keeps ports 80 and 443.',
  },
  {
    mode: 'custom',
    title: 'Custom ports',
    detail: 'For when another app already uses 8880 or 8443. Any free ports from 1024 to 65535.',
  },
]

export function SettingsDialog({ state, onClose }: { state: AppState; onClose(): void }) {
  const { http, https } = state.settings.ports
  const current = webPortsMode({ http, https })
  const [mode, setMode] = useState<WebPortsMode>(current)
  // The custom fields start from the ports in use when those are custom, otherwise from the alternate pair.
  const start = current === 'custom' ? { http, https } : ALTERNATE_WEB_PORTS
  const [custom, setCustom] = useState({ http: String(start.http), https: String(start.https) })
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const running = state.sites.filter((s) => state.runtime[s.id]?.status === 'running').length

  const target =
    mode === 'standard'
      ? STANDARD_WEB_PORTS
      : mode === 'alternate'
        ? ALTERNATE_WEB_PORTS
        : { http: Number(custom.http.trim() || NaN), https: Number(custom.https.trim() || NaN) }
  const problem = mode === 'custom' ? webPortsProblem(target) : null
  const changed = target.http !== http || target.https !== https
  const example = (o: WebPortsMode) => {
    const port = o === 'standard' ? 80 : o === 'alternate' ? ALTERNATE_WEB_PORTS.http : custom.http.trim() || '…'
    return `http://my-site.localhost${port === 80 ? '' : `:${port}`}`
  }

  return (
    <Modal title="Settings" onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          if (!changed || problem || saving) return
          setSaving(true)
          setError(null)
          try {
            await window.wpdock.setWebPorts({ http: target.http, https: target.https })
            onClose()
          } catch (err) {
            setError(errMsg(err))
            setSaving(false)
          }
        }}
      >
        <fieldset className="choice-list">
          <legend>Web ports</legend>
          {OPTIONS.map((o) => (
            <label key={o.mode} className={`choice ${mode === o.mode ? 'selected' : ''}`}>
              <input
                type="radio"
                name="ports"
                checked={mode === o.mode}
                onChange={() => {
                  setMode(o.mode)
                  setError(null)
                }}
              />
              <span>
                <strong>{o.title}</strong>
                <code>{example(o.mode)}</code>
                <small>{o.detail}</small>
                {o.mode === 'custom' && mode === 'custom' && (
                  <>
                    <span className="port-fields">
                      {(['http', 'https'] as const).map((k) => (
                        <span key={k} className="port-field">
                          <span>{k.toUpperCase()}</span>
                          <input
                            type="number"
                            inputMode="numeric"
                            min={1024}
                            max={65535}
                            aria-label={`${k.toUpperCase()} port`}
                            value={custom[k]}
                            onChange={(e) => {
                              setCustom({ ...custom, [k]: e.target.value })
                              setError(null)
                            }}
                          />
                        </span>
                      ))}
                    </span>
                    {problem && <small className="port-problem">{problem}</small>}
                  </>
                )}
              </span>
            </label>
          ))}
        </fieldset>
        {changed && (
          <div className="ports-apply">
            <p className="hint">
              Each site’s stored URLs are updated the next time it starts.
              {running ? ` The ${running} running site${running > 1 ? 's restart' : ' restarts'} now.` : ''}
            </p>
            <button className="btn primary small" disabled={saving || !!problem}>
              {saving ? 'Switching…' : 'Switch ports'}
            </button>
          </div>
        )}
        {error && <div className="banner error">{error}</div>}
      </form>
      <MenuBarSettings state={state} />
      <UpdateSettings state={state} />
      <AiTools />
      <div className="modal-actions">
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  )
}

const DESKTOP_STATUS: Record<McpInfo['claudeDesktop'], string> = {
  'not-installed': `Claude Desktop isn’t installed on ${THIS_COMPUTER}.`,
  'not-added': 'Not connected yet.',
  added: `Connected. If Claude was open, quit it${isWin ? '' : ' (⌘Q)'} and open it again.`,
  outdated: 'Set up, but pointing at another copy of WP Dock. Update it.',
  unreadable: 'Its settings file isn’t valid JSON, so WP Dock won’t touch it.',
}

const CODE_STATUS: Record<McpInfo['claudeCode']['state'], string> = {
  'not-installed': `Claude Code isn’t installed on ${THIS_COMPUTER} (see claude.com/claude-code).`,
  'not-added': 'Not connected yet.',
  added: 'Connected in every folder. Start a new Claude Code session to use it.',
  outdated: 'Set up, but pointing at another copy of WP Dock or somewhere else. Update it.',
  unreadable: 'Its settings file, ~/.claude.json, isn’t valid JSON, so WP Dock won’t touch it.',
}

/** A text button that copies a value, for things too long to show (a JSON block). */
function CopyTextButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      className="btn small"
      onClick={() => {
        void navigator.clipboard.writeText(value)
        setCopied(true)
        setTimeout(() => setCopied(false), 1500)
      }}
    >
      {copied ? 'Copied' : label}
    </button>
  )
}

/** Settings → Menu bar: WP Dock's icon in the macOS menu bar (Windows notification area), and whether closing the window quits. */
function MenuBarSettings({ state }: { state: AppState }) {
  const { menuBar, keepRunningInMenuBar } = state.settings
  const [error, setError] = useState<string | null>(null)
  const save = (show: boolean, keepRunning: boolean) => {
    setError(null)
    window.wpdock.setMenuBar({ show, keepRunning }).catch((err) => setError(errMsg(err)))
  }
  return (
    <section className="ai-tools">
      <div className="ai-head">
        <div>
          <strong>{isWin ? 'Notification area' : 'Menu bar'}</strong>
          <small>Start and stop sites, and open them or WP Admin, from WP Dock’s icon in the {MENU_BAR}.</small>
        </div>
        <Toggle checked={menuBar} label={`Show in ${MENU_BAR}`} onChange={(on) => save(on, keepRunningInMenuBar)} />
      </div>
      {menuBar && (
        <div className="ai-head">
          <div>
            <strong>Keep running when the window is closed</strong>
            <small>
              Closing the window leaves WP Dock and your running sites in the {MENU_BAR}. Quit from its icon there
              {isWin ? ' or with File → Quit.' : ' or with ⌘Q.'}
            </small>
          </div>
          <Toggle
            checked={keepRunningInMenuBar}
            label={`Keep running in the ${MENU_BAR}`}
            onChange={(on) => save(true, on)}
          />
        </div>
      )}
      {error && <div className="banner error">{error}</div>}
    </section>
  )
}

/** Settings → Check for updates: the daily check for a newer WP Dock, and Check now. */
function UpdateSettings({ state }: { state: AppState }) {
  const api = window.wpdock
  const { current, available, checkedAt, error: failed } = state.appUpdate
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (err) {
      setError(errMsg(err))
    } finally {
      setBusy(false)
    }
  }
  const status = busy
    ? 'Checking…'
    : available
      ? `WP Dock ${available.version} is available. You have ${current}.`
      : failed
        ? `The last check didn’t work: ${failed}`
        : checkedAt
          ? `You have the newest version, ${current}. Checked ${ago(checkedAt)}.`
          : `You have WP Dock ${current}.`
  return (
    <section className="ai-tools">
      <div className="ai-head">
        <div>
          <strong>Check for updates</strong>
          <small>
            Once a day, WP Dock asks GitHub whether a newer version is out, and tells you in the sidebar. It doesn’t
            download or install anything by itself.
          </small>
        </div>
        <Toggle
          checked={state.settings.updateCheck}
          disabled={busy}
          label="Check for updates"
          onChange={(on) => void act(() => api.setUpdateCheck(on))}
        />
      </div>
      <div className="ai-row">
        <div>
          <small>{status}</small>
        </div>
        {available ? (
          <button type="button" className="btn small" onClick={() => window.open(available.url)}>
            Download…
          </button>
        ) : (
          <button type="button" className="btn small" disabled={busy} onClick={() => void act(api.checkForUpdates)}>
            Check now
          </button>
        )}
      </div>
      {error && <div className="banner error">{error}</div>}
    </section>
  )
}

/** Settings → AI tools: the MCP connection for Claude Desktop, Claude Code and other MCP apps. */
function AiTools() {
  const api = window.wpdock
  const [info, setInfo] = useState<McpInfo | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    void api.mcpInfo().then(setInfo)
  }, [api])
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (err) {
      setError(errMsg(err))
    } finally {
      setInfo(await api.mcpInfo())
      setBusy(false)
    }
  }
  if (!info) return null
  const desktop = info.claudeDesktop
  const code = info.claudeCode
  const codeNeedsFix = code.brokenFolders.length > 0
  const codeButton =
    code.cli &&
    code.state !== 'unreadable' &&
    code.state !== 'not-installed' &&
    (code.state !== 'added' || codeNeedsFix)
  const codeLabel = code.state === 'not-added' ? 'Connect' : code.state === 'added' ? 'Fix' : 'Update'
  return (
    <section className="ai-tools">
      <div className="ai-head">
        <div>
          <strong>AI tools</strong>
          <small>
            Let Claude Desktop, Claude Code and other MCP apps list, start and stop your sites, run WP-CLI, read logs
            and query databases (read-only). They can’t delete sites, and every request is logged.
          </small>
        </div>
        <Toggle
          checked={info.enabled}
          disabled={busy}
          label="Allow AI tools"
          onChange={(on) => void act(() => api.setAiAccess(on))}
        />
      </div>
      {info.enabled && (
        <>
          {info.locationProblem && <div className="banner">{info.locationProblem}</div>}
          <div className="ai-row">
            <div>
              <strong>Claude Desktop</strong>
              <small>For chats in the Claude app. {DESKTOP_STATUS[desktop]}</small>
            </div>
            {(desktop === 'not-added' || desktop === 'outdated') && (
              <button
                type="button"
                className="btn small"
                disabled={busy}
                onClick={() => void act(() => api.addToClaudeDesktop())}
              >
                {desktop === 'outdated' ? 'Update' : 'Connect'}
              </button>
            )}
          </div>
          <div className="ai-block">
            <div className="ai-row">
              <div>
                <strong>Claude Code</strong>
                <small>
                  For Claude Code in {TERMINAL} and the Code tab in the Claude app. {CODE_STATUS[code.state]}
                </small>
              </div>
              {codeButton && (
                <button
                  type="button"
                  className="btn small"
                  disabled={busy}
                  onClick={() => void act(() => api.connectClaudeCode())}
                >
                  {codeLabel}
                </button>
              )}
            </div>
            {!code.cli && code.state !== 'not-installed' && code.state !== 'added' && (
              <small>
                WP Dock can’t find the claude command, so it can’t connect it for you. Install Claude Code
                (claude.com/claude-code) and open Settings again, or paste the command below into {TERMINAL}.
              </small>
            )}
            {codeNeedsFix && (
              <div className="banner">
                Claude Code also has a “wp-dock” entry just for {code.brokenFolders.join(', ')} that doesn’t start WP
                Dock, and in {code.brokenFolders.length === 1 ? 'that folder' : 'those folders'} it wins over the one
                for every folder.{' '}
                {codeButton
                  ? `${codeLabel} removes it.`
                  : `To remove it, go to that folder in ${TERMINAL} and run: claude mcp remove wp-dock --scope local`}
              </div>
            )}
            {code.state !== 'not-installed' && code.state !== 'added' && (
              <>
                <small>
                  {code.cli
                    ? `Or paste this into ${TERMINAL} as one line:`
                    : `Paste this into ${TERMINAL} as one line:`}
                </small>
                <div className="command-box">
                  <code>{info.claudeCodeCommand}</code>
                  <CopyButton value={info.claudeCodeCommand} label="the Claude Code command" />
                </div>
              </>
            )}
          </div>
          <div className="ai-row">
            <div>
              <strong>Other MCP apps</strong>
              <small>For Cursor, VS Code, Windsurf and others: paste this into the app’s MCP settings.</small>
            </div>
            <CopyTextButton value={info.otherAppsJson} label="Copy JSON" />
          </div>
          <div className="ai-row">
            <div>
              <strong>Check that it works</strong>
              <small>Ask Claude: “List my WP Dock sites.” Every request it sends shows in the activity log.</small>
            </div>
            <button type="button" className="btn small" onClick={() => void api.revealPath(info.logFile)}>
              Show the activity log
            </button>
          </div>
        </>
      )}
      {info.enabled && !info.running && (
        <div className="banner error">The connection for AI tools couldn’t start; see the app log.</div>
      )}
      {error && <div className="banner error">{error}</div>}
    </section>
  )
}
