import { GlobalModeIcon, RulesIcon } from '../lib/icons'
import { PanelLeft } from 'lucide-react'
import { Tooltip } from 'radix-ui'
import { memo, useEffect, useState, type ReactElement } from 'react'
import type { CoreState, TunnelMode } from '@shared/types'
import { sidebarNavigation, type NavTab } from '../lib/navigation'
import { useTranslations } from '../i18n'
import { getRoutingType, getVpnStatus } from '@shared/vpn-status'
import { UpdateIndicator } from './UpdateIndicator'
import { VpnStatusDot } from './VpnStatusDot'

export type SidebarPosition = 'left' | 'right' | 'top' | 'bottom'

interface SidebarProps {
  position?: SidebarPosition
  activeTab: NavTab
  onSelectTab: (tab: NavTab) => void
  coreStatus: CoreState
  open: boolean
  onToggle: () => void
  mode: TunnelMode
  busy: boolean
  onUpdateMode: (mode: TunnelMode) => void
  tunEnabled?: boolean
  sysProxyEnabled: boolean
}

function SidebarHint({ label, open, position = 'left', children }: { label: string; open: boolean; position?: SidebarPosition; children: ReactElement }) {
  const [isOpen, setIsOpen] = useState(false)
  useEffect(() => {
    if (open) setIsOpen(false)
  }, [open])
  const tooltipSide = position === 'right' ? 'left' : position === 'top' ? 'bottom' : position === 'bottom' ? 'top' : 'right'
  return (
    <Tooltip.Root open={!open && isOpen} onOpenChange={(nextOpen) => setIsOpen(!open && nextOpen)}>
      <Tooltip.Trigger asChild onClick={() => setIsOpen(false)}>
        {children}
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content side={tooltipSide} sideOffset={12} className="sidebar-tooltip">
          {label}
          <Tooltip.Arrow className="fill-popover" />
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}

export const Sidebar = memo(function Sidebar({ position = 'left', activeTab, onSelectTab, coreStatus, open, onToggle, mode, busy, onUpdateMode, tunEnabled, sysProxyEnabled }: SidebarProps) {
  const t = useTranslations('common')
  const connectionMode = getRoutingType(Boolean(tunEnabled), sysProxyEnabled)
  const vpnStatus = getVpnStatus(coreStatus, connectionMode, mode)
  const vpnEnabled = vpnStatus === 'on'
  const isHorizontal = position === 'top' || position === 'bottom'
  const effectiveOpen = isHorizontal ? false : open
  const ToggleIcon = PanelLeft
  const statusText = coreStatus === 'starting'
    ? t('vpnStarting')
    : coreStatus === 'error'
      ? t('vpnError')
      : vpnEnabled
        ? (tunEnabled ? t('tunMode') : t('systemProxy'))
        : t('disconnected')
  return <aside id="app-sidebar" className="app-sidebar" data-state={effectiveOpen ? 'expanded' : 'collapsed'} data-position={position}>
    {!isHorizontal && (
      <div className="sidebar-header">
        <SidebarHint label={t(open ? 'collapse' : 'expand')} open={open} position={position}>
          <button
            type="button"
            className="sidebar-trigger sidebar-link w-full"
            onClick={onToggle}
            aria-label={t(open ? 'collapse' : 'expand')}
            aria-expanded={open}
            aria-controls="app-sidebar"
          >
            <ToggleIcon className="size-4 shrink-0" />
            <span className="sidebar-label truncate">{t('collapse')}</span>
          </button>
        </SidebarHint>
      </div>
    )}
    <nav data-tour="navigation" aria-label={t('navigation')} className="sidebar-nav">
      {sidebarNavigation.map((group) => <div key={group.id} className={`sidebar-group ${group.id === 'application' ? (isHorizontal ? 'ml-auto' : 'mt-auto') : ''}`}>
        {group.id === 'application' && <UpdateIndicator />}
        <div className={`flex ${isHorizontal ? 'flex-row' : 'flex-col'} ${isHorizontal ? 'gap-1.5' : 'gap-1'}`}>{group.items.map(({ id, icon: Icon }) => <SidebarHint key={id} label={t(id)} open={effectiveOpen} position={position}><button type="button" onClick={() => onSelectTab(id)} aria-label={t(id)} aria-current={activeTab === id ? 'page' : undefined} className={`sidebar-link ${isHorizontal ? '' : 'w-full'} ${activeTab === id ? 'sidebar-link-active' : ''}`}>
          <Icon className="size-4 shrink-0" /><span className="sidebar-label truncate">{t(id)}</span>
        </button></SidebarHint>)}</div>
      </div>)}
    </nav>
    <div className="sidebar-footer">
      <SidebarHint label={statusText} open={effectiveOpen} position={position}><span role="status" className="sidebar-vpn-badge" data-state={vpnStatus} data-mode={connectionMode} aria-label={statusText}>
        <VpnStatusDot status={vpnStatus} mode={connectionMode} /><span className="sidebar-label sidebar-vpn-label">{statusText}</span>
      </span></SidebarHint>
      <div data-tour="routing" className="sidebar-routing" data-mode={mode} role="group" aria-label={t('routingMode')}>
        {([{ id: 'rule', label: 'rulesMode', icon: RulesIcon }, { id: 'global', label: 'globalMode', icon: GlobalModeIcon }] as const).map(({ id, label, icon: Icon }) => <SidebarHint key={id} label={t(label)} open={false} position={position}><button type="button" className="sidebar-mode" aria-label={t(label)} aria-pressed={mode === id} disabled={busy || coreStatus === 'starting'} onClick={() => onUpdateMode(id)}><Icon className="size-4 shrink-0" /></button></SidebarHint>)}
      </div>
    </div>
    {!isHorizontal && (
      <button type="button" className="sidebar-rail" onClick={onToggle} aria-label={t(open ? 'collapse' : 'expand')} tabIndex={-1} />
    )}
  </aside>
})
