import type { RoutingType } from '@shared/types'
import type { VpnStatus } from '@shared/vpn-status'

export function VpnStatusDot({ status, mode }: { status: VpnStatus; mode: RoutingType }) {
  return (
    <span className="sidebar-vpn-dot-wrapper" data-state={status} data-mode={mode} aria-hidden="true">
      <span className="sidebar-vpn-dot" />
    </span>
  )
}
