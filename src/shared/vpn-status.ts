import type { CoreState, RoutingType } from './types'

export type VpnStatus = 'on' | 'off' | 'starting' | 'error'

export function getVpnStatus(core: CoreState): VpnStatus {
  if (core === 'starting' || core === 'error') return core
  return core === 'running' ? 'on' : 'off'
}

export function getRoutingType(tunEnabled: boolean, proxyEnabled: boolean): RoutingType {
  if (tunEnabled) return 'tun'
  return proxyEnabled ? 'sysproxy' : 'off'
}
