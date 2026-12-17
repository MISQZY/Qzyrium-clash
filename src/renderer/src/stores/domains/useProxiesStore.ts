import { useMemo, useState, useCallback, useEffect, useRef } from 'react'
import { isProxyGroup, type ProxyNode } from '@shared/mihomo'
import type { StoreCoordinator } from './types'
import { loadDataset } from './loadDataset'

export interface ProxiesStore {
  proxies: Record<string, ProxyNode>
  setProxies: React.Dispatch<React.SetStateAction<Record<string, ProxyNode>>>
  delays: Record<string, number>
  setDelays: React.Dispatch<React.SetStateAction<Record<string, number>>>
  updateDelays: (updates: Record<string, number>) => void
  selectProxyNode: (group: string, node: string) => Promise<boolean>
  retainCatalog: () => () => void
}

export function useProxiesStore(
  coord: StoreCoordinator,
  busy: boolean,
  refreshing: boolean,
  loading: boolean,
  activeProfileId?: string
): ProxiesStore {
  const { perform, coreStatus, statusRevision, actionInProgress, reportError, dataRevision } = coord
  const [proxies, setProxies] = useState<Record<string, ProxyNode>>({})
  const proxiesRef = useRef(proxies)
  proxiesRef.current = proxies
  const [delays, setDelays] = useState<Record<string, number>>({})
  const [catalogReaders, setCatalogReaders] = useState(0)
  const retainCatalog = useCallback(() => {
    setCatalogReaders(count => count + 1)
    return () => setCatalogReaders(count => count - 1)
  }, [])
  const needsCatalog = coord.visible && (
    catalogReaders > 0 || coord.activeTab === 'proxies' ||
    (coord.activeTab === 'dashboard' && coreStatus === 'running' &&
      !coord.settings.general.liteDashboard && coord.settings.kernel.mode !== 'direct')
  )

  const updateDelays = useCallback((updates: Record<string, number>) => {
    setDelays((prev) => ({ ...prev, ...updates }))
  }, [])

  useEffect(() => {
    setProxies({})
    setDelays({})
  }, [activeProfileId])

  const selectProxyNode = useCallback(
    (group: string, node: string) => {
      return perform(async () => {
        const current = proxiesRef.current
        const currentTarget = current[group]
        const snapshot = currentTarget && isProxyGroup(currentTarget) ? current : null
        setProxies((prev) => {
          const target = prev[group]
          if (!target || !isProxyGroup(target)) return prev
          const updated: Record<string, ProxyNode> = { ...prev, [group]: { ...target, now: node } }
          if (group === 'GLOBAL') {
            for (const [name, g] of Object.entries(prev)) {
              if (name !== 'GLOBAL' && isProxyGroup(g) && g.all?.includes(node)) {
                updated[name] = { ...g, now: node }
              }
            }
          }
          return updated
        })
        try {
          await window.api.mihomo.selectProxy(group, node)
        } catch (error) {
          if (snapshot) setProxies(snapshot)
          throw error
        }
      })
    },
    [perform]
  )

  useEffect(() => {
    if (!needsCatalog || !window.api || coreStatus === 'starting' || busy || refreshing || loading) return
    return loadDataset(
      { statusRevision, actionInProgress, reportError },
      () => window.api.mihomo.getProxies(),
      setProxies
    )
  }, [
    coreStatus,
    needsCatalog,
    activeProfileId,
    busy,
    refreshing,
    loading,
    dataRevision,
    reportError,
    statusRevision,
    actionInProgress
  ])

  return useMemo(() => ({
    proxies,
    setProxies,
    delays,
    setDelays,
    updateDelays,
    selectProxyNode,
    retainCatalog
  }), [proxies, setProxies, delays, setDelays, updateDelays, selectProxyNode, retainCatalog])
}
