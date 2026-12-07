import { createContext, useContext, useEffect } from 'react'
import type { DomainStores } from './useWorkspaceStore'

function createStoreContext<T>(hookName: string) {
  const context = createContext<T | null>(null)
  context.displayName = hookName.replace(/^use/, '')
  function useDomain() {
    const value = useContext(context)
    if (value === null) throw new Error(`${hookName} must be used within an AppStoreProvider`)
    return value
  }
  return [context, useDomain] as const
}

export const [RefreshContext, useRefreshAll] = createStoreContext<DomainStores['refreshAll']>('useRefreshAll')
export const [NavigationContext, useNavigation] = createStoreContext<DomainStores['navigation']>('useNavigation')
export const [NavigationLoadingContext, useNavigationLoading] = createStoreContext<DomainStores['navigation']['loading']>('useNavigationLoading')
export const [SetActiveTabContext, useSetActiveTab] = createStoreContext<DomainStores['navigation']['setActiveTab']>('useSetActiveTab')
export const [KernelContext, useKernel] = createStoreContext<DomainStores['kernel']>('useKernel')
export { useTraffic } from './domains/useTrafficStore'
export const [ProfilesContext, useProfiles] = createStoreContext<DomainStores['profiles']>('useProfiles')
export const [ProfilesListContext, useProfilesList] = createStoreContext<DomainStores['profiles']['profiles']>('useProfilesList')
export const [SettingsContext, useSettings] = createStoreContext<DomainStores['settings']>('useSettings')
const [ProxiesContext, useProxiesContext] = createStoreContext<DomainStores['proxies']>('useProxies')
export { ProxiesContext }
export function useProxies(requestCatalog = false) {
  const store = useProxiesContext()
  const { retainCatalog } = store
  useEffect(() => {
    if (requestCatalog) return retainCatalog()
  }, [requestCatalog, retainCatalog])
  return store
}
export const [RulesContext, useRules] = createStoreContext<DomainStores['rules']>('useRules')
export { useConnections } from './domains/useConnectionsStore'
export { useLogs } from './domains/useLogsStore'
