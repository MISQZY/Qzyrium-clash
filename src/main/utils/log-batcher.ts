import type { LogEntry } from '@shared/types'
import { LogBuffer } from '@shared/log-buffer'

/** Bound both the number and bytes of queued IPC records. Disk logging is independent. */
export class LogBatcher {
  private buffer = new LogBuffer(500)
  private bytes = 0
  private timer?: ReturnType<typeof setTimeout>
  private paused = false
  constructor(private send: (entries: LogEntry[]) => void) {}
  push(entry: LogEntry): void {
    const bytes = Buffer.byteLength(entry.payload, 'utf8')
    if (bytes > 2 * 1024 * 1024) return
    if (this.bytes + bytes > 2 * 1024 * 1024) { this.buffer.clear(); this.bytes = 0 }
    this.buffer.push(entry)
    this.bytes += bytes
    if (!this.paused) this.timer ??= setTimeout(() => this.flush(), 100)
  }
  setPaused(paused: boolean): void {
    if (paused === this.paused) return
    this.paused = paused
    if (paused) {
      clearTimeout(this.timer)
      this.timer = undefined
    } else {
      this.flush()
    }
  }
  flush(): void {
    if (this.paused) return
    clearTimeout(this.timer)
    this.timer = undefined
    const entries = this.buffer.snapshot()
    this.buffer.clear()
    this.bytes = 0
    if (entries.length) this.send(entries)
  }
  clear(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.buffer.clear()
    this.bytes = 0
  }
}
