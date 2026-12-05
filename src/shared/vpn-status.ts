import type { CoreState, RoutingType, TunnelMode } from './types'

export type VpnStatus = 'on' | 'off' | 'starting' | 'error'

export function getVpnStatus(core: CoreState, routing: RoutingType, mode: TunnelMode): VpnStatus {
  if (core === 'starting' || core === 'error') return core
  return core === 'running' && routing !== 'off' && mode !== 'direct' ? 'on' : 'off'
}

export function getRoutingType(tunEnabled: boolean, proxyEnabled: boolean): RoutingType {
  if (tunEnabled) return 'tun'
  return proxyEnabled ? 'sysproxy' : 'off'
}
