import { bin, dataPath } from '../paths'
import { ManagedProcess, isPortFree, waitForPort } from '../util/proc'

/** Mailpit catches every email PHP sends (via sendmail_path) so nothing leaves the machine. */
export class MailpitService {
  private proc: ManagedProcess

  constructor(
    readonly smtpPort: number,
    readonly uiPort: number,
    runDir: string,
  ) {
    this.proc = new ManagedProcess('mailpit', runDir, dataPath('logs', 'mailpit.log'))
  }

  get running() {
    return this.proc.running
  }

  get uiUrl() {
    return `http://127.0.0.1:${this.uiPort}`
  }

  onExit(fn: (code: number | null) => void) {
    this.proc.onExit(fn)
  }

  /** Value for php.ini's sendmail_path; quoted for /bin/sh because the app path may contain spaces. */
  sendmailPath(): string {
    return `'${bin.mailpit()}' sendmail -S 127.0.0.1:${this.smtpPort}`
  }

  async start(): Promise<void> {
    if (this.running) return
    for (const port of [this.smtpPort, this.uiPort]) {
      if (!(await isPortFree(port))) throw new Error(`Port ${port} is already in use`)
    }
    this.proc.start(bin.mailpit(), [
      '--smtp',
      `127.0.0.1:${this.smtpPort}`,
      '--listen',
      `127.0.0.1:${this.uiPort}`,
      '--database',
      dataPath('mailpit.db'),
      '--smtp-auth-accept-any',
      '--smtp-auth-allow-insecure',
    ])
    await waitForPort(this.uiPort, 15000, () => this.proc.running)
  }

  async stop(): Promise<void> {
    await this.proc.stop(5000)
  }
}
