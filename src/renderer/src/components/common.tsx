import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { AppState, Environment, TaskState, WebServer } from '../../../shared/types'

export const errMsg = (err: unknown) =>
  ((err as Error)?.message ?? String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

export function slugPreview(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'site'
  )
}

export function Modal({
  title,
  onClose,
  children,
  wide = false,
}: {
  title: string
  onClose(): void
  children: ReactNode
  wide?: boolean
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  )
}

function CopyIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="5" y="5" width="9" height="9" rx="2" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path
        d="M11 3.5V3a1 1 0 0 0-1-1H3a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
      />
    </svg>
  )
}

/** A small button that copies a value, and shows a tick for a moment. */
export function CopyButton({ value, label }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      className="icon-btn"
      title={copied ? 'Copied' : 'Copy'}
      aria-label={`Copy ${label ?? value}`}
      onClick={() => {
        void navigator.clipboard.writeText(value)
        setCopied(true)
        setTimeout(() => setCopied(false), 1200)
      }}
    >
      {copied ? '✓' : <CopyIcon />}
    </button>
  )
}

export function Copyable({ value, display, secret = false }: { value: string; display?: string; secret?: boolean }) {
  const [shown, setShown] = useState(!secret)
  return (
    <span className="copyable">
      <code title={shown ? value : undefined}>{shown ? (display ?? value) : '•'.repeat(10)}</code>
      {secret && (
        <button className="mini" onClick={() => setShown(!shown)}>
          {shown ? 'Hide' : 'Show'}
        </button>
      )}
      <CopyButton value={value} label={display ?? value} />
    </span>
  )
}

/** Scrolling output that stays on the newest line unless the user scrolls up to read. */
export function LogView({
  text,
  className = 'log',
  empty = 'Working…',
}: {
  text: string
  className?: string
  empty?: string
}) {
  const ref = useRef<HTMLPreElement>(null)
  const pinned = useRef(true)
  useEffect(() => {
    const el = ref.current
    if (el && pinned.current) el.scrollTop = el.scrollHeight
  }, [text])
  return (
    <pre
      ref={ref}
      className={className}
      onScroll={(e) => {
        const el = e.currentTarget
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
      }}
    >
      {text || empty}
    </pre>
  )
}

export function TaskCard({ task }: { task: TaskState }) {
  return (
    <section className={`card task ${task.status}`}>
      <div className="card-head">
        <h2>
          {task.title}
          {task.status === 'running' && <span className="spinner" />}
        </h2>
        {task.status !== 'running' && (
          <button className="mini" onClick={() => window.wpdock.dismissTask(task.id)}>
            Dismiss
          </button>
        )}
      </div>
      {task.progress !== undefined && (
        <div className="progress">
          <div style={{ width: `${Math.round(task.progress * 100)}%` }} />
        </div>
      )}
      {task.error && <div className="banner error">{task.error}</div>}
      <LogView text={task.lines.join('\n')} />
    </section>
  )
}

export function Toggle({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean
  onChange(v: boolean): void
  disabled?: boolean
  label: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={`toggle ${checked ? 'on' : ''}`}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span />
    </button>
  )
}

const optionLabel = (v: { version: string; full: string; installed: boolean }) =>
  `${v.full}${v.installed ? '' : '  ·  downloads on first use'}`

export interface EnvChoice {
  php: string
  mysql: string
  webServer: WebServer
}

/** PHP / MySQL / web server pickers shared by the create and import dialogs. */
export function EnvFields({
  env,
  value,
  onChange,
}: {
  env: Environment
  value: EnvChoice
  onChange(v: EnvChoice): void
}) {
  return (
    <div className="grid3">
      <label className="field">
        <span>Web server</span>
        <select
          value={value.webServer}
          onChange={(e) => onChange({ ...value, webServer: e.target.value as WebServer })}
        >
          {env.webServers.map((w) => (
            <option key={w.id} value={w.id} disabled={!w.available}>
              {w.label}
              {w.available ? '' : ' (not in this build)'}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>PHP</span>
        <select value={value.php} onChange={(e) => onChange({ ...value, php: e.target.value })}>
          {env.php.map((v) => (
            <option key={v.version} value={v.version}>
              {optionLabel(v)}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>MySQL</span>
        <select value={value.mysql} onChange={(e) => onChange({ ...value, mysql: e.target.value })}>
          {env.mysql.map((v) => (
            <option key={v.version} value={v.version}>
              {optionLabel(v)}
            </option>
          ))}
        </select>
      </label>
    </div>
  )
}

export const defaultEnv = (state: AppState): EnvChoice => ({ ...state.env.defaults })

export function formatBytes(b: number): string {
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(1)} GB`
  if (b >= 1024 ** 2) return `${(b / 1024 ** 2).toFixed(0)} MB`
  return `${Math.max(1, Math.round(b / 1024))} KB`
}

/** ".localhost", plus ":port" unless the router is on the standard port for the scheme. */
export const hostSuffix = (state: AppState, https = false) => {
  const port = https ? state.settings.ports.https : state.settings.ports.http
  return port === (https ? 443 : 80) ? '.localhost' : `.localhost:${port}`
}

export const siteUrl = (state: AppState, domain: string, https: boolean) => {
  const port = https ? state.settings.ports.https : state.settings.ports.http
  const omit = port === (https ? 443 : 80)
  return `${https ? 'https' : 'http'}://${domain}${omit ? '' : `:${port}`}`
}
