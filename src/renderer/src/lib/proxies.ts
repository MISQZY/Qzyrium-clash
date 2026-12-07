import { createProxyGroupComparator, isProxyGroup, NON_PROXY_TYPES, type ProxyNode, type MihomoRule } from '@shared/mihomo'
import type { TunnelMode } from '@shared/types'
import { compareNames } from './name-collator'

export type ProxySortMode = 'default' | 'latency' | 'name'

export function visibleProxyGroups(
  proxies: Record<string, ProxyNode>,
  rules: MihomoRule[] | undefined,
  mode: TunnelMode,
  displayMode: 'single' | 'full' = 'full'
): string[] {
    const list: string[] = []
    const visited = new Set<string>()

    const isEligibleGroup = (name: string): boolean => {
      const item = proxies[name]
      if (!isProxyGroup(item)) return false
      if (item.hidden) return false
      if (name === 'GLOBAL' && mode !== 'global') return false
      const rawType = (item.type || '').toLowerCase().replace(/[-_]/g, '')
      if (NON_PROXY_TYPES.has(rawType)) {
        return false
      }
      return true
    }

    const addGroup = (name: string) => {
      if (!name || visited.has(name)) return
      visited.add(name)
      if (!isEligibleGroup(name)) return
      list.push(name)

      // Traverse sub-groups contained inside this group's .all
      const group = proxies[name]
      if (isProxyGroup(group)) {
        for (const childName of group.all || []) {
          if (isProxyGroup(proxies[childName])) {
            addGroup(childName)
          }
        }
      }
    }

    if (mode === 'global') {
      if (proxies['GLOBAL'] && isEligibleGroup('GLOBAL')) {
        addGroup('GLOBAL')
      }
      for (const name of Object.keys(proxies)) {
        addGroup(name)
      }
    } else if (rules && rules.length > 0) {
      for (const rule of rules) {
        addGroup(rule.proxy)
      }
    }

    // Keep configured groups visible, including empty providers and groups not
    // currently referenced by a rule. Their configured order is applied below.
    for (const name of Object.keys(proxies)) {
      addGroup(name)
    }

    // GLOBAL.all follows the provider's configured group order. Neither rule
    // order nor nested selectors should rearrange the cards. Keep API order for
    // groups missing from GLOBAL.
    const sorted = list.sort(createProxyGroupComparator(proxies, mode))
    if (displayMode === 'single' || (displayMode as string) === 'simple') {
      return sorted.length > 0 ? [sorted[0]] : []
    }
    return sorted
}

function latencyWeight(delay?: number): number {
  if (delay === undefined) return 999998
  if (delay <= 0 || !Number.isFinite(delay)) return 999999
  return delay
}

export function createProxyLatencySorter(nodes: readonly string[], proxies: Record<string, ProxyNode>) {
  const entries = nodes.map((name, index) => {
    const historyDelay = proxies[name]?.history?.at(-1)?.delay
    return { name, index, historyDelay, weight: latencyWeight(historyDelay) }
  })
  type Entry = typeof entries[number]
  const compare = (a: Entry, b: Entry) =>
    a.weight - b.weight || compareNames(a.name, b.name) || a.index - b.index
  let ordered: Entry[] | undefined
  let names: string[] = []

  return (delays: Record<string, number>): readonly string[] => {
    const changed = new Set<Entry>()
    for (const entry of entries) {
      const weight = latencyWeight(delays[entry.name] ?? entry.historyDelay)
      if (entry.weight !== weight) {
        entry.weight = weight
        changed.add(entry)
      }
    }
    if (!ordered) {
      ordered = [...entries].sort(compare)
    } else {
      if (!changed.size) return names
      // Only changed entries need sorting. All other entries retain their relative order.
      const updates = [...changed].sort(compare)
      const merged: Entry[] = []
      let next = 0
      for (const entry of ordered) {
        if (changed.has(entry)) continue
        while (next < updates.length && compare(updates[next], entry) < 0) merged.push(updates[next++])
        merged.push(entry)
      }
      while (next < updates.length) merged.push(updates[next++])
      ordered = merged
    }
    names = ordered.map(({ name }) => name)
    return names
  }
}
