import type { LogEntry } from '@shared/types'
import { cleanLogMessage, normalizeLogLevel } from '@shared/logs'

type ConnectionPart = 'source' | 'arrow' | 'destination' | 'rule' | 'proxy' | 'node'

interface LogMessagePart {
  text: string
  kind?: ConnectionPart
}

export interface PresentedLog {
  id: string
  time: string
  level: ReturnType<typeof normalizeLogLevel>
  message: string
  parts?: LogMessagePart[]
  searchText: string
}

const ROUTED_CONNECTION = /^\[(?:TCP|UDP)\] (?<source>(?:mihomo|(?:\[[^\]\s]+\]|[^\s:()]+):\d+)(?:\([^\n]*?\))?) (?<arrow>-->) (?<destination>\S+)(?: match (?<rule>\w+(?:\([^\n]*?\))?))?(?: doesn't match any rule)? using(?: (?<proxy>[^\n]+?)(?<node>\[[^\n]+\])?)?(?=\n|$)/di
const FAILED_CONNECTION = /^\[(?:TCP|UDP)\] dial [^\n]+? (?:\(match (?<rule>[^\n]+?)\) )?(?<source>(?:mihomo|(?:\[[^\]\s]+\]|[^\s:()]+):\d+)(?:\([^\n]*?\))?) (?<arrow>-->) (?<destination>\S+) error: /di

function highlightConnection(message: string): LogMessagePart[] | undefined {
  const groups = (ROUTED_CONNECTION.exec(message) ?? FAILED_CONNECTION.exec(message))?.indices?.groups
  if (!groups) return

  const parts: LogMessagePart[] = []
  let offset = 0
  // Named groups are listed in message order, including rules before addresses in dial failures.
  for (const [kind, range] of Object.entries(groups)) {
    if (!range) continue
    const [start, end] = range
    if (offset < start) parts.push({ text: message.slice(offset, start) })
    if (kind === 'node' && !/\s/.test(message[start - 1])) parts.push({ text: ' ' })
    const text = kind === 'arrow' ? '→' : message.slice(start, end)
    for (const [index, segment] of text.split(/([()[\]]+)/).entries()) {
      if (segment) parts.push({ text: segment, kind: index % 2 === 0 ? kind as ConnectionPart : undefined })
    }
    offset = end
  }
  if (offset < message.length) parts.push({ text: message.slice(offset) })
  return parts
}

/** Ring snapshots retain entry identity; evicted entries can leave this weak cache. */
export function createLogPresenter() {
  const cache = new WeakMap<LogEntry, PresentedLog>()
  let sequence = 0
  return (entry: LogEntry): PresentedLog => {
    const cached = cache.get(entry)
    if (cached) return cached
    const message = cleanLogMessage(entry.payload)
    const isMihomo = entry.source === 'mihomo'
    let parts: LogMessagePart[] | null | undefined
    const value: PresentedLog = {
      id: `log-${sequence++}`, time: entry.time, level: normalizeLogLevel(entry.type),
      message, searchText: message.toLocaleLowerCase(),
      get parts() {
        if (!isMihomo) return undefined
        if (parts === undefined) parts = highlightConnection(message) ?? null
        return parts ?? undefined
      }
    }
    cache.set(entry, value)
    return value
  }
}

export function formatLogTime(time: string, formatter: Intl.DateTimeFormat): string {
  let date = new Date(time)
  if (Number.isNaN(date.getTime()) && /^\d{1,2}:\d{2}:\d{2}/.test(time)) {
    const today = new Date().toISOString().slice(0, 10)
    date = new Date(`${today}T${time}`)
  }
  return Number.isNaN(date.getTime()) ? time.replace(/(\b\d{1,2}:\d{2}:\d{2})[.,]\d+/, '$1') : formatter.format(date)
}
