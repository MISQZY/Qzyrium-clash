import type { ConnectionItem } from '@shared/mihomo'
import { extractProcessName, getProcessDisplayName, type ProcessGroup } from './connections'
import { compareNames } from './name-collator'

export type ConnectionProtocol = 'all' | 'tcp' | 'udp'
export type ConnectionSort = 'traffic' | 'time' | 'process'
export const CONNECTION_BATCH_SIZE = 100

export function filterConnections(items: readonly ConnectionItem[], query: string, protocol: ConnectionProtocol): ConnectionItem[] {
  const q = query.toLowerCase().trim()
  return items.filter(item => {
    if (protocol !== 'all' && item.metadata.network.toLowerCase() !== protocol) return false
    if (!q) return true
    if (item.metadata.host && item.metadata.host.toLowerCase().includes(q)) return true
    if (item.metadata.destinationIP && item.metadata.destinationIP.toLowerCase().includes(q)) return true
    if (item.metadata.process && item.metadata.process.toLowerCase().includes(q)) return true
    if (item.metadata.processPath && item.metadata.processPath.toLowerCase().includes(q)) return true
    if (item.rule && item.rule.toLowerCase().includes(q)) return true
    if (item.chains?.some(chain => chain.toLowerCase().includes(q))) return true
    const process = extractProcessName(item.metadata.processPath)
    if (process && process.toLowerCase().includes(q)) return true
    return false
  })
}

export function resolveConnectionProcessName(item: ConnectionItem, systemLabel: string): string {
  return item.metadata.process || extractProcessName(item.metadata.processPath) ||
    (item.metadata.sourceIP ? `IP: ${item.metadata.sourceIP}` : '') || systemLabel
}

export function createProcessGroupComparator(
  sort: ConnectionSort
): (a: ProcessGroup, b: ProcessGroup) => number {
  if (sort === 'traffic') return (a, b) => b.totalDownload + b.totalUpload - (a.totalDownload + a.totalUpload)
  if (sort === 'time') return (a, b) => b.latestStart - a.latestStart
  return (a, b) => compareNames(a.name, b.name)
}

function normalizeProcessKey(rawPath: string): string {
  const trimmed = rawPath.trim()
  if (/^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.includes('\\')) {
    return trimmed.replace(/\//g, '\\').toLowerCase()
  }
  return trimmed
}

function collectProcessGroups(items: readonly ConnectionItem[], systemLabel: string): Map<string, ProcessGroup> {
  const groups = new Map<string, ProcessGroup>()
  const nameToGroup = new Map<string, ProcessGroup>()
  for (const item of items) {
    const processPath = item.metadata.processPath?.trim() || ''
    const rawPath = processPath || item.metadata.process || ''
    const name = resolveConnectionProcessName(item, systemLabel)
    const key = processPath
      ? normalizeProcessKey(processPath)
      : (item.metadata.process ? `name:${item.metadata.process.trim().toLowerCase()}` : name || 'system')
    const nameKey = item.metadata.process || processPath ? name.toLowerCase() : ''
    const start = Date.parse(item.start) || 0
    const existing = groups.get(key) ?? (nameKey ? nameToGroup.get(nameKey) : undefined)
    if (existing && (processPath === '' || existing.key === key || !/[\\/]/.test(existing.path))) {
      existing.connections.push(item)
      existing.activeCount++
      existing.totalUpload += item.upload
      existing.totalDownload += item.download
      if (start > existing.latestStart) existing.latestStart = start
      if (processPath && !/[\\/]/.test(existing.path)) {
        existing.path = processPath
        groups.delete(existing.key)
        existing.key = key
        groups.set(key, existing)
      }
    } else {
      const group: ProcessGroup = { key, name, path: rawPath, connections: [item], activeCount: 1,
        totalUpload: item.upload, totalDownload: item.download, latestStart: start }
      groups.set(key, group)
      if (nameKey && !nameToGroup.has(nameKey)) nameToGroup.set(nameKey, group)
    }
  }
  return groups
}

/** Groups keep source order within each process; only the group list is sorted. */
export function groupConnections(items: readonly ConnectionItem[], sort: ConnectionSort, systemLabel: string): ProcessGroup[] {
  return [...collectProcessGroups(items, systemLabel).values()].sort(createProcessGroupComparator(sort))
}

export function findProcessGroup(items: readonly ConnectionItem[], key: string, systemLabel: string): ProcessGroup | null {
  return collectProcessGroups(items, systemLabel).get(key) ?? null
}

export function sortConnections(items: readonly ConnectionItem[], sort: ConnectionSort, systemLabel: string): ConnectionItem[] {
  if (sort === 'traffic') return [...items].sort((a, b) => b.download + b.upload - (a.download + a.upload))
  if (sort === 'time') return [...items].sort((a, b) => (b.start > a.start ? 1 : b.start < a.start ? -1 : 0))
  return items
    .map(item => ({ item, name: getProcessDisplayName(item.metadata.processPath, item.metadata.process, systemLabel) }))
    .sort((a, b) => compareNames(a.name, b.name))
    .map(({ item }) => item)
}
