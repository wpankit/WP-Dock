import { bin, dataPath } from '../paths'
import { ManagedProcess, findFreePort, isPortFree, waitForPort } from '../util/proc'

/** Mailpit catches every email PHP sends (via sendmail_path) so nothing leaves the machine. */
export class MailpitService {
  private proc: ManagedProcess

  /**
   * @param smtpPort, uiPort the ports in settings. If another app has one, Mailpit takes the next free
   *   port instead (not one in `reserved()`), since nobody types these ports.
   */
  constructor(
    public smtpPort: number,
    public uiPort: number,
    runDir: string,
    private reserved: () => Set<number> = () => new Set(),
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
    const free = async (port: number, other: number) =>
      (await isPortFree(port)) ? port : findFreePort(port + 1, new Set([...this.reserved(), other]))
    this.smtpPort = await free(this.smtpPort, this.uiPort)
    this.uiPort = await free(this.uiPort, this.smtpPort)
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
