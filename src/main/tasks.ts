import { randomBytes } from 'node:crypto'
import type { TaskState } from '../shared/types'

/** A long-running job shown in the UI with a live log and optional progress bar. */
export class Task {
  constructor(
    readonly state: TaskState,
    private readonly changed: () => void,
  ) {}
  get id() {
    return this.state.id
  }
  log = (line: string) => {
    this.state.lines.push(line)
    if (this.state.lines.length > 400) this.state.lines.splice(0, this.state.lines.length - 400)
    this.changed()
  }
  progress = (fraction: number | undefined) => {
    this.state.progress = fraction
    this.changed()
  }
  done() {
    this.state.status = 'done'
    this.state.progress = undefined
    this.changed()
  }
  fail(err: unknown) {
    this.state.status = 'error'
    this.state.error = err instanceof Error ? err.message : String(err)
    this.state.progress = undefined
    this.log(`Error: ${this.state.error}`)
  }
}

export class TaskList {
  items: TaskState[] = []

  constructor(private readonly changed: () => void) {}

  create(siteId: string, title: string): Task {
    const state: TaskState = {
      id: randomBytes(6).toString('hex'),
      siteId,
      title,
      status: 'running',
      lines: [],
      startedAt: Date.now(),
    }
    // One finished task per site is enough history.
    this.items = [...this.items.filter((t) => t.siteId !== siteId || t.status === 'running'), state]
    this.changed()
    return new Task(state, this.changed)
  }

  dismiss(id: string) {
    this.items = this.items.filter((t) => t.id !== id)
    this.changed()
  }

  forSite(siteId: string) {
    this.items = this.items.filter((t) => t.siteId !== siteId)
    this.changed()
  }

  /** Run `fn` as a task; failures are recorded on the task and rethrown. */
  async run<T>(siteId: string, title: string, fn: (task: Task) => Promise<T>): Promise<T> {
    const task = this.create(siteId, title)
    try {
      const result = await fn(task)
      task.done()
      return result
    } catch (err) {
      task.fail(err)
      throw err
    }
  }
}
