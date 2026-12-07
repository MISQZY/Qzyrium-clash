import type { LogEntry } from './types'

interface RecordEntry { sequence: number; entry: LogEntry; bytes: number }
export type LogSource = 'app' | 'mihomo'

class Ring {
  private items = new Map<number, RecordEntry>()
  private oldest = this.items.values()
  private bytes = 0
  private cachedEntries?: readonly LogEntry[]
  constructor(private limit: number, private byteLimit: number) {}
  push(item: RecordEntry): void {
    if (item.bytes > this.byteLimit) return
    this.cachedEntries = undefined
    this.items.set(item.sequence, item)
    this.bytes += item.bytes
    while (this.items.size > this.limit || this.bytes > this.byteLimit) {
      const oldest = this.oldest.next().value!
      this.items.delete(oldest.sequence)
      this.bytes -= oldest.bytes
    }
  }
  values(): IterableIterator<RecordEntry> { return this.items.values() }
  snapshot(): readonly LogEntry[] {
    return this.cachedEntries ??= Array.from(this.items.values(), record => record.entry)
  }
}

/** Each source keeps its own bounded history. */
export class LogBuffer {
  private sequence = 0
  private sources: Record<LogSource, Ring>
  revision = 0
  constructor(private limit = 300, private byteLimit = Infinity) {
    this.sources = { app: new Ring(limit, byteLimit), mihomo: new Ring(limit, byteLimit) }
  }
  push(entry: LogEntry, bytes = 0): void {
    this.sources[entry.source ?? 'app'].push({ sequence: this.sequence++, entry, bytes })
    this.revision++
  }
  snapshot(): LogEntry[] {
    return this.records().map(record => record.entry)
  }
  sourceSnapshot(source: LogSource): readonly LogEntry[] {
    return this.sources[source].snapshot()
  }
  private records(): RecordEntry[] {
    return [...this.sources.app.values(), ...this.sources.mihomo.values()].sort((a, b) => a.sequence - b.sequence)
  }
  resize(limit: number): void {
    if (limit === this.limit) return
    const records = this.records()
    this.limit = limit
    this.clear()
    for (const record of records) this.sources[record.entry.source ?? 'app'].push(record)
  }
  clear(source?: LogSource): void {
    if (source) this.sources[source] = new Ring(this.limit, this.byteLimit)
    else this.sources = { app: new Ring(this.limit, this.byteLimit), mihomo: new Ring(this.limit, this.byteLimit) }
    this.revision++
  }
}
